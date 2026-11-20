import { describe, expect, it } from "vitest";
import {
  HotIndex,
  RecallOrchestrator,
  TrieIndex,
  dedupeAndSort,
  type RecallCandidate,
  type RecallChannel,
  type RecallSearchContext,
  type RecallSource,
} from "../src/recall";

const base = {
  title: "Example",
  score: 0.5,
};

const cand = (over: Partial<RecallCandidate> & { id: string }): RecallCandidate => ({
  ...base,
  source: "hot",
  url: `https://example.com/${over.id}`,
  ...over,
});

class FakeChannel implements RecallChannel {
  constructor(
    readonly name: RecallSource,
    private readonly items: RecallCandidate[],
    private readonly delayMs = 0,
    private readonly fail = false,
  ) {}

  search(
    _query: string,
    ctx: RecallSearchContext,
  ): Promise<RecallCandidate[]> {
    if (this.fail) return Promise.reject(new Error("boom"));
    if (this.delayMs <= 0) return Promise.resolve(this.items);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(this.items), this.delayMs);
      ctx.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    });
  }
}

describe("编排器", () => {
  it("30ms 预算截断：慢通道进 dropped，异常通道被隔离", async () => {
    const hot = new FakeChannel("hot", [cand({ id: "h1", score: 0.9 })], 0);
    const fts = new FakeChannel("fts", [cand({ id: "f1", score: 0.99 })], 100);
    const vec = new FakeChannel("vec", [], 0, true);

    const orch = new RecallOrchestrator([hot, fts, vec], { budgetMs: 30 });
    const t0 = performance.now();
    const r = await orch.recall("example", ["hot", "fts", "vec"], 8);
    const elapsed = performance.now() - t0;

    expect(r.candidates.map((c) => c.id)).toEqual(["h1"]);
    expect(r.dropped).toContain("fts");
    expect(r.dropped).not.toContain("vec");
    expect(r.timings.hot).toBeGreaterThanOrEqual(0);
    expect(r.timings.fts).toBeGreaterThanOrEqual(0);
    expect(elapsed).toBeLessThan(90);
  });

  it("跨通道去重：同 canonical url 取最高分并合并 matchRanges", async () => {
    const a = new FakeChannel("hot", [
      cand({
        id: "a",
        url: "https://example.com/x",
        score: 0.6,
        matchRanges: [{ field: "title", start: 0, end: 3 }],
      }),
    ]);
    const b = new FakeChannel("trie", [
      {
        id: "b",
        source: "trie",
        url: "HTTPS://EXAMPLE.COM/x#frag",
        title: "Example",
        score: 0.8,
        matchRanges: [{ field: "url", start: 5, end: 9 }],
      },
    ]);

    const r = await new RecallOrchestrator([a, b], { budgetMs: 30 }).recall(
      "exa",
      ["hot", "trie"],
    );

    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].score).toBe(0.8);
    expect(r.candidates[0].id).toBe("b");
    expect(r.candidates[0].matchRanges).toEqual([
      { field: "title", start: 0, end: 3 },
      { field: "url", start: 5, end: 9 },
    ]);
  });

  it("排序确定性：同输入两次完全相等", async () => {
    const a = new FakeChannel("hot", [
      cand({ id: "a", url: "https://b.com/", score: 0.5 }),
      cand({ id: "b", url: "https://a.com/", score: 0.5 }),
    ]);
    const orch = new RecallOrchestrator([a], { budgetMs: 30 });
    const r1 = await orch.recall("exa", ["hot"]);
    const r2 = await orch.recall("exa", ["hot"]);
    // timings 是真实耗时，天然会变化；确定性针对候选列表与 dropped
    expect(r1.candidates).toEqual(r2.candidates);
    expect(r1.dropped).toEqual(r2.dropped);
    expect(r1.candidates.map((c) => c.url)).toEqual([
      "https://a.com/",
      "https://b.com/",
    ]);
  });

  it("空查询返回空数组", async () => {
    const a = new FakeChannel("hot", [cand({ id: "a" })]);
    const r = await new RecallOrchestrator([a]).recall("   ", ["hot"]);
    expect(r.candidates).toEqual([]);
  });

  it("dedupeAndSort 保持输入不可变", () => {
    const input = [cand({ id: "a", score: 0.2 })];
    const snapshot = JSON.parse(JSON.stringify(input));
    dedupeAndSort(input);
    expect(input).toEqual(snapshot);
  });
});

describe("热表", () => {
  const now = 1000 * 1000;
  const mk = (i: number, visits: number, lastOffset: number) => ({
    id: `d${i}`,
    url: `https://site${i}.example.com/`,
    title: `Doc ${i} github`,
    visits,
    lastVisitMs: now - lastOffset,
  });

  it("按访问次数与新鲜度排序，返回 Top 8", async () => {
    const docs = Array.from({ length: 12 }, (_, i) => mk(i, i, 0));
    const hot = new HotIndex({ now: () => now });
    hot.addDocuments(docs);
    const r = await hot.search("github", { signal: new AbortController().signal, limit: 8 });
    expect(r).toHaveLength(8);
    expect(r[0].id).toBe("d11");
    expect(r[0].score).toBeGreaterThan(r[7].score);
    expect(hot.size).toBe(12);
  });

  it("标题含全角标点时，与查询侧的 NFKC 归一化口径一致，仍能字面命中", async () => {
    const hot = new HotIndex({ now: () => now });
    hot.addDocuments([
      {
        id: "a",
        url: "https://a.example.com/p",
        title: "配置参考讨论帖：Python 异步并发",
        visits: 3,
        lastVisitMs: now,
      },
    ]);
    const r = await hot.search("配置参考讨论帖:python", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(r.map((doc) => doc.id)).toEqual(["a"]);
  });

  it("LRU 容量 512（可配置）与访问计数", async () => {
    const hot = new HotIndex({ capacity: 3, now: () => now });
    hot.addDocuments([0, 1, 2, 3].map((i) => mk(i, 1, 0)));
    expect(hot.size).toBe(3);
    expect(hot.recordVisit("https://site0.example.com/")).toBe(false);

    hot.addDocuments([mk(1, 1, 0)]);
    expect(hot.recordVisit("d1")).toBe(true);
    const r = await hot.search("Doc 1", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(r[0].id).toBe("d1");
  });
});

describe("Trie", () => {
  it("前缀匹配 Top 8，同分按 lastVisit 降序、url 升序", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "a", url: "https://z.com/", title: "github", lastVisitMs: 10 },
      { id: "b", url: "https://a.com/", title: "gitlab", lastVisitMs: 10 },
      { id: "c", url: "https://c.com/", title: "gitter", lastVisitMs: 20 },
      { id: "d", url: "https://d.com/", title: "other", lastVisitMs: 30 },
    ]);
    const r = await trie.search("git", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(r.map((c) => c.id)).toEqual(["c", "b", "a"]);
    expect(r.every((c) => c.source === "trie")).toBe(true);
  });

  it("完全等于查询词的一份更高", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "prefix", url: "https://p.com/", title: "github", lastVisitMs: 100 },
      { id: "exact", url: "https://e.com/", title: "git", lastVisitMs: 0 },
    ]);
    const r = await trie.search("git", {
      signal: new AbortController().signal,
      limit: 8,
    });
    expect(r.map((c) => c.id)).toEqual(["exact", "prefix"]);
    expect(r[0].score).toBe(1);
    expect(r[1].score).toBe(0.85);
  });

  it("确定性：同输入两次完全相等；空查询返回空", async () => {
    const trie = new TrieIndex();
    trie.addDocuments([
      { id: "a", url: "https://b.com/", title: "alpha", lastVisitMs: 1 },
      { id: "b", url: "https://a.com/", title: "alpine", lastVisitMs: 1 },
    ]);
    const ctx = { signal: new AbortController().signal, limit: 8 };
    const r1 = await trie.search("alp", ctx);
    const r2 = await trie.search("alp", ctx);
    expect(r1).toEqual(r2);
    expect(await trie.search("", ctx)).toEqual([]);
  });
});
