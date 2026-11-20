import type {
  RecallCandidate,
  RecallChannel,
  RecallSearchContext,
} from "./types";

export interface TrieDocument {
  id: string;
  url: string;
  title: string;
  lastVisitMs?: number;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  docs: Set<string>;
}

interface TrieEntry {
  id: string;
  url: string;
  title: string;
  lastVisitMs: number;
  words: string[];
}

const SPLIT_RE = /[\s\-_.:/?#[\]@!$&'()*+,;=%\\|]+/;

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(SPLIT_RE)
    .map((w) => w.trim())
    .filter((w) => w !== "");
}

function createNode(): TrieNode {
  return { children: new Map(), docs: new Set() };
}

/**
 * 裸域名形态判定：无空白/路径/端口，至少两个 label，且最后一段是 ≥2 位字母。
 * 命中时不按字符链直接搜（`.` 不在入库词里，字符链必断），而是拆 label 走前缀。
 */
function looksLikeBareDomain(text: string): boolean {
  const q = text.trim().toLowerCase();
  if (q === "" || /\s/.test(q)) return false;
  if (q.includes("/") || q.includes(":") || q.includes("@") || q.includes("?")) {
    return false;
  }
  const labels = q.split(".");
  if (labels.length < 2) return false;
  if (labels.some((label) => label === "")) return false;
  return /^[a-z]{2,}$/.test(labels[labels.length - 1]);
}

/**
 * Trie 前缀匹配，Top 8。
 * 排序：score desc → lastVisit 降序 → url 升序（保证确定性）。
 */
export class TrieIndex implements RecallChannel {
  readonly name = "trie" as const;
  private readonly root: TrieNode = createNode();
  private readonly entries = new Map<string, TrieEntry>();
  /** 所有入库词，供同步 exact 判定 */
  private readonly words = new Set<string>();

  addDocuments(docs: readonly TrieDocument[]): void {
    for (const doc of docs) {
      if (!doc || typeof doc.url !== "string") continue;
      const words = wordsOf(`${doc.title} ${doc.url}`);
      this.entries.set(doc.id, {
        id: doc.id,
        url: doc.url,
        title: doc.title ?? "",
        lastVisitMs: doc.lastVisitMs ?? 0,
        words,
      });
      for (const word of words) this.insert(word, doc.id);
    }
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    const q = query.trim().toLowerCase();
    if (looksLikeBareDomain(q)) {
      return Promise.resolve(this.searchDomainLabels(q, ctx.limit));
    }
    let node: TrieNode | undefined = this.root;
    for (const ch of q) {
      node = node.children.get(ch);
      if (!node) return Promise.resolve([]);
    }

    const matched: Array<{ entry: TrieEntry; score: number }> = [];
    for (const id of node.docs) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      const exact = entry.words.includes(q);
      matched.push({ entry, score: exact ? 1 : 0.85 });
    }

    const limit = Math.max(0, Math.min(ctx.limit, 8));
    const candidates = matched
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.entry.lastVisitMs !== a.entry.lastVisitMs) {
          return b.entry.lastVisitMs - a.entry.lastVisitMs;
        }
        if (a.entry.url !== b.entry.url) return a.entry.url < b.entry.url ? -1 : 1;
        return 0;
      })
      .slice(0, limit)
      .map(({ entry, score }) => ({
        id: entry.id,
        source: "trie" as const,
        url: entry.url,
        title: entry.title,
        score,
      }));

    return Promise.resolve(candidates);
  }

  /**
   * 域名形态：按点拆 label，各自走前缀，命中 label 数越多分越高。
   * 全部 label 都完整命中（exact）给满分；部分命中按比例打折。
   */
  private searchDomainLabels(q: string, rawLimit: number): RecallCandidate[] {
    const labels = q.split(".");
    const hits = new Map<string, { matched: number; exact: boolean }>();
    for (const label of labels) {
      let node: TrieNode | undefined = this.root;
      let depth = 0;
      for (const ch of label) {
        node = node.children.get(ch);
        if (!node) break;
        depth += 1;
      }
      if (depth < label.length) continue;
      if (!node) continue;
      for (const id of node.docs) {
        const prev = hits.get(id);
        const matched = (prev?.matched ?? 0) + 1;
        const entry = this.entries.get(id);
        const exact =
          (prev?.exact ?? true) && (entry?.words.includes(label) ?? false);
        hits.set(id, { matched, exact });
      }
    }

    const limit = Math.max(0, Math.min(rawLimit, 8));
    const matched: Array<{ entry: TrieEntry; score: number }> = [];
    for (const [id, hit] of hits) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      const ratio = hit.matched / labels.length;
      matched.push({
        entry,
        score: hit.exact && hit.matched === labels.length
          ? 1
          : Math.max(0.2, 0.85 * ratio),
      });
    }
    return matched
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.entry.lastVisitMs !== a.entry.lastVisitMs) {
          return b.entry.lastVisitMs - a.entry.lastVisitMs;
        }
        if (a.entry.url !== b.entry.url) return a.entry.url < b.entry.url ? -1 : 1;
        return 0;
      })
      .slice(0, limit)
      .map(({ entry, score }) => ({
        id: entry.id,
        source: "trie" as const,
        url: entry.url,
        title: entry.title,
        score,
      }));
  }

  /**
   * 同步前缀查询：沿字符链走，depth 即与某个入库词的最长公共前缀长度；
   * exact 用词集合判定（查询串正好是某个入库词）。
   */
  prefixHit(text: string): { exact: boolean; prefixLen: number } | null {
    if (typeof text !== "string") return null;
    const q = text.trim().toLowerCase();
    if (q === "") return null;

    if (looksLikeBareDomain(q)) {
      const labels = q.split(".");
      let matched = 0;
      let prefixLen = 0;
      let exact = true;
      for (const label of labels) {
        let node: TrieNode | undefined = this.root;
        let depth = 0;
        for (const ch of label) {
          node = node.children.get(ch);
          if (!node) break;
          depth += 1;
        }
        if (depth < label.length) exact = false;
        if (depth > 0) matched += 1;
        prefixLen += depth;
        if (!this.words.has(label)) exact = false;
      }
      if (matched === 0) return null;
      return { exact, prefixLen };
    }

    let node: TrieNode | undefined = this.root;
    let depth = 0;
    for (const ch of q) {
      node = node.children.get(ch);
      if (!node) break;
      depth += 1;
    }

    if (depth === 0) return null;
    return { exact: this.words.has(q), prefixLen: depth };
  }

  private insert(word: string, id: string): void {
    this.words.add(word);
    let node = this.root;
    node.docs.add(id);
    for (const ch of word) {
      let next = node.children.get(ch);
      if (!next) {
        next = createNode();
        node.children.set(ch, next);
      }
      node = next;
      node.docs.add(id);
    }
  }
}
