#!/usr/bin/env node
/**
 * S10 工作空间检索门禁（npm run eval:search:gate）。
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 三态约定一致）。
 * 刻意不进 verify:all --fast：与 S9 对话卷一样走夜测 / 手动门禁。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIP_EXIT = 78;
const pct = (v) => (v * 100).toFixed(2) + '%';

const required = [
  'report.json',
  'holdout.report.json',
  'holdout2.report.json',
  'legacy.report.json',
  'library-cases.jsonl',
  'library.report.json',
  'baseline.search.json',
  'thresholds.search.json',
];
for (const f of required) {
  if (!existsSync(join(HERE, f))) {
    console.log(`[SKIP] 缺 ${f}；先跑 npm run eval:search`);
    process.exit(SKIP_EXIT);
  }
}
const read = (f) => JSON.parse(readFileSync(join(HERE, f), 'utf8'));
const report = read('report.json');
if (process.argv.includes('--update-baseline')) {
  writeFileSync(join(HERE, 'baseline.search.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `[OK] 基线已写入 baseline.search.json（top-1 ${pct(report.metrics.top1Rate)}，` +
      `sha256 ${report.casesSha256.slice(0, 12)}…）`,
  );
  process.exit(0);
}
const holdout = read('holdout.report.json');
const holdout2 = read('holdout2.report.json');
const legacy = read('legacy.report.json');
const library = read('library.report.json');
const baseline = read('baseline.search.json');
const floors = read('thresholds.search.json').floors;

if (!floors || !report.metrics || !holdout.metrics || !holdout2.metrics) {
  console.log('[FAIL] 阈值或报告格式不对');
  process.exit(1);
}

const m = report.metrics;
const h = holdout.metrics;
const rows = [
  ['主卷 top-1', legacy.cases.top1Rate, m.top1Rate, floors.top1Rate, m.top1Rate >= floors.top1Rate],
  ['主卷 MRR', legacy.cases.mrr, m.mrr, floors.mrr, m.mrr >= floors.mrr],
  ['命中原因覆盖', 0, m.whyCoverage, floors.whyCoverage, m.whyCoverage >= floors.whyCoverage],
  ['空查询守卫', false, m.emptyGuard, true, m.emptyGuard === true],
  [
    '留出集 top-1',
    legacy.holdout.top1Rate,
    h.top1Rate,
    floors.holdoutTop1Rate,
    h.top1Rate >= floors.holdoutTop1Rate,
  ],
  ['留出集 MRR', legacy.holdout.mrr, h.mrr, floors.holdoutMrr, h.mrr >= floors.holdoutMrr],
  [
    '第二留出 top-1',
    legacy.holdout2.top1Rate,
    holdout2.metrics.top1Rate,
    floors.holdout2Top1Rate,
    holdout2.metrics.top1Rate >= floors.holdout2Top1Rate,
  ],
  [
    '第二留出 MRR',
    legacy.holdout2.mrr,
    holdout2.metrics.mrr,
    floors.holdout2Mrr,
    holdout2.metrics.mrr >= floors.holdout2Mrr,
  ],
  [
    '本地资料 top-1',
    0,
    library.metrics.top1Rate,
    floors.libraryTop1Rate,
    library.metrics.top1Rate >= floors.libraryTop1Rate,
  ],
  [
    '本地命中原因覆盖',
    0,
    library.metrics.whyCoverage,
    floors.libraryWhyCoverage,
    library.metrics.whyCoverage >= floors.libraryWhyCoverage,
  ],
  ['笔记显式开关', false, library.metrics.notesOptIn, true, library.metrics.notesOptIn === true],
];
const sameCases = report.casesSha256 === baseline.casesSha256;
rows.push([
  '主卷指纹',
  baseline.casesSha256.slice(0, 12),
  report.casesSha256.slice(0, 12),
  '一致',
  sameCases,
]);

console.log('\n== S10/S11 工作空间检索质量（旧算法 → 当前） ==');
for (const [label, before, after, floor, ok] of rows) {
  const fmt = (v) =>
    typeof v === 'boolean' ? (v ? 'OK' : 'FAIL') : typeof v === 'number' ? pct(v) : String(v);
  console.log(
    `  [${ok ? 'PASS' : 'FAIL'}] ${label.padEnd(12)} ${fmt(before).padStart(8)} → ${fmt(after).padStart(8)}  (下限 ${fmt(floor)})`,
  );
}
console.log(
  `  主卷 ${report.pass}/${report.total} · 留出集 ${holdout.pass}/${holdout.total}` +
    ` · 第二留出集 ${holdout2.pass}/${holdout2.total}` +
    ` · 本地资料 ${library.pass}/${library.total}` +
    ` · 缺口 ${
      [...holdout.rows, ...holdout2.rows]
        .filter((r) => !r.ok)
        .map((r) => r.id)
        .join(', ') || '无'
    }`,
);

const failed = rows.some((r) => !r[4]);
if (failed) {
  console.log('\n[FAIL] 检索门禁未达标；确认指标变化是有意的再更新基线。');
  process.exit(1);
}
console.log('\n[PASS] S10 工作空间检索门禁通过。');
