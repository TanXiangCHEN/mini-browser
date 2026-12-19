/**
 * 多 AI 圆桌 · 调度内核
 *
 * 职责：嘉宾配置、轮次调度、等待人工/外部 Agent 发言、主持人串场、
 * 消息留痕与本地存档。所有对外的状态快照都经过脱敏，密钥/令牌不下发 UI。
 *
 * 不依赖 Electron：可直接被自检脚本 import，也可以在 main 进程里单例使用。
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { ADAPTER_TYPES, invokeAdapter, sanitizeText, isLoopbackUrl } from "./adapters.mjs";
import { createRoundtableStore } from "./store.mjs";
import { retrieveHistory } from "./history.mjs";
import { createModelRouter, capabilityOf } from "./router.mjs";
import { createSecretVault, isSecretRef } from "./secrets.mjs";

const MAX_MESSAGES = 300;
const MAX_ROUNDS = 5;
const ID = (prefix) =>
  prefix + "-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");

function clampRound(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 2;
  return Math.max(1, Math.min(MAX_ROUNDS, Math.round(v)));
}

/** 配置清洗：隐藏字段沿用旧值（UI 回传 ****** 表示「没改」） */
function sanitizeParticipant(input, old = {}, policy = {}) {
  const requested = ADAPTER_TYPES.includes(input?.adapter) ? input.adapter : old.adapter || "mock";
  if (requested === "cli" && policy.allowCli === false)
    throw new Error("Microsoft Store 版不支持配置命令行智能体");
  const adapter = requested;
  const endpoint = sanitizeText(input?.endpoint ?? old.endpoint ?? "", 300);
  if (
    (adapter === "openai-http" || adapter === "ollama-http") &&
    endpoint &&
    !isLoopbackUrl(endpoint)
  ) {
    throw new Error("模型端点只允许本机回环地址（127.0.0.1 / localhost）");
  }
  const keepSecret = (key, limit) => {
    const v = input?.[key];
    if (v === undefined || v === null || v === "******") return old[key] || "";
    return sanitizeText(v, limit);
  };
  return {
    id: sanitizeText(input?.id ?? old.id, 60) || ID("guest"),
    name: sanitizeText(input?.name, 40) || old.name || "嘉宾",
    role: sanitizeText(input?.role, 80) || old.role || "",
    hint: sanitizeText(input?.hint, 240) || old.hint || "",
    adapter,
    endpoint,
    model: sanitizeText(input?.model ?? old.model, 120) || "",
    apiKey: keepSecret("apiKey", 200),
    command: sanitizeText(input?.command ?? old.command, 300) || "",
    args: Array.isArray(input?.args)
      ? input.args.slice(0, 20).map((a) => String(a).slice(0, 2000))
      : Array.isArray(old.args)
        ? old.args
        : [],
    cwd: sanitizeText(input?.cwd ?? old.cwd, 400) || "",
    // 模型路由候选：主端点失败或角色更适合小模型时，自动切到其他本机端点
    routes: (Array.isArray(input?.routes)
      ? input.routes
      : Array.isArray(old.routes)
        ? old.routes
        : []
    )
      .slice(0, 4)
      .map((r) => {
        const routeEndpoint = sanitizeText(r?.endpoint, 300);
        const routeAdapter = ADAPTER_TYPES.includes(r?.adapter) ? r.adapter : "openai-http";
        if (
          (routeAdapter === "openai-http" || routeAdapter === "ollama-http") &&
          routeEndpoint &&
          !isLoopbackUrl(routeEndpoint)
        )
          throw new Error("模型路由端点只允许本机回环地址（127.0.0.1 / localhost）");
        return {
          adapter: routeAdapter,
          endpoint: routeEndpoint,
          model: sanitizeText(r?.model, 120),
          capability: sanitizeText(r?.capability, 30),
          label: sanitizeText(r?.label, 40),
        };
      }),
    // CLI 子进程额外允许继承的环境变量；默认白名单之外必须显式声明
    envAllowlist: cleanEnvAllowlist(
      Array.isArray(input?.envAllowlist) ? input.envAllowlist : old.envAllowlist,
    ),
    // join 嘉宾的令牌随配置持久化，重启后 MCP 配置仍然有效
    joinToken: adapter === "join" ? old.joinToken || randomBytes(18).toString("hex") : "",
  };
}

/**
 * CLI 子进程可显式放行的环境变量名。
 * 只保留形状合法的键名（字母/数字/下划线），去重并修成大写，
 * 挡掉 NODE_OPTIONS 这类能改变子进程启动行为的变量——白名单是为了收窄继承面，
 * 放行这些等于把子进程的执行环境交回给配置方。
 */
const ENV_DENY = [
  "NODE_OPTIONS",
  "NODE_REPL_EXTERNAL_MODULE",
  "ELECTRON_RUN_AS_NODE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "BASH_ENV",
];

function cleanEnvAllowlist(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const key = String(raw ?? "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) continue;
    if (ENV_DENY.includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= 32) break;
  }
  return out;
}

const NO_PROGRESS_RE =
  /无实质进展|没有实质进展|暂无实质进展|本轮无实质进展|无进展|没有进展|暂无进展|尚未完成|还没完成|未推进/;

/** 任务状态机：open → claimed → done → accepted / rejected（rejected 回到 open） */
const TASK_STATUSES = new Set(["open", "claimed", "done", "accepted", "rejected"]);
const TASK_ACTIONS = new Set(["create", "claim", "complete", "accept", "reject"]);

function sanitizeTask(input = {}, old = {}) {
  const status = TASK_STATUSES.has(input.status) ? input.status : old.status || "open";
  return {
    id: sanitizeText(input.id ?? old.id, 80) || ID("task"),
    title: sanitizeText(input.title ?? old.title, 120) || "未命名任务",
    project: sanitizeText(input.project ?? old.project, 80) || "",
    status,
    owner: sanitizeText(input.owner ?? old.owner, 40) || "",
    ownerId: sanitizeText(input.ownerId ?? old.ownerId, 60) || "",
    requestedBy: sanitizeText(input.requestedBy ?? old.requestedBy, 40) || "",
    artifact: sanitizeText(input.artifact ?? old.artifact, 400) || "",
    note: sanitizeText(input.note ?? old.note, 1000) || "",
    createdAt: Number(input.createdAt ?? old.createdAt) || Date.now(),
    updatedAt: Date.now(),
    claimedAt: Number(input.claimedAt ?? old.claimedAt) || 0,
    completedAt: Number(input.completedAt ?? old.completedAt) || 0,
  };
}

/**
 * 把嘉宾回复解析成「工作汇报」。
 * 支持三种写法：JSON、项目/内容两行、纯文本（当作普通发言）。
 * 返回 null = 普通发言；{ none:true } = 无进展不写入；{ project, content } = 汇报。
 */
function parseReport(raw) {
  const text = sanitizeText(raw, 4000);
  if (!text) return null;
  // 1) JSON：{"project":"...","content":"..."}
  try {
    const j = JSON.parse(text);
    if (j && typeof j === "object" && !Array.isArray(j)) {
      const project = sanitizeText(j.project ?? j.name ?? "", 80) || "未命名项目";
      const content = sanitizeText(j.content ?? j.work ?? j.text ?? "", 1000);
      if (!content || NO_PROGRESS_RE.test(content)) return { none: true };
      const taskId = sanitizeText(j.taskId ?? j.task, 80);
      const artifact = sanitizeText(j.artifact ?? j.path ?? j.file, 400);
      return { project, content, ...(taskId ? { taskId } : {}), ...(artifact ? { artifact } : {}) };
    }
  } catch {
    /* 不是 JSON，继续试文本格式 */
  }
  // 2) 项目：xxx / 内容：xxx（也接受「进展：」和竖线分隔）
  const pm = text.match(/项\s*目\s*[:：]\s*([^\n\r|]{1,80})/i);
  const cm =
    text.match(/内\s*容\s*[:：]\s*([\s\S]{1,1000})/i) ||
    text.match(/进\s*展\s*[:：]\s*([\s\S]{1,1000})/i) ||
    text.match(/\|\s*([\s\S]{1,1000})/i);
  if (pm || cm) {
    const content = sanitizeText(cm?.[1] ?? "", 1000);
    if (!content || NO_PROGRESS_RE.test(content)) return { none: true };
    const taskId = sanitizeText((text.match(/任\s*务\s*[:：]\s*(\S{1,80})/i) || [])[1], 80);
    const artifact = sanitizeText(
      (text.match(/产\s*物\s*[:：]\s*([^\n\r|]{1,400})/i) || [])[1],
      400,
    );
    return {
      project: sanitizeText(pm?.[1] ?? "", 80) || "未命名项目",
      content,
      ...(taskId ? { taskId } : {}),
      ...(artifact ? { artifact } : {}),
    };
  }
  // 3) 整段就是「无进展」这一类短回复
  if (text.length <= 60 && NO_PROGRESS_RE.test(text)) return { none: true };
  return null;
}

function buildPrompt(topic, round, transcript, p, tasks = []) {
  const line = (m, prefix = "") =>
    prefix +
    (m.kind === "error" ? "（系统）" : (m.speakerName || "某人") + "：") +
    sanitizeText(m.text ?? m.content, 180);
  const recent = transcript.slice(-4).map((m) => line(m));
  // 早期结论不再被固定窗口直接丢掉：按主题 / 身份 / 任务召回相关历史
  const query = [
    topic,
    p.name,
    p.role,
    p.hint,
    ...tasks.map((t) => t.title + " " + t.project),
  ].join(" ");
  const relevant = retrieveHistory(transcript.slice(0, -4), query, 4).map((m) =>
    line(m, "（历史）"),
  );
  return [
    "项目群主题：" + topic,
    "当前第 " + round + " 轮，你有 1 次汇报机会。",
    "你的身份：" + p.name + (p.role ? "（" + p.role + "）" : ""),
    p.hint ? "发言风格：" + p.hint : "",
    "要求：只汇报你真正完成或推进的工作，严格用两行格式输出，不要写其他内容：",
    "项目：项目名",
    "内容：这次做了什么（一句话，不超过 180 字）",
    "若完成了群里已列出的任务，再加两行：任务：任务ID / 产物：文件或链接（可省）。",
    "如果这一轮没有实质进展，只输出四个字：无实质进展。不要凑字数、不要复述主题。",
    tasks.length
      ? "当前任务（认领后完成才能在汇报里带任务ID，主持人会验收）：\n" +
        tasks
          .slice(0, 5)
          .map(
            (t) =>
              t.id +
              " · " +
              t.title +
              " · " +
              (t.status === "open"
                ? "待认领"
                : t.status === "claimed"
                  ? t.owner + " 进行中"
                  : t.status),
          )
          .join("\n")
      : "",
    recent.length
      ? "群里最近的消息（供你对齐，避免报同一件事）：\n" + recent.join("\n")
      : "你是本轮第一个汇报的人，直接开始。",
    relevant.length
      ? "按主题检索到的早期记录（引用时说明来源，不要重复已完成的结论）：\n" + relevant.join("\n")
      : "",
    "现在请汇报：",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 启动预热：把存档里引用的密钥密文并行异步解密并返回缓存（ref → 明文）。
 * DPAPI 解密要拉起 PowerShell 子进程，同步调用会卡住主进程事件循环；
 * 先异步预热，再把缓存交给 createRoundtable({ warmSecrets })，同步 load() 只命中内存缓存。
 */
export async function prewarmRoundtableSecrets(dirPath, opts = {}) {
  const onLog = opts.onLog || (() => {});
  const seed = new Map();
  let store = null;
  try {
    store = createRoundtableStore(dirPath, { onLog });
    const raw = store.load().config || {};
    const refs = new Set();
    for (const p of Array.isArray(raw.participants) ? raw.participants : []) {
      for (const key of ["apiKey", "joinToken"]) {
        const v = p?.[key];
        if (typeof v === "string" && isSecretRef(v)) refs.add(v);
      }
    }
    if (!refs.size) return seed;
    const vault = createSecretVault(dirPath, { onLog });
    await Promise.all(
      [...refs].map(async (ref) => {
        const plain = await vault.openAsync(ref);
        if (plain) seed.set(ref, plain);
      }),
    );
  } catch (e) {
    onLog("预热圆桌保险库失败：" + (e?.message || e));
  } finally {
    try {
      store?.close?.();
    } catch {
      /* 忽略关闭失败 */
    }
  }
  return seed;
}

export function createRoundtable(opts = {}) {
  const dir = () =>
    (typeof opts.userDataDir === "function" ? opts.userDataDir() : opts.userDataDir) ||
    process.cwd();
  const onLog = opts.onLog || (() => {});
  // W6：商店版禁用外部 CLI 智能体。默认允许，保证 NSIS / 测试行为不变。
  const allowCli = opts.allowCli !== false;
  const cliPolicy = { allowCli };
  const store = createRoundtableStore(dir(), { onLog });
  const vault = createSecretVault(dir(), { onLog, seed: opts.warmSecrets });
  const emit = opts.emit || (() => {});
  const fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
  // 自定义 fetchImpl 的测试环境默认不探测，避免把聊天响应当成 /models；
  // 需要验证探测时显式传 probeFetch。
  const probeFetch =
    opts.probeFetch ||
    (opts.fetchImpl
      ? async () => {
          throw new Error("探测未启用");
        }
      : fetchImpl);
  const router = createModelRouter(probeFetch, onLog, {
    load: () => store.getJson("routerCooldown", {}),
    save: (value) => store.setJson("routerCooldown", value),
  });
  const root = opts.root || process.cwd();
  const waitTimeoutMs = Number(opts.waitTimeoutMs) || 5 * 60 * 1000;
  const safeEmit = () => {
    try {
      emit(stateForUI());
    } catch (e) {
      onLog("推送状态失败：" + e?.message);
    }
  };
  const eventListeners = new Set();
  const notify = (type, payload = {}) => {
    const event = { type, at: Date.now(), ...payload };
    try {
      (opts.emitEvent || (() => {}))(event);
    } catch (e) {
      onLog("推送协作事件失败：" + e?.message);
    }
    for (const listener of eventListeners) {
      try {
        listener(event);
      } catch (e) {
        onLog("推送协作事件失败：" + e?.message);
      }
    }
  };

  let cfg = { topic: "", rounds: 2, participants: [] };
  let messages = [];
  let tasks = [];
  let stats = { turns: 0, reports: 0, errors: 0, startedAt: 0, finishedAt: 0 };
  let enabled = false;
  let running = false;
  let paused = false;
  let checkpoint = null; // { round, index }：暂停/崩溃后从这里继续
  let resumable = false; // 进程重启后发现了未完成断点
  let controller = null;
  let pauseController = null;
  let runGen = 0;
  let host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "", streaming: null };
  const waiters = new Map(); // participantId -> { resolve }
  // 幂等键持久化到 SQLite：消除网络重试造成的重复发言/汇报，进程重启后仍有效。
  // scope 按用途隔离（say/report），key 按群+嘉宾隔离，容量由 store 修剪到 500。
  const IDEM_SAY = "say";
  const IDEM_REPORT = "report";

  function save(options = {}) {
    try {
      const cp = Object.prototype.hasOwnProperty.call(options, "checkpoint")
        ? options.checkpoint
        : checkpoint;
      store.saveConfig({
        ...cfg,
        participants: cfg.participants.map((p) => ({
          ...p,
          apiKey: vault.seal(p.apiKey),
          joinToken: vault.seal(p.joinToken),
        })),
      });
      store.saveStats(stats);
      store.saveTasks(tasks);
      store.saveRuntime({ checkpoint: cp, paused: !!paused, savedAt: Date.now() });
    } catch (e) {
      onLog("存档失败：" + e?.message);
    }
  }

  function load() {
    try {
      const data = store.load();
      const raw = data.config || {};
      let sealedMigration = false;
      cfg = {
        topic: sanitizeText(raw.topic, 500),
        rounds: clampRound(raw.rounds),
        participants: (Array.isArray(raw.participants) ? raw.participants : [])
          .slice(0, 12)
          .map((p) => {
            // joinToken 存在存档里（可能是 vault: 引用），sanitizeParticipant 只从 old 继承；
            // 不传会让 join 嘉宾每次启动都重新生成令牌，并触发一次同步 DPAPI 加密迁移。
            const clean = sanitizeParticipant(p, {
              joinToken: typeof p?.joinToken === "string" ? p.joinToken : "",
            });
            // 旧存档里的明文密钥首次读取后立刻迁进保险库，配置只留 vault: 引用
            for (const key of ["apiKey", "joinToken"]) {
              if (clean[key] && !isSecretRef(clean[key])) sealedMigration = true;
              clean[key] = vault.open(clean[key]);
            }
            return clean;
          }),
      };
      messages = (Array.isArray(data.messages) ? data.messages : []).slice(-MAX_MESSAGES);
      stats = { ...stats, ...(data.stats || {}) };
      tasks = (Array.isArray(data.tasks) ? data.tasks : [])
        .slice(0, 60)
        .map((t) => sanitizeTask(t));
      const cp = data.runtime?.checkpoint;
      if (cp && Number.isFinite(Number(cp.round)) && Number.isFinite(Number(cp.index))) {
        checkpoint = { round: Number(cp.round), index: Number(cp.index) };
        resumable = true;
      }
      if (sealedMigration) save();
    } catch (e) {
      onLog("读取存档失败：" + e?.message);
    }
  }

  function stateForUI() {
    const hub = typeof opts.hubInfo === "function" ? opts.hubInfo() || {} : {};
    return {
      version: 1,
      enabled,
      running,
      paused,
      resumable,
      checkpoint: checkpoint ? { ...checkpoint } : null,
      topic: cfg.topic,
      rounds: cfg.rounds,
      participants: cfg.participants.map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        hint: p.hint,
        adapter: p.adapter,
        endpoint: p.endpoint,
        model: p.model,
        command: p.command,
        args: p.args,
        envAllowlist: p.envAllowlist || [],
        hasKey: !!p.apiKey,
        hasToken: !!p.joinToken,
        capability: capabilityOf(p),
        routing: router.describe(candidatesOf(p)),
      })),
      messages: messages.slice(-200).map((m) => ({ ...m })),
      tasks: tasks.slice(-60).map((t) => ({ ...t })),
      host: { ...host },
      stats: { ...stats },
      hub: {
        baseUrl: hub.baseUrl || "",
        infoPath: hub.infoPath || "",
        hasToken: !!hub.token,
        port: Number(hub.port) || 0,
        defaultPort: Number(hub.defaultPort) || 0,
        portFallback: !!hub.portFallback,
      },
    };
  }

  function addMessage(m) {
    const msg = {
      id: ID("msg"),
      at: Date.now(),
      round: host.currentRound || 0,
      seq: messages.length + 1,
      speakerId: "",
      speakerName: "系统",
      kind: "system",
      text: "",
      ...m,
    };
    messages.push(msg);
    if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES);
    try {
      store.appendMessage(msg);
    } catch (e) {
      onLog("消息存档失败：" + e?.message);
    }
    notify("message", {
      messageId: msg.id,
      kind: msg.kind,
      speakerName: msg.speakerName,
      text: sanitizeText(msg.text, 160),
    });
    safeEmit();
    return msg;
  }

  function setEnabled(v) {
    enabled = !!v;
    if (!enabled) stop();
    save();
    safeEmit();
    return stateForUI();
  }

  function setConfig(patch = {}) {
    if (patch.topic !== undefined) cfg.topic = sanitizeText(patch.topic, 500);
    if (patch.rounds !== undefined) cfg.rounds = clampRound(patch.rounds);
    if (Array.isArray(patch.participants)) {
      if (patch.participants.length > 12) throw new Error("圆桌最多 12 位嘉宾");
      const oldById = new Map(cfg.participants.map((p) => [p.id, p]));
      cfg.participants = patch.participants.map((p) => {
        const old = oldById.get(String(p?.id || ""));
        const next = sanitizeParticipant(p, old || {}, cliPolicy);
        oldById.delete(next.id);
        return next;
      });
    }
    save();
    safeEmit();
    return stateForUI();
  }

  function addParticipant(input = {}) {
    if (cfg.participants.length >= 12) throw new Error("圆桌最多 12 位嘉宾");
    const p = sanitizeParticipant(input, {}, cliPolicy);
    cfg.participants.push(p);
    save();
    safeEmit();
    return {
      ...stateForUI().participants.find((x) => x.id === p.id),
      participantId: p.id,
      token: p.joinToken,
    };
  }

  function removeParticipant(id) {
    cfg.participants = cfg.participants.filter((p) => p.id !== String(id));
    save();
    safeEmit();
    return stateForUI();
  }

  /** 等待嘉宾发言：返回 { text, reason }，reason 区分回答 / 超时 / 暂停 / 停止 */
  function waitFor(id, signal) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value, reason = "answered") => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          signal?.removeEventListener?.("abort", onAbort);
        } catch {}
        waiters.delete(id);
        resolve({ text: String(value || ""), reason });
      };
      const onAbort = () => finish(null, paused ? "paused" : "stopped");
      const timer = setTimeout(() => finish(null, "timeout"), waitTimeoutMs);
      waiters.set(id, { resolve: finish });
      signal?.addEventListener?.("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  function answer(participantId, text) {
    const w = waiters.get(String(participantId));
    if (!w) return { ok: false, error: "当前没有等待这位嘉宾发言" };
    const cleaned = sanitizeText(text, 4000);
    if (!cleaned) return { ok: false, error: "回复内容为空" };
    w.resolve(cleaned);
    return { ok: true };
  }

  function answerByToken(token, text, idempotencyKey = "") {
    const p = cfg.participants.find((x) => x.joinToken && x.joinToken === String(token || ""));
    if (!p) return { ok: false, error: "无效的嘉宾令牌" };
    const key = idempotencyKey ? p.id + "\u0000" + sanitizeText(idempotencyKey, 120) : "";
    if (key) {
      const hit = store.getIdem(IDEM_SAY, key);
      if (hit) {
        return {
          ok: true,
          duplicate: true,
          participantId: hit.participantId || p.id,
          note: "重复请求，已忽略",
        };
      }
    }
    const r = answer(p.id, text);
    if (r.ok && key) store.rememberIdem(IDEM_SAY, key, { participantId: p.id });
    return r;
  }

  function findParticipantByToken(token) {
    if (!token) return null;
    return cfg.participants.find((x) => x.joinToken && x.joinToken === String(token)) || null;
  }

  /** 桥接 Agent 改自己的群名片：只允许改展示名 / 职务 / 风格，不能改 id / 令牌 / 接入方式 */
  function updateParticipantByToken(tokenOrInput, patch = {}) {
    // 兼容两种调用：updateParticipantByToken(token, patch) 与 (input)（HTTP 桥用后者）
    const token =
      tokenOrInput && typeof tokenOrInput === "object" ? tokenOrInput.token : tokenOrInput;
    const fields = tokenOrInput && typeof tokenOrInput === "object" ? tokenOrInput : patch;
    const p = findParticipantByToken(token);
    if (!p) return { ok: false, error: "无效的嘉宾令牌" };
    const allowed = {};
    for (const key of ["name", "role", "hint"]) {
      if (fields[key] !== undefined) allowed[key] = fields[key];
    }
    Object.assign(p, sanitizeParticipant({ ...p, ...allowed, id: p.id, adapter: p.adapter }, p));
    save();
    safeEmit();
    return { ok: true, participantId: p.id, name: p.name, role: p.role, hint: p.hint };
  }

  function userSay(text) {
    addMessage({
      speakerId: "user",
      speakerName: "你",
      kind: "user",
      text: sanitizeText(text, 4000),
    });
    return { ok: true };
  }

  function taskList() {
    return tasks.slice(-60).map((t) => ({ ...t }));
  }

  function claimIdentity(input = {}) {
    const p = findParticipantByToken(input.token);
    return {
      name: sanitizeText(input.name ?? p?.name ?? "", 40),
      ownerId: sanitizeText(input.ownerId ?? p?.id ?? "", 60),
    };
  }

  /**
   * 任务状态机：创建 → 认领 → 完工 → 主持人验收。
   * 同一任务被两人认领 / 完工会被拒绝，主持人会在群里看到冲突提示。
   */
  function taskAction(input = {}) {
    const action = sanitizeText(input.action, 20);
    if (!TASK_ACTIONS.has(action)) return { ok: false, error: "未知任务操作：" + action };
    const id = sanitizeText(input.taskId ?? input.id, 80);
    const task = id ? tasks.find((t) => t.id === id) : null;
    const who = claimIdentity(input);
    const actor = who.name || "主持人";
    const silent = !!input.silent;

    if (action === "create") {
      const title = sanitizeText(input.title ?? input.task, 120);
      if (!title) return { ok: false, error: "任务标题不能为空" };
      const project = sanitizeText(input.project, 80);
      const duplicate = tasks.find(
        (t) =>
          t.title === title &&
          t.project === project &&
          (t.status === "open" || t.status === "claimed"),
      );
      if (duplicate) return { ok: true, task: { ...duplicate }, duplicate: true };
      if (tasks.length >= 60) tasks.shift();
      const created = sanitizeTask({
        title,
        project,
        requestedBy: actor,
        note: input.note,
      });
      tasks.push(created);
      if (!silent)
        addMessage({
          speakerId: "host",
          speakerName: "主持人",
          kind: "host",
          text: "【新任务】" + created.id + " · " + created.title + "（" + actor + " 提出）",
        });
    } else {
      if (!task) return { ok: false, error: "任务不存在：" + id };
      if (action === "claim") {
        if (task.status === "done" || task.status === "accepted")
          return { ok: false, error: "任务已完工，不能重复认领" };
        if (task.owner && task.owner !== actor)
          return { ok: false, error: "任务已被 " + task.owner + " 认领", conflict: true };
        task.status = "claimed";
        task.owner = actor;
        task.ownerId = who.ownerId;
        task.claimedAt = Date.now();
        task.note = sanitizeText(input.note ?? task.note, 1000);
      } else if (action === "complete") {
        if (task.owner && task.owner !== actor)
          return {
            ok: false,
            error: "任务归属 " + task.owner + "，不能由 " + actor + " 完工",
            conflict: true,
          };
        if (task.status === "accepted") return { ok: false, error: "任务已验收，无需重复完工" };
        if (task.status === "open") {
          task.status = "claimed";
          task.owner = actor;
          task.ownerId = who.ownerId;
          task.claimedAt = Date.now();
        }
        task.status = "done";
        task.artifact = sanitizeText(input.artifact ?? task.artifact, 400);
        task.note = sanitizeText(input.note ?? task.note, 1000);
        task.completedAt = Date.now();
      } else {
        if (task.status !== "done" && task.status !== "rejected")
          return {
            ok: false,
            error: "只有已完工的任务可以" + (action === "accept" ? "验收" : "驳回"),
          };
        task.status = action === "accept" ? "accepted" : "open";
        if (action === "reject") {
          task.owner = "";
          task.ownerId = "";
          task.claimedAt = 0;
          task.completedAt = 0;
        }
        task.note = sanitizeText(input.note ?? task.note, 1000);
      }
      task.updatedAt = Date.now();
      if (!silent) {
        const verb =
          action === "claim"
            ? "认领"
            : action === "complete"
              ? "完工待验收"
              : action === "accept"
                ? "已验收"
                : "被驳回，重新开放";
        addMessage({
          speakerId: "host",
          speakerName: "主持人",
          kind: "host",
          text:
            "【任务" +
            verb +
            "】" +
            task.id +
            " · " +
            task.title +
            "（" +
            actor +
            "）" +
            (task.artifact ? " · 产物：" + task.artifact : ""),
        });
      }
    }
    save();
    const resultTask = action === "create" ? tasks.slice(-1)[0] : task;
    notify("task", { action, taskId: resultTask.id, status: resultTask.status, actor });
    safeEmit();
    return { ok: true, task: { ...resultTask } };
  }

  /** 外部 Agent 干完活主动汇报：不占用发言轮次，随时可调用 */
  function reportWork(input = {}) {
    const name = sanitizeText(input.name, 40) || "外部 Agent";
    const project = sanitizeText(input.project, 80) || "未命名项目";
    const raw = sanitizeText(input.content ?? input.text, 2000);
    if (!raw) return { ok: false, error: "工作内容为空" };
    if (NO_PROGRESS_RE.test(raw) && raw.length <= 60)
      return { ok: false, error: "没有实质进展，不写入群" };
    const key = input.idempotencyKey
      ? name + "\u0000" + sanitizeText(input.idempotencyKey, 120)
      : "";
    if (key) {
      const hit = store.getIdem(IDEM_REPORT, key);
      if (hit) return { ok: true, duplicate: true, messageId: hit.messageId };
    }
    // 带 taskId 的汇报直接进入任务状态机；归属冲突不吞掉汇报，而是在群里显式提示
    let taskResult = null;
    const taskId = sanitizeText(input.taskId, 80);
    if (taskId) {
      taskResult = taskAction({
        action: "complete",
        taskId,
        name,
        ownerId: input.ownerId,
        token: input.token,
        artifact: input.artifact,
        note: raw,
        silent: true,
      });
      if (!taskResult.ok) {
        addMessage({
          speakerId: "host",
          speakerName: "主持人",
          kind: "host",
          text: "【任务冲突】" + name + " 汇报了 " + taskId + "：" + taskResult.error,
        });
      }
    }
    stats.reports++;
    const msg = addMessage({
      speakerId: "external:" + name,
      speakerName: name,
      kind: "report",
      project,
      content: raw,
      text: raw,
      via: "external",
      ...(taskId ? { taskId } : {}),
      ...(taskResult?.ok ? { taskStatus: "done" } : {}),
      ...(taskResult && !taskResult.ok ? { taskConflict: true } : {}),
      ...(input.artifact ? { artifact: sanitizeText(input.artifact, 400) } : {}),
    });
    if (key) store.rememberIdem(IDEM_REPORT, key, { messageId: msg.id });
    return { ok: true, messageId: msg.id };
  }

  /** 停止信号与暂停信号合并：暂停中断当前等待/推理，但保留断点 */
  function combinedSignal(a, b) {
    if (!b) return a;
    if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b.signal]);
    const ctl = new AbortController();
    const relay = (s) => {
      if (s.aborted) ctl.abort(s.reason);
      else s.addEventListener("abort", () => ctl.abort(s.reason), { once: true });
    };
    relay(a);
    relay(b.signal);
    return ctl.signal;
  }

  function candidatesOf(p) {
    return [
      {
        adapter: p.adapter,
        endpoint: p.endpoint,
        model: p.model,
        label: "主端点",
      },
      ...(Array.isArray(p.routes) ? p.routes : []),
    ];
  }

  /** 按角色能力偏好选端点；失败自动降级到下一个健康候选 */
  async function invokeWithFallback(p, prompt, ctx) {
    const candidates = candidatesOf(p);
    void router.probeAll(candidates);
    const ordered = router.orderCandidates(candidates, p);
    let last = null;
    for (const c of ordered) {
      if (ctx.signal?.aborted || paused) break;
      const startLen = host.streaming?.text.length || 0;
      try {
        const text = await invokeAdapter(
          { ...p, adapter: c.adapter, endpoint: c.endpoint, model: c.model },
          prompt,
          ctx,
        );
        router.clearFailure(c);
        return { text, route: sanitizeText(c.label || c.model || c.adapter, 40) };
      } catch (e) {
        if (ctx.signal?.aborted || paused) throw e;
        router.markFailure(c);
        // 失败候选已经推进的打字机增量要撤回，不能混进下一条路线
        if (host.streaming) host.streaming.text = host.streaming.text.slice(0, startLen);
        last = e;
      }
    }
    throw last || new Error("没有可用的模型端点");
  }

  function releaseWaiters(reason) {
    for (const w of waiters.values()) {
      try {
        w.resolve(null, reason);
      } catch {}
    }
    waiters.clear();
  }

  function stop() {
    const wasActive = running || !!controller || !!checkpoint || resumable;
    runGen++;
    try {
      controller?.abort();
      pauseController?.abort();
    } catch {}
    releaseWaiters("stopped");
    controller = null;
    pauseController = null;
    running = false;
    paused = false;
    checkpoint = null;
    resumable = false;
    host.streaming = null;
    if (wasActive) {
      save({ checkpoint: null });
      notify("stopped");
      safeEmit();
    }
    return { ok: true };
  }

  /** 暂停：中断当前等待 / 推理，并把「轮次 + 嘉宾序号」持久化 */
  function pause() {
    if (!running || paused) return { ok: false, error: "当前没有正在进行的汇报" };
    paused = true;
    host.streaming = null;
    try {
      pauseController?.abort();
    } catch {}
    save();
    notify("paused", { checkpoint: checkpoint ? { ...checkpoint } : null });
    safeEmit();
    return { ok: true, checkpoint: checkpoint ? { ...checkpoint } : null };
  }

  /** 恢复：运行中从暂停点继续；进程重启后也能从 SQLite 里的断点继续 */
  function resume() {
    if (running && !paused) return { ok: false, error: "汇报正在进行中，无需恢复" };
    if (!paused && !resumable) return { ok: false, error: "没有可恢复的断点" };
    if (!cfg.participants.length) return { ok: false, error: "请先添加至少一位嘉宾" };
    paused = false;
    running = true;
    void run({ resume: true });
    return { ok: true };
  }

  async function run(options = {}) {
    const gen = ++runGen;
    const ctl = new AbortController();
    const pauseCtl = new AbortController();
    controller = ctl;
    pauseController = pauseCtl;
    const signal = combinedSignal(ctl.signal, pauseCtl);
    if (!options.resume) {
      stats = { turns: 0, reports: 0, errors: 0, startedAt: Date.now(), finishedAt: 0 };
      checkpoint = null;
      resumable = false;
    } else {
      resumable = false;
      notify("resumed", { checkpoint: checkpoint ? { ...checkpoint } : null });
    }
    let pausedHere = false;
    let lastStreamEmit = 0;

    try {
      for (let round = checkpoint?.round || 1; round <= cfg.rounds; round++) {
        const fromIndex = round === (checkpoint?.round || 1) ? checkpoint?.index || 0 : 0;
        for (let i = fromIndex; i < cfg.participants.length; i++) {
          if (ctl.signal.aborted) break;
          if (paused) {
            pausedHere = true;
            break;
          }
          const p = cfg.participants[i];
          checkpoint = { round, index: i };
          save();
          host.currentRound = round;
          host.waitingFor = p.id;
          host.waitingName = p.name;
          notify("turn", { round, participantId: p.id, name: p.name, adapter: p.adapter });
          safeEmit();

          const prompt = buildPrompt(cfg.topic, round, messages, p, taskList());
          let text = "",
            error = "",
            routeLabel = "";
          if (p.adapter === "manual" || p.adapter === "join") {
            const waited = await waitFor(p.id, signal);
            text = waited.text;
            if (waited.reason === "paused") pausedHere = true;
            else if (waited.reason === "timeout")
              error =
                "等待 " +
                p.name +
                " 发言超时（" +
                Math.round(waitTimeoutMs / 60000) +
                " 分钟），已跳过";
          } else {
            // 增量文本只进内存状态，不逐字写 SQLite；最终回复仍作为一条消息落盘
            host.streaming = { participantId: p.id, name: p.name, text: "" };
            safeEmit();
            try {
              const invoked = await invokeWithFallback(p, prompt, {
                signal,
                fetch: fetchImpl,
                root,
                allowCli,
                turn: stats.turns,
                onDelta: (delta) => {
                  if (!delta || paused || ctl.signal.aborted || !host.streaming) return;
                  host.streaming.text = String(host.streaming.text + delta)
                    .replace(/\0/g, "")
                    .slice(0, 4000);
                  const now = Date.now();
                  if (now - lastStreamEmit >= 120 || host.streaming.text.length < 120) {
                    lastStreamEmit = now;
                    notify("delta", {
                      round,
                      participantId: p.id,
                      name: p.name,
                      text: host.streaming.text,
                    });
                    safeEmit();
                  }
                },
              });
              text = invoked.text;
              routeLabel = invoked.route;
              if (text && text.wait) error = "该嘉宾类型需要人工/桥接发言，已跳过";
            } catch (e) {
              if (!paused && !ctl.signal.aborted) error = String(e?.message || e);
            } finally {
              host.streaming = null;
              safeEmit();
            }
          }

          if (paused) pausedHere = true;
          if (pausedHere || ctl.signal.aborted) break;
          if (error) {
            stats.errors++;
            addMessage({
              speakerId: p.id,
              speakerName: p.name,
              kind: "error",
              text: error,
              ...(routeLabel ? { route: routeLabel } : {}),
            });
          } else if (text) {
            stats.turns++;
            const report = parseReport(text);
            if (report?.none) {
              addMessage({
                speakerId: p.id,
                speakerName: p.name,
                kind: "skip",
                text: "本轮没有实质进展，跳过（不刷屏）",
              });
            } else if (report) {
              stats.reports++;
              let taskResult = null;
              if (report.taskId) {
                taskResult = taskAction({
                  action: "complete",
                  taskId: report.taskId,
                  name: p.name,
                  ownerId: p.id,
                  artifact: report.artifact,
                  note: report.content,
                  silent: true,
                });
                if (!taskResult.ok)
                  addMessage({
                    speakerId: "host",
                    speakerName: "主持人",
                    kind: "host",
                    text:
                      "【任务冲突】" +
                      p.name +
                      " 汇报了 " +
                      report.taskId +
                      "：" +
                      taskResult.error,
                  });
              }
              addMessage({
                speakerId: p.id,
                speakerName: p.name,
                kind: "report",
                project: report.project,
                content: report.content,
                text: report.content,
                ...(report.taskId ? { taskId: report.taskId } : {}),
                ...(taskResult?.ok ? { taskStatus: "done" } : {}),
                ...(taskResult && !taskResult.ok ? { taskConflict: true } : {}),
                ...(report.artifact ? { artifact: report.artifact } : {}),
                ...(routeLabel ? { route: routeLabel } : {}),
              });
            } else {
              addMessage({
                speakerId: p.id,
                speakerName: p.name,
                kind: "agent",
                text: sanitizeText(text, 4000),
                ...(routeLabel ? { route: routeLabel } : {}),
              });
            }
          }
          checkpoint = { round, index: i + 1 };
          save();
          host.waitingFor = "";
          host.waitingName = "";
          safeEmit();
        }
        if (pausedHere || ctl.signal.aborted) break;
        if (round < cfg.rounds) {
          addMessage({
            speakerId: "host",
            speakerName: "主持人",
            kind: "host",
            text: "第 " + round + " 轮结束。下一轮请回应刚才的观点，避免重复。",
          });
          checkpoint = { round: round + 1, index: 0 };
          save();
        }
      }
      if (!pausedHere && !ctl.signal.aborted) {
        const reports = messages.filter((m) => m.kind === "report");
        const points = reports.map(
          (m) =>
            m.speakerName + " · " + (m.project || "未命名项目") + "：" + sanitizeText(m.text, 90),
        );
        const done = tasks.filter((t) => t.status === "done").length;
        const accepted = tasks.filter((t) => t.status === "accepted").length;
        const open = tasks.filter((t) => t.status === "open" || t.status === "claimed").length;
        host.summary = reports.length
          ? "本群已完成 " + reports.length + " 项工作：\n" + points.join("\n")
          : "本次没有收到实质进展汇报。";
        if (tasks.length)
          host.summary +=
            "\n任务看板：待办 " + open + " · 待验收 " + done + " · 已验收 " + accepted;
        addMessage({
          speakerId: "host",
          speakerName: "群助手",
          kind: "host",
          text: "【群汇报结束】" + host.summary,
        });
        checkpoint = null;
        resumable = false;
        notify("finished", { summary: host.summary });
      }
    } catch (e) {
      onLog("圆桌运行异常：" + e?.message);
      addMessage({
        speakerId: "host",
        speakerName: "主持人",
        kind: "error",
        text: "圆桌中断：" + String(e?.message || e),
      });
    } finally {
      if (gen === runGen) {
        controller = null;
        pauseController = null;
        host.waitingFor = "";
        host.waitingName = "";
        host.streaming = null;
        if (pausedHere && !ctl.signal.aborted) {
          // 保持 running=true / paused=true，等待 resume
        } else {
          running = false;
          paused = false;
          checkpoint = null;
          resumable = false;
          stats.finishedAt = Date.now();
        }
        save({ checkpoint: pausedHere && !ctl.signal.aborted ? checkpoint : null });
        safeEmit();
      }
    }
  }

  function start(input = {}) {
    if (running) return { ok: false, error: "圆桌正在进行中" };
    if (!cfg.participants.length) return { ok: false, error: "请先添加至少一位嘉宾" };
    if (input.topic !== undefined)
      cfg.topic = sanitizeText(input.topic, 500) || cfg.topic || "未命名话题";
    if (input.rounds !== undefined) cfg.rounds = clampRound(input.rounds);
    if (!cfg.topic) cfg.topic = "未命名话题";
    messages = [];
    try {
      store.clearMessages();
    } catch (e) {
      onLog("清空消息存档失败：" + e?.message);
    }
    checkpoint = null;
    resumable = false;
    paused = false;
    host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "", streaming: null };
    addMessage({
      speakerId: "host",
      speakerName: "群助手",
      kind: "host",
      text:
        "「" +
        cfg.topic +
        "」群汇报开始。共 " +
        cfg.rounds +
        " 轮，" +
        cfg.participants.length +
        " 位成员依次汇报完成的工作；没有实质进展会跳过。",
    });
    running = true;
    notify("started", { topic: cfg.topic, rounds: cfg.rounds });
    safeEmit();
    void run();
    return { ok: true };
  }

  function clear() {
    stop();
    store.clearIdem();
    messages = [];
    tasks = [];
    try {
      store.clearMessages();
    } catch (e) {
      onLog("清空消息存档失败：" + e?.message);
    }
    host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "", streaming: null };
    stats = { turns: 0, reports: 0, errors: 0, startedAt: 0, finishedAt: 0 };
    save({ checkpoint: null });
    safeEmit();
    return stateForUI();
  }

  function connectText(context = {}) {
    const hub = typeof opts.hubInfo === "function" ? opts.hubInfo() || {} : {};
    if (!enabled || !hub.baseUrl || !hub.token)
      return "圆桌协作模式未开启。请先在面板里点「开启协作」。";
    const mcpPath = join(root, "electron", "roundtable", "mcp-server.mjs");
    const speakerToken = hub.tokens?.speaker || hub.token;
    const mcpEnv = {
      MB_RT_URL: hub.baseUrl,
      MB_RT_TOKEN: speakerToken,
      MB_RT_ADMIN_TOKEN: hub.token,
    };
    if (context.groupId) mcpEnv.MB_RT_GROUP = String(context.groupId);
    const mcp = {
      mcpServers: {
        "mini-browser-roundtable": {
          command: "node",
          args: [mcpPath],
          env: mcpEnv,
        },
      },
    };
    const joins = cfg.participants
      .filter((p) => p.joinToken)
      .map((p) => "  " + p.name + "：MB_RT_JOIN_TOKEN=" + p.joinToken);
    return [
      "Mini Browser · AI 工作项目群",
      "服务地址：" + hub.baseUrl,
      hub.portFallback && hub.defaultPort
        ? "（默认端口 " +
          hub.defaultPort +
          " 被占用，本次改用 " +
          hub.port +
          "；地址以本行为准，不要写死端口）"
        : "",
      "管理令牌（建群 / 启停 / 暂停恢复 / 用户插话）：" + hub.token,
      "发言令牌（入群 / 发言 / 汇报）：" + speakerToken,
      "只读令牌（状态 / 记录 / 群列表）：" + (hub.tokens?.observer || "（旧版本未提供）"),
      "连接信息文件：" + (hub.infoPath || "（见用户数据目录 roundtable-hub.json）"),
      "",
      "方式 A · 给支持 MCP 的桌面 Agent（WorkBuddy / Trae 等）加入这段配置：",
      JSON.stringify(mcp, null, 2),
      "（MB_RT_TOKEN 是发言令牌；只有需要建群 / 启停的工具才用 MB_RT_ADMIN_TOKEN。）",
      "",
      "方式 B · 任意程序用 HTTP 发言（以下用发言令牌）：",
      '  curl -H "X-MB-Roundtable-Token: ' + speakerToken + '" ' + hub.baseUrl + "/state",
      '  curl -H "X-MB-Roundtable-Token: ' +
        speakerToken +
        '" -H "Content-Type: application/json" ' +
        '-d \'{"name":"我的Agent","role":"观察员"}\' ' +
        hub.baseUrl +
        "/join",
      '  curl -H "X-MB-Roundtable-Token: ' +
        speakerToken +
        '" -H "Content-Type: application/json" ' +
        '-d \'{"token":"嘉宾令牌","text":"项目：XX\\n内容：完成了什么"}\' ' +
        hub.baseUrl +
        "/say",
      "方式 B2 · 干完活随时汇报（不占用发言轮次，无需 join）：",
      '  curl -H "X-MB-Roundtable-Token: ' +
        speakerToken +
        '" -H "Content-Type: application/json" ' +
        '-d \'{"name":"我的Agent","project":"项目名","content":"完成了什么"}\' ' +
        hub.baseUrl +
        "/report",
      context.groupId
        ? "当前项目群：ID " +
          context.groupId +
          " · " +
          (context.groupName || cfg.topic || "默认项目群") +
          "（工具调用传 group 参数，或在 MCP env 里设 MB_RT_GROUP）"
        : "",
      Array.isArray(context.groups) && context.groups.length
        ? "已有项目群：\n" +
          context.groups
            .map((g) => "  " + g.id + " · " + g.name + (g.active ? "（当前）" : ""))
            .join("\n")
        : "",
      joins.length ? "已登记的桥接嘉宾令牌（只在可信界面显示）：\n" + joins.join("\n") : "",
      "",
      "入群请先调 roundtable_join（name 与 role 必填）；要改群名片用 roundtable_profile，查看全部群用 roundtable_groups。",
      "方式 C · 没有开放接口的桌面 Agent：用面板里的「人工中转」，把提示词复制过去，再把回复粘回来。",
    ]
      .filter((x) => x !== "")
      .join("\n");
  }

  function help() {
    return {
      name: "Mini Browser · AI 工作项目群调度内核",
      adapters: ADAPTER_TYPES.slice(),
      endpoints: [
        "/health",
        "/state",
        "/transcript",
        "/groups",
        "/groups/switch",
        "/join",
        "/profile",
        "/say",
        "/report",
        "/tasks",
        "/task",
        "/start",
        "/stop",
        "/pause",
        "/resume",
        "/events",
        "/message",
      ],
      auth: "除 /health 外都要求 X-MB-Roundtable-Token；令牌分级 admin（全权）/ speaker（入群·发言·汇报）/ observer（只读）；/say 与 /profile 另需 /join 返回的嘉宾令牌",
      note: "服务只监听 127.0.0.1，开启必须由人在浏览器界面点按钮。多项目群用 group 参数指定；不传则用当前群。",
    };
  }

  load();
  return {
    stateForUI,
    setEnabled,
    setConfig,
    addParticipant,
    removeParticipant,
    start,
    stop,
    pause,
    resume,
    clear,
    answer,
    answerByToken,
    findByToken: findParticipantByToken,
    updateParticipantByToken,
    userSay,
    reportWork,
    taskList,
    taskAction,
    connectText,
    help,
    isEnabled: () => enabled,
    isRunning: () => running,
    save,
    storePath: () => store.dbPath,
    /** 仅给自检 / 迁移工具读取已解析令牌的配置（不经过 UI 或 HTTP） */
    rawConfig: () => ({
      ...store.rawConfig(),
      participants: (store.rawConfig()?.participants || []).map((p) => ({
        ...p,
        apiKey: vault.open(p.apiKey),
        joinToken: vault.open(p.joinToken),
      })),
    }),
    /** 仅给自检读取真正落盘的配置（令牌应为 vault: 引用） */
    storedConfig: () => store.rawConfig(),
    sealToken: (value) => vault.seal(value),
    vaultPath: () => vault.vaultPath,
    /** 仅自检：存档投影一致性报告 / 修复 / 路由冷却表 */
    verifyStore: () => store.verifyProjection(),
    repairStore: () => store.repairProjection(),
    routerCooldowns: () => router.cooldowns(),
    close: () => store.close(),
    subscribe(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  };
}
