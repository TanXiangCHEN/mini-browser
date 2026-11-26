#!/usr/bin/env tsx
/**
 * 第二留出集门禁（npm run eval:holdout2:gate 的后半段）。
 *
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 的三态约定一致）。
 * 缺模型时跳过而不是判红：干净 clone / CI 上没有模型，判红会训练人忽略红灯。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BaselineFile } from './gate';
import { evaluateHoldout2Gate, type ReportLike } from './holdout2Gate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.holdout2.json');
const LATEST = join(ROOT, 'eval', 'latest.holdout2.json');
const SKIP_EXIT = 78;

function defaultModelDir(): string {
  try {
    const registry = JSON.parse(readFileSync(join(ROOT, 'models.registry.json'), 'utf8')) as {
      default?: string;
    };
    if (registry.default) return join(ROOT, 'models', registry.default);
  } catch {
    /* 落到下面的兜底 */
  }
  return join(ROOT, 'models', 'bge-small-zh-v1.5');
}

const MODEL_DIR = process.env.OMNIBOX_MODEL_DIR || defaultModelDir();

function fmt(v: number, unit: 'ratio' | 'percent'): string {
  return unit === 'ratio' ? String(v) : `${(v * 100).toFixed(2)}%`;
}

function main(): number {
  if (!existsSync(MODEL_DIR)) {
    console.log(`[SKIP] 缺本地 embedding 模型（${MODEL_DIR}）；干净 clone / CI 上不跑留出集评估。`);
    return SKIP_EXIT;
  }
  if (!existsSync(BASELINE)) {
    console.log('[FAIL] 缺基线 eval/baseline.holdout2.json；先跑 npm run eval:holdout2:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.holdout2.json；先跑 npm run eval:holdout2');
    return 1;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineFile;
  const latest = JSON.parse(readFileSync(LATEST, 'utf8')) as ReportLike;
  const { rows, failed } = evaluateHoldout2Gate(baseline, latest);

  console.log('\n== 第二留出集（相对基线 + 绝对红线） ==');
  for (const row of rows) {
    console.log(
      `  [${row.ok ? 'PASS' : 'FAIL'}] ${row.label.padEnd(20)} ` +
        `${fmt(row.before, row.unit).padStart(8)} → ${fmt(row.after, row.unit).padStart(8)}  ` +
        `${row.changeText.padEnd(10)} · ${row.basis}`,
    );
  }

  if (failed) {
    console.log(
      '\n结论：存在越线项。先看「绝对 ·」那几行——相对基线可以重立，绝对红线不能。',
    );
    return 1;
  }
  console.log('\n结论：相对基线与绝对红线都在界内。');
  return 0;
}

process.exitCode = main();
