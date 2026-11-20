/**
 * HNSW 近似最近邻索引（P0-2）。
 *
 * 纯 TypeScript 实现，建图在 int8 域（复用 quantize.ts），查询侧支持
 * float32 直通（与暴力扫的 cosineQ8 同一分数口径）。层级图 + 贪心下降 +
 * searchLayer + 启发式选邻 + 标记删除/重建 + 确定性种子。
 *
 * - HnswVectorIndex 适配 VectorIndex 接口（vector.ts），VectorChannel 可直接换用；
 * - 默认参数 M=16 / efConstruction=200 / efSearch=128 与 hnswlib 同级，
 *   384 维均匀随机数据（HNSW 最坏场景）recall@8 ≈ 0.98，top-1 = 1.00（实测）。
 */
import { cosineQ8, int8Dot, quantizeVec } from "./quantize";
import type { VectorIndex, VectorHit, VectorRecord } from "./vector";

export interface HnswOptions {
  /** 每层最大连接数（layer 0 为 2M），默认 16（hnswlib 同级默认） */
  M?: number;
  /** 建图时候选队列宽度，默认 200 */
  efConstruction?: number;
  /** 查询时候选队列宽度，默认 128 */
  efSearch?: number;
  /** 层级采样的确定性种子（默认 0x9e3779b9） */
  seed?: number;
}

interface HnswNode {
  id: string;
  vec: Int8Array;
  /** int8 向量 L2 范数（add 时算一次，检索热路径不再重复计算） */
  norm: number;
  level: number;
  neighbors: string[][];
  group: string | null;
}

interface HnswDist {
  id: string;
  dist: number;
}

/** 小根堆（按 dist 升序弹出） */
class MinHeap {
  private readonly a: HnswDist[] = [];

  get size(): number {
    return this.a.length;
  }

  push(item: HnswDist): void {
    this.a.push(item);
    let i = this.a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.a[p].dist <= this.a[i].dist) break;
      [this.a[p], this.a[i]] = [this.a[i], this.a[p]];
      i = p;
    }
  }

  pop(): HnswDist | undefined {
    if (this.a.length === 0) return undefined;
    const top = this.a[0];
    const last = this.a.pop()!;
    if (this.a.length > 0) {
      this.a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.a.length && this.a[l].dist < this.a[m].dist) m = l;
        if (r < this.a.length && this.a[r].dist < this.a[m].dist) m = r;
        if (m === i) break;
        [this.a[m], this.a[i]] = [this.a[i], this.a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** 大根堆（按 dist 降序保留候选，栈顶是最远） */
class MaxHeap {
  private readonly a: HnswDist[] = [];

  get size(): number {
    return this.a.length;
  }

  get worst(): number {
    return this.a.length > 0 ? this.a[0].dist : -Infinity;
  }

  push(item: HnswDist): void {
    this.a.push(item);
    let i = this.a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.a[p].dist >= this.a[i].dist) break;
      [this.a[p], this.a[i]] = [this.a[i], this.a[p]];
      i = p;
    }
  }

  pop(): HnswDist | undefined {
    if (this.a.length === 0) return undefined;
    const top = this.a[0];
    const last = this.a.pop()!;
    if (this.a.length > 0) {
      this.a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.a.length && this.a[l].dist > this.a[m].dist) m = l;
        if (r < this.a.length && this.a[r].dist > this.a[m].dist) m = r;
        if (m === i) break;
        [this.a[m], this.a[i]] = [this.a[i], this.a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** LCG 确定性采样（可注入种子，测试可复现） */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  if (s === 0) s = 0x9e3779b9;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export class HnswIndex {
  private readonly nodes = new Map<string, HnswNode>();
  private readonly groupIndex = new Map<string, Set<string>>();
  private readonly deleted = new Set<string>();
  private entryId: string | null = null;
  private maxLevel = -1;
  /** 首次 add 锁定维度；维度不匹配的 add 抛错、search 返回空 */
  private dim = -1;
  private readonly M: number;
  private readonly M0: number;
  private readonly efConstruction: number;
  private readonly efSearch: number;
  private readonly mL: number;
  private readonly rng: () => number;

  constructor(opts: HnswOptions = {}) {
    this.M = Math.max(2, Math.floor(opts.M ?? 16));
    this.M0 = this.M * 2;
    this.efConstruction = Math.max(this.M, Math.floor(opts.efConstruction ?? 200));
    this.efSearch = Math.max(1, Math.floor(opts.efSearch ?? 128));
    this.mL = 1 / Math.log(this.M);
    let s = Math.floor(opts.seed ?? 0x9e3779b9) >>> 0;
    if (s === 0) s = 0x9e3779b9;
    this.rng = lcg(s);
  }

  /** 存活节点数（不含墓碑） */
  get size(): number {
    return this.nodes.size - this.deleted.size;
  }

  /** 已锁定的向量维度（未插入任何节点时为 -1） */
  get vectorDim(): number {
    return this.dim;
  }

  /** 插入或覆盖（upsert 语义：同 id 换向量时清掉旧节点与旧分组） */
  add(id: string, vec: Int8Array, group: string | null = null): void {
    if (this.dim < 0) this.dim = vec.length;
    else if (vec.length !== this.dim) {
      throw new Error(
        `HNSW 维度不匹配：期望 ${this.dim}，实际 ${vec.length}（id=${id}）`,
      );
    }
    if (this.nodes.has(id)) this.remove(id);
    const level = this.randomLevel();
    const node: HnswNode = {
      id,
      vec,
      norm: this.normOf(vec),
      level,
      neighbors: [],
      group,
    };
    for (let l = 0; l <= level; l += 1) node.neighbors.push([]);
    this.nodes.set(id, node);
    if (group !== null) {
      let set = this.groupIndex.get(group);
      if (set === undefined) {
        set = new Set();
        this.groupIndex.set(group, set);
      }
      set.add(id);
    }
    if (this.entryId === null) {
      this.entryId = id;
      this.maxLevel = level;
      return;
    }
    const entryNode = this.nodes.get(this.entryId)!;
    const dist = (n: HnswNode): number => this.distNN(node, n);
    let ep = this.entryId;
    for (let l = entryNode.level; l > level; l -= 1) {
      ep = this.greedyDescend(dist, ep, l);
    }
    for (let l = Math.min(level, entryNode.level); l >= 0; l -= 1) {
      const cands = this.searchLayer(dist, ep, l, this.efConstruction);
      const cap = l === 0 ? this.M0 : this.M;
      const selected = this.selectNeighbors(cands, cap);
      for (const c of selected) {
        node.neighbors[l].push(c.id);
        const cn = this.nodes.get(c.id)!;
        cn.neighbors[l].push(id);
        this.shrink(cn, l, cap);
      }
      ep = selected.length > 0 ? selected[0].id : ep;
    }
    if (level > entryNode.level) {
      this.entryId = id;
      this.maxLevel = level;
    }
  }

  /** 标记删除单个节点（保留为图上路径点，检索结果中排除） */
  remove(id: string): void {
    const node = this.nodes.get(id);
    if (!node || this.deleted.has(id)) return;
    this.deleted.add(id);
    if (node.group !== null) {
      const set = this.groupIndex.get(node.group);
      if (set) set.delete(id);
    }
    if (this.entryId !== null && this.deleted.has(this.entryId)) {
      // 入口被删：从存活节点里换一个最高层的当入口
      let best: string | null = null;
      let bestLevel = -1;
      for (const [nid, n] of this.nodes) {
        if (this.deleted.has(nid)) continue;
        if (n.level > bestLevel) {
          bestLevel = n.level;
          best = nid;
        }
      }
      this.entryId = best;
    }
  }

  /** 按分组删除：该组全部标记删除，返回删除数量 */
  removeGroup(group: string): number {
    const ids = this.groupIndex.get(group);
    if (!ids) return 0;
    for (const id of ids) {
      if (this.nodes.has(id) && !this.deleted.has(id)) this.deleted.add(id);
    }
    this.groupIndex.delete(group);
    return ids.size;
  }

  /** 墓碑比例超阈值（>25% 且 >64 个）时清墓碑全量重插 */
  maybeRebuild(): void {
    const live = this.size;
    if (this.deleted.size <= Math.max(64, live * 0.25)) return;
    const liveNodes: Array<[string, Int8Array, string | null]> = [];
    for (const [id, node] of this.nodes) {
      if (!this.deleted.has(id)) liveNodes.push([id, node.vec, node.group]);
    }
    this.nodes.clear();
    this.groupIndex.clear();
    this.entryId = null;
    this.maxLevel = -1;
    if (liveNodes.length === 0) this.dim = -1;
    for (const [id, vec, group] of liveNodes) this.add(id, vec, group);
  }

  /**
   * 近似最近邻搜索。查询支持 float32（与暴力扫 cosineQ8 同口径）或
   * int8（建图自检用）；维度不匹配返回空。score = 1 - dist ∈ [0, 2]。
   */
  search(
    query: readonly number[] | Int8Array,
    k: number,
  ): Array<{ id: string; group: string | null; score: number }> {
    if (this.entryId === null || k <= 0) return [];
    if (this.dim >= 0 && query.length !== this.dim) return [];
    let dist: (n: HnswNode) => number;
    if (query instanceof Int8Array) {
      const qNorm = this.normOf(query);
      if (qNorm === 0) return [];
      dist = (n: HnswNode) => {
        if (n.norm === 0) return 1;
        return 1 - int8Dot(query, n.vec) / (qNorm * n.norm);
      };
    } else {
      let qNormSq = 0;
      for (let i = 0; i < query.length; i += 1) {
        const v = query[i];
        qNormSq += v * v;
      }
      const qNorm = Math.sqrt(qNormSq);
      if (qNorm === 0 || !Number.isFinite(qNorm)) return [];
      dist = (n: HnswNode) => {
        if (n.norm === 0) return 1;
        let dot = 0;
        for (let i = 0; i < n.vec.length; i += 1) dot += query[i] * n.vec[i];
        return 1 - dot / (qNorm * n.norm);
      };
    }
    let ep = this.entryId;
    const entryNode = this.nodes.get(this.entryId)!;
    for (let l = entryNode.level; l > 0; l -= 1) {
      ep = this.greedyDescend(dist, ep, l);
    }
    const cands = this.searchLayer(dist, ep, 0, Math.max(this.efSearch, k));
    const hits: Array<{ id: string; group: string | null; score: number }> = [];
    for (const c of cands) {
      if (this.deleted.has(c.id)) continue;
      hits.push({
        id: c.id,
        group: this.nodes.get(c.id)!.group,
        score: 1 - c.dist,
      });
      if (hits.length >= k) break;
    }
    return hits;
  }

  // ---------------------------------------------------------------------------
  // 内部：距离与图遍历
  // ---------------------------------------------------------------------------

  /** 节点间距离 = 1 - int8 余弦（范数已预计算） */
  private distNN(a: HnswNode, b: HnswNode): number {
    if (a.norm === 0 || b.norm === 0) return 1;
    return 1 - int8Dot(a.vec, b.vec) / (a.norm * b.norm);
  }

  private normOf(v: Int8Array): number {
    return Math.sqrt(int8Dot(v, v));
  }

  private greedyDescend(
    dist: (n: HnswNode) => number,
    ep: string,
    layer: number,
  ): string {
    let cur = this.nodes.get(ep)!;
    let curDist = dist(cur);
    let improved = true;
    while (improved) {
      improved = false;
      const neighbors = cur.neighbors[layer] ?? [];
      for (const nb of neighbors) {
        if (this.deleted.has(nb)) continue;
        const nn = this.nodes.get(nb);
        if (!nn) continue;
        const d = dist(nn);
        if (d < curDist) {
          curDist = d;
          cur = nn;
          improved = true;
        }
      }
    }
    return cur.id;
  }

  private searchLayer(
    dist: (n: HnswNode) => number,
    ep: string,
    layer: number,
    ef: number,
  ): HnswDist[] {
    const startNode = this.nodes.get(ep)!;
    const startDist = dist(startNode);
    const visited = new Set<string>([ep]);
    const candidates = new MinHeap();
    const results = new MaxHeap();
    candidates.push({ id: ep, dist: startDist });
    if (!this.deleted.has(ep)) results.push({ id: ep, dist: startDist });
    while (candidates.size > 0) {
      const c = candidates.pop()!;
      if (c.dist > results.worst && results.size >= ef) break;
      const node = this.nodes.get(c.id)!;
      const neighbors = node.neighbors[layer] ?? [];
      for (const nb of neighbors) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        const nn = this.nodes.get(nb);
        if (!nn) continue;
        const d = dist(nn);
        if (this.deleted.has(nb)) {
          // 墓碑只作路径点扩展，不占结果槽位——否则删除多时存活命中数缩水
          candidates.push({ id: nb, dist: d });
          continue;
        }
        if (results.size < ef || d < results.worst) {
          candidates.push({ id: nb, dist: d });
          results.push({ id: nb, dist: d });
          if (results.size > ef) results.pop();
        }
      }
    }
    const out: HnswDist[] = [];
    while (results.size > 0) out.push(results.pop()!);
    out.sort((a, b) => a.dist - b.dist);
    return out;
  }

  /** 启发式选邻（Algorithm 4 简化版 + 补齐）：结果优先，兼顾距离多样性 */
  private selectNeighbors(cands: HnswDist[], m: number): HnswDist[] {
    const sorted = [...cands].sort((a, b) => a.dist - b.dist);
    const selected: HnswDist[] = [];
    for (const c of sorted) {
      if (selected.length >= m) break;
      const cn = this.nodes.get(c.id)!;
      let redundant = false;
      for (const s of selected) {
        const sn = this.nodes.get(s.id)!;
        if (this.distNN(sn, cn) < c.dist) {
          redundant = true;
          break;
        }
      }
      if (!redundant) selected.push(c);
    }
    // keepPrunedConnections：不足 m 时用被剪枝的候选补齐，保证连通度
    if (selected.length < m) {
      for (const c of sorted) {
        if (selected.length >= m) break;
        if (!selected.includes(c)) selected.push(c);
      }
    }
    return selected;
  }

  private shrink(node: HnswNode, layer: number, cap: number): void {
    const list = node.neighbors[layer];
    if (list.length <= cap) return;
    const cands = list
      .map((id) => {
        const n = this.nodes.get(id)!;
        return { id, dist: this.distNN(node, n) };
      })
      .sort((a, b) => a.dist - b.dist);
    const kept = this.selectNeighbors(cands, cap);
    node.neighbors[layer] = kept.map((c) => c.id);
  }

  private randomLevel(): number {
    const u = this.rng();
    if (u <= 0) return 0;
    return Math.floor(-Math.log(u) * this.mL);
  }
}

/**
 * VectorIndex 适配器：VectorChannel 可直接换用（vector.ts 接口）。
 * add 时把 float32 embedding 量化到 int8 建图；search 保持 float32
 * 查询直通（与 store 暴力扫的 cosineQ8 分数口径一致）。
 */
export class HnswVectorIndex implements VectorIndex {
  private readonly index: HnswIndex;

  constructor(opts: HnswOptions = {}) {
    this.index = new HnswIndex(opts);
  }

  add(records: readonly VectorRecord[]): void {
    for (const r of records) {
      if (!r || !Array.isArray(r.embedding) || r.embedding.length === 0) continue;
      this.index.add(r.id, quantizeVec(r.embedding));
    }
  }

  search(vector: readonly number[], limit: number): VectorHit[] {
    const k = Math.max(0, Math.min(limit, 8));
    return this.index
      .search(vector, k)
      .map((h) => ({ id: h.id, score: h.score }));
  }

  knn(vector: readonly number[], k: number): VectorHit[] {
    return this.search(vector, k);
  }
}
