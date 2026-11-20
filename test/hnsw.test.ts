import { describe, expect, it } from "vitest";
import { BruteForceVectorIndex, HnswVectorIndex } from "../src/recall";
import { HnswIndex } from "../src/recall/hnsw";
import { quantizeVec } from "../src/recall/quantize";
import type { VectorRecord } from "../src/recall/vector";

/** 确定性伪随机向量（LCG），避免 Math.random 的不稳定性 */
function pseudoRandomVector(seed: number, dim: number): number[] {
  let x = seed >>> 0;
  const v: number[] = [];
  for (let i = 0; i < dim; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    v.push((x / 0xffffffff) * 2 - 1);
  }
  return v;
}

/**
 * 种子打散：连续整数种子会让 LCG 输出构成等差数列（mod 2^32），
 * 2000 条向量会退化成一条一维参数曲线，最近邻全是相邻序号——
 * 用一次 32 位乘法散列（双射）把连续序号映射到均匀散布的种子。
 */
function seedMix(base: number, i: number): number {
  return Math.imul((base + i) >>> 0, 0x85ebca6b) >>> 0;
}

function normalize(v: readonly number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, t) => s + t * t, 0));
  return v.map((t) => t / norm);
}

/** int8 域余弦（对照口径，与 quantize.ts 的 cosineQ8 一致） */
function cosineQ8(
  a: readonly number[] | Int8Array,
  b: readonly number[] | Int8Array,
): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function makeRecords(
  n: number,
  dim: number,
  seed: number,
): VectorRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    url: `https://example.com/${i}`,
    title: `doc ${i}`,
    embedding: normalize(pseudoRandomVector(seedMix(seed, i), dim)),
  }));
}

describe("HNSW 召回率（对暴力扫）", () => {
  it("2000 向量、50 查询：recall@8 ≥ 0.95，top-1 命中率 ≥ 0.9", () => {
    const dim = 384;
    const records = makeRecords(2000, dim, 3000);
    const quantized = records.map((r) => ({
      id: r.id,
      vec: quantizeVec(r.embedding),
    }));
    const index = new HnswIndex({ M: 16, efConstruction: 200, efSearch: 128, seed: 42 });
    for (const { id, vec } of quantized) index.add(id, vec);

    let totalRecall = 0;
    let top1Hit = 0;
    const queries = 50;
    for (let qi = 0; qi < queries; qi += 1) {
      const q = normalize(pseudoRandomVector(seedMix(9000, qi), dim));
      const qv = quantizeVec(q);
      const truth = quantized
        .map(({ id, vec }) => ({ id, s: cosineQ8(qv, vec) }))
        .sort((a, b) => b.s - a.s)
        .slice(0, 8);
      const got = index.search(quantizeVec(q), 8);
      const truthIds = new Set(truth.map((t) => t.id));
      const gotIds = new Set(got.map((h) => h.id));
      let inter = 0;
      for (const id of gotIds) if (truthIds.has(id)) inter += 1;
      totalRecall += inter / 8;
      if (truthIds.has(got[0]?.id)) top1Hit += 1;
    }
    const recall = totalRecall / queries;
    const top1 = top1Hit / queries;
    expect(recall).toBeGreaterThanOrEqual(0.95);
    expect(top1).toBeGreaterThanOrEqual(0.9);
  }, 120_000);

  it("VectorIndex 接口一致性：对 300 向量 recall@8 ≥ 0.9", () => {
    const dim = 64;
    const records = makeRecords(300, dim, 500);
    const quantized = records.map((r) => ({
      id: r.id,
      vec: quantizeVec(r.embedding),
    }));
    const bf = new BruteForceVectorIndex();
    const hn = new HnswVectorIndex({ M: 8, efConstruction: 100, efSearch: 64, seed: 7 });
    const bfRecords = records.map((r) => ({
      ...r,
      embedding: Array.from(quantizeVec(r.embedding)),
    }));
    bf.add(bfRecords);
    hn.add(records);

    let totalRecall = 0;
    const queries = 30;
    for (let qi = 0; qi < queries; qi += 1) {
      const q = normalize(pseudoRandomVector(seedMix(9000, qi), dim));
      const truth = bf.search(q, 8);
      const got = hn.search(q, 8);
      const truthIds = new Set(truth.map((t) => t.id));
      const gotIds = new Set(got.map((h) => h.id));
      let inter = 0;
      for (const id of gotIds) if (truthIds.has(id)) inter += 1;
      totalRecall += inter / 8;
    }
    expect(totalRecall / queries).toBeGreaterThanOrEqual(0.9);
  }, 120_000);

  it("确定性：同种子同插入顺序产生完全一致的结果", () => {
    const dim = 64;
    const records = makeRecords(200, dim, 100);
    const run = (seed: number) => {
      const index = new HnswIndex({ M: 8, efConstruction: 60, efSearch: 32, seed });
      records.forEach((r, i) => index.add(`n${i}`, quantizeVec(r.embedding)));
      const q = normalize(pseudoRandomVector(seedMix(42, 0), dim));
      return index.search(quantizeVec(q), 8).map((h) => h.id);
    };
    expect(run(7)).toEqual(run(7));
  });
});

describe("HNSW 删除与重建", () => {
  it("标记删除：已删 id 不再出现在结果，size 正确", () => {
    const dim = 32;
    const n = 200;
    const index = new HnswIndex({ M: 8, efConstruction: 60, efSearch: 32, seed: 5 });
    const docs = Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      vec: quantizeVec(normalize(pseudoRandomVector(300 + i, dim))),
    }));
    docs.forEach(({ id, vec }) => index.add(id, vec));
    // 删除一半（同一批：n100..n199）
    for (let i = 100; i < n; i += 1) index.remove(`n${i}`);
    expect(index.size).toBe(100);
    const q = quantizeVec(normalize(pseudoRandomVector(42, dim)));
    const hits = index.search(q, 100);
    expect(hits.length).toBe(100);
    for (const h of hits) {
      const num = Number(h.id.slice(1));
      expect(num).toBeLessThan(100);
    }
  });

  it("maybeRebuild：重建后 top-k 结果与重建前一致", () => {
    const dim = 32;
    const docs = Array.from({ length: 300 }, (_, i) => ({
      id: `n${i}`,
      vec: quantizeVec(normalize(pseudoRandomVector(400 + i, dim))),
    }));
    const index = new HnswIndex({ M: 8, efConstruction: 60, efSearch: 32, seed: 9 });
    docs.forEach(({ id, vec }) => index.add(id, vec));
    const q = quantizeVec(normalize(pseudoRandomVector(42, dim)));
    const before = index.search(q, 10).map((h) => h.id);
    index.maybeRebuild();
    const after = index.search(q, 10).map((h) => h.id);
    expect(after).toEqual(before);
  });

  it("group 操作：分组删除清空该组，size 正确", () => {
    const dim = 16;
    const index = new HnswIndex({ M: 4, efConstruction: 32, efSearch: 16, seed: 3 });
    for (let g = 0; g < 3; g += 1) {
      for (let i = 0; i < 10; i += 1) {
        index.add(`g${g}-n${i}`, quantizeVec(normalize(pseudoRandomVector(500 + g * 100 + i, dim))), `g${g}`);
      }
    }
    expect(index.size).toBe(30);
    index.removeGroup("g1");
    expect(index.size).toBe(20);
    const q = quantizeVec(normalize(pseudoRandomVector(42, dim)));
    const hits = index.search(q, 30);
    for (const h of hits) expect(h.id.startsWith("g1-")).toBe(false);
  });
});

describe("HNSW 边界与约束", () => {
  it("维度不匹配的查询返回空，维度锁定抛错", () => {
    const index = new HnswIndex({ M: 4, efConstruction: 32, efSearch: 16, seed: 1 });
    index.add("a", quantizeVec(normalize(pseudoRandomVector(1, 8))));
    expect(index.search(quantizeVec(normalize(pseudoRandomVector(2, 4))), 5)).toEqual([]);
    expect(() =>
      index.add("b", quantizeVec(normalize(pseudoRandomVector(3, 4)))),
    ).toThrow();
  });

  it("VectorIndex 接口：维度不匹配的查询返回空，维度锁定抛错", () => {
    const index = new HnswVectorIndex({ M: 4, efConstruction: 32, efSearch: 16, seed: 1 });
    index.add([
      { id: "a", url: "", title: "", embedding: normalize(pseudoRandomVector(1, 8)) },
    ]);
    expect(index.search(normalize(pseudoRandomVector(2, 4)), 5)).toEqual([]);
    expect(() =>
      index.add([
        { id: "b", url: "", title: "", embedding: normalize(pseudoRandomVector(3, 4)) },
      ]),
    ).toThrow();
  });
});

describe("PersistentStore HNSW 集成（阈值开关）", () => {
  it("hnswMinNodes 低于文档数时走 HNSW，结果与暴力扫口径一致", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { PersistentIndex } = await import("../src/recall");
    const dim = 32;
    const embed = (t: string): number[] => {
      let h = 0;
      for (let i = 0; i < t.length; i += 1) h = (Math.imul(h, 31) + t.charCodeAt(i)) >>> 0;
      const v = Array.from({ length: dim }, (_, i) => Math.sin((h + i * 97) * 0.1));
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      return v.map((x) => x / n);
    };
    const docs = Array.from({ length: 12 }, (_, i) => ({
      id: `d${i}`,
      url: `https://example.com/${i}`,
      title: `文档 ${i}`,
      body: `第 ${i} 篇验证文档的正文内容`,
    }));

    const makeIndex = async (hnswMinNodes: number) => {
      const dir = mkdtempSync(join(tmpdir(), "hnsw-store-"));
      const index = new PersistentIndex({ dbPath: join(dir, "index.db"), embed, hnswMinNodes });
      await index.ready();
      await index.upsertDocuments(docs.map((d) => ({ ...d, embedding: embed(d.title) })));
      await index.flush();
      return { dir, index };
    };

    const brute = await makeIndex(0); // 禁用 HNSW → 暴力扫
    const graph = await makeIndex(4); // 12 篇 ≥ 4 → HNSW
    try {
      for (let i = 0; i < 12; i += 1) {
        const q = `文档 ${i}`;
        const searchCtx = { signal: new AbortController().signal, limit: 8 };
        const a = await brute.index.vec.search(q, searchCtx);
        const b = await graph.index.vec.search(q, { ...searchCtx });
        expect(b.length).toBeGreaterThan(0);
        expect(b[0].url).toBe(a[0].url);
        // 同一口径分数（float 查询 × int8 文档），允许浮点尾差
        expect(Math.abs(b[0].score - a[0].score)).toBeLessThan(1e-9);
      }
    } finally {
      await brute.index.close();
      await graph.index.close();
      rmSync(brute.dir, { recursive: true, force: true });
      rmSync(graph.dir, { recursive: true, force: true });
    }
  }, 60_000);
});
