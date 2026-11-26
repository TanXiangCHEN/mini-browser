/**
 * 硬例留出集（P1-1）：给「换模型 / 调排序」一套会掉分的考卷。
 *
 * ## 为什么需要它
 * `queries.addressbar.jsonl`（554 条）的 MRR / Recall@10 / Top-1 全是 1.0，
 * `queries.real.jsonl` 总体 Recall@10 87.2%，但短板集中在 realTwoSpan（70.7%，
 * 零结果率 24.1%）与 realBodyFragment（65%，零结果率 20.8%）。
 * 也就是说：旧集合只能证明「没坏」，不能回答「换个小模型会不会更差」——
 * 1.0 的指标对任何劣化都不敏感，2% 相对阈值永远触发不了。
 *
 * ## 三条硬约束（缺一条这份集合就会变成自欺）
 * 1. **ground truth 天然成立**：查询文本逐字取自目标页，expectedUrl 就是该页；
 * 2. **词面 AND 唯一**：全语料里只有目标页同时包含查询的全部词/片段。
 *    对真实检索来说「答案唯一」是必须的，否则测的是判卷噪声；
 * 3. **与标定集零重叠**：生成的查询串不得出现在 queries.real.jsonl /
 *    queries.addressbar.jsonl 里，避免「用考题当练习册」。
 *
 * ## 四种构造（由易到难，都不是从旧查询集改写来的）
 * - `hardBodyGap`    正文长句删掉每第 3 个实词：模拟「只记得大意」的查询，
 *                    整串字面不可达，词面通道需要跨词匹配、语义通道才有机会
 * - `hardTitleGap`   标题去掉中间若干词，只留首尾：检验非连续词序
 * - `hardSpanPair`   同页相距最远的两段正文拼接：整串在语料里字面不可达，
 *                    只能靠分块/语义通道命中
 * - `hardNearMiss`   标题 + 一个语料里不存在的限定词：正确答案是「没有结果」，
 *                    专门测负例误召回（换小模型最容易在这里翻车）
 *
 * 用法：
 *   npx tsx eval/buildHardQueries.ts            # 每类默认 50 条
 *   npx tsx eval/buildHardQueries.ts --limit 80
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.hard.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.hard.stats.json');
const CALIBRATION_FILES = ['queries.real.jsonl', 'queries.addressbar.jsonl'];

const argv = process.argv.slice(2);
const limitIdx = argv.indexOf('--limit');
const LIMIT = Math.max(1, Number(argv[limitIdx + 1]) || 50);
/** 每页正文只取前 6000 字符做候选片段，避免个别超长页拖慢生成 */
const BODY_CAP = 6000;

interface RealPage {
  url: string;
  title: string;
  body: string;
  lang: string;
}

interface HardQuery extends EvalQuery {
  /** 构造说明：人类可读，便于在报告里追溯这条题是怎么来的 */
  derivedFrom: string;
  host: string;
}

type Variant = 'hardBodyGap' | 'hardTitleGap' | 'hardSpanPair' | 'hardNearMiss';

const VARIANTS: readonly Variant[] = [
  'hardBodyGap',
  'hardTitleGap',
  'hardSpanPair',
  'hardNearMiss',
];

/** 与 buildRealQueries 同口径：NFKC + 小写 + 空白折叠 */
function norm(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** 空格分词；CJK 连写会整体成一个词，正好用「整串子串」当词处理 */
function termsOf(text: string): string[] {
  return norm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
}

function hasCjk(text: string): boolean {
  return /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(text);
}

/** 去掉站点后缀，保留标题主体（与 buildRealQueries 一致） */
function titleSubject(title: string): string {
  return title
    .replace(/\s*[|–—-]\s*(MDN|Mozilla|Python documentation|docs\.python\.org)[^|–—-]*$/i, '')
    .replace(/\s*[|–—-]\s*[^|–—-]{0,30}$/u, (tail) =>
      /\b(MDN|Mozilla|Python|docs)\b/i.test(tail) ? '' : tail,
    )
    .trim();
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
}

/** 标定集里出现过的查询串，用于保证「零重叠」 */
function loadCalibrationQueries(): Set<string> {
  const seen = new Set<string>();
  for (const name of CALIBRATION_FILES) {
    const path = join(EVAL_DIR, name);
    let raw = '';
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const q = JSON.parse(line) as { query?: string };
        if (typeof q.query === 'string') seen.add(norm(q.query));
      } catch {
        /* 坏行忽略：标定集的格式问题不归本脚本处理 */
      }
    }
  }
  return seen;
}

interface Index {
  haystacks: string[];
  /** 页内所有片段（标题 / 正文分块），用于判断「片段是否逐字来自该页」 */
  chunks: string[][];
}

function buildIndex(pages: readonly RealPage[]): Index {
  return {
    haystacks: pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`)),
    chunks: pages.map((p) => [
      norm(p.title),
      ...p.body
        .slice(0, BODY_CAP)
        .split(/\n{2,}/)
        .map((b) => norm(b))
        .filter((b) => b.length >= 40),
    ]),
  };
}

/** 整串字面命中的页下标（命中 2 页即提前返回，够判定「不唯一」） */
function literalPages(index: Index, query: string): number[] {
  const n = norm(query);
  if (n.length < 8) return [];
  const hits: number[] = [];
  for (let i = 0; i < index.haystacks.length; i += 1) {
    const h = index.haystacks[i];
    if (h.includes(n)) {
      hits.push(i);
      if (hits.length >= 2) return hits;
    }
  }
  return hits;
}

/**
 * 词面 AND 命中：同时包含全部词的页（命中 2 页即提前返回）。
 * 这是分割型查询唯一合理的「答案唯一」定义——整串不可能字面命中，
 * 但每个词都能在目标页里找到。
 */
function andHits(index: Index, terms: readonly string[]): number {
  if (terms.length === 0) return 0;
  let count = 0;
  for (const h of index.haystacks) {
    if (terms.every((t) => h.includes(t))) {
      count += 1;
      if (count >= 2) return count;
    }
  }
  return count;
}

/**
 * AND 唯一性探测：先看目标页，再扫其余页。
 * 目标页必须包含全部词（否则 ground truth 不成立，直接弃题）。
 */
function isAndUnique(index: Index, pageIdx: number, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  const target = index.haystacks[pageIdx];
  if (!terms.every((t) => target.includes(t))) return false;
  for (let i = 0; i < index.haystacks.length; i += 1) {
    if (i === pageIdx) continue;
    const h = index.haystacks[i];
    if (terms.every((t) => h.includes(t))) return false;
  }
  return true;
}

function sentencesOf(body: string): string[] {
  return (
    body
      .slice(0, BODY_CAP)
      // 中文句末标点后通常没有空格；只按「标点 + 空白」切会把整段中文当成一句，
      // 于是中文页几乎全部被跳过。这里对 CJK 标点无条件断句。
      .split(/(?<=[.!?])\s+|\n{2,}|(?<=[。！？])/u)
      .map((s) => s.trim())
      .filter((s) => s.length >= 60 && s.length <= 220)
  );
}

/** 按步长等距抽样，避免只取语料前部站点 */
function sampleIndices(total: number, want: number): number[] {
  if (total <= want) return Array.from({ length: total }, (_, i) => i);
  const step = total / want;
  return Array.from({ length: want }, (_, i) => Math.floor(i * step));
}

interface Candidate {
  query: string;
  terms: string[];
  literalUnreachable: boolean;
  note: string;
}

/**
 * 正文长句删词：保留偶数位实词、删掉每第 3 个，
 * 结果是「语序还在、虚词还在、关键词有缺口」——这正是人回忆网页时的查询形态。
 */
function makeBodyGap(page: RealPage, index: Index, idx: number): Candidate | null {
  for (const sentence of sentencesOf(page.body)) {
    const n = norm(sentence);
    const tokens = n.split(/\s+/).filter((t) => t.length > 0);
    if (tokens.length < 12) continue;
    const kept: string[] = [];
    let removed = 0;
    tokens.forEach((token, i) => {
      const isContent = /\p{L}/u.test(token) && token.length >= 3;
      if (isContent && i % 3 === 2) {
        removed += 1;
        return;
      }
      kept.push(token);
    });
    if (removed < 3) continue;
    const query = kept.join(' ');
    if (literalPages(index, query).length !== 0) continue;
    if (!isAndUnique(index, idx, termsOf(query))) continue;
    return {
      query,
      terms: termsOf(query),
      literalUnreachable: true,
      note: `正文长句删 ${removed} 个实词`,
    };
  }
  return null;
}

function makeTitleGap(page: RealPage, index: Index, idx: number): Candidate | null {
  const subject = titleSubject(page.title);
  // 只有空格分词的标题才能「挖空」；CJK 标题不适用（会被整串当成一个词）
  if (hasCjk(subject)) return null;
  const tokens = subject.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));
  if (tokens.length < 4) return null;
  // 长标题丢中间两词；短标题只丢中间一词，保证「非连续」成立且信息量够
  const keepHead = tokens.length >= 6 ? tokens.slice(0, 2) : tokens.slice(0, 1);
  const keepTail = tokens.length >= 6 ? tokens.slice(-2) : tokens.slice(-2);
  const query = [...keepHead, ...keepTail].join(' ');
  if (norm(query).length < 12) return null;
  if (literalPages(index, query).length !== 0) return null;
  if (!isAndUnique(index, idx, termsOf(query))) return null;
  return {
    query,
    terms: termsOf(query),
    literalUnreachable: true,
    note: `标题首尾 · 丢中间 ${tokens.length - keepHead.length - keepTail.length} 词`,
  };
}

function makeSpanPair(page: RealPage, index: Index, idx: number): Candidate | null {
  /**
   * 取句子而不是段落开头。
   *
   * 原因：MDN 各语言页的段首段尾大量是同一句模板（「此页面由社区翻译…」「查看英文版…」），
   * 按段取片段会被「词面 AND 唯一」整批淘汰——首版就是这样把中文挤到只剩 4 条。
   * 改为在「前 1/3 / 后 1/3」里各挑**最长**的一句，优先拿到有信息量的正文，
   * 模板句自然排在最后。
   */
  const sentences = sentencesOf(page.body)
    .map((s) => ({ text: norm(s), at: page.body.indexOf(s) }))
    .filter((s) => s.text.length >= 50);
  if (sentences.length < 3) return null;
  /**
   * 两句必须相隔 ≥ 30% 正文长度，否则「跨块检索」这个考点不成立。
   * 不要求一句在前 1/3、一句在后 1/3：中文页的段首常是导航与模板，卡死比例会把
   * 整类页面筛空（实测那样做中文只剩 2 条）。改为「最长句 + 离它最远的另一句」，
   * 仍然保证两段相距够远。
   */
  const byLength = [...sentences].sort((a, b) => b.text.length - a.text.length);
  const minGap = page.body.length * 0.3;
  let head = byLength[0];
  let tail: (typeof sentences)[number] | null = null;
  for (const candidate of byLength) {
    if (candidate.text === head.text) continue;
    if (Math.abs(candidate.at - head.at) >= minGap) {
      tail = candidate;
      break;
    }
  }
  if (!tail) return null;
  if (head.at > tail.at) [head, tail] = [tail, head];
  const spanA = head.text.slice(0, 70).trim();
  const spanB = tail.text.slice(0, 70).trim();
  const query = `${spanA} ${spanB}`;
  if (literalPages(index, query).length !== 0) return null;
  if (!isAndUnique(index, idx, termsOf(query))) return null;
  return {
    query,
    terms: termsOf(query),
    literalUnreachable: true,
    note: '正文首段 + 末段',
  };
}

const NEAR_MISS_SUFFIXES = ['download', 'tutorial', 'pdf', '2024', '下载', '教程'];

function makeNearMiss(page: RealPage, index: Index): Candidate | null {
  const subject = titleSubject(page.title);
  if (norm(subject).length < 8) return null;
  for (const suffix of NEAR_MISS_SUFFIXES) {
    const query = `${subject} ${suffix}`;
    if (literalPages(index, query).length !== 0) continue;
    const terms = termsOf(query);
    if (terms.length < 2) continue;
    if (andHits(index, terms) !== 0) continue;
    return {
      query,
      terms,
      literalUnreachable: true,
      note: `标题 + 语料中不存在的限定词「${suffix}」`,
    };
  }
  return null;
}

function main(): void {
  const pages = loadPages();
  const index = buildIndex(pages);
  const calibration = loadCalibrationQueries();
  const picked: HardQuery[] = [];
  const stats: Record<string, { eligible: number; kept: number; dropped: Record<string, number> }> =
    {};
  const dropped = {
    overlapWithCalibration: 0,
    duplicate: 0,
  };
  const seen = new Set<string>();

  for (const variant of VARIANTS) {
    const perVariant = { eligible: 0, kept: 0, dropped: {} as Record<string, number> };
    for (const idx of sampleIndices(pages.length, LIMIT * 3)) {
      if (perVariant.kept >= LIMIT) break;
      const page = pages[idx];
      const candidate =
        variant === 'hardBodyGap'
          ? makeBodyGap(page, index, idx)
          : variant === 'hardTitleGap'
            ? makeTitleGap(page, index, idx)
            : variant === 'hardSpanPair'
              ? makeSpanPair(page, index, idx)
              : makeNearMiss(page, index);
      if (!candidate) continue;
      perVariant.eligible += 1;
      const key = norm(candidate.query);
      if (calibration.has(key)) {
        dropped.overlapWithCalibration += 1;
        continue;
      }
      if (seen.has(key)) {
        dropped.duplicate += 1;
        continue;
      }
      seen.add(key);
      perVariant.kept += 1;
      picked.push({
        query: candidate.query,
        expectedUrl: variant === 'hardNearMiss' ? null : page.url,
        variant,
        ambiguous: false,
        subset: `${variant}.${page.lang}`,
        literalUnreachable: candidate.literalUnreachable,
        derivedFrom: candidate.note,
        host: hostOf(page.url),
      });
    }
    stats[variant] = perVariant;
  }

  writeFileSync(OUT_PATH, `${picked.map((q) => JSON.stringify(q)).join('\n')}\n`, 'utf8');
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        limitPerVariant: LIMIT,
        total: picked.length,
        variants: stats,
        dropped,
        constraints: [
          'ground truth 天然成立：查询逐字来自目标页',
          '词面 AND 唯一：全语料只有目标页同时包含查询的全部词',
          '与 queries.real.jsonl / queries.addressbar.jsonl 零重叠',
        ],
        note:
          'hardSpanPair / hardTitleGap 整串在语料里字面不可达（literalUnreachable=true），' +
          '只能靠跨块或语义通道命中；hardNearMiss 的正确答案是空结果。',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`[hard] 写出 ${picked.length} 条 → ${OUT_PATH}`);
  for (const variant of VARIANTS) {
    console.log(`  ${variant}: ${stats[variant].kept} 条`);
  }
  console.log(`  丢弃：与标定集重叠 ${dropped.overlapWithCalibration} / 重复 ${dropped.duplicate}`);
}

main();
