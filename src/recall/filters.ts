/**
 * Roaring Bitmap 元数据过滤（P0-1，对应 Libro/LSC'24 的 filter masks）。
 *
 * 位图索引按维度（访问时间窗 / 访问次数档 / 域名 / 语言）预构建，
 * 维度内取 UNION、维度间取 AND，毫秒级组合出过滤掩码；
 * fts/vec 通道在召回时按掩码过滤并填满 k（fill-k），掩码缺失维度即不过滤。
 *
 * RoaringBitmap 为纯 TS 实现：uint32 按高 16 位分桶（container key），
 * 桶内数组容器（< 4096 个值，二分插入）与位图容器（4096 × 16bit 词），
 * 超过 4096 自动转位图容器——与 CRoaring 的容器策略一致（不含 run 容器）。
 */

// ---------------------------------------------------------------------------
// RoaringBitmap
// ---------------------------------------------------------------------------

const ARRAY_MAX = 4096;
const BITSET_WORDS = 4096; // 4096 词 × 16 bit = 65536 个取值 / 桶

type ArrayContainer = { kind: 'array'; values: number[] }; // 升序 uint16
type BitsetContainer = { kind: 'bitset'; words: Uint16Array };
type Container = ArrayContainer | BitsetContainer;

function popcount16(w: number): number {
  const lo = w & 0xff;
  const hi = (w >>> 8) & 0xff;
  // 经典 4 步 popcount（单字节）
  const pc = (b: number): number => {
    b = b - ((b >> 1) & 0x55);
    b = (b & 0x33) + ((b >> 2) & 0x33);
    b = (b + (b >> 4)) & 0x0f;
    return b;
  };
  return pc(lo) + pc(hi);
}

function arrayToBitset(c: { values: number[] }): BitsetContainer {
  const words = new Uint16Array(BITSET_WORDS);
  for (const v of c.values) words[v >> 4] |= 1 << (v & 15);
  return { kind: 'bitset', words };
}

function wordsOf(c: Container): Uint16Array {
  if (c.kind === 'bitset') return c.words;
  return arrayToBitset(c).words;
}

function cloneContainer(c: Container): Container {
  return c.kind === 'array'
    ? { kind: 'array', values: [...c.values] }
    : { kind: 'bitset', words: new Uint16Array(c.words) };
}

function containerAdd(c: Container, v: number): Container {
  if (c.kind === 'array') {
    const vs = c.values;
    let lo = 0;
    let hi = vs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (vs[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    if (vs[lo] === v) return c;
    vs.splice(lo, 0, v);
    return vs.length > ARRAY_MAX ? arrayToBitset(c) : c;
  }
  c.words[v >> 4] |= 1 << (v & 15);
  return c;
}

function containerHas(c: Container, v: number): boolean {
  if (c.kind === 'array') {
    const vs = c.values;
    let lo = 0;
    let hi = vs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (vs[mid] === v) return true;
      if (vs[mid] < v) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  }
  return (c.words[v >> 4] & (1 << (v & 15))) !== 0;
}

function containerRemove(c: Container, v: number): Container {
  if (c.kind === 'array') {
    const vs = c.values;
    let lo = 0;
    let hi = vs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (vs[mid] === v) {
        vs.splice(mid, 1);
        break;
      }
      if (vs[mid] < v) lo = mid + 1;
      else hi = mid - 1;
    }
    return c;
  }
  c.words[v >> 4] &= ~(1 << (v & 15));
  return c;
}

function containerCardinality(c: Container): number {
  if (c.kind === 'array') return c.values.length;
  let n = 0;
  for (let i = 0; i < c.words.length; i += 1) n += popcount16(c.words[i]);
  return n;
}

function containerOr(a: Container, b: Container): Container {
  if (a.kind === 'array' && b.kind === 'array') {
    const merged: number[] = [];
    let i = 0;
    let j = 0;
    const av = a.values;
    const bv = b.values;
    while (i < av.length && j < bv.length) {
      if (av[i] === bv[j]) {
        merged.push(av[i]);
        i += 1;
        j += 1;
      } else if (av[i] < bv[j]) {
        merged.push(av[i]);
        i += 1;
      } else {
        merged.push(bv[j]);
        j += 1;
      }
    }
    while (i < av.length) merged.push(av[i++]);
    while (j < bv.length) merged.push(bv[j++]);
    return merged.length > ARRAY_MAX
      ? arrayToBitset({ values: merged })
      : { kind: 'array', values: merged };
  }
  const ab = wordsOf(a);
  const bb = wordsOf(b);
  const words = new Uint16Array(BITSET_WORDS);
  for (let i = 0; i < BITSET_WORDS; i += 1) words[i] = ab[i] | bb[i];
  return { kind: 'bitset', words };
}

function containerAnd(a: Container, b: Container): Container {
  if (a.kind === 'array' && b.kind === 'array') {
    const av = a.values;
    const bv = b.values;
    const out: number[] = [];
    let i = 0;
    let j = 0;
    while (i < av.length && j < bv.length) {
      if (av[i] === bv[j]) {
        out.push(av[i]);
        i += 1;
        j += 1;
      } else if (av[i] < bv[j]) i += 1;
      else j += 1;
    }
    return { kind: 'array', values: out };
  }
  if (a.kind === 'array' || b.kind === 'array') {
    // 数组 ∩ 位图：沿数组侧逐值测位
    const arr = a.kind === 'array' ? a.values : (b as { values: number[] }).values;
    const bs = a.kind === 'bitset' ? a.words : wordsOf(b);
    const values = arr.filter((v) => (bs[v >> 4] & (1 << (v & 15))) !== 0);
    return { kind: 'array', values };
  }
  const words = new Uint16Array(BITSET_WORDS);
  for (let i = 0; i < BITSET_WORDS; i += 1) words[i] = a.words[i] & b.words[i];
  return { kind: 'bitset', words };
}

function containerAndNot(a: Container, b: Container): Container {
  if (a.kind === 'array') {
    const values =
      b.kind === 'array'
        ? a.values.filter((v) => !containerHas(b, v))
        : a.values.filter((v) => (b.words[v >> 4] & (1 << (v & 15))) === 0);
    return { kind: 'array', values };
  }
  const words = new Uint16Array(a.words);
  if (b.kind === 'bitset') {
    for (let i = 0; i < BITSET_WORDS; i += 1) words[i] &= ~b.words[i];
  } else {
    for (const v of b.values) words[v >> 4] &= ~(1 << (v & 15));
  }
  return { kind: 'bitset', words };
}

function containerValues(c: Container): number[] {
  if (c.kind === 'array') return c.values;
  const out: number[] = [];
  for (let i = 0; i < c.words.length; i += 1) {
    const w = c.words[i];
    if (w === 0) continue;
    for (let bit = 0; bit < 16; bit += 1) {
      if ((w & (1 << bit)) !== 0) out.push(i * 16 + bit);
    }
  }
  return out;
}

export class RoaringBitmap {
  private readonly containers = new Map<number, Container>();

  static fromValues(values: Iterable<number>): RoaringBitmap {
    const bm = new RoaringBitmap();
    for (const v of values) bm.add(v);
    return bm;
  }

  add(x: number): void {
    if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) {
      throw new Error(`RoaringBitmap.add 非法取值：${x}`);
    }
    const key = x >>> 16;
    const cur = this.containers.get(key) ?? { kind: 'array' as const, values: [] };
    this.containers.set(key, containerAdd(cur, x & 0xffff));
  }

  remove(x: number): void {
    if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) return;
    const key = x >>> 16;
    const cur = this.containers.get(key);
    if (!cur) return;
    this.containers.set(key, containerRemove(cur, x & 0xffff));
  }

  has(x: number): boolean {
    if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) return false;
    const cur = this.containers.get(x >>> 16);
    return cur !== undefined && containerHas(cur, x & 0xffff);
  }

  get cardinality(): number {
    let n = 0;
    for (const c of this.containers.values()) n += containerCardinality(c);
    return n;
  }

  toArray(): number[] {
    const keys = [...this.containers.keys()].sort((a, b) => a - b);
    const out: number[] = [];
    for (const key of keys) {
      for (const v of containerValues(this.containers.get(key)!)) {
        out.push((key << 16) + v);
      }
    }
    return out;
  }

  and(other: RoaringBitmap): RoaringBitmap {
    const out = new RoaringBitmap();
    for (const [key, a] of this.containers) {
      const b = other.containers.get(key);
      if (!b) continue;
      const r = containerAnd(a, b);
      if (containerCardinality(r) > 0) out.containers.set(key, r);
    }
    return out;
  }

  or(other: RoaringBitmap): RoaringBitmap {
    const out = new RoaringBitmap();
    for (const [key, a] of this.containers) out.containers.set(key, cloneContainer(a));
    for (const [key, b] of other.containers) {
      const a = out.containers.get(key);
      out.containers.set(key, a ? containerOr(a, b) : cloneContainer(b));
    }
    return out;
  }

  andNot(other: RoaringBitmap): RoaringBitmap {
    const out = new RoaringBitmap();
    for (const [key, a] of this.containers) {
      const b = other.containers.get(key);
      out.containers.set(key, b ? containerAndNot(a, b) : cloneContainer(a));
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// 过滤条件与 doc 级元数据索引
// ---------------------------------------------------------------------------

export type TimeWindow = 'today' | 'week' | 'month';

export interface FilterCriteria {
  /** 滚动时间窗：24 小时内 / 7 天内 / 30 天内 */
  timeWindow?: TimeWindow;
  /** 访问次数下限（documents.visits_total ≥ 该值） */
  minVisits?: number;
  /** 精确域名（小写；同一内容的别名可落在多个域名位图里） */
  host?: string;
  /** 语言前缀（zh / en，来自 documents.lang） */
  lang?: string;
}

export interface DocMetaRow {
  id: string;
  /** 最近访问时间（ms） */
  lastSeen: number;
  visits: number;
  lang: string;
  hosts: string[];
}

/** 过滤掩码：caller 用 doc id 做成员测试 */
export interface DocMask {
  hasDoc(id: string): boolean;
  cardinality(): number;
}

class DocMaskImpl implements DocMask {
  constructor(
    private readonly bitmap: RoaringBitmap,
    private readonly numByDoc: Map<string, number>,
  ) {}

  hasDoc(id: string): boolean {
    const num = this.numByDoc.get(id);
    return num !== undefined && this.bitmap.has(num);
  }

  cardinality(): number {
    return this.bitmap.cardinality;
  }
}

const REBUILD_TTL_MS = 60_000;

interface BuiltState {
  at: number;
  numByDoc: Map<string, number>;
  timeBuckets: RoaringBitmap[]; // [24h 内, 24h–7d, 7d–30d, 更早]
  hostMasks: Map<string, RoaringBitmap>;
  langMasks: Map<string, RoaringBitmap>;
  visitTiers: Map<number, RoaringBitmap>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class MetadataFilterIndex {
  private readonly meta = new Map<string, DocMetaRow>();
  private built: BuiltState | null = null;
  private dirty = true;

  addDoc(row: DocMetaRow): void {
    this.meta.set(row.id, row);
    this.dirty = true;
  }

  removeDoc(id: string): void {
    if (this.meta.delete(id)) this.dirty = true;
  }

  markDirty(): void {
    this.dirty = true;
  }

  get docCount(): number {
    return this.meta.size;
  }

  /**
   * 组合过滤掩码：维度内 UNION、维度间 AND。
   * 无有效条件返回 null（不过滤）；条件命中为空时返回空掩码（全排除）。
   */
  composeMask(criteria: FilterCriteria, now: number): DocMask | null {
    const state = this.ensureFresh(now);
    if (!state) return null;
    const parts: RoaringBitmap[] = [];
    if (criteria.timeWindow) {
      // 维度内 UNION（Libro：周六 ∪ 周日 = 周末掩码）；互斥桶合并成单一时间掩码
      const buckets = state.timeBuckets;
      const span = criteria.timeWindow === 'today' ? 1 : criteria.timeWindow === 'week' ? 2 : 3;
      let timeMask = buckets[0];
      for (let i = 1; i < span; i += 1) timeMask = timeMask.or(buckets[i]);
      parts.push(timeMask);
    }
    if (typeof criteria.minVisits === 'number' && criteria.minVisits > 0) {
      const t = Math.floor(criteria.minVisits);
      let tier = state.visitTiers.get(t);
      if (!tier) {
        tier = new RoaringBitmap();
        for (const [docId, row] of this.meta) {
          if (row.visits >= t) {
            const num = state.numByDoc.get(docId);
            if (num !== undefined) tier.add(num);
          }
        }
        state.visitTiers.set(t, tier);
      }
      parts.push(tier);
    }
    if (typeof criteria.host === 'string' && criteria.host !== '') {
      const m = state.hostMasks.get(criteria.host.toLowerCase());
      if (!m) return emptyMask(state.numByDoc);
      parts.push(m);
    }
    if (typeof criteria.lang === 'string' && criteria.lang !== '') {
      const m = state.langMasks.get(criteria.lang.toLowerCase());
      if (!m) return emptyMask(state.numByDoc);
      parts.push(m);
    }
    if (parts.length === 0) return null;
    let acc = parts[0];
    for (let i = 1; i < parts.length; i += 1) acc = acc.and(parts[i]);
    return new DocMaskImpl(acc, state.numByDoc);
  }

  private ensureFresh(now: number): BuiltState | null {
    if (this.meta.size === 0) return null;
    if (!this.dirty && this.built && now - this.built.at < REBUILD_TTL_MS) {
      return this.built;
    }
    const numByDoc = new Map<string, number>();
    const docByNum = new Map<number, string>();
    let next = 0;
    for (const id of this.meta.keys()) {
      numByDoc.set(id, next);
      docByNum.set(next, id);
      next += 1;
    }
    // 时间桶：滚动窗口，互斥桶 [24h 内, 24h–7d, 7d–30d, 更早]，组合时取 UNION
    const b0 = new RoaringBitmap();
    const b1 = new RoaringBitmap();
    const b2 = new RoaringBitmap();
    const b3 = new RoaringBitmap();
    const hostMasks = new Map<string, RoaringBitmap>();
    const langMasks = new Map<string, RoaringBitmap>();
    for (const [docId, row] of this.meta) {
      const num = numByDoc.get(docId)!;
      const age = now - row.lastSeen;
      if (age < DAY_MS) b0.add(num);
      else if (age < 7 * DAY_MS) b1.add(num);
      else if (age < 30 * DAY_MS) b2.add(num);
      else b3.add(num);
      for (const host of row.hosts) {
        const key = host.toLowerCase();
        let m = hostMasks.get(key);
        if (!m) {
          m = new RoaringBitmap();
          hostMasks.set(key, m);
        }
        m.add(num);
      }
      const lang = row.lang.toLowerCase();
      if (lang !== '') {
        let m = langMasks.get(lang);
        if (!m) {
          m = new RoaringBitmap();
          langMasks.set(lang, m);
        }
        m.add(num);
      }
    }
    this.built = {
      at: now,
      numByDoc,
      timeBuckets: [b0, b1, b2, b3],
      hostMasks,
      langMasks,
      visitTiers: new Map<number, RoaringBitmap>(),
    };
    this.dirty = false;
    return this.built;
  }
}

function emptyMask(numByDoc: Map<string, number>): DocMask {
  return new DocMaskImpl(new RoaringBitmap(), numByDoc);
}
