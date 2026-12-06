/**
 * AI 项目群 · 自动化任务管理的持久化存储（M5）
 *
 * 接口与 store.mjs 的 createMemoryStore 完全一致，wire 层可直接替换：
 *   createRun / getRun / updateRun / listRuns / saveTasks / getTasks /
 *   appendAudit / auditFor / clear / close
 *
 * 落盘 userData/manager/runs.db，复用 roundtable/sqlite.mjs 的 openDatabase
 * （node:sqlite 优先、better-sqlite3 兜底，零 npm 运行依赖）。
 * 读方法一律返回深拷贝，防止调用方绕过状态机直接改内部。
 *
 * 隐私：只存归因（taskId / channel / verdict / 时间戳 / 计数），
 * 不存 apikey、端点明文、prompt 原文或模型正文；artifact 只存长度不存内容。
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase as defaultOpenDatabase } from "../roundtable/sqlite.mjs";

function clone(value) {
  return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
}

/**
 * @param {object} deps
 * @param {string} deps.dir          落盘目录（userData/manager）
 * @param {Function} [deps.openDatabase]  注入的 SQLite 工厂（测试用）
 * @param {Function} [deps.mkdir]    注入的建目录函数（测试用）
 */
export function createSqliteStore({
  dir,
  openDatabase = defaultOpenDatabase,
  mkdir = mkdirSync,
} = {}) {
  if (!dir) throw new Error("manager/sqlite-store: 缺少 dir");
  mkdir(dir, { recursive: true });
  const db = openDatabase(join(dir, "runs.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      run_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      run_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (run_id, task_id)
    );
    CREATE TABLE IF NOT EXISTS audit (
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_run ON tasks(run_id);
    CREATE INDEX IF NOT EXISTS idx_audit_run ON audit(run_id, seq);
  `);

  const putRun = db.prepare(
    "INSERT INTO runs(run_id, payload) VALUES(?, ?) " +
      "ON CONFLICT(run_id) DO UPDATE SET payload = excluded.payload",
  );
  const getRunStmt = db.prepare("SELECT payload FROM runs WHERE run_id = ?");
  const listRunsStmt = db.prepare("SELECT payload FROM runs");
  const putTask = db.prepare(
    "INSERT INTO tasks(run_id, task_id, payload) VALUES(?, ?, ?) " +
      "ON CONFLICT(run_id, task_id) DO UPDATE SET payload = excluded.payload",
  );
  const getTasksStmt = db.prepare("SELECT payload FROM tasks WHERE run_id = ?");
  const delTasksStmt = db.prepare("DELETE FROM tasks WHERE run_id = ?");
  const maxSeqStmt = db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM audit WHERE run_id = ?");
  const putAudit = db.prepare("INSERT INTO audit(run_id, seq, payload) VALUES(?, ?, ?)");
  const getAuditStmt = db.prepare("SELECT payload FROM audit WHERE run_id = ? ORDER BY seq ASC");

  return {
    createRun(run) {
      const saved = clone(run);
      putRun.run(String(saved.runId), JSON.stringify(saved));
      return clone(saved);
    },
    getRun(runId) {
      const row = getRunStmt.get(String(runId));
      return row ? JSON.parse(row.payload) : null;
    },
    updateRun(runId, patch) {
      const found = this.getRun(String(runId));
      if (!found) return null;
      Object.assign(found, clone(patch));
      putRun.run(String(runId), JSON.stringify(found));
      return clone(found);
    },
    listRuns() {
      return listRunsStmt.all().map((r) => JSON.parse(r.payload));
    },
    saveTasks(runId, list) {
      const saved = (Array.isArray(list) ? list : []).map(clone);
      db.transaction(() => {
        delTasksStmt.run(String(runId));
        for (const task of saved) putTask.run(String(runId), String(task.id), JSON.stringify(task));
      })();
      return clone(saved);
    },
    getTasks(runId) {
      return getTasksStmt.all(String(runId)).map((r) => JSON.parse(r.payload));
    },
    appendAudit(runId, entry) {
      const seq = Number(maxSeqStmt.get(String(runId))?.n || 0) + 1;
      const saved = clone({ seq, at: 0, ...entry });
      putAudit.run(String(runId), seq, JSON.stringify(saved));
      return clone(saved);
    },
    auditFor(runId) {
      return getAuditStmt.all(String(runId)).map((r) => JSON.parse(r.payload));
    },
    clear() {
      db.exec("DELETE FROM runs; DELETE FROM tasks; DELETE FROM audit;");
    },
    close() {
      db.close();
    },
    /** 自检用：当前 SQLite 后端名 */
    backendKind() {
      return db.kind;
    },
  };
}
