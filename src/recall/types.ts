import type { FilterCriteria } from "./filters";

export type RecallSource = "hot" | "trie" | "fts" | "vec";

export interface MatchRange {
  field: "title" | "url" | "body";
  start: number;
  end: number;
}

export interface RecallCandidate {
  id: string;
  source: RecallSource;
  url: string;
  title: string;
  score: number;
  matchRanges?: MatchRange[];
  /**
   * 该候选所属内容还有多少个别名没有被展开返回。
   * 落盘索引的别名展开结果始终赋值为数字（不足上限时为 0），
   * 其他通道可以不带这个字段。
   */
  moreAliases?: number;
  /**
   * 命中方式：字面命中为 "literal"；拼音列命中为 "pinyin"；
   * 正文分块命中为 "chunk"（匹配质量低于标题字面、高于纯向量）。
   * 未标记视为普通字面命中。
   */
  matchKind?: "literal" | "pinyin" | "chunk";
  /**
   * 同一内容的跨语言版本组（由 hreflang / html lang 关联得到的正文之外信号）。
   * 不同语言的正文各自独立存储，这里只用于把检索结果归组与展示其它语言版本。
   */
  contentGroup?: string;
  /** 该内容还有哪些语言版本：每个其它语言给一个代表 URL（正文不合并） */
  langAlternates?: Array<{ lang: string; url: string }>;
}

export interface RecallSearchContext {
  signal: AbortSignal;
  limit: number;
  /** 查询语言；拼音召回只在 zh 下开启（undefined 视为 zh，保持旧调用方兼容） */
  locale?: string;
  /** 元数据过滤条件（P0-1）；只有支持过滤的通道（store fts/vec）会执行 */
  filter?: FilterCriteria;
}

export interface RecallChannel {
  readonly name: RecallSource;
  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]>;
}

export interface RecallResult {
  candidates: RecallCandidate[];
  /** 每个通道实际耗时 ms（被丢弃的通道记为预算值） */
  timings: Record<string, number>;
  /** 超时或被中止的通道名 */
  dropped: string[];
}

/** 同一 canonical url 的归一键（大小写/默认端口/哈希差异会被归一） */
export function canonicalUrl(raw: string): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (s === "") return "";
  try {
    const u = new URL(s);
    u.hash = "";
    return u.toString();
  } catch {
    return s;
  }
}

function mergeMatchRanges(
  a: MatchRange[] | undefined,
  b: MatchRange[] | undefined,
): MatchRange[] | undefined {
  if (!a && !b) return undefined;
  const out: MatchRange[] = [];
  const seen = new Set<string>();
  for (const r of [...(a ?? []), ...(b ?? [])]) {
    const key = `${r.field}:${r.start}:${r.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ field: r.field, start: r.start, end: r.end });
  }
  out.sort((x, y) => {
    if (x.field !== y.field) return x.field < y.field ? -1 : 1;
    if (x.start !== y.start) return x.start - y.start;
    return x.end - y.end;
  });
  return out;
}

/**
 * 跨通道去重：同一 canonical url 只保留最高分，合并 matchRanges；
 * 命中方式优先级更高的候选优先保留（即使分数更低）。
 * 最终按 (score desc, url asc, id asc) 稳定排序。
 */
export function dedupeAndSort(
  candidates: readonly RecallCandidate[],
): RecallCandidate[] {
  const byUrl = new Map<string, RecallCandidate>();
  for (const c of candidates) {
    const key = canonicalUrl(c.url);
    const prev = byUrl.get(key);
    if (!prev) {
      byUrl.set(key, {
        ...c,
        matchRanges: c.matchRanges
          ? mergeMatchRanges(undefined, c.matchRanges)
          : undefined,
      });
      continue;
    }
    const ranges = mergeMatchRanges(prev.matchRanges, c.matchRanges);
    const prevKind = prev.matchKind;
    const nextKind = c.matchKind;
    let winner: RecallCandidate;
    if (prevKind === "literal" && nextKind === "pinyin") {
      // 原有规则：同一 URL 同时有字面命中与拼音命中时，保留字面命中
      winner = prev;
    } else if (nextKind === "literal" && prevKind === "pinyin") {
      winner = c;
    } else if (prevKind === "chunk" && nextKind !== "chunk") {
      // 分块命中不压过字面 / 拼音；但优先于未标记的纯向量候选
      winner = nextKind === undefined ? prev : c;
    } else if (nextKind === "chunk" && prevKind !== "chunk") {
      winner = prevKind === undefined ? c : prev;
    } else {
      winner = c.score > prev.score ? c : prev;
    }
    byUrl.set(key, {
      ...winner,
      matchRanges: ranges,
    });
  }
  return [...byUrl.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.url !== b.url) return a.url < b.url ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}
