/**
 * AI 驾驶模式 · 本地控制桥
 *
 * 给「不在浏览器里的 AI」（命令行 / 桌面智能体 / 其它进程）一条最短路径：
 *   POST http://127.0.0.1:17860/act  {"action":"goto","url":"..."}
 *   GET  http://127.0.0.1:17860/snapshot
 * 每一步都自动翻译成人话，实时推给浏览器 UI 和页面内 HUD。
 *
 * 安全边界（刻意设计，不要放宽）：
 *  1. 模式默认关闭；**开启只能由人在浏览器 UI 点按钮**，HTTP 只能关闭不能开启；
 *  2. 只监听 127.0.0.1，且校验 Host 必须是回环地址（挡 DNS rebinding）；
 *  3. 每次开启都重新生成随机令牌，请求必须带正确令牌；关闭即清空并停服；
 *  4. 请求体有上限、动作有超时、不提供任何文件读写或任意进程能力；
 *  5. 所有动作留痕（时间线 + 统计），用户可一键暂停接管。
 */
import http from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_VERSION,
  ACTION_SPECS,
  ACTION_NAMES,
  describe,
  clip,
  tokenEqual,
  isLoopbackHost,
  compactHelp,
  compactStep,
} from "./language.mjs";
import { cliCall } from "../cli/hub.mjs";
import { CLI_TOOL_NAMES, CLI_TOOL_DEFS, compactCatalog } from "../cli/catalog.mjs";

export const DEFAULT_PORT = 17860;
export const INFO_FILE = "agent-bridge.json";
const MAX_BODY = 256 * 1024;
const MAX_STEPS = 120;
const ACTION_TIMEOUT_MS = 30000;

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, reject) => {
      t = setTimeout(() => reject(new Error("这一步超时了（30 秒），已自动跳过")), ms);
    }),
  ]);
}

/** 时间线里只放人能读的短摘要，完整结果由 /act 的响应单独返回 */
function brief(result) {
  if (result == null) return "";
  if (typeof result === "string") return clip(result, 160);
  if (Array.isArray(result?.items)) return "列出 " + result.items.length + " 个可点元素";
  if (result.text) return clip(result.text, 120);
  if (result.title) return clip(result.title, 120);
  if (result.url) return clip(result.url, 120);
  if (result.ok !== undefined) return result.ok ? "完成" : "未完成";
  try {
    return clip(JSON.stringify(result), 160);
  } catch {
    return "";
  }
}

export function createAgentBridge(opts = {}) {
  const userDataDir = opts.userDataDir || (() => process.cwd());
  const emit = opts.emit || (() => {});
  const onHud = opts.onHud || (() => {});
  const runAction =
    opts.runAction ||
    (async () => {
      throw new Error("动作执行层未接线");
    });
  const onLog = opts.onLog || (() => {});

  let enabled = false;
  let paused = false;
  let server = null;
  let port = Number(opts.port) || DEFAULT_PORT;
  let token = "";
  let startedAt = 0;
  let seq = 0;
  let steps = [];
  let plan = [];
  let current = null;
  let stats = { total: 0, ok: 0, failed: 0, requests: 0 };
  let lastClient = null;
  let hudState = { enabled: false, title: "AI 待命中", detail: "", status: "idle", step: "" };
  let idleTimer = null;

  function infoPath() {
    return join(userDataDir(), INFO_FILE);
  }

  function baseUrl() {
    return enabled ? "http://127.0.0.1:" + port : "";
  }

  function snapshot() {
    return {
      version: AGENT_VERSION,
      enabled,
      paused,
      port: enabled ? port : null,
      token: enabled ? token : "",
      baseUrl: baseUrl(),
      infoPath: infoPath(),
      startedAt: enabled ? startedAt : 0,
      pid: process.pid,
      seq,
      current,
      plan: plan.slice(),
      steps: steps.slice(-MAX_STEPS),
      stats: { ...stats },
      lastClient,
    };
  }

  function safeEmit() {
    try {
      emit(snapshot());
    } catch (e) {
      onLog("emit 失败：" + e?.message);
    }
  }
  function safeHud() {
    try {
      onHud({ ...hudState });
    } catch (e) {
      onLog("hud 失败：" + e?.message);
    }
  }
  function broadcast() {
    safeEmit();
    safeHud();
  }

  function writeInfo() {
    try {
      const dir = userDataDir();
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const info = {
        version: AGENT_VERSION,
        enabled,
        baseUrl: baseUrl(),
        port: enabled ? port : null,
        token: enabled ? token : "",
        startedAt: enabled ? startedAt : 0,
        pid: process.pid,
        updatedAt: Date.now(),
        cli: "node electron/agent/cli.mjs state",
        help: "GET /help 查看全部动作与示例",
        note: enabled
          ? "AI 驾驶模式已开启；关闭模式后本文件的令牌自动清空"
          : "AI 驾驶模式未开启（需在浏览器里点工具栏的机器人按钮）",
      };
      writeFileSync(join(dir, INFO_FILE), JSON.stringify(info, null, 2), "utf8");
    } catch (e) {
      onLog("写入连接信息失败：" + e?.message);
    }
  }

  function help() {
    return {
      name: "Mini Browser · AI 驾驶模式",
      version: AGENT_VERSION,
      baseUrl: baseUrl(),
      auth: "所有请求都要带令牌：请求头 X-MB-Agent-Token，或 ?token=，或 Authorization: Bearer",
      quickstart: [
        '1) POST /act  {"action":"goto","url":"https://example.com"}   打开网页',
        "2) GET  /snapshot  看页面上有什么（返回 [编号] 名称 清单）",
        '3) POST /act  {"action":"click","ref":3}   按编号点击',
        '4) POST /act  {"action":"type","ref":5,"value":"关键词"}   输入文字',
        '5) POST /act  {"action":"press","key":"Enter"}   回车',
        '批量：POST /act {"steps":[{"action":"goto",...},{"action":"snapshot"}]}',
        "命令行：node electron/agent/cli.mjs state | snap | goto <网址> | click 3 | type 3 文字 | read | shot out.png",
      ],
      endpoints: [
        "GET  /help        本说明",
        "GET  /state       模式状态 + 标签页 + 任务清单 + 完整时间线",
        "GET  /snapshot    当前页可点元素编号清单（等价 action=snapshot）",
        "GET  /screenshot  当前页 PNG（等价 action=screenshot）",
        "GET  /log         动作流水",
        "POST /act         执行一个动作，或 {steps:[...]} 批量",
        'POST /plan        提交中文任务清单 {steps:["打开网站","记下价格"]}',
        "POST /cli         CLI-Anything 同套命令 {tool,args}（工具表见 GET /cli/help）",
        "GET  /cli/help    CLI-Anything 4 个通用工具的签名与紧凑目录",
        'POST /mode        {"enabled":false} 关闭模式（不能远程开启）',
      ],
      actions: ACTION_SPECS,
      actionNames: ACTION_NAMES,
      notes: [
        "每一步都会自动变成中文大字显示在浏览器顶栏、网页浮层和「AI 在做什么」时间线里。",
        '用 {"action":"say","text":"..."} 主动说明思路，用 {"action":"plan","steps":[...]} 列出任务清单。',
        "任何动作都可以加 explain 字段覆盖自动文案。",
        "用户点「我来接管」后动作会被暂停，返回 423。",
      ],
    };
  }

  function note(text, icon = "ℹ️") {
    const step = {
      seq: ++seq,
      at: Date.now(),
      action: "note",
      icon,
      title: clip(text, 80),
      detail: "模式事件",
      status: "done",
      ms: 0,
      summary: "",
    };
    steps.push(step);
    if (steps.length > MAX_STEPS) steps.shift();
    current = step;
    safeEmit();
  }

  function setPlan(list) {
    plan = (Array.isArray(list) ? list : []).slice(0, 20).map((s) => ({
      text: clip(typeof s === "string" ? s : s?.text, 80) || "（空步骤）",
      done: !!s?.done,
      at: Date.now(),
    }));
    // 一个动作完成就勾掉最前面未完成的一步，让旁观者看到进度
    return plan;
  }

  function markPlanProgress() {
    const next = plan.find((p) => !p.done);
    if (next) next.done = true;
  }

  function beginStep(action, params) {
    const d = describe(action, params);
    const step = {
      seq: ++seq,
      at: Date.now(),
      action: String(action),
      icon: d.icon,
      title: params.explain ? clip(params.explain, 90) : d.title,
      detail: d.detail,
      status: "running",
      ms: 0,
      summary: "",
    };
    steps.push(step);
    if (steps.length > MAX_STEPS) steps.shift();
    current = step;
    stats.total += 1;
    hudState = {
      enabled: true,
      step: "第 " + step.seq + " 步",
      title: step.title,
      detail: step.detail,
      status: "running",
      highlight: null,
      // 给 HUD 的计时用：长动作期间画面静止，没有这个数字人会以为卡死
      at: step.at,
    };
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    broadcast();
    return step;
  }

  function refine(step, patch = {}) {
    if (patch.title) step.title = clip(patch.title, 90);
    if (patch.detail !== undefined) step.detail = clip(patch.detail, 180);
    hudState.title = step.title;
    hudState.detail = step.detail;
    broadcast();
  }

  /**
   * 记录目标元素在页面中的相对位置（百分比）。
   * 时间线据此画一个 40px 的小方块示意，旁观者一眼就知道「点的是页面左上的按钮」。
   * 用百分比而不是像素：窗口大小、滚动位置不同也画得准。
   */
  function setStepTarget(step, info) {
    const r = info?.rect;
    if (!r) return;
    // 用页面自己报的视口尺寸归一化（不能用硬编码宽度，否则小窗口会全画到右下角）
    const vw = Math.max(1, Number(info.vw) || 0);
    const vh = Math.max(1, Number(info.vh) || 0);
    if (!vw || !vh) return;
    const pct = (v, total) =>
      Math.max(0, Math.min(100, Math.round(((Number(v) || 0) / total) * 100)));
    step.target = {
      name: clip(info.name, 30),
      tag: clip(info.tag, 12),
      x: pct(r.left, vw),
      y: pct(r.top, vh),
      w: pct(r.width, vw),
      h: pct(r.height, vh),
    };
  }

  /** 把「页面变化」记到步骤上：时间线展示用，同时随精简报文回给 AI */
  function setStepDelta(step, text) {
    if (!text) return;
    step.delta = clip(text, 80);
    step.detail = step.detail ? step.detail : step.delta;
  }

  function setHud(patch = {}) {
    hudState = { ...hudState, ...patch, enabled: true };
    safeHud();
  }

  function finishStep(step, result, error) {
    step.status = error ? "error" : "done";
    step.ms = Date.now() - step.at;
    step.summary = error ? clip(error.message || error, 160) : brief(result);
    if (error) {
      step.error = clip(error.message || error, 200);
      stats.failed += 1;
    } else {
      stats.ok += 1;
      markPlanProgress();
    }
    current = step;
    hudState = {
      enabled: true,
      step: "第 " + step.seq + " 步",
      title: error ? step.title + " · 没成功" : step.title,
      detail: error ? step.error : step.delta || step.detail || step.summary,
      status: error ? "error" : "done",
      at: 0, // 完成即停表
      highlight: null,
    };
    broadcast();
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!enabled) return;
      hudState = {
        enabled: true,
        title: "AI 已完成，等待下一步指令",
        detail: "所有动作都记在时间线里",
        status: "idle",
        step: "",
      };
      safeHud();
    }, 5000);
  }

  /**
   * 执行动作。默认返回**精简报文**（只含本步结果），完整状态改走 GET /state。
   *
   * opts.verbose=true 时保留旧的 { ok, steps, seq, state } 结构：
   * 这是给「人/调试/自检」用的，不要给 AI 用——那个 state 里含 120 条时间线，
   * 实测单步 6410 tokens，而精简报文只有 17 tokens。
   *
   * opts.lean=true 时进一步只回一行（批量时每步一行），用于 steps[] 批量。
   */
  async function dispatch(payload = {}, opts = {}) {
    if (!enabled)
      return { ok: false, error: "AI 驾驶模式未开启：请先在浏览器工具栏点机器人按钮开启" };
    if (paused)
      return { ok: false, error: "用户已点「我来接管」，AI 操作暂时被暂停", paused: true };
    const list = Array.isArray(payload.steps) ? payload.steps.slice(0, 30) : [payload];
    const out = [];
    const lean = [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || !raw.action) {
        out.push({ ok: false, error: "缺少 action 字段；可用动作见 GET /help" });
        break;
      }
      const { action, explain, ...params } = raw;
      const step = beginStep(action, { ...params, explain });
      try {
        const result = await withTimeout(
          runAction(String(action), params, {
            step,
            refine: (patch) => refine(step, patch),
            hud: (patch) => setHud(patch),
            setPlan,
            // 动作层算出的「页面变了什么」：写进时间线（人看）与精简报文（AI 看）
            setDelta: (text) => setStepDelta(step, text),
            // 目标元素位置（页面内百分比）：时间线画小示意用
            setTarget: (info) => setStepTarget(step, info),
          }),
          ACTION_TIMEOUT_MS,
        );
        finishStep(step, result);
        out.push({
          ok: true,
          action: String(action),
          seq: step.seq,
          title: step.title,
          status: step.status,
          ms: step.ms,
          delta: step.delta || "",
          target: step.target || null,
          hint: step.hint || null,
          result,
        });
        lean.push(compactStep(step, { result, delta: step.delta }));
      } catch (error) {
        finishStep(step, null, error);
        step.errorText = clip(error?.message || error, 200);
        // 分类码与恢复建议来自动作层的 fail(code, hint)：给时间线看，也给 AI 用
        step.code = error?.code || "FAILED";
        step.hint = error?.hint || null;
        out.push({
          ok: false,
          action: String(action),
          seq: step.seq,
          title: step.title,
          status: step.status,
          ms: step.ms,
          error: clip(error?.message || error, 200),
        });
        // 失败分类码与「可直接执行的下一步」由动作层通过 error.hint 给出；
        // 没有就退化为一条通用建议，避免 AI 卡在没有出路的死路上。
        const hint = error?.hint || { action: "observe" };
        lean.push(compactStep(step, { hint }));
        break; // 一步失败就停，避免 AI 在错误页面上继续乱点
      }
    }
    const ok = out.length > 0 && out.every((r) => r.ok);
    if (opts.verbose) return { ok, steps: out, seq, state: snapshot() };
    // 统一用布尔：单步和批量顶层都是 true/false（顶层是「本次请求是否成功」），
    // 每步的 ok 才用 1/0 省字节。注意展开顺序：lean 的 ok 在前、顶层 ok 在后，
    // 否则顶层会被该步的 1/0 覆盖——这正是一开始踩到的坑。
    if (lean.length === 1) return { ...lean[0], ok };
    return { ok, steps: lean, seq };
  }

  function json(res, code, body) {
    const buf = Buffer.from(JSON.stringify(body), "utf8");
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": buf.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(buf);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let tooLarge = false;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          tooLarge = true;
          return;
        } // 继续读完，保证能正常回 400
        chunks.push(c);
      });
      req.on("end", () => {
        if (tooLarge) return reject(new Error("请求体过大（上限 256 KB）"));
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text.trim()) return resolve({});
        try {
          resolve(JSON.parse(text));
        } catch {
          reject(new Error("请求体不是合法 JSON"));
        }
      });
      req.on("error", reject);
    });
  }

  async function handler(req, res) {
    stats.requests += 1;
    let u;
    try {
      u = new URL(req.url, "http://127.0.0.1");
    } catch {
      return json(res, 400, { ok: false, error: "请求地址不合法" });
    }
    const path = u.pathname.replace(/\/+$/, "") || "/";

    if (!isLoopbackHost(req.headers.host)) {
      return json(res, 403, { ok: false, error: "只允许本机 127.0.0.1 访问" });
    }
    const auth =
      req.headers["x-mb-agent-token"] ||
      u.searchParams.get("token") ||
      (/^Bearer\s+/i.test(String(req.headers.authorization || ""))
        ? String(req.headers.authorization).replace(/^Bearer\s+/i, "")
        : "");
    if (!tokenEqual(auth, token)) {
      return json(res, 401, {
        ok: false,
        error: "令牌不对或缺失",
        hint: "在浏览器「AI 在做什么」面板里复制令牌；请求头用 X-MB-Agent-Token。命令行可直接用 node electron/agent/cli.mjs state",
      });
    }
    lastClient = { at: Date.now(), path, method: req.method, host: req.headers.host };

    if (req.method === "GET") {
      if (path === "/" || path === "/help") {
        // ?compact=1：给 AI 的极简能力清单（约 146 tokens vs 完整版 1982）
        // 想省 token 的 Agent 默认就该读这个；人调帮助时读完整版。
        const compact = u.searchParams.get("compact");
        if (compact === "1" || compact === "true")
          return json(res, 200, { ok: true, ...compactHelp(u.searchParams.has("desktop")) });
        return json(res, 200, { ok: true, ...help() });
      }
      if (path === "/state") {
        const s = snapshot();
        s.tabs = typeof opts.listTabs === "function" ? opts.listTabs() : [];
        return json(res, 200, { ok: true, ...s });
      }
      if (path === "/log")
        return json(res, 200, {
          ok: true,
          steps: steps.slice(-MAX_STEPS),
          plan: plan.slice(),
          stats: { ...stats },
        });
      if (path === "/cli/help") {
        // CLI-Anything 的紧凑目录 + 4 个通用工具签名；外部 AI 一次拿到
        // 就能按需 cli_help(topic) 展开，不必先猜命令语法。
        return json(res, 200, {
          ok: true,
          catalog: compactCatalog(),
          tools: CLI_TOOL_DEFS.map((d) => ({
            name: d.function.name,
            description: d.function.description,
            parameters: d.function.parameters,
          })),
          rules: [
            "POST /cli {tool,args} 调用；tool ∈ " + [...CLI_TOOL_NAMES].join("/"),
            "写操作只返回 pending，必须由人在浏览器面板确认；外部不能自确认",
            "用 cli_result(id) 取长结果分页与写操作终态",
          ],
        });
      }
      if (path === "/snapshot") {
        // 这两个路由要的是完整结果（items / dataURL），必须走 verbose，
        // 否则精简报文里没有 result 字段——它们本身是「一次性拿全貌」的接口。
        const r = await dispatch(
          { action: "snapshot", limit: Number(u.searchParams.get("limit")) || 60 },
          { verbose: true },
        );
        const first = r.steps?.[0];
        return json(res, r.ok ? 200 : r.paused ? 423 : 400, {
          ok: r.ok,
          ...(first?.result || {}),
          error: r.error || first?.error,
          step: first?.title,
        });
      }
      if (path === "/screenshot") {
        const r = await dispatch({ action: "screenshot" }, { verbose: true });
        const data = r.steps?.[0]?.result?.dataURL || "";
        const m = /^data:image\/png;base64,(.+)$/s.exec(data);
        if (!m) return json(res, r.ok ? 500 : 423, { ok: false, error: r.error || "截图失败" });
        const png = Buffer.from(m[1], "base64");
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": png.length,
          "Cache-Control": "no-store",
        });
        return res.end(png);
      }
      return json(res, 404, { ok: false, error: "没有这个接口，见 GET /help" });
    }

    if (req.method === "POST") {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return json(res, 400, { ok: false, error: e.message });
      }
      if (path === "/act") {
        // 默认精简：只回本步结果。?verbose=1 保留旧结构（含 120 条时间线），
        // 供调试 / 自检 / 需要「一次拿到全貌」的场景。
        const verbose = /^(1|true)$/.test(u.searchParams.get("verbose") || "");
        const r = await dispatch(body || {}, { verbose });
        return json(res, r.ok ? 200 : r.paused ? 423 : 400, r);
      }
      if (path === "/cli") {
        // CLI-Anything P4：外部 AI 用同一套命令，不新开执行链。
        // 令牌/回环/body 上限已在上面统一校验；这里只做参数边界与工具白名单。
        const tool = String(body?.tool || "");
        const args = body?.args && typeof body.args === "object" ? body.args : {};
        // "我来接管" 时 ACTION 类命令要停：与 /act 共享同一条暂停边界。
        // cli_help / cli_result 是只读，仍允许（取签名、取已提交结果不受影响）。
        if (paused && (tool === "cli_run" || tool === "cli_batch")) {
          return json(res, 423, {
            ok: false,
            code: "PAUSED",
            paused: true,
            msg: "用户已点「我来接管」，CLI 命令暂时被暂停",
          });
        }
        if (!CLI_TOOL_NAMES.has(tool)) {
          return json(res, 400, {
            ok: false,
            code: "UNKNOWN_TOOL",
            msg: "未知 CLI 工具：" + tool,
            allowed: [...CLI_TOOL_NAMES],
            hint: "GET /cli/help 查看 4 个通用工具签名",
          });
        }
        // P3 归因：外部通道自报 origin 只用于展示/隔离，不影响权限；只认白名单。
        const rawOrigin = String(body?.cliOrigin || "");
        const cliOrigin = ["http", "cli", "mcp"].includes(rawOrigin) ? rawOrigin : "http";
        const r = await cliCall(tool, args, { origin: cliOrigin });
        // 与 /act 一致：动作被急停/暂停时用 423，其余失败用 400
        const halted = r?.code === "HALTED" || r?.code === "PAUSED";
        return json(res, r?.ok === false ? (halted ? 423 : 400) : 200, r);
      }
      if (path === "/plan") {
        setPlan(body?.steps);
        const r = await dispatch({ action: "say", text: "更新了任务清单：" + plan.length + " 步" });
        return json(res, 200, { ok: true, plan: plan.slice(), step: r.steps?.[0] });
      }
      if (path === "/mode") {
        if (body?.enabled !== false) {
          return json(res, 403, {
            ok: false,
            error: "出于安全考虑，只能由人在浏览器里开启 AI 驾驶模式；本接口只允许关闭",
          });
        }
        await setEnabled(false);
        return json(res, 200, { ok: true, enabled: false, note: "已关闭，端口已停止监听" });
      }
      return json(res, 404, { ok: false, error: "没有这个接口，见 GET /help" });
    }
    return json(res, 405, { ok: false, error: "只支持 GET / POST" });
  }

  function tryListen(p) {
    return new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        void handler(req, res).catch((e) =>
          json(res, 500, { ok: false, error: e?.message || "内部错误" }),
        );
      });
      s.requestTimeout = 60000;
      s.headersTimeout = 15000;
      const onError = (err) => {
        try {
          s.close();
        } catch {
          /* ignore */
        }
        resolve({ ok: false, error: err?.code || err?.message });
      };
      s.once("error", onError);
      s.listen(p, "127.0.0.1", () => {
        s.removeListener("error", onError);
        resolve({ ok: true, server: s });
      });
    });
  }

  async function setEnabled(next) {
    if (!!next === enabled) return snapshot();
    if (next) {
      token = randomBytes(24).toString("hex");
      let got = null;
      for (let i = 0; i < 12; i++) {
        const p = (Number(opts.port) || DEFAULT_PORT) + i;
        const r = await tryListen(p);
        if (r.ok) {
          port = p;
          got = r.server;
          break;
        }
        if (r.error !== "EADDRINUSE" && r.error !== "EACCES") break;
      }
      if (!got) {
        token = "";
        throw new Error("本地端口都被占用了，无法启动 AI 控制服务");
      }
      server = got;
      enabled = true;
      startedAt = Date.now();
      paused = false;
      steps = [];
      plan = [];
      current = null;
      stats = { total: 0, ok: 0, failed: 0, requests: 0 };
      hudState = {
        enabled: true,
        title: "AI 已接管，等待指令",
        detail: "外部 AI 的每一步都会显示在这里",
        status: "idle",
        step: "",
      };
      writeInfo();
      note("AI 驾驶模式已开启 · 本机控制服务已启动", "🤖");
      broadcast();
    } else {
      enabled = false;
      paused = false;
      token = "";
      if (server) {
        try {
          server.close();
        } catch {
          /* ignore */
        }
        server = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      hudState = { enabled: false, title: "", detail: "", status: "idle", step: "" };
      note("AI 驾驶模式已关闭 · 本机控制服务已停止", "🔒");
      writeInfo();
      try {
        opts.onDisabled?.();
      } catch {
        /* ignore */
      }
      broadcast();
    }
    return snapshot();
  }

  function setPaused(next) {
    paused = !!next;
    note(
      paused ? "你已接管浏览器，AI 暂时不能操作" : "已交还控制权，AI 可以继续",
      paused ? "✋" : "▶️",
    );
    hudState = {
      ...hudState,
      title: paused ? "你已接管浏览器" : "AI 重新接手",
      detail: paused ? "AI 的动作已被暂停" : "",
      status: "idle",
      step: "",
      enabled,
    };
    broadcast();
    return snapshot();
  }

  function clear() {
    steps = [];
    plan = [];
    current = null;
    seq = 0;
    stats = { total: 0, ok: 0, failed: 0, requests: stats.requests };
    safeEmit();
    return snapshot();
  }

  /**
   * 给 UI 用的脱敏状态：**不含 token**（token 字段恒为空串）。
   *
   * 真正的坑在于：setEnabled / setPaused / clear / setPlan 全都 return snapshot()，
   * 也就是说「从 IPC 暴露的每一个变更方法」都会顺手把令牌交出去。
   * 所以不能只改 agent:state 一个入口，必须在 main.mjs 的 IPC 边界统一脱敏
   * （见 redactForUI），本函数供那里复用。
   *
   * 注意：snapshot / publicState 保持原语义（HTTP 桥与 check-agent.mjs 依赖），
   * 二者绝不能被改成脱敏版，否则桥和自检会一起坏（实测会挂 10 项）。
   */
  function stateForUI() {
    return redactForUI(snapshot(), { hasToken: !!enabled && !!token });
  }

  /** 把任意 snapshot 形态的对象转成「可安全交给渲染层」的版本 */
  function redactForUI(state, extra = {}) {
    const s = state && typeof state === "object" ? state : {};
    return { ...s, token: "", ...extra };
  }

  /** 是否持有有效令牌（UI 用它显示「可接入 / 未开启」，不需要看到值） */
  function hasToken() {
    return !!enabled && !!token;
  }

  function stop() {
    if (server) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      server = null;
    }
    enabled = false;
    paused = false;
    token = "";
    if (idleTimer) clearTimeout(idleTimer);
    writeInfo();
  }

  return {
    state: snapshot,
    snapshot,
    publicState: snapshot,
    stateForUI,
    redactForUI,
    hasToken,
    infoPath,
    help,
    dispatch,
    setEnabled,
    setPaused,
    setPlan,
    clear,
    stop,
    note,
    setHud,
    isEnabled: () => enabled,
    isPaused: () => paused,
    baseUrl,
    hudState: () => ({ ...hudState }),
  };
}
