#!/usr/bin/env tsx
/**
 * 「块向量怎么聚合成文档分」的离线对照（只读，不改生产代码）。
 *
 * 背景：正文逐块挂向量之后，holdout4 深处档从 59.63% 涨到 91.74%，
 * 但跨主题负例的误召回同时从 28.89% 涨到 68.89%。原因不是块向量不准，
 * 而是「一条查询 + 一个块」这种证据太弱：`标题A 标题B` 这种跨主题查询，
 * 只要页面里有 A 的一块就能贴上去。单靠抬阈值会把好的一条一起砍掉。
 *
 * 这里比较几种聚合口径，**只用 hard#1 + holdout2 做选择**（它们是标定集），
 * holdout3 / holdout4 的结果只打印出来看红绿，不参与挑规则。
 *
 * 口径 A  max          ：文档分 = 最高的那一块（现实现的思路）
 * 口径 B  top2mean     ：文档分 = 最高两块的平均（要求两处证据同时成立）
 * 口径 C  secondFloor  ：最高块过线，且第二块也要过线（floor 本身）
 * 口径 D  wmean        ：0.7×最高 + 0.3×第二
 *
 * 用法：npx tsx eval/diagnoseChunkAggregation.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedBatch, warmupEmbedder } from '../demo/embed';
import { chunkBody, INDEX_CHUNK_OPTIONS } from '../src/recall/chunking';
import { gateVecCandidates, minVecScoreForQuery } from '../src/recall/vecConfig';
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
}

function loadJsonl<T>(name: string): T[] {
  return readFileSync(join(EVAL_DIR, name), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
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

/** 每种口径给一个文档分；返回 -Infinity 表示「不给分」 */
const RULES: Record<string, (s: { top1: number; top2: number; count: number }) => number> = {
  /** 对照组：完全不用块向量（= 改动前的行为），用来校验探针口径是否可信 */
  docOnly: () => -Infinity,
  max: ({ top1 }) => top1,
  top2mean: ({ top1, top2, count }) => (count >= 2 ? (top1 + top2) / 2 : top1),
  secondFloor: ({ top1, top2, count }) => (count >= 2 ? Math.min(top1, top2) : top1),
  wmean: ({ top1, top2, count }) => (count >= 2 ? 0.7 * top1 + 0.3 * top2 : top1),
};

async function main(): Promise<void> {
  const pages = loadJsonl<Page>('corpus.real.jsonl');
  const sets: Array<{ name: string; queries: Query[]; calibrate: boolean }> = [
    { name: 'hard#1', queries: loadJsonl<Query>('queries.hard.jsonl'), calibrate: true },
    { name: 'holdout2', queries: loadJsonl<Query>('queries.holdout2.jsonl'), calibrate: true },
    { name: 'holdout3', queries: loadJsonl<Query>('queries.holdout3.jsonl'), calibrate: false },
    { name: 'holdout4', queries: loadJsonl<Query>('queries.holdout4.jsonl'), calibrate: false },
  ];

  await warmupEmbedder();
  const docVecs = await embedBatch(pages.map((p) => `${p.title ?? ''} ${p.body ?? ''}`.trim()));

  const chunkTexts: string[] = [];
  const ranges: Array<{ start: number; count: number }> = [];
  for (const p of pages) {
    const chunks = chunkBody(p.body ?? '', INDEX_CHUNK_OPTIONS);
    ranges.push({ start: chunkTexts.length, count: chunks.length });
    for (const c of chunks) chunkTexts.push(c.text);
  }
  process.stderr.write(`[agg] 切块 ${chunkTexts.length} 块，开始推理…\n`);
  const chunkVecs = await embedBatch(chunkTexts);

  const urlToDoc = new Map<string, number>();
  pages.forEach((p, i) => {
    const key = canonicalUrl(p.url) || p.url.trim();
    if (!urlToDoc.has(key)) urlToDoc.set(key, i);
  });

  const ruleNames = Object.keys(RULES);
  const results: Record<
    string,
    Record<string, { pos: number; hit: number; neg: number; false: number }>
  > = {};
  for (const rule of ruleNames) results[rule] = {};

  for (const set of sets) {
    for (const rule of ruleNames) results[rule][set.name] = { pos: 0, hit: 0, neg: 0, false: 0 };

    for (const q of set.queries) {
      const vec = await embedBatch([q.query]).then((v) => v[0]);
      const floor = minVecScoreForQuery(q.query);
      const target = q.expectedUrl
        ? urlToDoc.get(canonicalUrl(q.expectedUrl) || q.expectedUrl)
        : undefined;

      // 每条查询对全库算一次 top1/top2 块分 + 整篇分
      const scoresByRule: Record<string, Array<{ doc: number; score: number }>> = {};
      for (const rule of ruleNames) scoresByRule[rule] = [];

      for (let d = 0; d < pages.length; d += 1) {
        const range = ranges[d];
        let top1 = -Infinity;
        let top2 = -Infinity;
        for (let i = 0; i < range.count; i += 1) {
          const s = cosine(vec, chunkVecs[range.start + i]);
          if (s > top1) {
            top2 = top1;
            top1 = s;
          } else if (s > top2) {
            top2 = s;
          }
        }
        const docScore = cosine(vec, docVecs[d]);
        const stats = { top1, top2: Number.isFinite(top2) ? top2 : 0, count: range.count };
        for (const rule of ruleNames) {
          const chunkScore = RULES[rule](stats);
          const best = Math.max(chunkScore, docScore);
          if (best >= floor) scoresByRule[rule].push({ doc: d, score: best });
        }
      }

      for (const rule of ruleNames) {
        // 必须把查询级门控也套上：生产路径里「整条查询不够可信」会把语义候选整批丢掉，
        // 少了这一步，负例会按「只要有文档过线」计，误召回被虚高约 3 倍。
        const all = scoresByRule[rule].sort((a, b) => b.score - a.score);
        const gated = gateVecCandidates(all.map((x) => ({ ...x, source: 'vec' })));
        const ranked = gated.slice(0, 10);
        const acc = results[rule][set.name];
        if (q.expectedUrl === null) {
          acc.neg += 1;
          if (gated.length > 0) acc.false += 1;
        } else {
          acc.pos += 1;
          if (target !== undefined && ranked.some((r) => r.doc === target)) acc.hit += 1;
        }
      }
    }
  }

  const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
  console.log('\n== 聚合口径对照（向量通道单独，R@10 / 误召回）==');
  const header = ['口径'.padEnd(12)];
  for (const set of sets) header.push(`${set.name}${set.calibrate ? '*' : ''}`.padStart(20));
  console.log(header.join(''));
  for (const rule of ruleNames) {
    const cells = [rule.padEnd(12)];
    for (const set of sets) {
      const r = results[rule][set.name];
      cells.push(`${pct(r.hit, r.pos)} / ${pct(r.false, r.neg)}`.padStart(20));
    }
    console.log(cells.join(''));
  }
  console.log('\n* = 标定集：只用它们挑口径；holdout3 / holdout4 只看红绿。');
}

await main();
