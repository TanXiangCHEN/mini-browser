/**
 * 第四份留出集（holdout4）：**只验收，不参与任何选点**。
 *
 * ## 为什么要第四份
 * 前三份都是「整篇匹配」时代的卷子：查询里的词大多落在标题或正文开头，
 * 引擎靠标题锚点 + 前几段就能蒙对。它们量不出「正文深处的细节」这一类。
 * holdout3 的 `hold3TitleBodyFar` 已经露出这个洞（56.5%、三分之一返空），
 * 但它是混编卷，这一档只占 115 条，且一半来自短页——短页的「页尾」
 * 本来就落在当前向量的可见窗口内，等于自带送分。
 *
 * holdout4 只做一件事：**把「深处细节」这一档单独做成能判分的主档**。
 * 它同时是 P1（标题单独成块 / 正文逐块挂向量）改动前后的对照尺。
 *
 * ## 纪律
 * 1. 这份集合**只许判红/判绿**。拿它调块长、调阈值、调排序权重，它就脏了；
 * 2. 改动前后的数字都要留档（baseline.holdout4.json 是「改动前」的账）；
 * 3. 与 holdout3 一样，跨卷比分没有意义，只看本卷自己的昨天和今天。
 *
 * ## 为什么「深处」取 1000 字
 * 现行文档向量是 `embed(title + body)`，而 `demo/embed.ts` 里
 * `MAX_CHARS = 1000`（先截断到 1000 字）且 `MAX_LENGTH = 128`（token 上限）。
 * 128 token 对中文约等于 128 字，比 1000 还狠。取偏移 ≥ 1000 字做「深处」，
 * 是各语种都成立的保守口径：这一段**必然**进不了当前文档向量，
 * 所以它的召回只能来自「块级向量 / 块级字面 / 语义外推」。
 *
 * ## 四档构造（与前三份都不同）
 * - `hold4DeepDetail` 标题主语 + 正文 1000 字之后最长句的前 60 字：
 *                     标题在页头、细节在深处，考「锚点 + 远距细节」
 * - `hold4DeepOnly`   只用正文 1000 字之后的细节词，6 个实词倒序、不含标题词：
 *                     考「用户只记得细节、不记得标题」（CJK 无空格分词，此档不出题）
 * - `hold4DeepPair`   两处相距 ≥ 2 块的深处片段拼接，不含标题词：
 *                     考「两个细节同时命中」，任何单块都装不下全部词
 * - `hold4NearMiss4`  两页（不同站点）标题主语相与，全语料 0 页命中
 *
 * ## 三条硬约束（与前三份相同）
 * 1. ground truth 天然成立：正例逐字来自目标页，负例全语料 0 页同时命中；
 * 2. 词面 AND 唯一：正例只有目标页同时含查询的全部词；
 * 3. 与 real / addressbar / hard / holdout2 / holdout3 零重叠，
 *    且正例整串字面不可达（照抄查询的整串，在语料里搜不到）。
 *
 * 用法：npx tsx eval/buildHoldout4.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunkBody } from '../src/recall/chunking';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.holdout4.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.holdout4.stats.json');
const AVOID_FILES = [
  'queries.real.jsonl',
  'queries.addressbar.jsonl',
  'queries.hard.jsonl',
  'queries.holdout2.jsonl',
  'queries.holdout3.jsonl',
];

/** 深处起点：偏移 ≥ 1000 字的内容进不了当前文档向量（MAX_CHARS / MAX_LENGTH 双重截断） */
const DEEP_OFFSET = 1000;
/** 太短的页没有「深处」可言，直接不参赛 */
const MIN_BODY = 1800;
/** 与生产索引同参数：判断「两处细节是否落在不同块」必须以真块边界为准 */
const CHUNK_MIN = 200;
const CHUNK_MAX = 300;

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

type Variant = 'hold4DeepDetail' | 'hold4DeepOnly' | 'hold4DeepPair' | 'hold4NearMiss4';

/**
 * 配额：pt / zh / de 上一卷各只有 15 条正例（46.7%），1 条就是 6.7pp，
 * 撑不住任何结论；这一卷把这三个语种抬到 26 / 34 / 26。
 * ja 的长页只有 16 篇，配额压到 20，不硬凑。
 */
const QUOTA: Record<string, number> = {
  zh: 34,
  en: 30,
  de: 26,
  pt: 26,
  ko: 26,
  ru: 26,
  fr: 26,
  es: 24,
  ja: 20,
};

/** 负例 1/5 够用：正例样本越大，Recall@10 的方差越小 */
const RATIO: Record<Variant, number> = {
  hold4DeepDetail: 0.45,
  hold4DeepOnly: 0.2,
  hold4DeepPair: 0.15,
  hold4NearMiss4: 0.2,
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

/** 中日文没有空格分词：termsOf 会把整句当成一个词，需要单独走片段路线 */
function isCjkHeavy(text: string): boolean {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return false;
  return letters.filter((ch) => HAN.test(ch)).length / letters.length >= 0.35;
}

/** 标题取「人类可读的那一段」：`Array.prototype.map - JavaScript | MDN` → `Array.prototype.map` */
function titleHead(title: string): string {
  const cut = title.search(/\s+[|–—]\s+|\s+-\s+/);
  const head = (cut > 0 ? title.slice(0, cut) : title).trim();
  return head || title.trim();
}

function shortSubject(title: string): string[] {
  const raw = titleHead(title).split(/\s+/).filter(Boolean);
  if (raw.length <= 5) return raw;
  // CJK 标题没有空格：按字截断，避免把整条标题塞进查询
  if (raw.length === 1 && raw[0].length > 18) return [raw[0].slice(0, 18)];
  return raw.slice(0, 5);
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
}

function loadSeen(): Set<string> {
  const seen = new Set<string>();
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
        const q = JSON.parse(line) as { query?: string };
        if (typeof q.query === 'string') seen.add(norm(q.query));
      } catch {
        /* 坏行忽略 */
      }
    }
  }
  return seen;
}

interface Index {
  haystacks: string[];
}

function buildIndex(pages: readonly RealPage[]): Index {
  return { haystacks: pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`)) };
}

/** 整串在语料里字面可达的页数（≥1 说明「照抄就能中」，正例不要） */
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

/** 正例：目标页必须含全部词，且全语料没有第二页同时含全部词 */
function isAndUnique(index: Index, pageIdx: number, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  if (!terms.every((t) => index.haystacks[pageIdx].includes(t))) return false;
  return andHitCount(index, terms) === 1;
}

interface Sentence {
  /** 原文（保留大小写与全角，供截取逐字片段） */
  raw: string;
  /** 归一化后（供词面判定） */
  text: string;
  /** 在正文中的起始偏移 */
  at: number;
  /** 落在第几块（按生产分块参数算出来的真块序号） */
  chunk: number;
}

/**
 * 句切分 + 块归属。
 * 块序号用 `chunkBody` 的真产物算，不自己猜：只有这样才能保证
 * 「两处细节确实落在不同块」，否则 DeepPair 会悄悄退化成单块查询。
 */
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

/** 查询里不许漏出标题词：否则「只记得细节」这一档会被标题白白带对 */
function avoidsTitle(page: RealPage, text: string): boolean {
  const title = titleTermsOf(page);
  const words = isCjkHeavy(text) ? [] : termsOf(text);
  if (words.length === 0) {
    // CJK：按字面判断标题主语是否成段出现在查询里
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

/** 标题主语 + 深处某句：标题在页头、细节在 1000 字之后。attempt 用来在同一页里换句取题 */
function makeDeepDetail(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
): Candidate | null {
  const subject = shortSubject(page.title).join(' ');
  if (termsOf(subject).length < 2 && !isCjkHeavy(subject)) return null;
  if (subject.length < 4) return null;
  const deep = deepSentences(page);
  if (deep.length === 0) return null;
  const ranked = [...deep].sort((a, b) => b.raw.length - a.raw.length);
  const far = ranked[attempt % ranked.length];
  const query = `${subject} ${far.raw.slice(0, 60)}`.trim();
  const terms = termsOf(query);
  if (terms.length < 3) return null;
  if (!isAndUnique(index, idx, terms)) return null;
  return { query, terms, note: `标题主语 + 正文第 ${far.at} 字处的长句` };
}

/**
 * 只要深处细节、不带标题：sentence 里 6 个实词倒序。
 * 倒序让整串字面不可达（照抄搜不到），词袋仍完整——考的是语义而非字面。
 */
function makeDeepOnly(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
): Candidate | null {
  if (isCjkHeavy(page.body)) return null; // CJK 无空格分词，改由 DeepPair 覆盖
  const deep = deepSentences(page);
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
    return { query, terms: picked, note: `正文第 ${sentence.at} 字处一句的 6 个实词倒序` };
  }
  return null;
}

/** CJK 的片段：从深处句子里取一段连续字面，保证逐字来自目标页 */
function cjkFragment(sentence: Sentence, len: number): string | null {
  const body = sentence.raw.replace(/\s+/g, '');
  if (body.length < len) return null;
  return body.slice(0, len);
}

/**
 * 两处相距 ≥ 2 块的深处片段拼接：任何单块都装不下全部词，
 * 块级字面通道必然落空，只能靠「两段各自能贴上」的语义召回。
 */
function makeDeepPair(
  page: RealPage,
  index: Index,
  idx: number,
  attempt: number,
): Candidate | null {
  const deep = deepSentences(page);
  if (deep.length < 2) return null;
  // 换 attempt 时从不同的起对位置开始，避免每次都在同一对句子上被拒
  const shift = attempt % deep.length;

  for (let i = 0; i < deep.length; i += 1) {
    for (let j = i + 1; j < deep.length; j += 1) {
      const a = deep[(i + shift) % deep.length];
      const b = deep[(j + shift) % deep.length];
      if (a === b) continue;
      if (Math.abs(a.chunk - b.chunk) < 2) continue;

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
      // 负例口径：两段必须都在目标页里、且全语料没有第二页同时含两段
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

/**
 * 跨站点、跨主题负例：两页标题主语相与，全语料 0 页同时命中。
 * 唯一性必须打在全局索引上——只在同语种里查等于放水。
 */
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
  // 第一优先：跨站点标题主语相与（语料里站点很少，命中就最干净）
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

  // 第二优先：同站点、不同页的两个标题主语相与（两半都是真话题，合起来全语料无解）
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

  // 兜底：标题主语 + **别的页面里**的代码标识符（hold3 的老路子，语料小也能稳定出题）
  for (let step = 0; step < sameLangPages.length; step += 1) {
    const other = sameLangPages[(offset + step) % sameLangPages.length];
    if (other.url === page.url) continue;
    const token = codeTokens(other.body).find((t) => t.length >= 10);
    if (!token) continue;
    const terms = [...base, norm(token)];
    if (terms.length < 3 || terms.length > 8) continue;
    if (andHitCount(index, terms) !== 0) continue;
    return {
      query: `${shortSubject(page.title).join(' ')} ${token}`,
      terms,
      note: `跨页负例：${hostOf(page.url)} 的标题 + ${hostOf(other.url)} 的代码标识符`,
    };
  }
  return null;
}

/**
 * 代码标识符。三种形态，都要求整词边界：
 * - 点分：`Array.from` / `os.path.join`
 * - 下划线：`os_path_join`
 * - 小驼峰：`getElementById`
 * 排除长得像域名的（`svelte.dev`），那不是代码。
 */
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

  for (const [lang, quota] of Object.entries(QUOTA)) {
    const all = byLang.get(lang) ?? [];
    const pool = all.filter((x) => x.page.body.length >= MIN_BODY);
    const row = {
      pages: all.length,
      longPages: pool.length,
      kept: 0,
      variants: {} as Record<string, number>,
    };
    stats[lang] = row;
    if (pool.length === 0) {
      console.warn(`[holdout4] ${lang} 没有 ≥${MIN_BODY} 字的长页，跳过`);
      continue;
    }

    const order = pool.slice().sort((a, b) => b.page.body.length - a.page.body.length);
    const sameLangPages = all.map((x) => x.page);
    const targets: Record<Variant, number> = {
      hold4DeepDetail: Math.round(quota * RATIO.hold4DeepDetail),
      hold4DeepOnly: Math.round(quota * RATIO.hold4DeepOnly),
      hold4DeepPair: Math.round(quota * RATIO.hold4DeepPair),
      hold4NearMiss4: 0,
    };
    targets.hold4NearMiss4 = Math.max(
      0,
      quota - targets.hold4DeepDetail - targets.hold4DeepOnly - targets.hold4DeepPair,
    );

    const push = (page: RealPage, candidate: Candidate, variant: Variant): boolean => {
      const key = norm(candidate.query);
      if (key === '' || seen.has(key)) return false;
      if (variant !== 'hold4NearMiss4' && literalPages(index, candidate.query) !== 0) return false;
      seen.add(key);
      picked.push({
        query: candidate.query,
        expectedUrl: variant === 'hold4NearMiss4' ? null : page.url,
        variant,
        ambiguous: false,
        subset: `${variant}.${lang}`,
        literalUnreachable: variant !== 'hold4NearMiss4',
        derivedFrom: candidate.note,
        host: hostOf(page.url),
      });
      row.kept += 1;
      row.variants[variant] = (row.variants[variant] || 0) + 1;
      return true;
    };

    for (const variant of [
      'hold4DeepDetail',
      'hold4DeepOnly',
      'hold4DeepPair',
      'hold4NearMiss4',
    ] as Variant[]) {
      let made = 0;
      let rounds = 0;
      // 同一页可以被不同变体复用，但同一句只能用一次（换深度就换句）
      const maxRounds = order.length * 6;
      while (made < targets[variant] && row.kept < quota && rounds < maxRounds) {
        const slot = rounds % order.length;
        const attempt = Math.floor(rounds / order.length);
        const { page, idx } = order[slot];
        rounds += 1;
        const candidate =
          variant === 'hold4DeepDetail'
            ? makeDeepDetail(page, index, idx, attempt)
            : variant === 'hold4DeepOnly'
              ? makeDeepOnly(page, index, idx, attempt)
              : variant === 'hold4DeepPair'
                ? makeDeepPair(page, index, idx, attempt)
                : makeCrossTopicMiss(page, idx, sameLangPages, index, idx + made + attempt);
        if (!candidate) continue;
        const sentenceKey = `${page.url}#${candidate.note}`;
        if (usedSentence.has(sentenceKey)) continue;
        // 第二道唯一性：把查询按词拆开再查一遍，挡住分词器造成的假唯一
        const wordTerms = termsOf(candidate.query);
        const ok =
          variant === 'hold4NearMiss4'
            ? wordTerms.length >= 3 && andHitCount(index, wordTerms) === 0
            : wordTerms.length >= 3 && isAndUnique(index, idx, wordTerms);
        if (!ok) continue;
        if (push(page, candidate, variant)) {
          usedSentence.add(sentenceKey);
          made += 1;
        }
      }
      if (made < targets[variant]) {
        // 凑不够就让给下一档：不硬凑，也不留空洞
        const orderOfVariants: Variant[] = [
          'hold4DeepDetail',
          'hold4DeepOnly',
          'hold4DeepPair',
          'hold4NearMiss4',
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
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        purpose: '只验收：不得参与阈值选点，也不得用来调排序权重；它是 P1 改动前后的对照尺',
        total: picked.length,
        positives,
        negatives: picked.length - positives,
        byVariant,
        quota: QUOTA,
        ratio: RATIO,
        deepOffset: DEEP_OFFSET,
        minBody: MIN_BODY,
        chunkParams: { min: CHUNK_MIN, max: CHUNK_MAX },
        languages: stats,
        constraints: [
          'ground truth 天然成立：正例逐字来自目标页，负例全语料 0 页同时命中',
          '词面 AND 唯一：正例只有目标页同时含查询的全部词',
          '与 real / addressbar / hard / holdout2 / holdout3 零重叠',
          '正例整串字面不可达（不许照抄就能中）',
          `深处口径：正文偏移 ≥ ${DEEP_OFFSET} 字（当前文档向量必然看不到）`,
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`[holdout4] 写出 ${picked.length} 条（正例 ${positives}）→ ${OUT_PATH}`);
  for (const [variant, row] of Object.entries(byVariant)) {
    console.log(`  ${variant}: ${row.total} 条（正例 ${row.positives}）`);
  }
  for (const [lang, row] of Object.entries(stats)) {
    console.log(
      `  ${lang}: ${row.kept}/${row.longPages} 长页可用（共 ${row.pages} 页） · ${JSON.stringify(row.variants)}`,
    );
  }
}

main();
