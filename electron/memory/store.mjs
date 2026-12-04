/**
 * 轻量长期记忆 · local-first 存储
 *
 * 阶段3（对比 OpenClaw 差距规划）：补上「跨会话沉淀」这一真差距。
 * 设计纪律与 P3 / 阶段1 / 阶段2 一致：
 *   - 只落本机 SQLite（复用 roundtable/sqlite.mjs 的适配层，零 npm 运行依赖），零外发；
 *   - 记忆模块独立成文件，不往 main.mjs 加行（行数棘轮契约）；
 *   - 写入 fail-closed：令牌 / Cookie / 大段正文一律拒绝，不做「存了再脱敏」；
 *   - 写入必须带来源标记，渲染层只能以 user 来源写入，不能伪造系统来源；
 *   - 注入 system prompt 的文本块有总量上限，且不自动把对话正文变成记忆。
 *
 * 三类记忆：
 *   preference  用户稳定偏好（如「回答用简体中文」「别主动改配置」）
 *   project     项目事实（如「主进程行数上限 6157」「SQLite 走 node:sqlite」）
 *   task        任务摘要（用户显式记录，不是对话自动摘要）
 *
 * 本模块不碰 Electron / 网络，便于纯 Node 自检。
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase } from "../roundtable/sqlite.mjs";

/** 记忆类别白名单：写入时校验，防止调用方塞自定义类型污染注入块 */
export const MEMORY_KINDS = Object.freeze(["preference", "project", "task"]);
/** 来源白名单：IPC 层固定以 user 写入；自动沉淀接口另行内部调用 */
export const MEMORY_SOURCES = Object.freeze(["user", "ui", "import"]);
/** 单条正文上限：超过即拒（大段正文不该进记忆） */
export const MAX_TEXT_CHARS = 500;
/** 单条注入时的截断上限（存储保留全文，注入只取前面） */
export const MAX_INJECT_PER_ITEM = 160;
/** 每类注入条数上限 */
export const MAX_INJECT_PER_KIND = 4;
/** 注入文本块总量上限：防止记忆把 system prompt 撑大 */
export const MAX_CONTEXT_CHARS = 1200;
/** 单库条数上限：超出后拒绝写入（不静默淘汰历史） */
export const MAX_ITEMS = 200;

const KIND_LABEL = Object.freeze({
  preference: "偏好",
  project: "项目",
  task: "任务",
});

/**
 * 敏感串检测（fail-closed）：命中任一模式即拒绝写入。
 * 只认高置信形态，避免误伤「我记得 token 这个字段叫 apiKey」这类正常项目事实。
 */
const SENSITIVE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/i, // OpenAI / 常见 API key
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|passwd|password)\s*[:=]\s*\S{4,}/i,
  /\b(?:token|key|sig|signature)\s*=\s*[A-Za-z0-9%_-]{12,}/i,
  /\bdocument\.cookie\b/i,
  /\bSet-Cookie\s*:/i,
  /\bcookie\s*[:=]\s*\S{6,}/i,
  /(?:^|[\s"'=])[A-Fa-f0-9]{40,}(?:$|[\s"',])/, // 长 hex（hash / 密钥）
  /(?:^|[\s"'=])[A-Za-z0-9+/]{48,}={0,2}(?:$|[\s"',])/, // 长 base64
];

/**
 * 写入前筛查正文。返回 { ok, code?, error? }。
 * 纯函数，自检直接调用；不在这里做「替换成 ***」——拒绝比留一份残缺密文更安全、可审计。
 */
export function screenMemoryText(text, { maxChars = MAX_TEXT_CHARS } = {}) {
  const s = String(text ?? "");
  if (!s.trim()) return { ok: false, code: "EMPTY_TEXT", error: "记忆内容不能为空" };
  if (s.length > maxChars)
    return { ok: false, code: "TEXT_TOO_LONG", error: `记忆内容超过 ${maxChars} 字，请精简后再记` };
  if (s.split(/\r?\n/).filter((l) => l.trim()).length > 8)
    return { ok: false, code: "TOO_MANY_LINES", error: "大段正文不适合作为长期记忆" };
  for (const re of SENSITIVE_PATTERNS) {
    if (re.test(s))
      return { ok: false, code: "SENSITIVE_REJECTED", error: "内容含令牌 / Cookie / 密钥样式串，拒绝记录" };
  }
  return { ok: true };
}

function normalizeKind(kind) {
  const k = String(kind || "").toLowerCase();
  return MEMORY_KINDS.includes(k) ? k : null;
}

function normalizeSource(source) {
  const s = String(source || "").toLowerCase();
  return MEMORY_SOURCES.includes(s) ? s : null;
}

function isoDay(ts) {
  try {
    return new Date(Number(ts)).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

let seq = 0;
function nextId() {
  seq += 1;
  return "m" + Date.now().toString(36) + "-" + seq.toString(36);
}

/**
 * 创建记忆库。
 * @param {object}   opts
 * @param {string}   opts.file  SQLite 文件路径
 * @param {Function} [opts.log]
 */
export function createMemoryStore({ file, log } = {}) {
  if (!file) throw new Error("记忆库缺少 file 路径");
  mkdirSync(dirname(file), { recursive: true });
  const db = openDatabase(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind, updated_at DESC);
  `);

  const logLine = typeof log === "function" ? log : () => {};
  const countStmt = db.prepare("SELECT COUNT(*) AS n FROM memories");

  /**
   * 写入一条记忆。来源必填且在白名单内；正文经 screenMemoryText fail-closed 筛查。
   * @returns {{ok:boolean, id?:string, item?:object, error?:string, code?:string}}
   */
  function add({ kind, text, source } = {}) {
    const k = normalizeKind(kind);
    if (!k) return { ok: false, code: "BAD_KIND", error: "记忆类别必须是 preference / project / task" };
    const src = normalizeSource(source);
    if (!src) return { ok: false, code: "BAD_SOURCE", error: "写入必须标记来源" };
    const screened = screenMemoryText(text);
    if (!screened.ok) return screened;
    if (Number(countStmt.get()?.n) >= MAX_ITEMS)
      return { ok: false, code: "CAPACITY", error: `记忆已满（上限 ${MAX_ITEMS} 条），请先删除旧记忆` };

    const clean = String(text).trim();
    const now = Date.now();
    const item = {
      id: nextId(),
      kind: k,
      text: clean,
      source: src,
      createdAt: now,
      updatedAt: now,
    };
    db.prepare(
      "INSERT INTO memories (id, kind, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(item.id, item.kind, item.text, item.source, item.createdAt, item.updatedAt);
    logLine(`[memory] add ${item.id} kind=${k} source=${src} len=${clean.length}（不记正文）`);
    return { ok: true, id: item.id, item: view(item) };
  }

  /** 转成给 UI 的安全视图：字段改名 + 只留日期，不额外回显任何内容 */
  function view(row) {
    return {
      id: String(row.id),
      kind: String(row.kind),
      text: String(row.text),
      source: String(row.source),
      createdAt: isoDay(row.created_at ?? row.createdAt),
      updatedAt: isoDay(row.updated_at ?? row.updatedAt),
    };
  }

  /** 列出记忆（可按 kind 过滤），最新的在前 */
  function list({ kind, limit } = {}) {
    const k = kind ? normalizeKind(kind) : null;
    if (kind && !k) return { ok: false, code: "BAD_KIND", error: "未知记忆类别" };
    const rows = k
      ? db.prepare("SELECT * FROM memories WHERE kind = ? ORDER BY updated_at DESC").all(k)
      : db.prepare("SELECT * FROM memories ORDER BY updated_at DESC").all();
    const items = rows.map(view);
    const cap = Number.isFinite(limit) && limit > 0 ? items.slice(0, Math.floor(limit)) : items;
    return { ok: true, items: cap, total: items.length };
  }

  /** 本地关键词检索（LIKE），零外发；只返回命中条 */
  function search(query, { kind } = {}) {
    const q = String(query ?? "").trim();
    if (!q) return { ok: false, code: "EMPTY_QUERY", error: "检索词不能为空" };
    if (q.length > MAX_TEXT_CHARS) return { ok: false, code: "QUERY_TOO_LONG", error: "检索词过长" };
    const k = kind ? normalizeKind(kind) : null;
    if (kind && !k) return { ok: false, code: "BAD_KIND", error: "未知记忆类别" };
    const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    const rows = k
      ? db.prepare("SELECT * FROM memories WHERE kind = ? AND text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC").all(k, like)
      : db.prepare("SELECT * FROM memories WHERE text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC").all(like);
    return { ok: true, items: rows.map(view) };
  }

  /** 用户删除一条：不存在也返回 ok（幂等），便于 UI 重复点击 */
  function remove(id) {
    const key = String(id || "");
    if (!key) return { ok: false, code: "BAD_ID", error: "缺少记忆 id" };
    const r = db.prepare("DELETE FROM memories WHERE id = ?").run(key);
    logLine(`[memory] remove ${key} changed=${Number(r?.changes) || 0}（不记正文）`);
    return { ok: true, removed: Number(r?.changes) || 0 };
  }

  /** 用户清空全部：显式操作，UI 应先二次确认 */
  function clear() {
    const r = db.prepare("DELETE FROM memories").run();
    logLine(`[memory] clear changed=${Number(r?.changes) || 0}`);
    return { ok: true, removed: Number(r?.changes) || 0 };
  }

  /**
   * 组装注入到 system prompt 的文本块。
   * - 只从本机库读取，不发网络；
   * - 每条截断 + 每类限量 + 总量封顶；
   * - 空库返回空串，行为与阶段1/2 完全一致（回归安全）。
   */
  function contextBlock() {
    const rows = db.prepare("SELECT * FROM memories ORDER BY updated_at DESC").all();
    if (!rows.length) return "";
    const buckets = new Map(MEMORY_KINDS.map((k) => [k, []]));
    for (const row of rows) {
      const k = normalizeKind(row.kind);
      if (!k || buckets.get(k).length >= MAX_INJECT_PER_KIND) continue;
      buckets.get(k).push(row);
    }
    const lines = ["【本地长期记忆】（仅本机保存，供跨会话参考；如与新事实冲突以你当前说明为准）"];
    let used = lines[0].length;
    for (const k of MEMORY_KINDS) {
      const items = buckets.get(k);
      if (!items.length) continue;
      lines.push(`- ${KIND_LABEL[k]}：`);
      used += 5;
      for (const row of items) {
        const snippet = String(row.text).replace(/\s+/g, " ").slice(0, MAX_INJECT_PER_ITEM);
        const line = `  · ${snippet}（${isoDay(row.updated_at)}, ${normalizeSource(row.source) || "user"}）`;
        if (used + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        used += line.length;
      }
    }
    return lines.length > 1 && used <= MAX_CONTEXT_CHARS ? lines.join("\n") : "";
  }

  function stats() {
    const counts = {};
    for (const k of MEMORY_KINDS)
      counts[k] = Number(
        db.prepare("SELECT COUNT(*) AS n FROM memories WHERE kind = ?").get(k)?.n,
      ) || 0;
    return {
      ok: true,
      counts,
      total: counts.preference + counts.project + counts.task,
      max: MAX_ITEMS,
      file,
    };
  }

  function close() {
    try {
      db.close();
    } catch {}
  }

  return { add, list, search, remove, clear, contextBlock, stats, close, file };
}
