/**
 * 真实网页语料上的向量通道标定（P1 验证）。
 *
 * v3 合成语料的 P0 结论是「语义空间塌缩」：负例查询与全体文档的最高余弦
 * p50 已达 0.397，使「召回语义查询」与「拒绝负例」在硬阈值下不可兼得。
 * 本脚本在 eval/corpus.real.jsonl（真实 MDN / Python docs 页面）上重跑同一组
 * 统计，回答：这是模型问题，还是自建考场的问题？
 *
 *   npx tsx eval/calibrateReal.ts
 *
 * 只读：不改动任何语料、查询集或基线文件。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedBatch, warmupEmbedder } from '../demo/embed';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');

interface RealPage {
  url: string;
  title: string;
  body: string;
  lang: string;
}

interface Stats {
  p5: number;
  p50: number;
  p95: number;
  mean: number;
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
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
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

function quantiles(xs: number[]): Stats {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return { p5: 0, p50: 0, p95: 0, mean: 0 };
  const at = (p: number): number =>
    s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  return {
    p5: at(0.05),
    p50: at(0.5),
    p95: at(0.95),
    mean: s.reduce((a, b) => a + b, 0) / s.length,
  };
}

function fmt(q: Stats): string {
  return `p5=${q.p5.toFixed(3)}  p50=${q.p50.toFixed(3)}  p95=${q.p95.toFixed(3)}  mean=${q.mean.toFixed(3)}`;
}

/**
 * 从真实正文里挑一句描述性句子，尽量避开标题里的词，
 * 让字面通道难以直接命中，逼迫语义通道工作。
 * 查询文本是真实网页原文，不是模板生成的句子。
 */
function semanticQuery(page: RealPage): string | null {
  const titleWords = new Set(
    page.title
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2),
  );
  const sentences = page.body
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45 && s.length <= 240);
  for (const sentence of sentences) {
    const words = sentence
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
    const fresh = words.filter((w) => !titleWords.has(w) && w.length > 3);
    if (fresh.length >= 5) return sentence.slice(0, 180);
  }
  return null;
}

/** 与语料主题无关的查询：乱码 + 真实但完全跨领域的自然语言句子 */
const NEGATIVES: readonly string[] = [
  'asdkjh qwezxcv poiunm lkjhgf mnbvcx',
  'zzq xxj vvk random gibberish tokens here',
  'qwerty asdf zxcv poiuy lkjhg mnbv',
  'lorem ipsum dolor sit amet consectetur garbage',
  '今天晚饭吃什么以及周末去哪里爬山比较好',
  '购买二手钢琴需要注意哪些搬运事项',
  '船舶锚链保养与冬季防冻措施清单',
  '应选择哪种型号的家用净水器滤芯',
  'how to bake sourdough bread with a dutch oven',
  '1998 world cup final lineups and ticket prices',
  'knitting patterns for alpine yaks and llamas',
  'pet grooming schedule for long haired rabbits',
  'where to renew a passport in a small coastal town',
  'best fertilizer schedule for indoor orchids in winter',
  'elementary school bake sale volunteer signup sheet',
  'how to tune a vintage carburetor on a motorcycle',
];

async function main(): Promise<void> {
  const pages = loadPages();
  console.log(`真实语料：${pages.length} 篇  ${CORPUS_PATH}`);

  const positives: { q: string; target: number }[] = [];
  for (let i = 0; i < pages.length && positives.length < 120; i += 1) {
    const q = semanticQuery(pages[i]);
    if (q) positives.push({ q, target: i });
  }
  console.log(`正向语义查询 ${positives.length} 条 / 负例查询 ${NEGATIVES.length} 条`);

  const t0 = performance.now();
  await warmupEmbedder();
  console.log(`模型加载 ${(performance.now() - t0).toFixed(0)}ms`);

  const docTexts = pages.map((p) => `${p.title} ${p.body.slice(0, 512)}`.trim());
  const t1 = performance.now();
  const docVecs = await embedBatch(docTexts);
  console.log(`文档编码 ${docVecs.length} 条 / ${(performance.now() - t1).toFixed(0)}ms`);

  const t2 = performance.now();
  const qVecs = await embedBatch([...positives.map((p) => p.q), ...NEGATIVES]);
  console.log(`查询编码 ${qVecs.length} 条 / ${(performance.now() - t2).toFixed(0)}ms`);

  const related: number[] = [];
  const unrelated: number[] = [];
  const bestCos: number[] = [];
  const margins: number[] = [];
  const ranks: number[] = [];
  for (let k = 0; k < positives.length; k += 1) {
    const scores = docVecs.map((dv) => cosine(qVecs[k], dv));
    const target = positives[k].target;
    const targetCos = scores[target];
    related.push(targetCos);
    const sorted = [...scores].sort((a, b) => b - a);
    bestCos.push(sorted[0]);
    margins.push(sorted[0] - (sorted[1] ?? 0));
    ranks.push(1 + scores.filter((s, i) => i !== target && s > targetCos).length);
    for (let r = 1; r <= 3; r += 1) {
      const j = (target + 37 * r + k * 13) % pages.length;
      if (j !== target) unrelated.push(scores[j]);
    }
  }

  const negMax = NEGATIVES.map((_, i) => {
    const qv = qVecs[positives.length + i];
    return Math.max(...docVecs.map((dv) => cosine(qv, dv)));
  });

  const top1 = ranks.filter((r) => r === 1).length / Math.max(1, ranks.length);
  const top10 = ranks.filter((r) => r <= 10).length / Math.max(1, ranks.length);
  const posFloor = quantiles(bestCos).p5;
  const negCeil = quantiles(negMax).p95;

  console.log('\n== 真实网页语料（v4）向量分布 ==');
  console.log(`相关 query-doc 余弦      (n=${related.length})  ${fmt(quantiles(related))}`);
  console.log(`随机不相关对余弦         (n=${unrelated.length})  ${fmt(quantiles(unrelated))}`);
  console.log(`正向查询 best 余弦       (n=${bestCos.length})  ${fmt(quantiles(bestCos))}`);
  console.log(`正向查询 top1 领先幅度    (n=${margins.length})  ${fmt(quantiles(margins))}`);
  console.log(`负例查询与全体最高余弦   (n=${negMax.length})  ${fmt(quantiles(negMax))}`);
  console.log(
    `\n纯向量语义检索：Top-1 = ${(top1 * 100).toFixed(1)}%   Top-10 = ${(top10 * 100).toFixed(1)}%`,
  );
  console.log(
    `\n判别窗口：正向 best 余弦 p5=${posFloor.toFixed(3)}  vs  负例最高余弦 p95=${negCeil.toFixed(3)}`,
  );
  if (posFloor > negCeil) {
    console.log('结论：存在干净的硬阈值窗口（负例 p95 < 正向 p5），语义空间未塌缩。');
  } else {
    console.log('结论：硬阈值窗口未完全打开，仍需领先幅度门控或在真实语料上重标定阈值。');
  }
  console.log('对照：v3 合成语料的负例最高余弦 p50 = 0.397，正负例分布严重重叠。');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
