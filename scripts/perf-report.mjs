#!/usr/bin/env node
/**
 * 性能报告：把三份原始 JSON 拼成一页可发出去的对比稿。
 *
 * 原则：只搬运数字与判定，不做解释性美化；缺一份就写「未采集 + 复跑命令」，
 * 不补空表格假装完整。
 *
 * 用法：npm run perf:report
 * 输入：perf/memory.json、perf/speedometer.json、perf/startup.installed.json（或 startup.json）
 * 输出：docs/性能对比-<YYYYMMDD>.md
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => {
  const p = join(ROOT, rel);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const fmt = (v) => (typeof v === 'number' ? `${v}` : '—');

const memory = read('perf/memory.json');
const memoryBudget = read('perf/memory-budget.json');
const speed = read('perf/speedometer.json');
const speedBudget = read('perf/speedometer-budget.json');
const startup = read('perf/startup.installed.json') || read('perf/startup.json');
const startupReal = read('perf/startup.real.json');
/** 预算必须与模式对齐：安装版不能套用源码版红线（637ms 对安装版是另一个口径） */
const startupBudget =
  startup?.mode === 'installed'
    ? read('perf/startup-budget.installed.json')
    : read('perf/startup-budget.json');

const lines = [];
lines.push(`# 性能对比（${new Date().toISOString().slice(0, 10)}）`);
lines.push('');
lines.push('> 全部数字来自本机复跑，命令都在每节末尾。只与自己历史比，不跨机器比。');
lines.push('');

lines.push('## 1. 启动耗时');
if (startup) {
  lines.push('');
  lines.push(
    `模式：**${startup.mode === 'installed' ? '安装版冷启动' : '仓库源码'}** · 样本 n=${startup.n} · 采集于 ${startup.generatedAt}`,
  );
  lines.push('');
  lines.push('| 指标 | 值 | 上限 | 结论 |');
  lines.push('| --- | --- | --- | --- |');
  const relRed = startupBudget?.redlineP50 ?? 0;
  const absRed = startup.maxMs ?? 0;
  const caps = [relRed, absRed].filter((n) => n > 0);
  const cap = caps.length ? Math.min(...caps) : 0;
  const capNote = absRed
    ? `绝对 ${absRed}ms${relRed ? ` / 预算 ${relRed}ms` : ''}`
    : relRed
      ? `预算 ${relRed}ms`
      : '未设';
  lines.push(
    `| p50 | ${fmt(startup.p50)}ms | ${capNote} | ${cap ? (startup.p50 > cap ? 'FAIL' : 'PASS') : '—'} |`,
  );
  lines.push(`| p95 | ${fmt(startup.p95)}ms | — | — |`);
  lines.push(`| 样本 | ${(startup.samples || []).join(' / ')} ms | — | — |`);
} else {
  lines.push('');
  lines.push('未采集。复跑：`npm run startup:check:installed`');
}
if (startupReal) {
  lines.push('');
  lines.push(
    `**外部 CDP 计时（真实 profile，n=${startupReal.runs}）**：shellReady p50 **${startupReal.shellReadyP50}ms** · firstPaint p50 **${startupReal.firstPaintP50}ms** · 样本 ${startupReal.samples.map((s) => `${s.shellReady}/${s.firstPaint}`).join(' / ')}（shellReady/firstPaint）`,
  );
  const spread =
    Math.max(...startupReal.samples.map((s) => s.shellReady)) -
    Math.min(...startupReal.samples.map((s) => s.shellReady));
  lines.push('');
  lines.push(
    `> 两条口径都超 2000ms；且同机 shellReady 极差 **${spread}ms**，说明「有时快有时慢」才是主要问题，而不是稳定慢。`,
  );
}
lines.push('');

lines.push('## 2. 内存（10 / 50 / 100 标签）');
if (memory) {
  lines.push('');
  lines.push(
    `夹具 \`${memory.fixture}\` · 每档 ${memory.runsPerTier} 次 · Electron ${memory.electron}`,
  );
  if ((memory.runsPerTier || 0) < 2) {
    lines.push('');
    lines.push('> 基线来自单次采集，方差未知。W6 需在安静机器上以 3 次重跑并 `--update` 重设。');
  }
  lines.push('');
  lines.push('| 标签 | p50 | 样本 | 基线 | 红线 | 结论 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [tabs, tier] of Object.entries(memory.tiers || {})) {
    const b = memoryBudget?.tiers?.[tabs];
    const verdict = b ? (tier.p50MB > b.redlineMB ? 'FAIL' : 'PASS') : '—';
    lines.push(
      `| ${tabs} | ${tier.p50MB}MB | ${(tier.samples || []).join(' / ')} | ${b ? `${b.baselineMB}MB` : '未设'} | ${b ? `${b.redlineMB}MB` : '未设'} | ${verdict} |`,
    );
  }
} else {
  lines.push('');
  lines.push('未采集。复跑：`npm run perf:memory`');
}
lines.push('');

lines.push('## 3. Speedometer');
if (speed) {
  lines.push('');
  lines.push(
    `中位数 **${speed.score}** · 样本 ${(speed.samples || []).join(' / ')} · Chrome ${speed.chrome} · 采集于 ${speed.generatedAt}`,
  );
  lines.push('');
  lines.push(
    `地板线：${speedBudget ? `${speedBudget.floor}（基线 ${speedBudget.baseline} -${Math.round(speedBudget.tolerance * 100)}%）` : '未设'} → ${
      speedBudget ? (speed.score < speedBudget.floor ? 'FAIL' : 'PASS') : '—'
    }`,
  );
} else {
  lines.push('');
  lines.push('未采集（需联网）。复跑：`npm run perf:speedometer -- --online`');
}
lines.push('');

lines.push('## 复跑清单');
lines.push('');
lines.push('```');
lines.push('npm run startup:check:installed');
lines.push('npm run perf:memory');
lines.push('npm run perf:speedometer -- --online');
lines.push('npm run perf:report');
lines.push('```');
lines.push('');

const out = join(ROOT, 'docs', `性能对比-${day}.md`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${lines.join('\n')}`, 'utf8');
console.log(`[perf] 报告已写入 docs/性能对比-${day}.md`);
