/**
 * 第五份留出集（holdout5）：**标定集**，用来选「每篇挂多少个块向量」。
 *
 * ## 为什么还要第五份
 * holdout4 是冻结的验收卷，已经不能再拿它选点。可「16 块够不够」这个问题
 * 必须有卷子回答：holdout4 在 16 块下深处档 82.6%、24 块在 hard 上误召回超标，
 * 两边都只是半张脸。holdout5 的任务就是把「块覆盖数」这件事量出来：
 * 同一套代码、只改 `MAX_CHUNK_VECS_PER_DOC`，看深处档怎么变。
 *
 * ## 与 holdout4 的区别（防污染）
 * 1. 页面更长：MIN_BODY 3000（holdout4 是 1800），深处取偏移 ≥ 2500（holdout4 是 1000）；
 * 2. 句子不同：按 attempt 轮换深处句子，不取「最长句」；holdout4 已用过的
 *    `url#偏移` 直接跳过；
 * 3. 块参数用**当前生产值 120 字**（holdout4 造卷时还是 200–300），
 *    否则「第 16 块之后」这个判断与线上不是同一把尺子；
 * 4. **页面级零复用**：holdout4 出过题的目标页整页排除。
 *    标定集如果复用验收页，调块数时会把 holdout4 的页面特征一起带进来，
 *    等于隔着 holdout5 对 holdout4 调参；长页不够就少出题，不降门槛。
 *
 * ## 纪律
 * - 这份卷子**可以**参与选点（它是标定集），但选完必须回到 hard#1 + holdout2 复核；
 * - holdout3 / holdout4 仍然只判红绿；
 * - baseline.holdout5.json 是「P1 改动前」的账，只在 main 上生成一次。
 *
 * 用法：npx tsx eval/buildHoldout5.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunkBody } from '../src/recall/chunking';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.holdout5.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.holdout5.stats.json');
const HOLDOUT4_PATH = join(EVAL_DIR, 'queries.holdout4.jsonl');
const AVOID_FILES = [
  'queries.real.jsonl',
  'queries.addressbar.jsonl',
  'queries.hard.jsonl',
  'queries.holdout2.jsonl',
  'queries.holdout3.jsonl',
  'queries.holdout4.jsonl',
];

/** 深处起点：比 holdout4 更靠后，确保「16 块均匀采样」与「24/32 块」有区分度 */
const DEEP_OFFSET = 2500;
/** 长页门槛：太短的页 16 块就覆盖完了，量不出块数差异 */
const MIN_BODY = 3000;
/** 与线上一致的分块参数（120 字） */
const CHUNK_MIN = 120;
const CHUNK_MAX = 120;

interface RealPage {
  url: string;
  title: string;
  body: string;
  lang: string;
}

interface HoldQuery extends EvalQuery {
  derivedFrom: string;
  host: string;
}

type Variant =
  | 'hold5DeepAnchor'
  | 'hold5DeepRecall'
  | 'hold5DeepPair5'
  | 'hold5NearMiss5';

/** 配额按「≥3000 字长页」的实际数量定：长页少的语种不硬凑 */
const QUOTA: Record<string, number> = {
  zh: 40,
  en: 34,
  es: 24,
  fr: 20,
  pt: 18,
  de: 16,
  ko: 16,
  ru: 12,
  ja: 10,
};

const RATIO: Record<Variant, number> = {
  hold5DeepAnchor: 0.45,
  hold5DeepRecall: 0.2,
  hold5DeepPair5: 0.15,
  hold5NearMiss5: 0.2,
};

const TLD_LIKE = /\.(com|org|net|dev|io|cn|co|me|app|ai)$/i;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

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

function termsOf(text: string): string[] {
  return norm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
}

function isCjkHeavy(text: string): boolean {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return false;
  return letters.filter((ch) => HAN.test(ch)).length / letters.length >= 0.35;
}

function titleHead(title: string): string {
  const cut = title.search(/\s+[|–—]\s+|\s+-\s+/);
  const head = (cut > 0 ? title.slice(0, cut) : title).trim();
  return head || title.trim();
}

function shortSubject(title: string): string[] {
  const raw = titleHead(title).split(/\s+/).filter(Boolean);
  if (raw.length <= 5) return raw;
  if (raw.length === 1 && raw[0].length > 18) return [raw[0].slice(0, 18)];
  return raw.slice(0, 5);
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
}

interface SeenState {
  queries: Set<string>;
  /** holdout4 已经用过的 `url#偏移`，同一句不再出题 */
  sentences: Set<string>;
  /** holdout4 已出过题的页面 */
  pages: Set<string>;
}

function loadSeen(): SeenState {
  const state: SeenState = { queries: new Set(), sentences: new Set(), pages: new Set() };
  for (const name of AVOID_FILES) {
    let raw = '';
    try {
      raw = readFileSync(join(EVAL_DIR, name), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const q = JSON.parse(line) as {
          query?: string;
          expectedUrl?: string | null;
          derivedFrom?: string;
        };
        if (typeof q.query === 'string') state.queries.add(norm(q.query));
        if (name === 'queries.holdout4.jsonl' && typeof q.expectedUrl === 'string') {
          state.pages.add(q.expectedUrl);
          const m = (q.derivedFrom ?? '').match(/第 (\d+) 字/);
          if (m) state.sentences.add(`${q.expectedUrl}#${m[1]}`);
        }
      } catch {
        /* 坏行忽略 */
      }
    }
  }
  return state;
}

interface Index {
  haystacks: string[];
}

function buildIndex(pages: readonly RealPage[]): Index {
  return { haystacks: pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`)) };
}

function literalPages(index: Index, query: string): number {
  const n = norm(query);
  if (n.length < 8) return 0;
  let hits = 0;
  for (const h of index.haystacks) {
    if (h.includes(n)) {
      hits += 1;
      if (hits >= 2) return hits;
    }
  }
  return hits;
}

function andHitCount(index: Index, terms: readonly string[]): number {
  let n = 0;
  for (const h of index.haystacks) {
    if (terms.every((t) => h.includes(t))) n += 1;
  }
  return n;
}

function isAndUnique(index: Index, pageIdx: number, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  if (!terms.every((t) => index.haystacks[pageIdx].includes(t))) return false;
  return andHitCount(index, terms) === 1;
}

interface Sentence {
  raw: string;
  text: string;
  at: number;
  chunk: number;
}

function sentencesOf(body: string): Sentence[] {
  const chunks = chunkBody(body, { min: CHUNK_MIN, max: CHUNK_MAX });
  const chunkOf = (at: number): number => {
    for (let i = 0; i < chunks.length; i += 1) {
      if (at >= chunks[i].start && at < chunks[i].end) return i;
    }
    return -1;
  };
  const out: Sentence[] = [];
  for (const m of body.matchAll(/[^。！？!?\n]+[。！？!?]?/gu)) {
    const raw0 = m[0];
    const raw = raw0.trim();
    if (raw.length < 40 || raw.length > 300) continue;
    const start = (m.index ?? 0) + (raw0.length - raw0.trimStart().length);
    out.push({ raw, text: norm(raw), at: start, chunk: chunkOf(start) });
  }
  return out;
}

function deepSentences(page: RealPage): Sentence[] {
  return sentencesOf(page.body).filter((s) => s.at >= DEEP_OFFSET && s.chunk >= 0);
}

function titleTermsOf(page: RealPage): Set<string> {
  return new Set(termsOf(shortSubject(page.title).join(' ')));
}

function avoidsTitle(page: RealPage, text: string): boolean {
  const title = titleTermsOf(page);
  const words = isCjkHeavy(text) ? [] : termsOf(text);
  if (words.length === 0) {
    const subject = shortSubject(page.title).join('');
    if (subject.length >= 4) return !text.includes(subject.slice(0, 4));
    return true;
  }
  return words.every((w) => !title.has(w));
}

interface Candidate {
  query: string;
  terms: string[];
  note: string;
}

/** 主档：标题主语 + 深处句子。句子按 attempt 轮换，不取最长句（holdout4 的口径） */
function makeDeepAnchor(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
  seen: SeenState,
): Candidate | null {
  const subject = shortSubject(page.title).join(' ');
  /**
   * 德语/俄语常见单词标题（如「Datenbanknormalisierung」）只有一个实词；
   * 只要它加深处句子后仍满足「词面 AND 全语料唯一」，就可以出题。
   * 这里不再要求标题至少两个词，避免 de/ru 整档没有 anchor。
   */
  if (termsOf(subject).length < 1 && !isCjkHeavy(subject)) return null;
  if (subject.length < 4) return null;
  const deep = deepSentences(page).filter((s) => !seen.sentences.has(`${page.url}#${s.at}`));
  if (deep.length === 0) return null;
  // 从深处中段开始轮换：既避开 holdout4 的「最长句」，又保证句子够深
  const start = Math.floor(deep.length * 0.35);
  const far = deep[(start + attempt * 3) % deep.length];
  const query = `${subject} ${far.raw.slice(0, 60)}`.trim();
  const terms = termsOf(query);
  if (terms.length < 3) return null;
  if (!isAndUnique(index, idx, terms)) return null;
  return {
    query,
    terms,
    note: `标题主语 + 正文第 ${far.at} 字处（块 ${far.chunk}）`,
  };
}

/** 只深处细节：6 个实词倒序，整串字面不可达 */
function makeDeepRecall(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
  seen: SeenState,
): Candidate | null {
  if (isCjkHeavy(page.body)) return null;
  const deep = deepSentences(page).filter((s) => !seen.sentences.has(`${page.url}#${s.at}`));
  const n = deep.length;
  for (let step = 0; step < n; step += 1) {
    const sentence = deep[(attempt + step) % n];
    const words = [...new Set(termsOf(sentence.text))].filter((w) => w.length >= 4);
    if (words.length < 6) continue;
    const picked = words.slice(0, 6).reverse();
    const query = picked.join(' ');
    if (!avoidsTitle(page, query)) continue;
    if (literalPages(index, query) !== 0) continue;
    if (!isAndUnique(index, idx, picked)) continue;
    return { query, terms: picked, note: `正文第 ${sentence.at} 字（块 ${sentence.chunk}）的实词倒序` };
  }
  return null;
}

function cjkFragment(sentence: Sentence, len: number): string | null {
  const body = sentence.raw.replace(/\s+/g, '');
  if (body.length < len) return null;
  return body.slice(0, len);
}

/** 两处相距 ≥ 2 块的深处片段 */
function makeDeepPair(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
  seen: SeenState,
): Candidate | null {
  const deep = deepSentences(page);
  if (deep.length < 2) return null;
  const shift = attempt % deep.length;
  for (let i = 0; i < deep.length; i += 1) {
    for (let j = i + 1; j < deep.length; j += 1) {
      const a = deep[(i + shift) % deep.length];
      const b = deep[(j + shift) % deep.length];
      if (a === b) continue;
      if (Math.abs(a.chunk - b.chunk) < 2) continue;
      if (seen.sentences.has(`${page.url}#${a.at}`) || seen.sentences.has(`${page.url}#${b.at}`)) {
        continue;
      }
      let fragA: string;
      let fragB: string;
      let terms: string[];
      if (isCjkHeavy(page.body)) {
        const fa = cjkFragment(a, 18);
        const fb = cjkFragment(b, 18);
        if (!fa || !fb) continue;
        fragA = fa;
        fragB = fb;
        terms = [norm(fa), norm(fb)];
      } else {
        const ta = [...new Set(termsOf(a.text))].filter((w) => w.length >= 4).slice(0, 3);
        const tb = [...new Set(termsOf(b.text))].filter((w) => w.length >= 4).slice(0, 3);
        if (ta.length < 3 || tb.length < 3) continue;
        fragA = ta.join(' ');
        fragB = tb.join(' ');
        terms = [...ta, ...tb];
      }
      const query = `${fragA} ${fragB}`.trim();
      if (query.length < 20 || query.length > 200) continue;
      if (!avoidsTitle(page, query)) continue;
      if (literalPages(index, query) !== 0) continue;
      if (!isAndUnique(index, idx, terms)) continue;
      return {
        query,
        terms,
        note: `正文第 ${a.at} 字（块 ${a.chunk}）与第 ${b.at} 字（块 ${b.chunk}）两处细节`,
      };
    }
  }
  return null;
}

function makeCrossTopicMiss(
  page: RealPage,
  idx: number,
  sameLangPages: readonly RealPage[],
  index: Index,
  offset: number,
): Candidate | null {
  const base = termsOf(shortSubject(page.title).join(' '));
  if (base.length < 2 || base.length > 5) return null;
  if (!base.every((t) => index.haystacks[idx].includes(t))) return null;
  for (let step = 0; step < sameLangPages.length; step += 1) {
    const other = sameLangPages[(offset + step) % sameLangPages.length];
    if (other.url === page.url) continue;
    if (hostOf(other.url) === hostOf(page.url)) continue;
    const otherTerms = termsOf(shortSubject(other.title).join(' '));
    if (otherTerms.length < 2 || otherTerms.length > 5) continue;
    const terms = [...new Set([...base, ...otherTerms])];
    if (terms.length < 4 || terms.length > 9) continue;
    if (andHitCount(index, terms) !== 0) continue;
    return {
      query: `${shortSubject(page.title).join(' ')} ${shortSubject(other.title).join(' ')}`,
      terms,
      note: `跨站点负例：${hostOf(page.url)} × ${hostOf(other.url)}`,
    };
  }
  for (let step = 0; step < sameLangPages.length; step += 1) {
    const other = sameLangPages[(offset + step) % sameLangPages.length];
    if (other.url === page.url) continue;
    const otherTerms = termsOf(shortSubject(other.title).join(' '));
    if (otherTerms.length < 2 || otherTerms.length > 5) continue;
    const terms = [...new Set([...base, ...otherTerms])];
    if (terms.length < 4 || terms.length > 9) continue;
    if (andHitCount(index, terms) !== 0) continue;
    return {
      query: `${shortSubject(page.title).join(' ')} ${shortSubject(other.title).join(' ')}`,
      terms,
      note: `跨页负例：${page.url} 的标题 + ${other.url} 的标题`,
    };
  }
  return null;
}

function codeTokens(body: string): string[] {
  const patterns = [
    /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){1,3}\b/g,
    /\b[a-z][a-z0-9]*(?:_[a-z0-9]+){1,3}\b/g,
    /\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+){1,3}\b/g,
  ];
  const out: string[] = [];
  for (const re of patterns) {
    for (const m of body.matchAll(re)) {
      const token = m[0];
      if (token.length < 6 || token.length > 40) continue;
      if (TLD_LIKE.test(token)) continue;
      if (/^\d/.test(token)) continue;
      if (out.includes(token)) continue;
      out.push(token);
    }
  }
  return out;
}

function main(): void {
  const pages = loadPages();
  const index = buildIndex(pages);
  const seen = loadSeen();
  const byLang = new Map<string, { page: RealPage; idx: number }[]>();
  pages.forEach((page, idx) => {
    const list = byLang.get(page.lang) ?? [];
    list.push({ page, idx });
    byLang.set(page.lang, list);
  });

  const picked: HoldQuery[] = [];
  const usedSentence = new Set<string>();
  const stats: Record<
    string,
    { pages: number; longPages: number; kept: number; variants: Record<string, number> }
  > = {};
  /** 句块位置分布：用来确认「深处」没有被 16 块均匀采样一口吞掉 */
  const chunkPositions: Array<{ chunk: number; total: number }> = [];

  for (const [lang, quota] of Object.entries(QUOTA)) {
    const all = byLang.get(lang) ?? [];
    const longPages = all.filter((x) => x.page.body.length >= MIN_BODY);
    const pool = longPages.filter((x) => !seen.pages.has(x.page.url));
    const row = {
      pages: all.length,
      longPages: longPages.length,
      excludedHoldout4: longPages.length - pool.length,
      available: pool.length,
      kept: 0,
      variants: {} as Record<string, number>,
    };
    stats[lang] = row;
    if (pool.length === 0) {
      console.warn(`[holdout5] ${lang} 没有未被 holdout4 用过的 ≥${MIN_BODY} 字长页，跳过`);
      continue;
    }

    // holdout4 用过的目标页已在 pool 里整页排除；其余按长度降序
    const order = pool.slice().sort((a, b) => b.page.body.length - a.page.body.length);
    const sameLangPages = all.map((x) => x.page);
    const targets: Record<Variant, number> = {
      hold5DeepAnchor: Math.round(quota * RATIO.hold5DeepAnchor),
      hold5DeepRecall: Math.round(quota * RATIO.hold5DeepRecall),
      hold5DeepPair5: Math.round(quota * RATIO.hold5DeepPair5),
      hold5NearMiss5: 0,
    };
    targets.hold5NearMiss5 = Math.max(
      0,
      quota - targets.hold5DeepAnchor - targets.hold5DeepRecall - targets.hold5DeepPair5,
    );

    const push = (page: RealPage, candidate: Candidate, variant: Variant): boolean => {
      const key = norm(candidate.query);
      if (key === '' || seen.queries.has(key)) return false;
      if (variant !== 'hold5NearMiss5' && literalPages(index, candidate.query) !== 0) return false;
      seen.queries.add(key);
      picked.push({
        query: candidate.query,
        expectedUrl: variant === 'hold5NearMiss5' ? null : page.url,
        variant,
        ambiguous: false,
        subset: `${variant}.${lang}`,
        literalUnreachable: variant !== 'hold5NearMiss5',
        derivedFrom: candidate.note,
        host: hostOf(page.url),
      });
      row.kept += 1;
      row.variants[variant] = (row.variants[variant] || 0) + 1;
      const m = candidate.note.match(/块 (\d+)/);
      if (m && variant !== 'hold5NearMiss5') {
        const total = Math.max(
          1,
          chunkBody(page.body, { min: CHUNK_MIN, max: CHUNK_MAX }).length,
        );
        chunkPositions.push({ chunk: Number(m[1]), total });
      }
      return true;
    };

    for (const variant of [
      'hold5DeepAnchor',
      'hold5DeepRecall',
      'hold5DeepPair5',
      'hold5NearMiss5',
    ] as Variant[]) {
      let made = 0;
      let rounds = 0;
      const maxRounds = order.length * 6;
      while (made < targets[variant] && row.kept < quota && rounds < maxRounds) {
        const slot = rounds % order.length;
        const attempt = Math.floor(rounds / order.length);
        const { page, idx } = order[slot];
        rounds += 1;
        const candidate =
          variant === 'hold5DeepAnchor'
            ? makeDeepAnchor(page, index, idx, attempt, seen)
            : variant === 'hold5DeepRecall'
              ? makeDeepRecall(page, index, idx, attempt, seen)
              : variant === 'hold5DeepPair5'
                ? makeDeepPair(page, index, idx, attempt, seen)
                : makeCrossTopicMiss(page, idx, sameLangPages, index, idx + made + attempt);
        if (!candidate) continue;
        const sentenceKey = `${page.url}#${candidate.note}`;
        if (usedSentence.has(sentenceKey)) continue;
        const wordTerms = termsOf(candidate.query);
        const ok =
          variant === 'hold5NearMiss5'
            ? wordTerms.length >= 3 && andHitCount(index, wordTerms) === 0
            : wordTerms.length >= 3 && isAndUnique(index, idx, wordTerms);
        if (!ok) continue;
        if (push(page, candidate, variant)) {
          usedSentence.add(sentenceKey);
          made += 1;
        }
      }
      if (made < targets[variant]) {
        const orderOfVariants: Variant[] = [
          'hold5DeepAnchor',
          'hold5DeepRecall',
          'hold5DeepPair5',
          'hold5NearMiss5',
        ];
        const at = orderOfVariants.indexOf(variant);
        const next = orderOfVariants[at + 1];
        if (next) targets[next] += targets[variant] - made;
      }
    }
  }

  writeFileSync(OUT_PATH, `${picked.map((q) => JSON.stringify(q)).join('\n')}\n`, 'utf8');
  const positives = picked.filter((q) => q.expectedUrl !== null).length;
  const byVariant: Record<string, { total: number; positives: number }> = {};
  for (const q of picked) {
    const row = byVariant[q.variant] ?? { total: 0, positives: 0 };
    row.total += 1;
    if (q.expectedUrl !== null) row.positives += 1;
    byVariant[q.variant] = row;
  }
  const posSorted = chunkPositions
    .map((p) => p.chunk / p.total)
    .sort((a, b) => a - b);
  const pct = (v: number): number => Math.round(v * 1000) / 10;
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        purpose: '标定集：用来选「每篇块向量数」，选完必须在 hard#1 + holdout2 复核',
        total: picked.length,
        positives,
        negatives: picked.length - positives,
        byVariant,
        quota: QUOTA,
        ratio: RATIO,
        deepOffset: DEEP_OFFSET,
        minBody: MIN_BODY,
        chunkParams: { min: CHUNK_MIN, max: CHUNK_MAX },
        chunkPosition: {
          n: posSorted.length,
          p50: posSorted.length ? pct(posSorted[Math.floor(posSorted.length / 2)]) : 0,
          p90: posSorted.length ? pct(posSorted[Math.floor(posSorted.length * 0.9)]) : 0,
        },
        languages: stats,
        constraints: [
          'ground truth 天然成立：正例逐字来自目标页，负例全语料 0 页同时命中',
          '词面 AND 唯一：正例只有目标页同时含查询的全部词',
          '与 real / addressbar / hard / holdout2 / holdout3 / holdout4 零重叠',
          '正例整串字面不可达（不许照抄就能中）',
          `深处口径：正文偏移 ≥ ${DEEP_OFFSET} 字；块参数 ${CHUNK_MIN} 字`,
          'holdout4 已用过的 url#偏移 直接跳过，避免同一句重复出题',
          'holdout4 出过题的目标页整页排除：页面级零复用',
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`[holdout5] 写出 ${picked.length} 条（正例 ${positives}）→ ${OUT_PATH}`);
  for (const [variant, row] of Object.entries(byVariant)) {
    console.log(`  ${variant}: ${row.total} 条（正例 ${row.positives}）`);
  }
  for (const [lang, row] of Object.entries(stats)) {
    console.log(
      `  ${lang}: ${row.kept}/${row.longPages} 长页可用（共 ${row.pages} 页） · ${JSON.stringify(row.variants)}`,
    );
  }
  console.log(
    `  句块位置（块序号/总块数）：p50=${pct(posSorted[Math.floor(posSorted.length / 2)] ?? 0)}% p90=${pct(posSorted[Math.floor(posSorted.length * 0.9)] ?? 0)}%`,
  );
}

main();
