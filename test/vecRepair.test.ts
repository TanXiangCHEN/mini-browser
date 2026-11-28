import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistentIndex } from '../src/recall';
import { encodeVecQ8 } from '../src/recall/quantize';

const dirs: string[] = [];
const DIM = 4;
const MODEL = `fake@${DIM}`;
const baseEmbed = (): number[] => [0.6, 0.8, 0, 0];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vec-repair-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 偶发句柄占用，不阻塞清理
    }
  }
});

function withDb<T>(dbPath: string, fn: (db: Database.Database) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function seed(dbPath: string): Promise<void> {
  const index = new PersistentIndex({
    dbPath,
    embed: baseEmbed,
    embedModelId: MODEL,
    embedDim: DIM,
  });
  try {
    await index.ready();
    const now = Date.now();
    await index.upsertDocuments([
      {
        id: 'doc-stale',
        url: 'https://stale.example/a',
        title: 'Stale vector page',
        body: 'stale body text',
        visits: 1,
        lastVisit: now,
      },
      {
        id: 'doc-keep',
        url: 'https://keep.example/b',
        title: 'Keep vector page',
        body: 'keep body text',
        visits: 1,
        lastVisit: now,
      },
    ]);
    await index.flush();
  } finally {
    await index.close();
  }
}

describe('旧向量维度修复与旧布局兼容', () => {
  it(
    '开库时只保留当前维度：旧库无指纹 / 指纹是新的但向量是旧的，都会清掉并重建',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      await seed(dbPath);

      const legacy = encodeVecQ8(new Array<number>(384).fill(0.1));
      withDb(dbPath, (db) => {
        db.prepare("UPDATE chunks SET vec = ? WHERE doc_id = 'doc-stale'").run(legacy);
        db.prepare(
          "INSERT OR REPLACE INTO document_vecs (doc_id, vec) VALUES ('doc-stale', ?)",
        ).run(legacy);
        // 模拟最坑的那类库：指纹已经是当前模型，但向量还是 384 维（余弦恒 0 且无报错）
        db.prepare("UPDATE meta SET value = ? WHERE key = 'embed_model'").run(MODEL);
      });
      expect(
        withDb(
          dbPath,
          (db) =>
            (
              db
                .prepare(
                  "SELECT COUNT(*) AS c FROM chunks WHERE doc_id='doc-stale' AND length(vec) != ?",
                )
                .get(4 + DIM) as { c: number }
            ).c,
        ),
      ).toBeGreaterThan(0);

      const index = new PersistentIndex({
        dbPath,
        embed: baseEmbed,
        embedModelId: MODEL,
        embedDim: DIM,
      });
      try {
        await index.ready();
        // 维度不符的行已置空；计划已失效
        const staleLeft = withDb(dbPath, (db) => ({
          chunk: (
            db
              .prepare(
                "SELECT COUNT(*) AS c FROM chunks WHERE doc_id='doc-stale' AND vec IS NOT NULL",
              )
              .get() as { c: number }
          ).c,
          doc: (
            db
              .prepare("SELECT COUNT(*) AS c FROM document_vecs WHERE doc_id='doc-stale'")
              .get() as { c: number }
          ).c,
          plan: (
            db.prepare("SELECT value FROM meta WHERE key='chunk_plan'").get() as
              { value?: string } | undefined
          )?.value,
        }));
        expect(staleLeft.chunk).toBe(0);
        expect(staleLeft.doc).toBe(0);
        expect(staleLeft.plan).toBeUndefined();

        expect(await index.reindexChunkVectors()).toBe(1);
        await index.flush();
      } finally {
        await index.close();
      }

      const after = withDb(dbPath, (db) => ({
        chunk: db
          .prepare(
            "SELECT length(vec) - 4 AS dim, COUNT(*) AS c FROM chunks WHERE doc_id='doc-stale' AND vec IS NOT NULL GROUP BY dim",
          )
          .all() as Array<{ dim: number; c: number }>,
        doc: (
          db
            .prepare("SELECT length(vec) - 4 AS dim FROM document_vecs WHERE doc_id='doc-stale'")
            .get() as { dim: number } | undefined
        )?.dim,
        keep: (
          db
            .prepare("SELECT COUNT(*) AS c FROM chunks WHERE doc_id='doc-keep' AND vec IS NOT NULL")
            .get() as { c: number }
        ).c,
        plan: (
          db.prepare("SELECT value FROM meta WHERE key='chunk_plan'").get() as
            { value?: string } | undefined
        )?.value,
      }));
      expect(after.chunk.length).toBe(1);
      expect(after.chunk[0].dim).toBe(DIM);
      expect(after.chunk[0].c).toBeGreaterThan(0);
      expect(after.doc).toBe(DIM);
      // 维度本来就正确的另一篇不受影响
      expect(after.keep).toBeGreaterThan(0);
      expect(after.plan).toBeTruthy();
    },
  );

  it(
    '旧布局 chunk 0 的整篇向量会迁入 document_vecs，并按整篇门槛而不是块门槛判定',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      await seed(dbPath);

      // 造一条余弦恰好 0.75 的向量：过整篇 0.72，过不了块 0.78
      const v = [0.75, Math.sqrt(1 - 0.75 * 0.75), 0, 0];
      const buf = encodeVecQ8(v);
      withDb(dbPath, (db) => {
        db.prepare("DELETE FROM document_vecs WHERE doc_id='doc-keep'").run();
        db.prepare("UPDATE chunks SET vec = ? WHERE doc_id='doc-keep' AND ordinal = 0").run(buf);
      });

      const index = new PersistentIndex({
        dbPath,
        embed: () => [1, 0, 0, 0],
        embedModelId: MODEL,
        embedDim: DIM,
      });
      try {
        await index.ready();
        const hits = await index.vec.search('legacy probe', {
          limit: 8,
          signal: new AbortController().signal,
        });
        expect(hits).toHaveLength(1);
        expect(hits[0].score).toBeGreaterThan(0.72);
        expect(hits[0].score).toBeLessThan(0.78);
      } finally {
        await index.close();
      }

      const copied = withDb(
        dbPath,
        (db) =>
          (
            db.prepare("SELECT COUNT(*) AS c FROM document_vecs WHERE doc_id='doc-keep'").get() as {
              c: number;
            }
          ).c,
      );
      expect(copied).toBe(1);
    },
  );
});
