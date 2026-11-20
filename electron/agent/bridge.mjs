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
} from "./language.mjs";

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
      detail: error ? step.error : step.detail || step.summary,
      status: error ? "error" : "done",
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

  async function dispatch(payload = {}) {
    if (!enabled)
      return { ok: false, error: "AI 驾驶模式未开启：请先在浏览器工具栏点机器人按钮开启" };
    if (paused)
      return { ok: false, error: "用户已点「我来接管」，AI 操作暂时被暂停", paused: true };
    const list = Array.isArray(payload.steps) ? payload.steps.slice(0, 30) : [payload];
    const out = [];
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
          result,
        });
      } catch (error) {
        finishStep(step, null, error);
        out.push({
          ok: false,
          action: String(action),
          seq: step.seq,
          title: step.title,
          status: step.status,
          ms: step.ms,
          error: clip(error?.message || error, 200),
        });
        break; // 一步失败就停，避免 AI 在错误页面上继续乱点
      }
    }
    return { ok: out.length > 0 && out.every((r) => r.ok), steps: out, seq, state: snapshot() };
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
      if (path === "/" || path === "/help") return json(res, 200, { ok: true, ...help() });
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
      if (path === "/snapshot") {
        const r = await dispatch({
          action: "snapshot",
          limit: Number(u.searchParams.get("limit")) || 60,
        });
        const first = r.steps?.[0];
        return json(res, r.ok ? 200 : r.paused ? 423 : 400, {
          ok: r.ok,
          ...(first?.result || {}),
          error: r.error || first?.error,
          step: first?.title,
        });
      }
      if (path === "/screenshot") {
        const r = await dispatch({ action: "screenshot" });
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
        const r = await dispatch(body || {});
        return json(res, r.ok ? 200 : r.paused ? 423 : 400, r);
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
