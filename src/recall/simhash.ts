import { ftsIndexText } from "./fts";

/**
 * 64 位 SimHash（以 16 位十六进制字符串存储）。
 * 用两组 32 位 FNV-1a 充当 64 位哈希，避免 BigInt 在大批量写入时的开销。
 */

const SEED_LO = 0x811c9dc5;
const SEED_HI = 0x9e3779b9;

function fnv1a(token: string, seed: number): number {
  let h = seed >>> 0;
  for (const ch of token) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

/**
 * 正文为空（没有 token）时返回 null：不能把所有空正文都算成同一个 hash，
 * 否则会被去重逻辑误合并。
 */
export function simhash64(text: string): string | null {
  const tokens = ftsIndexText(text).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const weights = new Map<string, number>();
  for (const token of tokens) {
    weights.set(token, (weights.get(token) ?? 0) + 1);
  }

  const sums = new Float64Array(64);
  for (const [token, weight] of weights) {
    const lo = fnv1a(token, SEED_LO);
    const hi = fnv1a(token, SEED_HI);
    for (let bit = 0; bit < 32; bit += 1) {
      sums[bit] += ((lo >>> bit) & 1) === 1 ? weight : -weight;
      sums[32 + bit] += ((hi >>> bit) & 1) === 1 ? weight : -weight;
    }
  }

  let loWord = 0;
  let hiWord = 0;
  for (let bit = 0; bit < 32; bit += 1) {
    if (sums[bit] > 0) loWord |= 1 << bit;
    if (sums[32 + bit] > 0) hiWord |= 1 << bit;
  }
  return hex32(hiWord) + hex32(loWord);
}

function popcount16(value: number): number {
  let x = value & 0xffff;
  x -= (x >> 1) & 0x5555;
  x = (x & 0x3333) + ((x >> 2) & 0x3333);
  x = (x + (x >> 4)) & 0x0f0f;
  return ((x + (x >> 8)) & 0x1f) >>> 0;
}

/** 两个 SimHash 的汉明距离；格式异常按最大距离处理 */
export function simhashDistance(a: string, b: string): number {
  if (a.length !== 16 || b.length !== 16) return 64;
  let distance = 0;
  for (let i = 0; i < 16; i += 4) {
    const x = parseInt(a.slice(i, i + 4), 16);
    const y = parseInt(b.slice(i, i + 4), 16);
    if (Number.isNaN(x) || Number.isNaN(y)) return 64;
    distance += popcount16(x ^ y);
  }
  return distance;
}

/** 4 段 16 bit 分桶：距离 ≤ 3 的两条 hash 至少有一段完全相同（鸽巢原理） */
export function simhashBands(hash: string): string[] {
  return [
    hash.slice(0, 4),
    hash.slice(4, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
  ];
}
