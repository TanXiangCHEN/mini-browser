import type {
  RecallCandidate,
  RecallChannel,
  RecallSearchContext,
} from "./types";
import { commonPrefixLen, urlKeyOf } from "./localHint";

export interface HotDocument {
  id: string;
  url: string;
  title: string;
  visits?: number;
  lastVisitMs?: number;
}

export interface HotIndexOptions {
  capacity?: number;
  now?: () => number;
}

interface HotEntry {
  id: string;
  url: string;
  title: string;
  /** 与查询侧同口径的归一化标题（NFKC + 小写），用于字面包含判定 */
  titleNorm: string;
  visits: number;
  lastVisitMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 与 parseQuery 的输出保持同一口径：查询串已做 NFKC 归一化，
 * 索引侧若只做小写转换，标题里的全角标点（如「：」）就永远匹配不上
 * 查询里的半角字符，字面包含会整类失效。
 */
function normalizeTitle(text: string): string {
  return (typeof text === "string" ? text : "").normalize("NFKC").toLowerCase();
}

/**
 * 热表：LRU（容量默认 512）+ 访问计数。
 * 分数雏形：log1p(visits) * exp(-天数/30)。
 */
export class HotIndex implements RecallChannel {
  readonly name = "hot" as const;
  private readonly capacity: number;
  private readonly now: () => number;
  /** Map 的插入顺序同时用作 LRU 顺序（最近访问在末尾） */
  private readonly entries = new Map<string, HotEntry>();

  constructor(opts: HotIndexOptions = {}) {
    this.capacity = Math.max(1, opts.capacity ?? 512);
    this.now =
      opts.now ??
      (() => (typeof performance !== "undefined" ? Date.now() : Date.now()));
  }

  get size(): number {
    return this.entries.size;
  }

  addDocuments(docs: readonly HotDocument[]): void {
    for (const doc of docs) {
      if (!doc || typeof doc.url !== "string") continue;
      const key = doc.url;
      const prev = this.entries.get(key);
      const entry: HotEntry = {
        id: doc.id,
        url: doc.url,
        title: doc.title ?? "",
        titleNorm: normalizeTitle(doc.title ?? ""),
        visits: doc.visits ?? prev?.visits ?? 0,
        lastVisitMs: doc.lastVisitMs ?? prev?.lastVisitMs ?? 0,
      };
      this.entries.delete(key);
      this.entries.set(key, entry);
      this.evictIfNeeded();
    }
  }

  /** 记录一次访问；key 可以是 url 或 id。 */
  recordVisit(key: string, at = this.now()): boolean {
    const entry =
      this.entries.get(key) ??
      [...this.entries.values()].find((e) => e.id === key);
    if (!entry) return false;
    entry.visits += 1;
    entry.lastVisitMs = at;
    this.entries.delete(entry.url);
    this.entries.set(entry.url, entry);
    return true;
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    const q = query.trim().toLowerCase();
    const nowMs = this.now();
    const matched: Array<{ entry: HotEntry; score: number }> = [];

    for (const entry of this.entries.values()) {
      const title = entry.titleNorm;
      const url = entry.url.toLowerCase();
      if (!title.includes(q) && !url.includes(q)) continue;
      const days = Math.max(0, (nowMs - entry.lastVisitMs) / DAY_MS);
      const score = Math.log1p(entry.visits) * Math.exp(-days / 30);
      matched.push({ entry, score });
    }

    // 访问命中项，维持 LRU 顺序
    for (const m of matched) {
      this.entries.delete(m.entry.url);
      this.entries.set(m.entry.url, m.entry);
    }

    const limit = Math.max(0, Math.min(ctx.limit, 8));
    const candidates = matched
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.entry.url !== b.entry.url) return a.entry.url < b.entry.url ? -1 : 1;
        return 0;
      })
      .slice(0, limit)
      .map(({ entry, score }) => {
        const idx = entry.titleNorm.indexOf(q);
        const candidate: RecallCandidate = {
          id: entry.id,
          source: "hot",
          url: entry.url,
          title: entry.title,
          score,
        };
        if (idx >= 0) {
          candidate.matchRanges = [
            { field: "title", start: idx, end: idx + q.length },
          ];
        }
        return candidate;
      });

    return Promise.resolve(candidates);
  }

  /**
   * 同步前缀查询：keys 取 url、去协议 url、title，
   * exact 表示查询串与某个键完全相等，prefixLen 为与某个键的最长公共前缀长度。
   */
  prefixHit(text: string): { exact: boolean; prefixLen: number } | null {
    if (typeof text !== "string") return null;
    const q = text.trim().toLowerCase();
    if (q === "") return null;

    let exact = false;
    let best = 0;
    const consider = (raw: string): void => {
      const key = raw.toLowerCase();
      if (key === "") return;
      if (key === q) {
        exact = true;
        if (key.length > best) best = key.length;
        return;
      }
      const n = commonPrefixLen(key, q);
      if (n > best) best = n;
    };

    for (const entry of this.entries.values()) {
      consider(entry.url);
      consider(urlKeyOf(entry.url));
      consider(entry.titleNorm);
    }

    if (best === 0) return null;
    return { exact, prefixLen: best };
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
