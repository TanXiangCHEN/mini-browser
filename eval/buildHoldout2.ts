/**
 * 第二份留出集（holdout2）：专门用来复核「换模型」这个决定。
 *
 * ## 为什么还要一份
 * `queries.hard.jsonl`（hard#1）是造出来回答「会不会变差」的，选阈值时已经看过它；
 * 再用它决定「换不换 bge」，等于把过拟合从标定集挪到留出集。
 * 而标定集上 bge 的表现是：整体 +4.04pp，但 **ko −11.4pp / ru −6.5pp / fr −2.2pp**。
 * 所以第二份卷子要专门回答两件事：
 *   1. 那三个语种的回退是「标定集特有」还是「模型本身的短板」；
 *   2. 在没见过的构造下，bge + 重标阈值是否仍然全面不劣于现模型。
 *
 * ## 与 hard#1 的区别（构造不同，不只是换页）
 * - `holdTailSpan`   取正文**后半段**的两句拼接：考长文的后段是否也被索引到
 *                    （hard#1 的 spanPair 取的是「最长句 + 最远句」，常落在前部）
 * - `holdShort`      只取 3–4 个长词：短查询，命中靠词面权重而不是语义覆盖
 * - `holdNearMiss2`  标题词 AND 命中唯一 + 一个全语料不存在的限定词 → 正确答案为空
 *
 * ## 语言配额
 * ko / ru / fr 各 30 条（标定集上回退的三个语种，各 46 页语料）；
 * 其余语种按语料量给 18–20 条。中文只给 20（zh 页大量是 zh-CN/zh-TW 同内容双页，
 * 「词面唯一」会整批淘汰，硬凑只会把噪声写进结论）。
 *
 * 三条硬约束与 hard#1 相同：ground truth 天然成立、词面 AND 唯一、
 * 与 `queries.real` / `queries.addressbar` / `queries.hard` 全部零重叠。
 *
 * 用法：npx tsx eval/buildHoldout2.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.holdout2.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.holdout2.stats.json');
const AVOID_FILES = ['queries.real.jsonl', 'queries.addressbar.jsonl', 'queries.hard.jsonl'];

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

type Variant = 'holdTailSpan' | 'holdShort' | 'holdNearMiss2';

/** ko/ru/fr 是标定集上回退的语种，优先补足 */
const QUOTA: Record<string, number> = {
  ko: 30,
  ru: 30,
  fr: 30,
  ja: 18,
  de: 18,
  es: 18,
  pt: 18,
  en: 20,
  zh: 20,
};

const VARIANTS: readonly Variant[] = ['holdTailSpan', 'holdShort', 'holdNearMiss2'];

/** 与 hard#1 不同的限定词：都不能在语料任何页里出现 */
const ABSENT_QUALIFIERS = ['changelog', 'benchmark', 'roadmap', 'playground', '2027', '离线包'];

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

function titleSubject(title: string): string {
  return title
    .replace(/\s*[|–—-]\s*(MDN|Mozilla|Python documentation|docs\.python\.org)[^|–—-]*$/i, '')
    .trim();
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

/** 目标页必须含全部词，且没有第二个页同时含全部词 */
function isAndUnique(index: Index, pageIdx: number, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  if (!terms.every((t) => index.haystacks[pageIdx].includes(t))) return false;
  for (let i = 0; i < index.haystacks.length; i += 1) {
    if (i === pageIdx) continue;
    if (terms.every((t) => index.haystacks[i].includes(t))) return false;
  }
  return true;
}

function andHitCount(index: Index, terms: readonly string[]): number {
  let n = 0;
  for (const h of index.haystacks) {
    if (terms.every((t) => h.includes(t))) n += 1;
  }
  return n;
}

function sentencesOf(body: string): { text: string; at: number }[] {
  return body
    .split(/(?<=[.!?])\s+|\n{2,}|(?<=[。！？])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 60 && s.length <= 260)
    .map((s) => ({ text: norm(s), at: body.indexOf(s) }));
}

interface Candidate {
  query: string;
  terms: string[];
  note: string;
}

/** 后半段两句拼接：考「长文后段有没有被索引」 */
function makeTailSpan(page: RealPage, index: Index, idx: number): Candidate | null {
  const all = sentencesOf(page.body);
  const tailStart = page.body.length * 0.4;
  const tail = all.filter((s) => s.at >= tailStart);
  if (tail.length < 2) return null;
  const sorted = [...tail].sort((a, b) => b.text.length - a.text.length);
  const head = sorted[0];
  let far: (typeof tail)[number] | null = null;
  for (const s of sorted) {
    if (s.text === head.text) continue;
    if (Math.abs(s.at - head.at) >= page.body.length * 0.2) {
      far = s;
      break;
    }
  }
  if (!far) return null;
  const query = `${head.text.slice(0, 60)} ${far.text.slice(0, 60)}`.trim();
  if (literalPages(index, query) !== 0) return null;
  const terms = termsOf(query);
  if (!isAndUnique(index, idx, terms)) return null;
  return { query, terms, note: '正文后半段两句拼接' };
}

/** 3–4 个长词：短查询，考词面权重 */
function makeShort(page: RealPage, index: Index, idx: number): Candidate | null {
  for (const s of sentencesOf(page.body)) {
    const words = [...new Set(termsOf(s.text))]
      .filter((w) => w.length >= 5)
      .sort((a, b) => b.length - a.length)
      .slice(0, 3);
    if (words.length < 3) continue;
    const query = words.join(' ');
    if (norm(query).length < 12) continue;
    if (literalPages(index, query) !== 0) continue;
    if (!isAndUnique(index, idx, words)) continue;
    return { query, terms: words, note: '正文里 3 个最长实词' };
  }
  return null;
}

/** 标题 AND 唯一 + 全语料不存在的限定词 → 正确答案必须为空 */
function makeNearMiss(page: RealPage, index: Index, idx: number): Candidate | null {
  const subject = titleSubject(page.title);
  const base = termsOf(subject);
  if (base.length < 2) return null;
  if (andHitCount(index, base) !== 1) return null;
  if (!base.every((t) => index.haystacks[idx].includes(t))) return null;
  for (const qualifier of ABSENT_QUALIFIERS) {
    const q = norm(`${subject} ${qualifier}`);
    if (index.haystacks.some((h) => h.includes(norm(qualifier)))) continue;
    const terms = [...base, norm(qualifier)];
    if (andHitCount(index, terms) !== 0) continue;
    return {
      query: `${subject} ${qualifier}`,
      terms,
      note: `标题 + 不存在的限定词「${qualifier}」`,
    };
  }
  return null;
}

function main(): void {
  const pages = loadPages();
  const index = buildIndex(pages);
  const seen = loadSeen();
  const picked: HoldQuery[] = [];
  const stats: Record<string, { pages: number; kept: number; variants: Record<string, number> }> =
    {};

  for (const [lang, quota] of Object.entries(QUOTA)) {
    const row = { pages: 0, kept: 0, variants: {} as Record<string, number> };
    const pageIdxs = pages
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.lang === lang)
      // 长文优先：短页凑不出「后半段两句」
      .sort((a, b) => b.p.body.length - a.p.body.length);
    row.pages = pageIdxs.length;

    let vi = 0;
    for (const { p, i } of pageIdxs) {
      if (row.kept >= quota) break;
      // 每页最多出 3 条，三种构造轮转
      for (let attempt = 0; attempt < VARIANTS.length && row.kept < quota; attempt += 1) {
        const variant = VARIANTS[(vi + attempt) % VARIANTS.length];
        const candidate =
          variant === 'holdTailSpan'
            ? makeTailSpan(p, index, i)
            : variant === 'holdShort'
              ? makeShort(p, index, i)
              : makeNearMiss(p, index, i);
        if (!candidate) continue;
        const key = norm(candidate.query);
        if (seen.has(key)) continue;
        seen.add(key);
        picked.push({
          query: candidate.query,
          expectedUrl: variant === 'holdNearMiss2' ? null : p.url,
          variant,
          ambiguous: false,
          subset: `${variant}.${lang}`,
          literalUnreachable: variant !== 'holdNearMiss2',
          derivedFrom: candidate.note,
          host: hostOf(p.url),
        });
        row.kept += 1;
        row.variants[variant] = (row.variants[variant] || 0) + 1;
      }
      vi += 1;
    }
    stats[lang] = row;
  }

  writeFileSync(OUT_PATH, `${picked.map((q) => JSON.stringify(q)).join('\n')}\n`, 'utf8');
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        purpose: '复核换模型：不得与 hard#1 / real / addressbar 重叠',
        total: picked.length,
        quota: QUOTA,
        languages: stats,
        constraints: [
          'ground truth 天然成立：查询逐字来自目标页',
          '词面 AND 唯一：全语料只有目标页同时包含查询的全部词',
          '与 queries.real / queries.addressbar / queries.hard 零重叠',
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`[holdout2] 写出 ${picked.length} 条 → ${OUT_PATH}`);
  for (const [lang, row] of Object.entries(stats)) {
    console.log(`  ${lang}: ${row.kept}/${row.pages} 页可用 · ${JSON.stringify(row.variants)}`);
  }
}

main();
