#!/usr/bin/env tsx
/**
 * 第三留出集门禁（npm run eval:holdout3:gate 的后半段）。
 *
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 的三态约定一致）。
 *
 * 与 holdout2 的区别只有一句：这份卷子**没有参与过任何选点**。
 * 所以它的第一次测量才是「换模型值不值」的独立答案；之后它退化成回归门禁。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printGateRows } from './holdoutCli';
import { evaluateHoldout3Gate } from './holdout3Gate';
import type { BaselineFile } from './gate';
import type { ReportLike } from './holdout2Gate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.holdout3.json');
const LATEST = join(ROOT, 'eval', 'latest.holdout3.json');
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

function main(): number {
  if (!existsSync(MODEL_DIR)) {
    console.log(`[SKIP] 缺本地 embedding 模型（${MODEL_DIR}）；干净 clone / CI 上不跑留出集评估。`);
    return SKIP_EXIT;
  }
  if (!existsSync(BASELINE)) {
    console.log('[FAIL] 缺基线 eval/baseline.holdout3.json；先跑 npm run eval:holdout3:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.holdout3.json；先跑 npm run eval:holdout3');
    return 1;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineFile;
  const latest = JSON.parse(readFileSync(LATEST, 'utf8')) as ReportLike;
  const { rows, failed } = evaluateHoldout3Gate(baseline, latest);

  printGateRows('第三留出集（只验收 · 未参与选点）', rows);
  if (failed) {
    console.log('\n结论：存在越线项。先看「绝对 ·」那几行——相对基线可以重立，绝对红线不能。');
    console.log('提醒：这份卷子只许判红/判绿。拿它调过参，就得再造 holdout4。');
    return 1;
  }
  console.log('\n结论：相对基线与绝对红线都在界内。');
  return 0;
}

process.exitCode = main();
