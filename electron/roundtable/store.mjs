/**
 * 多 AI 圆桌 · SQLite 存档
 *
 * 每个项目群一个 SQLite 文件：配置 / 统计 / 断点存 meta，消息按事件追加，
 * 通过 SQL 视图投影出当前窗口。WAL 让「存档写入」与「UI 读状态」互不阻塞。
 *
 * 兼容：首次运行时若只有老版 roundtable.json，会一次性迁入 SQLite，
 * 原 JSON 文件保留只读，不再继续写。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { openDatabase } from "./sqlite.mjs";

const DB_FILE = "roundtable.db";
const KEEP_MESSAGES = 300;
const IDEM_LIMIT = 500;
const ID = (prefix) =>
  prefix + "-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/** SQLite 会顺带创建 -wal / -shm；逐个收紧，失败只记日志（Windows 上由 icacls 处理更可靠） */
function secureFiles(path, onLog) {
  for (const p of [path, path + "-wal", path + "-shm"]) {
    if (!existsSync(p)) continue;
    try {
      chmodSync(p, 0o600);
    } catch (e) {
      onLog("设置存档文件权限失败：" + e?.message);
    }
  }
}

export function createRoundtableStore(dir, opts = {}) {
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, DB_FILE);
  const legacyPath = join(dir, "roundtable.json");
  const onLog = opts.onLog || (() => {});
  const db = openDatabase(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS idem (
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY(scope, key)
    );
    CREATE INDEX IF NOT EXISTS idem_at ON idem(at);
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_at ON events(at);
    CREATE VIEW IF NOT EXISTS messages AS
      SELECT seq, id, at,
             json_extract(payload, '$.round') AS round,
             json_extract(payload, '$.speakerId') AS speakerId,
             json_extract(payload, '$.speakerName') AS speakerName,
             json_extract(payload, '$.kind') AS kind,
             json_extract(payload, '$.text') AS text,
             payload
      FROM events;
  `);
  secureFiles(dbPath, onLog);

  const getMetaStmt = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMetaStmt = db.prepare(
    "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const insertStmt = db.prepare(
    "INSERT INTO events(id, at, payload) VALUES(?, ?, ?) ON CONFLICT(id) DO NOTHING",
  );
  const pruneStmt = db.prepare(
    "DELETE FROM events WHERE seq NOT IN (SELECT seq FROM events ORDER BY seq DESC LIMIT ?)",
  );
  const getIdemStmt = db.prepare("SELECT value FROM idem WHERE scope = ? AND key = ?");
  const setIdemStmt = db.prepare(
    "INSERT INTO idem(scope, key, value, at) VALUES(?, ?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value, at = excluded.at",
  );
  const trimIdemStmt = db.prepare(
    "DELETE FROM idem WHERE scope = ? AND key NOT IN (SELECT key FROM idem WHERE scope = ? ORDER BY at DESC LIMIT ?)",
  );
  const clearIdemStmt = db.prepare("DELETE FROM idem WHERE scope = ?");

  const getMeta = (key) => getMetaStmt.get(key)?.value;
  const setMeta = (key, value) => setMetaStmt.run(key, JSON.stringify(value));
  const getJsonMeta = (key, fallback) => parseJson(getMeta(key), fallback);
  const readEvents = () =>
    db
      .prepare("SELECT payload FROM events ORDER BY seq")
      .all()
      .map((r) => parseJson(r.payload, null))
      .filter(Boolean);

  function migrateLegacy() {
    if (getMeta("config") || !existsSync(legacyPath)) return;
    try {
      const data = JSON.parse(readFileSync(legacyPath, "utf8"));
      if (data?.version !== 1) return;
      db.transaction(() => {
        setMeta("config", data.config || {});
        setMeta("stats", data.stats || {});
        for (const m of (Array.isArray(data.messages) ? data.messages : []).slice(-KEEP_MESSAGES)) {
          insertStmt.run(m.id || ID("msg"), Number(m.at) || Date.now(), JSON.stringify(m));
        }
      })();
      onLog("已从 roundtable.json 迁移到 SQLite 存档");
    } catch (e) {
      onLog("迁移旧存档失败：" + e?.message);
    }
  }

  migrateLegacy();

  /**
   * 崩溃恢复自检：校验事件日志与 messages 投影视图的一致性。
   * 投影由 events 表 + SQL VIEW 实时计算，不会落盘腐化；真正需要修复的是
   * 半途崩溃时可能残留的非法 JSON 事件（例如写入被打断）。这里检测并剔除，
   * 保证 load() 不会静默丢消息。返回报告供自检与诊断使用。
   */
  function verifyProjection() {
    const rows = db.prepare("SELECT seq, id, payload FROM events ORDER BY seq").all();
    const invalid = [];
    for (const row of rows) {
      const parsed = parseJson(row.payload, undefined);
      if (parsed === undefined || !parsed || typeof parsed !== "object") invalid.push(row.seq);
    }
    let viewCount = -1;
    try {
      viewCount = db.prepare("SELECT COUNT(*) AS n FROM messages").get().n;
    } catch {
      // 事件日志含非法 JSON 时 json_extract 会抛错，视为投影不一致
      viewCount = -1;
    }
    return {
      ok: invalid.length === 0 && viewCount >= 0,
      eventCount: rows.length,
      viewCount,
      invalidSeqs: invalid,
    };
  }

  function repairProjection() {
    const report = verifyProjection();
    if (!report.invalidSeqs.length) return { removed: 0, ...report };
    const del = db.prepare("DELETE FROM events WHERE seq = ?");
    db.transaction(() => {
      for (const seq of report.invalidSeqs) del.run(seq);
    })();
    const after = verifyProjection();
    onLog("存档自检修复：剔除 " + report.invalidSeqs.length + " 条损坏事件");
    return { removed: report.invalidSeqs.length, ...after };
  }

  // 每次打开存档时先自检并修复，崩溃残留的半条事件不会带进运行期
  repairProjection();

  return {
    dbPath,
    load() {
      return {
        config: parseJson(getMeta("config"), null),
        messages: readEvents(),
        stats: parseJson(getMeta("stats"), null),
        runtime: parseJson(getMeta("runtime"), null),
        tasks: parseJson(getMeta("tasks"), []),
      };
    },
    saveConfig(config) {
      setMeta("config", config);
    },
    saveStats(stats) {
      setMeta("stats", stats);
    },
    saveRuntime(runtime) {
      setMeta("runtime", runtime);
    },
    saveTasks(tasks) {
      setMeta("tasks", tasks);
    },
    /** 通用 meta 读写，供路由冷却等跨重启状态使用（值为 JSON 对象） */
    getJson(key, fallback = null) {
      return getJsonMeta(key, fallback);
    },
    setJson(key, value) {
      setMeta(key, value);
    },
    /** 幂等键：按 scope 隔离，返回已存值或 null；写入后按 scope 修剪到 500 条 */
    getIdem(scope, key) {
      const raw = getIdemStmt.get(scope, key)?.value;
      return raw ? parseJson(raw, null) : null;
    },
    rememberIdem(scope, key, value) {
      if (!key) return;
      setIdemStmt.run(scope, key, JSON.stringify(value || {}), Date.now());
      trimIdemStmt.run(scope, scope, IDEM_LIMIT);
    },
    clearIdem(scope) {
      if (scope) clearIdemStmt.run(scope);
      else db.prepare("DELETE FROM idem").run();
    },
    /** 自检：返回事件日志与投影视图的一致性报告 */
    verifyProjection,
    repairProjection,
    appendMessage(msg) {
      insertStmt.run(msg.id || ID("msg"), Number(msg.at) || Date.now(), JSON.stringify(msg));
      pruneStmt.run(KEEP_MESSAGES);
      secureFiles(dbPath, onLog);
    },
    clearMessages() {
      db.prepare("DELETE FROM events").run();
    },
    /** 调试 / 自检：直接拿原始配置（含令牌，不进 UI / HTTP） */
    rawConfig() {
      return parseJson(getMeta("config"), null);
    },
    close() {
      try {
        db.close();
      } catch (e) {
        onLog("关闭存档失败：" + e?.message);
      }
    },
  };
}
