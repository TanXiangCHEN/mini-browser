#!/usr/bin/env tsx
/**
 * 「逐块向量」天花板探针（只读，不改任何生产代码）。
 *
 * 要回答的问题只有一个：**如果给每块正文各挂一个向量，深处细节能救回多少？**
 * 做法是把两种索引各算一遍，同一份语料、同一套阈值：
 *   A. 现状：一个文档一个向量 = embed(truncate(title + body, 1000))，只看得到开头；
 *   B. 设想：正文按生产参数（200–300 字）切块，每块一个向量，文档取块内最高分。
 * 查询侧完全相同，只是把「向量通道单独召回」的结果拿出来看，
 * 不含 FTS / 热表 / 前缀树——因为要量的是向量通道本身的天花板。
 *
 * 口径与 `searchVec` 一致：同文档多块取最大余弦；阈值取分语种表。
 * 注意：这是**离线探针**，用 float32 余弦，没走 int8 量化，也没有别名展开，
 * 所以它给的是上限估计，不是 holdout4 的最终成绩。最终成绩只认门禁。
 *
 * 用法：npx tsx eval/diagnoseChunkCeiling.ts [--queries eval/queries.holdout4.jsonl]
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedBatch, warmupEmbedder } from '../demo/embed';
import { chunkBody } from '../src/recall/chunking';
import { minVecScoreForQuery } from '../src/recall/vecConfig';
import { canonicalUrl } from '../src/recall/types';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));

interface Page {
  url: string;
  title: string;
  body: string;
  lang: string;
}

interface Query {
  query: string;
  expectedUrl: string | null;
  variant: string;
  subset?: string;
}

function argValue(name: string, fallback: string): string {
  const at = process.argv.indexOf(name);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function loadJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

async function main(): Promise<void> {
  const corpusPath = join(EVAL_DIR, 'corpus.real.jsonl');
  const queriesPath = argValue('--queries', join(EVAL_DIR, 'queries.holdout4.jsonl'));
  const pages = loadJsonl<Page>(corpusPath);
  const queries = loadJsonl<Query>(queriesPath).filter((q) => q.expectedUrl !== null);

  await warmupEmbedder();

  // A. 现状：一文档一向量（与 eval/runEval.ts 完全同口径）
  const docVecs = await embedBatch(
    pages.map((p) => `${p.title ?? ''} ${p.body ?? ''}`.trim()),
  );

  // B. 设想：正文逐块向量（生产分块参数）
  const chunkTexts: string[] = [];
  const chunkDoc: number[] = [];
  const chunksPerDoc: number[] = [];
  pages.forEach((p, idx) => {
    const chunks = chunkBody(p.body ?? '', { min: 200, max: 300 });
    chunksPerDoc.push(chunks.length);
    for (const c of chunks) {
      chunkTexts.push(c.text);
      chunkDoc.push(idx);
    }
  });

  process.stderr.write(
    `[probe] 语料 ${pages.length} 篇 · 切块 ${chunkTexts.length} 块 · 查询 ${queries.length} 条，开始推理…\n`,
  );
  const chunkVecs = await embedBatch(chunkTexts);
  const queryVecs = await embedBatch(queries.map((q) => q.query));

  let chunkCursor = 0;
  const chunkRanges: Array<{ start: number; count: number }> = [];
  for (const count of chunksPerDoc) {
    chunkRanges.push({ start: chunkCursor, count });
    chunkCursor += count;
  }

  const urlToDoc = new Map<string, number>();
  pages.forEach((p, idx) => {
    const key = canonicalUrl(p.url) || p.url.trim();
    if (!urlToDoc.has(key)) urlToDoc.set(key, idx);
  });

  interface Row {
    variant: string;
    docHit: boolean;
    chunkHit: boolean;
    docEmpty: boolean;
    chunkEmpty: boolean;
    docRank: number;
    chunkRank: number;
    docScore: number;
    chunkScore: number;
  }

  const rows: Row[] = [];
  queries.forEach((q, qi) => {
    const target = urlToDoc.get(canonicalUrl(q.expectedUrl ?? '') || (q.expectedUrl ?? ''));
    if (target === undefined) return;
    const vec = queryVecs[qi];
    const floor = minVecScoreForQuery(q.query);

    // A：文档级打分（现状）
    let docBest = -Infinity;
    for (let d = 0; d < docVecs.length; d += 1) {
      const s = cosine(vec, docVecs[d]);
      if (s > docBest) docBest = s;
    }
    // 目标页自己的分数与它的名次
    const docSelf = cosine(vec, docVecs[target]);
    let docRank = 0;
    if (docSelf >= floor) {
      docRank = 1;
      for (let d = 0; d < docVecs.length; d += 1) {
        if (d === target) continue;
        if (cosine(vec, docVecs[d]) > docSelf) docRank += 1;
      }
    }
    const docEmpty = docBest < floor;

    // B：块级打分，文档取最大（设想）
    const selfRange = chunkRanges[target];
    let chunkSelf = -Infinity;
    for (let i = 0; i < selfRange.count; i += 1) {
      const s = cosine(vec, chunkVecs[selfRange.start + i]);
      if (s > chunkSelf) chunkSelf = s;
    }
    const chunkPlus = Math.max(chunkSelf, docSelf); // 与现有单向量合并：取其高
    let chunkRank = 0;
    if (chunkPlus >= floor) {
      chunkRank = 1;
      for (let d = 0; d < pages.length; d += 1) {
        if (d === target) continue;
        const range = chunkRanges[d];
        let best = docSelf >= 0 ? cosine(vec, docVecs[d]) : -Infinity;
        for (let i = 0; i < range.count; i += 1) {
          const s = cosine(vec, chunkVecs[range.start + i]);
          if (s > best) best = s;
        }
        if (best > chunkPlus) chunkRank += 1;
      }
    }
    let globalChunkBest = -Infinity;
    for (let i = 0; i < chunkVecs.length; i += 1) {
      const s = cosine(vec, chunkVecs[i]);
      if (s > globalChunkBest) globalChunkBest = s;
    }
    const chunkEmpty = Math.max(globalChunkBest, docBest) < floor;

    rows.push({
      variant: q.variant,
      docHit: docRank > 0 && docRank <= 10,
      chunkHit: chunkRank > 0 && chunkRank <= 10,
      docEmpty,
      chunkEmpty,
      docRank,
      chunkRank,
      docScore: docSelf,
      chunkScore: chunkPlus,
    });
  });

  const summary = new Map<string, Row[]>();
  for (const row of rows) {
    const list = summary.get(row.variant) ?? [];
    list.push(row);
    summary.set(row.variant, list);
  }

  const pct = (n: number, d: number): string => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : '—');
  console.log('\n== 向量通道单独召回（R@10 / 零结果率）==');
  console.log('档位'.padEnd(18) + 'n'.padStart(4) + '   现状'.padStart(14) + '   逐块'.padStart(14));
  for (const [variant, list] of summary) {
    const n = list.length;
    const docHit = list.filter((r) => r.docHit).length;
    const chunkHit = list.filter((r) => r.chunkHit).length;
    const docEmpty = list.filter((r) => r.docEmpty).length;
    const chunkEmpty = list.filter((r) => r.chunkEmpty).length;
    console.log(
      variant.padEnd(18) +
        String(n).padStart(4) +
        `   ${pct(docHit, n).padStart(6)} / ${pct(docEmpty, n).padStart(5)}` +
        `   ${pct(chunkHit, n).padStart(6)} / ${pct(chunkEmpty, n).padStart(5)}`,
    );
  }
  const all = rows.length;
  const docHit = rows.filter((r) => r.docHit).length;
  const chunkHit = rows.filter((r) => r.chunkHit).length;
  const docEmpty = rows.filter((r) => r.docEmpty).length;
  const chunkEmpty = rows.filter((r) => r.chunkEmpty).length;
  console.log(
    '合计'.padEnd(17) +
      String(all).padStart(4) +
      `   ${pct(docHit, all).padStart(6)} / ${pct(docEmpty, all).padStart(5)}` +
      `   ${pct(chunkHit, all).padStart(6)} / ${pct(chunkEmpty, all).padStart(5)}`,
  );

  const rescued = rows.filter((r) => !r.docHit && r.chunkHit);
  const broken = rows.filter((r) => r.docHit && !r.chunkHit);
  console.log(
    `\n逐块新增命中 ${rescued.length} 条，新增漏掉 ${broken.length} 条（净 +${rescued.length - broken.length}）`,
  );
  const examples = rows
    .filter((r) => !r.docHit && !r.chunkHit)
    .slice(0, 5)
    .map((r) => `${r.variant} 文档分 ${r.docScore.toFixed(3)} 块内最高 ${r.chunkScore.toFixed(3)}`);
  if (examples.length > 0) {
    console.log('两种索引都救不回的样例（分数仍在阈值下）：');
    for (const line of examples) console.log(`  ${line}`);
  }
}

await main();
