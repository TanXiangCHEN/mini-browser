#!/usr/bin/env tsx
/**
 * 硬例留出集门禁（npm run eval:hard:gate 的后半段）。
 *
 * 为什么单独一段、而不是复用 `--compare`：
 * `eval/gate.ts` 是相对阈值（劣化 > 2%），且 p95 用「同态 +5ms」判定；
 * 本机实测 p95 样本在 36.7–45.8ms 之间抖动，40.96 → 46 就会被判红，
 * 属于测量噪声而非回归。这里改为绝对红线 + 1.6× 延迟上限，
 * 并把「饱和保护」一起判定：留出集如果变得太好做，绿灯本身就该失效。
 *
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 的三态约定一致）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BaselineFile } from './gate';
import { evaluateHardGate } from './hardGate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.hard.json');
const LATEST = join(ROOT, 'eval', 'latest.hard.json');
/** 默认模型从登记表读：换模型只改 models.registry.json，不用满仓找路径 */
function defaultModelDir(): string {
  try {
    const registry = JSON.parse(readFileSync(join(ROOT, 'models.registry.json'), 'utf8')) as {
      default?: string;
    };
    if (registry.default) return join(ROOT, 'models', registry.default);
  } catch {
    /* 落到兜底 */
  }
  return join(ROOT, 'models', 'bge-small-zh-v1.5');
}

const MODEL_DIR = process.env.OMNIBOX_MODEL_DIR || defaultModelDir();

const SKIP_EXIT = 78;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function main(): number {
  if (!existsSync(MODEL_DIR)) {
    console.log(`[SKIP] 缺本地 embedding 模型（${MODEL_DIR}）；干净 clone / CI 上不跑硬例评估。`);
    return SKIP_EXIT;
  }
  if (!existsSync(BASELINE)) {
    console.log('[FAIL] 缺基线 eval/baseline.hard.json；先跑 npm run eval:hard:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.hard.json；先跑 npm run eval:hard');
    return 1;
  }

  const baseline = readJson<BaselineFile>(BASELINE);
  const latest = readJson<Parameters<typeof evaluateHardGate>[1]>(LATEST);
  const { rows, failed } = evaluateHardGate(baseline, latest);

  console.log('\n== 硬例留出集（绝对红线） ==');
  for (const row of rows) {
    const flag = row.ok ? 'PASS' : 'FAIL';
    const before =
      row.unit === 'percent'
        ? fmtPct(row.before)
        : row.unit === 'ms'
          ? `${row.before.toFixed(1)}ms`
          : String(row.before);
    const after =
      row.unit === 'percent'
        ? fmtPct(row.after)
        : row.unit === 'ms'
          ? `${row.after.toFixed(1)}ms`
          : String(row.after);
    console.log(
      `  [${flag}] ${row.label.padEnd(16, ' ')} ${before.padStart(8, ' ')} → ${after.padStart(8, ' ')}  ${row.changeText.padEnd(9, ' ')} · ${row.basis}`,
    );
  }

  if (failed) {
    console.log(
      '\n结论：存在越线项。硬例集只回答「有没有变差」，不回答「为什么」，' +
        '先看 hardSpanPair / hardNearMiss 两个变体再定位。',
    );
    return 1;
  }
  console.log('\n结论：全部在红线内。');
  return 0;
}

process.exitCode = main();
