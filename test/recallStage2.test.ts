import { afterAll, describe, expect, it } from "vitest";
import {
  BruteForceVectorIndex,
  FtsIndex,
  RecallOrchestrator,
  VectorChannel,
  cosineSimilarity,
  type FtsDocument,
  type RecallSearchContext,
} from "../src/recall";

const signal = new AbortController().signal;
const ctx = (limit = 8): RecallSearchContext => ({ signal, limit });

function makeDocs(n: number): FtsDocument[] {
  const docs: FtsDocument[] = [];
  for (let i = 0; i < n; i += 1) {
    docs.push({
      id: `doc-${i}`,
      url: `https://docs.example.com/${i}`,
      title: `Document ${i} guide`,
      body: `sample body number ${i}`,
    });
  }
  docs[0] = {
    id: "title-hit",
    url: "https://github.com/actions",
    title: "GitHub Actions",
    body: "continuous integration service",
  };
  docs[1] = {
    id: "body-hit",
    url: "https://example.com/workflow",
    title: "Workflow automation",
    body: "github actions pipeline",
  };
  docs[2] = {
    id: "cn-doc",
    url: "https://example.com/frontend",
    title: "前端搜索工具",
    body: "浏览器 前端 开发",
  };
  docs[3] = {
    id: "cn-doc-2",
    url: "https://example.com/search",
    title: "搜索优化指南",
    body: "中文 搜索",
  };
  return docs;
}

describe("FTS5 通道", () => {
  const fts = new FtsIndex();
  fts.addDocuments(makeDocs(200));

  afterAll(() => fts.close());

  it("写入 200 条文档后可按关键词命中", async () => {
    expect(fts.size).toBe(200);
    const r = await fts.search("github", ctx());
    expect(r.map((c) => c.id)).toContain("title-hit");
    expect(r.map((c) => c.id)).toContain("body-hit");
    expect(r.every((c) => c.source === "fts")).toBe(true);
  });

  it("BM25：标题命中高于正文命中", async () => {
    const r = await fts.search("github", ctx());
    const titleHit = r.find((c) => c.id === "title-hit")!;
    const bodyHit = r.find((c) => c.id === "body-hit")!;
    expect(titleHit.score).toBeGreaterThan(bodyHit.score);
  });

  it("中文二元组召回", async () => {
    const byPrefix = await fts.search("前端", ctx());
    expect(byPrefix.map((c) => c.id)).toContain("cn-doc");

    const byBigram = await fts.search("搜索", ctx());
    expect(byBigram.map((c) => c.id)).toEqual(
      expect.arrayContaining(["cn-doc", "cn-doc-2"]),
    );
  });

  it("空索引返回空数组", async () => {
    const empty = new FtsIndex();
    expect(await empty.search("github", ctx())).toEqual([]);
    empty.close();
  });

  it("超大 limit 被截断到 8", async () => {
    const r = await fts.search("guide", ctx(99));
    expect(r.length).toBeLessThanOrEqual(8);
  });
});

describe("向量通道", () => {
  const embed = (_text: string): number[] => [1, 0];

  it("暴力余弦按相似度排序正确", async () => {
    const index = new BruteForceVectorIndex();
    const ch = new VectorChannel(embed, index);
    ch.addDocuments([
      { id: "a", url: "https://a.com/", title: "alpha", embedding: [1, 0] },
      { id: "b", url: "https://b.com/", title: "beta", embedding: [0, 1] },
      { id: "c", url: "https://c.com/", title: "mix", embedding: [0.8, 0.6] },
    ]);
    expect(index.size).toBe(3);

    const r = await ch.search("q", ctx());
    expect(r.map((x) => x.id)).toEqual(["a", "c", "b"]);
    expect(r[0].score).toBeCloseTo(1, 9);
    expect(r[1].score).toBeCloseTo(0.8, 9);
    expect(r[2].score).toBeCloseTo(0, 9);

    const knn = index.knn([1, 0], 2);
    expect(knn.map((h) => h.id)).toEqual(["a", "c"]);
  });

  it("余弦基本性质与空索引", async () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);

    const empty = new VectorChannel(embed);
    expect(await empty.search("q", ctx())).toEqual([]);
  });

  it("超大 limit 被截断到 8", async () => {
    const ch = new VectorChannel(embed);
    ch.addDocuments(
      Array.from({ length: 12 }, (_, i) => ({
        id: `v${i}`,
        url: `https://v${i}.com/`,
        title: `vec ${i}`,
        embedding: [1, i / 100],
      })),
    );
    const r = await ch.search("q", ctx(99));
    expect(r.length).toBe(8);
  });
});

describe("四通道接入编排器", () => {
  it("FTS 与向量通道遵守同一预算并参与最终排序", async () => {
    const fts = new FtsIndex();
    fts.addDocuments(makeDocs(200));
    const vec = new VectorChannel((_t) => [1, 0]);
    vec.addDocuments([
      { id: "vec-1", url: "https://github.com/actions", title: "GitHub", embedding: [1, 0] },
      { id: "vec-2", url: "https://example.org/other", title: "Other", embedding: [0.5, 0.5] },
    ]);

    const orch = new RecallOrchestrator([fts, vec], { budgetMs: 30 });
    const r = await orch.recall("github", ["fts", "vec"], 8);

    expect(r.dropped).toEqual([]);
    expect(r.candidates.length).toBeGreaterThan(0);
    // 同一 canonical url 的 fts / vec 结果被合并
    const hit = r.candidates.find((c) => c.url === "https://github.com/actions");
    expect(hit).toBeTruthy();
    expect(hit!.score).toBeGreaterThan(0);
    expect(r.candidates[0].score).toBeGreaterThanOrEqual(r.candidates.at(-1)!.score);

    fts.close();
  });
});
