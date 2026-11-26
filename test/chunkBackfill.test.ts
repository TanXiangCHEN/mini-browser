import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistentIndex } from '../src/recall';
import { chunkBody, chunkEmbeddingTexts, INDEX_CHUNK_OPTIONS } from '../src/recall/chunking';
import type {
  ChunkRebuildBatch,
  ChunkRebuildResult,
  StoreRequestBody,
} from '../src/recall/storeProtocol';

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chunk-backfill-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发句柄占用，不阻塞清理
    }
  }
});

const embed = (text: string): number[] => {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) % 9973;
  return [1, h / 9973, (text.length % 89) / 89];
};

/** 每段 ~70 字：120 字分块下正好一段一块 */
function paragraph(tag: string, n: number): string {
  return Array.from({ length: 6 }, (_, i) => `${tag}${n}w${i}`).join(' ');
}

function bodyOf(tag: string, paragraphs: number): string {
  return Array.from({ length: paragraphs }, (_, i) => paragraph(tag, i)).join('\n\n');
}

const LONG = bodyOf('deepalpha', 60); // 约 4300 字 → 长文档位 32
const SHORT = bodyOf('shallowzulu', 30); // 约 2100 字 → 短文档 16

const docs = [
  { id: 'doc-long', url: 'https://long.example.com/a', title: 'Deep alpha long page', body: LONG },
  { id: 'doc-short', url: 'https://short.example.com/b', title: 'Shallow zulu short page', body: SHORT },
];

function ordinalsOf(body: string, limit?: number): number[] {
  return chunkEmbeddingTexts(body, limit).map((item) => item.ordinal);
}

interface Row {
  ordinal: number;
  start_offset: number;
  end_offset: number;
  vec: Buffer | null;
}

function rowsOf(dbPath: string, docId: string): Row[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        'SELECT ordinal, start_offset, end_offset, vec FROM chunks WHERE doc_id = ? ORDER BY ordinal ASC',
      )
      .all(docId) as Row[];
  } finally {
    db.close();
  }
}

function mutateDb(dbPath: string, fn: (db: Database.Database) => void): void {
  const db = new Database(dbPath);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

/** 把长文改回「16 块向量」的旧状态，并把计划指纹改成旧值 */
function retrofitLongTo16(dbPath: string): void {
  const oldLong = new Set(ordinalsOf(LONG, 16));
  mutateDb(dbPath, (db) => {
    const rows = rowsOf(dbPath, 'doc-long');
    const template = rows.find((row) => row.vec !== null)?.vec;
    expect(template).toBeDefined();
    db.prepare('UPDATE chunks SET vec = NULL WHERE doc_id = ?').run('doc-long');
    const put = db.prepare('UPDATE chunks SET vec = ? WHERE doc_id = ? AND ordinal = ?');
    for (const ordinal of oldLong) put.run(template, 'doc-long', ordinal);
    db.prepare("UPDATE meta SET value = 'chunks:120-120:16:legacy' WHERE key = 'chunk_plan'").run();
  });
}

describe('老库块向量按新分档迁移', () => {
  it(
    '按 16 建的块向量会补到长文 32，短文保持 16；重复运行幂等',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');

      const first = new PersistentIndex({ dbPath, embed });
      try {
        await first.ready();
        await first.upsertDocuments(docs);
      } finally {
        await first.close();
      }

      // 把长文退回「16 块向量」的旧状态（新分档的采样点与 16 档只有部分重合，必须整体重写）
      const oldLong = new Set(ordinalsOf(LONG, 16));
      retrofitLongTo16(dbPath);
      expect(oldLong.size).toBe(16);
      expect(rowsOf(dbPath, 'doc-long').filter((r) => r.vec !== null)).toHaveLength(16);

      const second = new PersistentIndex({ dbPath, embed });
      try {
        await second.ready();
        expect(await second.reindexChunkVectors()).toBe(1);
      } finally {
        await second.close();
      }

      const expectedLong = new Set(ordinalsOf(LONG));
      const longRows = rowsOf(dbPath, 'doc-long');
      expect(expectedLong.size).toBe(32);
      expect(longRows.filter((r) => r.vec !== null).map((r) => r.ordinal)).toEqual(
        [...expectedLong].sort((a, b) => a - b),
      );
      // 短文本来就在 16 档，迁移不应碰它
      expect(rowsOf(dbPath, 'doc-short').filter((r) => r.vec !== null)).toHaveLength(16);

      // 计划指纹已落盘：再开一次不应重复重建
      const third = new PersistentIndex({ dbPath, embed });
      try {
        await third.ready();
        expect(await third.reindexChunkVectors()).toBe(0);
      } finally {
        await third.close();
      }
    },
  );

  it(
    '旧分块边界（非 120 字）会按当前参数重建 offset 与字面块',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');

      const first = new PersistentIndex({ dbPath, embed });
      try {
        await first.ready();
        await first.upsertDocuments([docs[0]]);
      } finally {
        await first.close();
      }

      mutateDb(dbPath, (db) => {
        db.prepare('DELETE FROM chunks WHERE doc_id = ?').run('doc-long');
        const legacy = chunkBody(LONG, { min: 200, max: 300 });
        const insert = db.prepare(
          'INSERT INTO chunks (doc_id, ordinal, start_offset, end_offset, vec) VALUES (?, ?, ?, ?, ?)',
        );
        legacy.forEach((chunk, ordinal) => insert.run('doc-long', ordinal, chunk.start, chunk.end, null));
        db.prepare("UPDATE meta SET value = 'chunks:120-120:16:legacy' WHERE key = 'chunk_plan'").run();
      });

      const second = new PersistentIndex({ dbPath, embed });
      try {
        await second.ready();
        expect(await second.reindexChunkVectors()).toBe(1);
      } finally {
        await second.close();
      }

      const current = chunkBody(LONG, INDEX_CHUNK_OPTIONS);
      const rows = rowsOf(dbPath, 'doc-long');
      expect(rows.map((r) => r.start_offset)).toEqual(current.map((c) => c.start));
      expect(rows.map((r) => r.end_offset)).toEqual(current.map((c) => c.end));
      expect(rows.filter((r) => r.vec !== null).map((r) => r.ordinal)).toEqual(
        ordinalsOf(LONG).sort((a, b) => a - b),
      );
    },
  );

  it(
    '取件后正文被改写：旧批次向量整批丢弃，本轮不落指纹',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');

      const first = new PersistentIndex({ dbPath, embed });
      try {
        await first.ready();
        await first.upsertDocuments(docs);
      } finally {
        await first.close();
      }
      retrofitLongTo16(dbPath);

      const second = new PersistentIndex({ dbPath, embed });
      try {
        await second.ready();
        const rpc = second as unknown as { send<T>(req: StoreRequestBody): Promise<T> };
        const batch = await rpc.send<ChunkRebuildBatch>({ type: 'chunkRebuild.next', limit: 8 });
        expect(batch.docs.map((doc) => doc.id)).toEqual(['doc-long']);

        // 取件之后正文被改写：正常 upsert 会按新分档重写分块与 32 条向量
        const edited = `${LONG}\n\n${paragraph('deepalphaedited', 999)}`;
        await second.upsertDocuments([{ ...docs[0], body: edited }]);
        await second.flush();
        expect(rowsOf(dbPath, 'doc-long').filter((row) => row.vec !== null)).toHaveLength(32);

        // 用取件时的旧 simhash 回写：必须整批丢弃，不能把 32 条覆盖成 1 条
        await rpc.send<number>({
          type: 'chunkRebuild.apply',
          docs: [
            {
              id: 'doc-long',
              simhash: batch.docs[0].simhash,
              vectors: [[9, 9, 9]] as Array<number[] | null>,
              docVector: null,
            },
          ],
        });
        expect(rowsOf(dbPath, 'doc-long').filter((row) => row.vec !== null)).toHaveLength(32);

        const result = await rpc.send<ChunkRebuildResult>({ type: 'chunkRebuild.finish' });
        expect(result.complete).toBe(false);

        // 再走公开入口：正文已是新分档，扫描无待办，落指纹收尾
        expect(await second.reindexChunkVectors()).toBe(0);
      } finally {
        await second.close();
      }

      const third = new PersistentIndex({ dbPath, embed });
      try {
        await third.ready();
        expect(await third.reindexChunkVectors()).toBe(0);
      } finally {
        await third.close();
      }
    },
  );
});
