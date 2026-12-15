/**
 * 内置 AI 对话 · 本地对话历史（local-first）
 *
 * 把「进行过的对话」落到本机 SQLite，重启后仍可查看 / 删除：
 *   - conversations.db 只存可见的 user / assistant 文字，不存工具结果 / 网页正文 / @ 引用文件正文；
 *   - 写入 fail-closed：命中令牌 / Cookie / 密钥样式串的整条消息跳过，不做「存了再脱敏」；
 *   - 容量有界：对话数 / 单对话轮数 / 单条字数 / 总字数均有上限，超出从最旧开始淘汰；
 *   - 不碰 Electron / 网络，纯模块可在 Node 下自检（与 memory/store.mjs 同纪律）。
 */
import { mkdirSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import { openDatabase } from "../roundtable/sqlite.mjs";

/** 最多保存的对话数（按 updatedAt 淘汰最旧） */
export const MAX_CONVS = 60;
/** 单对话最多保存的可见轮次 */
export const MAX_TURNS = 400;
/** 单条消息最多保存的字符数 */
export const MAX_TURN_CHARS = 4000;
/** 单条历史总字符上限（按新到旧保留，超出丢最旧） */
export const MAX_TOTAL_CHARS = 2_000_000;

/** P0-A：任务化外壳的状态白名单；状态只描述生命周期，不参与任何权限判定 */
export const TASK_STATUSES = [
  "planning",
  "running",
  "paused",
  "waiting",
  "done",
  "failed",
  "archived",
];
const STATUS_SET = new Set(TASK_STATUSES);
export const MAX_TASK_GROUP_CHARS = 40;
export const MAX_TASK_TAGS = 6;
export const MAX_TASK_TAG_CHARS = 20;

/** V4：会话即任务载体。kind 只区分「闲聊 / 任务」，不参与权限判定。 */
export const TASK_KINDS = ["chat", "task"];
export const STEP_TYPES = ["plan", "action", "observe", "artifact"];
export const STEP_STATUSES = ["pending", "running", "done", "fail", "skipped"];
export const MAX_STEPS = 40;
export const MAX_STEP_CHARS = 500;
const KIND_SET = new Set(TASK_KINDS);
const STEP_TYPE_SET = new Set(STEP_TYPES);
const STEP_STATUS_SET = new Set(STEP_STATUSES);

/** 高置信敏感串：命中即跳过整条，不半存半遮 */
const SENSITIVE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/i,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|passwd|password)\s*[:=]\s*\S{4,}/i,
  /\b(?:token|key|sig|signature)\s*=\s*[A-Za-z0-9%_-]{12,}/i,
  /\bdocument\.cookie\b/i,
  /\bSet-Cookie\s*:/i,
  /\bcookie\s*[:=]\s*\S{6,}/i,
];

/**
 * 历史消息写入前筛查。返回 { ok, code?, text? }。
 * 纯函数，自检直接调用；失败只跳过该条，不阻塞对话本身。
 */
export function screenTurnText(text, { maxChars = MAX_TURN_CHARS } = {}) {
  const s = String(text ?? "");
  if (!s.trim()) return { ok: false, code: "EMPTY" };
  if (s.length > maxChars) return { ok: false, code: "TOO_LONG" };
  for (const re of SENSITIVE_PATTERNS) {
    if (re.test(s)) return { ok: false, code: "SENSITIVE" };
  }
  return { ok: true, text: s };
}

export function createConversationStore({
  file,
  now = () => Date.now(),
  log = () => {},
  maxConvs = MAX_CONVS,
  maxTurns = MAX_TURNS,
  maxTotalChars = MAX_TOTAL_CHARS,
} = {}) {
  if (!file) throw new Error("对话历史 store 需要 file");
  mkdirSync(dirname(file), { recursive: true });
  const db = openDatabase(file);
  let closed = false;
  db.exec(
    "CREATE TABLE IF NOT EXISTS convs (" +
      "id TEXT PRIMARY KEY, title TEXT, createdAt INTEGER, updatedAt INTEGER, " +
      "workEnabled INTEGER, turnCount INTEGER)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS turns (" +
      "convId TEXT, seq INTEGER, role TEXT, text TEXT, PRIMARY KEY(convId, seq))",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_conv_updated ON convs(updatedAt DESC)");

  // P0-A：加法式迁移。只 ADD COLUMN，不删列、不改旧值；重复启动幂等。
  const columns = new Set(db.prepare("PRAGMA table_info(convs)").all().map((r) => r.name));
  if (!columns.has("status")) db.exec("ALTER TABLE convs ADD COLUMN status TEXT NOT NULL DEFAULT ''");
  if (!columns.has("taskGroup")) db.exec("ALTER TABLE convs ADD COLUMN taskGroup TEXT NOT NULL DEFAULT ''");
  if (!columns.has("tags")) db.exec("ALTER TABLE convs ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  if (!columns.has("workspaceRef")) db.exec("ALTER TABLE convs ADD COLUMN workspaceRef TEXT NOT NULL DEFAULT ''");
  // 新一轮 P0-B：置顶 / 最近查看，加法列；旧库默认 0，不改历史数据。
  if (!columns.has("pinned")) db.exec("ALTER TABLE convs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("lastViewedAt")) db.exec("ALTER TABLE convs ADD COLUMN lastViewedAt INTEGER NOT NULL DEFAULT 0");
  // V4：会话即任务载体。只 ADD COLUMN，旧库一律 chat，不改历史数据。
  if (!columns.has("kind")) db.exec("ALTER TABLE convs ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'");
  // 只在迁移那一次回填旧库：有可见轮次视为已完成，空对话视为待规划。
  db.exec(
    "UPDATE convs SET status = CASE WHEN turnCount > 0 THEN 'done' ELSE 'planning' END " +
      "WHERE status = '' OR status IS NULL",
  );

  // 新一轮 P0-B：分组实体表。id 即规范化分组名（与 convs.taskGroup 同名），
  // workspaceRef 只留字段不开放多目录绑定（只存标识，不写绝对路径）。
  db.exec(
    "CREATE TABLE IF NOT EXISTS groups (" +
      "id TEXT PRIMARY KEY, name TEXT, sortOrder INTEGER DEFAULT 0, " +
      "pinned INTEGER DEFAULT 0, workspaceRef TEXT DEFAULT '')",
  );
  // V4：结构化任务步骤。与 turns 同库、同事务边界；不存原始 prompt / 命令正文 / 模型正文 / 绝对路径。
  db.exec(
    "CREATE TABLE IF NOT EXISTS task_steps (" +
      "convId TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL, " +
      "status TEXT NOT NULL, input TEXT NOT NULL DEFAULT '', output TEXT NOT NULL DEFAULT '', " +
      "error TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY(convId, seq))",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_task_steps_conv ON task_steps(convId, seq)");
  // 旧 taskGroup 按同名建 groups 行：保留原分组名，不丢数据。
  txMigrateGroups();

  const tx = (fn) => db.transaction(fn)();

  function txMigrateGroups() {
    try {
      const names = db.prepare("SELECT DISTINCT taskGroup FROM convs WHERE taskGroup<>''").all();
      const ins = db.prepare("INSERT OR IGNORE INTO groups (id,name,sortOrder) VALUES (?,?,?)");
      let order = 0;
      for (const row of names) {
        const name = String(row.taskGroup || "").slice(0, MAX_TASK_GROUP_CHARS);
        if (name) ins.run(name, name, order++);
      }
    } catch (e) {
      log("分组迁移失败（不影响对话）：" + (e?.message || e));
    }
  }

  function touch(id, patch = {}) {
    const row = db.prepare("SELECT * FROM convs WHERE id=?").get(String(id));
    if (!row) return null;
    const next = {
      title: patch.title == null ? row.title : String(patch.title).slice(0, 80),
      workEnabled: patch.workEnabled == null ? row.workEnabled : patch.workEnabled ? 1 : 0,
      updatedAt: now(),
    };
    db.prepare("UPDATE convs SET title=?, workEnabled=?, updatedAt=? WHERE id=?").run(
      next.title,
      next.workEnabled,
      next.updatedAt,
      String(id),
    );
    return next;
  }

  /** 新建 / 更新一条对话元信息（幂等） */
  function upsertConv({ id, title, createdAt, workEnabled } = {}) {
    const key = String(id || "");
    if (!key) return { ok: false, code: "NO_ID" };
    const at = now();
    db.prepare(
      "INSERT INTO convs (id,title,createdAt,updatedAt,workEnabled,turnCount,status) " +
        "VALUES (?,?,?,?,?,0,'planning') ON CONFLICT(id) DO UPDATE SET title=excluded.title, updatedAt=excluded.updatedAt",
    ).run(key, String(title || "新对话").slice(0, 80), Number(createdAt) || at, at, workEnabled ? 1 : 0);
    prune();
    return { ok: true };
  }

  function rename(id, title) {
    if (!db.prepare("SELECT 1 FROM convs WHERE id=?").get(String(id))) {
      return { ok: false, code: "NOT_FOUND" };
    }
    touch(id, { title });
    return { ok: true };
  }

  function setWork(id, on) {
    if (!db.prepare("SELECT 1 FROM convs WHERE id=?").get(String(id))) {
      return { ok: false, code: "NOT_FOUND" };
    }
    touch(id, { workEnabled: !!on });
    return { ok: true };
  }

  function exists(id) {
    return !!db.prepare("SELECT 1 FROM convs WHERE id=?").get(String(id));
  }

  /** P0-A：任务状态只接受白名单，非法值 fail-closed 且不改动原值 */
  function setStatus(id, status) {
    const key = String(id || "");
    const value = String(status || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    if (!STATUS_SET.has(value)) return { ok: false, code: "BAD_STATUS" };
    db.prepare("UPDATE convs SET status=?, updatedAt=? WHERE id=?").run(value, now(), key);
    return { ok: true, status: value };
  }

  function setTaskGroup(id, group) {
    const key = String(id || "");
    const value = String(group ?? "").slice(0, MAX_TASK_GROUP_CHARS);
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    // 新一轮 P0-B：旧接口写入的分组名同步建组，保证 groups 表与 taskGroup 始终一致（幂等）
    if (value && !db.prepare("SELECT 1 FROM groups WHERE id=?").get(value)) {
      const order = Number(db.prepare("SELECT COALESCE(MAX(sortOrder),-1) AS m FROM groups").get()?.m ?? -1) + 1;
      db.prepare("INSERT INTO groups (id,name,sortOrder) VALUES (?,?,?)").run(value, value, order);
    }
    db.prepare("UPDATE convs SET taskGroup=?, updatedAt=? WHERE id=?").run(value, now(), key);
    return { ok: true, taskGroup: value };
  }

  function setTags(id, tags) {
    const key = String(id || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    if (!Array.isArray(tags)) return { ok: false, code: "BAD_TAGS" };
    const clean = tags
      .slice(0, MAX_TASK_TAGS)
      .map((t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TASK_TAG_CHARS))
      .filter(Boolean);
    db.prepare("UPDATE convs SET tags=?, updatedAt=? WHERE id=?").run(JSON.stringify(clean), now(), key);
    return { ok: true, tags: clean };
  }

  function setWorkspaceRef(id, path) {
    const key = String(id || "");
    const value = String(path || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    if (!value || !isAbsolute(value)) return { ok: false, code: "BAD_PATH" };
    db.prepare("UPDATE convs SET workspaceRef=?, updatedAt=? WHERE id=?").run(value, now(), key);
    return { ok: true, workspaceName: basename(value) };
  }

  /** 新一轮 P0-B：置顶白名单开关；不参与任何权限判定 */
  function setPinned(id, on) {
    const key = String(id || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    db.prepare("UPDATE convs SET pinned=?, updatedAt=? WHERE id=?").run(on ? 1 : 0, now(), key);
    return { ok: true, pinned: !!on };
  }

  /** 新一轮 P0-B：最近查看时间，只由进入对话动作写入 */
  function setLastViewedAt(id, ts) {
    const key = String(id || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    const at = Number(ts) || now();
    db.prepare("UPDATE convs SET lastViewedAt=? WHERE id=?").run(at, key);
    return { ok: true, lastViewedAt: at };
  }

  /** 新一轮 P0-B：移到分组；groupId 为空串表示移出分组（不删对话） */
  function moveToGroup(id, groupId) {
    const key = String(id || "");
    if (!exists(key)) return { ok: false, code: "NOT_FOUND" };
    const gid = String(groupId ?? "").slice(0, MAX_TASK_GROUP_CHARS);
    if (gid) {
      const group = db.prepare("SELECT 1 FROM groups WHERE id=?").get(gid);
      if (!group) return { ok: false, code: "GROUP_NOT_FOUND" };
    }
    db.prepare("UPDATE convs SET taskGroup=?, updatedAt=? WHERE id=?").run(gid, now(), key);
    return { ok: true, taskGroup: gid };
  }

  // ---- 新一轮 P0-B：分组实体的 CRUD（只存名称/标识，不写绝对路径）----
  function listGroups() {
    return db
      .prepare("SELECT id,name,sortOrder,pinned,workspaceRef FROM groups ORDER BY pinned DESC, sortOrder ASC, name ASC")
      .all()
      .map((g) => ({
        id: String(g.id || ""),
        name: String(g.name || g.id || "").slice(0, MAX_TASK_GROUP_CHARS),
        sortOrder: Number(g.sortOrder) || 0,
        pinned: !!g.pinned,
        workspaceRef: String(g.workspaceRef || ""),
      }));
  }

  function createGroup(name, opts = {}) {
    const clean = String(name ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TASK_GROUP_CHARS);
    if (!clean || /[\\/:*?"<>|]/.test(clean)) return { ok: false, code: "BAD_NAME" };
    if (db.prepare("SELECT 1 FROM groups WHERE id=?").get(clean)) return { ok: false, code: "DUPLICATE" };
    const sortOrder = Number(opts.sortOrder) || 0;
    db.prepare("INSERT INTO groups (id,name,sortOrder,pinned,workspaceRef) VALUES (?,?,?,0,'')").run(
      clean,
      clean,
      sortOrder,
    );
    return { ok: true, id: clean };
  }

  /** 重命名分组：同步把该组下对话的 taskGroup 一起改，避免孤儿分组 */
  function renameGroup(id, name) {
    const key = String(id || "");
    if (!db.prepare("SELECT 1 FROM groups WHERE id=?").get(key)) return { ok: false, code: "NOT_FOUND" };
    const clean = String(name ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TASK_GROUP_CHARS);
    if (!clean || /[\\/:*?"<>|]/.test(clean)) return { ok: false, code: "BAD_NAME" };
    if (clean !== key && db.prepare("SELECT 1 FROM groups WHERE id=?").get(clean))
      return { ok: false, code: "DUPLICATE" };
    if (clean === key) return { ok: true, id: key };
    tx(() => {
      db.prepare("UPDATE groups SET id=?, name=? WHERE id=?").run(clean, clean, key);
      db.prepare("UPDATE convs SET taskGroup=? WHERE taskGroup=?").run(clean, key);
    });
    return { ok: true, id: clean };
  }

  /** 移除分组：只解除归属，不删对话、不删正文 */
  function removeGroup(id) {
    const key = String(id || "");
    if (!db.prepare("SELECT 1 FROM groups WHERE id=?").get(key)) return { ok: false, code: "NOT_FOUND" };
    tx(() => {
      db.prepare("UPDATE convs SET taskGroup='' WHERE taskGroup=?").run(key);
      db.prepare("DELETE FROM groups WHERE id=?").run(key);
    });
    return { ok: true };
  }

  function setGroupPinned(id, on) {
    const key = String(id || "");
    if (!db.prepare("SELECT 1 FROM groups WHERE id=?").get(key)) return { ok: false, code: "NOT_FOUND" };
    db.prepare("UPDATE groups SET pinned=? WHERE id=?").run(on ? 1 : 0, key);
    return { ok: true, pinned: !!on };
  }

  /** 单条可见消息追加；整条敏感 / 超长即跳过，不写残缺内容 */
  /** V4：步骤字段只存短摘要；敏感串与绝对路径整条拒绝，不做「先存再脱敏」 */
  function cleanStepField(value) {
    const s = String(value ?? "").slice(0, MAX_STEP_CHARS);
    if (!s) return "";
    if (/^(?:[A-Za-z]:[\\/]|\/[^\s])/.test(s)) return "";
    const r = screenTurnText(s, { maxChars: MAX_STEP_CHARS });
    return r.ok ? r.text : "";
  }

  function cleanStep(raw, seq) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const description = cleanStepField(raw.description);
    if (!description) return null;
    return {
      seq,
      type: STEP_TYPE_SET.has(String(raw.type)) ? String(raw.type) : "action",
      description,
      status: STEP_STATUS_SET.has(String(raw.status)) ? String(raw.status) : "pending",
      input: cleanStepField(raw.input),
      output: cleanStepField(raw.output),
      error: cleanStepField(raw.error),
      at: Number(raw.at) || now(),
    };
  }

  /** 标记会话是任务还是闲聊；旧库一律 chat */
  function setKind(convId, kind) {
    const key = String(convId || "");
    const value = String(kind || "");
    if (!key || !KIND_SET.has(value)) return { ok: false, code: "BAD_KIND" };
    if (!db.prepare("SELECT 1 FROM convs WHERE id=?").get(key)) return { ok: false, code: "NOT_FOUND" };
    db.prepare("UPDATE convs SET kind=?, updatedAt=? WHERE id=?").run(value, now(), key);
    return { ok: true, id: key, kind: value };
  }

  /** 新建任务载体：首轮用户话即 prompt；kind 直接落 task，不经过二次标记 */
  function createTask({ id, title, prompt, createdAt } = {}) {
    const key = String(id || "");
    if (!key) return { ok: false, code: "NO_ID" };
    const t = screenTurnText(title, { maxChars: 80 });
    if (!t.ok) return { ok: false, code: "BAD_TITLE" };
    if (db.prepare("SELECT 1 FROM convs WHERE id=?").get(key)) return { ok: false, code: "DUPLICATE" };
    const at = Number(createdAt) || now();
    tx(() => {
      db.prepare(
        "INSERT INTO convs (id,title,createdAt,updatedAt,workEnabled,turnCount,status,kind) " +
          "VALUES (?,?,?,?,0,0,'planning','task')",
      ).run(key, t.text, at, at);
      if (prompt != null && String(prompt).trim()) {
        const p = screenTurnText(prompt);
        if (p.ok) db.prepare("INSERT INTO turns (convId,seq,role,text) VALUES (?,?,?,?)").run(key, 0, "user", p.text);
      }
    });
    return { ok: true, id: key };
  }

  /** 替换整段步骤；同一事务把会话标成 task 并推进 running（空计划回 planning） */
  function saveSteps(convId, steps) {
    const key = String(convId || "");
    if (!key || !db.prepare("SELECT 1 FROM convs WHERE id=?").get(key)) return { ok: false, code: "NOT_FOUND" };
    if (!Array.isArray(steps) || steps.length > MAX_STEPS) return { ok: false, code: "BAD_STEPS" };
    const clean = [];
    for (let i = 0; i < steps.length; i++) {
      const s = cleanStep(steps[i], i);
      if (!s) return { ok: false, code: "BAD_STEP" };
      clean.push(s);
    }
    tx(() => {
      db.prepare("DELETE FROM task_steps WHERE convId=?").run(key);
      const ins = db.prepare(
        "INSERT INTO task_steps (convId,seq,type,description,status,input,output,error,at) VALUES (?,?,?,?,?,?,?,?,?)",
      );
      for (const s of clean) ins.run(key, s.seq, s.type, s.description, s.status, s.input, s.output, s.error, s.at);
      db.prepare("UPDATE convs SET kind='task', status=?, updatedAt=? WHERE id=?").run(
        clean.length ? "running" : "planning", now(), key,
      );
    });
    return { ok: true, count: clean.length };
  }

  /** 深拷贝返回，防止调用方绕过状态机直接改内部 */
  function listSteps(convId) {
    return db
      .prepare("SELECT seq,type,description,status,input,output,error,at FROM task_steps WHERE convId=? ORDER BY seq ASC")
      .all(String(convId || ""))
      .map((r) => ({
        seq: Number(r.seq) || 0,
        type: STEP_TYPE_SET.has(r.type) ? r.type : "action",
        description: String(r.description || ""),
        status: STEP_STATUS_SET.has(r.status) ? r.status : "pending",
        input: String(r.input || ""),
        output: String(r.output || ""),
        error: String(r.error || ""),
        at: Number(r.at) || 0,
      }));
  }

  /** 状态推进：只允许改 status / output / error；全步终态时推进 conv.status */
  function updateStep(convId, seq, patch = {}) {
    const key = String(convId || "");
    const i = Number(seq);
    if (!key || !Number.isInteger(i) || i < 0) return { ok: false, code: "BAD_SEQ" };
    const row = db.prepare("SELECT * FROM task_steps WHERE convId=? AND seq=?").get(key, i);
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, code: "BAD_PATCH" };
    const next = {
      status: row.status,
      output: String(row.output || ""),
      error: String(row.error || ""),
    };
    if (Object.prototype.hasOwnProperty.call(patch, "status")) {
      if (!STEP_STATUS_SET.has(String(patch.status))) return { ok: false, code: "BAD_STATUS" };
      next.status = String(patch.status);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "output")) {
      const v = cleanStepField(patch.output);
      if (v) next.output = v;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "error")) {
      const v = cleanStepField(patch.error);
      if (v) next.error = v;
    }
    let convStatus = null;
    tx(() => {
      db.prepare("UPDATE task_steps SET status=?, output=?, error=? WHERE convId=? AND seq=?").run(
        next.status, next.output, next.error, key, i,
      );
      const rest = db.prepare("SELECT status FROM task_steps WHERE convId=?").all(key);
      if (rest.length && rest.every((r) => ["done", "fail", "skipped"].includes(r.status))) {
        convStatus = rest.some((r) => r.status === "fail") ? "failed" : "done";
        db.prepare("UPDATE convs SET status=?, updatedAt=? WHERE id=?").run(convStatus, now(), key);
      }
    });
    return { ok: true, seq: i, ...next, convStatus };
  }

  function appendTurn(convId, role, text) {
    const key = String(convId || "");
    if (!db.prepare("SELECT 1 FROM convs WHERE id=?").get(key))
      return { ok: false, code: "NOT_FOUND" };
    if (role !== "user" && role !== "assistant") return { ok: false, code: "BAD_ROLE" };
    const screened = screenTurnText(text);
    if (!screened.ok) return { ok: false, code: screened.code };
    const row = db.prepare("SELECT COALESCE(MAX(seq), -1) AS s FROM turns WHERE convId=?").get(key);
    const seq = Number(row?.s ?? -1) + 1;
    db.prepare("INSERT INTO turns (convId,seq,role,text) VALUES (?,?,?,?)").run(
      key,
      seq,
      role,
      screened.text,
    );
    db.prepare("UPDATE convs SET turnCount=turnCount+1, updatedAt=? WHERE id=?").run(now(), key);
    trimTurns(key);
    return { ok: true, seq };
  }

  /** 整段替换（清空 / 压缩后同步用） */
  function replaceTurns(convId, turns) {
    const key = String(convId || "");
    if (!db.prepare("SELECT 1 FROM convs WHERE id=?").get(key))
      return { ok: false, code: "NOT_FOUND" };
    const clean = [];
    let chars = 0;
    for (const t of Array.isArray(turns) ? turns : []) {
      const screened = screenTurnText(t?.text);
      if (!screened.ok) continue;
      if (chars + screened.text.length > maxTotalChars) break;
      clean.push({ role: t.role === "user" ? "user" : "assistant", text: screened.text });
      chars += screened.text.length;
    }
    const kept = clean.slice(-maxTurns);
    tx(() => {
      db.prepare("DELETE FROM turns WHERE convId=?").run(key);
      const ins = db.prepare("INSERT INTO turns (convId,seq,role,text) VALUES (?,?,?,?)");
      kept.forEach((t, i) => ins.run(key, i, t.role, t.text));
      db.prepare("UPDATE convs SET turnCount=?, updatedAt=? WHERE id=?").run(kept.length, now(), key);
    });
    return { ok: true, count: kept.length };
  }

  function trimTurns(key) {
    const rows = db.prepare("SELECT seq, text FROM turns WHERE convId=? ORDER BY seq DESC").all(key);
    let chars = 0;
    let drop = 0;
    for (let i = 0; i < rows.length; i++) {
      chars += String(rows[i].text || "").length;
      if (i >= maxTurns || chars > maxTotalChars) drop = i + 1;
    }
    if (drop) {
      // rows 按 seq 倒序；rows[drop-1] 是最旧的待淘汰项，必须连同它一起删
      db.prepare("DELETE FROM turns WHERE convId=? AND seq<=?").run(key, rows[drop - 1].seq);
      db.prepare("UPDATE convs SET turnCount=? WHERE id=?").run(rows.length - drop, key);
      log(`对话历史超限，已淘汰 ${key} 的 ${drop} 条最旧消息`);
    }
  }

  function prune() {
    const rows = db.prepare("SELECT id FROM convs ORDER BY updatedAt DESC").all();
    const extra = rows.slice(Math.max(0, maxConvs));
    if (!extra.length) return;
    tx(() => {
      const delTurns = db.prepare("DELETE FROM turns WHERE convId=?");
      const delConv = db.prepare("DELETE FROM convs WHERE id=?");
      for (const r of extra) {
        delTurns.run(r.id);
        delConv.run(r.id);
      }
    });
    log(`对话历史超过 ${maxConvs} 段，已淘汰 ${extra.length} 段最旧对话`);
  }

  /** 对话列表（按最近更新排序），供侧栏查看；带筛选参数时按状态/分组/标题过滤 */
  function list({ status, group, q } = {}) {
    const rows = db
      .prepare(
        "SELECT id,title,createdAt,updatedAt,workEnabled,turnCount,status,taskGroup,tags,workspaceRef,pinned,lastViewedAt,kind " +
          "FROM convs ORDER BY updatedAt DESC",
      )
      .all();
    const needle = String(q || "").trim().toLowerCase();
    return rows
      .filter((r) => !status || r.status === String(status))
      .filter((r) => !group || r.taskGroup === String(group))
      .filter((r) => !needle || String(r.title || "").toLowerCase().includes(needle))
      .map((r) => {
        let tags = [];
        try {
          const parsed = JSON.parse(r.tags || "[]");
          if (Array.isArray(parsed)) tags = parsed;
        } catch {
          tags = [];
        }
        return {
          id: r.id,
          title: r.title,
          createdAt: Number(r.createdAt) || 0,
          updatedAt: Number(r.updatedAt) || 0,
          workEnabled: !!r.workEnabled,
          messageCount: Number(r.turnCount) || 0,
          status: STATUS_SET.has(r.status) ? r.status : "planning",
          kind: KIND_SET.has(r.kind) ? r.kind : "chat",
          taskGroup: String(r.taskGroup || ""),
          tags,
          // 完整路径不出主进程；渲染层只拿得到目录名
          workspaceName: r.workspaceRef ? basename(String(r.workspaceRef)) : "",
          archived: r.status === "archived",
          // 新一轮 P0-B：置顶 / 最近查看；未读由渲染层按 updatedAt>lastViewedAt 判定
          pinned: !!r.pinned,
          lastViewedAt: Number(r.lastViewedAt) || 0,
        };
      });
  }

  /** 单段对话的可见消息（回放用） */
  function get(convId) {
    const key = String(convId || "");
    const conv = db.prepare("SELECT * FROM convs WHERE id=?").get(key);
    if (!conv) return null;
    const turns = db
      .prepare("SELECT role,text FROM turns WHERE convId=? ORDER BY seq ASC")
      .all(key)
      .map((r) => ({ role: r.role, text: r.text }));
    return {
      id: conv.id,
      title: conv.title,
      createdAt: Number(conv.createdAt) || 0,
      updatedAt: Number(conv.updatedAt) || 0,
      workEnabled: !!conv.workEnabled,
      status: STATUS_SET.has(conv.status) ? conv.status : "planning",
      kind: KIND_SET.has(conv.kind) ? conv.kind : "chat",
      taskGroup: String(conv.taskGroup || ""),
      pinned: !!conv.pinned,
      lastViewedAt: Number(conv.lastViewedAt) || 0,
      turns,
    };
  }

  function remove(convId) {
    const key = String(convId || "");
    tx(() => {
      db.prepare("DELETE FROM turns WHERE convId=?").run(key);
      db.prepare("DELETE FROM convs WHERE id=?").run(key);
    });
    return { ok: true };
  }

  function clear() {
    tx(() => {
      db.prepare("DELETE FROM turns").run();
      db.prepare("DELETE FROM convs").run();
    });
    return { ok: true };
  }

  /** P3-B：导出用的元信息投影；完整路径只留目录名，不进任务包 */
  function exportSummary(id) {
    const key = String(id || "");
    const row = db
      .prepare(
        "SELECT id,title,createdAt,updatedAt,status,taskGroup,tags,workspaceRef,pinned,lastViewedAt FROM convs WHERE id=?",
      )
      .get(key);
    if (!row) return null;
    let tags = [];
    try {
      const parsed = JSON.parse(row.tags || "[]");
      if (Array.isArray(parsed)) tags = parsed;
    } catch {
      tags = [];
    }
    return {
      id: row.id,
      title: String(row.title || ""),
      createdAt: Number(row.createdAt) || 0,
      updatedAt: Number(row.updatedAt) || 0,
      status: STATUS_SET.has(row.status) ? row.status : "planning",
      taskGroup: String(row.taskGroup || ""),
      tags: tags.slice(0, MAX_TASK_TAGS).map((t) => String(t).slice(0, MAX_TASK_TAG_CHARS)),
      workspaceName: row.workspaceRef ? basename(String(row.workspaceRef)) : "",
      // 新字段随元信息出投影，但 task-pack 白名单不收 pinned，导入后仍为 0
      pinned: !!row.pinned,
      lastViewedAt: Number(row.lastViewedAt) || 0,
    };
  }

  /** P3-B：导入为新对话。新 id 由调用方生成；工作区绝对路径不恢复。 */
  function importInto(input = {}) {
    const key = String(input.id || "");
    if (!key) return { ok: false, code: "NO_ID" };
    const title = String(input.title || "导入的对话").slice(0, 80) || "导入的对话";
    const createdAt = Number(input.createdAt) || now();
    const status = STATUS_SET.has(String(input.status || "")) ? String(input.status) : "planning";
    const taskGroup = String(input.taskGroup ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TASK_GROUP_CHARS);
    const tags = (Array.isArray(input.tags) ? input.tags : [])
      .slice(0, MAX_TASK_TAGS)
      .map((t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TASK_TAG_CHARS))
      .filter(Boolean);
    const at = now();
    // 单事务内直接写 SQL：不再调用 upsertConv / replaceTurns，避免嵌套事务（node:sqlite 不支持）
    tx(() => {
      db.prepare(
        "INSERT INTO convs (id,title,createdAt,updatedAt,workEnabled,turnCount,status,taskGroup,tags,workspaceRef) " +
          "VALUES (?,?,?,?,0,0,?,?,?,'') " +
          "ON CONFLICT(id) DO UPDATE SET title=excluded.title, updatedAt=excluded.updatedAt, " +
          "status=excluded.status, taskGroup=excluded.taskGroup, tags=excluded.tags",
      ).run(key, title, createdAt, at, status, taskGroup, JSON.stringify(tags));
      db.prepare("DELETE FROM turns WHERE convId=?").run(key);
      const ins = db.prepare("INSERT INTO turns (convId,seq,role,text) VALUES (?,?,?,?)");
      let kept = 0;
      let chars = 0;
      for (const t of Array.isArray(input.turns) ? input.turns : []) {
        const screened = screenTurnText(t?.text);
        if (!screened.ok) continue;
        if (kept >= maxTurns || chars + screened.text.length > maxTotalChars) break;
        ins.run(key, kept, t.role === "user" ? "user" : "assistant", screened.text);
        chars += screened.text.length;
        kept += 1;
      }
      db.prepare("UPDATE convs SET turnCount=?, updatedAt=? WHERE id=?").run(kept, at, key);
    });
    prune();
    return { ok: true, kept: Number(db.prepare("SELECT turnCount FROM convs WHERE id=?").get(key)?.turnCount) || 0 };
  }

  function stats() {
    return {
      conversations: Number(db.prepare("SELECT COUNT(*) AS n FROM convs").get()?.n || 0),
      turns: Number(db.prepare("SELECT COUNT(*) AS n FROM turns").get()?.n || 0),
    };
  }

  return {
    upsertConv,
    rename,
    setWork,
    setStatus,
    setTaskGroup,
    setTags,
    setWorkspaceRef,
    setPinned,
    setLastViewedAt,
    setKind,
    createTask,
    saveSteps,
    listSteps,
    updateStep,
    moveToGroup,
    listGroups,
    createGroup,
    renameGroup,
    removeGroup,
    setGroupPinned,
    appendTurn,
    replaceTurns,
    list,
    get,
    exportSummary,
    importInto,
    remove,
    clear,
    stats,
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
    kind: db.kind,
  };
}
