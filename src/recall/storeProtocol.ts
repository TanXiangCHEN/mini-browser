import type { FilterCriteria } from './filters';
/** 落盘索引 worker 的消息协议：请求带自增 id，响应回传同一个 id */

export interface StoreDocument {
  id: string;
  url: string;
  title?: string;
  body?: string;
  lang?: string;
  /** <html lang> 属性值（缺省由 lang 补齐） */
  htmlLang?: string;
  /**
   * 页面自带的 <link rel="alternate" hreflang> 声明。
   * 只用来建立同内容的跨语言关联（正文之外信号），绝不合并不同语言的正文。
   */
  hreflang?: Array<{ hreflang: string; href: string }>;
  firstVisit?: number;
  lastVisit?: number;
  visits?: number;
  expiresAt?: number | null;
  /** 已有向量时直接用；缺失且主线程注入了 embed 时由主线程生成后传进来 */
  embedding?: number[];
  /**
   * 正文逐块向量，顺序与 `indexChunkTexts(body)` 严格一致。
   *
   * 和 `embedding` 并存、各有分工：
   * - `embedding`（标题 + 正文开头）管「标题锚点」，也就是用户记得标题的那类查询；
   * - `chunkEmbeddings` 管「正文深处的细节」，一块一个向量，查到了就说明细节真的进了索引。
   *
   * 缺省时只有整篇向量，行为与旧版完全一致（旧库 / 旧调用方不需要改）。
   */
  chunkEmbeddings?: number[][];
}

export interface StoreStats {
  /** 内容行数（同一正文只存一份） */
  documents: number;
  /** 别名（真实访问过的 URL）行数 */
  aliases: number;
  chunks: number;
  /** 正文载荷字节：length(body) + 向量 BLOB 字节 */
  bytes: number;
  /** 别名载荷字节：length(title) + length(url_canonical) */
  aliasBytes: number;
  /** SQLite 文件实际占用字节（page_count × page_size），用于观察索引体积变化 */
  dbBytes: number;
  userVersion: number;
}

export interface StoreCounts {
  documents: number;
  aliases: number;
  chunks: number;
  /** documents_fts + aliases_fts 的行数之和（读不到时为 -1） */
  ftsRows: number;
  docFtsRows: number;
  aliasFtsRows: number;
}

export interface StoreDocumentView {
  docId: string;
  urlCanonical: string;
  title: string;
  body: string;
  lang: string;
  /** <html lang> 属性值 */
  htmlLang: string;
  /** 同内容的跨语言版本组键；空串表示没有语言兄弟页（内容组退化为 docId） */
  langGroup: string;
  visitsTotal: number;
  aliasCount: number;
  simhash: string | null;
  expiresAt: number | null;
}

export interface StoreAliasView {
  docId: string;
  urlCanonical: string;
  title: string;
  visits: number;
  firstVisit: number;
  lastVisit: number;
}

/** 老库块向量重建：状态 / 分批取件 / 回写 / 收尾 */
export interface ChunkPlanStatus {
  /** 当前代码的块向量计划指纹 */
  current: string;
  /** 库里记录的指纹；空串表示旧库从未记录过 */
  stored: string;
  /** true = 库里存在按旧计划建的块向量，需要迁移 */
  stale: boolean;
}

export interface ChunkRebuildDoc {
  id: string;
  body: string;
  /** 主标题；整篇向量按「标题 + 正文」重建，必须带出来 */
  title: string;
  /** 分块前的正文指纹，回写时用来识别「取件后正文又被改了」 */
  simhash: string | null;
}

export interface ChunkRebuildBatch {
  docs: ChunkRebuildDoc[];
  /** 已扫到文档表末尾 */
  done: boolean;
}

export interface ChunkVecUpdate {
  id: string;
  simhash: string | null;
  /** 按 ordinal 对齐；没有向量的位置为 null */
  vectors: Array<number[] | null>;
  /** 整篇向量；null = 本次不更新 document_vecs */
  docVector: number[] | null;
}

export interface ChunkRebuildResult {
  /** 本次累计重建的文档数 */
  migrated: number;
  /** false = 有文档在取件后正文被改写，本轮没收尾，需再扫一遍 */
  complete: boolean;
}

/** 行为日志写入项；ts 缺省由存储层取当前时间 */
export interface BehaviorRecord {
  url: string;
  queryHash: string;
  /** 本次查询中该 URL 被展示的次数，默认 1 */
  shown?: number;
  /** 是否被点击（0/1 或布尔），默认 0 */
  clicked?: number | boolean;
  ts?: number;
}

/** 行为日志的 CTR 聚合结果；没有记录时 ctr 为 null */
export interface BehaviorCtr {
  url: string;
  shown: number;
  clicked: number;
  ctr: number | null;
}

export type StoreRequestBody =
  | { type: 'ping' }
  | { type: 'upsert'; docs: StoreDocument[] }
  | { type: 'flush' }
  | { type: 'searchFts'; query: string; limit: number; locale?: string; filter?: FilterCriteria }
  | { type: 'searchHost'; host: string; limit: number }
  | {
      type: 'searchVec';
      vector: number[];
      limit: number;
      filter?: FilterCriteria;
      /** 本次查询的余弦下限（按语种）；缺省用 worker 的全局下限 */
      minVecScore?: number;
      /**
       * 子查询校验：查询拆成两半后各自的最低证据分。
       * 同一篇内容必须每一半都过线，才允许作为语义候选。
       */
      /**
       * 子查询证据：向量相似度不足时，短半句还可以用「标题字面」兜底。
       * 标题没有独立向量，整篇向量里标题权重会被正文开头稀释，
       * 只靠余弦会把「标题 + 正文深处」这类真答案误杀（holdout3 法语实测）。
       */
      checks?: Array<{ vector: number[]; minScore: number; text?: string }>;
    }
  | { type: 'cleanup'; now?: number }
  | { type: 'deleteAlias'; value: string }
  | { type: 'stats' }
  | { type: 'behavior.record'; entry: BehaviorRecord }
  | { type: 'behavior.ctr'; urls: string[] }
  | { type: 'chunkRebuild.status' }
  | { type: 'chunkRebuild.next'; limit: number }
  | { type: 'chunkRebuild.apply'; docs: ChunkVecUpdate[] }
  | { type: 'chunkRebuild.finish' }
  | { type: 'close' }
  | { type: 'debug.setUserVersion'; value: number }
  | { type: 'debug.integrityCheck' }
  | { type: 'debug.enforceQuota'; value: number }
  | { type: 'debug.getDocument'; value: string }
  | { type: 'debug.listAliases'; value: string }
  | { type: 'debug.counts' };

export type StoreRequest = StoreRequestBody & { id: number };

export type StoreResponse =
  | { id: number; ok: true; result: unknown }
  | {
      id: number;
      ok: false;
      /** 完整错误消息（启动保护错误会携带隔离路径与恢复步骤） */
      error: string;
      /** 原错误名（如 IndexStartupError / SqliteError），主线程据此还原 */
      errorName?: string;
      /** SQLite 错误码（如 SQLITE_ERROR），便于分类 */
      errorCode?: string;
    };
