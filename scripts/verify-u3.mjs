import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
function resolveAppRoot() {
  const explicit = process.env.MB_U3_APP;
  if (explicit) return path.resolve(explicit);
  const unpacked = path.join(REPO, 'release', 'win-unpacked', 'resources', 'app');
  if (fs.existsSync(path.join(unpacked, 'electron/perf/startup-budget.mjs'))) return unpacked;
  return REPO;
}
const APP = resolveAppRoot();
console.log(`[verify-u3] app root: ${APP}`);
const mod = (rel) => pathToFileURL(APP + '/' + rel).href;

const B = await import(mod('electron/perf/startup-budget.mjs'));

// 构造三段自洽的样本：toReady + toWindow + toFirstPaint === total
function row(total, seg = { toReady: 250, toWindow: 300 }, extra = {}) {
  const toFirstPaint = total - seg.toReady - seg.toWindow;
  return {
    total,
    toReady: seg.toReady,
    toWindow: seg.toWindow,
    toFirstPaint,
    ready: seg.toReady,
    window: seg.toReady + seg.toWindow,
    firstPaint: total,
    paintSource: 'raf',
    degraded: false,
    ...extra,
  };
}

// ---- 样本卫生 ----
test('cleanSamples: 丢弃 degraded 样本', () => {
  const rows = [row(2000), row(1800, undefined, { degraded: true })];
  const r = B.cleanSamples(rows);
  assert.equal(r.samples.length, 1);
  assert.equal(r.dropped.degraded, 1);
});

test('cleanSamples: 丢弃缺段/非有限值', () => {
  const rows = [row(2000), { total: 1800, toReady: 200 }, row(NaN)];
  const r = B.cleanSamples(rows);
  assert.equal(r.samples.length, 1);
  // 缺段与非有限值都归入 incomplete（同一卫生分支）
  assert.equal(r.dropped.incomplete, 2);
});

test('cleanSamples: 丢弃三段和与 total 偏差过大的脏样本', () => {
  const rows = [row(2000), { ...row(2000), toFirstPaint: 9000 }];
  const r = B.cleanSamples(rows);
  assert.equal(r.samples.length, 1);
  assert.equal(r.dropped.invalid, 1);
});

test('cleanSamples: includeDegraded 可保留 degraded', () => {
  const rows = [row(2000), row(1800, undefined, { degraded: true })];
  assert.equal(B.cleanSamples(rows, { includeDegraded: true }).samples.length, 2);
});

// ---- 红线判定三态 ----
test('checkBudget: 达目标 → PASS', () => {
  const rows = [1750, 1780, 1790, 1760, 1770].map((t) => row(t));
  assert.equal(B.checkBudget(rows).status, 'PASS');
});

test('checkBudget: 红线内未达目标 → PASS_WITHIN_REDLINE', () => {
  const rows = [1900, 1920, 1880, 1910, 1890].map((t) => row(t));
  assert.equal(B.checkBudget(rows).status, 'PASS_WITHIN_REDLINE');
});

test('checkBudget: 超 P50 红线 → FAIL', () => {
  const rows = [2100, 2080, 2120, 2090, 2110].map((t) => row(t));
  const r = B.checkBudget(rows);
  assert.equal(r.status, 'FAIL');
  assert.ok(r.notes.some((n) => n.includes('P50')));
});

test('checkBudget: 样本不足 → INCONCLUSIVE', () => {
  assert.equal(B.checkBudget([row(1500), row(1600)]).status, 'INCONCLUSIVE');
});

test('checkBudget: 全部 degraded 后无有效样本 → INCONCLUSIVE', () => {
  const rows = [1900, 2000, 2100, 2200, 2300].map((t) => row(t, undefined, { degraded: true }));
  assert.equal(B.checkBudget(rows).status, 'INCONCLUSIVE');
});

// ---- 三段分解 ----
test('analyzeSegments: 定位瓶颈段并计算占比', () => {
  // toFirstPaint 占大头（模拟 1497ms 主瓶颈）
  const rows = [2000, 2000, 2000, 2000].map((t) => row(t, { toReady: 200, toWindow: 300 }));
  const a = B.analyzeSegments(rows);
  assert.equal(a.bottleneck, 'toFirstPaint');
  assert.equal(a.segments.toFirstPaint.p50, 1500);
  assert.ok(Math.abs(a.segments.toFirstPaint.shareP50 - 0.75) < 0.001);
});

// ---- 前后对照 ----
test('compareRuns: 显著改善 → IMPROVED', () => {
  const base = [2050, 2060, 2040, 2055, 2045, 2050, 2060, 2040, 2055, 2045].map((t) => row(t));
  const after = [1750, 1760, 1740, 1755, 1745, 1750, 1760, 1740, 1755, 1745].map((t) => row(t));
  const r = B.compareRuns(base, after);
  assert.equal(r.status, 'IMPROVED');
  assert.ok(r.deltaP50 > 0);
});

test('compareRuns: 噪声带内 → INCONCLUSIVE', () => {
  const base = [2000, 2010, 1990, 2005, 1995, 2000, 2010, 1990, 2005, 1995].map((t) => row(t));
  const after = [1998, 2002, 1996, 2004, 1999, 2001, 1997, 2003, 2000, 1998].map((t) => row(t));
  assert.equal(B.compareRuns(base, after).status, 'INCONCLUSIVE');
});

test('compareRuns: 样本不足 → INCONCLUSIVE', () => {
  const base = [2050, 2040].map((t) => row(t));
  const after = [1750, 1740].map((t) => row(t));
  const r = B.compareRuns(base, after);
  assert.equal(r.status, 'INCONCLUSIVE');
  assert.match(r.reason, /样本不足/);
});

// ---- CLI 实跑（注入读取器，模拟 startup.jsonl）----
test('main: CLI 判定 + 报告输出', () => {
  const lines = [1750, 1780, 1770, 1760, 1790]
    .map((t) => row(t, { toReady: 210, toWindow: 290 }))
    .map((r) => JSON.stringify(r))
    .join('\n');
  let printed = '';
  const r = B.main(['--input', 'fake.jsonl'], {
    readFileSync: () => lines,
    print: (s) => (printed = s),
  });
  assert.equal(r.ok, true);
  assert.equal(r.budget.status, 'PASS');
  assert.match(printed, /启动性能预算报告/);
  assert.match(printed, /瓶颈=toFirstPaint/);
});

test('main: FAIL 时 ok=false（可供门禁 exit 码使用）', () => {
  const lines = [2150, 2180, 2160, 2170, 2190].map((t) => JSON.stringify(row(t))).join('\n');
  const r = B.main(['--input', 'fake.jsonl'], {
    readFileSync: () => lines,
    print: () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.budget.status, 'FAIL');
});

test('main: 无参数返回用法提示', () => {
  const r = B.main([], { readFileSync: () => '', print: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.error, /用法/);
});
