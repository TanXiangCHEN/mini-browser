/**
 * 多 AI 圆桌 · 调度内核
 *
 * 职责：嘉宾配置、轮次调度、等待人工/外部 Agent 发言、主持人串场、
 * 消息留痕与本地存档。所有对外的状态快照都经过脱敏，密钥/令牌不下发 UI。
 *
 * 不依赖 Electron：可直接被自检脚本 import，也可以在 main 进程里单例使用。
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTER_TYPES, invokeAdapter, sanitizeText, isLoopbackUrl } from "./adapters.mjs";

const STORE_FILE = "roundtable.json";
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
function sanitizeParticipant(input, old = {}) {
  const adapter = ADAPTER_TYPES.includes(input?.adapter) ? input.adapter : old.adapter || "mock";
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
    // join 嘉宾的令牌随配置持久化，重启后 MCP 配置仍然有效
    joinToken: adapter === "join" ? old.joinToken || randomBytes(18).toString("hex") : "",
  };
}

/** 没进展就不刷屏：命中这些说法时不再写入群 */
const NO_PROGRESS_RE =
  /无实质进展|没有实质进展|暂无实质进展|本轮无实质进展|无进展|没有进展|暂无进展|尚未完成|还没完成|未推进/;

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
      return { project, content };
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
    return { project: sanitizeText(pm?.[1] ?? "", 80) || "未命名项目", content };
  }
  // 3) 整段就是「无进展」这一类短回复
  if (text.length <= 60 && NO_PROGRESS_RE.test(text)) return { none: true };
  return null;
}

function buildPrompt(topic, round, transcript, p) {
  const recent = transcript
    .slice(-6)
    .map(
      (m) =>
        (m.kind === "error" ? "（系统）" : (m.speakerName || "某人") + "：") +
        sanitizeText(m.text, 180),
    );
  return [
    "项目群主题：" + topic,
    "当前第 " + round + " 轮，你有 1 次汇报机会。",
    "你的身份：" + p.name + (p.role ? "（" + p.role + "）" : ""),
    p.hint ? "发言风格：" + p.hint : "",
    "要求：只汇报你真正完成或推进的工作，严格用两行格式输出，不要写其他内容：",
    "项目：项目名",
    "内容：这次做了什么（一句话，不超过 180 字）",
    "如果这一轮没有实质进展，只输出四个字：无实质进展。不要凑字数、不要复述主题。",
    recent.length
      ? "群里最近的消息（供你对齐，避免报同一件事）：\n" + recent.join("\n")
      : "你是本轮第一个汇报的人，直接开始。",
    "现在请汇报：",
  ]
    .filter(Boolean)
    .join("\n");
}

export function createRoundtable(opts = {}) {
  const dir = () =>
    (typeof opts.userDataDir === "function" ? opts.userDataDir() : opts.userDataDir) ||
    process.cwd();
  const storePath = () => join(dir(), STORE_FILE);
  const emit = opts.emit || (() => {});
  const onLog = opts.onLog || (() => {});
  const fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
  const root = opts.root || process.cwd();
  const waitTimeoutMs = Number(opts.waitTimeoutMs) || 5 * 60 * 1000;
  const safeEmit = () => {
    try {
      emit(stateForUI());
    } catch (e) {
      onLog("推送状态失败：" + e?.message);
    }
  };

  let cfg = { topic: "", rounds: 2, participants: [] };
  let messages = [];
  let stats = { turns: 0, reports: 0, errors: 0, startedAt: 0, finishedAt: 0 };
  let enabled = false;
  let running = false;
  let controller = null;
  let host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "" };
  const waiters = new Map(); // participantId -> { resolve }

  function save() {
    try {
      const d = dir();
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
      writeFileSync(
        storePath(),
        JSON.stringify(
          {
            version: 1,
            config: cfg,
            messages: messages.slice(-MAX_MESSAGES),
            stats,
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch (e) {
      onLog("存档失败：" + e?.message);
    }
  }

  function load() {
    try {
      if (!existsSync(storePath())) return;
      const data = JSON.parse(readFileSync(storePath(), "utf8"));
      if (data?.version !== 1) return;
      const raw = data.config || {};
      cfg = {
        topic: sanitizeText(raw.topic, 500),
        rounds: clampRound(raw.rounds),
        participants: (Array.isArray(raw.participants) ? raw.participants : [])
          .slice(0, 12)
          .map((p) => sanitizeParticipant(p, {})),
      };
      messages = (Array.isArray(data.messages) ? data.messages : []).slice(-MAX_MESSAGES);
      stats = { ...stats, ...(data.stats || {}) };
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
        hasKey: !!p.apiKey,
        hasToken: !!p.joinToken,
      })),
      messages: messages.slice(-200).map((m) => ({ ...m })),
      host: { ...host },
      stats: { ...stats },
      hub: {
        baseUrl: hub.baseUrl || "",
        infoPath: hub.infoPath || "",
        hasToken: !!hub.token,
      },
    };
  }

  function addMessage(m) {
    messages.push({
      id: ID("msg"),
      at: Date.now(),
      round: host.currentRound || 0,
      seq: messages.length + 1,
      speakerId: "",
      speakerName: "系统",
      kind: "system",
      text: "",
      ...m,
    });
    if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES);
    save();
    safeEmit();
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
        const next = sanitizeParticipant(p, old || {});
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
    const p = sanitizeParticipant(input, {});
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

  function waitFor(id, signal) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          signal?.removeEventListener?.("abort", onAbort);
        } catch {}
        waiters.delete(id);
        resolve(value);
      };
      const onAbort = () => finish(null);
      const timer = setTimeout(() => finish(null), waitTimeoutMs);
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

  function answerByToken(token, text) {
    const p = cfg.participants.find((x) => x.joinToken && x.joinToken === String(token || ""));
    if (!p) return { ok: false, error: "无效的嘉宾令牌" };
    return answer(p.id, text);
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

  /** 外部 Agent 干完活主动汇报：不占用发言轮次，随时可调用 */
  function reportWork(input = {}) {
    const name = sanitizeText(input.name, 40) || "外部 Agent";
    const project = sanitizeText(input.project, 80) || "未命名项目";
    const raw = sanitizeText(input.content ?? input.text, 2000);
    if (!raw) return { ok: false, error: "工作内容为空" };
    if (NO_PROGRESS_RE.test(raw) && raw.length <= 60)
      return { ok: false, error: "没有实质进展，不写入群" };
    stats.reports++;
    addMessage({
      speakerId: "external:" + name,
      speakerName: name,
      kind: "report",
      project,
      content: raw,
      text: raw,
      via: "external",
    });
    return { ok: true };
  }

  function stop() {
    if (!running && !controller) return { ok: true };
    try {
      controller?.abort();
    } catch {}
    for (const w of waiters.values()) {
      try {
        w.resolve(null);
      } catch {}
    }
    waiters.clear();
    return { ok: true };
  }

  async function run() {
    const ctl = new AbortController();
    controller = ctl;
    stats = { turns: 0, errors: 0, startedAt: Date.now(), finishedAt: 0 };
    try {
      for (let round = 1; round <= cfg.rounds && !ctl.signal.aborted; round++) {
        for (const p of cfg.participants) {
          if (ctl.signal.aborted) break;
          host.currentRound = round;
          host.waitingFor = p.id;
          host.waitingName = p.name;
          safeEmit();

          const prompt = buildPrompt(cfg.topic, round, messages, p);
          let text = "",
            error = "";
          if (p.adapter === "manual" || p.adapter === "join") {
            text = await waitFor(p.id, ctl.signal);
            if (text === null)
              error = ctl.signal.aborted
                ? "圆桌已停止"
                : "等待 " + p.name + " 发言超时（5 分钟），已跳过";
          } else {
            try {
              text = await invokeAdapter(p, prompt, {
                signal: ctl.signal,
                fetch: fetchImpl,
                root,
                turn: stats.turns,
              });
              if (text && text.wait) error = "该嘉宾类型需要人工/桥接发言，已跳过";
            } catch (e) {
              error = String(e?.message || e);
            }
          }

          if (ctl.signal.aborted) break;
          if (error) {
            stats.errors++;
            addMessage({ speakerId: p.id, speakerName: p.name, kind: "error", text: error });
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
              addMessage({
                speakerId: p.id,
                speakerName: p.name,
                kind: "report",
                project: report.project,
                content: report.content,
                text: report.content,
              });
            } else {
              addMessage({
                speakerId: p.id,
                speakerName: p.name,
                kind: "agent",
                text: sanitizeText(text, 4000),
              });
            }
          }
          host.waitingFor = "";
          host.waitingName = "";
          safeEmit();
        }
        if (round < cfg.rounds && !ctl.signal.aborted) {
          addMessage({
            speakerId: "host",
            speakerName: "主持人",
            kind: "host",
            text: "第 " + round + " 轮结束。下一轮请回应刚才的观点，避免重复。",
          });
        }
      }
      if (!ctl.signal.aborted) {
        const reports = messages.filter((m) => m.kind === "report");
        const points = reports.map(
          (m) =>
            m.speakerName + " · " + (m.project || "未命名项目") + "：" + sanitizeText(m.text, 90),
        );
        host.summary = reports.length
          ? "本群已完成 " + reports.length + " 项工作：\n" + points.join("\n")
          : "本次没有收到实质进展汇报。";
        addMessage({
          speakerId: "host",
          speakerName: "群助手",
          kind: "host",
          text: "【群汇报结束】" + host.summary,
        });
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
      running = false;
      controller = null;
      stats.finishedAt = Date.now();
      host.waitingFor = "";
      host.waitingName = "";
      save();
      safeEmit();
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
    host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "" };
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
    safeEmit();
    void run();
    return { ok: true };
  }

  function clear() {
    stop();
    messages = [];
    host = { currentRound: 0, waitingFor: "", waitingName: "", summary: "" };
    stats = { turns: 0, errors: 0, startedAt: 0, finishedAt: 0 };
    save();
    safeEmit();
    return stateForUI();
  }

  function connectText(context = {}) {
    const hub = typeof opts.hubInfo === "function" ? opts.hubInfo() || {} : {};
    if (!enabled || !hub.baseUrl || !hub.token)
      return "圆桌协作模式未开启。请先在面板里点「开启协作」。";
    const mcpPath = join(root, "electron", "roundtable", "mcp-server.mjs");
    const mcpEnv = { MB_RT_URL: hub.baseUrl, MB_RT_TOKEN: hub.token };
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
      "连接令牌：" + hub.token,
      "连接信息文件：" + (hub.infoPath || "（见用户数据目录 roundtable-hub.json）"),
      "",
      "方式 A · 给支持 MCP 的桌面 Agent（WorkBuddy / Trae 等）加入这段配置：",
      JSON.stringify(mcp, null, 2),
      "",
      "方式 B · 任意程序用 HTTP 发言：",
      '  curl -H "X-MB-Roundtable-Token: ' + hub.token + '" ' + hub.baseUrl + "/state",
      '  curl -H "X-MB-Roundtable-Token: ' +
        hub.token +
        '" -H "Content-Type: application/json" ' +
        '-d \'{"name":"我的Agent","role":"观察员"}\' ' +
        hub.baseUrl +
        "/join",
      '  curl -H "X-MB-Roundtable-Token: ' +
        hub.token +
        '" -H "Content-Type: application/json" ' +
        '-d \'{"token":"嘉宾令牌","text":"项目：XX\\n内容：完成了什么"}\' ' +
        hub.baseUrl +
        "/say",
      "方式 B2 · 干完活随时汇报（不占用发言轮次，无需 join）：",
      '  curl -H "X-MB-Roundtable-Token: ' +
        hub.token +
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
        "/start",
        "/stop",
        "/message",
      ],
      auth: "除 /health 外都要求 X-MB-Roundtable-Token；/say 与 /profile 另需 /join 返回的嘉宾令牌",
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
    clear,
    answer,
    answerByToken,
    findByToken: findParticipantByToken,
    updateParticipantByToken,
    userSay,
    reportWork,
    connectText,
    help,
    isEnabled: () => enabled,
    isRunning: () => running,
    save,
  };
}
