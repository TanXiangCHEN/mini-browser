/**
 * SQLite 后端适配
 *
 * 为什么要适配：打包配置排除了整个 node_modules（主进程按「零 npm 运行依赖」设计），
 * 而 `better-sqlite3` 是原生模块，装进包里还得跟着 Electron ABI 重编译。
 * Electron 45 / Node 24 自带 `node:sqlite`，功能足够（WAL、预处理语句、事务），
 * 所以运行期优先用它；开发机上没有时才回退到 better-sqlite3。
 *
 * 两者 API 有差异，这里统一成 better-sqlite3 的形状（pragma / transaction / prepare），
 * 让 store.mjs 不必分叉：
 *   - `db.pragma('journal_mode = WAL')` → `db.exec('PRAGMA journal_mode = WAL')`
 *   - `db.transaction(fn)` → 手写 BEGIN / COMMIT / ROLLBACK
 *   - `stmt.all() / get() / run()` 两边一致，位置参数都是 `?`
 *
 * 用 createRequire 而不是静态 import：静态 import 会把原生模块写进依赖图，
 * 打包后被扫描成「缺失的 npm 依赖」，也会在旧运行时直接抛 Module not found。
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let cached = null;

/** 选后端：node:sqlite 优先，better-sqlite3 兜底；两个都没有就明确报错 */
function backend() {
  if (cached) return cached;
  try {
    const { DatabaseSync } = require("node:sqlite");
    if (typeof DatabaseSync === "function") {
      cached = { kind: "node:sqlite", open: (path) => new DatabaseSync(path) };
      return cached;
    }
  } catch {
    /* 旧运行时没有 node:sqlite，继续尝试原生模块 */
  }
  try {
    const mod = require("better-sqlite3");
    const Database = mod?.default || mod;
    if (typeof Database === "function") {
      cached = { kind: "better-sqlite3", open: (path) => new Database(path) };
      return cached;
    }
  } catch (e) {
    throw new Error(
      "缺少 SQLite 后端：当前 Node / Electron 未提供 node:sqlite，也没有安装 better-sqlite3（" +
        (e?.message || e) +
        "）",
    );
  }
  throw new Error("缺少 SQLite 后端：node:sqlite 与 better-sqlite3 都不可用");
}

/** 打开数据库；返回统一形状的对象（pragma / exec / prepare / transaction / close） */
export function openDatabase(path) {
  const b = backend();
  const raw = b.open(path);
  const nodeNative = b.kind === "node:sqlite";
  return {
    kind: b.kind,
    raw,
    exec(sql) {
      raw.exec(sql);
    },
    /** 兼容 better-sqlite3 的 db.pragma('key = value') 写法 */
    pragma(statement) {
      raw.exec("PRAGMA " + statement);
    },
    prepare(sql) {
      const stmt = raw.prepare(sql);
      return {
        all: (...args) => stmt.all(...args),
        get: (...args) => stmt.get(...args),
        run: (...args) => stmt.run(...args),
      };
    },
    /** 事务：node:sqlite 没有 db.transaction()，用显式语句包一层 */
    transaction(fn) {
      if (!nodeNative && typeof raw.transaction === "function") {
        return raw.transaction(fn);
      }
      return (...args) => {
        raw.exec("BEGIN");
        try {
          const result = fn(...args);
          raw.exec("COMMIT");
          return result;
        } catch (e) {
          try {
            raw.exec("ROLLBACK");
          } catch {}
          throw e;
        }
      };
    },
    close() {
      raw.close();
    },
  };
}

/** 自检 / 诊断用：当前选中的后端名 */
export function sqliteBackendKind() {
  try {
    return backend().kind;
  } catch {
    return "none";
  }
}
