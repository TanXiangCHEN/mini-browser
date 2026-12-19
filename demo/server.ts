import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  chmodSync,
  unlinkSync,
} from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HotIndex,
  PersistentIndex,
  RecallOrchestrator,
  TrieIndex,
  canonicalUrl,
  createLocalHint,
  type FilterCriteria,
  type TimeWindow,
} from '../src/recall';
import { parseQuery, type IntentKey, type ParseConfig, type ParseResult } from '../src/queryParser';
import { SEED_ENTRIES, toMemoryDocuments, toStoreDocuments } from './seedData';
import { decoyToMemory, decoyToStore } from './decoy';
import { EMBED_DIM, EMBED_MODEL_ID, embed, embedBatch, warmupEmbedder } from './embed';
import { gateVecCandidates } from '../src/recall/vecConfig';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * 地址栏 demo 后端。
 *
 * 启动：npm run demo（默认 http://localhost:4321，可用 PORT 覆盖）
 * 播种：POST /api/seed；服务启动时若库为空会自动播种一次。
 * 检索：POST /api/query，body 为 { "input": "..." }。
 * 回写：POST /api/visit，body 为 { "url": "...", "title": "..." }——
 *      浏览器导航后回写真实访问，形成「越用越准」的反馈闭环。
 * 页面：GET /app 托管项目根目录的迷你浏览器（index.html），与引擎同源。
 * 代理：GET /proxy?url=... 文档代理（实验）——目标站点禁止 iframe 内嵌时，
 *      由引擎抓取 HTML、剥离 X-Frame-Options/CSP 限制后同源返回给 iframe，
 *      使被拦站点也能在迷你浏览器内部渲染（只读浏览，登录/SPA 交互受限）。
 *
 * 这里不复制任何解析/召回逻辑：解析直接调 parseQuery，
 * 检索直接走 RecallOrchestrator + PersistentIndex（落盘 FTS/向量）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
// 数据目录可用 OMNIBOX_DATA_DIR 覆盖（测试时指向一次性目录，避免污染 demo/.data）
const DATA_DIR = process.env.OMNIBOX_DATA_DIR
  ? resolve(process.env.OMNIBOX_DATA_DIR)
  : join(HERE, '.data');
const DB_PATH = join(DATA_DIR, 'index.db');
/**
 * 隐私防护 P0/P1：本机引擎服务的信任边界。
 *  - 服务只监听回环（见 main() 的 server.listen）；公网即使能连到也只拿到诱饵数据。
 *  - token 文件只有本机 UI 能读：真 token 给回环请求，诱饵 token 给外部请求。
 *  - 诱饵库是独立的 SQLite 文件，与真实库完全隔离。
 */
const DECOY_DB_PATH = join(DATA_DIR, 'decoy.db');
const REAL_TOKEN_PATH = join(DATA_DIR, 'omni-token');
const DECOY_TOKEN_PATH = join(DATA_DIR, 'omni-token-decoy');
const INDEX_HTML = join(HERE, 'index.html');
const APP_HTML = join(ROOT, 'index.html');
// 视差滚动页面用的海洋视觉素材（图片/字体），只读
const ASSETS_DIR = join(HERE, 'assets');
/** 迷你浏览器（项目根 index.html）使用的素材目录 */
const ROOT_ASSETS_DIR = join(ROOT, 'assets');
const PORT = Number(process.env.PORT ?? 4321);
// Web 完整模式内核（懒加载的独立 ESM 模块，不参与 TS 类型检查）
let kernelApi: any = null;
const BUDGET_MS = 30;
const MAX_ALIASES_PER_DOC = 3;

const HOSTS = [
  'github.com',
  'developer.mozilla.org',
  'zhihu.com',
  'bilibili.com',
  'google.com',
  'bing.com',
  'youtube.com',
  'npmjs.com',
  'react.dev',
  'vuejs.org',
  'rust-lang.org',
  'sqlite.org',
];

const PARSE_CONFIG: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set<string>(),
  brandSet: new Set<string>(HOSTS),
  remoteSuggestions: true,
};

// 向量通道下限来自 src/recall/vecConfig.ts（随 embedding 模型一起标定）

const hot = new HotIndex({ capacity: 512 });
const trie = new TrieIndex();

/**
 * 装机版用预编译的纯 JS worker（见 scripts/build-engine.mjs），不再需要 tsx loader。
 * 源码模式不设环境变量时走 PersistentIndex 的默认行为（storeWorker.entry.mjs + tsx），完全不变。
 */
const WORKER_FILE = process.env.OMNIBOX_WORKER_FILE;
const WORKER_EXEC_ARGV = process.env.OMNIBOX_WORKER_PRECOMPILED === '1' ? [] : undefined;
const persistentOpts = {
  embed,
  embedMany: embedBatch,
  embedModelId: EMBED_MODEL_ID,
  embedDim: EMBED_DIM,
  maxAliasesPerDoc: MAX_ALIASES_PER_DOC,
  ...(WORKER_FILE ? { workerFile: WORKER_FILE } : {}),
  ...(WORKER_EXEC_ARGV ? { execArgv: WORKER_EXEC_ARGV } : {}),
};

const index = new PersistentIndex({ dbPath: DB_PATH, ...persistentOpts });
const orchestrator = new RecallOrchestrator([hot, trie, index.fts, index.vec], {
  budgetMs: BUDGET_MS,
});
const localHint = createLocalHint({ hot, trie });

/**
 * 诱饵检索栈：与真实栈完全独立的库 / 热表 / Trie / 编排器。
 * 非本机请求只接触这一套；真实栈的字节永不进入对外响应。
 */
const decoyIndex = new PersistentIndex({ dbPath: DECOY_DB_PATH, ...persistentOpts });
const decoyHot = new HotIndex({ capacity: 512 });
const decoyTrie = new TrieIndex();
const decoyOrchestrator = new RecallOrchestrator(
  [decoyHot, decoyTrie, decoyIndex.fts, decoyIndex.vec],
  { budgetMs: BUDGET_MS },
);
const decoyLocalHint = createLocalHint({ hot: decoyHot, trie: decoyTrie });

/** 检索栈：real=本机可信；decoy=对外诱饵 */
type Stack = {
  index: PersistentIndex;
  hot: HotIndex;
  trie: TrieIndex;
  orchestrator: RecallOrchestrator;
  localHint: ReturnType<typeof createLocalHint>;
};
const REAL_STACK: Stack = { index, hot, trie, orchestrator, localHint };
const DECOY_STACK: Stack = {
  index: decoyIndex,
  hot: decoyHot,
  trie: decoyTrie,
  orchestrator: decoyOrchestrator,
  localHint: decoyLocalHint,
};

let coldStartMs = 0;
const startedAt = Date.now();

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function addMemoryDocs(): void {
  const docs = toMemoryDocuments(SEED_ENTRIES, Date.now());
  hot.addDocuments(docs);
  trie.addDocuments(docs);
}

async function seed(
  stack: Stack = REAL_STACK,
): Promise<{ documents: number; aliases: number; urls: number }> {
  await stack.index.upsertDocuments(toStoreDocuments(SEED_ENTRIES, Date.now()));
  await stack.index.flush();
  if (stack === REAL_STACK) addMemoryDocs();
  const stats = await stack.index.stats();
  return {
    documents: stats.documents,
    aliases: stats.aliases,
    urls: SEED_ENTRIES.length,
  };
}

/**
 * 诱饵库初始化。内容由固定 seed 生成，跨重启完全一致。
 * 注意：即使磁盘库已存在，也必须重建内存热表 / Trie——否则重启后诱饵查询
 * 只剩 fts/vec 通道，hot/trie 为空，地址栏对外联想会缺失。
 */
async function seedDecoy(): Promise<boolean> {
  const stats = await decoyIndex.stats();
  const seeded = stats.documents === 0;
  const now = Date.now();
  if (seeded) {
    await decoyIndex.upsertDocuments(decoyToStore(now));
    await decoyIndex.flush();
  }
  for (const d of decoyToMemory(now)) {
    decoyHot.addDocuments([d]);
    decoyTrie.addDocuments([d]);
  }
  return seeded;
}

/**
 * 读取或生成真 token。文件权限 0600，仅本机进程可读。
 * 每次启动复用同一 token（写盘），避免 UI 每次重启都要重新拉取。
 */
function loadOrCreateToken(path: string): string {
  try {
    if (existsSync(path)) {
      const cached = readFileSync(path, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(cached)) return cached;
    }
  } catch {
    /* 读不到就重新生成 */
  }
  const token = randomBytes(32).toString('hex');
  try {
    writeFileSync(path, token, { mode: 0o600, encoding: 'utf8' });
    chmodSync(path, 0o600);
  } catch {
    /* 写盘失败时仍用内存 token 继续运行 */
  }
  return token;
}

/** 从请求头取 token（兼容数组形式） */
function headerToken(req: IncomingMessage): string | undefined {
  const v = req.headers['x-omni-token'];
  return Array.isArray(v) ? v[0] : v;
}

/** 常量时间比较，避免通过响应耗时猜 token */
function tokenMatches(got: string | undefined, expected: string): boolean {
  if (typeof got !== 'string' || got.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch {
    return false;
  }
}

/** 回环来源判定：IPv4 / IPv6 / IPv4-mapped IPv6 三种写法都算本机 */
function isLoopback(req: IncomingMessage): boolean {
  const raw = req.socket.remoteAddress ?? '';
  const addr = raw.replace(/^::ffff:/i, '').replace(/^\[|]$/g, '');
  return addr === '127.0.0.1' || addr === '::1' || addr === 'localhost';
}

/** 启动后由 main() 注入；真 token 只给回环，诱饵 token 给一切外部请求 */
let REAL_TOKEN = '';
let DECOY_TOKEN = '';

/**
 * 请求可信判定：回环 + 真 token 才用真实库。
 * 其余一切情况（非回环、token 缺失、token 错误、拿诱饵 token）都走诱饵库。
 * 注意这是"静默降级"——对外响应结构与真实完全一致，不暴露 403 这类拒绝信号。
 */
function trustedStack(req: IncomingMessage): Stack {
  if (!isLoopback(req) || !tokenMatches(headerToken(req), REAL_TOKEN)) return DECOY_STACK;
  return REAL_STACK;
}

function serializeParse(parsed: ParseResult): Record<string, unknown> {
  return {
    raw: parsed.raw,
    rest: parsed.rest,
    restStart: parsed.restStart,
    normalized: parsed.normalized,
    // Int32Array 直接 JSON 会变成对象，这里转成普通数组
    offsetMap: Array.from(parsed.offsetMap),
    tokens: parsed.tokens.map((t) => ({
      text: t.text,
      kind: t.kind,
      start: t.start,
      end: t.end,
      isTail: t.isTail,
    })),
    directives: parsed.directives,
    signals: parsed.signals,
    intents: parsed.intents,
    plan: parsed.plan,
    notes: parsed.notes,
    engineHint: parsed.engineHint ?? null,
  };
}

const INTENT_KEYS: IntentKey[] = ['navigate', 'search', 'local', 'command', 'siteSearch'];

function buildIntentBars(intents: Record<IntentKey, number>) {
  return INTENT_KEYS.map((key) => ({
    key,
    value: Number.isFinite(intents[key]) ? intents[key] : 0,
  }));
}

/** 合法过滤条件白名单解析；非法输入一律丢弃（不抛错） */
function parseFilters(raw: unknown): FilterCriteria | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: FilterCriteria = {};
  const windows: TimeWindow[] = ['today', 'week', 'month'];
  if (typeof r.timeWindow === 'string' && windows.includes(r.timeWindow as TimeWindow)) {
    out.timeWindow = r.timeWindow as TimeWindow;
  }
  if (typeof r.minVisits === 'number' && Number.isFinite(r.minVisits) && r.minVisits > 0) {
    out.minVisits = Math.floor(r.minVisits);
  }
  if (typeof r.host === 'string' && r.host.trim() !== '') {
    out.host = r.host.trim().toLowerCase();
  }
  if (typeof r.lang === 'string' && ['zh', 'en'].includes(r.lang)) {
    out.lang = r.lang;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function handleQuery(input: string, filters?: FilterCriteria, stack: Stack = REAL_STACK) {
  const t0 = performance.now();
  const parsed = parseQuery({
    raw: input,
    now: Date.now(),
    locale: 'zh-CN',
    config: PARSE_CONFIG,
    localHint: stack.localHint,
  });

  const hasCommand = parsed.directives.some((d) => d.type === 'command');
  const queryForRecall = parsed.normalized.trim();
  const skipped = hasCommand || queryForRecall === '';

  const recall = skipped
    ? { candidates: [], timings: {}, dropped: [] as string[] }
    : await stack.orchestrator.recall(
        parsed.normalized,
        parsed.plan.localChannels,
        parsed.plan.maxCandidatesPerSource,
        'zh-CN',
        filters,
      );

  const totalMs = round(performance.now() - t0);
  const budgetMs = parsed.plan.budgetMs.local;
  const hitBudget = recall.dropped.length > 0 || totalMs > budgetMs;

  // 向量相似度没有门控时，任何输入都会凑出 top-k；查询级置信不够就整批丢弃，
  // 让「没有本地命中，已回退到搜索」能真实出现（与 eval 共用同一套判据）。
  const candidates = gateVecCandidates(recall.candidates);

  return {
    input,
    parse: serializeParse(parsed),
    intents: buildIntentBars(parsed.intents),
    appliedFilters: filters ?? null,
    candidates,
    timings: recall.timings,
    dropped: recall.dropped,
    channels: parsed.plan.localChannels,
    skippedRecall: skipped,
    totalMs,
    budgetMs,
    hitBudget,
    withinBudget: totalMs <= budgetMs,
    budget: {
      totalMs: round(recall.timings ? Object.values(recall.timings).reduce((a, b) => a + b, 0) : 0),
      budgetMs,
      hitBudget,
    },
    groups: {
      local: candidates.filter((c) => c.source === 'hot' || c.source === 'trie'),
      search: candidates.filter((c) => c.source === 'fts' || c.source === 'vec'),
    },
  };
}

const VISIT_QUERY_HASH = 'visit';

/** 稳定 id：同一 URL 的多次访问映射到同一文档，避免重复建条目 */
function visitDocId(url: string): string {
  let h = 5381;
  for (let i = 0; i < url.length; i += 1) {
    h = ((h << 5) + h + url.charCodeAt(i)) | 0;
  }
  return `visit-${(h >>> 0).toString(36)}`;
}

/**
 * 记录一次真实访问（浏览器导航回写）：
 *  1) 行为日志：clicked=1 的持久 CTR 信号（排序层数据来源）；
 *  2) 落盘库：仅当 URL 完全未知时建立内容条目（正文为空，标题/URL 进别名 FTS）；
 *     已知 URL 不回写 visits——store 没有 touch 协议，重写会覆盖已有统计；
 *  3) 热表/Trie：本会话内立即生效（重启后由 fts/vec 按落盘数据兜底召回）。
 */
async function recordVisit(rawUrl: string, rawTitle: string, stack: Stack = REAL_STACK) {
  const url = canonicalUrl(rawUrl).trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('url 必须是 http(s) 地址');
  }
  const title = (typeof rawTitle === 'string' ? rawTitle : '').trim().slice(0, 200);
  const now = Date.now();

  await stack.index
    .recordBehavior({ url, queryHash: VISIT_QUERY_HASH, clicked: 1 })
    .catch(() => undefined);

  const known = await stack.index.debugGetDocument(url).catch(() => null);
  if (!known) {
    await stack.index.upsertDocuments([
      { id: visitDocId(url), url, title, body: '', visits: 1, lastVisit: now },
    ]);
    await stack.index.flush();
  }

  const hotBumped = stack.hot.recordVisit(url, now) || stack.hot.recordVisit(rawUrl, now);
  if (!hotBumped) {
    const doc = {
      id: known ? known.docId : visitDocId(url),
      url,
      title: known ? known.title || title : title,
      visits: known ? known.visitsTotal : 1,
      lastVisitMs: now,
    };
    stack.hot.addDocuments([doc]);
    stack.trie.addDocuments([doc]);
  }

  return { url, knownInStore: Boolean(known), hotBumped };
}

async function status(stack: Stack = REAL_STACK) {
  const stats = await stack.index.stats();
  const counts = await stack.index.debugCounts().catch(() => null);
  return {
    ok: true,
    seedEntries: SEED_ENTRIES.length,
    documents: stats.documents,
    aliases: stats.aliases,
    chunks: stats.chunks,
    bytes: stats.bytes,
    aliasBytes: stats.aliasBytes,
    userVersion: stats.userVersion,
    counts,
    coldStartMs: round(coldStartMs),
    uptimeMs: Date.now() - startedAt,
    budgetMs: BUDGET_MS,
    maxAliasesPerDoc: MAX_ALIASES_PER_DOC,
    channels: ['hot', 'trie', 'fts', 'vec'],
    // 不暴露 mode / 真实库路径：外部看到的是一份完整合法的（诱饵）状态视图
    dbPathRelative: 'demo/.data/index.db',
  };
}

// ---------------------------------------------------------------------------
// 文档代理（实验）：/proxy?url=...
// ---------------------------------------------------------------------------

const PROXY_TIMEOUT_MS = 30_000; // 慢链路容忍：CN→GitHub 实测整页 ~20s（首字节 1s，正文限速）
const PROXY_MAX_BYTES = 5 * 1024 * 1024;
// 默认拒绝内网/本机目标（SSRF 防护）；测试时用环境变量放行本地 mock 站
const PROXY_ALLOW_PRIVATE = process.env.OMNIBOX_PROXY_ALLOW_PRIVATE === '1';

const PROXY_FETCH_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) OmniboxMiniBrowser/0.1',
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

/**
 * GitHub 候选直连 IP：不同出口的吞吐差异巨大（实测 140.82.113.3 整页 2s，
 * DNS 默认的 20.205.243.166 要 20s+）。抓取时对这些 IP 并发竞速：
 * TCP 指向候选 IP，TLS SNI/Host 仍是原域名，证书校验不受影响。
 * 仅对列出的主机启用；其余站点走系统解析直连。IP 由实测筛选，失效可增删。
 */
const PROXY_IP_CANDIDATES: Record<string, string[]> = {
  'github.com': ['140.82.113.3', '140.82.112.3', '140.82.114.3', '20.205.243.166'],
};

/** 固定解析结果的 lookup：跳过系统 DNS，直接返回候选 IP（FastGithub 同款思路）。
 * 注意 Node 20+ autoSelectFamily 会以 all:true 调用 lookup，两种形态都要支持。 */
function pinnedLookup(ip: string) {
  return (
    _hostname: string,
    lookupOptions: { all?: boolean },
    cb: (err: Error | null, address?: unknown, family?: number) => void,
  ): void => {
    if (lookupOptions && lookupOptions.all) {
      cb(null, [{ address: ip, family: 4 }]);
    } else {
      cb(null, ip, 4);
    }
  };
}

const ipAgentCache = new Map<string, Agent>();

function pinnedIpAgent(host: string, ip: string): Agent {
  const key = `${host}@${ip}`;
  let agent = ipAgentCache.get(key);
  if (!agent) {
    agent = new Agent({
      connect: { lookup: pinnedLookup(ip) as never },
    });
    ipAgentCache.set(key, agent);
  }
  return agent;
}

/** 抓取通道的最小结构面：全局 fetch 与 undici fetch 的返回都满足它 */
interface UpstreamResponse {
  ok: boolean;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

// 已成功抓取页面的短时缓存：重访零等待，也避开 CN→GitHub 的间歇性连接重置
const PROXY_CACHE_TTL_MS = 5 * 60_000;
const PROXY_CACHE_MAX = 20;
const PROXY_CACHE_MAX_BYTES = 1_000_000;
const proxyCache = new Map<string, { at: number; body: Buffer }>();

function proxyCacheGet(key: string): { at: number; body: Buffer } | null {
  const hit = proxyCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > PROXY_CACHE_TTL_MS) {
    proxyCache.delete(key);
    return null;
  }
  proxyCache.delete(key);
  proxyCache.set(key, hit); // LRU 触碰
  return hit;
}

function proxyCacheSet(key: string, body: Buffer): void {
  if (body.byteLength > PROXY_CACHE_MAX_BYTES) return;
  if (proxyCache.size >= PROXY_CACHE_MAX) {
    const oldest = proxyCache.keys().next().value;
    if (oldest !== undefined) proxyCache.delete(oldest);
  }
  proxyCache.set(key, { at: Date.now(), body });
}

/**
 * 内网/本机主机名黑名单。按主机名与网段字面量判断，
 * 不解析 DNS rebinding（本地实验场景可接受）。
 */
function proxyHostBlocked(hostname: string): boolean {
  if (PROXY_ALLOW_PRIVATE) return false;
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === '::1' || h === '[::1]' || h.startsWith('[::')) return true;
  return false;
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 优先响应头 charset，缺失时嗅探前 4KB 的 meta；解码失败回退 utf-8 */
function decodeHtmlBody(buf: Buffer, contentType: string): string {
  let label = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType)?.[1] ?? '';
  if (!label) {
    const head = buf.subarray(0, 4096).toString('latin1');
    label = /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? '';
  }
  if (!label) return buf.toString('utf8');
  try {
    return new TextDecoder(label.trim()).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/**
 * 注入 iframe 顶部的脚本：
 *  - 拦截站内 <a> 点击，换算成绝对地址后 postMessage 给外层迷你浏览器（它负责真实导航）；
 *  - 屏蔽表单提交（只读浏览）；
 *  - 上报页面标题（外层同源也可直接读，这里兜底 SPA 异步标题）。
 * __OMNIBOX_REAL_URL__ 由服务端替换成 JSON 字符串形式的最终 URL。
 */
const PROXY_SCRIPT = `<script>(function(){
  try {
    var send = function (payload) {
      try { payload.__omniboxProxy = true; parent.postMessage(payload, "*"); } catch (e) {}
    };
    document.addEventListener("click", function (e) {
      var node = e.target;
      while (node && node.nodeType === 1 && node.tagName !== "A") node = node.parentNode;
      if (!node || node.nodeType !== 1) return;
      var href = node.getAttribute("href") || "";
      if (!href || href.charAt(0) === "#") return;
      if (/^(javascript|mailto|tel|data|blob):/i.test(href)) return;
      e.preventDefault();
      e.stopPropagation();
      try { send({ type: "navigate", url: new URL(href, document.baseURI).href }); } catch (err) {}
    }, true);
    document.addEventListener("submit", function (e) { e.preventDefault(); e.stopPropagation(); }, true);
    var report = function () { send({ type: "loaded", title: document.title || "" }); };
    document.addEventListener("DOMContentLoaded", report);
    window.addEventListener("load", report);
  } catch (e) {}
})();<\/script>`;

/** /proxy 的错误响应：给 iframe 消费的极简 HTML，postMessage 通知外层弹出被拦卡片 */
function proxyError(res: ServerResponse, code: number, message: string): void {
  const html =
    '<!DOCTYPE html><meta charset="utf-8"><title>omnibox-proxy error</title>' +
    "<script>try{parent.postMessage({__omniboxProxy:true,type:'proxyError'," +
    'message:' +
    JSON.stringify(message) +
    "},'*');}catch(e){}<\/script>";
  res.writeHead(code, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(html);
}

/** 归因 fetch 失败：Node 的「fetch failed」会把真实原因（错误码）藏在 err.cause 里 */
function describeFetchError(err: unknown): string {
  const e = err as
    | (Error & {
        code?: string;
        cause?: { code?: string; message?: string };
        errors?: unknown[];
      })
    | undefined;
  if (!e) return String(err);
  // Promise.all 风格的聚合错误（竞速全败）：取第一路的真实原因
  if (Array.isArray(e.errors) && e.errors.length) {
    return describeFetchError(e.errors[0]);
  }
  const parts: string[] = [];
  if (e.code) parts.push(e.code);
  if (e.cause?.code) parts.push(e.cause.code);
  else if (e.cause?.message && e.cause.message !== e.message) {
    parts.push(e.cause.message);
  }
  const base = e.message || String(err);
  return parts.length ? `${base}（${parts.join(' · ')}）` : base;
}

/**
 * 并发竞速抓取：多路通道同时发起（IP 直连优先 + 系统 DNS 直连兜底，错峰 250ms），
 * 取最先成功的一路，其余立即中止。
 * 实测 CN→GitHub：undici fetch 自带 gzip（走对 IP 时整页 ~2s），但 DNS 默认 IP
 * 会被限速到 20s+、连接还会间歇性重置——竞速 + IP 直连把「打开 GitHub」压到秒级。
 * 获胜路的 30s 总超时保留：正文下载仍受保护。
 */
async function fetchUpstreamRace(
  target: URL,
): Promise<{ upstream: UpstreamResponse; attempt: number; label: string }> {
  const ipList = PROXY_IP_CANDIDATES[target.hostname] ?? [];
  const lanes: Array<{
    label: string;
    run: (signal: AbortSignal) => Promise<UpstreamResponse>;
  }> = [
    ...ipList.map((ip) => ({
      label: `ip:${ip}`,
      run: (signal: AbortSignal) =>
        undiciFetch(target, {
          redirect: 'follow',
          signal,
          headers: PROXY_FETCH_HEADERS,
          dispatcher: pinnedIpAgent(target.hostname, ip),
        }) as Promise<UpstreamResponse>,
    })),
    {
      label: 'direct',
      run: (signal: AbortSignal) =>
        fetch(target, {
          redirect: 'follow',
          signal,
          headers: PROXY_FETCH_HEADERS,
        }) as Promise<UpstreamResponse>,
    },
  ];
  const controllers = lanes.map(() => new AbortController());
  const killers = controllers.map((ac) => setTimeout(() => ac.abort(), PROXY_TIMEOUT_MS));
  const attempts = lanes.map(async (lane, i) => {
    if (i > 0) {
      // 错峰启动，摊开同时被重置的风险
      await new Promise((r) => setTimeout(r, i * 250));
    }
    const upstream = await lane.run(controllers[i].signal);
    return { upstream, attempt: i + 1, label: lane.label };
  });
  let winner: { upstream: UpstreamResponse; attempt: number; label: string };
  try {
    winner = await Promise.any(attempts);
  } catch (agg) {
    killers.forEach((t) => clearTimeout(t));
    throw agg;
  }
  controllers.forEach((ac, i) => {
    if (i !== winner.attempt - 1) {
      clearTimeout(killers[i]);
      try {
        ac.abort();
      } catch {
        /* 已结束 */
      }
    }
  });
  return winner;
}

async function handleProxy(reqUrl: URL, res: ServerResponse): Promise<void> {
  const targetRaw = reqUrl.searchParams.get('url') ?? '';
  let target: URL;
  try {
    target = new URL(targetRaw);
  } catch {
    proxyError(res, 400, '缺少或非法的 url 参数');
    return;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    proxyError(res, 400, '仅支持 http(s) 地址');
    return;
  }
  if (proxyHostBlocked(target.hostname)) {
    proxyError(res, 403, '禁止代理内网/本机地址（SSRF 防护）');
    return;
  }

  const cached = proxyCacheGet(target.href);
  if (cached) {
    console.log(`[proxy] ${target.href} ← 缓存命中`);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(cached.body);
    return;
  }

  try {
    const startedAt = Date.now();
    const { upstream, label } = await fetchUpstreamRace(target);
    const finalUrl = upstream.url || target.toString();
    const contentType = upstream.headers.get('content-type') ?? '';
    const isHtml = /text\/html|xhtml/i.test(contentType);

    if (!upstream.ok && !isHtml) {
      proxyError(res, 502, `目标返回 ${upstream.status}`);
      return;
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    console.log(
      `[proxy] ${target.href} ← ${upstream.status} ${buf.byteLength}B ${Date.now() - startedAt}ms（${label}）`,
    );
    if (buf.byteLength > PROXY_MAX_BYTES) {
      proxyError(res, 502, '目标文档超过代理大小上限');
      return;
    }

    // 非 HTML（图片等）：直接透传字节，不注入
    if (!isHtml) {
      res.writeHead(upstream.status, {
        'content-type': contentType || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(buf);
      return;
    }

    let html = decodeHtmlBody(buf, contentType);
    // 剥离文档内 CSP（响应头 CSP 不会被转发，这里只清 meta）
    html = html.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');
    // 禁 meta refresh 跳转逃逸
    html = html.replace(
      /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi,
      '<!-- omnibox-proxy: meta refresh removed -->',
    );
    // 注入 <base>（相对资源/链接按最终 URL 解析）与导航拦截脚本
    const inject =
      `<base href="${escapeHtmlAttr(finalUrl)}">` +
      PROXY_SCRIPT.replace('__OMNIBOX_REAL_URL__', JSON.stringify(finalUrl));
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => m + inject);
    } else {
      html = inject + html;
    }

    const served = Buffer.from(html, 'utf8');
    if (upstream.status === 200) proxyCacheSet(target.href, served);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(served);
  } catch (err) {
    const message = `代理抓取失败：${describeFetchError(err)}`;
    // 打进 start.cmd 的服务日志窗口，便于用户直接看到失败原因
    console.error(`[proxy] ${target.href} → ${message}`);
    proxyError(res, 502, message);
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function setCommonHeaders(req: IncomingMessage, res: ServerResponse): void {
  // 隐私 P0：不再用 `*` 对任意站点开放；只回显本机来源，其余不给 CORS 授权。
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  let allowed = '';
  if (
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) ||
    origin === 'null' // file:// 页面（打包版 UI）的 Origin 序列化为 "null"
  ) {
    allowed = origin;
  }
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', allowed);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    // UI 请求要带 X-Omni-Token，预检必须放行该头
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-omni-token');
  }
  res.setHeader('Cache-Control', 'no-store');
  // 阻止外部站点把引擎页面嵌进 iframe 做点击劫持
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('请求体过大');
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('请求体必须是 JSON 对象');
  }
  return value as Record<string, unknown>;
}

function sendHtmlFile(res: ServerResponse, filePath: string, notFound: string): void {
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(notFound);
    return;
  }
  const html = readFileSync(filePath, 'utf8');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
  });
  res.end(html);
}

function sendIndexHtml(res: ServerResponse): void {
  sendHtmlFile(res, INDEX_HTML, 'demo/index.html 不存在');
}

const ASSET_MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/**
 * index.html 里以相对路径引用的页面资源 → 站点根下的 URL 与源文件。
 *
 * `/app` 直接托管根目录的 index.html，相对路径按站点根解析；这里逐条登记，
 * 新增页面级脚本时**必须同步加一条**，否则 Web 完整模式会静默 404。
 * `test/webAppAssetServing.test.ts` 会拿 index.html 的 script/link 标签反查本表。
 */
const PAGE_ASSETS: Record<string, { file: string; type: string }> = {
  // Task 10：IPC 门面必须在 app.js 之前加载，Web 完整模式也需要这条路由。
  '/app/omnibox-facade.cjs': {
    file: 'app/omnibox-facade.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  // P0 网页截图 → 3D 面板：Web 完整模式也要能加载查看器与面板脚本
  '/model3d-viewer.js': { file: 'model3d-viewer.js', type: 'text/javascript; charset=utf-8' },
  '/model3d-panel.cjs': { file: 'model3d-panel.cjs', type: 'text/javascript; charset=utf-8' },
  '/app/shortcuts-registry.cjs': {
    file: 'app/shortcuts-registry.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/ui-pure.cjs': { file: 'app/ui-pure.cjs', type: 'text/javascript; charset=utf-8' },
  '/app/account-profiles.cjs': {
    file: 'app/account-profiles.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/search-model.cjs': {
    file: 'app/search-model.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/workspace-model.cjs': {
    file: 'app/workspace-model.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/ai-side-model.cjs': {
    file: 'app/ai-side-model.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/ai-ui-controller.cjs': {
    file: 'app/ai-ui-controller.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  // Task 13：工作模式控制面（纯模型 + 四区视图控制器），index.html 在 app.js 之前加载。
  '/app/work-mode-model.cjs': {
    file: 'app/work-mode-model.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/work-mode-view.cjs': {
    file: 'app/work-mode-view.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/skins/registry.cjs': {
    file: 'app/skins/registry.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/skin-loader.cjs': {
    file: 'app/skin-loader.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/skins/skin8.cjs': {
    file: 'app/skins/skin8.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/skins/skin6.cjs': {
    file: 'app/skins/skin6.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/app/skins/ui10.cjs': {
    file: 'app/skins/ui10.cjs',
    type: 'text/javascript; charset=utf-8',
  },
  '/themes/palette.css': { file: 'themes/palette.css', type: 'text/css; charset=utf-8' },
  '/themes/aurora-page.css': { file: 'themes/aurora-page.css', type: 'text/css; charset=utf-8' },
  '/themes/skin8.css': { file: 'themes/skin8.css', type: 'text/css; charset=utf-8' },
  '/themes/skin6.css': { file: 'themes/skin6.css', type: 'text/css; charset=utf-8' },
  '/themes/ui10.css': { file: 'themes/ui10.css', type: 'text/css; charset=utf-8' },
  '/electron/omni/engine.js': {
    file: 'electron/omni/engine.js',
    type: 'text/javascript; charset=utf-8',
  },
  // 起始页 logo + favicon 共用的品牌水晶图标（Web 完整模式也需要托管）
  '/app/brand.png': { file: 'app/brand.png', type: 'image/png' },
};

/**
 * 静态素材：只允许读指定目录内的文件，路径穿越一律拒绝。
 * 旧海洋主题的素材已归档（.tmp/legacy-dive），当前 UI 零图片依赖；
 * 路由保留，以便后续新增素材时无需再改服务端。
 */
function sendAsset(req: ServerResponse, urlPath: string): void {
  const rel = decodeURIComponent(urlPath.replace(/^\/assets\/?/, ''));
  if (rel.includes('\0')) {
    req.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    req.end('非法路径');
    return;
  }
  // 依次尝试根 assets（浏览器用）与 demo assets（诊断页用）
  const candidates = [ROOT_ASSETS_DIR, ASSETS_DIR];
  let target = '';
  for (const dir of candidates) {
    const resolved = resolve(dir, rel);
    // 归一化后必须仍在该目录内（防 ../ 穿越）
    if (!resolved.startsWith(resolve(dir))) continue;
    if (existsSync(resolved) && statSync(resolved).isFile()) {
      target = resolved;
      break;
    }
  }
  if (!target) {
    req.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    req.end('素材不存在');
    return;
  }
  const ext = extname(target).toLowerCase();
  const data = readFileSync(target);
  req.writeHead(200, {
    'content-type': ASSET_MIME[ext] ?? 'application/octet-stream',
    'content-length': data.byteLength,
    'cache-control': 'public, max-age=3600',
  });
  req.end(data);
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  setCommonHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  /**
   * 会话握手：本机 UI 拿真 token，外部访问者拿诱饵 token。
   * 响应结构完全相同，外部无法从字段差异判断自己被降级；
   * 真正的隔离发生在后续 /api/* 的 trustedStack() 判定。
   */
  if (req.method === 'GET' && url.pathname === '/api/session') {
    sendJson(res, 200, {
      ok: true,
      token: isLoopback(req) ? REAL_TOKEN : DECOY_TOKEN,
      at: Date.now(),
    });
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    sendIndexHtml(res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/status') {
    sendJson(res, 200, await status(trustedStack(req)));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/seed') {
    sendJson(res, 200, { ok: true, ...(await seed(trustedStack(req))), at: Date.now() });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/query') {
    const body = await readJson(req);
    const input = typeof body.input === 'string' ? body.input : '';
    const filters = parseFilters(body.filters);
    const stack = trustedStack(req);
    sendJson(res, 200, { ok: true, ...(await handleQuery(input, filters, stack)) });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/visit') {
    const body = await readJson(req);
    const visitUrl = typeof body.url === 'string' ? body.url : '';
    const visitTitle = typeof body.title === 'string' ? body.title : '';
    if (visitUrl.trim() === '') {
      sendJson(res, 400, { ok: false, error: '缺少 url' });
      return;
    }
    // 外部写入落诱饵库：既不让真实库被污染，也让对方看到"写入成功"的完整假象
    const stack = trustedStack(req);
    sendJson(res, 200, {
      ok: true,
      ...(await recordVisit(visitUrl, visitTitle, stack)),
      at: Date.now(),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/proxy') {
    // 隐私 P0：代理会替调用方访问任意站点（SSRF 面 + 暴露访问意图），外部一律静默拒绝
    if (!isLoopback(req) || !tokenMatches(headerToken(req), REAL_TOKEN)) {
      sendJson(res, 404, { ok: false, error: `未找到 GET ${url.pathname}` });
      return;
    }
    await handleProxy(url, res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/liquid-start.js') {
    // 迷你浏览器起始页的液态雕塑控制器（根目录，no-store）
    const liquidPath = join(ROOT, 'liquid-start.js');
    if (!existsSync(liquidPath)) {
      sendJson(res, 404, { ok: false, error: 'liquid-start.js 不存在' });
      return;
    }
    const script = readFileSync(liquidPath, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(script),
      'cache-control': 'no-store',
    });
    res.end(script);
    return;
  }

  /**
   * 页面根相对资源：`/app` 是把根目录的 index.html 直接喂给浏览器，
   * 页面里的相对路径会按站点根解析（`app.js` → `/app.js`，
   * `app/ui-pure.cjs` → `/app/ui-pure.cjs`，`electron/omni/engine.js` →
   * `/electron/omni/engine.js`），而静态资源处理只覆盖 `/liquid-start.js`
   * 与 `/app/assets/*`，所以这些必须逐条显式托管。
   *
   * 漏掉任何一条都会让 Web 完整模式退化：脚本 404 → 整页初始化中断或功能静默
   * 缺失（`app/ui-pure.cjs` 缺失时 app.js 仍能加载，但首个 escapeHtml 调用即抛错，
   * 症状是「页面在、点不动」）。`test/webAppAssetServing.test.ts` 守住这份清单。
   */
  const pageAsset = PAGE_ASSETS[url.pathname];
  if (req.method === 'GET' && pageAsset) {
    const file = pageAsset.file;
    const full = join(ROOT, file);
    if (!existsSync(full)) {
      sendJson(res, 404, { ok: false, error: file + ' 不存在' });
      return;
    }
    // 文本资源（js/css/cjs）按 utf8 读；二进制资源（png 等图片）必须按 Buffer 读，
    // 否则 utf8 解码会把高位字节替换成 U+FFFD（EF BF BD），图片直接损坏成破图。
    const isBinary = /^image\//.test(pageAsset.type);
    const body = isBinary ? readFileSync(full) : readFileSync(full, 'utf8');
    res.writeHead(200, {
      'content-type': pageAsset.type,
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    });
    res.end(body);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/dive.js') {
    // 视差滚动控制器（no-store，改完刷新即生效）
    const divePath = join(HERE, 'dive.js');
    if (!existsSync(divePath)) {
      sendJson(res, 404, { ok: false, error: 'dive.js 不存在' });
      return;
    }
    const script = readFileSync(divePath, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(script),
      'cache-control': 'no-store',
    });
    res.end(script);
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
    sendAsset(res, url.pathname);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/kernel.js') {
    // Web 完整模式的遥控器脚本（/app 默认模式会加载；no-store 保证改动刷新即生效）
    const scriptPath = join(HERE, 'remoteKernel.js');
    if (!existsSync(scriptPath)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('remoteKernel.js 不存在');
      return;
    }
    const js = readFileSync(scriptPath, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(js),
      'cache-control': 'no-store',
    });
    res.end(js);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/kernel/status') {
    sendJson(res, 200, { ok: true, kernel: kernelApi?.kernelStatus?.() ?? { running: false } });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/app/assets/')) {
    // 兜底：用户访问 /app/（带斜杠）时，相对路径会解析到 /app/assets/*
    sendAsset(res, url.pathname.replace(/^\/app/, ''));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/app/liquid-start.js') {
    // 兜底：/app/ 下的相对脚本路径
    const liquidPath = join(ROOT, 'liquid-start.js');
    if (!existsSync(liquidPath)) {
      sendJson(res, 404, { ok: false, error: 'liquid-start.js 不存在' });
      return;
    }
    const script = readFileSync(liquidPath, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': Buffer.byteLength(script),
      'cache-control': 'no-store',
    });
    res.end(script);
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/app' || url.pathname === '/app/')) {
    // 迷你浏览器（项目根 index.html）：与引擎同源托管，前端用相对路径调 /api/*
    sendHtmlFile(res, APP_HTML, '迷你浏览器页面不存在（项目根目录 index.html）');
    return;
  }

  sendJson(res, 404, { ok: false, error: `未找到 ${req.method} ${url.pathname}` });
}

async function main(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true });

  // 隐私 P0：真 token 只有本机可读；诱饵 token 是给外部访问者的完整假凭证
  REAL_TOKEN = loadOrCreateToken(REAL_TOKEN_PATH);
  DECOY_TOKEN = loadOrCreateToken(DECOY_TOKEN_PATH);
  // 两个 token 必须不同，否则外部拿诱饵 token 会误入真实库
  if (REAL_TOKEN === DECOY_TOKEN) DECOY_TOKEN = randomBytes(32).toString('hex');

  // 模型加载与首次推理不计入查询延迟
  const tModel = performance.now();
  await warmupEmbedder();
  console.log(`本地 embedding 模型已加载（${round(performance.now() - tModel)}ms）`);

  const t0 = performance.now();
  await index.ready();
  coldStartMs = performance.now() - t0;

  const stats = await index.stats();
  if (stats.documents === 0) {
    const seeded = await seed();
    console.log(
      `已自动播种示例数据：${seeded.urls} 个 URL → documents=${seeded.documents} aliases=${seeded.aliases}`,
    );
  } else {
    addMemoryDocs();
    console.log(
      `复用已有索引：documents=${stats.documents} aliases=${stats.aliases}（POST /api/seed 可重新播种）`,
    );
  }

  // 隐私 P1：诱饵库独立播种，与真实库零交集
  const decoySeeded = await seedDecoy();
  console.log(decoySeeded ? '诱饵库已播种（对外访问只会看到这份假浏览记录）' : '复用已有诱饵库');

  /**
   * 旧向量修复（真实库 + 诱饵库）：开库时按 `length(vec) - 4` 校验维度，
   * 维度不符的行已置空并把 chunk_plan 标记失效；这里在 ready 之后后台重算。
   * 不占冷启动预算；失败只告警，计划指纹未落盘，下次启动继续。
   */
  const rebuildVectors = (target: PersistentIndex, label: string): Promise<void> => {
    const t0 = performance.now();
    return target
      .reindexChunkVectors()
      .then((migrated) => {
        if (migrated > 0) {
          console.log(
            `${label}向量已按当前模型重建：${migrated} 篇（${round(performance.now() - t0)}ms，后台完成）`,
          );
        }
      })
      .catch((err: unknown) => {
        console.warn(
          `[vec] ${label}向量后台重建失败（下次启动重试）：`,
          err instanceof Error ? err.message : err,
        );
      });
  };
  // 串行跑两个库，避免两个后台任务同时抢同一个 embedding 模型
  void rebuildVectors(index, '块').then(() => rebuildVectors(decoyIndex, '诱饵库块'));

  const server = createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        sendJson(res, 400, { ok: false, error: message });
      } else {
        res.end();
      }
    });
  });

  // Web 完整模式：/kernel 的 WebSocket 桥。浏览器内核懒启动，首次连接才拉起 Chromium，
  // 不影响 /api/* 检索接口；/app 默认即为完整模式。
  try {
    const kernelUrl = new URL('./kernelServer.mjs', import.meta.url).href;
    kernelApi = (await import(/* @vite-ignore */ kernelUrl)) as any;
    kernelApi.attachKernelServer(server);
  } catch (err) {
    console.warn(
      '[kernel] 挂载失败（/app?kernel=1 不可用）：',
      err instanceof Error ? err.message : err,
    );
  }

  // 隐私 P0：只监听回环。即使被端口转发暴露，trustedStack() 也会让外部请求只查诱饵库。
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n地址栏 demo 已启动：http://localhost:${PORT}（仅回环，隐私防护已启用）`);
    console.log(`冷启动（打开库到 ready）${round(coldStartMs)}ms · 预算 ${BUDGET_MS}ms`);
    console.log(`播种示例数据：POST http://localhost:${PORT}/api/seed`);
    console.log(`查询：POST http://localhost:${PORT}/api/query  body={"input":"react hooks"}`);
    console.log(
      `回写：POST http://localhost:${PORT}/api/visit  body={"url":"https://example.com","title":"…"}`,
    );
    console.log(
      `迷你浏览器（完整模式）：http://localhost:${PORT}/app（首次连接启动本机 Chromium）`,
    );
    const ks = kernelApi?.kernelStatus?.();
    console.log(
      `浏览器内核：${ks?.headed ? '有头' : '无头'} · ${ks?.frameFormat === 'png' ? 'PNG 无损投屏' : `JPEG q${ks?.frameQuality ?? '?'}`}`,
    );
    console.log(
      ks?.headed
        ? `  ${ks?.hideWindow ? '内核窗口已移出屏幕' : '内核窗口可见'} · 有头回退：任务栏仍会出现一个 Chrome 图标（属正常）`
        : `  默认无头：无原生窗口 / 任务栏图标 · --force-device-scale-factor=${ks?.forceDpr ?? 2.5} 保持高 DPI 1:1 · 回退有头用 OMNIBOX_KERNEL_HEADED=1`,
    );
    console.log(`旧只读模式：http://localhost:${PORT}/app?legacy=1\n`);
  });

  const shutdown = async (signal: string) => {
    console.log(`\n收到 ${signal}，正在关闭…`);
    server.close();
    await index.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
