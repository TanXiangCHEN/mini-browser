/**
 * 向量阈值标定：换 embedding 模型后，余弦分布会整体改变，
 * MIN_VEC_SCORE（eval/demo 侧过滤 + store 侧过滤）必须按实测分布重选。
 *
 * 输出两组长什么样：
 *   pos = 查询向量 · 期望文档向量（应该偏高）
 *   neg = 查询向量 · 随机不相关文档向量（应该偏低）
 * 取 neg 的 p99 附近作为阈值起点，再检查会切掉多少 pos 的 p5。
 *
 * 用法：npx tsx eval/calibrateVec.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedBatch, warmupEmbedder } from '../demo/embed';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));

interface CorpusRow {
  url: string;
  title: string;
  body: string;
}
interface QueryRow {
  query: string;
  expectedUrl: string | null;
  variant: string;
}

function readJsonl<T>(file: string): T[] {
  return readFileSync(join(EVAL_DIR, file), 'utf8')
    .trim()
    .split('\n')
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

function quantiles(values: number[]): Record<string, number> {
  const s = [...values].sort((a, b) => a - b);
  const at = (p: number): number => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    p1: at(0.01),
    p5: at(0.05),
    p25: at(0.25),
    p50: at(0.5),
    p75: at(0.75),
    p95: at(0.95),
    p99: at(0.99),
    min: s[0],
    max: s[s.length - 1],
  };
}

function fmt(row: Record<string, number>): string {
  return Object.entries(row)
    .map(([k, v]) => `${k}=${v.toFixed(3)}`)
    .join('  ');
}

const corpus = readJsonl<CorpusRow>('corpus.jsonl');
const queries = readJsonl<QueryRow>('queries.jsonl').filter((q) => q.expectedUrl);

console.log(`语料 ${corpus.length} 篇 / 正向查询 ${queries.length} 条，开始批量编码…`);
await warmupEmbedder();
const t0 = Date.now();
const docVecs = await embedBatch(corpus.map((p) => `${p.title ?? ''} ${p.body ?? ''}`.trim()));
console.log(`文档向量完成：${((Date.now() - t0) / 1000).toFixed(1)}s`);
const queryVecs = await embedBatch(queries.map((q) => q.query));
console.log(
  `查询向量完成，维度=${queryVecs[0]?.length ?? 0}；总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
);

const byUrl = new Map<string, number[]>();
corpus.forEach((p, i) => {
  if (docVecs[i]) byUrl.set(p.url, docVecs[i]);
});

// 固定种子，保证多次标定可复现
let seed = 20261109;
const rand = (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};

const pos: number[] = [];
const neg: number[] = [];
const posByVariant = new Map<string, number[]>();
for (let i = 0; i < queries.length; i += 1) {
  const q = queries[i];
  const v = queryVecs[i];
  if (!v) continue;
  const expected = q.expectedUrl ? byUrl.get(q.expectedUrl) : undefined;
  if (expected) {
    const score = cosine(v, expected);
    pos.push(score);
    const group = posByVariant.get(q.variant) ?? [];
    group.push(score);
    posByVariant.set(q.variant, group);
  }
  for (let k = 0; k < 3; k += 1) {
    const j = Math.floor(rand() * corpus.length);
    if (corpus[j]?.url === q.expectedUrl || !docVecs[j]) continue;
    neg.push(cosine(v, docVecs[j]));
  }
}

console.log(`\n相关对 pos (n=${pos.length})  ${fmt(quantiles(pos))}`);
console.log(`不相关对 neg (n=${neg.length})  ${fmt(quantiles(neg))}`);
console.log('\n按变体看相关对中位数（语义类查询应该明显被真模型抬起来）：');
for (const [variant, values] of [...posByVariant.entries()].sort()) {
  const q = quantiles(values);
  console.log(
    `  ${variant.padEnd(16)} n=${String(values.length).padStart(4)}  p5=${q.p5.toFixed(3)}  p50=${q.p50.toFixed(3)}  p95=${q.p95.toFixed(3)}`,
  );
}
const negP99 = quantiles(neg).p99;
console.log(`\n建议阈值起点：neg.p99 = ${negP99.toFixed(3)}`);
for (const t of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
  const keptPos = pos.filter((s) => s >= t).length / pos.length;
  const keptNeg = neg.filter((s) => s >= t).length / neg.length;
  console.log(
    `  阈值 ${t.toFixed(2)}：保留相关 ${(keptPos * 100).toFixed(1)}% / 放进噪声 ${(keptNeg * 100).toFixed(2)}%`,
  );
}

// 查询级置信门槛的依据：正向查询与全体文档的最高余弦。
// 「候选级绝对阈值」在语义空间里没有判别力（负例的最高分也很高），
// 应改成先看整条查询的最佳命中够不够可信，再只保留贴近最佳的一小簇候选。
const posBest = queryVecs.map((v) => {
  let best = -1;
  for (const d of docVecs) {
    if (d) best = Math.max(best, cosine(v, d));
  }
  return best;
});
console.log(`\n正向查询 (n=${posBest.length}) 与全体文档的最高余弦  ${fmt(quantiles(posBest))}`);

// 误召回率的关键：负例查询与「全体文档」的最大余弦。
// 只要有一条文档过线，vec 通道就会返回非空结果，负例就可能被判误召回。
const negatives = readJsonl<QueryRow>('queries.jsonl').filter((q) => q.variant === 'negative');
if (negatives.length > 0) {
  const negQueryVecs = await embedBatch(negatives.map((q) => q.query));
  const maxScores = negQueryVecs.map((v) => {
    let best = -1;
    for (const d of docVecs) {
      if (d) best = Math.max(best, cosine(v, d));
    }
    return best;
  });
  console.log(
    `\n负例查询 (n=${negatives.length}) 与全体文档的最大余弦  ${fmt(quantiles(maxScores))}`,
  );
  for (const t of [0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75]) {
    const hit = maxScores.filter((s) => s >= t).length / maxScores.length;
    const kept = posBest.filter((s) => s >= t).length / posBest.length;
    console.log(
      `  查询级门槛 ${t.toFixed(2)}：保留正向查询 ${(kept * 100).toFixed(1)}% / 放过错判负例 ${(hit * 100).toFixed(1)}%`,
    );
  }
}
