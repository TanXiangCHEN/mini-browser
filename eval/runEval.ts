/**
 * 离线评估入口。
 *
 * 用法：
 *   npm run eval                       # 走 eval/queries.jsonl（1000 正向 + 50 负例），写 baseline.json / latest.json
 *   npm run eval -- --compare          # 与对应基线比对，指标劣化 > 2% 时退出码 1
 *   npm run eval -- --corpus           # 重新生成 corpus.jsonl 与 queries.jsonl 后灌库评估
 *   npm run eval -- --smoke            # 用旧的 545 条快速回归集（eval/queries.smoke.jsonl）
 *   npm run eval -- --queries <path>   # 指定查询文件，基线文件按文件名派生
 *   npm run eval -- --corpus-file <path>  # 只读外部语料（v4 真实网页），不重建、不覆盖
 *   # v4 完整评估：--corpus-file eval/corpus.real.jsonl --queries eval/queries.real.jsonl
 *   #   自动写 baseline.real.json / latest.real.json，与 v3 基线互不影响
 *   npm run eval -- --no-ranker        # 只用召回 + dedupeAndSort
 *   npm run eval -- --no-pinyin        # 关闭拼音召回（用于对比拼音改造前后）
 *   npm run eval -- --debug-top1       # 打印 Top-1 未中的候选与特征明细
 *   npm run eval -- --min-fts <n>      # 覆盖 FTS 候选最低分阈值（标定用）
 *   npm run eval -- --min-vec <n>      # 覆盖向量候选最低余弦分阈值（标定用）
 *   npm run eval -- --vec-weight <n>   # 单独覆盖 vec 源权重（默认 0.05，消融用）
 *   npm run eval -- --source-norm minmax|absolute   # 源分归一化方式（消融对照，默认 minmax）
 *   npm run eval -- --source-scale <n>  # 源权重缩放（2 = 旧的 hot 0.3 / trie·fts 0.25 / vec 0.1）
 *   npm run eval -- --match-weight <n>  # 覆盖 match 特征权重（旧值 0.16）
 *   npm run eval -- --match-quality tiered|coverage # 匹配质量三档 / 连续覆盖度（消融对照）
 *   npm run eval -- --constant-hot      # 对照实验：热表 visits / 时间置为常量
 *   npm run eval -- --latency-samples 5 # 延迟采样次数（默认 5，取中位数再进门禁）
 *   npm run eval -- --warmup-passes 1   # 计时前整遍预热次数（默认 1；0 = 退回只预热前 12 条的旧口径，仅供诊断）
 *   npm run eval -- --no-write          # 只打印，不覆盖 latest.json / baseline.json
 *   npm run eval -- --latest-only       # 只写 latest、不动 baseline，也不跑内置相对门禁
 *                                       # （给 eval/checkHard.ts 这类「绝对红线」门禁用）
 *
 * 说明：默认语料与查询集都是「合成基线」，不是真实抓取或真实用户数据。
 * 用 --corpus-file 切到真实网页语料时，报告里的 synthetic / corpusVersion / 质量指标
 * 会按真实语料口径输出；跨语料的指标数字不可直接比较。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embed, embedBatch, warmupEmbedder } from '../demo/embed';
import { MIN_VEC_SCORE, MIN_VEC_SCORE_BY_LANG, gateVecCandidates } from '../src/recall/vecConfig';
import { DAY_MS, SEED_ENTRIES, type SeedEntry } from '../demo/seedData';
import {
  HotIndex,
  PersistentIndex,
  TrieIndex,
  canonicalUrl,
  createLocalHint,
  dedupeAndSort,
  rankCandidates,
  DEFAULT_SOURCE_WEIGHTS,
  type RankedCandidate,
  type RankerCandidate,
  type RankerSource,
  type RecallCandidate,
  type RecallChannel,
  type RecallSource,
} from '../src/recall';
import { parseQuery, type ParseConfig } from '../src/queryParser';
import {
  chunkEmbeddingTexts,
  LONG_DOC_MIN_CHARS,
  MAX_CHUNK_VECS_PER_DOC,
  MAX_CHUNK_VECS_PER_LONG_DOC,
} from '../src/recall/chunking';
import { chunkVecMargin } from '../src/recall/vecConfig';
import { CORPUS_VERSION, buildCorpusPages, type CorpusPage } from './buildCorpus';
import { buildCorpusQueries, type EvalQuery } from './buildQueries';
import { measureCorpusQuality, type CorpusQuality } from './corpusQuality';
import { acceptableUrlsFor, buildSiblingGroups } from './acceptable';
import {
  DEFAULT_LATENCY_SAMPLES,
  DEFAULT_WARMUP_PASSES,
  evaluateGate,
  median,
  type BaselineFile,
  type DatasetIdentity,
  type RuntimeIdentity,
  type EvalCounts,
  type GateRow,
  type Metrics,
} from './gate';

const TOP_K = 10;

/**
 * 写进基线文件的构成说明：这一版是 v3 难度语料基线，
 * v2 的数字（MRR 0.8582 等）作废，跨版本不可比。
 * 本版新增的四类查询是「能力探针」，分数低代表缺口，不代表排序被改坏了。
 * 2026-11-09 晚间重建：worker 入口改用 .mjs 包装后 FTS 正文分块通道才真正可用。
 */
const BASELINE_NOTE =
  '本次基线的构成：语料重建为 v3（真实网页噪声、同主题共享模板句、60 篇旧版归档、updatedAt 驱动 freshness），' +
  '并新增 typoFuzzy / naturalQuery / mixedLang / stale 四类能力探针、负例扩到 150 条。' +
  'v2 的 MRR 0.8582 与逐变体数字全部作废，v2 与 v3 不可比；' +
  'titlePrefix / titleSubstr / urlPrefix / fullwidth / mixedCase / pinyinInitials / pinyinFull 的构造未变，仅作回归哨兵（应为 100%）；' +
  '新变体的分数用于定位缺口，不是调参结果。' +
  '运行环境：本基线在 store worker 入口改为 .mjs 包装（tsx/esm/api 的 tsImport）之后重建；' +
  '此前 20:49 生成的 v3 基线（MRR 0.8085 / Recall@10 86.33% / p95 4.48ms）来自 worker 加载有缺陷的环境，' +
  '在当前实现下用旧入口重跑会直接报 ERR_MODULE_NOT_FOUND，已不可复现，全部作废。' +
  '修复后仅 bodyFragment / crossBlock 两个依赖 FTS 正文分块索引的变体发生变化，其余变体逐位不变。' +
  '本次起向量通道换成真实本地 embedding（Xenova/paraphrase-multilingual-MiniLM-L12-v2 量化 ONNX，384 维 / 50 语言），' +
  '旧的 2048 维 FNV 符号哈希词袋及其全部指标作废；MIN_VEC_SCORE 由 eval:calibrate 重标定为 0.45，' +
  '并新增查询级置信门控（VEC_QUERY_FLOOR=0.65 / VEC_RELATIVE_MARGIN=0.12）。' +
  '重要：在 v3 合成语料上，真模型的净指标低于词袋基线（MRR、Recall@10 下降，零结果率上升）。' +
  '这不是模型失效——中英同义句余弦 0.681 vs 无关 0.159，且关闭 vec 通道后 naturalQuery / mixedLang 直接归零，' +
  '证明语义通道确实在工作；根因是 600 篇模板页共享同一语义空间，负例查询与全体文档的最高余弦 p50 已达 0.397，' +
  '导致「召回语义查询」与「拒绝负例」在硬阈值下不可兼得。语义收益必须在真实网页语料上重测，' +
  '本基线只作为「换模型后的新起点」，不得解读为模型收益或退化结论。' +
  '门控另加「领先幅度」判据（VEC_MARGIN_THRESHOLD=0.12）：绝对置信或 top-1 显著领先即可放行。' +
  '该判据在合成语料上不改变任何指标（模板页的 top 分彼此接近、天然没有领先者），' +
  '但在真实感的 demo 种子数据上能让中文自然语言查询命中 React Hooks 文档（0.594 / 次高 0.347），' +
  '同时拒绝乱码查询（0.495 / 次高 0.487）——这是「指标不变、产品行为改善」的一处修正，不是调参收益。';

/** 实现指纹的根目录；不依赖 EVAL_DIR 常量，避免模块初始化顺序问题 */
const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function collectSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectSources(full, out);
    else if (/\.(ts|mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** 数据集指纹只锁「考卷」；这里锁「考生和考场」，防止实现/环境漂移被误读成算法收益 */
function readRuntimeIdentity(): RuntimeIdentity {
  let tsx = 'unknown';
  try {
    const pkg = JSON.parse(
      readFileSync(join(PROJECT_ROOT, 'node_modules/tsx/package.json'), 'utf8'),
    ) as { version?: string };
    tsx = pkg.version ?? 'unknown';
  } catch {
    // 依赖缺失时保留 unknown，不阻断评估
  }
  const files = [
    ...collectSources(join(PROJECT_ROOT, 'src')),
    join(PROJECT_ROOT, 'demo/embed.ts'),
    join(EVAL_DIR, 'runEval.ts'),
  ].sort();
  const implementationSha256 = sha256(
    files
      .map(
        (f) =>
          `${f.slice(PROJECT_ROOT.length).replace(/\\/g, '/')}\u0001${readFileSync(f, 'utf8')}`,
      )
      .join('\u0002'),
  );
  return {
    node: process.version,
    tsx,
    platform: process.platform,
    arch: process.arch,
    implementationSha256,
  };
}

interface QueryOutcome {
  query: string;
  variant: string;
  ambiguous: boolean;
  expectedUrl: string | null;
  ranked: Array<{ url: string }>;
  latencyMs: number;
  rank: number;
  /** 新口径：命中「可接受答案集合」中任一页的名次（0 = 未命中） */
  rankAcceptable: number;
  /** 该查询的可接受答案数量（≥2 表示口径确实生效） */
  acceptableCount: number;
  /** 旧口径（期望的具体深链）名次，仅作口径变更前后的参照，不参与门禁 */
  rankLegacy: number;
  /** 细分组标签（如 bodyFragment.zh / crossBlock.en） */
  subset?: string;
  /** 字面通道（块级 FTS）在构造上必然无法命中 */
  literalUnreachable?: boolean;
  /** 调试：Top-1 未中时的头部候选与特征说明（--debug-top1 才填充） */
  debug?: Array<{ url: string; rankScore: number; explain: string }>;
}

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.jsonl');

/**
 * v4 真实语料基线的说明。与合成语料基线分开写，避免把「自建考场」的
 * 结论（语义空间塌缩、MIN_VEC_SCORE 标定过程）误植到真实网页考场上。
 */
const REAL_BASELINE_NOTE =
  '本基线使用 eval/corpus.real.jsonl：真实抓取的网页（MDN / Python docs），保留导航、代码块、' +
  '多语言混排与模板句等原生噪声；查询集 eval/queries.real.jsonl 从这些真实页面的标题与正文派生，' +
  '每条经字面唯一性探测后才保留，expectedUrl 即来源页。' +
  '重要边界：查询仍是「从文档派生」，不是真实用户地址栏日志——本基线解决的是语料分布问题，' +
  '没有解决查询分布问题，结论不得外推到真实流量。' +
  '与 v3 合成语料基线的数字跨语料不可比：语料规模、查询条数、变体构成、分块数量全都不同。' +
  '向量通道仍为同一本地 ONNX 模型（384 维 / 50 语言），阈值沿用 v3 标定值（MIN_VEC_SCORE=0.45、' +
  'VEC_QUERY_FLOOR=0.65、VEC_RELATIVE_MARGIN=0.12、VEC_MARGIN_THRESHOLD=0.12）——' +
  '刻意不做按本语料重新调参，避免对单一语料过拟合；若要评估阈值迁移性，应另跑 eval:calibrate:real 对照。';

/**
 * 两套基线共用同一套延迟测量口径，避免「v3 与 v4 的 p95 不是同一把尺子」。
 * 计时前完整预热 1 遍查询集（结果丢弃）：让 worker 线程、SQLite 页缓存、ONNX 线程池与
 * JIT 在**本进程内**进入稳态——进程内 5 次采样很紧（±1ms）。
 * 但实测预热并不能消除跨进程冷/热双峰：同一实现连续独立进程 p95 中位数仍呈双峰
 * （快 ~21–23ms / 慢 ~29–35ms），慢进程从第一条查询起就慢，说明双峰来自每次评估启新 tsx
 * 进程的冷/热状态（CPU 调度 / 页缓存 / ONNX 线程池），不是搜索代码回归。
 * 因此 --compare 对 p95 做**模式感知**：基线进程状态与本次不同只标「不可判定」，不误判 FAIL。
 * 预热遍 p95 记在 warmupSamplesMs，只用于观察冷态，不进门禁、不进正式指标。
 */
const WARMUP_NOTE =
  '延迟口径（本版基线重建时统一）：计时前完整预热 1 遍查询集（--warmup-passes 1，结果丢弃），' +
  '再跑 5 遍独立延迟采样取 p95 中位数；模型加载与首次推理始终在计时区间外。' +
  '预热只稳定「本进程内」状态，不能消除跨进程冷/热双峰（同态内抖动 ≤~4ms，跨进程冷/热相对差 ~40%）；' +
  '该双峰来自每次评估启新进程的冷/热状态、非代码回归；--compare 对 p95 做模式感知（相对差三区带：' +
  '≤30% 同态 / 30%–75% 中间带标不可判定 / >75% 严重劣化），不误判 FAIL。' +
  'config.warmupPasses / config.latencySamples 随基线落盘。';

function hostBrand(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().split('.')[0] ?? '';
  } catch {
    return '';
  }
}

function loadCorpusPages(path: string = CORPUS_PATH): CorpusPage[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const out: CorpusPage[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const item = JSON.parse(line) as CorpusPage;
    if (
      typeof item.url !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.body !== 'string'
    ) {
      throw new Error(`corpus.jsonl 格式错误：${line.slice(0, 80)}`);
    }
    out.push(item);
  }
  return out;
}

/** 语料缺失或显式 --corpus 时重建，并同步重建查询集 */
function ensureCorpus(rebuild: boolean, path: string = CORPUS_PATH): CorpusPage[] {
  if (!rebuild && existsSync(path)) {
    const pages = loadCorpusPages(path);
    if (pages.length > 0) return pages;
  }
  // 外部语料只读：绝不能拿合成语料的生成器去覆盖一份真实抓取结果
  if (path !== CORPUS_PATH) {
    throw new Error(`外部语料不存在或为空：${path}（--corpus-file 只读取，不生成）`);
  }
  const pages = buildCorpusPages();
  writeFileSync(CORPUS_PATH, `${pages.map((p) => JSON.stringify(p)).join('\n')}\n`, 'utf8');

  const queriesPath = join(EVAL_DIR, 'queries.jsonl');
  const queries = buildCorpusQueries(pages);
  writeFileSync(queriesPath, `${queries.map((q) => JSON.stringify(q)).join('\n')}\n`, 'utf8');
  return pages;
}

function loadQueries(path: string): EvalQuery[] {
  if (!existsSync(path)) {
    throw new Error(`缺少查询集 ${path}，请先运行 npm run eval:build`);
  }
  const text = readFileSync(path, 'utf8');
  const out: EvalQuery[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const item = JSON.parse(line) as EvalQuery;
    if (
      typeof item.query !== 'string' ||
      (typeof item.expectedUrl !== 'string' && item.expectedUrl !== null)
    ) {
      throw new Error(`查询集格式错误：${line.slice(0, 80)}`);
    }
    out.push(item);
  }
  return out;
}

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function computeMetrics(
  positives: readonly QueryOutcome[],
  negatives: readonly QueryOutcome[],
  mode: 'rank' | 'acceptable' = 'rank',
): Metrics {
  if (positives.length === 0) {
    return {
      mrr: 0,
      ndcgAt10: 0,
      recallAt10: 0,
      top1: 0,
      zeroResultRate: 0,
      falseRecallRate: 0,
      p95LatencyMs: 0,
    };
  }
  let mrrSum = 0;
  let ndcgSum = 0;
  let recallSum = 0;
  let top1Sum = 0;
  let zero = 0;
  for (const o of positives) {
    const rank = mode === 'acceptable' ? o.rankAcceptable : o.rank;
    if (rank > 0) {
      mrrSum += 1 / rank;
      if (rank <= TOP_K) {
        recallSum += 1;
        // 单金标口径：IDCG=1，DCG=1/log2(rank+1)，即「命中越靠前分越高」
        ndcgSum += 1 / Math.log2(rank + 1);
      }
    }
    if (rank === 1) top1Sum += 1;
    if (o.ranked.length === 0) zero += 1;
  }
  const n = positives.length;
  const falseHits = negatives.filter((o) => o.ranked.length > 0).length;
  return {
    mrr: mrrSum / n,
    ndcgAt10: ndcgSum / n,
    recallAt10: recallSum / n,
    top1: top1Sum / n,
    zeroResultRate: zero / n,
    falseRecallRate: negatives.length > 0 ? falseHits / negatives.length : 0,
    p95LatencyMs: p95(positives.map((o) => o.latencyMs)),
  };
}

function rankOf(ranked: readonly { url: string }[], expected: string): number {
  const expectedKey = canonicalUrl(expected);
  for (let i = 0; i < Math.min(ranked.length, TOP_K); i += 1) {
    if (canonicalUrl(ranked[i].url) === expectedKey) return i + 1;
  }
  return 0;
}

/** 命中可接受集合中任一页的名次（新口径）；集合为空时视为未命中 */
function rankOfAny(ranked: readonly { url: string }[], urls: readonly string[]): number {
  if (urls.length === 0) return 0;
  const keys = new Set(urls.map((u) => canonicalUrl(u) || u));
  for (let i = 0; i < Math.min(ranked.length, TOP_K); i += 1) {
    if (keys.has(canonicalUrl(ranked[i].url) || ranked[i].url)) return i + 1;
  }
  return 0;
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 新口径：裸域名查询的正确答案是「该 host 下的任意一页」。
 * 理由：裸域名表达的是站点级导航意图，整站才是答案；具体深链是站点内部路由问题，
 * 不应由查询字符串决定唯一正确项（原口径等于钦定一条随机深链）。
 */
function rankOfHost(ranked: readonly { url: string }[], host: string): number {
  if (host === '') return 0;
  for (let i = 0; i < Math.min(ranked.length, TOP_K); i += 1) {
    if (hostOfUrl(ranked[i].url) === host) return i + 1;
  }
  return 0;
}

function pctText(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return 'n/a';
  return value.toFixed(4);
}

function printMetrics(title: string, m: Metrics, counts?: string): void {
  console.log(`\n== ${title} ==`);
  if (counts) console.log(counts);
  console.log(`MRR            ${fmt(m.mrr)}`);
  console.log(`Recall@10      ${pctText(m.recallAt10)}`);
  console.log(`Top-1 accuracy ${pctText(m.top1)}`);
  console.log(`零结果率       ${pctText(m.zeroResultRate)}`);
  console.log(`误召回率       ${pctText(m.falseRecallRate)}（负例，越低越好）`);
  console.log(`p95 延迟       ${m.p95LatencyMs.toFixed(2)} ms`);
}

function derivedPath(kind: 'baseline' | 'latest', queriesPath: string): string {
  const stem = basename(queriesPath, '.jsonl');
  const suffix = stem === 'queries' ? '' : `.${stem.replace(/^queries[.-]?/, '')}`;
  return join(EVAL_DIR, `${kind}${suffix}.json`);
}

function compareWithBaseline(report: ReportFile, baselinePath: string): boolean {
  if (!existsSync(baselinePath)) {
    console.error(`找不到基线文件：${baselinePath}`);
    return false;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as BaselineFile;
  const counts: EvalCounts = {
    queryCount: report.queryCount,
    positiveCount: report.positiveCount,
    negativeCount: report.negativeCount,
  };
  const { rows, failed } = evaluateGate(report.metrics, counts, baseline);

  const show = (row: GateRow, kind: 'before' | 'after'): string => {
    const value = row[kind];
    if (row.unit === 'ratio') return value.toFixed(4);
    if (row.unit === 'percent') return pctText(value);
    if (row.unit === 'ms') return `${value.toFixed(2)} ms`;
    return `${value} 条`;
  };

  const at = (v: string | undefined): string => (v === undefined ? '' : v.slice(0, 12));

  console.log(
    `\n== 与基线对比（基线 ${baseline.queryCount ?? '?'} 条 / 本次 ${counts.queryCount} 条） ==`,
  );
  let datasetChanged = false;
  if (baseline.dataset !== undefined) {
    const corpusChanged = baseline.dataset.corpus.sha256 !== report.dataset.corpus.sha256;
    const queriesChanged = baseline.dataset.queries.sha256 !== report.dataset.queries.sha256;
    if (baseline.queryCount !== undefined && baseline.queryCount !== counts.queryCount) {
      console.log('注意：查询集规模不一致，对比仅作参考');
    }
    if (corpusChanged || queriesChanged) {
      datasetChanged = true;
      console.error(
        '标注集已变化，需要重新确认基准：当前基线文件对应的语料/查询集与本次不同，对比数值不再可信。',
      );
      if (corpusChanged) {
        console.error(
          `  语料：基线 ${baseline.dataset.corpus.pages} 行 / ${at(baseline.dataset.corpus.sha256)} → 本次 ${report.dataset.corpus.pages} 行 / ${at(report.dataset.corpus.sha256)}`,
        );
      }
      if (queriesChanged) {
        console.error(
          `  查询集：基线 ${baseline.dataset.queries.count} 行 / ${at(baseline.dataset.queries.sha256)} → 本次 ${report.dataset.queries.count} 行 / ${at(report.dataset.queries.sha256)}`,
        );
      }
      console.error('  确认新口径后运行 npm run eval（不带 --compare）重建 eval/baseline.json。');
    }
  } else {
    console.log('注意：基线文件未记录数据集指纹（旧版本生成），无法校验标注集是否变化。');
  }
  if (baseline.corpusVersion !== undefined && baseline.corpusVersion !== report.corpusVersion) {
    datasetChanged = true;
    console.error(
      `语料版本：基线 ${baseline.corpusVersion} → 本次 ${report.corpusVersion}；跨版本指标不可比，需重建基线。`,
    );
  }
  if (baseline.config !== undefined) {
    const before = JSON.stringify(baseline.config);
    const after = JSON.stringify(report.config);
    if (before !== after) {
      console.log(
        `注意：本次运行口径与基线不同（基线 ${before}；本次 ${after}），差异反映口径变化而非纯算法收益。`,
      );
    }
  }
  if (baseline.latencySamplesMs !== undefined) {
    console.log(
      `基线延迟采样：${baseline.latencySamplesMs.map((v) => v.toFixed(2)).join(' / ')} ms（中位数 ${median(baseline.latencySamplesMs).toFixed(2)} ms）`,
    );
  }
  if (baseline.warmupSamplesMs !== undefined) {
    console.log(
      `基线预热遍 p95：${baseline.warmupSamplesMs.map((v) => v.toFixed(2)).join(' / ')} ms（冷态参考，不进门禁）`,
    );
  }
  const beforeWarmup = (baseline.config?.warmupPasses as number | undefined) ?? 0;
  const beforeSamples = (baseline.config?.latencySamples as number | undefined) ?? 0;
  if (
    beforeWarmup !== report.config.warmupPasses ||
    beforeSamples !== report.config.latencySamples
  ) {
    console.error(
      `警告：延迟测量口径不同（基线 warmupPasses=${beforeWarmup} / latencySamples=${beforeSamples}；` +
        `本次 ${report.config.warmupPasses} / ${report.config.latencySamples}）。` +
        'p95 数值不可直接比较；确定性指标不受影响。确认口径后应重建基线。',
    );
  }
  if (baseline.runtime === undefined) {
    console.log('注意：基线未记录运行环境 / 实现指纹（旧版基线），无法校验实现漂移。');
  } else {
    const before = baseline.runtime;
    const after = report.runtime;
    const diffs: string[] = [];
    if (before.node !== after.node) diffs.push(`Node ${before.node} → ${after.node}`);
    if (before.tsx !== after.tsx) diffs.push(`tsx ${before.tsx} → ${after.tsx}`);
    if (before.platform !== after.platform || before.arch !== after.arch) {
      diffs.push(`平台 ${before.platform}/${before.arch} → ${after.platform}/${after.arch}`);
    }
    if (before.implementationSha256 !== after.implementationSha256) {
      diffs.push(`实现指纹 ${at(before.implementationSha256)} → ${at(after.implementationSha256)}`);
    }
    if (diffs.length > 0) {
      console.log(`注意：运行环境 / 实现已变化（${diffs.join('；')}）。`);
      console.log(
        '  确定性指标若同时变动，优先归因于环境而非算法收益；确认口径后运行 npm run eval 重建基线。',
      );
    }
  }
  console.log('指标          基线        本次        变化       判定（依据）');
  for (const row of rows) {
    console.log(
      `${row.label.padEnd(12)} ${show(row, 'before').padEnd(11)} ${show(row, 'after').padEnd(11)} ${row.changeText.padEnd(10)} ${row.worse ? 'FAIL' : 'ok'}（${row.basis}）`,
    );
  }
  console.log(
    `（p95 延迟取 ${report.latencySamplesMs.length} 次采样的中位数进门禁；具体判定见下方模式感知说明）`,
  );
  console.log(
    `（p95 延迟做模式感知（相对差三区带）：同一实现连续独立进程呈冷/热双峰（尺度随语料而变：` +
      `v4 ~21–25 vs ~29–31ms，v3 ~15–18 vs ~21ms），来自每次评估启新进程的冷/热状态、非搜索代码回归。` +
      `相对差 ≤30% 视为同态（绝对增加 >5ms 才判 FAIL）；30%–75% 中间带标「不可判定（需复跑确认）」；` +
      `>75% 视为严重劣化必判 FAIL。故冷/热跳变（实测 ≤46%）不误判，严重回归仍捕获）`,
  );
  console.log(
    '（基线为 0 的零结果率 / 误召回率按绝对条数判定：增加超过 5 条才判 FAIL；基线非 0 的指标仍用相对阈值）',
  );
  return !failed && !datasetChanged;
}

interface CorpusSummary {
  pages: number;
  /** 镜像 + 归档折叠后的独立检索目标数 */
  canonicalPages: number;
  mirrors: number;
  /** 同主题旧版归档页数（参与索引竞争，但不是独立检索目标） */
  archives: number;
  groups: number;
  ambiguousPages: number;
  source: string;
}

/** 数据集指纹：按固定分隔符拼接后取 sha256，避免把路径/换行差异算进指纹 */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function rowsDigest(rows: readonly (readonly string[])[]): string {
  return sha256(rows.map((r) => r.join('\u0001')).join('\u0002'));
}

/** 本次运行的排序口径，写入基线与报告，避免「基线口径与当前代码对不上」 */
interface RunConfig {
  useRanker: boolean;
  sourceNormalization: string;
  sourceScale: number;
  matchWeight: number | null;
  matchQuality: string;
  constantHot: boolean;
  minFtsScore: number | null;
  minVecScore: number | null;
  vecWeight: number | null;
  /** 延迟测量口径：预热遍数 + 采样遍数。写进基线，--compare 时校验「是不是同一把尺子」 */
  warmupPasses: number;
  latencySamples: number;
}

interface ReportFile {
  generatedAt: string;
  mode: string;
  synthetic: boolean;
  /** 语料版本（语料一变就换版本号；跨版本指标不可比） */
  corpusVersion: string;
  /** 仅基线文件写入：这一版基线相对上一版的构成说明，防止被当成普通调参 */
  baselineNote?: string;
  corpus: CorpusSummary;
  /** 语料自洽性指标（标题唯一性 / 同组正文一致 / 查询候选数）；smoke 集不适用 */
  corpusQuality?: CorpusQuality;
  /** 语料 / 查询集的行数与指纹（比对时发现标注集变化） */
  dataset: DatasetIdentity;
  /** 生成报告时的排序口径 */
  config: RunConfig;
  /** 人类可读的口径说明 */
  configNote: string;
  /** 运行环境与实现指纹；--compare 时校验漂移 */
  runtime: RuntimeIdentity;
  queryCount: number;
  positiveCount: number;
  negativeCount: number;
  metrics: Metrics;
  /** 每次延迟采样的 p95（ms）；metrics.p95LatencyMs 是它们的中位数 */
  latencySamplesMs: number[];
  /** 每次预热遍的 p95（ms）；结果已丢弃，只记录冷态，不进门禁 */
  warmupSamplesMs: number[];
  /** 标注歧义口径（命中兄弟组内任一页即算对），仅作对照，不参与门禁 */
  metricsAcceptable: Metrics;
  /** 新口径下的逐变体指标 */
  byVariantAcceptable: Record<string, Metrics>;
  /** 每个变体里「可接受答案 ≥2」的查询数（口径实际生效的条数） */
  acceptableApplied: Record<string, number>;
  byVariant: Record<string, Metrics>;
  /** 细分来源（如 bodyFragment.latin / bodyFragment.zh / crossBlock.en / crossBlock.zh） */
  bySubset: Record<string, SubsetStats>;
  /** ambiguous=true/false 的对照（只统计正向查询） */
  byAmbiguous: Record<string, Metrics>;
  failures: Array<{ query: string; expectedUrl: string | null; top: string[] }>;
}

interface SubsetStats {
  n: number;
  positives: number;
  /** 构造上字面通道必然不可命中的条数 */
  literalUnreachable: number;
  /** 前 10 名完全为空的条数 */
  zeroResult: number;
  /** 期望页出现在前 10 名的条数 */
  hits: number;
  mrr: number;
  ndcgAt10: number;
  top1: number;
  recallAt10: number;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const compare = args.has('--compare');
  const latestOnly = args.has('--latest-only');
  const updateBaseline = args.has('--update-baseline');
  const useRanker = !args.has('--no-ranker');
  const debugTop1 = args.has('--debug-top1');
  const rebuildCorpus = args.has('--corpus');
  const noPinyin = args.has('--no-pinyin');

  const numArg = (flag: string): number | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0 || !argv[i + 1]) return undefined;
    const value = Number(argv[i + 1]);
    return Number.isFinite(value) ? value : undefined;
  };
  const strArg = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0 || !argv[i + 1]) return undefined;
    return argv[i + 1];
  };
  const minFtsScore = numArg('--min-fts');
  const minVecScore = numArg('--min-vec');
  const vecWeight = numArg('--vec-weight');
  /** 块覆盖标定：只影响本次评测的块向量数，不改生产默认值 */
  const chunkVecs = numArg('--chunk-vecs');
  /** ranker 消融开关：默认即新行为，显式传旧值可复现改造前口径 */
  const sourceNormalization =
    strArg('--source-norm') === 'absolute' ? ('absolute' as const) : ('perListMinMax' as const);
  const sourceScale = numArg('--source-scale') ?? 1;
  const matchWeight = numArg('--match-weight');
  const matchQuality =
    strArg('--match-quality') === 'tiered' ? ('tiered' as const) : ('coverage' as const);
  /** 对照实验：把热表特征（visits / 最近访问时间）在评估中置为常量 */
  const constantHot = args.has('--constant-hot');
  /** 延迟采样次数：默认 5，取中位数再进门禁 */
  const latencySamples = Math.max(
    1,
    Math.floor(numArg('--latency-samples') ?? DEFAULT_LATENCY_SAMPLES),
  );
  /** 计时前整遍预热次数：默认 1；显式传 0 可复现旧的「只预热 12 条」口径做冷启动对照 */
  const warmupPasses = Math.max(0, Math.floor(numArg('--warmup-passes') ?? DEFAULT_WARMUP_PASSES));

  const queriesIdx = argv.indexOf('--queries');
  const explicitQueries = queriesIdx >= 0 && argv[queriesIdx + 1] ? argv[queriesIdx + 1] : null;
  const queriesPath =
    explicitQueries ??
    (args.has('--smoke') ? join(EVAL_DIR, 'queries.smoke.jsonl') : join(EVAL_DIR, 'queries.jsonl'));

  // --corpus-file <path>：只读外部语料（v4 真实网页）。--corpus 仍是「重建合成语料」的开关，两者不冲突。
  const corpusFile = strArg('--corpus-file');
  const corpusPath = corpusFile ?? CORPUS_PATH;
  const realCorpus = corpusFile !== undefined;

  const smokeSeed = basename(queriesPath).includes('smoke');
  const pages = smokeSeed ? [] : ensureCorpus(rebuildCorpus, corpusPath);
  if (!smokeSeed && pages.length === 0) {
    throw new Error('语料为空，请先运行 npm run eval:build');
  }
  const queries = loadQueries(queriesPath);

  const ok = await runEval({
    pages,
    entries: smokeSeed ? SEED_ENTRIES : null,
    queries,
    queriesPath,
    corpusPath,
    realCorpus,
    // --latest-only 借用 compare 的「不覆盖基线」语义，但不触发内置相对门禁
    compare: compare || latestOnly,
    gate: compare,
    updateBaseline,
    useRanker,
    debugTop1,
    noPinyin,
    minFtsScore,
    minVecScore,
    vecWeight,
    chunkVecs,
    sourceNormalization,
    sourceScale,
    matchWeight,
    matchQuality,
    constantHot,
    latencySamples,
    warmupPasses,
    noWrite: args.has('--no-write'),
  });
  if (!ok) process.exitCode = 1;
}

/** 该查询走哪些通道；与编排器的 plan 一致 */
function channelOf(
  name: RecallSource,
  hot: HotIndex,
  trie: TrieIndex,
  index: PersistentIndex,
): RecallChannel | null {
  switch (name) {
    case 'hot':
      return hot;
    case 'trie':
      return trie;
    case 'fts':
      return index.fts;
    case 'vec':
      return index.vec;
    default:
      return null;
  }
}

/** 语料没有真实访问历史，用 URL 哈希生成稳定的访问次数与最近访问时间 */
function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

interface SeedDoc {
  id: string;
  url: string;
  title: string;
  body: string;
  visits: number;
  lastVisitMs: number;
  /** 页面形态：镜像页只作为别名，不进入热表 / 前缀树 */
  kind?: CorpusPage['kind'];
  /** 页面自带的语言信号（真实网页元数据，不进入索引文本） */
  lang?: string;
  htmlLang?: string;
  hreflang?: Array<{ hreflang: string; href: string }>;
}

/**
 * @param constantHot 对照实验：把 visits / 最近访问时间置为常量。
 *   评估语料没有真实访问历史，这两个特征本来是按 URL 哈希合成的、与查询无关；
 *   常量化之后，热表不携带任何偏好信息，可用来分辨改善里有多少来自真实排序信号。
 */
function corpusToDocs(pages: readonly CorpusPage[], now: number, constantHot = false): SeedDoc[] {
  return pages.map((p, i) => {
    const h = hash32(p.url);
    // updatedAt 是语料事实：现行页比归档页新，供 stale 变体检验 time/freshness 特征。
    // 解析失败才回退到旧的哈希合成，保证评估不会因脏数据静默改变口径。
    const updated = Date.parse(p.updatedAt);
    const lastVisitMs = constantHot
      ? now - 30 * DAY_MS
      : Number.isFinite(updated)
        ? updated
        : now - ((h >>> 8) % 60) * DAY_MS;
    return {
      id: `c${i}`,
      url: p.url,
      title: p.title,
      body: p.body,
      kind: p.kind,
      lang: p.lang,
      htmlLang: p.htmlLang,
      hreflang: p.hreflang,
      // 归档页没人访问：频率特征也不能把它抬到现行页之前
      visits: constantHot ? 10 : p.kind === 'archive' ? 2 : 6 + (h % 40),
      lastVisitMs,
    };
  });
}

/** smoke 集沿用 demo 种子数据，保持旧基线的可比性 */
function entriesToDocs(entries: readonly SeedEntry[], now: number): SeedDoc[] {
  return entries.map((e, i) => ({
    id: `s${i}`,
    url: e.url,
    title: e.title,
    body: e.body,
    visits: e.visits,
    lastVisitMs: now - e.daysAgo * DAY_MS,
  }));
}

async function runEval(opts: {
  pages: readonly CorpusPage[];
  /** 非空时用 demo 种子数据灌库（smoke 回归集） */
  entries: readonly SeedEntry[] | null;
  queries: readonly EvalQuery[];
  queriesPath: string;
  /** 本次实际使用的语料文件（默认 eval/corpus.jsonl） */
  corpusPath: string;
  /** 外部真实语料：质量指标、版本、报告说明都走另一套口径 */
  realCorpus: boolean;
  compare: boolean;
  /** 是否跑内置相对门禁（--latest-only 时为 false） */
  gate: boolean;
  updateBaseline: boolean;
  useRanker: boolean;
  debugTop1: boolean;
  /** 关闭拼音召回（locale 传 en-US），用于对比拼音改造前后 */
  noPinyin: boolean;
  /** FTS 候选最低分阈值（undefined = 用存储默认值） */
  minFtsScore?: number;
  /** 向量候选最低余弦分阈值（undefined = 用存储默认值） */
  minVecScore?: number;
  /** 单独覆盖 vec 源权重（undefined = 用默认 0.05） */
  vecWeight?: number;
  /** 每篇块向量覆盖数（undefined = 短文 16 / 长文 32 分档） */
  chunkVecs?: number;
  /** 源分归一化方式（消融开关） */
  sourceNormalization: 'perListMinMax' | 'absolute';
  /** 源权重缩放系数（1 = 新默认；2 = 旧的 hot 0.3 / trie·fts 0.25 / vec 0.1） */
  sourceScale: number;
  /** 覆盖 match 特征权重（undefined = 用默认值） */
  matchWeight?: number;
  /** 匹配质量计算方式（消融开关） */
  matchQuality: 'tiered' | 'coverage';
  /** 把热表 visits / 最近访问时间置为常量（对照实验） */
  constantHot: boolean;
  /** 延迟采样次数：每次完整跑一遍查询集取 p95，最终用中位数进门禁 */
  latencySamples: number;
  /** 计时前完整预热遍数（结果丢弃）；0 = 退回只预热前 12 条的旧口径 */
  warmupPasses: number;
  /** 只打印结果，不覆盖 latest.json / baseline.json（消融对照用） */
  noWrite: boolean;
}): Promise<boolean> {
  // 模型加载 + 首次推理放在计时区间外，否则 p95 会把一次性开销算进查询延迟
  await warmupEmbedder();
  // store 侧与 eval 侧二次过滤用同一个下限；--min-vec 可同时覆盖两处做阈值扫描
  const vecFloor = opts.minVecScore ?? MIN_VEC_SCORE;
  // 没显式给 --min-vec 时，store 侧是**按查询语种**取阈值的；
  // 这里如果还打印一个全局数字，读日志的人会以为阈值没生效。
  const vecFloorText =
    opts.minVecScore === null || opts.minVecScore === undefined
      ? `按查询语种（min=${Math.min(...Object.values(MIN_VEC_SCORE_BY_LANG))}, max=${Math.max(...Object.values(MIN_VEC_SCORE_BY_LANG))}）`
      : String(vecFloor);
  const evalNow = Date.now();
  const docs =
    opts.entries !== null
      ? entriesToDocs(opts.entries, evalNow)
      : corpusToDocs(opts.pages, evalNow, opts.constantHot);
  const dbDir = mkdtempSync(join(tmpdir(), 'omnibox-eval-'));
  const dbPath = join(dbDir, 'index.db');
  const hot = new HotIndex({ capacity: Math.max(512, docs.length + 64), now: () => evalNow });
  const trie = new TrieIndex();
  const index = new PersistentIndex({
    dbPath,
    embed,
    embedMany: embedBatch,
    ...(process.env.OMNIBOX_EVAL_HNSW === '0' ? { hnswMinNodes: 0 } : {}),
    maxAliasesPerDoc: 3,
    minFtsScore: opts.minFtsScore,
    minVecScore: opts.minVecScore,
    // 块级证据的额外门槛走 vecConfig（可用 OMNIBOX_VEC_CHUNK_MARGIN 临时覆盖做标定扫描）
    chunkVecMargin: chunkVecMargin(),
  });
  const localHint = createLocalHint({ hot, trie });
  const outcomes: QueryOutcome[] = [];
  const mode = opts.useRanker
    ? 'ranker (min-max 归一化 + 多特征融合)'
    : 'baseline (recall + dedupeAndSort, no ranker)';
  const baselinePath = derivedPath('baseline', opts.queriesPath);
  const latestPath = derivedPath('latest', opts.queriesPath);

  const groups = new Map<string, number>();
  for (const p of opts.pages) {
    if (p.sameContent) groups.set(p.sameContent, (groups.get(p.sameContent) ?? 0) + 1);
  }
  // 归档页与镜像一样折叠：同主题旧版不是独立检索目标
  const canonicalPages = opts.pages.filter((p) => p.kind !== 'mirror' && p.kind !== 'archive');
  const corpus: CorpusSummary =
    opts.entries !== null
      ? {
          pages: opts.entries.length,
          canonicalPages: opts.entries.length,
          mirrors: 0,
          archives: 0,
          groups: 0,
          ambiguousPages: 0,
          source: 'demo 种子数据（合成）',
        }
      : {
          pages: opts.pages.length,
          canonicalPages: canonicalPages.length,
          mirrors: opts.pages.filter((p) => p.kind === 'mirror').length,
          archives: opts.pages.filter((p) => p.kind === 'archive').length,
          groups: groups.size,
          ambiguousPages: opts.pages.filter(
            (p) => p.sameContent && (groups.get(p.sameContent) ?? 0) > 1,
          ).length,
          source: opts.realCorpus
            ? `真实网页抓取（${basename(opts.corpusPath)}；非合成）`
            : '程序化模板生成（无真实抓取；详见报告）',
        };

  /** 本次运行口径：写入基线与报告，供 --compare 校验「是不是同一把尺子」 */
  const config: RunConfig = {
    useRanker: opts.useRanker,
    sourceNormalization: opts.sourceNormalization,
    sourceScale: opts.sourceScale,
    matchWeight: opts.matchWeight ?? null,
    matchQuality: opts.matchQuality,
    constantHot: opts.constantHot,
    minFtsScore: opts.minFtsScore ?? null,
    minVecScore: opts.minVecScore ?? null,
    vecWeight: opts.vecWeight ?? null,
    warmupPasses: opts.warmupPasses,
    latencySamples: opts.latencySamples,
  };
  const configNote =
    `ranker=${opts.useRanker ? 'on' : 'off'}；源归一化=${opts.sourceNormalization}（权重×${opts.sourceScale}）；` +
    `match 权重=${opts.matchWeight ?? '默认 3.0'}；匹配质量=${opts.matchQuality}；` +
    `vec 源权重=${opts.vecWeight ?? '默认 0.05'}；` +
    `延迟口径=整遍预热 ${opts.warmupPasses} 次（结果丢弃）+ ${opts.latencySamples} 次采样取 p95 中位数；` +
    `热表特征=${opts.constantHot ? '常量（对照）' : opts.realCorpus ? 'visits 按 URL 哈希合成；lastVisit 来自抓取页 updatedAt' : 'visits 合成；lastVisit 来自语料 updatedAt（归档页更旧）'}；` +
    (opts.realCorpus
      ? `语料=真实网页抓取（${basename(opts.corpusPath)}），查询=从真实页面文本派生（非用户日志）`
      : '语料与查询集均为合成数据');

  /** 数据集指纹：语料/查询集任一变化都会让旧基线失效，比对时显式提示重新确认 */
  const corpusRows =
    opts.entries !== null
      ? opts.entries.map((e) => [e.url, e.title, e.body, String(e.visits), String(e.daysAgo)])
      : opts.pages.map((p) => [
          p.url,
          p.title,
          p.body,
          p.sameContent ?? '',
          p.lang,
          p.kind,
          p.corpusVersion,
          p.updatedAt,
        ]);
  const dataset: DatasetIdentity = {
    corpus: { pages: docs.length, sha256: rowsDigest(corpusRows) },
    queries: {
      count: opts.queries.length,
      sha256: rowsDigest(
        opts.queries.map((q) => [
          q.query,
          q.expectedUrl ?? '',
          q.variant,
          q.ambiguous ? '1' : '0',
          q.subset ?? '',
        ]),
      ),
    },
  };

  /** 规范化 URL -> 访问统计，供 Ranker 的 freq/time 特征使用 */
  const statsOf = new Map<string, { visits: number; lastVisitMs: number }>();
  for (const d of docs) {
    statsOf.set(canonicalUrl(d.url) || d.url, {
      visits: d.visits,
      lastVisitMs: d.lastVisitMs,
    });
  }
  const behaviorOf = new Map<string, { shown: number; clicked: number }>();

  /** 兄弟页索引（只由语料结构生成，与召回/排序结果无关；镜像已折叠为别名） */
  const siblingGroups = buildSiblingGroups(canonicalPages);

  const PARSE_CONFIG: ParseConfig = {
    enableCalculator: true,
    intranetNames: new Set(),
    brandSet: new Set(docs.map((d) => hostBrand(d.url)).filter(Boolean)),
    remoteSuggestions: true,
  };

  try {
    await index.ready();
    /**
     * 镜像页只作为别名：持久索引会把它并到被镜像页（保留 alias），
     * 但热表 / 前缀树是「独立文档」语义，不能再收一份同标题副本，
     * 否则同一标题会在 Top-1 里和规范页互相挤占。
     */
    const retrievalDocs = docs.filter((d) => d.kind !== 'mirror');
    hot.addDocuments(
      retrievalDocs.map((d) => ({
        id: d.id,
        url: d.url,
        title: d.title,
        visits: d.visits,
        lastVisitMs: d.lastVisitMs,
      })),
    );
    trie.addDocuments(retrievalDocs.map((d) => ({ id: d.id, url: d.url, title: d.title })));
    const storeDocs = docs.map((d) => ({
      id: d.id,
      url: d.url,
      title: d.title,
      body: d.body,
      lang: d.lang,
      htmlLang: d.htmlLang,
      hreflang: d.hreflang,
      visits: d.visits,
      firstVisit: d.lastVisitMs - DAY_MS,
      lastVisit: d.lastVisitMs,
    }));
    // 一次性批量推理出全部文档向量，避免 600 篇逐条 await 串行过模型。
    // 两个层级各算各的：整篇向量（标题 + 正文开头）管标题锚点，
    // 块向量管正文深处的细节——少了后者，holdout4 的深处档会掉到 59.63%。
    const embeddings = await embedBatch(
      storeDocs.map((d) => `${d.title ?? ''} ${d.body ?? ''}`.trim()),
    );
    const chunkPlans = storeDocs.map((d) => chunkEmbeddingTexts(d.body ?? '', opts.chunkVecs));
    const flatChunkTexts = chunkPlans.flat().map((p) => p.text);
    const flatChunkVecs = await embedBatch(flatChunkTexts);
    let chunkCursor = 0;
    const chunkEmbeddingsByDoc = chunkPlans.map((plan) => {
      const slice = flatChunkVecs.slice(chunkCursor, chunkCursor + plan.length);
      chunkCursor += plan.length;
      // 均匀采样会让 ordinal 跳号：按原块序号落位，稀疏位由 chunkPayload 填 null
      const embeddings: number[][] = [];
      plan.forEach((item, i) => {
        embeddings[item.ordinal] = slice[i];
      });
      return embeddings;
    });
    await index.upsertDocuments(
      storeDocs.map((d, i) => ({
        ...d,
        embedding: embeddings[i],
        chunkEmbeddings: chunkEmbeddingsByDoc[i],
      })),
    );
    await index.flush();

    // 行为日志当前为空 → CTR 取中性值；接入真实点击流后自动生效
    for (const row of await index.ctrFor(docs.map((d) => d.url))) {
      behaviorOf.set(canonicalUrl(row.url) || row.url, {
        shown: row.shown,
        clicked: row.clicked,
      });
    }

    const storeStats = await index.stats();

    const runOne = async (q: EvalQuery): Promise<QueryOutcome> => {
      const t0 = performance.now();
      const parsed = parseQuery({
        raw: q.query,
        now: evalNow,
        locale: 'zh-CN',
        config: PARSE_CONFIG,
        localHint,
      });
      const channels = parsed.plan.localChannels;
      /**
       * 裸域名意图（域名形态 + navigate 占主导 + 无路径/空白）走 host 定向召回：
       * 直接枚举该站全部页面，不受各通道 k=8 截断，也不会被跨站同名词挤占。
       */
      const hostScope =
        parsed.signals.isDomainLike &&
        !parsed.signals.hasSpace &&
        parsed.intents.navigate >= 0.5 &&
        parsed.intents.navigate > parsed.intents.search &&
        !/[/?#]/.test(parsed.normalized)
          ? (parsed.signals.hostAscii ?? parsed.normalized)
          : '';
      let flat: RecallCandidate[];
      if (hostScope !== '') {
        const hostHits = await index.searchHost(hostScope, 1000);
        flat = gateVecCandidates(hostHits);
      } else {
        const results = await Promise.all(
          channels.map(async (name) => {
            const channel = channelOf(name, hot, trie, index);
            if (!channel) return [];
            return channel.search(parsed.normalized, {
              signal: new AbortController().signal,
              limit: parsed.plan.maxCandidatesPerSource,
              locale: opts.noPinyin ? 'en-US' : 'zh-CN',
            });
          }),
        );
        flat = gateVecCandidates(results.flat());
      }
      const ranked = opts.useRanker
        ? rankCandidates(
            flat.map((c): RankerCandidate => {
              const key = canonicalUrl(c.url) || c.url;
              const st = statsOf.get(key);
              const beh = behaviorOf.get(key);
              return {
                ...c,
                visits: st?.visits,
                lastVisitMs: st?.lastVisitMs,
                impressions: beh?.shown,
                clicks: beh?.clicked,
              };
            }),
            {
              input: parsed.normalized,
              now: evalNow,
              directives: parsed.directives,
              sourceNormalization: opts.sourceNormalization,
              ...(opts.sourceScale !== 1 || opts.vecWeight !== undefined
                ? {
                    sourceWeights: {
                      ...(opts.sourceScale !== 1
                        ? Object.fromEntries(
                            Object.entries(DEFAULT_SOURCE_WEIGHTS).map(([k, v]) => [
                              k,
                              v * opts.sourceScale,
                            ]),
                          )
                        : {}),
                      ...(opts.vecWeight !== undefined ? { vec: opts.vecWeight } : {}),
                    } as Partial<Record<RankerSource, number>>,
                  }
                : {}),
              ...(opts.matchWeight !== undefined
                ? { featureWeights: { match: opts.matchWeight } }
                : {}),
              matchQuality: opts.matchQuality,
            },
          ).slice(0, TOP_K)
        : dedupeAndSort(flat).slice(0, TOP_K);
      const latencyMs = performance.now() - t0;
      const rankLegacy = q.expectedUrl === null ? 0 : rankOf(ranked, q.expectedUrl);
      // 口径变更：domain 变体按「该 host 下任一页」判定，其余变体保持原口径
      const rank =
        q.expectedUrl === null
          ? 0
          : q.variant === 'domain'
            ? rankOfHost(ranked, hostOfUrl(q.expectedUrl))
            : rankLegacy;
      // 标注歧义口径：X / X · 讨论 这类兄弟页，查询文本无法区分时都算对
      const acceptableUrls =
        q.expectedUrl === null ? [] : acceptableUrlsFor(q.query, q.expectedUrl, siblingGroups);
      const rankAcceptable =
        q.expectedUrl === null
          ? 0
          : q.variant === 'domain'
            ? rank
            : rankOfAny(ranked, acceptableUrls);
      const debug =
        opts.debugTop1 && q.expectedUrl !== null && rank !== 1
          ? ranked.slice(0, 3).map((c) => {
              const rc = c as Partial<RankedCandidate>;
              return {
                url: c.url,
                rankScore: rc.rankScore ?? 0,
                explain: rc.features?.explain ?? 'n/a',
              };
            })
          : undefined;
      return {
        query: q.query,
        variant: q.variant,
        ambiguous: q.ambiguous,
        expectedUrl: q.expectedUrl,
        ranked,
        latencyMs,
        rank,
        rankAcceptable,
        acceptableCount: acceptableUrls.length,
        rankLegacy,
        ...(q.subset ? { subset: q.subset } : {}),
        ...(q.literalUnreachable ? { literalUnreachable: true } : {}),
        ...(debug ? { debug } : {}),
      };
    };

    // 预热遍：完整跑一遍查询集并丢弃结果，让 worker 线程、SQLite 页缓存、ONNX 线程池
    // 与 JIT 进入稳态。此前只预热前 12 条，v4 上出现冷/热进程 p95 双峰（约 22 vs 32ms）。
    const warmupSamplesMs: number[] = [];
    if (opts.warmupPasses === 0) {
      // 显式关闭时退回旧口径，只用于复现/诊断冷启动，不要用来生成正式基线
      for (const q of opts.queries.slice(0, Math.min(12, opts.queries.length)) as EvalQuery[]) {
        await runOne(q);
      }
      console.log('警告：--warmup-passes 0 为旧口径（仅预热前 12 条），结果不可与正式基线比较。');
    } else {
      for (let pass = 0; pass < opts.warmupPasses; pass += 1) {
        const warmupOutcomes: QueryOutcome[] = [];
        let done = 0;
        for (const q of opts.queries) {
          warmupOutcomes.push(await runOne(q));
          done += 1;
          if (done % 450 === 0) {
            console.log(
              `预热 ${done}/${opts.queries.length} 条（第 ${pass + 1}/${opts.warmupPasses} 遍）……`,
            );
          }
        }
        const warmP95 = p95(
          warmupOutcomes.filter((o) => o.expectedUrl !== null).map((o) => o.latencyMs),
        );
        warmupSamplesMs.push(warmP95);
        console.log(
          `预热遍 ${pass + 1}/${opts.warmupPasses}：p95=${warmP95.toFixed(2)} ms（结果丢弃，不计入指标与门禁）`,
        );
      }
    }

    // 延迟采样：完整跑 N 遍查询集，每遍取一次 p95；指标只取第一遍（排序是确定性的）
    const latencySamplesMs: number[] = [];
    for (let pass = 0; pass < opts.latencySamples; pass += 1) {
      const passOutcomes: QueryOutcome[] = [];
      let done = 0;
      for (const q of opts.queries) {
        passOutcomes.push(await runOne(q));
        done += 1;
        if (done % 450 === 0) {
          console.log(
            `已评估 ${done}/${opts.queries.length} 条（第 ${pass + 1}/${opts.latencySamples} 次采样）……`,
          );
        }
      }
      const passPositives = passOutcomes.filter((o) => o.expectedUrl !== null);
      const sample = p95(passPositives.map((o) => o.latencyMs));
      latencySamplesMs.push(sample);
      console.log(`延迟采样 ${pass + 1}/${opts.latencySamples}：p95=${sample.toFixed(2)} ms`);
      if (pass === 0) outcomes.push(...passOutcomes);
    }

    const positives = outcomes.filter((o) => o.expectedUrl !== null);
    const negatives = outcomes.filter((o) => o.expectedUrl === null);
    const metrics = computeMetrics(positives, negatives);
    // 门禁与报告统一用 N 次采样的中位数：单次 p95 在 2~3ms 量级上抖动可达 ±50%
    metrics.p95LatencyMs = median(latencySamplesMs);
    // 旧口径参照：domain 仍按「期望的具体深链」判定，不参与门禁
    const legacyPositives = positives.map((o) => ({ ...o, rank: o.rankLegacy }));
    const legacyMetrics = computeMetrics(legacyPositives, negatives);
    // 标注歧义口径：命中兄弟组内任一页即算对（只用于对照展示，门禁仍用唯一答案口径）
    const acceptableMetrics = computeMetrics(positives, negatives, 'acceptable');
    const domainPositives = positives.filter((o) => o.variant === 'domain');
    const domainNew = computeMetrics(domainPositives, []);
    const domainLegacy = computeMetrics(
      domainPositives.map((o) => ({ ...o, rank: o.rankLegacy })),
      [],
    );

    const byVariant: Record<string, Metrics> = {};
    for (const variant of new Set(outcomes.map((o) => o.variant))) {
      const group = outcomes.filter((o) => o.variant === variant);
      byVariant[variant] = computeMetrics(
        group.filter((o) => o.expectedUrl !== null),
        group.filter((o) => o.expectedUrl === null),
      );
    }

    const byVariantAcceptable: Record<string, Metrics> = {};
    const acceptableApplied: Record<string, number> = {};
    for (const variant of new Set(outcomes.map((o) => o.variant))) {
      const group = outcomes.filter((o) => o.variant === variant);
      const groupPositives = group.filter((o) => o.expectedUrl !== null);
      byVariantAcceptable[variant] = computeMetrics(
        groupPositives,
        group.filter((o) => o.expectedUrl === null),
        'acceptable',
      );
      const applied = groupPositives.filter((o) => o.acceptableCount >= 2).length;
      if (applied > 0) acceptableApplied[variant] = applied;
    }

    const byAmbiguous: Record<string, Metrics> = {};
    for (const key of ['false', 'true'] as const) {
      const flag = key === 'true';
      byAmbiguous[key] = computeMetrics(
        positives.filter((o) => o.ambiguous === flag),
        [],
      );
    }

    const bySubset: Record<string, SubsetStats> = {};
    const subsetKeys = [...new Set(outcomes.map((o) => o.subset))].filter(
      (key): key is string => typeof key === 'string',
    );
    for (const subset of subsetKeys) {
      const group = outcomes.filter((o) => o.subset === subset);
      const groupPositives = group.filter((o) => o.expectedUrl !== null);
      const m = computeMetrics(
        groupPositives,
        group.filter((o) => o.expectedUrl === null),
      );
      bySubset[subset] = {
        n: group.length,
        positives: groupPositives.length,
        literalUnreachable: group.filter((o) => o.literalUnreachable).length,
        zeroResult: groupPositives.filter((o) => o.ranked.length === 0).length,
        hits: groupPositives.filter((o) => o.rank > 0).length,
        mrr: m.mrr,
        ndcgAt10: m.ndcgAt10 ?? 0,
        top1: m.top1,
        recallAt10: m.recallAt10,
      };
    }

    const failures = positives
      .filter((o) => o.rank === 0)
      .slice(0, 20)
      .map((o) => ({
        query: o.query,
        expectedUrl: o.expectedUrl,
        top: o.ranked.slice(0, 3).map((c) => c.url),
      }));

    /**
     * 语料自洽性指标（sameContent 分组 / 镜像 / 归档 / 可接受集合 / 拼音锚点）
     * 全部建立在合成语料的结构上，真实网页没有这些字段，算出来只会是一串误导性的 0/100%。
     * 真实语料改由 buildRealQueries.ts 输出唯一性、长度、标题词重叠等适用指标。
     */
    const corpusQuality =
      opts.entries === null && !opts.realCorpus
        ? measureCorpusQuality(opts.pages, opts.queries)
        : undefined;
    const corpusVersion =
      opts.entries !== null
        ? 'smoke-seed'
        : opts.realCorpus
          ? (opts.pages[0]?.corpusVersion ?? 'real-unknown')
          : CORPUS_VERSION;

    const runtime = readRuntimeIdentity();
    const report: ReportFile = {
      generatedAt: new Date().toISOString(),
      mode,
      synthetic: !opts.realCorpus,
      corpusVersion,
      corpus,
      ...(corpusQuality ? { corpusQuality } : {}),
      dataset,
      config,
      configNote,
      runtime,
      queryCount: opts.queries.length,
      positiveCount: positives.length,
      negativeCount: negatives.length,
      metrics,
      latencySamplesMs,
      warmupSamplesMs,
      metricsAcceptable: acceptableMetrics,
      byVariantAcceptable,
      acceptableApplied,
      byVariant,
      bySubset,
      byAmbiguous,
      failures,
    };

    if (!opts.noWrite) {
      writeFileSync(latestPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      if (!opts.compare || opts.updateBaseline) {
        writeFileSync(
          baselinePath,
          `${JSON.stringify(
            {
              ...report,
              baselineNote: (opts.realCorpus ? REAL_BASELINE_NOTE : BASELINE_NOTE) + WARMUP_NOTE,
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
      }
    }

    console.log(
      `索引规模：documents=${storeStats.documents ?? 0}, aliases=${storeStats.aliases ?? 0}, chunks=${storeStats.chunks ?? 0}, db=${((storeStats.dbBytes ?? 0) / 1024).toFixed(1)} KiB（临时库 ${dbPath}）`,
    );
    console.log(
      `阈值：minFtsScore=${opts.minFtsScore ?? '默认'}, minVecScore=${vecFloorText}（融合前另有 vec 查询级置信门控）`,
    );
    console.log(
      `排序配置：源归一化=${opts.sourceNormalization}（权重×${opts.sourceScale}）  match 权重=${opts.matchWeight ?? '默认 3.0'}  匹配质量=${opts.matchQuality}${opts.constantHot ? '  热表特征=常量（对照）' : ''}`,
    );
    console.log(
      `块覆盖：${
        opts.chunkVecs !== undefined
          ? `统一 ${opts.chunkVecs}（标定扫描）`
          : `短文 ${MAX_CHUNK_VECS_PER_DOC} / 长文（≥${LONG_DOC_MIN_CHARS} 字）${MAX_CHUNK_VECS_PER_LONG_DOC}`
      }`,
    );
    printMetrics(
      `评估结果（${opts.queries.length} 条${opts.realCorpus ? '真实网页派生查询（非用户日志）' : '合成查询'}）`,
      metrics,
      `正向 ${positives.length} 条 / 负例 ${negatives.length} 条｜语料 ${corpus.pages} 篇` +
        (opts.realCorpus
          ? '（真实抓取，无镜像/归档/同内容分组）'
          : `（同内容分组 ${corpus.groups} 个，涉及 ${corpus.ambiguousPages} 篇）`),
    );
    if (warmupSamplesMs.length > 0) {
      console.log(
        `预热遍 p95（${warmupSamplesMs.length} 次，已丢弃）：${warmupSamplesMs.map((v) => v.toFixed(2)).join(' / ')} ms；仅用于观察冷态，不进指标与门禁`,
      );
    }
    console.log(
      `p95 延迟采样（${latencySamplesMs.length} 次）：${latencySamplesMs.map((v) => v.toFixed(2)).join(' / ')} ms → 中位数 ${median(latencySamplesMs).toFixed(2)} ms（门禁取中位数）`,
    );
    console.log(`口径：${configNote}`);
    console.log(
      `数据集：语料 ${dataset.corpus.pages} 行 / ${dataset.corpus.sha256.slice(0, 12)}，查询集 ${dataset.queries.count} 行 / ${dataset.queries.sha256.slice(0, 12)}`,
    );

    const appliedTotal = positives.filter((o) => o.acceptableCount >= 2).length;
    if (corpusQuality) {
      const tu = corpusQuality.titleUniqueness;
      const sc = corpusQuality.sameContent;
      const qc = corpusQuality.queryCandidates;
      const extraOf = (variant: string): string => {
        const stat = corpusQuality.extraChars[variant];
        return stat === undefined ? 'n/a' : stat.avgExtraChars.toFixed(2);
      };
      const allExtra = Object.values(corpusQuality.extraChars);
      const totalExtraN = allExtra.reduce((sum, s) => sum + s.n, 0);
      const totalExtra = allExtra.reduce((sum, s) => sum + s.avgExtraChars * s.n, 0);
      console.log(`\n== 语料质量（版本 ${corpusQuality.version}；以下指标与旧语料不可比）==`);
      console.log(
        `页面 ${corpusQuality.rawPages} 篇 → 镜像 + 归档折叠后 ${corpusQuality.canonicalPages} 个检索目标（镜像 ${corpusQuality.mirrorPages} 篇只作别名；归档 ${corpusQuality.archivePages} 篇只作旧版本竞争）`,
      );
      console.log(
        `标题最短唯一前缀：中位数 ${tu.median} 字符 / p90 ${tu.p90} / 最大 ${tu.max}；完全重复标题 ${tu.exactDuplicatePages} 页；标题互为前后缀的孪生组 ${corpusQuality.prefixTwinGroups} 个`,
      );
      console.log(
        `sameContent 同语言正文一致：${sc.consistentGroups}/${sc.sameLangGroups} 组（${pctText(sc.consistentRatio)}）；跨语言组 ${sc.crossLangGroups} 个，互声明 hreflang ${sc.crossLangHreflangOk} 个`,
      );
      console.log(
        `查询候选数（镜像折叠后）：唯一 1 页 ${qc.one}/${qc.positives} 条；≥2 页 ${qc.more} 条；0 页 ${qc.zero} 条；唯一命中页≠期望页 ${qc.wrongPage} 条`,
      );
      console.log(
        `为唯一性多敲字符：titlePrefix 平均 ${extraOf('titlePrefix')} / titleSubstr 平均 ${extraOf('titleSubstr')} / 全部变体平均 ${(totalExtraN === 0 ? 0 : totalExtra / totalExtraN).toFixed(2)}`,
      );
      console.log(
        `可接受集合生效条数（acceptableApplied）：${appliedTotal} 条（质量口径复核 ${corpusQuality.acceptableApplied} 条；两者都应为 0）`,
      );
    }

    if (domainPositives.length > 0) {
      console.log(`\n== domain 口径变更对照（n=${domainPositives.length}）==`);
      console.log(
        `旧口径（期望具体深链） MRR=${fmt(domainLegacy.mrr)}  Top1=${pctText(domainLegacy.top1)}  Recall@10=${pctText(domainLegacy.recallAt10)}  零结果=${pctText(domainLegacy.zeroResultRate)}`,
      );
      console.log(
        `新口径（命中该 host 任一页） MRR=${fmt(domainNew.mrr)}  Top1=${pctText(domainNew.top1)}  Recall@10=${pctText(domainNew.recallAt10)}  零结果=${pctText(domainNew.zeroResultRate)}`,
      );
    }
    console.log(
      `整体旧口径参照：MRR=${fmt(legacyMetrics.mrr)}  Recall@10=${pctText(legacyMetrics.recallAt10)}  零结果=${pctText(legacyMetrics.zeroResultRate)}（口径带来的整体 MRR 差 ${fmt(metrics.mrr - legacyMetrics.mrr)}，不计入算法收益）`,
    );

    console.log('\n按变体：');
    const variantOrder = [...new Set(outcomes.map((o) => o.variant))];
    for (const variant of variantOrder) {
      const m = byVariant[variant];
      const group = outcomes.filter((o) => o.variant === variant);
      const pos = group.filter((o) => o.expectedUrl !== null).length;
      const neg = group.length - pos;
      console.log(
        `${variant.padEnd(15)} n=${String(group.length).padStart(3)}（正 ${String(pos).padStart(3)} / 负 ${String(neg).padStart(2)}）  MRR=${fmt(m.mrr)}  Top1=${pctText(m.top1)}  Recall@10=${pctText(m.recallAt10)}  零结果=${pctText(m.zeroResultRate)}  误召回=${pctText(m.falseRecallRate)}`,
      );
    }

    // 难度校准：标题类变体若接近 100% 说明语料被削得太简单
    const caliber = (variant: string): string => {
      const m = byVariant[variant];
      if (!m) return `${variant}=n/a`;
      const saturated = m.top1 >= 0.98 && m.zeroResultRate <= 0.005;
      return `${variant} 零结果=${pctText(m.zeroResultRate)} Top-1=${pctText(m.top1)}${saturated ? '（接近饱和，难度偏低）' : '（仍有区分度）'}`;
    };
    console.log(`难度校准：${caliber('titlePrefix')}；${caliber('titleSubstr')}`);

    // 标注歧义口径并排对照：旧（唯一答案） vs 新（兄弟组可接受集合）
    const numDelta = (a: number, b: number): string =>
      `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(4)}`;
    const ppDelta = (a: number, b: number): string =>
      `${b - a >= 0 ? '+' : ''}${((b - a) * 100).toFixed(2)}pp`;
    console.log(
      `\n== 标注口径对照（旧：唯一答案 / 新：兄弟组可接受集合；生效 ${appliedTotal} 条查询）==`,
    );
    console.log('口径变化带来的差值不计入算法收益；门禁仍按旧口径与基线比对，阈值未调整。');
    console.log('指标            旧口径（唯一答案）  新口径（可接受集合）  差值（口径变化）');
    console.log(
      `MRR             ${fmt(metrics.mrr).padEnd(20)} ${fmt(acceptableMetrics.mrr).padEnd(22)} ${numDelta(metrics.mrr, acceptableMetrics.mrr)}`,
    );
    console.log(
      `Recall@10       ${pctText(metrics.recallAt10).padEnd(20)} ${pctText(acceptableMetrics.recallAt10).padEnd(22)} ${ppDelta(metrics.recallAt10, acceptableMetrics.recallAt10)}`,
    );
    console.log(
      `Top-1           ${pctText(metrics.top1).padEnd(20)} ${pctText(acceptableMetrics.top1).padEnd(22)} ${ppDelta(metrics.top1, acceptableMetrics.top1)}`,
    );
    console.log(
      `零结果率         ${pctText(metrics.zeroResultRate).padEnd(20)} ${pctText(acceptableMetrics.zeroResultRate).padEnd(22)} ${ppDelta(metrics.zeroResultRate, acceptableMetrics.zeroResultRate)}`,
    );
    console.log(
      `误召回率         ${pctText(metrics.falseRecallRate).padEnd(20)} ${pctText(acceptableMetrics.falseRecallRate).padEnd(22)} ${ppDelta(metrics.falseRecallRate, acceptableMetrics.falseRecallRate)}`,
    );
    console.log('\n按变体（旧 → 新，差值为口径变化）：');
    console.log(
      '变体            生效   MRR 旧→新                      Top-1 旧→新                    R@10 旧→新',
    );
    for (const variant of variantOrder) {
      const a = byVariant[variant];
      const b = byVariantAcceptable[variant];
      console.log(
        `${variant.padEnd(15)} ${String(acceptableApplied[variant] ?? 0).padStart(3)}   ${fmt(a.mrr)} → ${fmt(b.mrr)}（${numDelta(a.mrr, b.mrr)}）   ${pctText(a.top1)} → ${pctText(b.top1)}（${ppDelta(a.top1, b.top1)}）   ${pctText(a.recallAt10)} → ${pctText(b.recallAt10)}（${ppDelta(a.recallAt10, b.recallAt10)}）`,
      );
    }

    console.log('\n按 subset：');
    for (const subset of subsetKeys) {
      const s = bySubset[subset];
      console.log(
        `${subset.padEnd(18)} n=${String(s.n).padStart(3)}  字面不可达=${String(s.literalUnreachable).padStart(3)}  零结果=${String(s.zeroResult).padStart(3)}  命中=${String(s.hits).padStart(3)}  MRR=${fmt(s.mrr)}  Top1=${pctText(s.top1)}  Recall@10=${pctText(s.recallAt10)}`,
      );
    }

    const targetSubsets = ['bodyFragment.zh', 'crossBlock.en', 'crossBlock.zh'].filter(
      (s) => bySubset[s] !== undefined,
    );
    if (targetSubsets.length > 0) {
      console.log('\n新增靶子组（“本来就命中不了”的口径）：');
      for (const subset of targetSubsets) {
        const s = bySubset[subset];
        console.log(
          `${subset.padEnd(18)} 共 ${s.n} 条，其中构造上字面不可达 ${s.literalUnreachable} 条；实际零结果 ${s.zeroResult} 条，进入前 10 ${s.hits} 条（Recall@10 ${pctText(s.recallAt10)}）`,
        );
      }
    }

    console.log('\n按 ambiguous：');
    for (const key of ['false', 'true']) {
      const m = byAmbiguous[key];
      const n = positives.filter((o) => o.ambiguous === (key === 'true')).length;
      console.log(
        `ambiguous=${key.padEnd(5)} n=${String(n).padStart(3)}  MRR=${fmt(m.mrr)}  Top1=${pctText(m.top1)}  Recall@10=${pctText(m.recallAt10)}  零结果=${pctText(m.zeroResultRate)}`,
      );
    }

    if (failures.length > 0) {
      console.log('\n未命中示例（最多 20 条）：');
      for (const f of failures) {
        console.log(
          `- ${f.query} -> 期望 ${f.expectedUrl ?? '（无）'}；返回 ${f.top.join(' | ') || '（空）'}`,
        );
      }
    }

    if (opts.debugTop1) {
      const misses = outcomes.filter((o) => o.debug);
      console.log(`\nTop-1 未中调试（${misses.length} 条，最多 20 条）：`);
      for (const o of misses.slice(0, 20)) {
        console.log(`- 查询「${o.query}」期望 ${o.expectedUrl}（排名 ${o.rank}）`);
        for (const d of o.debug ?? []) {
          console.log(`    ${d.rankScore.toFixed(4)}  ${d.url}`);
          console.log(`      ${d.explain}`);
        }
      }
    }

    console.log(`\n基线文件：${baselinePath}`);
    console.log(`本次结果：${latestPath}`);

    if (opts.gate) {
      const ok = compareWithBaseline(report, baselinePath);
      if (!ok) console.error('\n回归门禁：存在指标劣化超过门禁阈值');
      return ok;
    }
    return true;
  } finally {
    await index.close();
    try {
      rmSync(dbDir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发文件占用，临时目录留在系统 temp 不影响结果
    }
  }
}

void main();
