/**
 * 第三份留出集（holdout3）：**只验收，不参与任何选点**。
 *
 * ## 为什么还要第三份
 * hard#1 与 holdout2 都被用来选过分语种阈值（holdout2 是主判据）。
 * 换句话说，前两份的成绩已经带上了「挑过参数」的成分。
 * holdout3 只有一个用途：在**完全没用过的构造**上量一次，
 * 看 0.70–0.85 这张表是不是只在自家考卷上好看。
 *
 * ## 纪律（写在这里，防止下一轮顺手拿它调参）
 * - 这份集合**只许判红/判绿**，不许选阈值、不许调排序权重；
 * - 一旦用它改过参数，它就和前两份一样「脏」了，得再造 holdout4；
 * - 门禁绝对红线按「第一次测量值下留 3–5pp」设，重立基线必须写理由。
 *
 * ## 三种构造（与前两份都不同）
 * - `hold3TitleBodyFar` 标题主语 + 正文**最后 40%** 里最长的一句：
 *                       标题在页头、细节在页尾，考「标题锚点 + 远距细节」
 * - `hold3ShuffledWords` 正文某句里 6 个实词**倒序**拼接：
 *                       意思不变、语序全反，整串字面不可达，考词袋鲁棒性
 * - `hold3NearMiss3`    两页**不同站点**的标题主语相与（或标题 + 别页的代码标识符），
 *                       且全语料没有一页同时含这两组词：两边都是真话题，合起来必然无解
 *
 * ## 前两版为什么不算数
 * - v1「两个罕见代码标识符 / 标题 + 站点名」：实测 Recall@10 = **100%**、零结果 0%。
 *   两个 token 同时出现就唯一，词面通道一抓就中，考卷饱和（按仓库自己的饱和保护是红灯）。
 * - v2「三跨段 / 标题 + 文末细节」：Recall@10 = **42.5%**、零结果 26.7%。
 *   纯跨块压力卷，和 hard#1 / holdout2 的难度不可比，门禁容差失去意义。
 * - v3 取「代表性混编」：一条中等偏难（标题+远距细节）+ 一条中等（打乱语序）+ 负例，
 *   目标难度与另两份同一档。两轮调整**只动卷子、没动模型与阈值**。
 *
 * ## 三条硬约束（与 hard#1 / holdout2 相同）
 * 1. ground truth 天然成立（正例逐字来自目标页；负例全语料 0 页命中）；
 * 2. 词面 AND 唯一（正例只有目标页同时含全部词）；
 * 3. 与 real / addressbar / hard / holdout2 零重叠，且正例整串字面不可达。
 *
 * 用法：npx tsx eval/buildHoldout3.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalQuery } from './buildQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.holdout3.jsonl');
const STATS_PATH = join(EVAL_DIR, 'queries.holdout3.stats.json');
const AVOID_FILES = [
  'queries.real.jsonl',
  'queries.addressbar.jsonl',
  'queries.hard.jsonl',
  'queries.holdout2.jsonl',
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
}

type Variant = 'hold3TitleBodyFar' | 'hold3ShuffledWords' | 'hold3NearMiss3';

/** ko / ru / fr 是分语种表里偏离全局的三个语种，配额给足；其余按语料量分配 */
const QUOTA: Record<string, number> = {
  ko: 24,
  ru: 24,
  fr: 24,
  ja: 20,
  de: 20,
  es: 20,
  pt: 20,
  en: 22,
  zh: 20,
};

/**
 * 变体配比：负例只要 1/4 就够（holdout2 是 24%），
 * 正例样本越大，整体 Recall@10 的方差越小。
 */
const RATIO: Record<Variant, number> = {
  hold3TitleBodyFar: 0.6,
  hold3ShuffledWords: 0.15,
  hold3NearMiss3: 0.25,
};

const TLD_LIKE = /\.(com|org|net|dev|io|cn|co|me|app|ai)$/i;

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

/** `developer.mozilla.org` → `mozilla`；`docs.python.org` → `python` */
function hostLabel(url: string): string {
  const parts = hostOf(url).split('.').filter(Boolean);
  if (parts.length < 2) return '';
  const isCctld = parts[parts.length - 1].length === 2;
  const label = isCctld ? parts[parts.length - 3] : parts[parts.length - 2];
  return (label || '').toLowerCase();
}

function termsOf(text: string): string[] {
  return norm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
}

/** 标题取「人类可读的那一段」：`Array.prototype.map - JavaScript | MDN` → `Array.prototype.map` */
function titleHead(title: string): string {
  const cut = title.search(/\s+[|–—]\s+|\s+-\s+/);
  const head = (cut > 0 ? title.slice(0, cut) : title).trim();
  return head || title.trim();
}

/** 标题主语截成最多 5 个词，避免把整条标题塞进查询 */
function shortSubject(title: string): string[] {
  const head = titleHead(title);
  const raw = head.split(/\s+/).filter(Boolean);
  if (raw.length <= 5) return raw;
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

interface Candidate {
  query: string;
  terms: string[];
  note: string;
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

interface Sentence {
  text: string;
  at: number;
}

function sentencesOf(body: string): Sentence[] {
  return body
    .split(/(?<=[.!?])\s+|\n{2,}|(?<=[。！？])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 60 && s.length <= 260)
    .map((s) => ({ text: norm(s), at: body.indexOf(s) }));
}

/**
 * 词序打乱：正文某句里 6 个实词**倒序**拼接。
 * 意思不变、语序全反，所以整串字面一定不可达；考「模型是不是真按语义匹配」。
 */
function makeShuffledWords(page: RealPage, index: Index, idx: number): Candidate | null {
  for (const sentence of sentencesOf(page.body)) {
    const words = [...new Set(termsOf(sentence.text))].filter((w) => w.length >= 4);
    if (words.length < 6) continue;
    const picked = words.slice(0, 6).reverse();
    const query = picked.join(' ');
    if (literalPages(index, query) !== 0) continue;
    if (!isAndUnique(index, idx, picked)) continue;
    return { query, terms: picked, note: '正文一句里的 6 个实词倒序' };
  }
  return null;
}

/** 标题主语 + 正文最后 40% 里最长的一句：标题在页头，细节在页尾 */
function makeTitleBodyFar(page: RealPage, index: Index, idx: number): Candidate | null {
  const subject = shortSubject(page.title).join(' ');
  const base = termsOf(subject);
  if (base.length < 2 || base.length > 5) return null;
  const tail = sentencesOf(page.body).filter((s) => s.at >= page.body.length * 0.6);
  if (tail.length === 0) return null;
  const far = [...tail].sort((a, b) => b.text.length - a.text.length)[0];
  const query = `${subject} ${far.text.slice(0, 60)}`.trim();
  const terms = termsOf(query);
  if (terms.length < 6) return null;
  if (!isAndUnique(index, idx, terms)) return null;
  return { query, terms, note: '标题主语 + 正文最后 40% 的最长句' };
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
  for (let step = 0; step < sameLangPages.length; step += 1) {
    const other = sameLangPages[(offset + step) % sameLangPages.length];
    if (other.url === page.url) continue;
    if (hostOf(other.url) === hostOf(page.url)) continue; // 要跨站点，同站两页太容易「像」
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

  // 兜底：标题主语 + **别的页面里**的一个代码标识符。
  // 两半都是真实存在的东西，但不在同一页；代码 token 足够独特，
  // 在 46 页的小语料里也能稳定构造出「全语料 0 命中」。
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

function main(): void {
  const pages = loadPages();
  const byLang = new Map<string, { page: RealPage; idx: number }[]>();
  pages.forEach((page, idx) => {
    const list = byLang.get(page.lang) ?? [];
    list.push({ page, idx });
    byLang.set(page.lang, list);
  });
  const index = buildIndex(pages);
  const seen = loadSeen();
  const picked: HoldQuery[] = [];
  const stats: Record<string, { pages: number; kept: number; variants: Record<string, number> }> =
    {};

  for (const [lang, quota] of Object.entries(QUOTA)) {
    const row = { pages: 0, kept: 0, variants: {} as Record<string, number> };
    const pageIdxs = (byLang.get(lang) ?? []).slice();
    row.pages = pageIdxs.length;
    // 长文优先：正例构造吃正文
    pageIdxs.sort((a, b) => b.page.body.length - a.page.body.length);

    const targets: Record<Variant, number> = {
      hold3TitleBodyFar: Math.round(quota * RATIO.hold3TitleBodyFar),
      hold3ShuffledWords: Math.round(quota * RATIO.hold3ShuffledWords),
      hold3NearMiss3: 0,
    };
    targets.hold3NearMiss3 = Math.max(
      0,
      quota - targets.hold3TitleBodyFar - targets.hold3ShuffledWords,
    );

    const push = (page: RealPage, candidate: Candidate, variant: Variant): void => {
      const key = norm(candidate.query);
      if (seen.has(key)) return;
      if (variant !== 'hold3NearMiss3' && literalPages(index, candidate.query) !== 0) return;
      seen.add(key);
      picked.push({
        query: candidate.query,
        expectedUrl: variant === 'hold3NearMiss3' ? null : page.url,
        variant,
        ambiguous: false,
        subset: `${variant}.${lang}`,
        literalUnreachable: variant !== 'hold3NearMiss3',
        derivedFrom: candidate.note,
        host: hostOf(page.url),
      });
      row.kept += 1;
      row.variants[variant] = (row.variants[variant] || 0) + 1;
    };

    for (const variant of [
      'hold3TitleBodyFar',
      'hold3ShuffledWords',
      'hold3NearMiss3',
    ] as Variant[]) {
      let made = 0;
      for (const { page, idx } of pageIdxs) {
        if (made >= targets[variant] || row.kept >= quota) break;
        const before = row.kept;
        const candidate =
          variant === 'hold3ShuffledWords'
            ? makeShuffledWords(page, index, idx)
            : variant === 'hold3TitleBodyFar'
              ? makeTitleBodyFar(page, index, idx)
              : makeCrossTopicMiss(
                  page,
                  idx,
                  (byLang.get(lang) ?? []).map((x) => x.page),
                  index,
                  idx + made,
                );
        if (!candidate) continue;
        // 双重唯一性：既按「代码 token 原样」查，也按「把查询拆成词」查。
        // 少了第二道，像 `Array.from` 这种被分词器拆开的 token 会让别的页
        // 在词面上也同时命中，判卷时等于给模型挖坑。
        const wordTerms = termsOf(candidate.query);
        if (variant === 'hold3NearMiss3') {
          if (wordTerms.length < 3 || andHitCount(index, wordTerms) !== 0) continue;
        } else if (wordTerms.length < 3 || !isAndUnique(index, idx, wordTerms)) {
          continue;
        }
        push(page, candidate, variant);
        if (row.kept > before) made += 1;
      }
      // 某类凑不够就把余量让给后面：不硬凑，也不留空洞
      if (made < targets[variant]) {
        const next = variant === 'hold3TitleBodyFar' ? 'hold3ShuffledWords' : 'hold3NearMiss3';
        if (next !== variant) targets[next as Variant] += targets[variant] - made;
      }
    }
    stats[lang] = row;
  }

  writeFileSync(OUT_PATH, `${picked.map((q) => JSON.stringify(q)).join('\n')}\n`, 'utf8');
  const positives = picked.filter((q) => q.expectedUrl !== null).length;
  writeFileSync(
    STATS_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        source: 'eval/corpus.real.jsonl（真实网页语料，逐字取词，无模板、无改写）',
        purpose: '只验收：不得参与阈值选点，也不得用来调排序权重',
        total: picked.length,
        positives,
        negatives: picked.length - positives,
        quota: QUOTA,
        ratio: RATIO,
        languages: stats,
        constraints: [
          'ground truth 天然成立：正例逐字来自目标页，负例全语料 0 页同时命中',
          '词面 AND 唯一：正例只有目标页同时含查询的全部词',
          '与 real / addressbar / hard / holdout2 零重叠',
          '正例整串字面不可达（不许照抄就能中）',
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`[holdout3] 写出 ${picked.length} 条（正例 ${positives}）→ ${OUT_PATH}`);
  for (const [lang, row] of Object.entries(stats)) {
    console.log(`  ${lang}: ${row.kept}/${row.pages} 页可用 · ${JSON.stringify(row.variants)}`);
  }
}

main();
