import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { cwd } from 'node:process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { RecallCandidate, RecallChannel, RecallSearchContext } from './types';
import type { MaybeAsyncEmbedFn } from './vector';
import {
  DEFAULT_HNSW_MIN_NODES,
  DEFAULT_MIN_FTS_SCORE,
  DEFAULT_MIN_VEC_SCORE,
} from './persistentStore';
import { minVecScoreForQuery } from './vecConfig';
import { chunkEmbeddingTexts } from './chunking';
import { splitQueryHalves, subQueryFloor } from './subQuery';
import type {
  BehaviorCtr,
  BehaviorRecord,
  ChunkPlanStatus,
  ChunkRebuildBatch,
  ChunkRebuildResult,
  ChunkVecUpdate,
  StoreAliasView,
  StoreCounts,
  StoreDocument,
  StoreDocumentView,
  StoreRequestBody,
  StoreRequest,
  StoreResponse,
  StoreStats,
} from './storeProtocol';

export interface PersistentIndexOptions {
  /** SQLite 文件路径（必填） */
  dbPath: string;
  /** 逻辑载荷字节上限；0/缺省表示不限制 */
  maxBytes?: number;
  /** 正文命中时每个内容最多展开多少个别名（默认 3） */
  maxAliasesPerDoc?: number;
  /** FTS 候选的最低分阈值，低于该值直接丢弃（默认 DEFAULT_MIN_FTS_SCORE） */
  minFtsScore?: number;
  /** 向量候选的最低余弦分，低于该值直接丢弃（默认 DEFAULT_MIN_VEC_SCORE） */
  minVecScore?: number;
  /** 块级证据额外门槛（缺省取 vecConfig 标定值；标定扫描时显式传） */
  chunkVecMargin?: number;
  /**
   * embedding 模型指纹（如 `bge-small-zh-v1.5@512`）。
   * 与库内记录不一致时清空旧向量（保留正文与 FTS），避免用 384 维向量去比 512 维查询。
   */
  embedModelId?: string;
  /** 当前 embedding 维度；用于开库时校验 `length(vec) - 4`，清掉维度不符的历史向量 */
  embedDim?: number;
  /** 启用 HNSW 近邻图的向量文档数阈值（默认 DEFAULT_HNSW_MIN_NODES，0 = 禁用） */
  hnswMinNodes?: number;
  /** 生成查询向量与文档向量；支持同步假向量与异步真模型 */
  embed?: MaybeAsyncEmbedFn;
  /**
   * 批量查询向量（可选）。给了就在拆子查询时一次编码「整查询 + 两个半句」，
   * 省掉两次串行推理；没给则逐条 await，行为不变。
   */
  embedMany?: (texts: readonly string[]) => Promise<number[][]>;
  /** 覆盖 worker 入口（测试/打包时需要） */
  workerFile?: string;
  /** worker 启动参数，默认用 tsx 加载 TS 入口 */
  execArgv?: string[];
}

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
}

function abortError(): Error {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

/** 默认入口：同目录的 .mjs 包装（内部注册 tsx loader 后加载 storeWorker.ts） */
function defaultWorkerFile(): string {
  try {
    const candidate = join(dirname(fileURLToPath(import.meta.url)), 'storeWorker.entry.mjs');
    if (existsSync(candidate)) return candidate;
  } catch {
    // import.meta.url 不可用时走下面的回退
  }
  return resolve(cwd(), 'src/recall/storeWorker.entry.mjs');
}

/**
 * 主线程句柄：只通过消息协议访问落盘索引，自身不持有 SQLite 连接。
 *
 * 与纯内存 worker 不同，abort 只释放 pending 并 reject，绝不 terminate：
 * 硬杀写者可能打断事务，让已提交数据冒风险。
 */
export class PersistentIndex {
  /** 供编排器直接使用的两个通道 */
  readonly fts: RecallChannel;
  readonly vec: RecallChannel;

  private readonly embed: MaybeAsyncEmbedFn | undefined;
  private readonly embedMany: ((texts: readonly string[]) => Promise<number[][]>) | undefined;
  private readonly workerFile: string;
  private readonly execArgv: string[];
  /** 显式传了 minVecScore 就固定用它（eval `--min-vec` 扫阈值），否则按查询语种取 */
  private readonly fixedMinVecScore: number | undefined;

  private worker: Worker | null;
  private nextId = 0;
  private readonly pending = new Map<number, PendingEntry>();
  private readonly readyPromise: Promise<void>;
  /** 老库块向量重建的进行中任务（重复调用复用同一个 Promise） */
  private chunkBackfill: Promise<number> | null = null;
  private closed = false;

  constructor(opts: PersistentIndexOptions) {
    if (typeof opts.dbPath !== 'string' || opts.dbPath.trim() === '') {
      throw new Error('PersistentIndex 需要 dbPath');
    }
    this.embed = opts.embed;
    this.embedMany = opts.embedMany;
    this.workerFile = opts.workerFile ?? defaultWorkerFile();
    this.execArgv = opts.execArgv ?? ['--import', 'tsx'];
    this.fixedMinVecScore = opts.minVecScore;

    this.worker = new Worker(this.workerFile, {
      workerData: {
        dbPath: opts.dbPath,
        maxBytes: opts.maxBytes ?? 0,
        maxAliasesPerDoc: opts.maxAliasesPerDoc ?? 3,
        minFtsScore: opts.minFtsScore ?? DEFAULT_MIN_FTS_SCORE,
        minVecScore: opts.minVecScore ?? DEFAULT_MIN_VEC_SCORE,
        ...(typeof opts.chunkVecMargin === 'number' ? { chunkVecMargin: opts.chunkVecMargin } : {}),
        embedModelId: opts.embedModelId ?? '',
        embedDim: opts.embedDim ?? 0,
        hnswMinNodes: opts.hnswMinNodes ?? DEFAULT_HNSW_MIN_NODES,
      },
      execArgv: this.execArgv,
    });
    const worker = this.worker;
    worker.on('message', (msg: StoreResponse) => this.handleMessage(msg));
    worker.on('error', (err: Error) => this.handleFatal(err));
    worker.on('exit', (code: number) => {
      if (code !== 0) this.handleFatal(new Error(`store worker exited (code ${code})`));
    });

    this.readyPromise = this.send({ type: 'ping' }).then(
      () => undefined,
      (err: unknown) => {
        throw err instanceof Error ? err : new Error(String(err));
      },
    );
    this.readyPromise.catch(() => {});

    this.fts = {
      name: 'fts',
      search: (query: string, ctx: RecallSearchContext) => this.searchFts(query, ctx),
    };
    this.vec = {
      name: 'vec',
      search: (query: string, ctx: RecallSearchContext) => this.searchVec(query, ctx),
    };
  }

  async ready(): Promise<void> {
    await this.readyPromise;
  }

  // -------------------------------------------------------------------------
  // 写入 / 维护
  // -------------------------------------------------------------------------

  /** 主线程补向量后转发；worker 内部按 200 条 / 500ms 批量提交 */
  async upsertDocuments(docs: readonly StoreDocument[]): Promise<number> {
    const prepared: StoreDocument[] = [];
    for (const doc of docs) {
      if (!doc || typeof doc.id !== 'string' || typeof doc.url !== 'string') {
        continue;
      }
      const item: StoreDocument = { ...doc };
      if (Array.isArray(doc.embedding) && doc.embedding.length > 0) {
        item.embedding = [...doc.embedding];
      } else if (this.embed) {
        // 真模型是异步推理；await 同步假向量也不会改变行为
        item.embedding = await this.embed(`${doc.title ?? ''} ${doc.body ?? ''}`.trim());
      }
      /**
       * 正文逐块向量：一块一个。缺了这一步，正文 1000 字之后的细节
       * 就永远进不了向量（整篇向量只看得到开头），实测 holdout4 深处档会掉到 59.63%。
       * 调用方自带 chunkEmbeddings 时直接用，避免重复推理。
       */
      if (this.embed && !Array.isArray(doc.chunkEmbeddings)) {
        const plan = chunkEmbeddingTexts(doc.body ?? '');
        if (plan.length > 0) {
          const chunkEmbeddings: number[][] = [];
          // 均匀采样：ordinal 可能跳号，按原块序号落位，空位留给字面通道
          for (const item of plan) {
            chunkEmbeddings[item.ordinal] = await this.embed(item.text);
          }
          item.chunkEmbeddings = chunkEmbeddings;
        }
      }
      prepared.push(item);
    }
    if (prepared.length === 0) return 0;
    await this.send({ type: 'upsert', docs: prepared });
    return prepared.length;
  }

  /**
   * 老库块向量重建：把按旧覆盖（16 块）建的块向量，按当前分档
   * （短文 16 / ≥3500 字长文 32）逐批补齐。
   *
   * 为什么不在开库时直接做：worker 里没有 embedding 模型，推理只能留在主线程；
   * 而全库重算会顶破冷启动预算。这里由调用方在 `ready()` 之后以「后台任务」触发，
   * 不阻塞启动；每篇文档整体替换，重建期间不会出现同一篇内容新旧向量混用。
   *
   * 幂等：库里计划指纹已是最新时直接返回 0；重复调用复用同一个 Promise。
   * 中断（进程退出）后计划指纹仍未落盘，下次启动会从剩余文档继续。
   */
  async reindexChunkVectors(): Promise<number> {
    if (this.closed || !this.embed) return 0;
    if (this.chunkBackfill) return this.chunkBackfill;
    const task = this.runChunkBackfill().finally(() => {
      this.chunkBackfill = null;
    });
    this.chunkBackfill = task;
    return task;
  }

  private async runChunkBackfill(): Promise<number> {
    const embed = this.embed;
    if (!embed) return 0;
    const status = await this.send<ChunkPlanStatus>({ type: 'chunkRebuild.status' });
    if (!status.stale) return 0;
    console.log(
      `[chunk] 检测到旧块向量计划（${status.stored || '未记录'} → ${status.current}），开始后台重建…`,
    );
    let migrated = 0;
    // 重建期间正文被改写时，本轮收尾会拒绝落计划指纹；最多再扫两遍，避免无限循环
    for (let pass = 0; pass < 3; pass += 1) {
      for (;;) {
        if (this.closed) return migrated;
        const batch = await this.send<ChunkRebuildBatch>({
          type: 'chunkRebuild.next',
          limit: 8,
        });
        if (batch.docs.length > 0) {
          const updates: ChunkVecUpdate[] = [];
          for (const doc of batch.docs) {
            const plan = chunkEmbeddingTexts(doc.body ?? '');
            const texts = plan.map((item) => item.text);
            let vecs: number[][] = [];
            if (texts.length > 0) {
              if (this.embedMany) {
                vecs = await this.embedMany(texts);
              } else {
                for (const text of texts) vecs.push(await embed(text));
              }
            }
            const size = plan.length > 0 ? plan[plan.length - 1].ordinal + 1 : 0;
            const vectors: Array<number[] | null> = new Array(size).fill(null);
            plan.forEach((item, i) => {
              const vec = vecs[i];
              vectors[item.ordinal] = Array.isArray(vec) && vec.length > 0 ? vec : null;
            });
            // 整篇向量与 upsert 同口径：标题 + 正文（embed 内部做长度截断）
            const docText = `${doc.title ?? ''} ${doc.body ?? ''}`.trim();
            const docVec = docText === '' ? null : await embed(docText);
            updates.push({
              id: doc.id,
              simhash: doc.simhash,
              vectors,
              docVector: Array.isArray(docVec) && docVec.length > 0 ? docVec : null,
            });
          }
          migrated = await this.send<number>({ type: 'chunkRebuild.apply', docs: updates });
        }
        if (batch.done) break;
        // 让出事件循环：重建是后台任务，不能把交互查询堵在这条循环后面
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const result = await this.send<ChunkRebuildResult>({ type: 'chunkRebuild.finish' });
      migrated = result.migrated;
      if (result.complete) return migrated;
      console.warn('[chunk] 有内容在重建期间被改写，重新扫描一遍…');
    }
    return migrated;
  }

  async flush(): Promise<void> {
    await this.send({ type: 'flush' });
  }

  async cleanup(nowMs?: number): Promise<void> {
    await this.send(
      typeof nowMs === 'number' ? { type: 'cleanup', now: nowMs } : { type: 'cleanup' },
    );
  }

  /** 删除单个别名；若该内容还有其他别名则保留正文与向量 */
  async deleteAlias(url: string): Promise<boolean> {
    const result = await this.send<boolean>({ type: 'deleteAlias', value: url });
    return result === true;
  }

  async stats(): Promise<StoreStats> {
    const result = await this.send<StoreStats>({ type: 'stats' });
    return result;
  }

  // -------------------------------------------------------------------------
  // 行为日志（排序层 CTR 特征的数据来源）
  // -------------------------------------------------------------------------

  /** 写入一条曝光/点击记录，返回该 URL 聚合后的计数 */
  async recordBehavior(entry: BehaviorRecord): Promise<BehaviorCtr> {
    const result = await this.send<BehaviorCtr>({
      type: 'behavior.record',
      entry,
    });
    return result;
  }

  /** 批量聚合曝光/点击；无记录的 URL 返回 shown=0/clicked=0/ctr=null */
  async ctrFor(urls: readonly string[]): Promise<BehaviorCtr[]> {
    const result = await this.send<BehaviorCtr[]>({
      type: 'behavior.ctr',
      urls: [...urls],
    });
    return Array.isArray(result) ? result : [];
  }

  // -------------------------------------------------------------------------
  // 查询
  // -------------------------------------------------------------------------

  private async searchFts(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== 'string' || query.trim() === '') {
      return [];
    }
    const limit = Math.max(0, Math.min(ctx.limit, 8));
    if (limit === 0) return [];
    const result = await this.send<RecallCandidate[]>(
      { type: 'searchFts', query, limit, locale: ctx.locale, filter: ctx.filter },
      ctx.signal,
    );
    return Array.isArray(result) ? result : [];
  }

  private async searchVec(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== 'string' || query.trim() === '') {
      return [];
    }
    const limit = Math.max(0, Math.min(ctx.limit, 8));
    if (limit === 0) return [];
    if (!this.embed) return [];
    /**
     * 长查询拆两半做交叉校验：两半必须落在同一篇内容里。
     * 这是拦「标题A 标题B」跨主题合取的关键——只讲到 A 的页面会被挡掉，
     * 而「标题 + 正文深处细节」这种真答案两半都在同一页里，照样过。
     *
     * 三条向量并发推理：串行跑要多花两倍推理时间，实测 p95 会从 41ms 顶到 44ms。
     */
    const halves = splitQueryHalves(query);
    // 串行推理：fastembed 的 ONNX 会话本来就是单线程排队，
    // 三条并发并不会更快（实测 p95 反而从 42.9ms 涨到 51.1ms）
    const embedFn = this.embed;
    let vector: number[];
    let halfVectors: number[][] | null = null;
    if (halves && this.embedMany) {
      // 一次 batch 编码三条：ONNX 只 forward 一次，省掉两次串行排队的开销
      const batch = await this.embedMany([query, ...halves]);
      vector = batch[0] ?? [];
      halfVectors = batch.slice(1);
    } else {
      vector = await embedFn(query);
    }
    const checks: Array<{ vector: number[]; minScore: number; text: string }> = [];
    if (halves) {
      const halfFloor = subQueryFloor();
      for (let i = 0; i < halves.length; i += 1) {
        const hv = halfVectors ? halfVectors[i] : await embedFn(halves[i]);
        if (Array.isArray(hv) && hv.length > 0) {
          checks.push({ vector: hv, minScore: halfFloor, text: halves[i] });
        }
      }
    }
    const result = await this.send<RecallCandidate[]>(
      {
        type: 'searchVec',
        vector,
        limit,
        filter: ctx.filter,
        ...(checks.length > 0 ? { checks } : {}),
        ...(typeof this.fixedMinVecScore === 'number'
          ? { minVecScore: this.fixedMinVecScore }
          : { minVecScore: minVecScoreForQuery(query) }),
      },
      ctx.signal,
    );
    return Array.isArray(result) ? result : [];
  }

  /**
   * 域名定向召回：直接枚举该 host 下全部页面。
   * 不套用通道限额（上限仅防抖），裸域名意图不再被全局 k=8 截断。
   */
  async searchHost(host: string, limit = 1000, signal?: AbortSignal): Promise<RecallCandidate[]> {
    if (typeof host !== 'string' || host.trim() === '') return [];
    const result = await this.send<RecallCandidate[]>({ type: 'searchHost', host, limit }, signal);
    return Array.isArray(result) ? result : [];
  }

  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------

  /** flush → 关库 → terminate；已提交数据落盘完整 */
  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await this.send({ type: 'flush' });
      await this.send({ type: 'close' });
    } catch {
      // 关库失败以 terminate 兜底，已提交事务仍在 WAL 中
    }
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    this.rejectAll(new Error('index closed'));
    if (worker) {
      worker.removeAllListeners();
      await worker.terminate().catch(() => {});
    }
  }

  /** 模拟崩溃：不 flush、不 close，直接硬杀 worker */
  async crash(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    this.rejectAll(new Error('index crashed'));
    if (worker) {
      worker.removeAllListeners();
      await worker.terminate().catch(() => {});
    }
  }

  // -------------------------------------------------------------------------
  // 调试钩子
  // -------------------------------------------------------------------------

  async debugSetUserVersion(value: number): Promise<void> {
    await this.send({ type: 'debug.setUserVersion', value });
  }

  async debugIntegrityCheck(): Promise<boolean> {
    const result = await this.send<boolean>({ type: 'debug.integrityCheck' });
    return result === true;
  }

  async debugEnforceQuota(maxBytes: number): Promise<StoreStats> {
    const result = await this.send<StoreStats>({
      type: 'debug.enforceQuota',
      value: maxBytes,
    });
    return result;
  }

  async debugGetDocument(url: string): Promise<StoreDocumentView | null> {
    const result = await this.send<StoreDocumentView | null>({
      type: 'debug.getDocument',
      value: url,
    });
    return result ?? null;
  }

  async debugListAliases(docId: string): Promise<StoreAliasView[]> {
    const result = await this.send<StoreAliasView[]>({
      type: 'debug.listAliases',
      value: docId,
    });
    return Array.isArray(result) ? result : [];
  }

  async debugCounts(): Promise<StoreCounts> {
    const result = await this.send<StoreCounts>({ type: 'debug.counts' });
    return result;
  }

  // -------------------------------------------------------------------------
  // 协议
  // -------------------------------------------------------------------------

  private send<T>(body: StoreRequestBody, signal?: AbortSignal): Promise<T> {
    if (this.closed || this.worker === null) {
      return Promise.reject(new Error('store worker unavailable'));
    }
    if (signal?.aborted) return Promise.reject(abortError());

    const worker = this.worker;
    const id = this.nextId++;

    return new Promise<T>((resolvePromise, rejectPromise) => {
      let onAbort: (() => void) | null = null;
      const entry: PendingEntry = {
        resolve: resolvePromise as (value: unknown) => void,
        reject: rejectPromise,
        cleanup: () => {
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        },
      };
      this.pending.set(id, entry);

      if (signal) {
        onAbort = () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          entry.cleanup();
          // 只放弃等待，不打断写者
          rejectPromise(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        worker.postMessage({ id, ...body } as StoreRequest);
      } catch (err) {
        this.pending.delete(id);
        entry.cleanup();
        rejectPromise(err);
      }
    });
  }

  private handleMessage(msg: StoreResponse): void {
    const entry = this.pending.get(msg.id);
    if (!entry) return; // 已 abort / 已释放
    this.pending.delete(msg.id);
    entry.cleanup();
    if (msg.ok) entry.resolve(msg.result);
    else {
      // 还原 worker 侧的错误名与错误码，启动保护错误因此能原样到达主线程
      const error = new Error(msg.error);
      if (typeof msg.errorName === 'string' && msg.errorName !== '') {
        error.name = msg.errorName;
      }
      if (typeof msg.errorCode === 'string' && msg.errorCode !== '') {
        (error as Error & { code?: string }).code = msg.errorCode;
      }
      entry.reject(error);
    }
  }

  private handleFatal(err: Error): void {
    this.worker = null;
    this.rejectAll(err);
  }

  private rejectAll(reason: Error): void {
    if (this.pending.size === 0) return;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      entry.cleanup();
      entry.reject(reason);
    }
  }
}
