#!/usr/bin/env tsx
/**
 * S6-1 学术指令路由评测门禁（npm run eval:scholar:gate）。
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 三态约定一致）。
 *
 * 与 holdout 系列不同：这是纯函数卷（零模型、零网络），任何环境都能跑，
 * 所以不返回 78，除非基线文件缺失（未初始化）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateScholarGate,
  QUERIES_PATH,
  runScholarEval,
  type ScholarReport,
} from './scholarGate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.scholar.json');
const THRESHOLDS = join(ROOT, 'eval', 'thresholds.scholar.json');
const SKIP_EXIT = 78;

const pct = (v: number): string => `${(v * 100).toFixed(2)}%`;

function main(): number {
  if (!existsSync(QUERIES_PATH)) {
    console.log(`[SKIP] 缺评测卷 ${QUERIES_PATH}`);
    return SKIP_EXIT;
  }
  const latest = runScholarEval();

  if (process.argv.includes('--update-baseline')) {
    writeFileSync(BASELINE, `${JSON.stringify(latest, null, 2)}\n`, 'utf8');
    console.log(
      `[OK] 基线已写入 eval/baseline.scholar.json（${latest.dataset.queries.count} 条，` +
        `sha256 ${latest.dataset.queries.sha256.slice(0, 12)}…）`,
    );
    return 0;
  }

  if (!existsSync(BASELINE)) {
    console.log('[SKIP] 缺基线 eval/baseline.scholar.json；先跑 npm run eval:scholar:rebuild');
    return SKIP_EXIT;
  }
  if (!existsSync(THRESHOLDS)) {
    console.log('[FAIL] 缺阈值 eval/thresholds.scholar.json（应与通用 holdout 阈值分离）');
    return 1;
  }
  const thresholds = JSON.parse(readFileSync(THRESHOLDS, 'utf8')) as {
    floors: Record<string, number>;
    note: string;
  };
  if (!thresholds.floors || !thresholds.note) {
    console.log('[FAIL] thresholds.scholar.json 缺 floors/note');
    return 1;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as ScholarReport;
  const { rows, failed } = evaluateScholarGate(baseline, latest);

  console.log('\n== S6-1 学术指令路由（纯函数卷 · 零模型） ==');
  for (const row of rows) {
    const after = row.unit === 'ratio' ? pct(row.after) : String(row.after);
    const before = row.unit === 'ratio' ? pct(row.before) : String(row.before);
    console.log(
      `  [${row.ok ? 'PASS' : 'FAIL'}] ${row.label.padEnd(12)} ${before.padStart(8)} → ${after.padStart(8)}  · ${row.basis}`,
    );
  }
  const subsets = Object.entries(latest.bySubset)
    .map(([k, v]) => `${k} ${v.pass}/${v.total}`)
    .join('  ');
  console.log(`\n  子集：${subsets}`);
  console.log(`  数据集 sha256：${latest.dataset.queries.sha256.slice(0, 16)}…`);

  if (latest.failures.length) {
    console.log('\n  失败明细：');
    for (const f of latest.failures.slice(0, 10)) {
      console.log(
        `    - ${f.id} ${JSON.stringify(f.query)} want=${JSON.stringify(f.want)} got=${JSON.stringify(f.got)} (${f.reason})`,
      );
    }
  }

  if (failed) {
    console.log(
      '\n结论：学术指令路由存在退化。先看失败明细；若确认是卷子设计变更，' +
        '先改 queries.scholar.jsonl 再 rebuild，不允许直接改基线洗绿。',
    );
    return 1;
  }
  console.log('\n结论：全部在绝对地板内，且相对基线无退化。');
  return 0;
}

process.exitCode = main();
