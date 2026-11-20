#!/usr/bin/env node
/**
 * 性能基线与噪声对照工具。
 *
 * 采集由运行中的浏览器完成（OMNIBOX_PERF=1），本脚本只负责读样本、算分布、
 * 判断改善是否超出噪声带 —— 不启动浏览器、不写业务数据。
 *
 * 用法：
 *   npm run perf:baseline                          汇总默认 userData/perf
 *   node scripts/perf-baseline.mjs --dir D --label baseline
 *   node scripts/perf-baseline.mjs --dir D --labels baseline,after
 *   node scripts/perf-baseline.mjs --compare DIR_A DIR_B
 *   node scripts/perf-baseline.mjs --dir D --reset   只删 nav.jsonl / frames.jsonl
 *
 * 判定：p50 与 p95 同时改善超过 2σ 且两组样本各 ≥10 才算 significant，
 * 否则一律输出「落在噪声带内」，避免针对单次波动调参。
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { compareNoise, parseJsonl, summarize } from '../electron/perf/stats.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

function defaultDir() {
  if (process.env.OMNIBOX_PERF_DIR) return process.env.OMNIBOX_PERF_DIR;
  if (process.platform === 'win32') {
    return join(
      process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
      'omnibox-queryparser',
      'perf',
    );
  }
  return join(homedir(), '.config', 'omnibox-queryparser', 'perf');
}

const RAW_DIR = arg('--dir', defaultDir());
/** 兼容两种写法：--dir 直接给 perf 目录，或给 userData（采集器会再建一层 perf/） */
function resolveDir(d) {
  const nested = join(d, 'perf');
  if (existsSync(join(nested, 'nav.jsonl')) || existsSync(join(nested, 'frames.jsonl')))
    return nested;
  return d;
}
const DIR = resolveDir(RAW_DIR);
const LABEL = arg('--label', '');
const LABELS = (arg('--labels', '') || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const JSON_OUT = argv.includes('--json');
const cmpIdx = argv.indexOf('--compare');

function load(dir, name) {
  const file = join(dir, name);
  if (!existsSync(file)) return [];
  try {
    return parseJsonl(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

function pick(rows, label) {
  return label ? rows.filter((r) => r.label === label) : rows;
}

const NAV_METRICS = ['wall', 'ttfb', 'load', 'resourceCount'];
const FRAME_METRICS = ['p95Frame', 'over50', 'longTasks', 'longTaskMs'];

function frameRows(rows) {
  return rows.map((r) => ({
    p95Frame: Number(r.p95) || 0,
    over50: Number(r.over50) || 0,
    longTasks: Number(r.longTasks) || 0,
    longTaskMs: Number(r.longTaskMs) || 0,
  }));
}

function statsOf(dir, label) {
  const nav = pick(load(dir, 'nav.jsonl'), label);
  const frames = frameRows(pick(load(dir, 'frames.jsonl'), label));
  const out = {
    label: label || 'all',
    navCount: nav.length,
    frameCount: frames.length,
    nav: {},
    frames: {},
  };
  for (const m of NAV_METRICS) out.nav[m] = summarize(nav.map((r) => Number(r[m]) || 0));
  for (const m of FRAME_METRICS) out.frames[m] = summarize(frames.map((r) => r[m]));
  return out;
}

function fmt(s) {
  if (!s.n) return '无样本';
  return `n=${s.n} p50=${s.p50.toFixed(1)} p95=${s.p95.toFixed(1)} σ=${s.sigma.toFixed(1)}`;
}

/** headless / 后台窗口的 rAF 会被限到 ~1Hz，这时的帧指标不能用来判断卡顿 */
function warnFrameThrottle(s) {
  if (s.frames.p95Frame.n && s.frames.p95Frame.p50 > 100) {
    console.log(
      '\n[perf] 提示：帧间隔中位数 >100ms，窗口疑似 headless 或被后台节流；' +
        '帧指标不可信，请在可见窗口下采集（导航指标不受影响）。',
    );
  }
}

function printGroup(title, a, b) {
  console.log(`\n## ${title}`);
  for (const m of NAV_METRICS) {
    const s = a.nav[m];
    let line = `  ${m.padEnd(15)} ${fmt(s)}`;
    if (b) {
      const c = compareNoise(s, b.nav[m]);
      line += `   →  ${fmt(b.nav[m])}   Δp50=${c.deltaP50.toFixed(1)} Δp95=${c.deltaP95.toFixed(1)}  ${c.significant ? '显著改善' : '噪声带内'}`;
    }
    console.log(line);
  }
  for (const m of FRAME_METRICS) {
    const s = a.frames[m];
    let line = `  ${m.padEnd(15)} ${fmt(s)}`;
    if (b) {
      const c = compareNoise(s, b.frames[m]);
      line += `   →  ${fmt(b.frames[m])}   Δp50=${c.deltaP50.toFixed(1)} Δp95=${c.deltaP95.toFixed(1)}  ${c.significant ? '显著改善' : '噪声带内'}`;
    }
    console.log(line);
  }
}

function topHosts(dir, label) {
  const rows = pick(load(dir, 'nav.jsonl'), label);
  const agg = new Map();
  for (const r of rows) {
    for (const h of r.hosts || []) {
      const e = agg.get(h.host) || { host: h.host, max: 0, sum: 0, n: 0 };
      e.max = Math.max(e.max, Number(h.max) || 0);
      e.sum += Number(h.max) || 0;
      e.n += 1;
      agg.set(h.host, e);
    }
  }
  return [...agg.values()].sort((x, y) => y.sum / y.n - x.sum / x.n).slice(0, 6);
}

if (argv.includes('--reset')) {
  for (const base of [RAW_DIR, join(RAW_DIR, 'perf')]) {
    for (const name of ['nav.jsonl', 'frames.jsonl']) {
      const f = join(base, name);
      if (existsSync(f)) rmSync(f, { force: true });
    }
  }
  console.log(`[perf] 已清空 ${RAW_DIR} 下的 nav.jsonl / frames.jsonl（其他文件未动）`);
  process.exit(0);
}

if (cmpIdx >= 0) {
  const rawA = argv[cmpIdx + 1];
  const rawB = argv[cmpIdx + 2];
  if (!rawA || !rawB) {
    console.error('[perf] --compare 需要两个目录：--compare DIR_A DIR_B（A=基线，B=优化后）');
    process.exit(1);
  }
  const a = resolveDir(rawA);
  const b = resolveDir(rawB);
  const sa = statsOf(a, LABEL);
  const sb = statsOf(b, LABEL);
  if (JSON_OUT) {
    console.log(JSON.stringify({ baseline: sa, candidate: sb }, null, 2));
  } else {
    console.log(`[perf] 基线 ${a} · 候选 ${b} · 标签 ${LABEL || '全部'}`);
    printGroup('导航与帧指标（基线 → 候选）', sa, sb);
    warnFrameThrottle(sa);
    console.log('\n  慢域名（基线，按平均最慢资源排序）：');
    for (const h of topHosts(a, LABEL)) {
      console.log(
        `    ${h.host.padEnd(36)} 平均最慢 ${(h.sum / h.n).toFixed(1)}ms · 出现 ${h.n} 次`,
      );
    }
    const significant = NAV_METRICS.concat(FRAME_METRICS).some(
      (m) => compareNoise(sa.nav[m] || sa.frames[m], sb.nav[m] || sb.frames[m]).significant,
    );
    console.log(
      `\n[perf] 结论：${significant ? '至少一项指标显著改善' : '改善落在噪声带内，不足以判定有效'}`,
    );
  }
  process.exit(0);
}

if (LABELS.length >= 2) {
  const a = statsOf(DIR, LABELS[0]);
  const b = statsOf(DIR, LABELS[1]);
  if (JSON_OUT) console.log(JSON.stringify({ [LABELS[0]]: a, [LABELS[1]]: b }, null, 2));
  else {
    console.log(`[perf] 同目录两组标签：${LABELS[0]} → ${LABELS[1]}（${DIR}）`);
    printGroup('导航与帧指标', a, b);
    warnFrameThrottle(a);
  }
  process.exit(0);
}

const s = statsOf(DIR, LABEL);
if (JSON_OUT) {
  console.log(JSON.stringify(s, null, 2));
} else {
  console.log(`[perf] 样本目录：${DIR} · 标签 ${LABEL || '全部'}`);
  console.log(`[perf] 导航样本 ${s.navCount} 条 · 帧采样 ${s.frameCount} 秒`);
  printGroup('导航与帧指标', s, null);
  warnFrameThrottle(s);
  console.log('\n  慢域名（按平均最慢资源排序）：');
  for (const h of topHosts(DIR, LABEL)) {
    console.log(`    ${h.host.padEnd(36)} 平均最慢 ${(h.sum / h.n).toFixed(1)}ms · 出现 ${h.n} 次`);
  }
  if (s.navCount < 10)
    console.log('\n[perf] 提示：导航样本 <10，尚不足以做噪声判定，建议多跑几轮。');
}
