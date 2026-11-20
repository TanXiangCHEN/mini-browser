/**
 * 语料自洽性指标。
 *
 * 这些指标只依赖语料与查询集本身，不看检索结果，用于回答：
 * - 标题是否真的唯一、区分信息是否靠前；
 * - sameContent 组内同语言正文是否逐字一致；
 * - 每条查询在镜像折叠后是否唯一命中 1 页；
 * - 为了达到唯一性平均多敲了几个字符。
 */
import { CORPUS_VERSION, type CorpusPage } from "./buildCorpus";
import { createCorpusMatcher, normalizeForMatch, type EvalQuery } from "./buildQueries";
import { acceptableUrlsFor, buildSiblingGroups } from "./acceptable";

export interface CorpusQuality {
  version: string;
  /** 原始页数（含镜像与归档） */
  rawPages: number;
  /** 镜像 + 归档折叠后的独立检索目标数 */
  canonicalPages: number;
  mirrorPages: number;
  archivePages: number;
  /** 即使 query 命中多页，也不会被当成「可接受答案」的条数（应为 0） */
  acceptableApplied: number;
  titleUniqueness: {
    /** 最短唯一前缀长度的中位数（按字符计） */
    median: number;
    p90: number;
    max: number;
    /** 折叠后仍有完全相同标题的页数 */
    exactDuplicatePages: number;
  };
  /** 标题互为前后缀的孪生组数量（应为 0） */
  prefixTwinGroups: number;
  sameContent: {
    /** sameContent 分组总数 */
    groups: number;
    /** 组内存在同语言多页的分组数（镜像/重复语言版本） */
    sameLangGroups: number;
    /** 其中正文逐字一致的分组数 */
    consistentGroups: number;
    /** 一致比例，应为 1 */
    consistentRatio: number;
    /** 同一分组跨语言版本是否互声明 hreflang */
    crossLangGroups: number;
    crossLangHreflangOk: number;
  };
  queryCandidates: {
    positives: number;
    /** 候选数 = 1 的条数（应等于 positives） */
    one: number;
    /** 候选数 ≥2 的条数 */
    more: number;
    /** 候选数 = 0 的条数 */
    zero: number;
    /** 唯一命中页不是 expectedUrl 的条数 */
    wrongPage: number;
  };
  /** 每个变体为达到唯一性额外延长的字符数统计 */
  extraChars: Record<string, { n: number; avgExtraChars: number; maxExtraChars: number }>;
}

function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i += 1;
  return i;
}

/** 镜像折叠后的标题唯一性（v2 起全语料标题应唯一） */
function titleStats(canonical: readonly CorpusPage[]): CorpusQuality["titleUniqueness"] {
  const titles = canonical.map((p) => normalizeForMatch(p.title));
  const lengths: number[] = [];
  let exactDuplicatePages = 0;

  for (let i = 0; i < titles.length; i += 1) {
    let best = 0;
    let identical = false;
    for (let j = 0; j < titles.length; j += 1) {
      if (i === j) continue;
      const c = commonPrefixLen(titles[i], titles[j]);
      if (c === titles[i].length && c === titles[j].length) identical = true;
      if (c > best) best = c;
    }
    if (identical) {
      exactDuplicatePages += 1;
      continue;
    }
    lengths.push(best + 1);
  }

  lengths.sort((a, b) => a - b);
  return {
    median: median(lengths),
    p90: percentile(lengths, 0.9),
    max: lengths.length === 0 ? 0 : lengths[lengths.length - 1],
    exactDuplicatePages,
  };
}

/** sameContent 组内同语言正文是否逐字一致；跨语言版本是否互声明 hreflang */
function sameContentStats(pages: readonly CorpusPage[]): CorpusQuality["sameContent"] {
  const groups = new Map<string, CorpusPage[]>();
  for (const page of pages) {
    if (!page.sameContent) continue;
    const list = groups.get(page.sameContent) ?? [];
    list.push(page);
    groups.set(page.sameContent, list);
  }

  let sameLangGroups = 0;
  let consistentGroups = 0;
  let crossLangGroups = 0;
  let crossLangHreflangOk = 0;

  for (const members of groups.values()) {
    const byLang = new Map<"en" | "zh", CorpusPage[]>();
    for (const page of members) {
      const list = byLang.get(page.lang) ?? [];
      list.push(page);
      byLang.set(page.lang, list);
    }

    for (const list of byLang.values()) {
      if (list.length < 2) continue;
      sameLangGroups += 1;
      const first = list[0].body;
      if (list.every((p) => p.body === first)) consistentGroups += 1;
    }

    if (byLang.size >= 2) {
      crossLangGroups += 1;
      const en = byLang.get("en")?.[0];
      const zh = byLang.get("zh")?.[0];
      const enOk = !!en && en.hreflang.some((h) => h.href === zh?.url);
      const zhOk = !!zh && zh.hreflang.some((h) => h.href === en?.url);
      if (enOk && zhOk) crossLangHreflangOk += 1;
    }
  }

  return {
    groups: groups.size,
    sameLangGroups,
    consistentGroups,
    consistentRatio: sameLangGroups === 0 ? 1 : consistentGroups / sameLangGroups,
    crossLangGroups,
    crossLangHreflangOk,
  };
}

function queryStats(
  pages: readonly CorpusPage[],
  queries: readonly EvalQuery[],
): CorpusQuality["queryCandidates"] {
  const matcher = createCorpusMatcher(pages);
  let positives = 0;
  let one = 0;
  let more = 0;
  let zero = 0;
  let wrongPage = 0;

  for (const q of queries) {
    if (q.expectedUrl === null) continue;
    positives += 1;
    // 新变体（typo / natural / mixedLang / stale）用 probe 判定唯一答案
    const urls = matcher.hitUrls(q.uniquenessProbe ?? q.query);
    if (urls.length === 0) zero += 1;
    else if (urls.length === 1) {
      one += 1;
      if (urls[0] !== q.expectedUrl) wrongPage += 1;
    } else more += 1;
  }

  return { positives, one, more, zero, wrongPage };
}

function extraStats(queries: readonly EvalQuery[]): CorpusQuality["extraChars"] {
  const acc = new Map<string, { n: number; sum: number; max: number }>();
  for (const q of queries) {
    if (q.expectedUrl === null) continue;
    const extra = q.extraChars ?? 0;
    const cur = acc.get(q.variant) ?? { n: 0, sum: 0, max: 0 };
    cur.n += 1;
    cur.sum += extra;
    cur.max = Math.max(cur.max, extra);
    acc.set(q.variant, cur);
  }
  const out: CorpusQuality["extraChars"] = {};
  for (const [variant, stat] of [...acc.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    out[variant] = {
      n: stat.n,
      avgExtraChars: stat.n === 0 ? 0 : stat.sum / stat.n,
      maxExtraChars: stat.max,
    };
  }
  return out;
}

export function measureCorpusQuality(
  pages: readonly CorpusPage[],
  queries: readonly EvalQuery[],
): CorpusQuality {
  // 独立检索目标：排除镜像别名与同主题旧版归档
  const canonical = pages.filter((p) => p.kind !== "mirror" && p.kind !== "archive");
  // 标题可区分性要连归档页一起检查（镜像标题本来就与规范页相同）
  const distinguishable = pages.filter((p) => p.kind !== "mirror");
  const groups = buildSiblingGroups(distinguishable);
  const prefixTwinGroups = new Set(groups.values()).size;

  // acceptableApplied：命中多页时，若多页都在同一标题兄弟组里，旧口径会把它当作可接受答案。
  // v3 要求每条查询仍有唯一答案，所以这里必须为 0。
  let acceptableApplied = 0;
  for (const q of queries) {
    if (q.expectedUrl === null) continue;
    const acceptable = acceptableUrlsFor(
      q.uniquenessProbe ?? q.query,
      q.expectedUrl,
      groups,
    );
    if (acceptable.length >= 2) acceptableApplied += 1;
  }

  return {
    version: CORPUS_VERSION,
    rawPages: pages.length,
    canonicalPages: canonical.length,
    mirrorPages: pages.length - canonical.length - pages.filter((p) => p.kind === "archive").length,
    archivePages: pages.filter((p) => p.kind === "archive").length,
    acceptableApplied,
    titleUniqueness: titleStats(distinguishable),
    prefixTwinGroups,
    sameContent: sameContentStats(pages),
    queryCandidates: queryStats(pages, queries),
    extraChars: extraStats(queries),
  };
}
