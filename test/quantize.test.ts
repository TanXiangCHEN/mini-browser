import { describe, expect, it } from "vitest";
import {
  cosineQ8,
  decodeVecQ8,
  encodeVecQ8,
  int8Cosine,
  int8Dot,
  isQ8Blob,
  quantizeVec,
} from "../src/recall/quantize";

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

function normalize(v: readonly number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, t) => s + t * t, 0));
  return v.map((t) => t / norm);
}

/** float32 余弦（对照口径，与 vector.ts 的 cosineSimilarity 一致） */
function floatCosine(a: readonly number[], b: readonly number[]): number {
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

describe("quantizeVec", () => {
  it("峰值映射到 127，方向与零点保持", () => {
    // Math.round 半值向 +∞：round(-63.5) = -63
    expect(Array.from(quantizeVec([1, 0, -0.5]))).toEqual([127, 0, -63]);
  });

  it("零向量全零；非有限值归零且不改变维度", () => {
    expect(Array.from(quantizeVec([0, 0, 0]))).toEqual([0, 0, 0]);
    expect(
      Array.from(quantizeVec([Number.NaN, 1, Number.POSITIVE_INFINITY])),
    ).toEqual([0, 127, 0]);
  });

  it("输出始终在 int8 范围内", () => {
    for (const seed of [1, 2, 3]) {
      const q = quantizeVec(pseudoRandomVector(seed, 384));
      for (const v of q) {
        expect(v).toBeGreaterThanOrEqual(-128);
        expect(v).toBeLessThanOrEqual(127);
      }
    }
  });
});

describe("int8 域余弦", () => {
  it("同向 1 / 正交 0 / 逆向 -1", () => {
    expect(
      int8Cosine(new Int8Array([127, 0]), new Int8Array([127, 0])),
    ).toBeCloseTo(1, 12);
    expect(
      int8Cosine(new Int8Array([127, 0]), new Int8Array([0, 127])),
    ).toBe(0);
    expect(
      int8Cosine(new Int8Array([127, 0]), new Int8Array([-127, 0])),
    ).toBeCloseTo(-1, 12);
  });

  it("维度不匹配与零向量返回 0（与 float32 口径一致）", () => {
    expect(int8Cosine(new Int8Array([127, 0]), new Int8Array([1, 2, 3]))).toBe(
      0,
    );
    expect(int8Cosine(new Int8Array([0, 0]), new Int8Array([127, 0]))).toBe(0);
    expect(int8Dot(new Int8Array([3, 4]), new Int8Array([5, 6]))).toBe(39);
  });

  it("cosineQ8：量化后自相似 ≥ 0.999", () => {
    const v = normalize(pseudoRandomVector(11, 384));
    expect(cosineQ8(v, quantizeVec(v))).toBeGreaterThanOrEqual(0.999);
  });

  it("cosineQ8：维度不匹配与零查询返回 0", () => {
    const d = quantizeVec(normalize(pseudoRandomVector(12, 8)));
    expect(cosineQ8([1, 2], d)).toBe(0);
    expect(cosineQ8([], d)).toBe(0);
    expect(cosineQ8([0, 0, 0, 0, 0, 0, 0, 0], d)).toBe(0);
  });
});

describe("量化误差界与排序保持（384 维，MiniLM 规模）", () => {
  const dim = 384;
  const docs = Array.from({ length: 100 }, (_, i) =>
    normalize(pseudoRandomVector(2000 + i, dim)),
  );
  const quantized = docs.map((d) => quantizeVec(d));
  const queries = Array.from({ length: 20 }, (_, i) =>
    normalize(pseudoRandomVector(7000 + i, dim)),
  );

  it("余弦偏移 < 0.01（2000 对）", () => {
    for (const q of queries) {
      for (let i = 0; i < docs.length; i += 1) {
        const floatScore = floatCosine(q, docs[i]);
        const q8Score = cosineQ8(q, quantized[i]);
        expect(Math.abs(q8Score - floatScore)).toBeLessThan(0.01);
      }
    }
  });

  it("排序保持：每个查询的 top-1 与 float32 一致", () => {
    for (const q of queries) {
      const floatRanking = docs
        .map((d, i) => ({ i, s: floatCosine(q, d) }))
        .sort((a, b) => b.s - a.s);
      const q8Ranking = quantized
        .map((d, i) => ({ i, s: cosineQ8(q, d) }))
        .sort((a, b) => b.s - a.s);
      expect(q8Ranking[0].i).toBe(floatRanking[0].i);
    }
  });
});

describe("Q8 blob 编解码", () => {
  it("编解码往返与 quantize 结果一致", () => {
    const v = normalize(pseudoRandomVector(99, 384));
    const decoded = decodeVecQ8(encodeVecQ8(v));
    expect(Array.from(decoded)).toEqual(Array.from(quantizeVec(v)));
  });

  it("存储体积：384 维 Q8 blob 388 字节（float32 为 1536）", () => {
    const v = normalize(pseudoRandomVector(42, 384));
    const blob = encodeVecQ8(v);
    expect(blob.length).toBe(388); // 4 字节头 + 384
    expect(1536 / blob.length).toBeGreaterThan(3.9);
  });

  it("魔数自校验：Q8 blob 识别为真，普通数据为假", () => {
    const v = normalize(pseudoRandomVector(42, 384));
    expect(isQ8Blob(encodeVecQ8(v))).toBe(true);
    expect(isQ8Blob(Buffer.alloc(0))).toBe(false);
    expect(isQ8Blob(Buffer.from([0x51, 0x38, 0x00]))).toBe(false);
  });

  it("旧 float32 blob 兼容：读取时惰性量化", () => {
    const floats = [0.5, -0.25, 1, 0];
    const legacy = Buffer.alloc(16);
    floats.forEach((f, i) => legacy.writeFloatLE(f, i * 4));
    expect(isQ8Blob(legacy)).toBe(false);
    // maxAbs=1，scale=1/127：round(63.5)=64, round(-31.75)=-32
    expect(Array.from(decodeVecQ8(legacy))).toEqual([64, -32, 127, 0]);
  });

  it("真实规模的 float32 blob 不会被误判为 Q8", () => {
    const v = normalize(pseudoRandomVector(7, 384));
    const legacy = Buffer.alloc(384 * 4);
    v.forEach((f, i) => legacy.writeFloatLE(f, i * 4));
    expect(isQ8Blob(legacy)).toBe(false);
    expect(Array.from(decodeVecQ8(legacy))).toEqual(Array.from(quantizeVec(v)));
  });
});
