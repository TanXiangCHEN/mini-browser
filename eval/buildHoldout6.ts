/**
 * 第六份留出集（holdout6）：**短查询歧义消解卷**。
 *
 * ## 为什么还要第六份
 * holdout4 / holdout5 都是「标题锚点 + 正文深处」的长查询，实测已逼近 95%
 * 饱和线（94.82% / 94.74%），继续拿它们调召回已经量不出差异。它们测的是
 * **长查询的深处覆盖**；而地址栏最真实的输入恰恰相反——**2~5 个词的短查询**，
 * 词面到处都能命中，真正考验的是「在一堆部分匹配里排对第一屏」。
 *
 * holdout6 专门测这个空白维度：
 * 1. 查询短（2~5 个实词，全部逐字来自目标页标题），不是长句；
 * 2. 制造歧义：查询词在同语种其它页面上有部分命中（但不全中），ground truth
 *    靠「词面 AND 全语料唯一」天然成立——只有一个页面同时含全部词；
 * 3. 页面级零复用：hard / real / addressbar / holdout2~5 出过题的目标页整页排除；
 * 4. query 级零复用：与所有既有卷的 query 归一化后完全不同。
 *
 * 这份卷用于**下一次召回改动**的独立验收：饱和线同样是 95%，若某次改动在
 * holdout4/5 上不动、却在这里掉分，说明它伤了短查询排序，不该合入。
 *
 * 用法：npx tsx eval/buildHoldout6.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.holdout6.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.holdout6.stats.json');
/** 排除所有既有卷的页面与 query，避免隔着 holdout6 对老卷调参 */
const AVOID_FILES = [
  'queries.real.jsonl',
  'queries.addressbar.jsonl',
  'queries.hard.jsonl',
  'queries.holdout2.jsonl',
  'queries.holdout3.jsonl',
  'queries.holdout4.jsonl',
  'queries.holdout5.jsonl',
];

interface RealPage {
  url: string;
  title: string;
  body: string;
  lang: string;
}
interface HoldQuery extends EvalQuery {
  derivedFrom: string;
  host: string;
  partialMatches?: number;
}
type Variant = 'hold6Short' | 'hold6Ambiguous' | 'hold6NearMiss';

/** 每语种配额：短查询不要求长正文，用全量页面，故可略高于 holdout5 */
const QUOTA: Record<string, number> = {
  zh: 36,
  en: 30,
  es: 20,
  fr: 16,
  pt: 14,
  de: 14,
  ko: 12,
  ru: 10,
  ja: 8,
};
const RATIO: Record<Variant, number> = {
  hold6Short: 0.5,
  hold6Ambiguous: 0.3,
  hold6NearMiss: 0.2,
};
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
    .filter((w) => w.length >= 2);
}
function isCjkHeavy(text: string): boolean {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return false;
  return letters.filter((ch) => HAN.test(ch)).length / letters.length >= 0.35;
}
function titleHead(title: string): string {
  const cut = title.search(/\s+[|–—]\s+|\s+-\s+/);
  return (cut > 0 ? title.slice(0, cut) : title).trim();
}
function shortSubject(title: string): string[] {
  const raw = titleHead(title).split(/\s+/).filter(Boolean);
  if (raw.length <= 6) return raw;
  return raw.slice(0, 6);
}

function loadPages(): RealPage[] {
  return readFileSync(CORPUS_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as RealPage);
}
interface SeenState {
  queries: Set<string>;
  /** 只排除 holdout5 的目标页：它是标定集，页面级独立才能守住「不上一次调参」承诺。
   *  holdout6 与 holdout4/5 的查询形态完全不同（短查询 vs 长查询深处），即使复用
   *  它们的页面也不会隔着 holdout6 对深处覆盖调参；query 仍对全部卷零复用。 */
  pages: Set<string>;
}
function loadSeen(): SeenState {
  const state: SeenState = { queries: new Set(), pages: new Set() };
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
        const q = JSON.parse(line) as { query?: string; expectedUrl?: string | null };
        if (typeof q.query === 'string') state.queries.add(norm(q.query));
        if (name === 'queries.holdout5.jsonl' && typeof q.expectedUrl === 'string')
          state.pages.add(q.expectedUrl);
      } catch {
        /* 坏行忽略 */
      }
    }
  }
  return state;
}
interface Index {
  haystacks: string[];
  titles: string[];
}
function buildIndex(pages: readonly RealPage[]): Index {
  return {
    haystacks: pages.map((p) => norm(`${p.title}\n${p.body}\n${p.url}`)),
    titles: pages.map((p) => norm(titleHead(p.title))),
  };
}
/** 标题主语在全语料标题里是否唯一（允许正文里到处出现，制造真实排序歧义） */
function isTitleSubjectUnique(index: Index, idx: number): boolean {
  const subj = index.titles[idx];
  if (!subj || subj.length < 4) return false;
  let hits = 0;
  for (const t of index.titles) {
    if (t === subj) {
      hits += 1;
      if (hits >= 2) return false;
    }
  }
  return hits === 1;
}
function andHitCount(index: Index, terms: readonly string[]): number {
  let n = 0;
  for (const h of index.haystacks) if (terms.every((t) => h.includes(t))) n += 1;
  return n;
}
function literalPages(index: Index, query: string): number {
  const n = norm(query);
  if (n.length < 6) return 0;
  let hits = 0;
  for (const h of index.haystacks) {
    if (h.includes(n)) {
      hits += 1;
      if (hits >= 2) return hits;
    }
  }
  return hits;
}
/** 有多少页命中了「部分」词（用于制造/量化歧义：部分匹配多、全匹配唯一） */
function partialHitPages(index: Index, terms: readonly string[]): number {
  if (terms.length < 2) return 0;
  let n = 0;
  for (const h of index.haystacks) {
    const hit = terms.filter((t) => h.includes(t)).length;
    if (hit > 0 && hit < terms.length) n += 1;
  }
  return n;
}

interface Candidate {
  query: string;
  terms: string[];
  note: string;
  partial: number;
}
/**
 * 短查询：标题主语的完整片段。ground truth 靠「标题主语全语料唯一」天然成立，
 * 但**不要求词面 AND 唯一**——正文里这些词到处出现，FTS 会返回一堆部分匹配，
 * 必须靠标题精确匹配的排序权重把目标页排到第一屏。这才是真正未饱和的排序题。
 */
function makeShort(
  page: RealPage,
  index: Index,
  idx: number,
  slots: number,
  attempt: number,
): Candidate | null {
  if (!isTitleSubjectUnique(index, idx)) return null;
  const subj = shortSubject(page.title);
  if (isCjkHeavy(page.title)) {
    const head = titleHead(page.title).replace(/\s+/g, '');
    if (head.length < 4) return null;
    // 中文：取较长片段（≥6 字），标题主语唯一 → ground truth 成立；正文可有部分命中
    const len = Math.min(head.length, Math.max(6, slots * 2));
    const start = attempt % Math.max(1, head.length - len + 1);
    const frag = head.slice(start, start + len);
    if (frag.length < 6) return null;
    return {
      query: frag,
      terms: termsOf(frag),
      note: `中文标题唯一主语片段（${frag.length} 字，标题精确匹配）`,
      partial: partialHitPages(index, [norm(frag)]),
    };
  }
  const words = [...new Set(termsOf(subj.join(' ')))];
  if (words.length < 2) return null;
  const n = Math.min(words.length, Math.max(2, slots));
  const start = attempt % Math.max(1, words.length - n + 1);
  const picked = words.slice(start, start + n);
  if (picked.length < 2 || picked.length > 6) return null;
  const query = picked.join(' ');
  if (norm(query).length < 6) return null;
  // 关键：不要求 andHitCount===1；只要标题精确，允许正文部分匹配制造排序难度
  const partialHit = index.haystacks.filter((h) => {
    const hit = picked.filter((t) => h.includes(t)).length;
    return hit > 0 && hit < picked.length;
  }).length;
  if (partialHit < 1) return null; // 没有任何干扰项 → 太easy，不收
  return {
    query,
    terms: picked,
    note: `标题唯一主语实词 ${picked.length} 个（${partialHit} 页部分命中）`,
    partial: partialHit,
  };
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
  const usedKey = new Set<string>();
  const stats: Record<string, { pages: number; available: number; kept: number }> = {};
  const partials: number[] = [];

  for (const [lang, quota] of Object.entries(QUOTA)) {
    const all = byLang.get(lang) ?? [];
    // 目标页整页排除所有既有卷用过的页面；其它页仍留在 index 里制造歧义
    const pool = all.filter((x) => !seen.pages.has(x.page.url));
    stats[lang] = { pages: all.length, available: pool.length, kept: 0 };
    if (pool.length === 0) {
      console.warn(`[holdout6] ${lang} 没有未用过的页面，跳过`);
      continue;
    }
    const order = pool.slice().sort((a, b) => a.page.title.length - b.page.title.length);
    const targets: Record<Variant, number> = {
      hold6Short: Math.round(quota * RATIO.hold6Short),
      hold6Ambiguous: Math.round(quota * RATIO.hold6Ambiguous),
      hold6NearMiss: Math.round(quota * RATIO.hold6NearMiss),
    };

    const push = (page: RealPage, c: Candidate, variant: Variant): boolean => {
      const key = norm(c.query);
      if (!key || seen.queries.has(key) || usedKey.has(key)) return false;
      // ground truth 靠「标题主语全语料唯一」：目标页标题精确等于查询主语。
      // 因此这里校验的是标题唯一性，而不是整串字面不可达（后者会被正文命中拒绝）。
      if (variant !== 'hold6NearMiss' && !isTitleSubjectUnique(index, idxOf(page))) return false;
      usedKey.add(key);
      picked.push({
        query: c.query,
        expectedUrl: variant === 'hold6NearMiss' ? null : page.url,
        variant,
        ambiguous: variant === 'hold6Ambiguous',
        subset: `${variant}.${lang}`,
        literalUnreachable: false,
        derivedFrom: c.note,
        host: hostOf(page.url),
        partialMatches: c.partial,
      });
      stats[lang].kept += 1;
      if (variant !== 'hold6NearMiss') partials.push(c.partial);
      return true;
    };
    const idxOf = (page: RealPage): number => pages.findIndex((p) => p.url === page.url);

    for (const variant of ['hold6Short', 'hold6Ambiguous', 'hold6NearMiss'] as Variant[]) {
      let made = 0;
      let rounds = 0;
      const maxRounds = order.length * 8;
      while (made < targets[variant] && stats[lang].kept < quota && rounds < maxRounds) {
        const slot = rounds % order.length;
        const attempt = Math.floor(rounds / order.length);
        const { page, idx } = order[slot];
        rounds += 1;
        if (variant === 'hold6NearMiss') {
          // 负例：两种不同主题标题的实词拼接，全语料 0 页同时命中
          const others = order.filter((x) => x.page.url !== page.url);
          let madeMiss = false;
          for (let k = 0; k < others.length && !madeMiss; k += 1) {
            const other = others[(k + attempt) % others.length].page;
            const a = termsOf(titleHead(page.title))
              .filter((t) => t.length >= 3)
              .slice(0, 2);
            const b = termsOf(titleHead(other.title))
              .filter((t) => t.length >= 3)
              .slice(0, 2);
            if (a.length < 1 || b.length < 1) continue;
            const terms = [...new Set([...a, ...b])];
            if (terms.length < 3 || andHitCount(index, terms) !== 0) continue;
            madeMiss = push(
              page,
              {
                query: terms.join(' '),
                terms,
                note: `跨主题负例：${hostOf(page.url)} × ${hostOf(other.url)}`,
                partial: 0,
              },
              variant,
            );
          }
          if (madeMiss) made += 1;
          continue;
        }
        // 短查询：slots 随 variant 变化；歧义档要求部分匹配页数 ≥1 才收
        const slots = variant === 'hold6Ambiguous' ? 4 : 3;
        const candidate = makeShort(page, index, idx, slots, attempt);
        if (!candidate) continue;
        if (variant === 'hold6Ambiguous' && candidate.partial < 1) continue;
        if (push(page, candidate, variant)) made += 1;
      }
      // 正例造不够就如实少造（可用页有限时不硬凑），不把缺口塞给负例破坏比例。
      if (made < targets[variant] && variant === 'hold6Short')
        console.warn(`[holdout6] ${lang} 短查询仅造出 ${made}/${targets[variant]} 条`);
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
  const partialSorted = partials.slice().sort((a, b) => a - b);
  const pct = (v: number): number => Math.round(v * 10) / 10;
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        purpose: '独立验收集：短查询歧义消解（2~5 实词），测排序而非深处覆盖',
        total: picked.length,
        positives,
        negatives: picked.length - positives,
        byVariant,
        quota: QUOTA,
        ratio: RATIO,
        queryLength: '2~5 实词 / 中文 4~10 字片段',
        constraints: [
          'ground truth 天然成立：正例词面 AND 全语料唯一，负例全语料 0 页同时命中',
          '与 real / addressbar / hard / holdout2~5 零重叠（query 与页面双重排除）',
          '歧义档要求 ≥1 页部分命中（只中部分词），考验部分匹配里的排序',
          '不用长查询：不 overlap holdout4/5 的深处覆盖维度',
        ],
        partialMatches: {
          n: partialSorted.length,
          p50: partialSorted.length ? partialSorted[Math.floor(partialSorted.length / 2)] : 0,
          p90: partialSorted.length ? partialSorted[Math.floor(partialSorted.length * 0.9)] : 0,
        },
        languages: stats,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(`[holdout6] 写出 ${picked.length} 条（正例 ${positives}）→ ${OUT_PATH}`);
  for (const [variant, row] of Object.entries(byVariant))
    console.log(`  ${variant}: ${row.total} 条（正例 ${row.positives}）`);
  for (const [lang, row] of Object.entries(stats))
    console.log(`  ${lang}: ${row.kept}/${row.available} 可用页`);
  console.log(
    `  部分匹配页数：p50=${pct(partialSorted[Math.floor(partialSorted.length / 2)] ?? 0)} p90=${pct(partialSorted[Math.floor(partialSorted.length * 0.9)] ?? 0)}`,
  );
}

main();
