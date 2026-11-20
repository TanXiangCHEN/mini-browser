import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FORCE_RESET_ENV,
  IndexStartupError,
  PersistentIndex,
  PersistentStore,
} from "../src/recall";

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "recall-startup-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发句柄占用，不阻塞测试
    }
  }
  delete process.env[FORCE_RESET_ENV];
  vi.restoreAllMocks();
});

/**
 * 造一个「已有数据、但 schema 缺列」的库。
 * 版本号设成当前版本，打开时直接走 ensureSchema：
 * documents 缺 visits_total，建 documents_visits_idx 时必然报 no such column。
 */
function makeNonEmptyBrokenDb(dbPath: string): void {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE documents (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL DEFAULT '',
      lang TEXT NOT NULL DEFAULT '',
      first_seen INTEGER NOT NULL DEFAULT 0,
      last_seen INTEGER NOT NULL DEFAULT 0,
      simhash TEXT
    );
    INSERT INTO documents (id, body, lang) VALUES ('keep', '知乎 知识 社区', 'zh');
  `);
  db.pragma("user_version = 8");
  db.close();
}

describe("启动保护：非空库不得静默降级", () => {
  it("schema 错误 + 有数据 → 抛错、不建新空库、错误含隔离路径与原因", () => {
    const dir = makeDir();
    const dbPath = join(dir, "index.db");
    makeNonEmptyBrokenDb(dbPath);

    let caught: unknown;
    try {
      new PersistentStore(dbPath);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(IndexStartupError);
    const err = caught as IndexStartupError;
    expect(err.name).toBe("IndexStartupError");
    expect(err.quarantinedPath.startsWith(`${dbPath}.corrupt-`)).toBe(true);
    expect(err.message).toContain("被隔离文件");
    expect(err.message).toContain(err.quarantinedPath);
    expect(err.message).toContain("触发原因");
    expect(err.message).toContain("no such column");
    expect(err.message).toContain(FORCE_RESET_ENV);

    // 关键：没有在 dbPath 上新建空库
    expect(existsSync(dbPath)).toBe(false);
    // 原数据仍保留在隔离文件里，可人工恢复
    expect(existsSync(err.quarantinedPath)).toBe(true);
    const check = new Database(err.quarantinedPath, { readonly: true });
    try {
      expect(check.prepare("SELECT COUNT(*) AS n FROM documents").get()).toEqual({
        n: 1,
      });
    } finally {
      check.close();
    }
  });

  it(
    "worker 启动失败 → 主线程收到完整启动保护错误（不是一句 ok:false）",
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, "index.db");
      makeNonEmptyBrokenDb(dbPath);

      const index = new PersistentIndex({ dbPath });
      try {
        let caught: unknown;
        try {
          await index.ready();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        const err = caught as Error;
        expect(err.name).toBe("IndexStartupError");
        expect(err.message).toContain("被隔离文件");
        expect(err.message).toContain(".corrupt-");
        expect(err.message).toContain("恢复操作");
        expect(existsSync(dbPath)).toBe(false);
      } finally {
        await index.crash();
      }
    },
  );

  it("显式强制重置开关 → 继续启动为空库并打印醒目警告", () => {
    const dir = makeDir();
    const dbPath = join(dir, "index.db");
    makeNonEmptyBrokenDb(dbPath);

    process.env[FORCE_RESET_ENV] = "1";
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});

    const store = new PersistentStore(dbPath);
    try {
      expect(store.stats().documents).toBe(0);
      expect(store.stats().aliases).toBe(0);
      expect(existsSync(dbPath)).toBe(true);
      expect(readdirSync(dir).filter((f) => f.includes(".corrupt-")).length).toBeGreaterThan(0);

      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain("警告");
      expect(String(warn.mock.calls[0][0])).toContain(FORCE_RESET_ENV);
    } finally {
      store.close();
    }
  });
});

describe("启动保护：正常恢复路径不受影响", () => {
  it("纯损坏且无数据 → 仍按原行为隔离并启动空库", () => {
    const dir = makeDir();
    const dbPath = join(dir, "index.db");
    writeFileSync(
      dbPath,
      Buffer.from("\u00ffgarbage-not-a-database".repeat(64)),
    );

    const store = new PersistentStore(dbPath);
    try {
      expect(store.stats().documents).toBe(0);
      expect(store.stats().aliases).toBe(0);
    } finally {
      store.close();
    }
    expect(readdirSync(dir).filter((f) => f.includes(".corrupt-")).length).toBeGreaterThan(0);
    expect(existsSync(dbPath)).toBe(true);
  });

  it("需要补列 + 需要重建的旧库 → 正常迁移，不触发恢复路径", () => {
    const dir = makeDir();
    const dbPath = join(dir, "legacy.db");

    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        body TEXT NOT NULL DEFAULT '',
        lang TEXT NOT NULL DEFAULT '',
        simhash TEXT,
        first_seen INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        visits_total INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER
      );
      CREATE TABLE aliases (
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        url_canonical TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        visits INTEGER NOT NULL DEFAULT 0,
        first_visit INTEGER NOT NULL DEFAULT 0,
        last_visit INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE chunks (
        doc_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        chunk_text TEXT NOT NULL DEFAULT '',
        vec BLOB
      );
      CREATE VIRTUAL TABLE chunks_fts USING fts5(
        chunk_text, content = '', contentless_delete = 1, tokenize = 'unicode61'
      );
      INSERT INTO documents (id, body, lang, visits_total)
        VALUES ('legacy', '知乎 知识 社区 问答', 'zh', 2);
      INSERT INTO aliases (doc_id, url_canonical, title, visits)
        VALUES ('legacy', 'https://www.zhihu.com/', '知乎网', 2);
    `);
    db.pragma("user_version = 5");
    db.close();

    const store = new PersistentStore(dbPath);
    try {
      expect(store.stats().documents).toBe(1);
      expect(store.stats().aliases).toBe(1);
      expect(readdirSync(dir).filter((f) => f.includes(".corrupt-"))).toEqual([]);
      expect(
        store.searchFts("知乎", 8, "zh-CN").map((c) => c.url),
      ).toContain("https://www.zhihu.com/");
    } finally {
      store.close();
    }
  });
});
