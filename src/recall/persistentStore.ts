import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import {
  buildFtsMatchQuery,
  buildFtsTermQueryParts,
  ftsIndexText,
  stripIntentModifiers,
} from './fts';
import { buildPinyinMatchQuery, pinyinFields, pinyinFullIndexText } from '../pinyin';
import { canonicalUrl, type RecallCandidate } from './types';
import { chunkVecMargin as defaultChunkVecMargin, MIN_VEC_SCORE } from './vecConfig';
import { cosineQ8WithNorm, decodeVecQ8, encodeVecQ8, vecNorm8 } from './quantize';
import { HnswIndex } from './hnsw';
import { MetadataFilterIndex, type DocMask, type FilterCriteria } from './filters';
import { chunkBody, chunkEmbeddingTexts, chunkPlanFingerprint, INDEX_CHUNK_OPTIONS } from './chunking';
import { mirrorKeyOf } from './mirrorUrl';
import { simhash64, simhashBands, simhashDistance } from './simhash';
import type {
  BehaviorCtr,
  BehaviorRecord,
  ChunkPlanStatus,
  ChunkRebuildBatch,
  ChunkRebuildDoc,
  ChunkRebuildResult,
  ChunkVecUpdate,
  StoreAliasView,
  StoreCounts,
  StoreDocument,
  StoreDocumentView,
  StoreStats,
} from './storeProtocol';

/**
 * 落盘索引的存储层。只在索引 worker 内实例化（单写者），
 * 主线程永远不直接持有 better-sqlite3 连接。
 *
 * v6 数据模型：在 documents + aliases + 拼音列之上，正文按 200–300 字切块，
 * chunks 只存 doc_id / ordinal / start_offset / end_offset（+ 首块向量），
 * 块文本不再单独落库，查询命中后从 documents.body 按 offset 切片还原。
 * chunks_fts 使用 contentless 模式（content='', contentless_delete=1），
 * 物理上只保留一份倒排索引；删除由 chunks 上的 AFTER DELETE 触发器同步。
 */

export const SCHEMA_VERSION = 8;

const BATCH_SIZE = 200;
const BATCH_DELAY_MS = 500;
const SIMHASH_MAX_DISTANCE = 3;
/**
 * 标题第二判据：SimHash 只是正文词袋的近似，合成语料里同主题跨类目的中文页
 * 正文模板高度重合（距离 ≤3），单靠距离会把不同文章并成一个内容。
 * 合并前再要求「规范化标题的 Jaccard ≥ 0.8」（正文完全一致时豁免）：
 * - 移动端镜像 / 同站同文通常标题一致 → 1.0，照常合并；
 * - 同主题不同类目（快速入门 vs 深入指南）→ 约 0.35–0.67，拒绝合并；
 * - 多语言版本标题本来就只有很少公共 token，本来也从未被 SimHash 合并过，
 *   这里不会额外牺牲已存在的合并。
 * 阈值 0.8 来自成对标注集（eval/dedupEval.ts）的网格实测。
 */
const SIMHASH_TITLE_MIN_JACCARD = 0.8;
/** 正文只取开头这么多字符转拼音，视为「标题级片段」，避免整篇正文撑大索引 */
const DOC_PINYIN_MAX_CHARS = 120;
/** 每个分块的拼音也只取块开头这么多字符，沿用正文策略 */
const CHUNK_PINYIN_MAX_CHARS = DOC_PINYIN_MAX_CHARS;
/**
 * 分块目标长度见 `chunking.ts` 的 `INDEX_CHUNK_OPTIONS`（120 字）。
 * 索引写入与主线程算块向量必须共用同一份参数，所以这里不再各留一份。
 */
/**
 * 块级 OR 聚合后的文档分：
 * docScore = 最高块分 + 覆盖率权重 × (命中词数 / 查询词数) + 分散度权重 × log(1 + 命中块数)
 * - 覆盖率让「覆盖全部查询词、但分散在多个块」的文档排在「只覆盖一个词、恰好同块」的文档前面；
 * - 分散度只做轻微加成，避免单个高频词命中大量块时把分数堆高。
 */
const CHUNK_COVERAGE_WEIGHT = 4;
const CHUNK_SPREAD_WEIGHT = 0.3;
/**
 * 多词查询的覆盖率下限（含）：块级候选必须覆盖全部查询词。
 * 块内虽然改成逐词 OR 聚合，但文档级仍要求「所有词都在正文里出现过」——
 * 与整篇 AND 同一口径，避免「只命中一个常见词」的文档挤进前列。
 */
const MIN_TERM_COVERAGE = 1;
/**
 * 长查询的覆盖率下限。
 *
 * 逐词条覆盖率要求 100% 对短查询是对的（「机器学习 教程」两个词都得在），
 * 但地址栏里的长查询多是「标题 + 正文片段」：十几个词里只要有一个被截断
 * （`to rep` 对不上 `represent`）或换了个说法，整篇就被 1.0 的门槛丢掉——
 * holdout4 深处档因此有 25% 的查询直接返空。长查询允许缺两成词条，
 * 排序仍由覆盖率与块分决定，短查询口径不变。
 */
const MIN_TERM_COVERAGE_LONG = 0.7;
/** 超过这个词条数才算「长查询」，与地址栏常见查询长度对齐 */
const LONG_TERM_COUNT = 12;

/**
 * FTS 候选最低分（bm25 取负后的正分）。
 *
 * 标定结论：默认不裁剪（0）。原因有二：
 * 1) 50 条负例查询的 FTS 候选恒为 0 条，阈值对误召回率没有贡献；
 * 2) bm25 的绝对分强依赖语料规模：540 篇评测语料里正例期望命中的最低分是
 *    4.53，但小索引里单个命中就会退化到 0 附近，任何固定绝对阈值都会误杀正例。
 * 需要时可通过 minFtsScore 显式开启（分部署环境自行标定）。
 */
export const DEFAULT_MIN_FTS_SCORE = 0;
/**
 * 向量候选最低余弦分。旧值 0.33 属于 2048 维符号哈希词袋，换真 embedding 模型后
 * 余弦整体上移，已由 eval/calibrateVec.ts 重标定；依据见 vecConfig.ts。
 */
export const DEFAULT_MIN_VEC_SCORE = MIN_VEC_SCORE;

/**
 * searchVec 用 HNSW 近邻图替代暴力扫的向量文档数阈值（0 = 禁用）。
 * 低于阈值时暴力扫精确且足够快（4096 × 384 维 int8 ≈ 2-8ms），
 * 高于阈值后 HNSW 的 log 复杂度才开始有收益；图在开库时一次性构建。
 */
export const DEFAULT_HNSW_MIN_NODES = 4096;

/**
 * 非空库启动失败时的兜底开关：只有显式设置该环境变量才允许
 * 「隔离原库 + 新建空库」的降级路径。默认关闭。
 */
export const FORCE_RESET_ENV = 'OMNI_INDEX_FORCE_RESET';

/** 强制重置开关是否打开（兼容 1 / true / yes 三种写法） */
function forceResetEnabled(): boolean {
  const raw = process.env[FORCE_RESET_ENV] ?? '';
  const value = raw.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/** 打开流程中标记「在哪一步抛错」，供启动保护生成可执行的错误信息 */
type StartupError = Error & { startupStep?: string; code?: string };

/** 把任意抛出值统一成 Error，并保留原错误名 / SQLite code */
function asStartupError(err: unknown): StartupError {
  if (err instanceof Error) return err as StartupError;
  return new Error(String(err)) as StartupError;
}

/** 触发原因：出错阶段 + 异常类型 + 代码 + 原始消息（SQLite 会直接给出出错列/语法） */
function describeStartupFailure(err: unknown): { step: string; detail: string } {
  const e = asStartupError(err);
  const code = typeof e.code === 'string' && e.code !== '' ? ` (${e.code})` : '';
  return {
    step: e.startupStep ?? '未知阶段',
    detail: `${e.name}${code}: ${e.message}`,
  };
}

/**
 * 启动保护错误：数据库里有数据、但打开/迁移失败时抛出。
 * 携带被隔离文件的完整路径，便于调用方直接定位与恢复。
 */
export class IndexStartupError extends Error {
  readonly quarantinedPath: string;

  constructor(message: string, quarantinedPath: string) {
    super(message);
    this.name = 'IndexStartupError';
    this.quarantinedPath = quarantinedPath;
  }
}

interface PinyinColumns {
  pinyin_full: string;
  pinyin_initials: string;
}

interface DocRef extends PinyinColumns {
  rowid: number;
  id: string;
  body: string;
  lang: string;
  lang_group: string;
  html_lang: string;
  simhash: string | null;
  first_seen: number;
  last_seen: number;
  visits_total: number;
  expires_at: number | null;
  /** 仅分桶候选查询带出：该内容首条别名的标题（标题第二判据用） */
  doc_title?: string;
}

interface AliasRef extends PinyinColumns {
  rowid: number;
  doc_id: string;
  url_canonical: string;
  title: string;
  visits: number;
  first_visit: number;
  last_visit: number;
}

interface LegacyRow {
  rowid: number;
  id: string;
  url_canonical: string;
  title: string;
  body: string;
  lang: string;
  first_visit: number;
  last_visit: number;
  visits: number;
  simhash: string | null;
  expires_at: number | null;
}

export interface PersistentStoreOptions {
  maxBytes?: number;
  /** 正文命中时，每个内容最多展开多少个别名（默认 3，最小 1） */
  maxAliasesPerDoc?: number;
  /** FTS 候选最低分；低于该值直接丢弃（默认 DEFAULT_MIN_FTS_SCORE） */
  minFtsScore?: number;
  /** 向量候选最低余弦分；低于该值直接丢弃（默认 DEFAULT_MIN_VEC_SCORE） */
  minVecScore?: number;
  /** 块级证据在分语种下限之上额外要满足的余弦（缺省取 vecConfig 的标定值） */
  chunkVecMargin?: number;
  /** embedding 模型指纹；跨模型打开旧库时清空旧向量（正文与 FTS 保留） */
  embedModelId?: string;
  /** 当前 embedding 维度（如 512）。给了就按 `length(vec) - 4` 校验并清掉不符的历史向量 */
  embedDim?: number;
  /** 启用 HNSW 近邻图的向量文档数阈值（默认 DEFAULT_HNSW_MIN_NODES，0 = 禁用） */
  hnswMinNodes?: number;
  now?: () => number;
}

/**
 * 向量落盘编码：int8 量化 blob（见 quantize.ts）。
 * 384 维 MiniLM：float32 1536B → int8 388B（含 4 字节头），磁盘缩小约 4 倍；
 * 旧 float32 blob 由 decodeVecQ8 在读取时惰性量化，重写时才转成新格式。
 */

/** 标题级文本 → 拼音列（索引侧唯一入口） */
function pinyinOfTitle(title: string): PinyinColumns {
  const fields = pinyinFields(title);
  return { pinyin_full: fields.full, pinyin_initials: fields.initials };
}

/** 标题规范化 token 集合：与正文同一套 CJK 二元组 / 小写单词切分 */
function titleTokensOf(title: string): Set<string> {
  return new Set(
    ftsIndexText(typeof title === 'string' ? title : '')
      .split(/\s+/)
      .filter(Boolean),
  );
}

/** 两条标题的 Jaccard 重合度；任一侧为空视为 0（不合并） */
function titleJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const token of a) if (b.has(token)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/** 正文开头片段 → 拼音列；只取前 DOC_PINYIN_MAX_CHARS 个字符 */
function pinyinOfBody(body: string): PinyinColumns {
  const lead = typeof body === 'string' ? body.slice(0, DOC_PINYIN_MAX_CHARS) : '';
  return pinyinOfTitle(lead);
}

/** 分块 → 拼音列；沿用正文策略，只取块开头 CHUNK_PINYIN_MAX_CHARS 个字符 */
function pinyinOfChunk(text: string): PinyinColumns {
  const lead = typeof text === 'string' ? text.slice(0, CHUNK_PINYIN_MAX_CHARS) : '';
  return pinyinOfTitle(lead);
}

/** html lang 归一：zh-CN / zh-Hans → zh；en-US / en → en */
function langPrefixOf(value: string): string {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (s === '') return '';
  const cut = s.split(/[-_]/)[0];
  return cut === '' ? s : cut;
}

/**
 * 同内容跨语言版本组键（正文之外的独立信号）：
 * 把自身 URL 与页面 hreflang 声明的所有 href 一起当作一个内容组，
 * 取字典序最小的 canonical URL 作为组键。互指声明让组内每一页都算出同一个键；
 * 只有自身一个 URL 时返回空串（没有语言兄弟页）。
 */
function langGroupKeyOf(
  urlCanonical: string,
  alternates: ReadonlyArray<{ hreflang: string; href: string }> | undefined,
): string {
  if (typeof urlCanonical !== 'string' || urlCanonical === '') return '';
  const urls = new Set<string>([urlCanonical]);
  for (const alt of alternates ?? []) {
    const href = typeof alt?.href === 'string' ? alt.href.trim() : '';
    if (href === '') continue;
    urls.add(canonicalUrl(href) || href);
  }
  if (urls.size <= 1) return '';
  return [...urls].sort()[0];
}

/** 是否允许物理合并（正文只存一份）：语言不同则绝不允许；任一语言未知时保持旧行为 */
function sameLangOnly(a: string, b: string): boolean {
  const la = langPrefixOf(a);
  const lb = langPrefixOf(b);
  if (la === '' || lb === '') return true;
  return la === lb;
}

/** URL → host（小写、去端口）；无法解析返回空串 */
function hostOfUrl(raw: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') return '';
  try {
    return new URL(raw.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** 裸域名/带 scheme 的输入 → host；不是域名形态返回空串 */
function normalizeHostQuery(raw: string): string {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === '' || /\s/.test(s)) return '';
  try {
    return new URL(s.includes('://') ? s : `http://${s}`).hostname;
  } catch {
    return '';
  }
}

/** 站首页/入口页：路径为 "/" 或空 */
function isEntryUrl(raw: string): boolean {
  try {
    const path = new URL(raw).pathname;
    return path === '' || path === '/';
  } catch {
    return false;
  }
}

/** 按 host 定向召回时的基础分：入口页 1，深链 0.5（供排序优先入口） */
function hostPageScore(url: string): number {
  return isEntryUrl(url) ? 1 : 0.5;
}

/** 分块在库里的投影：只有偏移与向量，块文本在 documents.body 里 */
interface ChunkRow {
  rowid: number;
  ordinal: number;
  start_offset: number;
  end_offset: number;
  vec: Buffer | null;
}

/** 内存向量：int8 数据 + 预计算范数（检索时省掉一次 dim 次乘加） */
interface MemVec {
  data: Int8Array;
  norm: number;
}

function memVecOf(data: Int8Array): MemVec {
  return { data, norm: vecNorm8(data) };
}

interface ChunkPayload {
  ordinal: number;
  text: string;
  start: number;
  end: number;
  vec: Buffer | null;
}

/** 字面比对用的归一化：小写、标点/符号→空格、压缩空白（保留词边界） */
function foldForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 无空格语言（中文/日文）按字符二元组切 */
function bigrams(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 2 <= text.length; i += 1) out.push(text.slice(i, i + 2));
  return out;
}

/**
 * 正文 → 待写入的分块行（只含正文块，整篇向量另存 document_vecs）。
 *
 * `chunkVecs` 的顺序必须与 `chunkBody(body, INDEX_CHUNK_OPTIONS)` 一致；
 * 长度对不上时一律当没提供——宁可这一页退回「只有整篇向量」，
 * 也不能把 A 块的向量挂到 B 块上（那会让召回结果指向错的位置）。
 */
function chunkPayload(
  body: string,
  chunkVecs: readonly (Buffer | null)[] = [],
): ChunkPayload[] {
  const chunks = chunkBody(body, INDEX_CHUNK_OPTIONS);
  // 允许稀疏块向量：短文/长文按统一分档后只给采样到的 ordinal，其余块只进字面索引
  const aligned = chunkVecs.length <= chunks.length ? chunkVecs : [];
  return chunks.map((chunk, ordinal) => ({
    ordinal,
    text: chunk.text,
    start: chunk.start,
    end: chunk.end,
    vec: aligned[ordinal] ?? null,
  }));
}

/**
 * 迁移专用：旧布局（整篇向量挂在首块上，其余块没有向量）。
 * 迁移只负责把老库搬到新表结构，不重新推理；等这些页面下次入库时再升级成逐块向量。
 */
function legacyChunkPayload(body: string, docVec: Buffer | null): ChunkPayload[] {
  const chunks = chunkBody(body, INDEX_CHUNK_OPTIONS);
  if (chunks.length === 0) {
    return docVec ? [{ ordinal: 0, text: '', start: 0, end: 0, vec: docVec }] : [];
  }
  return chunks.map((chunk, ordinal) => ({
    ordinal,
    text: chunk.text,
    start: chunk.start,
    end: chunk.end,
    vec: ordinal === 0 ? docVec : null,
  }));
}

export class PersistentStore {
  private db: Database.Database;
  private readonly pending: StoreDocument[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** doc_id -> 整篇向量（标题 + 正文开头）；磁盘是唯一事实来源，这里是读缓存 */
  private readonly docVectors = new Map<string, MemVec>();
  /** doc_id -> 正文逐块向量；同一文档多块按「取最高分」聚合 */
  private readonly chunkVectors = new Map<string, MemVec[]>();
  /** HNSW 近邻图（开库时按向量规模一次性构建；null = 未启用，走暴力扫） */
  private hnsw: HnswIndex | null = null;
  private readonly hnswMinNodes: number;
  /** 元数据过滤索引（P0-1）：doc 级位图按维度预构建，写路径标脏、惰性重建 */
  private filterIndex: MetadataFilterIndex | null = null;
  /** 写路径脏标记：置脏后下一次过滤查询从 SQL 全量重读元数据 */
  private filterDirty = false;
  private readonly now: () => number;
  private readonly maxBytes: number;
  private readonly maxAliasesPerDoc: number;
  private readonly minFtsScore: number;
  private readonly minVecScore: number;
  private readonly chunkVecMargin: number;
  private readonly embedModelId: string;
  /** 当前模型维度；0 = 未提供，跳过维度校验 */
  private readonly embedDim: number;

  /** 当前代码的块向量计划指纹（分块参数 + 长短文分档） */
  private readonly chunkPlan = chunkPlanFingerprint();
  /** 库里记录的块计划与当前不一致：旧块向量需要按新分档重建 */
  private chunkPlanStale = false;
  /** 重建扫描游标（documents.rowid），每批推进，可跨进程重入 */
  private chunkScanCursor = 0;
  /** 本次重建已处理文档数；finish 时返回并清零 */
  private chunkRebuildMigrated = 0;
  /** 取件后正文被改写：本轮不能落计划指纹，需再扫一遍 */
  private chunkRebuildConflict = false;

  private readonly stmtInsertDoc: Database.Statement;
  private readonly stmtUpdateDocBody: Database.Statement;
  private readonly stmtTouchDoc: Database.Statement;
  private readonly stmtDeleteDoc: Database.Statement;
  private readonly stmtDocById: Database.Statement;
  /** 同一语言内容组的其它文档（正文各自独立，只用于结果归组与展示） */
  private readonly stmtDocsByLangGroup: Database.Statement;

  private readonly stmtInsertAlias: Database.Statement;
  /** 同镜像键的其它别名（URL 结构镜像合并用），按写入顺序取最早的一条 */
  private readonly stmtMirrorCandidates: Database.Statement;
  private readonly stmtUpdateAlias: Database.Statement;
  private readonly stmtAliasByUrl: Database.Statement;
  private readonly stmtAliasesByDoc: Database.Statement;
  private readonly stmtAliasCount: Database.Statement;
  /** 按 host 等值枚举该站全部页面（域名定向召回） */
  private readonly stmtSearchHost: Database.Statement;
  private readonly stmtDeleteAliasRow: Database.Statement;

  private readonly stmtFtsDocInsert: Database.Statement;
  private readonly stmtFtsDocDelete: Database.Statement;
  private readonly stmtFtsAliasInsert: Database.Statement;
  private readonly stmtFtsAliasDelete: Database.Statement;
  private readonly stmtSearchDocFts: Database.Statement;
  private readonly stmtSearchAliasFts: Database.Statement;
  private readonly stmtSearchDocPinyin: Database.Statement;
  private readonly stmtSearchAliasPinyin: Database.Statement;

  private readonly stmtInsertChunk: Database.Statement;
  private readonly stmtDeleteChunks: Database.Statement;
  private readonly stmtChunksByDoc: Database.Statement;
  private readonly stmtInsertDocVec: Database.Statement;
  private readonly stmtDocVecByDoc: Database.Statement;
  private readonly stmtClearChunkVecs: Database.Statement;
  private readonly stmtFtsChunkInsert: Database.Statement;
  private readonly stmtSearchChunksLiteral: Database.Statement;
  private readonly stmtDbBytes: Database.Statement;
  private readonly stmtExpired: Database.Statement;
  private readonly stmtLowestBody: Database.Statement;
  private readonly stmtLowestVisits: Database.Statement;
  private readonly stmtEmptyBody: Database.Statement;
  private readonly bandStmts: Database.Statement[];
  private readonly stmtDocBytes: Database.Statement;
  private readonly stmtAliasBytes: Database.Statement;
  private readonly stmtAliasView: Database.Statement;
  private readonly stmtDocView: Database.Statement;

  constructor(
    private readonly filePath: string,
    opts: PersistentStoreOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.maxBytes = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : 0;
    this.maxAliasesPerDoc =
      typeof opts.maxAliasesPerDoc === 'number' &&
      Number.isFinite(opts.maxAliasesPerDoc) &&
      opts.maxAliasesPerDoc >= 1
        ? Math.floor(opts.maxAliasesPerDoc)
        : 3;
    this.minFtsScore =
      typeof opts.minFtsScore === 'number' && Number.isFinite(opts.minFtsScore)
        ? opts.minFtsScore
        : DEFAULT_MIN_FTS_SCORE;
    this.minVecScore =
      typeof opts.minVecScore === 'number' && Number.isFinite(opts.minVecScore)
        ? opts.minVecScore
        : DEFAULT_MIN_VEC_SCORE;
    this.chunkVecMargin =
      typeof opts.chunkVecMargin === 'number' &&
      Number.isFinite(opts.chunkVecMargin) &&
      opts.chunkVecMargin >= 0
        ? opts.chunkVecMargin
        : defaultChunkVecMargin();
    this.hnswMinNodes =
      typeof opts.hnswMinNodes === 'number' && Number.isFinite(opts.hnswMinNodes)
        ? Math.max(0, Math.floor(opts.hnswMinNodes))
        : DEFAULT_HNSW_MIN_NODES;
    this.db = this.openWithRecovery();
    this.embedModelId =
      typeof opts.embedModelId === 'string' ? opts.embedModelId.trim() : '';
    this.embedDim =
      typeof opts.embedDim === 'number' && Number.isFinite(opts.embedDim) && opts.embedDim > 0
        ? Math.floor(opts.embedDim)
        : 0;
    this.applyEmbedModelFingerprint();
    // 块向量计划同样要对老库做一次对齐：只打标记，真正的重建由主线程分批驱动，
    // 避免在开库路径里做推理（会直接顶破冷启动预算）。
    this.ensureChunkPlan();
    // 旧布局兼容：整篇向量早期存在 chunk 0，document_vecs 为空。迁进来后才按整篇门槛判定。
    this.migrateLegacyDocVectors();
    this.loadVectors();

    const selectDoc = `SELECT rowid, id, body, lang, lang_group, html_lang, simhash, first_seen, last_seen, visits_total, expires_at, pinyin_full, pinyin_initials FROM documents`;

    this.stmtInsertDoc = this.db.prepare(
      `INSERT INTO documents
       (id, body, simhash, lang, lang_group, html_lang, first_seen, last_seen, visits_total, expires_at, pinyin_full, pinyin_initials)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stmtUpdateDocBody = this.db.prepare(
      `UPDATE documents
       SET body = ?, simhash = ?, lang = ?, html_lang = ?, last_seen = MAX(last_seen, ?),
           pinyin_full = ?, pinyin_initials = ?
       WHERE rowid = ?`,
    );
    this.stmtTouchDoc = this.db.prepare(
      `UPDATE documents SET
         visits_total = COALESCE((SELECT SUM(visits) FROM aliases WHERE aliases.doc_id = documents.id), 0),
         last_seen = MAX(last_seen, ?),
         first_seen = CASE WHEN first_seen = 0 OR ? < first_seen THEN ? ELSE first_seen END
       WHERE id = ?`,
    );
    this.stmtDeleteDoc = this.db.prepare('DELETE FROM documents WHERE rowid = ?');
    this.stmtDocById = this.db.prepare(`${selectDoc} WHERE id = ?`);

    this.stmtInsertAlias = this.db.prepare(
      `INSERT INTO aliases (doc_id, url_canonical, url_host, mirror_key, title, visits, first_visit, last_visit, pinyin_full, pinyin_initials)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.stmtMirrorCandidates = this.db.prepare(
      `SELECT doc_id FROM aliases
       WHERE mirror_key = ? AND mirror_key <> '' AND url_canonical <> ?
       ORDER BY rowid ASC LIMIT 4`,
    );
    this.stmtUpdateAlias = this.db.prepare(
      `UPDATE aliases
       SET title = ?, visits = MAX(visits, ?), first_visit = ?, last_visit = MAX(last_visit, ?),
           pinyin_full = ?, pinyin_initials = ?
       WHERE rowid = ?`,
    );
    this.stmtAliasByUrl = this.db.prepare(
      `SELECT rowid, doc_id, url_canonical, title, visits, first_visit, last_visit, pinyin_full, pinyin_initials
       FROM aliases WHERE url_canonical = ?`,
    );
    this.stmtAliasesByDoc = this.db.prepare(
      `SELECT rowid, doc_id, url_canonical, title, visits, first_visit, last_visit, pinyin_full, pinyin_initials
       FROM aliases WHERE doc_id = ? ORDER BY url_canonical ASC`,
    );
    this.stmtAliasCount = this.db.prepare('SELECT COUNT(*) AS n FROM aliases WHERE doc_id = ?');
    this.stmtSearchHost = this.db.prepare(
      `SELECT a.doc_id, a.url_canonical, a.title
       FROM aliases a JOIN documents d ON d.id = a.doc_id
       WHERE a.url_host = ?
       ORDER BY a.url_canonical ASC
       LIMIT ?`,
    );
    this.stmtDeleteAliasRow = this.db.prepare('DELETE FROM aliases WHERE rowid = ?');

    this.stmtFtsDocInsert = this.db.prepare(
      'INSERT INTO documents_fts (rowid, body, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?)',
    );
    this.stmtFtsDocDelete = this.db.prepare(
      `INSERT INTO documents_fts (documents_fts, rowid, body, pinyin_full, pinyin_initials)
       VALUES ('delete', ?, ?, ?, ?)`,
    );
    this.stmtFtsAliasInsert = this.db.prepare(
      'INSERT INTO aliases_fts (rowid, title, url_canonical, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?, ?)',
    );
    this.stmtFtsAliasDelete = this.db.prepare(
      `INSERT INTO aliases_fts (aliases_fts, rowid, title, url_canonical, pinyin_full, pinyin_initials)
       VALUES ('delete', ?, ?, ?, ?, ?)`,
    );
    this.stmtSearchDocFts = this.db.prepare(
      `SELECT d.id AS doc_id, bm25(documents_fts, 1.0, 0.0, 0.0) AS rank
       FROM documents_fts
       JOIN documents d ON d.rowid = documents_fts.rowid
       WHERE documents_fts MATCH ?
       ORDER BY rank ASC, d.id ASC
       LIMIT ?`,
    );
    this.stmtSearchAliasFts = this.db.prepare(
      `SELECT a.doc_id, a.url_canonical, a.title, bm25(aliases_fts, 4.0, 2.0, 0.0, 0.0) AS rank
       FROM aliases_fts
       JOIN aliases a ON a.rowid = aliases_fts.rowid
       WHERE aliases_fts MATCH ?
       ORDER BY rank ASC, a.url_canonical ASC
       LIMIT ?`,
    );
    this.stmtSearchDocPinyin = this.db.prepare(
      `SELECT d.id AS doc_id, bm25(documents_fts, 0.0, 1.0, 1.0) AS rank
       FROM documents_fts
       JOIN documents d ON d.rowid = documents_fts.rowid
       WHERE documents_fts MATCH ?
       ORDER BY rank ASC, d.id ASC
       LIMIT ?`,
    );
    this.stmtSearchAliasPinyin = this.db.prepare(
      `SELECT a.doc_id, a.url_canonical, a.title, bm25(aliases_fts, 0.0, 0.0, 1.2, 1.2) AS rank
       FROM aliases_fts
       JOIN aliases a ON a.rowid = aliases_fts.rowid
       WHERE aliases_fts MATCH ?
       ORDER BY rank ASC, a.url_canonical ASC
       LIMIT ?`,
    );

    this.stmtInsertChunk = this.db.prepare(
      `INSERT INTO chunks (doc_id, ordinal, start_offset, end_offset, vec)
       VALUES (?, ?, ?, ?, ?)`,
    );
    this.stmtDeleteChunks = this.db.prepare('DELETE FROM chunks WHERE doc_id = ?');
    this.stmtChunksByDoc = this.db.prepare(
      `SELECT rowid, ordinal, start_offset, end_offset, vec
       FROM chunks WHERE doc_id = ? ORDER BY ordinal ASC`,
    );
    this.stmtInsertDocVec = this.db.prepare(
      `INSERT INTO document_vecs (doc_id, vec) VALUES (?, ?)
       ON CONFLICT(doc_id) DO UPDATE SET vec = excluded.vec`,
    );
    this.stmtDocVecByDoc = this.db.prepare('SELECT vec FROM document_vecs WHERE doc_id = ?');
    this.stmtClearChunkVecs = this.db.prepare('UPDATE chunks SET vec = NULL WHERE doc_id = ?');
    this.stmtFtsChunkInsert = this.db.prepare(
      `INSERT INTO chunks_fts (rowid, chunk_text, pinyin_full, pinyin_initials)
       VALUES (?, ?, ?, ?)`,
    );
    this.stmtSearchChunksLiteral = this.db.prepare(
      `SELECT c.doc_id, c.ordinal, c.start_offset, c.end_offset,
              bm25(chunks_fts, 1.0, 0.0, 0.0) AS rank
       FROM chunks_fts
       JOIN chunks c ON c.rowid = chunks_fts.rowid
       WHERE chunks_fts MATCH ?
       ORDER BY rank ASC, c.doc_id ASC, c.ordinal ASC
       LIMIT ?`,
    );
    this.stmtDbBytes = this.db.prepare(
      'SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()',
    );
    this.stmtExpired = this.db.prepare(
      `${selectDoc} WHERE expires_at IS NOT NULL AND expires_at <= ?`,
    );
    this.stmtLowestBody = this.db.prepare(
      `${selectDoc} WHERE length(body) > 0 ORDER BY visits_total ASC, rowid ASC LIMIT 1`,
    );
    this.stmtLowestVisits = this.db.prepare(
      `${selectDoc} ORDER BY visits_total ASC, rowid ASC LIMIT 1`,
    );
    this.stmtEmptyBody = this.db.prepare(
      "UPDATE documents SET body = '', simhash = NULL, pinyin_full = '', pinyin_initials = '' WHERE rowid = ?",
    );
    const selectBandDoc = `SELECT rowid, id, body, lang, lang_group, html_lang, simhash, first_seen, last_seen, visits_total, expires_at, pinyin_full, pinyin_initials,
      (SELECT title FROM aliases WHERE aliases.doc_id = documents.id ORDER BY rowid ASC LIMIT 1) AS doc_title
      FROM documents`;
    this.bandStmts = [1, 5, 9, 13].map((start) =>
      this.db.prepare(
        `${selectBandDoc} WHERE simhash IS NOT NULL AND substr(simhash, ${start}, 4) = ?`,
      ),
    );
    this.stmtDocBytes = this.db.prepare(
      `SELECT COALESCE(SUM(length(body)), 0)
            + COALESCE((SELECT SUM(length(vec)) FROM chunks), 0)
            + COALESCE((SELECT SUM(length(vec)) FROM document_vecs), 0) AS bytes
       FROM documents`,
    );
    this.stmtAliasBytes = this.db.prepare(
      'SELECT COALESCE(SUM(length(title) + length(url_canonical)), 0) AS bytes FROM aliases',
    );
    this.stmtAliasView = this.db.prepare(
      `SELECT doc_id, url_canonical, title, visits, first_visit, last_visit
       FROM aliases WHERE doc_id = ? ORDER BY url_canonical ASC`,
    );
    this.stmtDocView = this.db.prepare(
      `SELECT d.id AS doc_id, a.url_canonical, a.title, d.body, d.lang, d.html_lang, d.lang_group,
              d.visits_total, d.simhash, d.expires_at,
              (SELECT COUNT(*) FROM aliases x WHERE x.doc_id = d.id) AS alias_count
       FROM aliases a JOIN documents d ON d.id = a.doc_id
       WHERE a.url_canonical = ?`,
    );
    this.stmtDocsByLangGroup = this.db.prepare(`${selectDoc} WHERE lang_group = ? ORDER BY id ASC`);
  }

  // -------------------------------------------------------------------------
  // 打开 / 恢复 / schema
  // -------------------------------------------------------------------------

  private openWithRecovery(): Database.Database {
    let db: Database.Database | null = null;
    try {
      db = this.open();
      return db;
    } catch (err) {
      if (db) {
        try {
          db.close();
        } catch {
          // 已经坏到关不掉也无所谓，下面直接改名
        }
      }
      // 启动保护：库里本来有数据时，绝不静默降级成空库。
      // 本次事故属于「迁移顺序写错」，不是库损坏，必须让人看见并修复。
      const hadData = this.hasStoredData();
      if (hadData && !forceResetEnabled()) {
        throw this.raiseProtectedStartup(err);
      }
      const quarantined = this.quarantine();
      if (hadData) {
        // 只有显式强制重置且确实隔离了有数据的库才提示；空库/纯损坏的常规恢复保持安静
        console.error(
          `!!! 警告：${FORCE_RESET_ENV} 已开启，已隔离含数据的索引库 ${quarantined}，` +
            '正在新建空库。此开关仅供故障恢复，请勿在生产环境默认开启；' +
            '原库仍可从上述隔离文件手动恢复。',
        );
      }
      const fresh = this.open();
      this.ensureSchema(fresh);
      this.setVersion(fresh, SCHEMA_VERSION);
      return fresh;
    }
  }

  /**
   * 非空库启动失败：先隔离原文件（保留数据便于人工恢复），再抛出可执行的错误。
   * 刻意不继续打开空库——安静地丢数据比启动失败危险得多。
   */
  private raiseProtectedStartup(err: unknown): IndexStartupError {
    const quarantined = this.quarantine();
    const originalExists = existsSync(this.filePath);
    const { step, detail } = describeStartupFailure(err);
    const originalState = originalExists
      ? `是（${this.filePath}；改名失败，原文件未移动）`
      : '否（已改名为上面的被隔离文件）';
    const message = [
      '索引启动已中止：检测到数据库里已有数据，但打开/迁移失败。',
      '为避免静默启用空库，本次不再自动降级启动。',
      `被隔离文件：${quarantined}`,
      `触发原因：${step} 阶段抛出 ${detail}`,
      `原始库是否仍然存在：${originalState}`,
      `恢复操作：修复「${step}」阶段的迁移/打开逻辑后，把 ${quarantined} 改回 ${this.filePath} 再启动；` +
        `若确认这些索引数据可以丢弃，设置环境变量 ${FORCE_RESET_ENV}=1 后重启（会打印警告并重建空库）。`,
    ].join('\n');
    return new IndexStartupError(message, quarantined);
  }

  /**
   * 探测库里是否已有用户数据（documents / aliases 任一非空）。
   * 读不出来（垃圾字节、彻底损坏）时按「无数据」处理，沿用既有恢复路径。
   */
  private hasStoredData(): boolean {
    if (!existsSync(this.filePath)) return false;
    let probe: Database.Database | null = null;
    try {
      probe = new Database(this.filePath, { readonly: true, fileMustExist: true });
      const tables = probe
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('documents', 'aliases')",
        )
        .all() as Array<{ name: string }>;
      for (const table of tables) {
        const row = probe.prepare(`SELECT 1 FROM ${table.name} LIMIT 1`).get();
        if (row !== undefined) return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      try {
        probe?.close();
      } catch {
        // 探测连接的关闭失败不影响主流程
      }
    }
  }

  private open(): Database.Database {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const db = new Database(this.filePath);
    // 出错阶段标记：错误信息据此指出是哪一步 SQL/迁移写错
    let step = '打开数据库文件';
    try {
      db.pragma('journal_mode = WAL');
      step = '设置连接参数（WAL / synchronous / 外键）';
      db.pragma('synchronous = NORMAL');
      db.pragma('foreign_keys = ON');
      db.pragma('busy_timeout = 5000');

      step = 'quick_check 完整性检查';
      const check = db.pragma('quick_check', { simple: true });
      if (typeof check !== 'string' || check.toLowerCase() !== 'ok') {
        throw new Error(`quick_check failed: ${String(check)}`);
      }

      const version = this.version(db);
      if (version === 0) {
        step = '初始化 schema（version=0）';
        this.ensureSchema(db);
        this.setVersion(db, SCHEMA_VERSION);
      } else if (version < SCHEMA_VERSION) {
        step = `迁移 schema（version ${version} → ${SCHEMA_VERSION}）`;
        this.migrate(db);
      } else {
        // 版本不低于当前：只补齐可能缺失的表，不做降级
        step = '补齐 schema（版本未变）';
        this.ensureSchema(db);
      }
      // 语言关联列属于「新增而非重建」：任何路径都补齐，避免旧库缺列
      step = '补齐语言列（html_lang / lang_group）';
      this.ensureLanguageColumns(db);
      // host 列用于按域名定向召回，同样只 ALTER + 回填，不重建任何内容
      step = '补齐 host 列（url_host）';
      this.ensureAliasHostColumn(db);
      // 镜像键列用于 URL 结构层面的镜像合并（移动端 / www / 跟踪参数）
      step = '补齐镜像键列（mirror_key）';
      this.ensureAliasMirrorColumn(db);
      return db;
    } catch (err) {
      // 必须在抛出前关掉句柄，否则 Windows 上隔离改名会被文件锁挡住
      try {
        db.close();
      } catch {
        // 已经坏到关不掉也无所谓，下面由隔离逻辑改名
      }
      const wrapped = asStartupError(err);
      wrapped.startupStep = step;
      throw wrapped;
    }
  }

  private version(db: Database.Database): number {
    const v = db.pragma('user_version', { simple: true });
    return Number(v) || 0;
  }

  private setVersion(db: Database.Database, version: number): void {
    db.pragma(`user_version = ${version}`);
  }

  private ensureSchema(db: Database.Database): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        body TEXT NOT NULL DEFAULT '',
        lang TEXT NOT NULL DEFAULT '',
        html_lang TEXT NOT NULL DEFAULT '',
        lang_group TEXT NOT NULL DEFAULT '',
        simhash TEXT,
        first_seen INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        visits_total INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER,
        pinyin_full TEXT NOT NULL DEFAULT '',
        pinyin_initials TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS documents_visits_idx ON documents (visits_total);
      CREATE INDEX IF NOT EXISTS documents_simhash_b1 ON documents (substr(simhash, 1, 4));
      CREATE INDEX IF NOT EXISTS documents_simhash_b2 ON documents (substr(simhash, 5, 4));
      CREATE INDEX IF NOT EXISTS documents_simhash_b3 ON documents (substr(simhash, 9, 4));
      CREATE INDEX IF NOT EXISTS documents_simhash_b4 ON documents (substr(simhash, 13, 4));

      CREATE TABLE IF NOT EXISTS aliases (
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        url_canonical TEXT NOT NULL UNIQUE,
        url_host TEXT NOT NULL DEFAULT '',
        mirror_key TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        visits INTEGER NOT NULL DEFAULT 0,
        first_visit INTEGER NOT NULL DEFAULT 0,
        last_visit INTEGER NOT NULL DEFAULT 0,
        pinyin_full TEXT NOT NULL DEFAULT '',
        pinyin_initials TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS aliases_doc_idx ON aliases (doc_id);
      -- mirror_key 索引由 ensureAliasMirrorColumn 统一创建：旧库的 aliases 表
      -- 这时还没有该列，放在这里会让迁移在 ALTER 之前就失败

      CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
        body,
        pinyin_full,
        pinyin_initials,
        content = 'documents',
        content_rowid = 'rowid',
        tokenize = 'unicode61'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS aliases_fts USING fts5(
        title,
        url_canonical,
        pinyin_full,
        pinyin_initials,
        content = 'aliases',
        content_rowid = 'rowid',
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        start_offset INTEGER NOT NULL DEFAULT 0,
        end_offset INTEGER NOT NULL DEFAULT 0,
        vec BLOB
      );
      CREATE INDEX IF NOT EXISTS chunks_doc_idx ON chunks (doc_id);
      CREATE UNIQUE INDEX IF NOT EXISTS chunks_doc_ordinal_idx ON chunks (doc_id, ordinal);

      -- 整篇向量（标题 + 正文开头）单独一行：正文块各挂自己的向量，
      -- 两者分工不同，混在同一列里会导致「块向量覆盖了标题锚点」。
      -- 用独立的表而不是「ordinal 0 占位块」，旧库因此不需要迁移：
      -- 旧库里 ordinal 0 上那个向量仍然按「首块向量」解释，行为不变。
      CREATE TABLE IF NOT EXISTS document_vecs (
        doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        vec BLOB NOT NULL
      );
      -- contentless：块文本只存在 documents.body 里，这里只保留倒排索引
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_text,
        pinyin_full,
        pinyin_initials,
        content = '',
        contentless_delete = 1,
        tokenize = 'unicode61'
      );
      -- 触发器保证任何 DELETE FROM chunks 都会同步清掉 FTS 行，杜绝幽灵索引
      CREATE TRIGGER IF NOT EXISTS chunks_fts_delete AFTER DELETE ON chunks BEGIN
        DELETE FROM chunks_fts WHERE rowid = old.id;
      END;

      -- 行为日志：曝光/点击，用于排序层的 CTR 特征（与索引表解耦，不参与 TTL 清理）
      CREATE TABLE IF NOT EXISTS behavior (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url_canonical TEXT NOT NULL,
        query_hash TEXT NOT NULL,
        shown INTEGER NOT NULL DEFAULT 0,
        clicked INTEGER NOT NULL DEFAULT 0,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS behavior_url_idx ON behavior (url_canonical, ts);
      CREATE INDEX IF NOT EXISTS behavior_query_idx ON behavior (query_hash, ts);

      -- 键值元数据：目前只存 embedding 模型指纹，用来在换模型时作废旧向量。
      -- 刻意不放进 user_version：schema 版本与「模型换没换」是两件独立的事。
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  /**
   * 换 embedding 模型后，库里的旧向量维度对不上（384 vs 512），
   * 余弦会恒等于 0 —— 语义通道看起来「全都不相关」，而且没有任何报错。
   *
   * 处理方式：清空 `chunks.vec`（保留正文、块边界与 FTS 倒排），
   * 让这些页面在下次被访问 / 重新入索引时用新模型重建向量。
   * 显式打一行警告，避免「搜索突然变差」被当成玄学。
   */
  private applyEmbedModelFingerprint(): void {
    if (this.embedModelId === '') return;
    const previous = this.readMeta('embed_model');
    const expectedBytes = this.embedDim > 0 ? 4 + this.embedDim : 0;
    let cleared = 0;
    let mismatch = 0;

    if (previous !== '' && previous !== this.embedModelId) {
      // 明确换了模型：所有旧向量一起作废
      const chunkCount = this.db
        .prepare('SELECT COUNT(*) AS c FROM chunks WHERE vec IS NOT NULL')
        .get() as { c?: number } | undefined;
      const docCount = this.db.prepare('SELECT COUNT(*) AS c FROM document_vecs').get() as
        | { c?: number }
        | undefined;
      cleared = (Number(chunkCount?.c) || 0) + (Number(docCount?.c) || 0);
      if (cleared > 0) {
        this.db.exec('UPDATE chunks SET vec = NULL');
        this.db.exec('DELETE FROM document_vecs');
      }
    } else if (expectedBytes > 0) {
      // 同指纹、或老库没有指纹：不能假定向量就是对的。
      // 曾出现过「meta 已写成新模型、向量还是 384 维」的库：余弦恒 0 且无报错。
      // 这里按实际字节数（length(vec) - 4）校验，只保留当前维度的行。
      const chunkMismatch = this.db
        .prepare('SELECT COUNT(*) AS c FROM chunks WHERE vec IS NOT NULL AND length(vec) != ?')
        .get(expectedBytes) as { c?: number } | undefined;
      const docMismatch = this.db
        .prepare('SELECT COUNT(*) AS c FROM document_vecs WHERE length(vec) != ?')
        .get(expectedBytes) as { c?: number } | undefined;
      mismatch = (Number(chunkMismatch?.c) || 0) + (Number(docMismatch?.c) || 0);
      if (mismatch > 0) {
        this.db.prepare('UPDATE chunks SET vec = NULL WHERE length(vec) != ?').run(expectedBytes);
        this.db.prepare('DELETE FROM document_vecs WHERE length(vec) != ?').run(expectedBytes);
      }
    }

    if (cleared + mismatch > 0) {
      // 让块计划失效：后续由 reindexChunkVectors() 按当前模型重建
      this.db.prepare("DELETE FROM meta WHERE key = 'chunk_plan'").run();
      if (cleared > 0) {
        console.warn(
          `[vec] embedding 模型已更换（${previous} → ${this.embedModelId}）：` +
            `清空 ${cleared} 条旧向量，块向量将按新模型重建；字面 / 拼音 / 热表通道不受影响。`,
        );
      } else {
        console.warn(
          `[vec] 清理 ${mismatch} 条维度不符的历史向量（当前 ${this.embedDim} 维）：` +
            '块向量将按当前模型重建；字面 / 拼音 / 热表通道不受影响。',
        );
      }
    }

    if (previous !== this.embedModelId) {
      this.writeMeta('embed_model', this.embedModelId);
    }
  }

  /**
   * 旧布局兼容：更早的版本把「整篇向量」直接存在 chunk 0 上，document_vecs 为空。
   *
   * 不迁移的话，整篇通道没有向量，唯一那条向量会被当成块证据，
   * 门槛从整篇的 0.72 抬到块的 0.78。这里一次性搬到 document_vecs（保留原 chunk 行），
   * 让整篇通道恢复；只搬维度匹配的行，维度不符的已在上一步清掉。
   */
  private migrateLegacyDocVectors(): void {
    if (this.embedDim <= 0) return;
    const info = this.db
      .prepare(
        `INSERT INTO document_vecs (doc_id, vec)
         SELECT c.doc_id, c.vec FROM chunks c
         WHERE c.ordinal = 0 AND c.vec IS NOT NULL AND length(c.vec) = ?
           AND NOT EXISTS (SELECT 1 FROM document_vecs d WHERE d.doc_id = c.doc_id)`,
      )
      .run(4 + this.embedDim);
    if (info.changes > 0) {
      console.log(
        `[vec] 旧布局兼容：${info.changes} 篇的整篇向量从 chunk 0 迁入 document_vecs`,
      );
    }
  }

  private readMeta(key: string): string {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return typeof row?.value === 'string' ? row.value : '';
  }

  private writeMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  /**
   * 块向量计划一致性检测。
   *
   * 背景：块向量按「短文 16 / ≥3500 字长文 32」建立，但老库里的向量是按 16 建好的。
   * 升级后如果不处理，就会出现「老页面只覆盖 16 块、新页面 32 块」的隐性分叉。
   * 这里只比对 meta 指纹并打标记；真正的重建交给主线程用 embedding 模型分批完成，
   * 避免在开库路径里做推理、顶破冷启动预算。
   */
  private ensureChunkPlan(): void {
    const stored = this.readMeta('chunk_plan');
    if (stored === this.chunkPlan) return;
    const docs = this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n?: number };
    const count = Number(docs?.n) || 0;
    if (stored === '' && count === 0) {
      // 全新空库：直接登记当前计划，之后写入都按新分档
      this.writeMeta('chunk_plan', this.chunkPlan);
      return;
    }
    this.chunkPlanStale = true;
    console.warn(
      `[chunk] 检测到旧块向量计划（${stored || '未记录'} → ${this.chunkPlan}）：` +
        `库内共 ${count} 篇内容将逐篇检查，旧覆盖的页面会被重建；` +
        '重建完成前旧页面仍按原有覆盖参与检索。',
    );
  }

  /** 块向量计划状态：主线程据此决定是否启动后台重建 */
  chunkPlanStatus(): ChunkPlanStatus {
    return {
      current: this.chunkPlan,
      stored: this.readMeta('chunk_plan'),
      stale: this.chunkPlanStale,
    };
  }

  /**
   * 取下一批待重建的文档。逐篇比对：
   * - 块边界（ordinal/start/end）与当前分块参数一致；
   * - 块向量的 ordinal 集合恰好等于当前分档采样出的集合。
   * 任一不符就重建该篇的分块行（字面索引随之更新），并交给主线程补向量。
   */
  nextChunkRebuild(limit: number): ChunkRebuildBatch {
    const cap = Math.max(1, Math.floor(limit) || 1);
    if (!this.chunkPlanStale) return { docs: [], done: true };

    const scan = this.db.prepare(
      `SELECT d.rowid AS rowid, d.id AS id, d.body AS body, d.simhash AS simhash,
              (SELECT a.title FROM aliases a WHERE a.doc_id = d.id
               ORDER BY a.visits DESC, a.last_visit DESC, a.url_canonical ASC LIMIT 1) AS title
       FROM documents d WHERE d.rowid > ? ORDER BY d.rowid ASC LIMIT 32`,
    );
    const docs: ChunkRebuildDoc[] = [];
    let done = false;
    while (docs.length < cap) {
      const rows = scan.all(this.chunkScanCursor) as Array<{
        rowid: number;
        id: string;
        body: string;
        simhash: string | null;
        title: string | null;
      }>;
      if (rows.length === 0) {
        done = true;
        break;
      }
      for (const row of rows) {
        this.chunkScanCursor = row.rowid;
        const body = row.body ?? '';
        const title = row.title ?? '';
        if (!this.needsChunkRebuild(row.id, body, title)) continue;
        docs.push({ id: row.id, body, title, simhash: row.simhash ?? null });
        if (docs.length >= cap) break;
      }
    }
    return { docs, done };
  }

  private hasDocVector(docId: string): boolean {
    if (this.embedDim > 0) {
      return (
        this.db
          .prepare('SELECT 1 AS ok FROM document_vecs WHERE doc_id = ? AND length(vec) = ? LIMIT 1')
          .get(docId, 4 + this.embedDim) !== undefined
      );
    }
    return this.db.prepare('SELECT 1 AS ok FROM document_vecs WHERE doc_id = ? LIMIT 1').get(docId) !== undefined;
  }

  private needsChunkRebuild(docId: string, body: string, title: string): boolean {
    const chunks = chunkBody(body, INDEX_CHUNK_OPTIONS);
    const expected = new Set(chunkEmbeddingTexts(body).map((item) => item.ordinal));
    let stored = this.stmtChunksByDoc.all(docId) as ChunkRow[];
    const boundariesMatch =
      stored.length === chunks.length &&
      stored.every(
        (row, i) =>
          row.ordinal === i &&
          row.start_offset === chunks[i].start &&
          row.end_offset === chunks[i].end,
      );
    if (!boundariesMatch) {
      // 旧分块边界（或空正文却残留了旧的 ordinal 0）：先按当前参数重写分块行
      this.rebuildChunkRows(docId, body, chunks);
      stored = [];
    }
    const vecsMatch =
      stored.length === chunks.length &&
      stored.every((row) => (row.vec !== null) === expected.has(row.ordinal));
    const hasDocVec = this.hasDocVector(docId);
    if (hasDocVec && vecsMatch) return false;
    // 空正文、也没标题可编码：写进去只会是零向量，跳过
    if (!hasDocVec && chunks.length === 0 && title.trim() === '' && body.trim() === '') {
      return false;
    }
    return true;
  }

  /** 按当前参数重建某篇的分块行与 chunks_fts；向量先清空，等主线程补 */
  private rebuildChunkRows(
    docId: string,
    body: string,
    chunks = chunkBody(body, INDEX_CHUNK_OPTIONS),
  ): void {
    this.deleteChunkRows(docId);
    for (let ordinal = 0; ordinal < chunks.length; ordinal += 1) {
      const chunk = chunks[ordinal];
      const info = this.stmtInsertChunk.run(docId, ordinal, chunk.start, chunk.end, null);
      if (chunk.text !== '') {
        const chunkPy = pinyinOfChunk(chunk.text);
        this.stmtFtsChunkInsert.run(
          Number(info.lastInsertRowid),
          ftsIndexText(chunk.text),
          ftsIndexText(pinyinFullIndexText(chunkPy.pinyin_full)),
          ftsIndexText(chunkPy.pinyin_initials),
        );
      }
    }
    this.chunkVectors.delete(docId);
    this.hnswUpsertDoc(docId);
  }

  /** 主线程补完块向量后回写。按文档原子替换，绝不把旧计划的向量留在新块上 */
  applyChunkRebuild(docs: readonly ChunkVecUpdate[]): number {
    if (!Array.isArray(docs) || docs.length === 0) return this.chunkRebuildMigrated;
    const setVec = this.db.prepare('UPDATE chunks SET vec = ? WHERE doc_id = ? AND ordinal = ?');
    const current = this.db.prepare('SELECT simhash FROM documents WHERE id = ?');
    const tx = this.db.transaction((items: readonly ChunkVecUpdate[]) => {
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || !Array.isArray(item.vectors)) continue;
        const row = current.get(item.id) as { simhash: string | null } | undefined;
        if (!row) continue; // 已被删除
        if ((row.simhash ?? null) !== (item.simhash ?? null)) {
          // 取件后正文被改写：这批向量对应的已不是取到的那篇正文，丢弃
          this.chunkRebuildConflict = true;
          continue;
        }
        this.stmtClearChunkVecs.run(item.id);
        const mem: MemVec[] = [];
        item.vectors.forEach((vec, ordinal) => {
          if (!Array.isArray(vec) || vec.length === 0) return;
          const buf = encodeVecQ8(vec);
          setVec.run(buf, item.id, ordinal);
          mem.push(memVecOf(decodeVecQ8(buf)));
        });
        if (mem.length > 0) this.chunkVectors.set(item.id, mem);
        else this.chunkVectors.delete(item.id);
        // 整篇向量：旧维度被清掉后，靠这一路重建回来
        if (Array.isArray(item.docVector) && item.docVector.length > 0) {
          const docBuf = encodeVecQ8(item.docVector);
          this.stmtInsertDocVec.run(item.id, docBuf);
          this.docVectors.set(item.id, memVecOf(decodeVecQ8(docBuf)));
        }
        this.hnswUpsertDoc(item.id);
        this.chunkRebuildMigrated += 1;
      }
    });
    tx(docs);
    return this.chunkRebuildMigrated;
  }

  /** 收尾：没有冲突才落计划指纹；有冲突则保持 stale，让主线程再扫一遍 */
  finishChunkRebuild(): ChunkRebuildResult {
    const migrated = this.chunkRebuildMigrated;
    this.chunkRebuildMigrated = 0;
    if (!this.chunkPlanStale) return { migrated, complete: true };
    const complete = !this.chunkRebuildConflict;
    this.chunkRebuildConflict = false;
    this.chunkScanCursor = 0;
    if (!complete) return { migrated, complete: false };
    this.writeMeta('chunk_plan', this.chunkPlan);
    this.chunkPlanStale = false;
    if (migrated > 0) console.log(`[chunk] 块向量已按当前分档重建：${migrated} 篇`);
    return { migrated, complete: true };
  }

  /**
   * 跨语言关联信号的两列：html_lang（`<html lang>`）与 lang_group（hreflang 内容组）。
   * 只做 ALTER TABLE，不重建任何正文，保证旧库升级后正文仍各存各的。
   */
  private ensureLanguageColumns(db: Database.Database): void {
    const cols = this.columnNames(db, 'documents');
    if (!cols.includes('html_lang')) {
      db.exec("ALTER TABLE documents ADD COLUMN html_lang TEXT NOT NULL DEFAULT ''");
    }
    if (!cols.includes('lang_group')) {
      db.exec("ALTER TABLE documents ADD COLUMN lang_group TEXT NOT NULL DEFAULT ''");
    }
    db.exec('CREATE INDEX IF NOT EXISTS documents_lang_group_idx ON documents (lang_group)');
  }

  /**
   * host 列：按域名定向召回依赖它做等值收窄（不再靠 LIKE / FTS 猜）。
   * 旧库 / 迁移写入的行补空值，随后逐行回填；不会触碰正式内容。
   */
  private ensureAliasHostColumn(db: Database.Database): void {
    const cols = this.columnNames(db, 'aliases');
    if (!cols.includes('url_host')) {
      db.exec("ALTER TABLE aliases ADD COLUMN url_host TEXT NOT NULL DEFAULT ''");
    }
    const missing = db
      .prepare("SELECT rowid, url_canonical FROM aliases WHERE url_host = ''")
      .all() as Array<{ rowid: number; url_canonical: string }>;
    if (missing.length > 0) {
      const upd = db.prepare('UPDATE aliases SET url_host = ? WHERE rowid = ?');
      const tx = db.transaction(() => {
        for (const row of missing) upd.run(hostOfUrl(row.url_canonical), row.rowid);
      });
      tx();
    }
    db.exec('CREATE INDEX IF NOT EXISTS aliases_host_idx ON aliases (url_host)');
  }

  /**
   * 镜像键列：URL 结构镜像（同 path、仅站点前缀 / 跟踪参数不同）的归一键。
   * 与 host 列一样只做 ALTER + 回填，不重建任何内容；旧库升级后历史别名也能参与镜像合并。
   */
  private ensureAliasMirrorColumn(db: Database.Database): void {
    const cols = this.columnNames(db, 'aliases');
    if (!cols.includes('mirror_key')) {
      db.exec("ALTER TABLE aliases ADD COLUMN mirror_key TEXT NOT NULL DEFAULT ''");
    }
    const missing = db
      .prepare("SELECT rowid, url_canonical FROM aliases WHERE mirror_key = ''")
      .all() as Array<{ rowid: number; url_canonical: string }>;
    if (missing.length > 0) {
      const upd = db.prepare('UPDATE aliases SET mirror_key = ? WHERE rowid = ?');
      const tx = db.transaction(() => {
        for (const row of missing) {
          upd.run(mirrorKeyOf(row.url_canonical) ?? '', row.rowid);
        }
      });
      tx();
    }
    db.exec('CREATE INDEX IF NOT EXISTS aliases_mirror_idx ON aliases (mirror_key)');
  }

  /**
   * v1/v2 的 documents 一行 = 一个 URL；v3 拆成 documents（内容）+ aliases（地址）。
   * 判定依据是实际列而非 user_version（user_version 可能被人工改小）。
   */
  private migrate(db: Database.Database): void {
    const cols = this.columnNames(db, 'documents');
    const legacyLayout = cols.includes('url_canonical');

    if (!legacyLayout) {
      this.migrateToV6(db);
      return;
    }

    const tx = db.transaction(() => {
      if (!cols.includes('expires_at')) {
        db.exec('ALTER TABLE documents ADD COLUMN expires_at INTEGER');
      }

      const oldDocs = db
        .prepare(
          `SELECT rowid, id, url_canonical, title, body, lang,
                  first_visit, last_visit, visits, simhash, expires_at
           FROM documents`,
        )
        .all() as LegacyRow[];

      let oldChunks: Array<{ doc_id: string; ordinal: number; vec: Buffer }> = [];
      try {
        oldChunks = db.prepare('SELECT doc_id, ordinal, vec FROM chunks').all() as typeof oldChunks;
      } catch {
        oldChunks = [];
      }

      db.exec(`
        DROP TABLE IF EXISTS chunks_fts;
        DROP TABLE IF EXISTS chunks;
        DROP TABLE IF EXISTS documents_fts;
        DROP TABLE IF EXISTS aliases_fts;
        DROP TABLE IF EXISTS aliases;
        DROP TABLE documents;
      `);
      this.ensureSchema(db);

      const insDoc = db.prepare(
        `INSERT INTO documents
         (id, body, simhash, first_seen, last_seen, visits_total, lang, expires_at, pinyin_full, pinyin_initials)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insAlias = db.prepare(
        `INSERT INTO aliases
         (doc_id, url_canonical, title, visits, first_visit, last_visit, pinyin_full, pinyin_initials)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insFtsDoc = db.prepare(
        'INSERT INTO documents_fts (rowid, body, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?)',
      );
      const insFtsAlias = db.prepare(
        'INSERT INTO aliases_fts (rowid, title, url_canonical, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?, ?)',
      );
      const insChunk = db.prepare(
        `INSERT INTO chunks (doc_id, ordinal, start_offset, end_offset, vec)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const insFtsChunk = db.prepare(
        `INSERT INTO chunks_fts (rowid, chunk_text, pinyin_full, pinyin_initials)
         VALUES (?, ?, ?, ?)`,
      );

      const oldVec = new Map<string, Buffer>();
      for (const c of oldChunks) {
        if (!oldVec.has(c.doc_id)) oldVec.set(c.doc_id, c.vec);
      }

      for (const o of oldDocs) {
        const body = o.body ?? '';
        const title = o.title ?? '';
        const docPy = pinyinOfBody(body);
        const info = insDoc.run(
          o.id,
          body,
          o.simhash ?? null,
          o.first_visit ?? 0,
          o.last_visit ?? 0,
          o.visits ?? 0,
          o.lang ?? '',
          o.expires_at ?? null,
          docPy.pinyin_full,
          docPy.pinyin_initials,
        );
        insFtsDoc.run(
          Number(info.lastInsertRowid),
          ftsIndexText(body),
          ftsIndexText(pinyinFullIndexText(docPy.pinyin_full)),
          ftsIndexText(docPy.pinyin_initials),
        );
        for (const row of legacyChunkPayload(body, oldVec.get(o.id) ?? null)) {
          const chunkInfo = insChunk.run(o.id, row.ordinal, row.start, row.end, row.vec);
          if (row.text !== '') {
            const chunkPy = pinyinOfChunk(row.text);
            insFtsChunk.run(
              Number(chunkInfo.lastInsertRowid),
              ftsIndexText(row.text),
              ftsIndexText(pinyinFullIndexText(chunkPy.pinyin_full)),
              ftsIndexText(chunkPy.pinyin_initials),
            );
          }
        }
        const aliasPy = pinyinOfTitle(title);
        const alias = insAlias.run(
          o.id,
          o.url_canonical,
          title,
          o.visits ?? 0,
          o.first_visit ?? 0,
          o.last_visit ?? 0,
          aliasPy.pinyin_full,
          aliasPy.pinyin_initials,
        );
        insFtsAlias.run(
          Number(alias.lastInsertRowid),
          ftsIndexText(title),
          ftsIndexText(o.url_canonical),
          ftsIndexText(pinyinFullIndexText(aliasPy.pinyin_full)),
          ftsIndexText(aliasPy.pinyin_initials),
        );
      }

      this.setVersion(db, SCHEMA_VERSION);
    });
    tx();
  }

  private columnNames(db: Database.Database, table: string): string[] {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>;
    return rows.map((r) => r.name);
  }

  /** 建表/建虚拟表语句（用来判断 FTS 是否已是 contentless 形态） */
  private tableSql(db: Database.Database, name: string): string {
    const row = db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name) as
      { sql: string } | undefined;
    return row?.sql ?? '';
  }

  /**
   * v3/v4/v5 → v6：补拼音列、按分块重建 chunks 与 contentless chunks_fts，
   * 并回填老数据。迁移在单个事务里完成；迁移后老数据既能按字面检索，
   * 也能按拼音检索，正文也能按 200–300 字的分块命中。
   */
  private migrateToV6(db: Database.Database): void {
    const docCols = this.columnNames(db, 'documents');
    const aliasCols = this.columnNames(db, 'aliases');
    const docFtsCols = this.columnNames(db, 'documents_fts');
    const aliasFtsCols = this.columnNames(db, 'aliases_fts');
    const chunkCols = this.columnNames(db, 'chunks');
    const chunkFtsCols = this.columnNames(db, 'chunks_fts');

    const needsPinyin =
      !docCols.includes('pinyin_full') ||
      !docCols.includes('pinyin_initials') ||
      !aliasCols.includes('pinyin_full') ||
      !aliasCols.includes('pinyin_initials') ||
      !docFtsCols.includes('pinyin_full') ||
      !aliasFtsCols.includes('pinyin_full');

    // v4 的 chunks 只有 vec；v5 带 chunk_text；v6 只保留 offset +
    // contentless chunks_fts。任一项不满足都要重建。
    const chunkFtsSql = this.tableSql(db, 'chunks_fts');
    const needsChunkRebuild =
      chunkCols.includes('chunk_text') ||
      !chunkCols.includes('start_offset') ||
      !chunkCols.includes('end_offset') ||
      !chunkFtsCols.includes('chunk_text') ||
      !chunkFtsSql.includes('contentless_delete');

    if (!needsPinyin && !needsChunkRebuild) {
      this.ensureSchema(db);
      this.setVersion(db, SCHEMA_VERSION);
      return;
    }

    const tx = db.transaction(() => {
      // 1) 拼音列：旧 FTS 列数不足，external content 的 delete 无法沿用，直接重建
      if (needsPinyin) {
        if (!docCols.includes('pinyin_full')) {
          db.exec("ALTER TABLE documents ADD COLUMN pinyin_full TEXT NOT NULL DEFAULT ''");
        }
        if (!docCols.includes('pinyin_initials')) {
          db.exec("ALTER TABLE documents ADD COLUMN pinyin_initials TEXT NOT NULL DEFAULT ''");
        }
        if (!aliasCols.includes('pinyin_full')) {
          db.exec("ALTER TABLE aliases ADD COLUMN pinyin_full TEXT NOT NULL DEFAULT ''");
        }
        if (!aliasCols.includes('pinyin_initials')) {
          db.exec("ALTER TABLE aliases ADD COLUMN pinyin_initials TEXT NOT NULL DEFAULT ''");
        }
        db.exec(`
          DROP TABLE IF EXISTS documents_fts;
          DROP TABLE IF EXISTS aliases_fts;
        `);
      }

      // 2) 先把旧向量读出来，重建 chunks 表时按 doc 挂到首块
      const oldVectors = new Map<string, Buffer>();
      if (chunkCols.length > 0) {
        const oldRows = db
          .prepare('SELECT doc_id, vec FROM chunks WHERE vec IS NOT NULL ORDER BY doc_id, ordinal')
          .all() as Array<{ doc_id: string; vec: Buffer }>;
        for (const row of oldRows) {
          if (!oldVectors.has(row.doc_id)) oldVectors.set(row.doc_id, row.vec);
        }
      }

      // 3) 重建 chunks 表（v6 去掉 chunk_text / pinyin 列，FTS 改 contentless）
      if (needsChunkRebuild) {
        db.exec(`
          DROP TABLE IF EXISTS chunks_fts;
          DROP INDEX IF EXISTS chunks_doc_idx;
          DROP INDEX IF EXISTS chunks_doc_ordinal_idx;
        `);
        if (chunkCols.length > 0) {
          db.exec('ALTER TABLE chunks RENAME TO chunks_old');
        }
      }
      this.ensureSchema(db);

      // 4) 回填拼音列并重灌 FTS
      if (needsPinyin) {
        const updDocPy = db.prepare(
          'UPDATE documents SET pinyin_full = ?, pinyin_initials = ? WHERE rowid = ?',
        );
        const insFtsDoc = db.prepare(
          'INSERT INTO documents_fts (rowid, body, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?)',
        );
        const docs = db.prepare('SELECT rowid, body FROM documents').all() as Array<{
          rowid: number;
          body: string;
        }>;
        for (const row of docs) {
          const body = row.body ?? '';
          const py = pinyinOfBody(body);
          updDocPy.run(py.pinyin_full, py.pinyin_initials, row.rowid);
          insFtsDoc.run(
            row.rowid,
            ftsIndexText(body),
            ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
            ftsIndexText(py.pinyin_initials),
          );
        }

        const updAliasPy = db.prepare(
          'UPDATE aliases SET pinyin_full = ?, pinyin_initials = ? WHERE rowid = ?',
        );
        const insFtsAlias = db.prepare(
          'INSERT INTO aliases_fts (rowid, title, url_canonical, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?, ?)',
        );
        const aliases = db
          .prepare('SELECT rowid, title, url_canonical FROM aliases')
          .all() as Array<{
          rowid: number;
          title: string;
          url_canonical: string;
        }>;
        for (const row of aliases) {
          const title = row.title ?? '';
          const py = pinyinOfTitle(title);
          updAliasPy.run(py.pinyin_full, py.pinyin_initials, row.rowid);
          insFtsAlias.run(
            row.rowid,
            ftsIndexText(title),
            ftsIndexText(row.url_canonical),
            ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
            ftsIndexText(py.pinyin_initials),
          );
        }
      }

      // 5) 为已有文档重建正文分块与 chunks_fts
      if (needsChunkRebuild) {
        const insChunk = db.prepare(
          `INSERT INTO chunks (doc_id, ordinal, start_offset, end_offset, vec)
           VALUES (?, ?, ?, ?, ?)`,
        );
        const insFtsChunk = db.prepare(
          `INSERT INTO chunks_fts (rowid, chunk_text, pinyin_full, pinyin_initials)
           VALUES (?, ?, ?, ?)`,
        );
        const docs = db.prepare('SELECT id, body FROM documents').all() as Array<{
          id: string;
          body: string;
        }>;
        for (const doc of docs) {
          const body = doc.body ?? '';
          for (const row of legacyChunkPayload(body, oldVectors.get(doc.id) ?? null)) {
            const info = insChunk.run(doc.id, row.ordinal, row.start, row.end, row.vec);
            if (row.text !== '') {
              const chunkPy = pinyinOfChunk(row.text);
              insFtsChunk.run(
                Number(info.lastInsertRowid),
                ftsIndexText(row.text),
                ftsIndexText(pinyinFullIndexText(chunkPy.pinyin_full)),
                ftsIndexText(chunkPy.pinyin_initials),
              );
            }
          }
        }
        db.exec('DROP TABLE IF EXISTS chunks_old');
      }

      this.setVersion(db, SCHEMA_VERSION);
    });
    tx();
  }

  /** 把损坏文件改名隔离成 .corrupt-<时间戳>，返回隔离文件的完整路径 */
  private quarantine(): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = `${this.filePath}.corrupt-${stamp}`;
    for (const suffix of ['', '-wal', '-shm']) {
      const src = `${this.filePath}${suffix}`;
      if (!existsSync(src)) continue;
      const dst = suffix === '' ? target : `${target}${suffix}`;
      try {
        renameSync(src, dst);
      } catch {
        // 单个文件改名失败不影响主流程；主库文件若还在，下一次 open 会再次走隔离
      }
    }
    return target;
  }

  private loadVectors(): void {
    // 整篇向量（标题 + 正文开头）先入，块向量按 ordinal 追加：
    // 同一文档的多个向量走「取最高分」聚合，所以顺序只影响 HNSW 节点 id，不影响打分。
    // 这里必须现取现 prepare：构造函数是在语句初始化之前调 loadVectors 的
    const docRows = this.db.prepare('SELECT doc_id, vec FROM document_vecs').all() as Array<{
      doc_id: string;
      vec: Buffer;
    }>;
    const rows = this.db
      .prepare('SELECT doc_id, vec FROM chunks WHERE vec IS NOT NULL ORDER BY doc_id, ordinal')
      .all() as Array<{ doc_id: string; vec: Buffer }>;
    this.docVectors.clear();
    this.chunkVectors.clear();
    for (const row of docRows) {
      this.docVectors.set(row.doc_id, memVecOf(decodeVecQ8(row.vec)));
    }
    for (const row of rows) {
      const list = this.chunkVectors.get(row.doc_id) ?? [];
      list.push(memVecOf(decodeVecQ8(row.vec)));
      this.chunkVectors.set(row.doc_id, list);
    }
    this.hnswOpen();
  }

  // -------------------------------------------------------------------------
  // 元数据过滤索引（P0-1）：doc 级位图，掩码惰性重建
  // -------------------------------------------------------------------------

  /** 从 SQL 装载 doc 级元数据（documents + aliases 聚合 host 列表） */
  private filterLoad(): void {
    if (!this.filterIndex) return;
    const docs = this.db
      .prepare('SELECT id, last_seen, visits_total, lang FROM documents')
      .all() as Array<{
      id: string;
      last_seen: number;
      visits_total: number;
      lang: string;
    }>;
    const hostsByDoc = new Map<string, string[]>();
    const aliasRows = this.db
      .prepare("SELECT doc_id, url_host FROM aliases WHERE url_host <> ''")
      .all() as Array<{ doc_id: string; url_host: string }>;
    for (const r of aliasRows) {
      const list = hostsByDoc.get(r.doc_id) ?? [];
      if (!list.includes(r.url_host)) list.push(r.url_host);
      hostsByDoc.set(r.doc_id, list);
    }
    for (const d of docs) {
      this.filterIndex.addDoc({
        id: d.id,
        lastSeen: d.last_seen,
        visits: d.visits_total,
        lang: langPrefixOf(d.lang),
        hosts: hostsByDoc.get(d.id) ?? [],
      });
    }
  }

  /** 组合过滤掩码；索引未装载或写路径置脏时从 SQL 全量重读。无条件时返回 null（不过滤） */
  private filterMaskFor(filter: FilterCriteria): DocMask | null {
    if (!this.filterIndex || this.filterDirty) {
      this.filterIndex = new MetadataFilterIndex();
      this.filterLoad();
      this.filterDirty = false;
    }
    return this.filterIndex.composeMask(filter, this.now());
  }

  // -------------------------------------------------------------------------
  // HNSW 近邻图（P0-2）：开库建图，写删增量维护
  // -------------------------------------------------------------------------

  /**
   * 开库时一次性构建 HNSW 近邻图。只在向量文档数达到 hnswMinNodes 时构建；
   * 运行期才越过阈值的库在下次启动时构建，避免把秒级建图成本压进写入路径。
   * 维度取众数：旧模型遗留的异维度向量不进图（cosineQ8 对其本就返回 0）。
   */
  private hnswOpen(): void {
    this.hnsw = null;
    // 阈值按「向量节点数」而不是「文档数」：逐块挂向量之后，一篇页面就有十几个节点，
    // 还按文档数算的话永远够不到阈值，检索会一直退化成暴力扫（实测 p95 26ms → 67ms）。
    const nodeCount = this.vectorNodeCount();
    if (this.hnswMinNodes <= 0 || nodeCount < this.hnswMinNodes) return;
    const dimCount = new Map<number, number>();
    for (const v of this.docVectors.values()) {
      dimCount.set(v.data.length, (dimCount.get(v.data.length) ?? 0) + 1);
    }
    for (const list of this.chunkVectors.values()) {
      for (const v of list) {
        dimCount.set(v.data.length, (dimCount.get(v.data.length) ?? 0) + 1);
      }
    }
    let dim = -1;
    let best = 0;
    for (const [d, c] of dimCount) {
      if (c > best) {
        best = c;
        dim = d;
      }
    }
    if (dim <= 0) return;
    const graph = new HnswIndex();
    // 节点 id 的末段标了来源：`d` = 整篇，`c<i>` = 第 i 块。
    // 检索时按来源给不同的下限，所以这个后缀不是装饰。
    for (const [docId, v] of this.docVectors) {
      if (v.data.length === dim) graph.add(`${docId}\u0000d`, v.data, docId);
    }
    for (const [docId, list] of this.chunkVectors) {
      list.forEach((v, i) => {
        if (v.data.length === dim) graph.add(`${docId}\u0000c${i}`, v.data, docId);
      });
    }
    this.hnsw = graph;
  }

  /** 有向量的文档 id 集合（整篇或块级，任一即可） */
  private vectorDocIds(): Set<string> {
    const ids = new Set<string>(this.docVectors.keys());
    for (const id of this.chunkVectors.keys()) ids.add(id);
    return ids;
  }

  /** 某条查询向量在该文档全部向量（整篇 + 各块）上的最高余弦 */
  private maxCosineOverDoc(docId: string, query: readonly number[]): number {
    let qNormSq = 0;
    for (let i = 0; i < query.length; i += 1) qNormSq += query[i] * query[i];
    const qNorm = Math.sqrt(qNormSq);
    let best = -Infinity;
    const docVec = this.docVectors.get(docId);
    if (docVec && docVec.data.length === query.length) {
      best = cosineQ8WithNorm(query, qNorm, docVec.data, docVec.norm);
    }
    for (const chunk of this.chunkVectors.get(docId) ?? []) {
      if (chunk.data.length !== query.length) continue;
      const s = cosineQ8WithNorm(query, qNorm, chunk.data, chunk.norm);
      if (s > best) best = s;
    }
    return best;
  }

  /**
   * 短半句的标题字面证据。
   *
   * 标题单独没有向量节点，整篇向量又是「标题 + 正文开头」——标题只占前几个
   * token，长正文会把它的语义稀释掉。于是「标题 + 正文深处」这种查询里，
   * 标题那半常常过不了 0.70 的余弦门槛（holdout3 法语 4/14 条直接返空）。
   * 这里补一条**只在短半句上生效**的字面兜底：半句的词有六成出现在标题里，
   * 就算这一半有证据。长半句不走这条路——正文细节本来就该由块向量证明。
   */
  private titleCovers(docId: string, text: string): boolean {
    const half = foldForMatch(text);
    if (half.length < 4) return false;
    const rows = this.stmtAliasesByDoc.all(docId) as Array<{ title: string }>;
    if (rows.length === 0) return false;
    // 只算实词：2 字母词多是冠词/连词（en/fr/es 的 le、si、de），
    // 把它们算进分母会把「标题 + 连接词」的覆盖率压到 50% 以下。
    const words = half.split(' ').filter((w) => w.length >= 3);
    const grams = words.length >= 2 ? null : bigrams(half.replace(/ /g, ''));
    for (const row of rows) {
      const title = foldForMatch(row.title);
      if (title.includes(half)) return true;
      if (words.length >= 2) {
        const hit = words.filter((w) => title.includes(w)).length;
        if (hit >= 2 && hit / words.length >= 0.6) return true;
      } else if (grams && grams.length >= 6) {
        let hit = 0;
        for (const g of grams) if (title.includes(g)) hit += 1;
        if (hit / grams.length >= 0.6) return true;
      }
    }
    return false;
  }

  /** 子查询证据：向量分够，或短半句的字面标题覆盖够 */
  private hasSubQueryEvidence(
    docId: string,
    check: { vector: readonly number[]; minScore: number; text?: string },
  ): boolean {
    if (this.maxCosineOverDoc(docId, check.vector) >= check.minScore) return true;
    if (typeof check.text === 'string') {
      return check.text.length <= 40 && this.titleCovers(docId, check.text);
    }
    return false;
  }

  /** 向量节点总数（整篇 + 各块），HNSW 建图阈值与容量都用这个数 */
  private vectorNodeCount(): number {
    let n = this.docVectors.size;
    for (const list of this.chunkVectors.values()) n += list.length;
    return n;
  }

  /** 写路径：该文档向量变化后同步进近邻图（图未构建时为空操作） */
  private hnswUpsertDoc(docId: string): void {
    const graph = this.hnsw;
    if (!graph) return;
    graph.removeGroup(docId);
    const docVec = this.docVectors.get(docId);
    if (docVec && docVec.data.length === graph.vectorDim) {
      graph.add(`${docId}\u0000d`, docVec.data, docId);
    }
    const list = this.chunkVectors.get(docId) ?? [];
    list.forEach((v, i) => {
      if (v.data.length === graph.vectorDim) {
        graph.add(`${docId}\u0000c${i}`, v.data, docId);
      }
    });
  }

  /** 删除路径：从近邻图移除该文档，墓碑过多时重建 */
  private hnswDropDoc(docId: string): void {
    if (!this.hnsw) return;
    this.hnsw.removeGroup(docId);
    this.hnsw.maybeRebuild();
  }

  // -------------------------------------------------------------------------
  // 写入
  // -------------------------------------------------------------------------

  upsert(docs: readonly StoreDocument[]): void {
    for (const doc of docs) {
      if (!doc || typeof doc.id !== 'string' || typeof doc.url !== 'string') {
        continue;
      }
      if (doc.id === '' || doc.url.trim() === '') continue;
      this.pending.push(doc);
    }
    if (this.pending.length >= BATCH_SIZE) {
      this.flush();
      return;
    }
    if (this.pending.length > 0 && this.flushTimer === null) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flush();
      }, BATCH_DELAY_MS);
    }
  }

  flush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushPending();
    this.enforceQuotaInternal();
    this.maybeBuildHnsw();
  }

  /**
   * 空库开出来之后才灌满文档时，节点数会越过阈值；不在这里补建的话
   * `hnsw` 会一直是 null，**整个进程**都退化成暴力扫——eval 就是这个场景，
   * 实测同样一份库 p95 相差十几毫秒。建图放在 flush 之后（写事务已结束），
   * 只在首次越过阈值时做一次，后续写入走增量维护。
   */
  private maybeBuildHnsw(): void {
    if (this.hnsw || this.hnswMinNodes <= 0) return;
    if (this.vectorNodeCount() < this.hnswMinNodes) return;
    this.hnswOpen();
  }

  private flushPending(): void {
    if (this.pending.length === 0) return;
    const batch = this.pending.splice(0, this.pending.length);
    const now = this.now();
    const tx = this.db.transaction((docs: StoreDocument[]) => {
      for (const doc of docs) this.upsertOne(doc, now);
    });
    tx(batch);
    this.filterDirty = true;
  }

  private upsertOne(doc: StoreDocument, now: number): void {
    const urlCanonical = canonicalUrl(doc.url) || doc.url.trim();
    if (urlCanonical === '') return;

    const title = typeof doc.title === 'string' ? doc.title : '';
    const body = typeof doc.body === 'string' ? doc.body : '';
    const lang = typeof doc.lang === 'string' ? doc.lang : '';
    const htmlLang =
      typeof doc.htmlLang === 'string' && doc.htmlLang.trim() !== '' ? doc.htmlLang.trim() : lang;
    // 正文之外的跨语言关联信号：hreflang 互指 → 同一内容组键
    const langGroup = langGroupKeyOf(urlCanonical, doc.hreflang);
    const visits = Math.max(0, Math.trunc(doc.visits ?? 0));
    const firstVisit = this.numOr(doc.firstVisit, now);
    const lastVisit = this.numOr(doc.lastVisit, now);
    const expiresAt = doc.expiresAt === undefined || doc.expiresAt === null ? null : doc.expiresAt;
    const hasExpiry = typeof doc.expiresAt === 'number';

    // 1) 这个 URL 访问过：更新别名，必要时同步正文
    const alias = this.stmtAliasByUrl.get(urlCanonical) as AliasRef | undefined;
    if (alias) {
      this.updateAliasVisit(alias, {
        title,
        body,
        lang,
        htmlLang,
        langGroup,
        visits,
        firstVisit,
        lastVisit,
        expiresAt,
        hasExpiry,
        embedding: doc.embedding,
        chunkEmbeddings: doc.chunkEmbeddings,
      });
      return;
    }

    // 2) 没访问过：先看 URL 结构是否与已有页面构成镜像（不等正文相似度）
    const mirrorKey = mirrorKeyOf(urlCanonical) ?? '';
    const mirror = mirrorKey === '' ? null : this.findMirror(mirrorKey, urlCanonical, lang, body);
    // 3) 再看正文是否与已有内容相似（还需标题高度重合）
    const hash = body.trim() === '' ? null : simhash64(body);
    const similar = mirror ?? (hash ? this.findSimilar(hash, title, body, lang) : null);
    if (similar) {
      // 内容已存在：只追加一条别名，正文不再存第二份
      this.insertAlias(similar.id, urlCanonical, title, visits, firstVisit, lastVisit);
      this.touchDoc(similar.id, lastVisit, firstVisit);
      // 同内容页首次带来 hreflang 时补齐内容组键（不覆盖已有组键）
      if (similar.lang_group === '' && langGroup !== '') {
        this.db
          .prepare('UPDATE documents SET lang_group = ? WHERE rowid = ?')
          .run(langGroup, similar.rowid);
      }
      if (hasExpiry) {
        this.mergeExpiry(similar, expiresAt);
      }
      this.applyEmbedding(similar.id, doc.embedding);
      return;
    }

    // 4) 全新内容：新建 doc + 首条别名
    const docId = this.freeDocId(doc.id);
    this.insertDoc(docId, body, hash, lang, langGroup, htmlLang, firstVisit, lastVisit, expiresAt);
    this.insertAlias(docId, urlCanonical, title, visits, firstVisit, lastVisit);
    this.touchDoc(docId, lastVisit, firstVisit);
    this.writeChunks(docId, body, doc.embedding, doc.chunkEmbeddings);
  }

  private freeDocId(preferred: string): string {
    if (!this.stmtDocById.get(preferred)) return preferred;
    let n = 2;
    while (this.stmtDocById.get(`${preferred}-${n}`)) n += 1;
    return `${preferred}-${n}`;
  }

  private insertDoc(
    id: string,
    body: string,
    hash: string | null,
    lang: string,
    langGroup: string,
    htmlLang: string,
    firstSeen: number,
    lastSeen: number,
    expiresAt: number | null,
  ): void {
    const py = pinyinOfBody(body);
    const info = this.stmtInsertDoc.run(
      id,
      body,
      hash,
      lang,
      langGroup,
      htmlLang,
      firstSeen,
      lastSeen,
      0,
      expiresAt,
      py.pinyin_full,
      py.pinyin_initials,
    );
    this.stmtFtsDocInsert.run(
      Number(info.lastInsertRowid),
      ftsIndexText(body),
      ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
      ftsIndexText(py.pinyin_initials),
    );
  }

  private insertAlias(
    docId: string,
    urlCanonical: string,
    title: string,
    visits: number,
    firstVisit: number,
    lastVisit: number,
  ): void {
    const py = pinyinOfTitle(title);
    const info = this.stmtInsertAlias.run(
      docId,
      urlCanonical,
      hostOfUrl(urlCanonical),
      mirrorKeyOf(urlCanonical) ?? '',
      title,
      visits,
      firstVisit,
      lastVisit,
      py.pinyin_full,
      py.pinyin_initials,
    );
    this.stmtFtsAliasInsert.run(
      Number(info.lastInsertRowid),
      ftsIndexText(title),
      ftsIndexText(urlCanonical),
      ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
      ftsIndexText(py.pinyin_initials),
    );
  }

  /** 已访问过的 URL：更新标题/访问信息，正文有变化时同步 FTS 与向量 */
  private updateAliasVisit(
    alias: AliasRef,
    next: {
      title: string;
      body: string;
      lang: string;
      htmlLang: string;
      langGroup: string;
      visits: number;
      firstVisit: number;
      lastVisit: number;
      expiresAt: number | null;
      hasExpiry: boolean;
      embedding: number[] | undefined;
      chunkEmbeddings?: number[][] | undefined;
    },
  ): void {
    const title = next.title;
    const visits = Math.max(alias.visits, next.visits);
    const firstVisit =
      alias.first_visit > 0 ? Math.min(alias.first_visit, next.firstVisit) : next.firstVisit;
    const lastVisit = Math.max(alias.last_visit, next.lastVisit);

    if (title !== alias.title) {
      // external content FTS 的 delete 需要旧的索引文本
      this.stmtFtsAliasDelete.run(
        alias.rowid,
        ftsIndexText(alias.title),
        ftsIndexText(alias.url_canonical),
        ftsIndexText(pinyinFullIndexText(alias.pinyin_full)),
        ftsIndexText(alias.pinyin_initials),
      );
      const py = pinyinOfTitle(title);
      this.stmtUpdateAlias.run(
        title,
        visits,
        firstVisit,
        lastVisit,
        py.pinyin_full,
        py.pinyin_initials,
        alias.rowid,
      );
      this.stmtFtsAliasInsert.run(
        alias.rowid,
        ftsIndexText(title),
        ftsIndexText(alias.url_canonical),
        ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
        ftsIndexText(py.pinyin_initials),
      );
    } else {
      this.stmtUpdateAlias.run(
        title,
        visits,
        firstVisit,
        lastVisit,
        alias.pinyin_full,
        alias.pinyin_initials,
        alias.rowid,
      );
    }

    const doc = this.stmtDocById.get(alias.doc_id) as DocRef | undefined;
    if (doc) {
      const body = next.body;
      if (body.trim() !== '' && body !== doc.body) {
        const hash = simhash64(body);
        const py = pinyinOfBody(body);
        this.stmtFtsDocDelete.run(
          doc.rowid,
          ftsIndexText(doc.body),
          ftsIndexText(pinyinFullIndexText(doc.pinyin_full)),
          ftsIndexText(doc.pinyin_initials),
        );
        this.stmtUpdateDocBody.run(
          body,
          hash,
          next.lang !== '' ? next.lang : doc.lang,
          next.htmlLang !== '' ? next.htmlLang : doc.html_lang,
          lastVisit,
          py.pinyin_full,
          py.pinyin_initials,
          doc.rowid,
        );
        this.stmtFtsDocInsert.run(
          doc.rowid,
          ftsIndexText(body),
          ftsIndexText(pinyinFullIndexText(py.pinyin_full)),
          ftsIndexText(py.pinyin_initials),
        );
        // 正文变了就必须重建分块与 chunks_fts；向量缺省时沿用旧值
        this.writeChunks(doc.id, body, next.embedding, next.chunkEmbeddings);
      } else {
        // 正文没变：语言元数据仍可能补齐（hreflang 只会新增/补空，不覆盖已有组键）
        const nextLang = next.lang !== '' ? next.lang : doc.lang;
        const nextHtmlLang = next.htmlLang !== '' ? next.htmlLang : doc.html_lang;
        const nextGroup =
          doc.lang_group === '' && next.langGroup !== '' ? next.langGroup : doc.lang_group;
        if (
          nextLang !== doc.lang ||
          nextHtmlLang !== doc.html_lang ||
          nextGroup !== doc.lang_group
        ) {
          this.db
            .prepare('UPDATE documents SET lang = ?, html_lang = ?, lang_group = ? WHERE rowid = ?')
            .run(nextLang, nextHtmlLang, nextGroup, doc.rowid);
        }
      }
      if (next.hasExpiry) this.mergeExpiry(doc, next.expiresAt);
    }

    this.touchDoc(alias.doc_id, lastVisit, firstVisit);
  }

  private mergeExpiry(doc: DocRef, expiresAt: number | null): void {
    const next =
      doc.expires_at === null
        ? expiresAt
        : expiresAt === null
          ? doc.expires_at
          : Math.max(doc.expires_at, expiresAt);
    if (next === doc.expires_at) return;
    this.db.prepare('UPDATE documents SET expires_at = ? WHERE rowid = ?').run(next, doc.rowid);
  }

  /** 访问计数以别名汇总为准，避免同一 URL 重复写入时重复累加 */
  private touchDoc(docId: string, lastSeen: number, firstSeen: number): void {
    this.stmtTouchDoc.run(lastSeen, firstSeen, firstSeen, docId);
  }

  private applyEmbedding(docId: string, embedding: number[] | undefined): void {
    if (!Array.isArray(embedding) || embedding.length === 0) return;
    if (this.docVectors.has(docId) || this.chunkVectors.has(docId)) return;
    this.writeVector(docId, embedding);
  }

  /** 只写整篇向量（不重建正文分块）；块向量等正文下次入库时补 */
  private writeVector(docId: string, embedding: number[]): void {
    const vec = encodeVecQ8(embedding);
    this.stmtInsertDocVec.run(docId, vec);
    this.docVectors.set(docId, memVecOf(decodeVecQ8(vec)));
    this.hnswUpsertDoc(docId);
  }

  /**
   * 重建某篇内容的正文分块与 chunks_fts。
   * embedding 缺省时沿用库里已有的向量（正文更新但没带向量时不能把旧向量丢掉）。
   */
  private writeChunks(
    docId: string,
    body: string,
    embedding?: number[] | undefined,
    chunkEmbeddings?: readonly number[][] | undefined,
  ): void {
    const rows = this.stmtChunksByDoc.all(docId) as ChunkRow[];
    const storedDocVec = (this.stmtDocVecByDoc.get(docId) as { vec?: Buffer } | undefined)?.vec;
    // 旧布局把整篇向量挂在首块上；新布局单独一行。两种都要能接住，
    // 否则「正文更新但没带新向量」会把这一页已有的语义锚点丢掉。
    const oldVec = storedDocVec ?? rows.find((r) => r.vec !== null)?.vec ?? null;
    this.deleteChunkRows(docId);

    const docVec = Array.isArray(embedding) && embedding.length > 0 ? encodeVecQ8(embedding) : null;
    const chunkVecs =
      Array.isArray(chunkEmbeddings) && chunkEmbeddings.length > 0
        ? chunkEmbeddings.map((v) =>
            Array.isArray(v) && v.length > 0 ? encodeVecQ8(v) : null,
          )
        : [];
    // 正文没有带来块向量时，绝不把旧向量挂到新块上：块边界已经变了，挂上去就是错位
    const payload = chunkPayload(body, chunkVecs);
    for (const row of payload) {
      const info = this.stmtInsertChunk.run(docId, row.ordinal, row.start, row.end, row.vec);
      if (row.text !== '') {
        const chunkPy = pinyinOfChunk(row.text);
        this.stmtFtsChunkInsert.run(
          Number(info.lastInsertRowid),
          ftsIndexText(row.text),
          ftsIndexText(pinyinFullIndexText(chunkPy.pinyin_full)),
          ftsIndexText(chunkPy.pinyin_initials),
        );
      }
    }

    const docBuf = docVec ?? oldVec;
    if (docBuf) this.stmtInsertDocVec.run(docId, docBuf);

    const chunkList = payload
      .map((row) => row.vec)
      .filter((v): v is Buffer => v !== null)
      .map((buf) => memVecOf(decodeVecQ8(buf)));
    if (docBuf) this.docVectors.set(docId, memVecOf(decodeVecQ8(docBuf)));
    if (chunkList.length > 0) this.chunkVectors.set(docId, chunkList);
    else this.chunkVectors.delete(docId);

    if (docBuf || chunkList.length > 0) {
      this.hnswUpsertDoc(docId);
    } else {
      this.docVectors.delete(docId);
      this.hnswDropDoc(docId);
    }
  }

  /**
   * 删除某篇内容的全部分块。chunks_fts 是 contentless 表，
   * 由 chunks 上的 AFTER DELETE 触发器按 rowid 同步删除，不会留幽灵索引行。
   */
  private deleteChunkRows(docId: string): void {
    this.stmtDeleteChunks.run(docId);
  }

  /**
   * URL 结构镜像：同一页面只在站点前缀（www./m./mobile.）或跟踪参数上有差别。
   * mirror_key 相同即代表「host 去前缀后一致 + path 完全一致 + 非跟踪参数一致」，
   * 因此不依赖正文相似度；语言不同时仍拒绝物理合并（跨语言正文必须各存各的）。
   */
  private findMirror(
    mirrorKey: string,
    urlCanonical: string,
    lang: string,
    body: string,
  ): DocRef | null {
    const rows = this.stmtMirrorCandidates.all(mirrorKey, urlCanonical) as Array<{
      doc_id: string;
    }>;
    for (const row of rows) {
      const doc = this.stmtDocById.get(row.doc_id) as DocRef | undefined;
      if (!doc) continue;
      if (!sameLangOnly(doc.lang, lang)) continue;
      // 已存在的那条没有正文时，不拿它当合并目标，避免把真实正文丢掉
      if (doc.body.trim() === '' && body.trim() !== '') continue;
      return doc;
    }
    return null;
  }

  /**
   * SimHash 近似合并：
   * - 正文完全一致 → 仍按原语义无条件合并（同一份内容的不同地址）；
   * - 正文只是近似（距离 ≤3）→ 还要求标题高度重合，避免把同模板的不同文章并成一篇；
   * - 语言不同的两篇正文永不物理合并：跨语言版本由 hreflang 关联成内容组，
   *   正文必须各存各的，否则后到的语言版本会丢掉自己的正文。
   * 4 段 16 bit 分桶保证距离 ≤3 的候选不会被漏掉（鸽巢原理）。
   */
  private findSimilar(hash: string, title: string, body: string, lang: string): DocRef | null {
    const bands = simhashBands(hash);
    const titleTokens = titleTokensOf(title);
    let best: DocRef | null = null;
    const seen = new Set<number>();
    for (let i = 0; i < this.bandStmts.length; i += 1) {
      const rows = this.bandStmts[i].all(bands[i]) as DocRef[];
      for (const row of rows) {
        // 与存储层原有实现一致：先按分桶顺序去重，后续再统一做距离判定
        if (seen.has(row.rowid)) continue;
        seen.add(row.rowid);
        if (!row.simhash) continue;
        if (sameLangOnly(row.lang, lang) === false) continue;
        if (simhashDistance(hash, row.simhash) > SIMHASH_MAX_DISTANCE) continue;
        if (row.body !== body) {
          if (
            titleJaccard(titleTokens, titleTokensOf(row.doc_title ?? '')) <
            SIMHASH_TITLE_MIN_JACCARD
          ) {
            continue;
          }
        }
        if (!best || row.visits_total > best.visits_total) best = row;
      }
    }
    return best;
  }

  // -------------------------------------------------------------------------
  // 删除
  // -------------------------------------------------------------------------

  /** 删除整个内容：连带别名、两张 FTS 的行、chunks */
  private deleteDoc(doc: DocRef): void {
    const aliases = this.stmtAliasesByDoc.all(doc.id) as AliasRef[];
    for (const alias of aliases) {
      this.stmtFtsAliasDelete.run(
        alias.rowid,
        ftsIndexText(alias.title),
        ftsIndexText(alias.url_canonical),
        ftsIndexText(pinyinFullIndexText(alias.pinyin_full)),
        ftsIndexText(alias.pinyin_initials),
      );
    }
    this.stmtFtsDocDelete.run(
      doc.rowid,
      ftsIndexText(doc.body),
      ftsIndexText(pinyinFullIndexText(doc.pinyin_full)),
      ftsIndexText(doc.pinyin_initials),
    );
    this.deleteChunkRows(doc.id);
    this.stmtDeleteDoc.run(doc.rowid); // aliases 由外键级联删除
    this.docVectors.delete(doc.id);
    this.chunkVectors.delete(doc.id);
    this.hnswDropDoc(doc.id);
    this.filterDirty = true;
  }

  /** 删除单个别名；若 doc 没有其他别名了，再删整条内容 */
  deleteAlias(url: string): boolean {
    const key = canonicalUrl(url) || url;
    const alias = this.stmtAliasByUrl.get(key) as AliasRef | undefined;
    if (!alias) return false;
    this.filterDirty = true;

    this.stmtFtsAliasDelete.run(
      alias.rowid,
      ftsIndexText(alias.title),
      ftsIndexText(alias.url_canonical),
      ftsIndexText(pinyinFullIndexText(alias.pinyin_full)),
      ftsIndexText(alias.pinyin_initials),
    );
    this.stmtDeleteAliasRow.run(alias.rowid);

    const doc = this.stmtDocById.get(alias.doc_id) as DocRef | undefined;
    if (!doc) return true;

    const remaining = this.stmtAliasCount.get(alias.doc_id) as { n: number };
    if (remaining.n === 0) {
      this.deleteDoc(doc);
    } else {
      this.touchDoc(alias.doc_id, alias.last_visit, alias.first_visit);
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // 读取
  // -------------------------------------------------------------------------

  /**
   * 别名展开优先级：visits × exp(-距今天数/30) 越大越靠前；
   * 同权重按 last_visit 降序、url 升序，保证多次查询结果完全一致。
   */
  private aliasesForExpansion(docId: string): AliasRef[] {
    const now = this.now();
    const ranked = (this.stmtAliasesByDoc.all(docId) as AliasRef[])
      .map((alias) => {
        const ageDays = Math.max(0, now - alias.last_visit) / 86_400_000;
        return { alias, weight: alias.visits * Math.exp(-ageDays / 30) };
      })
      .sort((x, y) => {
        if (y.weight !== x.weight) return y.weight - x.weight;
        if (y.alias.last_visit !== x.alias.last_visit) {
          return y.alias.last_visit - x.alias.last_visit;
        }
        const ua = x.alias.url_canonical;
        const ub = y.alias.url_canonical;
        return ua < ub ? -1 : ua > ub ? 1 : 0;
      });
    return ranked.map((r) => r.alias);
  }

  /**
   * 检索结果的语言归组信息（正文之外信号）：
   * contentGroup 相同 = 同一内容的多个语言版本；langAlternates 给出其它语言的代表 URL。
   * 正文不被合并，这里只是让调用方/浏览器知道「这条内容还有英文或中文版本」。
   */
  private languageInfoOf(docId: string): {
    contentGroup: string;
    langAlternates?: Array<{ lang: string; url: string }>;
  } {
    const doc = this.stmtDocById.get(docId) as DocRef | undefined;
    if (!doc || doc.lang_group === '') return { contentGroup: docId };
    const selfLang = langPrefixOf(doc.html_lang || doc.lang);
    const siblings = this.stmtDocsByLangGroup.all(doc.lang_group) as DocRef[];
    const alternates: Array<{ lang: string; url: string }> = [];
    const seenLang = new Set<string>();
    for (const sib of siblings) {
      if (sib.id === doc.id) continue;
      const lang = langPrefixOf(sib.html_lang || sib.lang);
      if (lang === '' || lang === selfLang || seenLang.has(lang)) continue;
      const rep = this.aliasesForExpansion(sib.id)[0];
      if (!rep) continue;
      seenLang.add(lang);
      alternates.push({ lang, url: rep.url_canonical });
    }
    alternates.sort((x, y) => (x.lang < y.lang ? -1 : x.lang > y.lang ? 1 : 0));
    return {
      contentGroup: doc.lang_group,
      langAlternates: alternates.length > 0 ? alternates : undefined,
    };
  }

  /** 收尾：按 doc 统计已返回条数，补上「还有多少别名未展开」，字段始终是数字 */
  private withMoreAliases(
    entries: Array<{ candidate: RecallCandidate; docId: string }>,
  ): RecallCandidate[] {
    const returned = new Map<string, number>();
    for (const e of entries) {
      returned.set(e.docId, (returned.get(e.docId) ?? 0) + 1);
    }
    const langCache = new Map<
      string,
      { contentGroup: string; langAlternates?: Array<{ lang: string; url: string }> }
    >();
    return entries.map((e) => {
      const total = (this.stmtAliasCount.get(e.docId) as { n: number }).n;
      const shown = returned.get(e.docId) ?? 0;
      let lang = langCache.get(e.docId);
      if (!lang) {
        lang = this.languageInfoOf(e.docId);
        langCache.set(e.docId, lang);
      }
      return {
        ...e.candidate,
        moreAliases: Math.max(0, total - shown),
        contentGroup: lang.contentGroup,
        ...(lang.langAlternates ? { langAlternates: lang.langAlternates } : {}),
      };
    });
  }

  searchFts(
    query: string,
    limit: number,
    locale?: string,
    filter?: FilterCriteria,
  ): RecallCandidate[] {
    this.flush();
    if (typeof query !== 'string' || query.trim() === '') return [];
    const k = Math.max(0, Math.min(limit, 8));
    if (k === 0) return [];
    // 元数据过滤（P0-1）：掩码在 doc 级生效；超量取候选保证过滤后仍能填满 k
    const docMask = filter ? this.filterMaskFor(filter) : null;
    const fetchK = docMask ? Math.min(k * 6, 48) : k;

    const literalMatch = buildFtsMatchQuery(query);
    const zhLocale = typeof locale !== 'string' || locale.toLowerCase().startsWith('zh');
    const pinyinMatch = zhLocale ? buildPinyinMatchQuery(query) : null;
    if (literalMatch === '' && pinyinMatch === null) return [];

    // 字面命中只落在字面列上；拼音列只在 pinyinMatch 里单独查询，
    // 否则 "zhw" 会被当成字面 token 命中首字母列，误标成 literal。
    const literalAliasMatch =
      literalMatch === '' ? '' : `{title url_canonical} : (${literalMatch})`;
    const literalDocMatch = literalMatch === '' ? '' : `{body} : (${literalMatch})`;

    type Hit = { kind: 'literal' | 'pinyin' };
    /** tier 0 = 标题 / URL / 拼音别名命中；tier 1 = 纯正文命中（排在别名之后） */
    const byUrl = new Map<string, { candidate: RecallCandidate; docId: string; tier: number }>();

    const returnedOfDoc = (docId: string): number => {
      let n = 0;
      for (const e of byUrl.values()) {
        if (e.docId === docId) n += 1;
      }
      return n;
    };

    type AliasRow = {
      doc_id: string;
      url_canonical: string;
      title: string;
      rank: number;
    };
    type DocRow = { doc_id: string; rank: number };

    // 字面命中优先入表，拼音命中只补剩余名额，保证同 URL 永远是字面标记
    const aliasRows: Array<AliasRow & Hit> = [];
    if (literalAliasMatch !== '') {
      for (const row of this.stmtSearchAliasFts.all(literalAliasMatch, fetchK) as AliasRow[]) {
        aliasRows.push({ ...row, kind: 'literal' });
      }
    }
    if (pinyinMatch !== null) {
      for (const row of this.stmtSearchAliasPinyin.all(pinyinMatch, fetchK) as AliasRow[]) {
        aliasRows.push({ ...row, kind: 'pinyin' });
      }
    }

    // 别名（标题 / URL）直接命中：用户搜的就是这个标题，不受每 doc 上限限制，
    // 先入表占用名额（它可能排在别名权重第 8 位之外）。
    for (const row of aliasRows) {
      if (docMask && !docMask.hasDoc(row.doc_id)) continue; // 元数据过滤
      const score = -row.rank;
      if (score < this.minFtsScore) continue; // 低于阈值：直接丢弃
      if (byUrl.size >= k && !byUrl.has(row.url_canonical)) continue;
      const prev = byUrl.get(row.url_canonical);
      if (prev) {
        const prevPinyin = prev.candidate.matchKind === 'pinyin';
        if ((prevPinyin && row.kind === 'literal') || prev.candidate.score < score) {
          prev.candidate.score = score;
          prev.candidate.title = row.title;
          prev.docId = row.doc_id;
          prev.candidate.matchKind = row.kind;
        }
        continue;
      }
      byUrl.set(row.url_canonical, {
        docId: row.doc_id,
        tier: 0,
        candidate: {
          id: row.url_canonical,
          source: 'fts',
          url: row.url_canonical,
          title: row.title,
          score,
          matchKind: row.kind,
        },
      });
    }

    // ---- 正文通道：分块与整篇并行，按文档合并取较高分（不再互相接管） ----
    // 块级负责精确片段命中（逐词 OR 聚合，不要求同块共现）；
    // 整篇负责跨块共现（两个词分散在不同块时，靠整篇 AND 兜底）。
    type ChunkHitRow = {
      doc_id: string;
      ordinal: number;
      start_offset: number;
      end_offset: number;
      rank: number;
    };
    type BodyKind = 'literal' | 'pinyin' | 'chunk';
    type BodyDoc = {
      score: number;
      kind: BodyKind;
      matchRanges?: RecallCandidate['matchRanges'];
    };
    const bodyDocs = new Map<string, BodyDoc>();
    /**
     * 整篇路（字面 AND / 拼音正文）的分数。别名命中与正文命中按文档合并时
     * 只参考这条路的分数（与改造前口径一致），避免块级的覆盖率加成改变别名排序。
     */
    const docPathHits = new Map<string, { score: number; kind: 'literal' | 'pinyin' }>();

    const upsertDocPath = (docId: string, score: number, kind: 'literal' | 'pinyin'): void => {
      if (docMask && !docMask.hasDoc(docId)) return; // 元数据过滤
      const prevDoc = docPathHits.get(docId);
      // 同一 URL 同时有字面命中与拼音命中时，字面命中优先（沿用改造前规则）
      if (!prevDoc || score > prevDoc.score || (prevDoc.kind === 'pinyin' && kind === 'literal')) {
        docPathHits.set(docId, { score, kind });
      }
      const prev = bodyDocs.get(docId);
      if (!prev) {
        bodyDocs.set(docId, { score, kind });
        return;
      }
      if (score > prev.score) {
        prev.score = score;
        prev.kind = kind;
      }
    };

    // ---- 块级：逐词 OR 聚合 ----
    // 每个查询词各自匹配块，块分取该块命中的词分之和，不再要求所有词同块共现。
    const termParts = literalMatch === '' ? [] : buildFtsTermQueryParts(query);
    const termQueries = termParts.map((part) => part.phrase);
    type ChunkAcc = {
      docId: string;
      ordinal: number;
      score: number;
      start: number;
      end: number;
      terms: Set<number>;
    };
    const chunkAcc = new Map<string, ChunkAcc>();
    // 每个查询词的块级取样上限。块级要与整篇并行跑，单次查询的块行数直接决定延迟；
    // 块命中集中在头部，k 的 3 倍（上限 24）已能覆盖「最高块分 + 覆盖率 + 分散度」所需的块。
    const chunkLimit = Math.min(Math.max(k * 3, 16), docMask ? 48 : 24);
    /** 记录每个查询词条是否在块级拿到过命中，用于截断兜底 */
    const termHit = new Array<boolean>(termParts.length).fill(false);
    const collectChunkRows = (rows: ChunkHitRow[], ti: number): void => {
      for (const row of rows) {
        // 偏移由索引维护（正文更新会重建分块），这里只做零成本的合法性校验：
        // 空/倒置区间说明偏移已失效，丢弃以免下游 slice 得到空片段。
        if (row.end_offset <= row.start_offset) continue;
        termHit[ti] = true;
        const key = `${row.doc_id}\u0000${row.ordinal}`;
        const prev = chunkAcc.get(key);
        if (prev) {
          prev.score += -row.rank;
          prev.terms.add(ti);
          continue;
        }
        chunkAcc.set(key, {
          docId: row.doc_id,
          ordinal: row.ordinal,
          score: -row.rank,
          start: row.start_offset,
          end: row.end_offset,
          terms: new Set([ti]),
        });
      }
    };
    for (let ti = 0; ti < termQueries.length; ti += 1) {
      const match = `{chunk_text} : (${termQueries[ti]})`;
      collectChunkRows(this.stmtSearchChunksLiteral.all(match, chunkLimit) as ChunkHitRow[], ti);
    }

    // ---- 截断兜底：精确命中为空的单个拉丁词条改用前缀 ----
    // 用户输入常在词中间被截断（评测里的正文片段尤其如此）。CJK 走二元组，
    // 截断后每个二元组依然存在于正文；拉丁走整词，截断词就成了语料里不存在的 token，
    // 整篇 AND / 文档级覆盖率因此直接归零。这里只对「精确零命中」的词条放宽为前缀，
    // 命中的词条一律保持原样，正常查询的行为与精度不受影响。
    const prefixTermIndexes: number[] = [];
    for (let ti = 0; ti < termParts.length; ti += 1) {
      if (termHit[ti] || termParts[ti].prefix === null) continue;
      prefixTermIndexes.push(ti);
      const match = `{chunk_text} : (${termParts[ti].prefix})`;
      collectChunkRows(this.stmtSearchChunksLiteral.all(match, chunkLimit) as ChunkHitRow[], ti);
    }

    // 块 → 文档：覆盖率 = 命中词数 / 查询词数；分散度看命中的不同块数
    type ChunkDoc = {
      bestScore: number;
      start: number;
      end: number;
      terms: Set<number>;
      ordinals: Set<number>;
    };
    const chunkDocs = new Map<string, ChunkDoc>();
    for (const acc of chunkAcc.values()) {
      const prev = chunkDocs.get(acc.docId);
      if (!prev) {
        chunkDocs.set(acc.docId, {
          bestScore: acc.score,
          start: acc.start,
          end: acc.end,
          terms: new Set(acc.terms),
          ordinals: new Set([acc.ordinal]),
        });
        continue;
      }
      prev.ordinals.add(acc.ordinal);
      for (const term of acc.terms) prev.terms.add(term);
      if (acc.score > prev.bestScore) {
        prev.bestScore = acc.score;
        prev.start = acc.start;
        prev.end = acc.end;
      }
    }

    const totalTerms = termQueries.length;
    for (const [docId, doc] of chunkDocs) {
      const coverage = totalTerms === 0 ? 0 : doc.terms.size / totalTerms;
      // 覆盖率下限：短查询必须覆盖全部词条；长查询（标题 + 正文片段）允许缺两成，
      // 否则一个截断词就能让整篇返空（见 MIN_TERM_COVERAGE_LONG 的注释）。
      const minCoverage = totalTerms >= LONG_TERM_COUNT ? MIN_TERM_COVERAGE_LONG : MIN_TERM_COVERAGE;
      if (totalTerms > 1 && coverage < minCoverage) continue;
      if (docMask && !docMask.hasDoc(docId)) continue; // 元数据过滤
      const score =
        doc.bestScore +
        CHUNK_COVERAGE_WEIGHT * coverage +
        CHUNK_SPREAD_WEIGHT * Math.log1p(doc.ordinals.size);
      const ranges: RecallCandidate['matchRanges'] = [
        { field: 'body', start: doc.start, end: doc.end },
      ];
      const prev = bodyDocs.get(docId);
      if (!prev) {
        bodyDocs.set(docId, { score, kind: 'chunk', matchRanges: ranges });
        continue;
      }
      if (score > prev.score) {
        prev.score = score;
        prev.kind = 'chunk';
      }
      // 块级路径给出的 matchRanges 与分数高低无关，始终保留以便还原片段
      if (prev.matchRanges === undefined) prev.matchRanges = ranges;
    }

    // ---- 整篇：AND 共现与拼音正文，始终与块级并行执行 ----
    if (literalDocMatch !== '') {
      for (const row of this.stmtSearchDocFts.all(literalDocMatch, fetchK) as DocRow[]) {
        upsertDocPath(row.doc_id, -row.rank, 'literal');
      }
    }
    // 截断兜底的整篇版本：零命中词条换前缀，仍要求所有词共现。
    // 块级前缀可能因高频前缀被 24 条上限截断，整篇 AND 用稀有词把目标页重新捞回来。
    if (prefixTermIndexes.length > 0) {
      const expanded: string[] = [];
      let allPrefixable = true;
      for (let ti = 0; ti < termParts.length; ti += 1) {
        if (termHit[ti]) {
          expanded.push(termParts[ti].phrase);
          continue;
        }
        const prefix = termParts[ti].prefix;
        if (prefix === null) {
          allPrefixable = false;
          break;
        }
        expanded.push(prefix);
      }
      if (allPrefixable && expanded.length > 0) {
        for (const row of this.stmtSearchDocFts.all(
          `{body} : (${expanded.join(' ')})`,
          fetchK,
        ) as DocRow[]) {
          upsertDocPath(row.doc_id, -row.rank, 'literal');
        }
      }
    }
    if (pinyinMatch !== null) {
      for (const row of this.stmtSearchDocPinyin.all(pinyinMatch, fetchK) as DocRow[]) {
        upsertDocPath(row.doc_id, -row.rank, 'pinyin');
      }
    }

    const bodyRanked = [...bodyDocs.entries()]
      .filter(([, hit]) => hit.score >= this.minFtsScore)
      .sort((a, b) => {
        if (b[1].score !== a[1].score) return b[1].score - a[1].score;
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      });

    // ---- 正文结果与别名结果合并 ----
    if (aliasRows.length === 0) {
      // 没有别名命中：块级 + 整篇的合并结果全部参与排序
      for (const [docId, hit] of bodyRanked) {
        if (byUrl.size >= k) break;
        const budget = Math.min(this.maxAliasesPerDoc - returnedOfDoc(docId), k - byUrl.size);
        if (budget <= 0) continue;

        let added = 0;
        for (const alias of this.aliasesForExpansion(docId)) {
          if (added >= budget || byUrl.size >= k) break;
          const url = alias.url_canonical;
          if (byUrl.has(url)) continue;
          byUrl.set(url, {
            docId,
            tier: 1,
            candidate: {
              id: url,
              source: 'fts',
              url,
              title: alias.title,
              score: hit.score,
              matchKind: hit.kind,
              matchRanges: hit.matchRanges,
            },
          });
          added += 1;
        }
      }
    } else {
      // 有别名命中：整篇路命中按文档与别名合并（取较高分、字面优先于拼音），
      // 并把块级的 matchRanges 合并进来；补位顺序与改造前一致。
      const docBodyHits = [...docPathHits.entries()]
        .filter(([, hit]) => hit.score >= this.minFtsScore)
        .sort((a, b) => {
          if (b[1].score !== a[1].score) return b[1].score - a[1].score;
          return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
        });

      for (const [docId, docHit] of docBodyHits) {
        if (byUrl.size >= k) break;
        const budget = Math.min(this.maxAliasesPerDoc - returnedOfDoc(docId), k - byUrl.size);
        if (budget <= 0) continue;

        const ranges = bodyDocs.get(docId)?.matchRanges;
        let added = 0;
        for (const alias of this.aliasesForExpansion(docId)) {
          if (added >= budget || byUrl.size >= k) break;
          const url = alias.url_canonical;
          const prev = byUrl.get(url);
          if (prev) {
            // 同一 URL 只出现一次：字面命中优先，否则分数更高时覆盖
            const prevPinyin = prev.candidate.matchKind === 'pinyin';
            if ((prevPinyin && docHit.kind === 'literal') || prev.candidate.score < docHit.score) {
              prev.candidate.score = docHit.score;
              prev.candidate.matchKind = docHit.kind;
            }
            // 别名候选本来就命中标题 / URL，合并正文片段不改变命中质量
            if (ranges !== undefined) prev.candidate.matchRanges = ranges;
            continue;
          }
          byUrl.set(url, {
            docId,
            tier: 1,
            candidate: {
              id: url,
              source: 'fts',
              url,
              title: alias.title,
              score: docHit.score,
              matchKind: docHit.kind,
            },
          });
          added += 1;
        }
      }
    }

    // ---- 放宽档：意图修饰词不是硬性召回门槛，与严格档并行取候选 ----
    //
    // 动机（地址栏场景的真实缺陷）：用户会打「binascii api」「500 Internal 用法」
    // 这类「实体词 + 意图词」。意图词（api / docs / 用法 / 怎么用）往往**不在目标
    // 文档里**，而整篇级 FTS 是 AND 语义、块级又被覆盖率下限（要求所有词都命中）
    // 抵消，于是整条查询归零。实测消融（eval/buildIntentWordAblation.ts）：
    // 只去掉意图词、实体锚点与期望 URL 完全不变，shortNL 的 MRR 就从 0.5685
    // 升到 0.9940、零结果率从 27.38% 降到 0%——说明召回能力没丢，是口径把它卡死了。
    //
    // 但「严格档全空才兜底」这个触发条件**不够**：意图词不在期望页里时，严格档
    // 往往**不是空的**——语料里恰好含有「实体词 + 意图词」的噪声文档会顶上来，
    // 把期望页挤出候选池。实测（eval/diagnoseShortNL.ts）14 条 shortNL 失败样本
    // 在放宽档里**全部排第 1 名**，却都因为严格档「有结果」而没被兜底救回。
    //
    // 因此改成**并行取候选、合并后统一排序**：意图修饰词退出硬性 AND 门槛，
    // 但仍参与打分（严格档候选保持原分数与 tier），不牺牲精度。
    // 实体词**仍要求全部命中**，因此不会凭空多召回。
    const stripped = termParts.length > 1 ? stripIntentModifiers(query) : null;
    // FTS_RELAX=off 是消融对照开关：关掉放宽档，用来量它的真实收益与开销
    const relaxEnabled = process.env.FTS_RELAX !== 'off';
    if (relaxEnabled && stripped !== null && stripped.phrases.length < termParts.length) {
      const reducedMatch = stripped.phrases.join(' ');
      if (process.env.FTS_RELAX_DEBUG === '1') {
        console.error(
          `[relax] q=${JSON.stringify(query)} → ${JSON.stringify(stripped.text)} ` +
            `phrases=${JSON.stringify(stripped.phrases)}`,
        );
      }
      // 放宽档自己也有名额上限：最多再补 k 个候选，避免候选池无界膨胀
      let relaxAdded = 0;
      // 别名（标题 / URL）命中：与严格档同口径（tier 0 + 同一分数阈值）
      let relaxAliasHit = 0;
      for (const row of this.stmtSearchAliasFts.all(
        `{title url_canonical} : (${reducedMatch})`,
        k,
      ) as AliasRow[]) {
        const score = -row.rank;
        if (score < this.minFtsScore) continue;
        const prev = byUrl.get(row.url_canonical);
        if (prev) {
          if (prev.candidate.score < score) {
            prev.candidate.score = score;
            prev.candidate.title = row.title;
            prev.docId = row.doc_id;
          }
          continue;
        }
        if (relaxAdded >= k) break;
        relaxAdded += 1;
        relaxAliasHit += 1;
        byUrl.set(row.url_canonical, {
          docId: row.doc_id,
          tier: 0,
          candidate: {
            id: row.url_canonical,
            source: 'fts',
            url: row.url_canonical,
            title: row.title,
            score,
            matchKind: 'literal',
          },
        });
      }
      // 整篇正文命中：实体只出现在正文里时的兜底（tier 1）。
      // 这条是整篇扫描（documents_fts 里每篇一行长 body），比别名查询贵得多，
      // 因此**只在严格档完全零结果时才跑**：
      //   · 严格档非零 = 已经有候选，期望页多半是被「实体 + 意图词」的噪声文档
      //     挤掉的——这类修复靠上面的**放宽档别名**（期望页标题里就有实体），
      //     不需要正文扫描；
      //   · 严格档为零 = 真的什么都没召回，正文兜底才有意义。
      // 实测 v3 合成语料 1430 条查询下，这条整篇扫描是放宽档开销的主要来源
      // （p95 +55%）；收紧后地址栏集指标逐位不变（期望页都是标题命中）。
      const strictHitCount = byUrl.size;
      if (relaxAliasHit === 0 && strictHitCount === 0) {
        for (const row of this.stmtSearchDocFts.all(`{body} : (${reducedMatch})`, k) as DocRow[]) {
          if (relaxAdded >= k) break;
          const budget = Math.min(
            this.maxAliasesPerDoc - returnedOfDoc(row.doc_id),
            k - relaxAdded,
          );
          if (budget <= 0) continue;
          let added = 0;
          for (const alias of this.aliasesForExpansion(row.doc_id)) {
            if (added >= budget || relaxAdded >= k) break;
            const url = alias.url_canonical;
            if (byUrl.has(url)) continue;
            byUrl.set(url, {
              docId: row.doc_id,
              tier: 1,
              candidate: {
                id: url,
                source: 'fts',
                url,
                title: alias.title,
                score: -row.rank,
                matchKind: 'literal',
              },
            });
            added += 1;
            relaxAdded += 1;
          }
        }
      }
    }

    const ranked = [...byUrl.values()]
      .sort((a, b) => {
        // 别名（标题 / URL / 拼音）命中始终排在纯正文命中之前，
        // 保证正文通道不会把标题与 URL 的字面排序结果压下去
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (b.candidate.score !== a.candidate.score) {
          return b.candidate.score - a.candidate.score;
        }
        return a.candidate.url < b.candidate.url ? -1 : a.candidate.url > b.candidate.url ? 1 : 0;
      })
      .slice(0, k);
    return this.withMoreAliases(ranked);
  }

  /**
   * 按 host 定向召回：裸域名意图直接枚举该站下全部页面，不经过 FTS 的全局 k 截断。
   * 只做等值 host 收窄，跨站同名词（docs / python / org 之类）不会挤占名额；
   * 入口页（路径 "/"）基础分高于深链，排序阶段据此把站首页优先。
   */
  searchHost(host: string, limit: number): RecallCandidate[] {
    const h = normalizeHostQuery(host);
    if (h === '') return [];
    const cap = Math.max(1, Math.min(Math.trunc(limit) || 200, 1000));
    this.flush();
    const rows = this.stmtSearchHost.all(h, cap) as Array<{
      doc_id: string;
      url_canonical: string;
      title: string;
    }>;
    const entries = rows.map((row) => ({
      docId: row.doc_id,
      candidate: {
        id: row.url_canonical,
        source: 'fts' as const,
        url: row.url_canonical,
        title: row.title,
        score: hostPageScore(row.url_canonical),
      },
    }));
    // 入口页在前；同分按 URL 稳定排序，避免依赖热表（其权重本次不调）
    entries.sort((a, b) => {
      if (b.candidate.score !== a.candidate.score) {
        return b.candidate.score - a.candidate.score;
      }
      return a.candidate.url < b.candidate.url ? -1 : a.candidate.url > b.candidate.url ? 1 : 0;
    });
    return this.withMoreAliases(entries);
  }

  /**
   * @param minVecScore 本次查询的余弦下限。生产路径按查询语种给值；
   *   缺省回退到构造时设定的全局下限（eval 的 `--min-vec` 扫阈值走这条）。
   */
  searchVec(
    vector: readonly number[],
    limit: number,
    filter?: FilterCriteria,
    minVecScore?: number,
    checks?: readonly { vector: readonly number[]; minScore: number; text?: string }[],
  ): RecallCandidate[] {
    this.flush();
    const k = Math.max(0, Math.min(limit, 8));
    if (k === 0 || !Array.isArray(vector) || vector.length === 0) return [];
    const floor =
      typeof minVecScore === 'number' && Number.isFinite(minVecScore)
        ? minVecScore
        : this.minVecScore;
    /**
     * 块级证据要更严：块短、语义集中，泛泛的技术描述也能贴到 0.75 以上。
     * 不区分来源的话，跨主题负例的误召回会从 28.89% 涨到 68.89%（holdout4 实测）。
     */
    const chunkFloor = Math.min(1, floor + this.chunkVecMargin);
    const docMask = filter ? this.filterMaskFor(filter) : null;

    // 查询向量保持 float32 全精度，落盘向量已 int8 量化：
    // 余弦在混合域计算（per-vector scale 约掉），量化噪声只落在文档侧
    const hits: Array<{ id: string; score: number }> = [];
    const graph = this.hnsw;
    if (graph && graph.size >= this.hnswMinNodes && graph.vectorDim === vector.length) {
      // HNSW 近似搜索：超量取节点候选后按文档聚合（同文档多块取最大分），
      // 分数与暴力扫同口径（float 查询 × int8 文档的混合余弦）
      const over = Math.max(k * 8, docMask ? 128 : 64);
      const best = new Map<string, number>();
      for (const h of graph.search(vector, over)) {
        const cut = h.id.lastIndexOf('\u0000');
        const doc = h.id.slice(0, cut);
        const kind = h.id.slice(cut + 1);
        if (h.score < (kind === 'd' ? floor : chunkFloor)) continue;
        const prev = best.get(doc);
        if (prev === undefined || h.score > prev) best.set(doc, h.score);
      }
      for (const [id, score] of best) {
        if (docMask && !docMask.hasDoc(id)) continue; // 元数据过滤
        hits.push({ id, score });
      }
    } else {
      // 查询向量在整轮扫描里不变：范数与长度只算一次
      let qNormSq = 0;
      for (let i = 0; i < vector.length; i += 1) qNormSq += vector[i] * vector[i];
      const qNorm = Math.sqrt(qNormSq);
      for (const id of this.vectorDocIds()) {
        if (docMask && !docMask.hasDoc(id)) continue; // 元数据过滤
        let score = -Infinity;
        const docVec = this.docVectors.get(id);
        if (docVec && docVec.data.length === vector.length) {
          const s = cosineQ8WithNorm(vector, qNorm, docVec.data, docVec.norm);
          if (s >= floor) score = s;
        }
        for (const chunk of this.chunkVectors.get(id) ?? []) {
          if (chunk.data.length !== vector.length) continue;
          const s = cosineQ8WithNorm(vector, qNorm, chunk.data, chunk.norm);
          if (s >= chunkFloor && s > score) score = s;
        }
        if (score > -Infinity) {
          hits.push({ id, score });
        }
      }
    }
    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    /**
     * 子查询校验：长查询拆成两半后，要求同一篇内容里两半都有证据。
     * 只校验靠前的候选（k×2），每篇只看自己的十几个向量，成本可以忽略；
     * 这一步专门拦「标题A 标题B」这类合取查询——只讲到 A 的页面会被挡掉。
     */
    let ordered = hits;
    if (checks && checks.length > 0) {
      const kept: typeof hits = [];
      for (const hit of hits) {
        if (kept.length >= k * 2) break;
        const ok = checks.every((c) => this.hasSubQueryEvidence(hit.id, c));
        if (ok) kept.push(hit);
      }
      ordered = kept;
    }

    const entries: Array<{ candidate: RecallCandidate; docId: string }> = [];
    const seenUrls = new Set<string>();
    for (const hit of ordered) {
      if (entries.length >= k) break;
      const budget = Math.min(this.maxAliasesPerDoc, k - entries.length);
      if (budget <= 0) break;

      let added = 0;
      for (const alias of this.aliasesForExpansion(hit.id)) {
        if (added >= budget) break;
        const url = alias.url_canonical;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        entries.push({
          docId: hit.id,
          candidate: {
            id: url,
            source: 'vec',
            url,
            title: alias.title,
            score: hit.score,
          },
        });
        added += 1;
      }
    }

    entries.sort((a, b) => {
      if (b.candidate.score !== a.candidate.score) {
        return b.candidate.score - a.candidate.score;
      }
      if (a.candidate.url !== b.candidate.url) {
        return a.candidate.url < b.candidate.url ? -1 : 1;
      }
      return a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0;
    });
    return this.withMoreAliases(entries.slice(0, k));
  }

  stats(): StoreStats {
    this.flush();
    const doc = this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number };
    const alias = this.db.prepare('SELECT COUNT(*) AS n FROM aliases').get() as { n: number };
    const chunk = this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number };
    return {
      documents: doc.n,
      aliases: alias.n,
      chunks: chunk.n,
      bytes: this.docBytes(),
      aliasBytes: this.aliasBytes(),
      dbBytes: this.dbBytes(),
      userVersion: this.version(this.db),
    };
  }

  // -------------------------------------------------------------------------
  // 行为日志（CTR 特征的数据来源）
  // -------------------------------------------------------------------------

  /** 写入一条曝光/点击记录；返回该 URL 聚合后的计数 */
  recordBehavior(entry: BehaviorRecord): BehaviorCtr {
    this.flush();
    const url = canonicalUrl(entry.url) || entry.url.trim();
    if (url === '') throw new Error('behavior.url 不能为空');
    const shown = Math.max(1, Math.trunc(entry.shown ?? 1));
    const clicked =
      entry.clicked === true
        ? 1
        : entry.clicked === false || entry.clicked === undefined
          ? 0
          : Math.max(0, Math.trunc(entry.clicked));
    const ts = typeof entry.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : this.now();
    const queryHash = typeof entry.queryHash === 'string' ? entry.queryHash : '';
    this.db
      .prepare(
        'INSERT INTO behavior (url_canonical, query_hash, shown, clicked, ts) VALUES (?, ?, ?, ?, ?)',
      )
      .run(url, queryHash, shown, clicked, ts);
    const [row] = this.ctrFor([url]);
    return row;
  }

  /** 按 URL 聚合曝光/点击；ctr 为原始点击率（无曝光时为 null，平滑在排序层做） */
  ctrFor(urls: readonly string[]): BehaviorCtr[] {
    const keys = [
      ...new Set(
        urls
          .map((u) => canonicalUrl(u) || (typeof u === 'string' ? u.trim() : ''))
          .filter((u) => u !== ''),
      ),
    ];
    if (keys.length === 0) return [];
    const placeholders = keys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT url_canonical AS url, SUM(shown) AS shown, SUM(clicked) AS clicked
           FROM behavior WHERE url_canonical IN (${placeholders})
          GROUP BY url_canonical`,
      )
      .all(...keys) as Array<{ url: string; shown: number; clicked: number }>;
    const byUrl = new Map(rows.map((r) => [r.url, r]));
    return keys.map((url) => {
      const row = byUrl.get(url);
      const shown = Number(row?.shown ?? 0);
      const clicked = Number(row?.clicked ?? 0);
      return {
        url,
        shown,
        clicked,
        ctr: shown > 0 ? clicked / shown : null,
      };
    });
  }

  // -------------------------------------------------------------------------
  // TTL / 配额
  // -------------------------------------------------------------------------

  cleanup(nowMs?: number): void {
    this.flush();
    const now = typeof nowMs === 'number' ? nowMs : this.now();
    const rows = this.stmtExpired.all(now) as DocRef[];
    if (rows.length === 0) return;
    const tx = this.db.transaction(() => {
      for (const row of rows) this.deleteDoc(row);
    });
    tx();
  }

  enforceQuota(maxBytes: number): StoreStats {
    this.flushPending();
    this.enforceQuotaInternal(maxBytes);
    return this.stats();
  }

  private enforceQuotaInternal(maxBytes?: number): void {
    const limit = maxBytes ?? this.maxBytes;
    if (!(typeof limit === 'number' && limit > 0)) return;
    let bytes = this.payloadBytes();
    if (bytes <= limit) return;

    const tx = this.db.transaction(() => {
      // 先删正文：按访问总量升序清空 body，代价最小
      for (;;) {
        bytes = this.payloadBytes();
        if (bytes <= limit) return;
        const victim = this.stmtLowestBody.get() as DocRef | undefined;
        if (!victim) break;
        this.stmtFtsDocDelete.run(
          victim.rowid,
          ftsIndexText(victim.body),
          ftsIndexText(pinyinFullIndexText(victim.pinyin_full)),
          ftsIndexText(victim.pinyin_initials),
        );
        this.stmtFtsDocInsert.run(victim.rowid, '', '', '');
        this.stmtEmptyBody.run(victim.rowid);
        this.docVectors.delete(victim.id);
        this.chunkVectors.delete(victim.id);
        this.hnswDropDoc(victim.id);
        this.deleteChunkRows(victim.id);
      }
      // 正文都清掉了还超限：整条删除（连带全部别名），仍从访问总量最低的开始
      for (;;) {
        bytes = this.payloadBytes();
        if (bytes <= limit) return;
        const victim = this.stmtLowestVisits.get() as DocRef | undefined;
        if (!victim) return;
        this.deleteDoc(victim);
      }
    });
    tx();
  }

  private docBytes(): number {
    return (this.stmtDocBytes.get() as { bytes: number }).bytes;
  }

  private aliasBytes(): number {
    return (this.stmtAliasBytes.get() as { bytes: number }).bytes;
  }

  /** SQLite 文件实际占用（索引体积对比用） */
  private dbBytes(): number {
    const row = this.stmtDbBytes.get() as { bytes: number } | undefined;
    return row?.bytes ?? 0;
  }

  private payloadBytes(): number {
    return this.docBytes() + this.aliasBytes();
  }

  private numOr(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  // -------------------------------------------------------------------------
  // 关闭 / 调试
  // -------------------------------------------------------------------------

  close(): void {
    this.flush();
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // checkpoint 失败不影响关闭
    }
    this.db.close();
  }

  debugSetUserVersion(value: number): void {
    this.setVersion(this.db, value);
  }

  debugIntegrityCheck(): boolean {
    try {
      this.db.exec("INSERT INTO documents_fts(documents_fts) VALUES('integrity-check')");
      this.db.exec("INSERT INTO aliases_fts(aliases_fts) VALUES('integrity-check')");
      this.db.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('integrity-check')");
      return true;
    } catch {
      return false;
    }
  }

  debugCounts(): StoreCounts {
    const documents = this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number };
    const aliases = this.db.prepare('SELECT COUNT(*) AS n FROM aliases').get() as { n: number };
    const chunks = this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number };

    const docFtsRows = this.ftsRowCount('documents_fts_docsize');
    const aliasFtsRows = this.ftsRowCount('aliases_fts_docsize');
    return {
      documents: documents.n,
      aliases: aliases.n,
      chunks: chunks.n,
      ftsRows: docFtsRows >= 0 && aliasFtsRows >= 0 ? docFtsRows + aliasFtsRows : -1,
      docFtsRows,
      aliasFtsRows,
    };
  }

  private ftsRowCount(table: string): number {
    try {
      const row = this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      return row.n;
    } catch {
      return -1;
    }
  }

  debugGetDocument(url: string): StoreDocumentView | null {
    const key = canonicalUrl(url) || url;
    const row = this.stmtDocView.get(key) as
      | {
          doc_id: string;
          url_canonical: string;
          title: string;
          body: string;
          lang: string;
          html_lang: string;
          lang_group: string;
          visits_total: number;
          simhash: string | null;
          expires_at: number | null;
          alias_count: number;
        }
      | undefined;
    if (!row) return null;
    return {
      docId: row.doc_id,
      urlCanonical: row.url_canonical,
      title: row.title,
      body: row.body,
      lang: row.lang,
      htmlLang: row.html_lang,
      langGroup: row.lang_group,
      visitsTotal: row.visits_total,
      aliasCount: row.alias_count,
      simhash: row.simhash,
      expiresAt: row.expires_at,
    };
  }

  debugListAliases(docId: string): StoreAliasView[] {
    const rows = this.stmtAliasView.all(docId) as AliasRef[];
    return rows.map((row) => ({
      docId: row.doc_id,
      urlCanonical: row.url_canonical,
      title: row.title,
      visits: row.visits,
      firstVisit: row.first_visit,
      lastVisit: row.last_visit,
    }));
  }
}
