#!/usr/bin/env node
/**
 * S9 对话行为门禁（npm run eval:chat:gate）。
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 三态约定一致）。
 *
 * 与 eval:scholar:gate 同构：cases.jsonl 是卷，report.json 是本次结果，
 * baseline.chat.json 是基线，thresholds.chat.json 是独立阈值。
 * 刻意不进 verify:all --fast：这是夜测卷，fast 门禁只跑源码级自检。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = join(HERE, 'cases.jsonl');
const REPORT = join(HERE, 'report.json');
const BASELINE = join(HERE, 'baseline.chat.json');
const THRESHOLDS = join(HERE, 'thresholds.chat.json');
const SKIP_EXIT = 78;
const pct = (v) => (v * 100).toFixed(2) + '%';

function main() {
  if (!existsSync(REPORT)) {
    console.log('[SKIP] 缺 eval/chat/report.json；先跑 npm run eval:chat');
    return SKIP_EXIT;
  }
  const report = JSON.parse(readFileSync(REPORT, 'utf8'));
  if (process.argv.includes('--update-baseline')) {
    writeFileSync(BASELINE, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(
      `[OK] 基线已写入 eval/chat/baseline.chat.json（${report.pass}/${report.total}，` +
        `sha256 ${report.casesSha256.slice(0, 12)}…）`,
    );
    return 0;
  }
  if (!existsSync(BASELINE)) {
    console.log('[SKIP] 缺基线 eval/chat/baseline.chat.json；先跑 npm run eval:chat:rebuild');
    return SKIP_EXIT;
  }
  if (!existsSync(THRESHOLDS)) {
    console.log('[FAIL] 缺阈值 eval/chat/thresholds.chat.json');
    return 1;
  }
  const floors = JSON.parse(readFileSync(THRESHOLDS, 'utf8')).floors;
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
  if (!floors || !baseline?.metrics) {
    console.log('[FAIL] 阈值或基线格式不对');
    return 1;
  }

  const passRate = report.total ? report.pass / report.total : 0;
  const accuracy = report.metrics.accuracy ?? 0;
  const duplicateRate = report.metrics.duplicateRate ?? 0;
  const budgetHitRate = report.metrics.budgetHitRate ?? 0;
  const drift = baseline.metrics.totalTokens
    ? (report.metrics.totalTokens - baseline.metrics.totalTokens) / baseline.metrics.totalTokens
    : 0;

  const rows = [
    ['场景全过', passRate, floors.passRate, passRate >= floors.passRate, 'ratio'],
    ['答案正确率', accuracy, floors.accuracy, accuracy >= floors.accuracy, 'ratio'],
    ['重复读取率', duplicateRate, floors.duplicateRateMax, duplicateRate <= floors.duplicateRateMax, 'ratio'],
    ['触顶率', budgetHitRate, floors.budgetHitRateMax, budgetHitRate <= floors.budgetHitRateMax, 'ratio'],
    ['token 漂移', drift, `±${pct(floors.tokenDriftMax)}`, drift <= floors.tokenDriftMax && drift >= floors.tokenDriftMin, 'drift'],
  ];
  const sameCases = report.casesSha256 === baseline.casesSha256;
  rows.push(['卷指纹', report.casesSha256.slice(0, 12), baseline.casesSha256.slice(0, 12), sameCases, 'text']);

  console.log(`\n== S9 对话行为回归（${report.total} 场景 · 零模型） ==`);
  for (const [label, after, before, ok, unit] of rows) {
    const fmt = (v) =>
      typeof v === 'string' ? v : unit === 'ratio' || unit === 'drift' ? pct(v) : String(v);
    console.log(
      `  [${ok ? 'PASS' : 'FAIL'}] ${label.padEnd(12)} ${fmt(before).padStart(10)} → ${fmt(after).padStart(10)}`,
    );
  }
  for (const [group, v] of Object.entries(report.byGroup || {})) {
    console.log(`    ${group.padEnd(12)} ${v.pass}/${v.total}`);
  }

  const failed = rows.some((r) => !r[3]);
  if (failed) {
    for (const r of (report.rows || []).filter((x) => !x.ok).slice(0, 10)) {
      console.log(`    - ${r.id}: ${(r.failures || []).join(' | ')}`);
    }
    console.log('\n[FAIL] 对话行为门禁未达标；用 npm run eval:chat:rebuild 更新基线前先确认行为变化是有意的。');
    return 1;
  }
  console.log('\n[PASS] S9 对话行为门禁通过。');
  return 0;
}

process.exitCode = main();
