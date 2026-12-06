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
import { dirname } from "node:path";
import { openDatabase } from "../roundtable/sqlite.mjs";

/** 最多保存的对话数（按 updatedAt 淘汰最旧） */
export const MAX_CONVS = 60;
/** 单对话最多保存的可见轮次 */
export const MAX_TURNS = 400;
/** 单条消息最多保存的字符数 */
export const MAX_TURN_CHARS = 4000;
/** 单条历史总字符上限（按新到旧保留，超出丢最旧） */
export const MAX_TOTAL_CHARS = 2_000_000;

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

  const tx = (fn) => db.transaction(fn)();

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
      "INSERT INTO convs (id,title,createdAt,updatedAt,workEnabled,turnCount) " +
        "VALUES (?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET title=excluded.title, updatedAt=excluded.updatedAt",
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

  /** 单条可见消息追加；整条敏感 / 超长即跳过，不写残缺内容 */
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

  /** 对话列表（按最近更新排序），供侧栏查看 */
  function list() {
    return db
      .prepare(
        "SELECT id,title,createdAt,updatedAt,workEnabled,turnCount FROM convs ORDER BY updatedAt DESC",
      )
      .all()
      .map((r) => ({
        id: r.id,
        title: r.title,
        createdAt: Number(r.createdAt) || 0,
        updatedAt: Number(r.updatedAt) || 0,
        workEnabled: !!r.workEnabled,
        messageCount: Number(r.turnCount) || 0,
        archived: true,
      }));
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
    appendTurn,
    replaceTurns,
    list,
    get,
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
