import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cwd } from "node:process";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type {
  RecallCandidate,
  RecallChannel,
  RecallSearchContext,
} from "./types";
import type { FtsDocument } from "./fts";
import type { EmbedFn, VectorDocument, VectorRecord } from "./vector";
import type {
  WorkerMode,
  WorkerRequestBody,
  WorkerRequest,
  WorkerResponse,
} from "./workerProtocol";

export interface WorkerChannelOptions {
  /** 覆盖 worker 入口文件（测试/打包时需要） */
  workerFile?: string;
  /** worker 启动参数；默认用 tsx 加载 TS 入口 */
  execArgv?: string[];
}

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  /** 摘掉 abort 监听，避免响应已到还挂着一个事件 */
  cleanup: () => void;
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

/** 默认入口：同目录的 .mjs 包装（内部注册 tsx loader 后加载 workerRuntime.ts） */
function defaultWorkerFile(): string {
  try {
    const candidate = join(dirname(fileURLToPath(import.meta.url)), "workerRuntime.entry.mjs");
    if (existsSync(candidate)) return candidate;
  } catch {
    // import.meta.url 不可用时走下面的回退
  }
  return resolve(cwd(), "src/recall/workerRuntime.entry.mjs");
}

/** 把 Promise 与 AbortSignal 竞速；中止时立刻 reject */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      signal.removeEventListener("abort", onAbort);
      rejectPromise(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(error);
      },
    );
  });
}

/**
 * 主线程侧的 worker 封装：
 * - 请求自增 id，响应按 id 找回 pending，并发不串号；
 * - abort 立即 reject 并释放 pending 记录；
 * - 被中止/超时后 terminate 旧 worker，重建空实例并把主机侧登记的 docs 重灌回去。
 */
abstract class WorkerChannelBase<DocT> {
  private readonly mode: WorkerMode;
  private readonly workerFile: string;
  private readonly execArgv: string[];

  private worker: Worker | null = null;
  private generation = 0;
  private nextId = 0;
  private readonly pending = new Map<number, PendingEntry>();
  /** 数据源留在主机侧：重建时用它重灌 */
  private readonly docs: DocT[] = [];

  private readyPromise: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private restartChain: Promise<void> = Promise.resolve();
  private closed = false;

  protected constructor(mode: WorkerMode, opts: WorkerChannelOptions = {}) {
    this.mode = mode;
    this.workerFile = opts.workerFile ?? defaultWorkerFile();
    this.execArgv = opts.execArgv ?? ["--import", "tsx"];
    this.spawn();
  }

  /** 等待 worker 就绪且已登记的数据全部重灌完成 */
  async ready(): Promise<void> {
    await this.restartChain;
    const readyPromise = this.readyPromise;
    if (readyPromise === null) throw new Error("worker unavailable");
    await readyPromise;
    await this.writeChain;
  }

  /** 关闭 worker，释放所有 pending，保证进程能正常退出 */
  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.restartChain.catch(() => {});
    await this.writeChain.catch(() => {});
    const old = this.worker;
    this.worker = null;
    this.generation += 1;
    this.readyPromise = null;
    this.rejectAll(new Error("worker shutdown"));
    if (old) {
      old.removeAllListeners();
      await old.terminate().catch(() => {});
    }
  }

  protected addDocs(docs: readonly DocT[]): void {
    const batch: DocT[] = [];
    for (const doc of docs) {
      if (!doc || typeof (doc as { id?: unknown }).id !== "string") continue;
      batch.push(structuredClone(doc));
    }
    if (batch.length === 0) return;
    this.docs.push(...batch);
    this.enqueueAdd(batch);
  }

  protected async searchInWorker(
    body: { query?: string; vector?: number[]; limit: number },
    signal: AbortSignal,
  ): Promise<RecallCandidate[]> {
    const limit = Math.max(0, Math.min(body.limit, 8));
    if (limit === 0) return [];
    await this.whenReady(signal);
    if (signal.aborted) throw abortError();
    const gen = this.generation;
    const result = await this.send<RecallCandidate[]>(
      gen,
      { type: "search", ...body, limit },
      signal,
    );
    return Array.isArray(result) ? result : [];
  }

  /** 测试钩子：让 worker 忙等，用于验证超时必须真的中断 */
  debugSleep(ms: number): Promise<void> {
    return this.send<unknown>(this.generation, { type: "sleep", ms }).then(
      () => undefined,
    );
  }

  /** 测试钩子：让 worker 在消息处理里抛异常，验证异常被序列化 */
  debugFault(): Promise<void> {
    return this.send<unknown>(this.generation, { type: "fault" }).then(
      () => undefined,
    );
  }

  private spawn(): void {
    this.generation += 1;
    const gen = this.generation;
    // 同步快照，之后登记的数据走增量 add，避免重灌与增量重复
    const snapshot = this.docs.slice();

    const worker = new Worker(this.workerFile, {
      workerData: { mode: this.mode },
      execArgv: this.execArgv,
    });
    this.worker = worker;

    worker.on("message", (msg: WorkerResponse) => this.handleMessage(gen, msg));
    worker.on("error", (err: Error) => this.handleFatal(gen, err));
    worker.on("exit", (code: number) => {
      if (code !== 0) {
        this.handleFatal(gen, new Error(`worker exited (code ${code})`));
      }
    });

    const ready = (async () => {
      await this.send(gen, { type: "ping" });
      if (gen !== this.generation) return;
      if (snapshot.length > 0) {
        await this.send(
          gen,
          { type: "add", docs: snapshot } as unknown as WorkerRequestBody,
        );
      }
    })();
    // 没有消费者时也不能冒出未处理的拒绝
    ready.catch(() => {});
    this.readyPromise = ready;
  }

  private handleMessage(gen: number, msg: WorkerResponse): void {
    if (gen !== this.generation) return; // 旧 worker 的迟到响应直接丢弃
    const entry = this.pending.get(msg.id);
    if (!entry) return; // 已 abort / 已释放
    this.pending.delete(msg.id);
    entry.cleanup();
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error));
  }

  private handleFatal(gen: number, err: Error): void {
    if (gen !== this.generation) return;
    this.worker = null;
    this.rejectAll(err);
  }

  private send<T>(
    gen: number,
    body: WorkerRequestBody,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.closed || gen !== this.generation || this.worker === null) {
      return Promise.reject(new Error("worker unavailable"));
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
          if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        },
      };
      this.pending.set(id, entry);

      if (signal) {
        onAbort = () => {
          if (!this.pending.has(id)) return;
          // 立即释放该请求的 pending 记录，并立刻 reject
          this.pending.delete(id);
          entry.cleanup();
          rejectPromise(abortError());
          // 真的中断：终止当前 worker 并重建 + 重灌
          void this.restart(gen);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        worker.postMessage({ id, ...body } as WorkerRequest);
      } catch (err) {
        this.pending.delete(id);
        entry.cleanup();
        rejectPromise(err);
      }
    });
  }

  private async whenReady(signal: AbortSignal): Promise<void> {
    if (this.closed) throw new Error("channel closed");
    // 若上一个请求触发了重建，等它完成后再发新请求
    await raceAbort(this.restartChain, signal);
    const readyPromise = this.readyPromise;
    if (readyPromise === null) throw new Error("worker unavailable");
    await raceAbort(readyPromise, signal);
    await raceAbort(this.writeChain, signal);
    if (this.closed) throw new Error("channel closed");
  }

  private enqueueAdd(batch: readonly DocT[]): void {
    const gen = this.generation;
    this.writeChain = this.writeChain.catch(() => {}).then(async () => {
      // 旧一代的增量写入跳过：重建时的快照重灌已经包含这批数据
      if (this.closed || gen !== this.generation) return;
      await this.send(
        gen,
        { type: "add", docs: batch } as unknown as WorkerRequestBody,
      );
    });
  }

  private restart(expectedGen: number): Promise<void> {
    this.restartChain = this.restartChain.catch(() => {}).then(async () => {
      if (this.closed || expectedGen !== this.generation) return;
      const old = this.worker;
      this.worker = null;
      this.generation += 1; // 旧代的所有响应作废
      this.rejectAll(new Error("worker terminated"));
      this.readyPromise = null;
      if (old) {
        old.removeAllListeners();
        await old.terminate().catch(() => {});
      }
      if (this.closed) return;
      this.spawn();
    });
    return this.restartChain;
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

/** FTS 通道：SQLite 连接完全待在 worker 线程内 */
export class FtsWorkerChannel extends WorkerChannelBase<FtsDocument> {
  readonly name = "fts" as const;

  constructor(opts: WorkerChannelOptions = {}) {
    super("fts", opts);
  }

  addDocuments(docs: readonly FtsDocument[]): void {
    this.addDocs(docs);
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    return this.searchInWorker({ query, limit: ctx.limit }, ctx.signal);
  }
}

/** 向量通道：向量索引待在 worker 内，查询向量在主线程用注入的 embed 生成后传过去 */
export class VectorWorkerChannel extends WorkerChannelBase<VectorRecord> {
  readonly name = "vec" as const;

  constructor(
    private readonly embed: EmbedFn,
    opts: WorkerChannelOptions = {},
  ) {
    super("vec", opts);
  }

  addDocuments(docs: readonly VectorDocument[]): void {
    const records: VectorRecord[] = [];
    for (const doc of docs) {
      if (!doc || typeof doc.id !== "string") continue;
      records.push({
        id: doc.id,
        url: doc.url ?? "",
        title: doc.title ?? "",
        body: doc.body,
        embedding:
          doc.embedding ??
          this.embed(`${doc.title ?? ""} ${doc.body ?? ""}`.trim()),
      });
    }
    this.addDocs(records);
  }

  search(query: string, ctx: RecallSearchContext): Promise<RecallCandidate[]> {
    if (ctx.signal.aborted || typeof query !== "string" || query.trim() === "") {
      return Promise.resolve([]);
    }
    return this.searchInWorker(
      { query, vector: this.embed(query), limit: ctx.limit },
      ctx.signal,
    );
  }
}
