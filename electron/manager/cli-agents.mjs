/**
 * AI 项目群 · 桌面 CLI 成员唤醒（第二期）
 *
 * 管理员开始自动化任务时，把已在项目群登记为本机 CLI 的成员唤起干活：
 *   roundtable 的公开画像 → 筛 adapter==='cli' → 白名单取 command/args/cwd
 *   → spawn(shell:false, env 白名单) → stdout 作为成果 → 经注入 report 写回群。
 *
 * 安全边界（不可放宽）：
 *   1. 只认 roundtable 内核提供的成员画像，渲染层不能传 command/args/env；
 *   2. shell:false、命令无换行、参数限长限数、{prompt} 替换后再传，绝不 eval；
 *   3. env 只带本机运行必需变量 + 画像显式 allowlist 里存在的变量名（值从 process.env 取）；
 *   4. 超时 / 立即终止都 kill 子进程；token/key 不进日志、不进返回值；
 *   5. 纯模块 + 注入 spawn/report，零 Electron 与网络依赖。
 */
import { spawn as nodeSpawn } from "node:child_process";

const MAX_COMMAND = 300;
const MAX_ARGS = 20;
const MAX_ARG = 2000;
const MAX_PROMPT = 4000;
const MAX_OUTPUT = 4000;
const DEFAULT_TIMEOUT_MS = 120_000;
const ENV_BASE = ["PATH", "SystemRoot", "COMSPEC", "HOME", "USERPROFILE", "TEMP", "TMP", "LANG"];

function clean(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

/**
 * 从 roundtable.stateForUI().participants 提取可唤醒的 CLI 成员。
 * 输出的 command/args 仅供主进程 spawn，绝不进 UI / 日志 / 返回值。
 */
export function listCliAgents(participants = []) {
  if (!Array.isArray(participants)) return [];
  const out = [];
  const seen = new Set();
  for (const p of participants) {
    if (!p || typeof p !== "object" || String(p.adapter || "") !== "cli") continue;
    const id = clean(p.id, 64);
    const command = clean(p.command, MAX_COMMAND);
    if (!id || !command || seen.has(id)) continue;
    if (/[\r\n\0]/.test(command)) continue;
    seen.add(id);
    const args = Array.isArray(p.args)
      ? p.args
          .slice(0, MAX_ARGS)
          .map((a) => clean(a, MAX_ARG))
          .filter((a) => a && !/(api[_-]?key|token|secret|password)/i.test(a))
      : ["-p", "{prompt}"];
    out.push({
      id,
      name: clean(p.name, 40) || clean(p.role, 40) || id,
      role: clean(p.role, 40),
      command,
      args: args.length ? args : ["-p", "{prompt}"],
      cwd: clean(p.cwd, 300),
      envAllowlist: Array.isArray(p.envAllowlist)
        ? p.envAllowlist.slice(0, 20).map((k) => clean(k, 80))
        : [],
    });
  }
  return out;
}

/** 把成员 id / 名字 / 指派名映射到 CLI 成员；只认白名单，不猜名字。 */
export function matchCliAgent(agents = [], task = {}) {
  if (!Array.isArray(agents) || !agents.length) return null;
  const wanted = [task.assignee, task.owner, task.assigneeName]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);
  for (const raw of wanted) {
    const bare = raw.startsWith("peer:") ? raw.slice(5) : raw;
    const hit = agents.find((a) => a.id === bare || a.name === raw);
    if (hit) return hit;
  }
  return null;
}

/** 给桌面 agent 的派单提示词：成果由 stdout 返回，agent 不需要任何令牌。 */
export function buildCliPrompt(task = {}, goal = "") {
  return [
    "你是项目群里被管理员唤醒的成员，请完成下面的自动化任务。",
    "总目标：" + String(goal || "").slice(0, 300),
    "任务：" + String(task.title ?? "").slice(0, 200),
    task.acceptance ? "验收标准：" + String(task.acceptance).slice(0, 500) : "",
    "要求：直接输出可验收的成果正文，不要描述你打算怎么做；不要把密钥或令牌写进输出。",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_PROMPT);
}

function childEnv(allowlist = []) {
  const env = {};
  for (const key of new Set([...ENV_BASE, ...allowlist])) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/**
 * @param {object} deps
 * @param {Function} [deps.spawn] node spawn 注入（单测可替身）
 * @param {(input:object)=>any} [deps.report] 群消息写入（wire 注入 roundtable.reportWork）
 * @param {(msg:string)=>void} [deps.onLog]
 * @param {number} [deps.timeoutMs]
 */
export function createCliRunner({
  spawn = nodeSpawn,
  report,
  onLog,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const log = typeof onLog === "function" ? onLog : () => {};
  const deliver = typeof report === "function" ? report : () => ({ ok: false, skipped: true });
  const children = new Set();
  const limit = Math.max(1000, Math.min(600_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  function killAll() {
    for (const child of children) {
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }
    children.clear();
  }

  async function run(agent, task, { goal = "", group = "" } = {}) {
    if (!agent || typeof agent !== "object") return { ok: false, code: "NO_CLI_AGENT" };
    const command = clean(agent.command, MAX_COMMAND);
    if (!command || /[\r\n\0]/.test(command)) return { ok: false, code: "BAD_CLI_AGENT" };
    const args = (Array.isArray(agent.args) ? agent.args : ["-p", "{prompt}"])
      .slice(0, MAX_ARGS)
      .map((a) => clean(a, MAX_ARG).replaceAll("{prompt}", buildCliPrompt(task, goal)));
    const prompt = buildCliPrompt(task, goal);
    const resolved = args.some((a) => a.includes(prompt))
      ? args
      : ["-p", prompt];

    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(command, resolved, {
          cwd: agent.cwd || undefined,
          env: childEnv(agent.envAllowlist),
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        });
      } catch (e) {
        resolve({ ok: false, code: "CLI_SPAWN_FAILED", error: String(e?.message || e).slice(0, 160) });
        return;
      }
      children.add(child);
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        children.delete(child);
        resolve(value);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* 已退出 */
        }
        finish({ ok: false, code: "CLI_TIMEOUT" });
      }, limit);

      child.stdout?.setEncoding?.("utf8");
      child.stderr?.setEncoding?.("utf8");
      child.stdout?.on("data", (d) => {
        if (stdout.length < MAX_OUTPUT) stdout += String(d).slice(0, MAX_OUTPUT - stdout.length);
      });
      child.stderr?.on("data", (d) => {
        if (stderr.length < 400) stderr += String(d).slice(0, 400 - stderr.length);
      });
      child.on("error", (e) => {
        finish({ ok: false, code: "CLI_SPAWN_FAILED", error: String(e?.message || e).slice(0, 160) });
      });
      child.on("close", (code) => {
        const text = stdout.trim().slice(0, MAX_OUTPUT);
        if (code !== 0 || !text) {
          finish({
            ok: false,
            code: code === 0 ? "CLI_EMPTY" : "CLI_FAILED",
            error: clean(stderr, 160) || "桌面成员未返回成果",
          });
          return;
        }
        try {
          deliver({
            name: agent.name,
            project: "自动化任务",
            content: text.slice(0, 400),
            group,
            idempotencyKey: String(task.id || "") + ":cli",
          });
        } catch (e) {
          log("CLI 回报写群失败：" + String(e?.message || e).slice(0, 120));
        }
        finish({ ok: true, text, agent: agent.name });
      });
    });
  }

  return { run, killAll, pending: () => children.size };
}
