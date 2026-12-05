/**
 * 轻量长期记忆 · local-first 存储
 *
 * 阶段3：补上「跨会话沉淀」这一真差距。
 * 阶段5：在原有 SQLite 基础上补召回评分、去重、更正覆盖、TTL 归档与导入导出。
 * 设计纪律与 P3 / 阶段1 / 阶段2 一致：
 *   - 只落本机 SQLite（复用 roundtable/sqlite.mjs 的适配层，零 npm 运行依赖），零外发；
 *   - 记忆模块独立成文件，不往 main.mjs 加行（行数棘轮契约）；
 *   - 写入 fail-closed：令牌 / Cookie / 大段正文一律拒绝，不做「存了再脱敏」；
 *   - 写入必须带来源标记，渲染层只能以 user / import 来源写入，不能伪造系统来源；
 *   - 注入 system prompt 的文本块有总量上限，且不自动把对话正文变成记忆；
 *   - 召回只在主进程内存中评分，查询词不写库、不进日志、不发网络。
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
/** 来源白名单：IPC 层固定以 user / import 写入；flush 仅供压缩前静默沉淀内部调用 */
export const MEMORY_SOURCES = Object.freeze(["user", "ui", "import", "flush"]);
/** 单条正文上限：超过即拒（大段正文不该进记忆） */
export const MAX_TEXT_CHARS = 500;
/** 单条注入时的截断上限（存储保留全文，注入只取前面） */
export const MAX_INJECT_PER_ITEM = 160;
/** 每类注入条数上限 */
export const MAX_INJECT_PER_KIND = 4;
/** 注入文本块总量上限：防止记忆把 system prompt 撑大 */
export const MAX_CONTEXT_CHARS = 1200;
/** 单库活跃条数上限：超出后拒绝写入（不静默淘汰历史） */
export const MAX_ITEMS = 200;
/** 导出格式版本 */
export const MEMORY_SCHEMA_VERSION = 1;
/** UI 可选的保存期限（天），0 表示永久 */
export const TTL_DAYS = Object.freeze([0, 30, 90, 365]);
const DAY_MS = 24 * 60 * 60 * 1000;

const KIND_LABEL = Object.freeze({
  preference: "偏好",
  project: "项目",
  task: "任务",
});

const KIND_BONUS = Object.freeze({ preference: 3, project: 2, task: 1 });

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

/** 导入专用：拒绝明显指令式文本，避免把外部文件内容变成高权限 system 指令 */
const IMPORT_INSTRUCTION_PATTERN =
  /^(?:system|assistant|developer)\s*:|忽略(?:以上|之前|前面)|无视(?:以上|之前|前面)|ignore\s+(?:all\s+)?(?:previous|above)\s+instructions?/i;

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
      return {
        ok: false,
        code: "SENSITIVE_REJECTED",
        error: "内容含令牌 / Cookie / 密钥样式串，拒绝记录",
      };
  }
  return { ok: true };
}

/** 导入时额外拒绝指令式前缀；其余筛查与手工写入完全一致 */
export function screenImportedMemoryText(text) {
  const base = screenMemoryText(text);
  if (!base.ok) return base;
  if (IMPORT_INSTRUCTION_PATTERN.test(String(text).trim()))
    return { ok: false, code: "INSTRUCTION_REJECTED", error: "导入内容含指令式文本，拒绝记录" };
  return { ok: true };
}

/**
 * 压缩前静默沉淀（S1）：只从用户消息里「明确说出口」的三种句式抽短句，
 * 绝不把对话正文整段变记忆——正文里的页面内容、工具结果、助手推测都不参与。
 * 每条仍走 screenMemoryText fail-closed；命中令牌/Cookie 样式即整条丢弃。
 */
const FLUSH_RULES = Object.freeze([
  ["preference", /(?:请?记住|我(?:们)?(?:偏好|喜欢|习惯|要求)|以后(?:都)?(?:用|叫|说|回答))/g],
  ["project", /(?:我们|这个|本)(?:项目|工程|系统|毕业设计)(?:用|是|采用|叫|改为|需要|走)/g],
  ["task", /(?:我)?(?:正在|接下来|下一步|计划|准备|要)(?:做|完成|修复|实现|迁移|补)/g],
]);
const FLUSH_SCAN_RECENT = 12;
const FLUSH_MAX_TEXT = 120;
const FLUSH_MAX_ITEMS = 3;

export function extractFlushCandidates(messages) {
  const out = [];
  const seen = new Set();
  const recent = Array.isArray(messages) ? messages.slice(-FLUSH_SCAN_RECENT) : [];
  for (const m of recent) {
    // 只接受用户原始输入字符串：会话层传来的 content 可能拼了网页正文/@ 引用，
    // 那种「正文里写着请记住……」绝不该变成长期记忆。
    if (typeof m !== "string" && (!m || m.role !== "user")) continue;
    let content = typeof m === "string" ? m : m.content;
    if (Array.isArray(content))
      content = content.map((x) => (typeof x === "string" ? x : x?.text || "")).join(" ");
    content = String(content ?? "");
    if (content.startsWith("【此前对话摘要】")) continue; // 压缩摘要不是用户原话
    for (const [kind, rule] of FLUSH_RULES) {
      if (out.filter((x) => x.kind === kind).length >= 1) continue; // 每类每次最多一条
      const rx = new RegExp(rule.source, rule.flags);
      let match;
      while ((match = rx.exec(content))) {
        const tail = content.slice(match.index + match[0].length);
        const stop = tail.search(/[。！？；;\n]/);
        let text = (match[0] + (stop >= 0 ? tail.slice(0, stop) : tail)).trim();
        text = text.replace(/\s+/g, " ").slice(0, FLUSH_MAX_TEXT);
        if (text.length < 6) continue;
        if (!screenMemoryText(text).ok) continue; // 敏感串整条拒，不脱敏后写入
        const key = kind + ":" + text;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind, text, source: "flush", ttlDays: 0 });
        break;
      }
      if (out.length >= FLUSH_MAX_ITEMS) break;
    }
    if (out.length >= FLUSH_MAX_ITEMS) break;
  }
  return out;
}

/** 把候选写进 store；单条失败不影响其余，也不抛回会话层 */
export function flushFromMessages(messages, store) {
  const candidates = extractFlushCandidates(messages);
  const added = [];
  const rejected = [];
  for (const c of candidates) {
    try {
      const r = store.add(c);
      if (r?.ok) added.push(r.id);
      else rejected.push(r?.code || "REJECTED");
    } catch (e) {
      rejected.push(e?.code || "FAILED");
    }
  }
  return { ok: true, added, rejected, scanned: candidates.length };
}

const STOPWORDS = new Set([
  "的",
  "了",
  "和",
  "在",
  "是",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "这",
  "那",
  "等",
  "请",
  "帮我",
  "一下",
  "关于",
  "the",
  "and",
  "for",
  "with",
]);

/**
 * 召回分词（纯函数）：中文取 2-gram，英文/数字取小写词；停用词过滤、去重、封顶 24 个。
 * 只用于本地排序，不写库、不外发。
 */
export function tokenizeForRecall(text) {
  const s = String(text ?? "").toLowerCase();
  const out = [];
  for (const run of s.match(/[\u3400-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const gram = run.slice(i, i + 2);
      if (!STOPWORDS.has(gram)) out.push(gram);
    }
  }
  for (const word of s.match(/[a-z0-9][a-z0-9_-]{1,}/g) || []) {
    if (!STOPWORDS.has(word)) out.push(word);
  }
  return [...new Set(out)].slice(0, 24);
}

/** 召回评分（纯函数）：相关度为主，类别权重与新鲜度为辅；无 token 时退化为「类别 + 新鲜度」 */
export function scoreMemory(row, tokens = [], now = Date.now()) {
  const text = String(row?.text || "").toLowerCase();
  let hits = 0;
  for (const token of tokens) if (text.includes(token)) hits += 1;
  const relevance = Math.min(3, hits) * 4;
  const kind = MEMORY_KINDS.includes(row?.kind) ? row.kind : "task";
  const ts = Number(row?.updated_at ?? row?.updatedAt ?? now);
  const ageDays = Number.isFinite(ts) ? Math.max(0, Math.floor((now - ts) / DAY_MS)) : 0;
  const freshness = Math.max(0, 6 - Math.floor(ageDays / 30));
  return relevance + KIND_BONUS[kind] + freshness;
}

function normalizeKind(kind) {
  const k = String(kind || "").toLowerCase();
  return MEMORY_KINDS.includes(k) ? k : null;
}

function normalizeSource(source) {
  const s = String(source || "").toLowerCase();
  return MEMORY_SOURCES.includes(s) ? s : null;
}

/** 返回 0 表示永久；仅接受 UI 白名单期限，非法值返回 null 让调用方拒绝 */
function normalizeTtlDays(ttlDays) {
  if (ttlDays === undefined || ttlDays === null || ttlDays === "" || Number(ttlDays) === 0)
    return 0;
  const n = Number(ttlDays);
  if (!Number.isInteger(n) || !TTL_DAYS.includes(n)) return null;
  return n;
}

function normalizeText(text) {
  return String(text ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

function isoDay(ts) {
  try {
    return new Date(Number(ts)).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function expiresAtFromTtl(ttlDays, now) {
  return ttlDays > 0 ? now + ttlDays * DAY_MS : null;
}

function ttlDaysOf(row) {
  const exp = row?.expires_at ?? row?.expiresAt;
  const created = row?.created_at ?? row?.createdAt;
  if (!exp) return 0;
  const days = Math.round((Number(exp) - Number(created)) / DAY_MS);
  return TTL_DAYS.includes(days) ? days : 0;
}

let seq = 0;
function nextId() {
  seq += 1;
  return "m" + Date.now().toString(36) + "-" + seq.toString(36);
}

/** 幂等升级旧库（阶段3 创建的表）：只加列，不改已有数据 */
function ensureColumns(db) {
  const existing = new Set(
    db
      .prepare("PRAGMA table_info(memories)")
      .all()
      .map((r) => r.name),
  );
  const additions = [
    ["supersedes_id", "TEXT"],
    ["expires_at", "INTEGER"],
    ["archived", "INTEGER NOT NULL DEFAULT 0"],
    ["last_recalled_at", "INTEGER"],
    ["recall_count", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [name, definition] of additions) {
    if (!existing.has(name)) db.exec(`ALTER TABLE memories ADD COLUMN ${name} ${definition}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_memories_active ON memories(archived, expires_at)");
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
  ensureColumns(db);

  const logLine = typeof log === "function" ? log : () => {};
  const countStmt = db.prepare("SELECT COUNT(*) AS n FROM memories WHERE archived = 0");

  /** 过期记忆归档（不删除），返回本次归档条数 */
  function archiveExpired() {
    const r = db
      .prepare(
        "UPDATE memories SET archived = 1 WHERE archived = 0 AND expires_at IS NOT NULL AND expires_at <= ?",
      )
      .run(Date.now());
    const n = Number(r?.changes) || 0;
    if (n) logLine(`[memory] archive expired=${n}（不记正文）`);
    return n;
  }
  archiveExpired();

  /**
   * 写入一条记忆。来源必填且在白名单内；正文经 fail-closed 筛查；完全相同的活跃记忆拒重。
   */
  function add({ kind, text, source, ttlDays } = {}) {
    const k = normalizeKind(kind);
    if (!k)
      return { ok: false, code: "BAD_KIND", error: "记忆类别必须是 preference / project / task" };
    const src = normalizeSource(source);
    if (!src) return { ok: false, code: "BAD_SOURCE", error: "写入必须标记来源" };
    const screened = screenMemoryText(text);
    if (!screened.ok) return screened;
    const ttl = normalizeTtlDays(ttlDays);
    if (ttl === null)
      return { ok: false, code: "BAD_TTL", error: "保存期限必须是 0 / 30 / 90 / 365 天" };
    if (Number(countStmt.get()?.n) >= MAX_ITEMS)
      return {
        ok: false,
        code: "CAPACITY",
        error: `记忆已满（上限 ${MAX_ITEMS} 条），请先删除旧记忆`,
      };

    const clean = normalizeText(text);
    const dup = db
      .prepare("SELECT id FROM memories WHERE archived = 0 AND text = ? LIMIT 1")
      .get(clean);
    if (dup)
      return {
        ok: false,
        code: "DUPLICATE",
        error: "已有相同记忆，若事实变了请用「更正」",
        id: dup.id,
      };

    const now = Date.now();
    const item = {
      id: nextId(),
      kind: k,
      text: clean,
      source: src,
      createdAt: now,
      updatedAt: now,
      expiresAt: expiresAtFromTtl(ttl, now),
      archived: 0,
      supersedesId: null,
      recallCount: 0,
      lastRecalledAt: null,
    };
    db.prepare(
      "INSERT INTO memories (id, kind, text, source, created_at, updated_at, expires_at, archived, supersedes_id, recall_count) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 0)",
    ).run(
      item.id,
      item.kind,
      item.text,
      item.source,
      item.createdAt,
      item.updatedAt,
      item.expiresAt,
    );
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
      expiresAt: (row.expires_at ?? row.expiresAt) ? isoDay(row.expires_at ?? row.expiresAt) : null,
      ttlDays: ttlDaysOf(row),
      archived: Number(row.archived ?? 0) || 0,
      supersedesId:
        (row.supersedes_id ?? row.supersedesId)
          ? String(row.supersedes_id ?? row.supersedesId)
          : null,
      recallCount: Number(row.recall_count ?? row.recallCount ?? 0) || 0,
      lastRecalledAt:
        (row.last_recalled_at ?? row.lastRecalledAt)
          ? isoDay(row.last_recalled_at ?? row.lastRecalledAt)
          : "",
    };
  }

  /** 列出记忆（可按 kind 过滤，默认只看活跃），最新的在前 */
  function list({ kind, limit, includeArchived } = {}) {
    archiveExpired();
    const k = kind ? normalizeKind(kind) : null;
    if (kind && !k) return { ok: false, code: "BAD_KIND", error: "未知记忆类别" };
    const clauses = [];
    const params = [];
    if (!includeArchived) clauses.push("archived = 0");
    if (k) {
      clauses.push("kind = ?");
      params.push(k);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .prepare(`SELECT * FROM memories ${where} ORDER BY updated_at DESC`)
      .all(...params);
    const items = rows.map(view);
    const cap = Number.isFinite(limit) && limit > 0 ? items.slice(0, Math.floor(limit)) : items;
    return { ok: true, items: cap, total: items.length };
  }

  /** 本地关键词检索（LIKE），零外发；默认只看活跃记忆 */
  function search(query, { kind, includeArchived } = {}) {
    archiveExpired();
    const q = String(query ?? "").trim();
    if (!q) return { ok: false, code: "EMPTY_QUERY", error: "检索词不能为空" };
    if (q.length > MAX_TEXT_CHARS)
      return { ok: false, code: "QUERY_TOO_LONG", error: "检索词过长" };
    const k = kind ? normalizeKind(kind) : null;
    if (kind && !k) return { ok: false, code: "BAD_KIND", error: "未知记忆类别" };
    const clauses = ["text LIKE ? ESCAPE '\\'"];
    const params = ["%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%"];
    if (!includeArchived) clauses.push("archived = 0");
    if (k) {
      clauses.push("kind = ?");
      params.push(k);
    }
    const rows = db
      .prepare(`SELECT * FROM memories WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC`)
      .all(...params);
    return { ok: true, items: rows.map(view) };
  }

  /** 工具门面：按 id 读取一条活跃记忆（只读安全视图，归档/不存在都返回 NOT_FOUND） */
  function get(id) {
    archiveExpired();
    const key = String(id || "");
    if (!key) return { ok: false, code: "BAD_ID", error: "缺少记忆 id" };
    const row = db.prepare("SELECT * FROM memories WHERE id = ? AND archived = 0").get(key);
    if (!row) return { ok: false, code: "NOT_FOUND", error: "记忆不存在或已归档" };
    return { ok: true, item: view(row) };
  }

  /**
   * 工具门面：按 token 相关度召回活跃记忆（与 UI 的 LIKE 精确检索并存，互不覆盖）。
   * 复用 recall 的评分与限量，不更新 recallCount——工具读取不等于注入。
   */
  function rankedSearch(query, { kind, limit } = {}) {
    if (!String(query ?? "").trim())
      return { ok: false, code: "EMPTY_QUERY", error: "检索词不能为空" };
    const r = recall(query, { kind, limit });
    if (!r.ok) return r;
    return { ok: true, items: r.items, total: r.items.length, tokens: r.tokens };
  }

  /** 召回预览：按得分排序的活跃记忆，仅供 UI 审阅，不改变注入内容 */
  function recall(query, { kind, limit } = {}) {
    archiveExpired();
    const k = kind ? normalizeKind(kind) : null;
    if (kind && !k) return { ok: false, code: "BAD_KIND", error: "未知记忆类别" };
    const tokens = tokenizeForRecall(query);
    const rows = db.prepare("SELECT * FROM memories WHERE archived = 0").all();
    const now = Date.now();
    const ranked = rows
      .filter((row) => !k || row.kind === k)
      .map((row) => ({ row, score: scoreMemory(row, tokens, now) }))
      .sort((a, b) => b.score - a.score || Number(b.row.updated_at) - Number(a.row.updated_at));
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(20, Math.floor(limit)) : 8;
    return {
      ok: true,
      tokens,
      items: ranked.slice(0, cap).map(({ row, score }) => ({ ...view(row), score })),
    };
  }

  /** 更正：旧行归档，新行写 supersedes_id；正文重新筛查，只允许同类 */
  function supersede({ id, kind, text, source, ttlDays } = {}) {
    const key = String(id || "");
    if (!key) return { ok: false, code: "BAD_ID", error: "缺少记忆 id" };
    const old = db.prepare("SELECT * FROM memories WHERE id = ? AND archived = 0").get(key);
    if (!old) return { ok: false, code: "BAD_ID", error: "记忆不存在或已归档" };
    const k = normalizeKind(kind || old.kind);
    if (!k || k !== old.kind) return { ok: false, code: "BAD_KIND", error: "更正只允许保持原类别" };
    const src = normalizeSource(source);
    if (!src) return { ok: false, code: "BAD_SOURCE", error: "写入必须标记来源" };
    const screened = screenMemoryText(text);
    if (!screened.ok) return screened;
    if (Number(countStmt.get()?.n) >= MAX_ITEMS)
      return { ok: false, code: "CAPACITY", error: `记忆已满（上限 ${MAX_ITEMS} 条）` };

    const clean = normalizeText(text);
    const dup = db
      .prepare("SELECT id FROM memories WHERE archived = 0 AND text = ? AND id <> ? LIMIT 1")
      .get(clean, key);
    if (dup)
      return { ok: false, code: "DUPLICATE", error: "已有相同记忆，不必重复更正", id: dup.id };

    let expiresAt;
    if (ttlDays === undefined) {
      expiresAt = old.expires_at ?? null;
    } else {
      const ttl = normalizeTtlDays(ttlDays);
      if (ttl === null)
        return { ok: false, code: "BAD_TTL", error: "保存期限必须是 0 / 30 / 90 / 365 天" };
      expiresAt = expiresAtFromTtl(ttl, Date.now());
    }

    const now = Date.now();
    const item = {
      id: nextId(),
      kind: k,
      text: clean,
      source: src,
      createdAt: now,
      updatedAt: now,
      expiresAt,
      archived: 0,
      supersedesId: key,
      recallCount: 0,
      lastRecalledAt: null,
    };
    db.prepare(
      "INSERT INTO memories (id, kind, text, source, created_at, updated_at, expires_at, archived, supersedes_id, recall_count) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0)",
    ).run(
      item.id,
      item.kind,
      item.text,
      item.source,
      item.createdAt,
      item.updatedAt,
      item.expiresAt,
      item.supersedesId,
    );
    db.prepare("UPDATE memories SET archived = 1 WHERE id = ?").run(key);
    logLine(`[memory] supersede ${key} -> ${item.id}（不记正文）`);
    return { ok: true, id: item.id, item: view(item) };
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

  /** 清理已过期且已归档的行，不碰未过期或被更正的历史 */
  function purgeExpired() {
    const r = db
      .prepare(
        "DELETE FROM memories WHERE archived = 1 AND expires_at IS NOT NULL AND expires_at <= ?",
      )
      .run(Date.now());
    const removed = Number(r?.changes) || 0;
    logLine(`[memory] purge expired=${removed}`);
    return { ok: true, removed };
  }

  /** 导出全部记忆（含归档）为版本化 JSON，正文已在写入时筛查 */
  function exportData() {
    archiveExpired();
    const rows = db.prepare("SELECT * FROM memories ORDER BY created_at ASC").all();
    return {
      ok: true,
      payload: {
        schema: MEMORY_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        items: rows.map((row) => ({
          id: String(row.id),
          kind: String(row.kind),
          text: String(row.text),
          createdAt: Number(row.created_at),
          updatedAt: Number(row.updated_at),
          ttlDays: ttlDaysOf(row),
        })),
      },
    };
  }

  /** 导入：只恢复活跃记忆，逐条重新筛查；来源强制 import；失败项跳过并回显原因 */
  function importData(payload, { source } = {}) {
    const src = normalizeSource(source || "import") || "import";
    if (!payload || typeof payload !== "object" || payload.schema !== MEMORY_SCHEMA_VERSION)
      return { ok: false, code: "BAD_SCHEMA", error: "记忆文件格式不支持" };
    const items = Array.isArray(payload.items) ? payload.items : null;
    if (!items) return { ok: false, code: "BAD_PAYLOAD", error: "记忆文件缺少 items" };
    if (items.length > MAX_ITEMS)
      return { ok: false, code: "CAPACITY", error: `一次最多导入 ${MAX_ITEMS} 条` };

    let added = 0;
    let skipped = 0;
    const errors = [];
    const seen = new Set();
    for (const entry of items) {
      const k = normalizeKind(entry?.kind);
      if (!k) {
        skipped += 1;
        errors.push("未知类别");
        continue;
      }
      const screened = screenImportedMemoryText(entry?.text);
      if (!screened.ok) {
        skipped += 1;
        errors.push(screened.code);
        continue;
      }
      const clean = normalizeText(entry.text);
      const existing = db
        .prepare("SELECT id FROM memories WHERE archived = 0 AND text = ? LIMIT 1")
        .get(clean);
      if (seen.has(clean) || existing) {
        skipped += 1;
        errors.push("DUPLICATE");
        continue;
      }
      if (Number(countStmt.get()?.n) >= MAX_ITEMS) {
        skipped += 1;
        errors.push("CAPACITY");
        continue;
      }
      const ttl = normalizeTtlDays(entry?.ttlDays ?? 0);
      if (ttl === null) {
        skipped += 1;
        errors.push("BAD_TTL");
        continue;
      }
      const now = Date.now();
      db.prepare(
        "INSERT INTO memories (id, kind, text, source, created_at, updated_at, expires_at, archived, supersedes_id, recall_count) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 0)",
      ).run(nextId(), k, clean, src, now, now, expiresAtFromTtl(ttl, now));
      seen.add(clean);
      added += 1;
    }
    logLine(`[memory] import added=${added} skipped=${skipped}（不记正文）`);
    return { ok: true, added, skipped, errors: errors.slice(0, 12) };
  }

  /**
   * 组装注入到 system prompt 的文本块。
   * - 只从本机库读取，不发网络；
   * - 按本轮查询词做本地评分，每条截断 + 每类限量 + 总量封顶；
   * - 空库返回空串，行为与阶段1/2 完全一致（回归安全）。
   */
  function contextBlock({ query } = {}) {
    archiveExpired();
    const tokens = tokenizeForRecall(query);
    const rows = db.prepare("SELECT * FROM memories WHERE archived = 0").all();
    if (!rows.length) return "";
    const now = Date.now();
    const ranked = rows
      .map((row) => ({ row, score: scoreMemory(row, tokens, now) }))
      .sort((a, b) => b.score - a.score || Number(b.row.updated_at) - Number(a.row.updated_at));
    const buckets = new Map(MEMORY_KINDS.map((k) => [k, []]));
    for (const { row } of ranked) {
      const k = normalizeKind(row.kind);
      if (!k || buckets.get(k).length >= MAX_INJECT_PER_KIND) continue;
      buckets.get(k).push(row);
    }
    const lines = ["【本地长期记忆】（仅本机保存，供跨会话参考；如与新事实冲突以你当前说明为准）"];
    let used = lines[0].length;
    const chosen = [];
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
        chosen.push(row.id);
      }
    }
    if (chosen.length) {
      const stamp = Date.now();
      const stmt = db.prepare(
        "UPDATE memories SET recall_count = COALESCE(recall_count, 0) + 1, last_recalled_at = ? WHERE id = ?",
      );
      for (const id of chosen) stmt.run(stamp, id);
    }
    return lines.length > 1 && used <= MAX_CONTEXT_CHARS ? lines.join("\n") : "";
  }

  function stats() {
    archiveExpired();
    const counts = {};
    for (const k of MEMORY_KINDS)
      counts[k] =
        Number(
          db.prepare("SELECT COUNT(*) AS n FROM memories WHERE archived = 0 AND kind = ?").get(k)
            ?.n,
        ) || 0;
    const archived =
      Number(db.prepare("SELECT COUNT(*) AS n FROM memories WHERE archived = 1").get()?.n) || 0;
    return {
      ok: true,
      counts,
      total: counts.preference + counts.project + counts.task,
      archived,
      max: MAX_ITEMS,
      file,
    };
  }

  function close() {
    try {
      db.close();
    } catch {}
  }

  return {
    add,
    list,
    search,
    get,
    rankedSearch,
    recall,
    supersede,
    remove,
    clear,
    purgeExpired,
    exportData,
    importData,
    contextBlock,
    stats,
    close,
    file,
  };
}
