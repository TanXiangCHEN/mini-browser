import { parentPort, workerData } from 'node:worker_threads';
import {
  DEFAULT_HNSW_MIN_NODES,
  DEFAULT_MIN_FTS_SCORE,
  DEFAULT_MIN_VEC_SCORE,
  PersistentStore,
} from './persistentStore';
import type { StoreDocument, StoreRequest, StoreResponse } from './storeProtocol';

/**
 * 落盘索引 worker 入口：SQLite 连接只在这里创建与持有（单写者）。
 * 所有请求的异常都序列化成 { ok: false, error }，不让 worker 崩掉。
 */

interface StoreWorkerData {
  dbPath?: string;
  maxBytes?: number;
  maxAliasesPerDoc?: number;
  minFtsScore?: number;
  minVecScore?: number;
  chunkVecMargin?: number;
  embedModelId?: string;
  embedDim?: number;
  hnswMinNodes?: number;
}

const data = (workerData ?? {}) as StoreWorkerData;
const dbPath = typeof data.dbPath === 'string' && data.dbPath !== '' ? data.dbPath : '';
const maxBytes = typeof data.maxBytes === 'number' && data.maxBytes > 0 ? data.maxBytes : 0;
const maxAliasesPerDoc =
  typeof data.maxAliasesPerDoc === 'number' &&
  Number.isFinite(data.maxAliasesPerDoc) &&
  data.maxAliasesPerDoc >= 1
    ? Math.floor(data.maxAliasesPerDoc)
    : 3;
const minFtsScore =
  typeof data.minFtsScore === 'number' && Number.isFinite(data.minFtsScore)
    ? data.minFtsScore
    : DEFAULT_MIN_FTS_SCORE;
const minVecScore =
  typeof data.minVecScore === 'number' && Number.isFinite(data.minVecScore)
    ? data.minVecScore
    : DEFAULT_MIN_VEC_SCORE;
const hnswMinNodes =
  typeof data.hnswMinNodes === 'number' && Number.isFinite(data.hnswMinNodes)
    ? Math.max(0, Math.floor(data.hnswMinNodes))
    : DEFAULT_HNSW_MIN_NODES;
// 块级证据的额外门槛：缺省交给 PersistentStore 取 vecConfig 的标定值，
// 这里只在主线程显式传了数值时覆盖（用于标定扫描）
const chunkVecMargin =
  typeof data.chunkVecMargin === 'number' && Number.isFinite(data.chunkVecMargin)
    ? data.chunkVecMargin
    : undefined;
const embedModelId = typeof data.embedModelId === 'string' ? data.embedModelId : '';
const embedDim =
  typeof data.embedDim === 'number' && Number.isFinite(data.embedDim) && data.embedDim > 0
    ? Math.floor(data.embedDim)
    : 0;

let store: PersistentStore | null = null;
/**
 * 首次打开失败的错误要缓存住：后续请求继续返回同一条详细错误，
 * 而不是重试时又安静地建出一个空库。
 */
let startupError: Error | null = null;

/** 首次使用时才打开库：打开失败也只是一条请求失败，worker 仍然存活 */
function getStore(): PersistentStore {
  if (store !== null) return store;
  if (startupError !== null) throw startupError;
  if (dbPath === '') throw new Error('store worker 缺少 dbPath');
  try {
    store = new PersistentStore(dbPath, {
      maxBytes,
      maxAliasesPerDoc,
      minFtsScore,
      minVecScore,
      ...(chunkVecMargin === undefined ? {} : { chunkVecMargin }),
      hnswMinNodes,
      embedModelId,
      embedDim,
    });
  } catch (err) {
    startupError = err instanceof Error ? err : new Error(String(err));
    throw startupError;
  }
  return store;
}

function handle(req: StoreRequest): unknown {
  switch (req.type) {
    case 'ping':
      getStore();
      return 'pong';

    case 'upsert': {
      const docs = req.docs as StoreDocument[];
      const s = getStore();
      s.upsert(Array.isArray(docs) ? docs : []);
      return Array.isArray(docs) ? docs.length : 0;
    }

    case 'flush':
      getStore().flush();
      return 'flushed';

    case 'searchFts':
      return getStore().searchFts(req.query, req.limit, req.locale, req.filter);

    case 'searchHost':
      return getStore().searchHost(req.host, req.limit);

    case 'searchVec':
      return getStore().searchVec(
        req.vector,
        req.limit,
        req.filter,
        req.minVecScore,
        req.checks,
      );

    case 'cleanup':
      getStore().cleanup(req.now);
      return 'cleaned';

    case 'deleteAlias':
      return getStore().deleteAlias(req.value);

    case 'stats':
      return getStore().stats();

    case 'behavior.record':
      return getStore().recordBehavior(req.entry);

    case 'behavior.ctr':
      return getStore().ctrFor(req.urls);

    case 'chunkRebuild.status':
      return getStore().chunkPlanStatus();

    case 'chunkRebuild.next':
      return getStore().nextChunkRebuild(req.limit);

    case 'chunkRebuild.apply':
      return getStore().applyChunkRebuild(req.docs);

    case 'chunkRebuild.finish':
      return getStore().finishChunkRebuild();

    case 'close':
      if (store !== null) {
        const s = store;
        store = null;
        s.close();
      }
      return 'closed';

    case 'debug.setUserVersion':
      getStore().debugSetUserVersion(req.value);
      return 'ok';

    case 'debug.integrityCheck':
      getStore().flush();
      return getStore().debugIntegrityCheck();

    case 'debug.enforceQuota':
      return getStore().enforceQuota(req.value);

    case 'debug.getDocument':
      return getStore().debugGetDocument(req.value);

    case 'debug.listAliases':
      return getStore().debugListAliases(req.value);

    case 'debug.counts':
      getStore().flush();
      return getStore().debugCounts();

    default:
      throw new Error('unknown store request');
  }
}

parentPort?.on('message', (req: StoreRequest) => {
  try {
    const result = handle(req);
    parentPort?.postMessage({ id: req.id, ok: true, result } satisfies StoreResponse);
  } catch (err: unknown) {
    const error = err instanceof Error ? err : new Error(String(err));
    const code =
      typeof (error as Error & { code?: unknown }).code === 'string'
        ? (error as Error & { code: string }).code
        : undefined;
    parentPort?.postMessage({
      id: req.id,
      ok: false,
      error: error.message,
      errorName: error.name,
      ...(code === undefined ? {} : { errorCode: code }),
    } satisfies StoreResponse);
  }
});
