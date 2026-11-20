import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FtsIndex,
  FtsWorkerChannel,
  HotIndex,
  PersistentIndex,
  RecallOrchestrator,
  TrieIndex,
  VectorChannel,
  VectorWorkerChannel,
  type RecallChannel,
  type RecallSearchContext,
  type RecallSource,
} from '../src/recall';

const DOC_COUNT = 10000;
const QUERY_COUNT = 100;
const DIM = 24;
const BUDGET_MS = 30;

const words = [
  'github',
  'browser',
  'search',
  'typescript',
  'vitest',
  'omnibox',
  'query',
  'parser',
  'index',
  'vector',
  'sqlite',
  'actions',
  'workflow',
  'frontend',
  'backend',
  'network',
  'security',
  'design',
  'docs',
  'guide',
  '前端',
  '搜索',
  '浏览器',
  '解析',
  '索引',
  '向量',
  '数据库',
  '工程',
];

function embed(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0) ?? 0;
    v[code % DIM] += 1;
  }
  return v;
}

const CONTENT_COUNT = 8000;

function makeDocs(n: number) {
  const now = 1_700_000_000_000;
  return Array.from({ length: n }, (_, i) => {
    const content = i % CONTENT_COUNT;
    const w1 = words[content % words.length];
    const w2 = words[(content * 7 + 3) % words.length];
    // 正文按 content 唯一：10k 个 URL 共享 8k 份正文，用于验证「正文只存一份 + 别名」
    const unique = Array.from({ length: 10 }, (_, k) => `u${content}x${k}`).join(' ');
    return {
      id: `doc-${i}`,
      url: `https://site${i}.example.com/${w1}/${w2}`,
      title: `${w1} ${w2} guide ${i}`,
      body: `${w2} documentation about ${w1} and browser internals ${unique}`,
      visits: (i % 50) + 1,
      lastVisitMs: now - (i % 200) * 86_400_000,
    };
  });
}

const docs = makeDocs(DOC_COUNT);

const queries = Array.from({ length: QUERY_COUNT }, (_, i) => words[(i * 13 + 5) % words.length]);

const NAMES: readonly RecallSource[] = ['hot', 'trie', 'fts', 'vec'];

interface Stats {
  p50: number;
  p95: number;
  max: number;
}

function stats(values: number[]): Stats {
  if (values.length === 0) return { p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
  return { p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] ?? 0 };
}

function fmt(n: number): string {
  return n.toFixed(2).padStart(7);
}

function freshCtx(limit = 8): RecallSearchContext {
  return { signal: new AbortController().signal, limit };
}

/**
 * 主线程事件循环抖动采样：每 intervalMs 期望回调一次，
 * 实际延迟 = now - expected，即主线程被同步工作阻塞的时间。
 *
 * 取 15ms：Windows 的定时器分辨率约 15.6ms，更小的间隔会被量化成 15.6ms，
 * 从而把「基准抖动」抬高到 10ms 量级、淹没真实阻塞；15ms 与平台粒度对齐后
 * 空转基准约 0.5~1.5ms，阻塞才真正显现。
 */
function startLagSampler(intervalMs: number) {
  const lags: number[] = [];
  let expected = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - expected));
    expected = now + intervalMs;
  }, intervalMs);
  return {
    stop(): number[] {
      clearInterval(timer);
      return lags;
    },
  };
}

interface RoundResult {
  label: string;
  channelLatency: Record<string, Stats>;
  overall: Stats;
  lag: Stats;
  lagSamples: number;
  under30: number;
  droppedChannels: number;
}

async function runRound(
  label: string,
  channels: Record<RecallSource, RecallChannel>,
): Promise<RoundResult> {
  const orch = new RecallOrchestrator(
    NAMES.map((n) => channels[n]),
    {
      budgetMs: BUDGET_MS,
    },
  );

  // 预热，避免 JIT / prepared statement / worker 首次 IPC 开销污染
  for (let i = 0; i < 10; i += 1) {
    const q = queries[i % queries.length];
    await orch.recall(q, NAMES, 8);
    for (const name of NAMES) {
      await channels[name].search(q, freshCtx());
    }
  }

  // 单通道延迟：直接计时，避免编排器内同步通道互相阻塞造成测量污染
  const channelTimes: Record<string, number[]> = {
    hot: [],
    trie: [],
    fts: [],
    vec: [],
  };
  for (const q of queries) {
    for (const name of NAMES) {
      const t0 = performance.now();
      await channels[name].search(q, freshCtx());
      channelTimes[name].push(performance.now() - t0);
    }
  }

  // 整体：编排器四通道 + 30ms 预算；同时采样主线程事件循环抖动
  const sampler = startLagSampler(15);
  const walls: number[] = [];
  let droppedChannels = 0;
  let under30 = 0;
  for (const q of queries) {
    const t0 = performance.now();
    const r = await orch.recall(q, NAMES, 8);
    walls.push(performance.now() - t0);
    droppedChannels += r.dropped.length;
    if (walls[walls.length - 1] <= BUDGET_MS) under30 += 1;
    // 让出一次宏任务，使 setInterval 采样有机会在两次查询之间触发
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const lags = sampler.stop();

  const channelLatency: Record<string, Stats> = {};
  for (const name of NAMES) channelLatency[name] = stats(channelTimes[name]);

  const result: RoundResult = {
    label,
    channelLatency,
    overall: stats(walls),
    lag: stats(lags),
    lagSamples: lags.length,
    under30,
    droppedChannels,
  };

  console.log(`\n[${label}]`);
  console.log(`docs=${DOC_COUNT} queries=${QUERY_COUNT} dim=${DIM} budget=${BUDGET_MS}ms`);
  for (const name of NAMES) {
    const s = channelLatency[name];
    console.log(`${name.padEnd(4)} p50=${fmt(s.p50)}ms p95=${fmt(s.p95)}ms max=${fmt(s.max)}ms`);
  }
  console.log(
    `overall p50=${fmt(result.overall.p50)}ms p95=${fmt(result.overall.p95)}ms max=${fmt(result.overall.max)}ms`,
  );
  console.log(
    `eventLoopLag p50=${fmt(result.lag.p50)}ms p95=${fmt(result.lag.p95)}ms max=${fmt(result.lag.max)}ms samples=${result.lagSamples}`,
  );
  console.log(`within30=${under30}/${QUERY_COUNT} droppedChannels=${droppedChannels}`);
  return result;
}

async function main(): Promise<void> {
  // ---- 第一轮：FTS / 向量在进程内同步跑 ----
  const hot = new HotIndex({ capacity: 512, now: () => 1_700_000_000_000 });
  hot.addDocuments(docs);
  const trie = new TrieIndex();
  trie.addDocuments(docs);
  const fts = new FtsIndex();
  fts.addDocuments(docs);
  const vec = new VectorChannel(embed);
  vec.addDocuments(docs);

  const inProcess = await runRound('in-process（FTS/向量在主线程）', {
    hot,
    trie,
    fts,
    vec,
  });
  fts.close();

  // ---- 第二轮：FTS / 向量挪到各自 worker ----
  const hotW = new HotIndex({ capacity: 512, now: () => 1_700_000_000_000 });
  hotW.addDocuments(docs);
  const trieW = new TrieIndex();
  trieW.addDocuments(docs);
  const ftsWorker = new FtsWorkerChannel();
  ftsWorker.addDocuments(docs);
  const vecWorker = new VectorWorkerChannel(embed);
  vecWorker.addDocuments(docs);

  const bootT0 = performance.now();
  await Promise.all([ftsWorker.ready(), vecWorker.ready()]);
  console.log(`\nworker 启动 + 重灌耗时 ${(performance.now() - bootT0).toFixed(2)}ms`);

  const workerRound = await runRound('worker（FTS/向量在 worker 线程）', {
    hot: hotW,
    trie: trieW,
    fts: ftsWorker,
    vec: vecWorker,
  });

  await Promise.all([ftsWorker.shutdown(), vecWorker.shutdown()]);

  // ---- 对比 ----
  console.log('\n[主线程事件循环延迟对比]');
  console.log(
    `in-process p95=${fmt(inProcess.lag.p95)}ms  worker p95=${fmt(workerRound.lag.p95)}ms  ` +
      `Δ=${fmt(inProcess.lag.p95 - workerRound.lag.p95)}ms`,
  );

  // ---- 第三轮：落盘持久化（关闭 → 重开，冷启动与 p95 对比）----
  const dir = mkdtempSync(join(tmpdir(), 'recall-bench-'));
  const dbPath = join(dir, 'index.db');
  let persistent = new PersistentIndex({ dbPath, embed });

  try {
    await persistent.ready();
    const storeDocs = docs.map((d) => ({
      id: d.id,
      url: d.url,
      title: d.title,
      body: d.body,
      visits: d.visits,
      lastVisit: d.lastVisitMs,
    }));

    const writeT0 = performance.now();
    await persistent.upsertDocuments(storeDocs);
    await persistent.flush();
    const writeMs = performance.now() - writeT0;
    const storeStats = await persistent.stats();
    console.log(
      `\n落盘写入 ${DOC_COUNT} 个 URL 耗时 ${writeMs.toFixed(2)}ms` +
        `（${((DOC_COUNT / writeMs) * 1000).toFixed(0)} 条/秒），` +
        `documents=${storeStats.documents} aliases=${storeStats.aliases} ` +
        `bytes=${storeStats.bytes} aliasBytes=${storeStats.aliasBytes}`,
    );

    const beforeRestart = await runRound('persistent（重启前）', {
      hot: hotW,
      trie: trieW,
      fts: persistent.fts,
      vec: persistent.vec,
    });

    await persistent.close();

    const coldT0 = performance.now();
    persistent = new PersistentIndex({ dbPath, embed });
    await persistent.ready();
    await persistent.fts.search(queries[0], freshCtx());
    const coldMs = performance.now() - coldT0;
    console.log(`\n冷启动（打开库到首个查询返回）${coldMs.toFixed(2)}ms（${DOC_COUNT} 条文档）`);

    const afterRestart = await runRound('persistent（重启后）', {
      hot: hotW,
      trie: trieW,
      fts: persistent.fts,
      vec: persistent.vec,
    });

    console.log('\n[落盘索引重启前后 p95 对比]');
    for (const name of NAMES) {
      const b = beforeRestart.channelLatency[name].p95;
      const a = afterRestart.channelLatency[name].p95;
      console.log(`${name.padEnd(4)} before=${fmt(b)}ms after=${fmt(a)}ms Δ=${fmt(a - b)}ms`);
    }
    console.log(
      `overall before=${fmt(beforeRestart.overall.p95)}ms after=${fmt(afterRestart.overall.p95)}ms ` +
        `Δ=${fmt(afterRestart.overall.p95 - beforeRestart.overall.p95)}ms`,
    );
    console.log(
      `within30 before=${beforeRestart.under30}/${QUERY_COUNT} after=${afterRestart.under30}/${QUERY_COUNT}`,
    );
    console.log(
      `按别名检索（fts 通道）p95：重启前=${fmt(beforeRestart.channelLatency.fts.p95)}ms ` +
        `重启后=${fmt(afterRestart.channelLatency.fts.p95)}ms`,
    );
  } finally {
    await persistent.close().catch(() => {});
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 临时目录清不掉不影响基准结果
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
