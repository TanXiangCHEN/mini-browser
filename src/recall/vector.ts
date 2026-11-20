import type {
  RecallCandidate,
  RecallChannel,
  RecallSearchContext,
} from "./types";

export interface VectorRecord {
  id: string;
  url: string;
  title: string;
  body?: string;
  embedding: number[];
}

export interface VectorHit {
  id: string;
  score: number;
}

/** 预留 HNSW 替换点：实现该接口即可接进通道 */
export interface VectorIndex {
  add(records: readonly VectorRecord[]): void;
  search(vector: readonly number[], limit: number): VectorHit[];
  knn(vector: readonly number[], k: number): VectorHit[];
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  // 维度不一致说明库里是旧模型的向量，静默按 min 截断会算出无意义的分数
  if (a.length !== b.length) return 0;
  const n = a.length;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 暴力余弦实现（Top k），后续可用 HNSW 实现同一 VectorIndex 接口替换 */
export class BruteForceVectorIndex implements VectorIndex {
  private readonly records: VectorRecord[] = [];

  add(records: readonly VectorRecord[]): void {
    for (const r of records) {
      if (!r || !Array.isArray(r.embedding)) continue;
      this.records.push({
        ...r,
        embedding: [...r.embedding],
      });
    }
  }

  get size(): number {
    return this.records.length;
  }

  search(vector: readonly number[], limit: number): VectorHit[] {
    const k = Math.max(0, Math.min(limit, 8));
    if (k === 0) return [];
    return this.records
      .map((r) => ({ id: r.id, score: cosineSimilarity(vector, r.embedding) }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .slice(0, k);
  }

  knn(vector: readonly number[], k: number): VectorHit[] {
    return this.search(vector, k);
  }
}

export type EmbedFn = (text: string) => number[];

/** 真实 embedding 模型推理是异步的（ONNX session.run 返回 Promise） */
export type AsyncEmbedFn = (text: string) => Promise<number[]>;

/** 落盘索引同时接受同步假向量（测试用）与异步真模型（demo / eval 用） */
export type MaybeAsyncEmbedFn = EmbedFn | AsyncEmbedFn;

export interface VectorDocument {
  id: string;
  url: string;
  title: string;
  body?: string;
  /** 不提供时用 embed(title + body) 生成 */
  embedding?: number[];
}

export class VectorChannel implements RecallChannel {
  readonly name = "vec" as const;
  private readonly meta = new Map<string, { url: string; title: string }>();

  constructor(
    private readonly embed: EmbedFn,
    private readonly index: VectorIndex = new BruteForceVectorIndex(),
  ) {}

  addDocuments(docs: readonly VectorDocument[]): void {
    const records: VectorRecord[] = [];
    for (const doc of docs) {
      if (!doc || typeof doc.id !== "string") continue;
      const embedding =
        doc.embedding ?? this.embed(`${doc.title ?? ""} ${doc.body ?? ""}`.trim());
      this.meta.set(doc.id, { url: doc.url, title: doc.title });
      records.push({
        id: doc.id,
        url: doc.url,
        title: doc.title,
        body: doc.body,
        embedding,
      });
    }
    this.index.add(records);
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    const limit = Math.max(0, Math.min(ctx.limit, 8));
    if (limit === 0) return Promise.resolve([]);

    const queryVec = this.embed(query);
    const hits = this.index.search(queryVec, limit);

    const candidates = hits.map((hit) => {
      const meta = this.meta.get(hit.id);
      return {
        id: hit.id,
        source: "vec" as const,
        url: meta?.url ?? "",
        title: meta?.title ?? "",
        score: hit.score,
      };
    });

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.url !== b.url) return a.url < b.url ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return Promise.resolve(candidates);
  }
}
