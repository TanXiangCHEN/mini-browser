import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistentIndex, type StoreDocument } from '../src/recall';
import { chunkBody, INDEX_CHUNK_OPTIONS } from '../src/recall/chunking';

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'recall-cross-block-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发句柄占用，测试结束不阻塞
    }
  }
});

/** 唯一词与高频词：唯一词只出现在「全覆盖」文档里 */
const RARE = 'quantumzebra';
const COMMON = 'p95';

function filler(tag: string, count: number): string {
  const out: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    out.push(`${tag}${String(i).padStart(2, '0')}token`);
  }
  return out.join(' ');
}

/** 两个词故意落在不同标题块：块级 FTS 的单块 AND 必然不可命中 */
const fullBody = [
  '# Part one',
  '',
  `${filler('fa', 12)} and ${RARE} shows up here.`,
  '',
  '# Part two',
  '',
  `${filler('fb', 12)} where ${COMMON} is measured.`,
].join('\n');

/** 只有一个块，且高频词在同一块里重复出现（同块命中的强候选） */
const partialBody = [
  '# Common only',
  '',
  `${filler('pc', 10)} ${COMMON} ${COMMON} ${COMMON} ${COMMON} ${COMMON} retried.`,
].join('\n');

/** 高频词铺在很多个块里：分散度加成最大，但覆盖率只有一半 */
const spamSections = ['# A', '# B', '# C', '# D']
  .map((heading, i) => `${heading}\n\n${filler(`s${i}`, 12)} ${COMMON} latency.`)
  .join('\n\n');

const docs: StoreDocument[] = [
  {
    id: 'full',
    url: 'https://alpha.example.com/guides/full',
    title: 'Alpha handbook',
    body: fullBody,
    visits: 10,
  },
  {
    id: 'partial',
    url: 'https://beta.example.com/guides/partial',
    title: 'Beta handbook',
    body: partialBody,
    visits: 9,
  },
  {
    id: 'spam',
    url: 'https://gamma.example.com/guides/spam',
    title: 'Gamma handbook',
    body: spamSections,
    visits: 8,
  },
  ...Array.from({ length: 5 }, (_, i) => ({
    id: `freq${i}`,
    url: `https://freq${i}.example.com/guides/page`,
    title: `Frequency ${i} handbook`,
    body: `# Section\n\n${filler(`f${i}`, 10)} ${COMMON} recorded.`,
    visits: 1 + i,
  })),
];

async function withIndex<T>(fn: (index: PersistentIndex) => Promise<T>): Promise<T> {
  const index = new PersistentIndex({ dbPath: join(makeDir(), 'index.db') });
  try {
    await index.ready();
    await index.upsertDocuments(docs);
    await index.flush();
    return await fn(index);
  } finally {
    await index.close();
  }
}

const enCtx = (limit = 8) => ({
  signal: new AbortController().signal,
  limit,
  // 关掉拼音通道，确保命中只来自块级 / 整篇正文
  locale: 'en-US',
});

function chunksOf(body: string): ReturnType<typeof chunkBody> {
  // 必须跟生产索引同一份参数：块长变了，跨块判定和 matchRanges 的切法都会跟着变
  return chunkBody(body, INDEX_CHUNK_OPTIONS);
}

describe('跨块多词召回：分块与整篇并行', () => {
  it('两个词分属不同块的文档能被召回（单块 AND 不可达）', { timeout: 40000 }, async () => {
    // 前提校验：两个词确实不在同一个块里
    const chunks = chunksOf(fullBody);
    const rareAt = chunks.findIndex((c) => c.text.includes(RARE));
    const commonAt = chunks.findIndex((c) => c.text.includes(COMMON));
    expect(rareAt).toBeGreaterThanOrEqual(0);
    expect(commonAt).toBeGreaterThanOrEqual(0);
    expect(rareAt).not.toBe(commonAt);

    await withIndex(async (index) => {
      const results = await index.fts.search(`${RARE} ${COMMON}`, enCtx());
      const full = results.find((c) => c.url === docs[0].url);
      expect(full).toBeDefined();
      expect(full?.matchKind).toBe('chunk');
    });
  });

  it(
    '覆盖全部查询词的文档排在只覆盖一个词（哪怕同块高频）的文档之前',
    { timeout: 40000 },
    async () => {
      await withIndex(async (index) => {
        const results = await index.fts.search(`${RARE} ${COMMON}`, enCtx());
        const urls = results.map((c) => c.url);
        const fullAt = urls.indexOf(docs[0].url);
        expect(fullAt).toBeGreaterThanOrEqual(0);

        // 单个高频词命中（同块重复 / 多块铺开）都必须排在全覆盖文档之后
        const partialAt = urls.indexOf(docs[1].url);
        if (partialAt >= 0) expect(fullAt).toBeLessThan(partialAt);
        const spamAt = urls.indexOf(docs[2].url);
        if (spamAt >= 0) expect(fullAt).toBeLessThan(spamAt);
      });
    },
  );

  it('单个高频词不会独占前列', { timeout: 40000 }, async () => {
    await withIndex(async (index) => {
      const results = await index.fts.search(`${RARE} ${COMMON}`, enCtx());
      const urls = results.map((c) => c.url);
      // 只有全覆盖文档同时含两个词，它必须排第一，不能是高频词文档
      expect(urls[0]).toBe(docs[0].url);
    });
  });

  it('matchRanges 能按 offset 从 documents.body 还原片段', { timeout: 40000 }, async () => {
    await withIndex(async (index) => {
      const results = await index.fts.search(`${RARE} ${COMMON}`, enCtx());
      const full = results.find((c) => c.url === docs[0].url);
      expect(full?.matchRanges?.length ?? 0).toBeGreaterThan(0);

      const range = (full?.matchRanges ?? [])[0];
      expect(range.field).toBe('body');
      expect(range.start).toBeLessThan(range.end);

      const slice = fullBody.slice(range.start, range.end);
      expect(slice.length).toBeGreaterThan(0);
      expect(slice.includes(RARE) || slice.includes(COMMON)).toBe(true);
      // 还原出来的片段必须与分块结果逐字一致
      expect(chunksOf(fullBody).map((c) => c.text)).toContain(slice);
    });
  });
});
