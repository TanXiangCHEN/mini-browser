#!/usr/bin/env tsx
/**
 * 第五留出集门禁（npm run eval:holdout5:gate 的后半段）。
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 的三态约定一致）。
 *
 * 两种模式：
 *   tsx eval/checkHoldout5.ts             # 回归：相对基线不许掉 + 绝对地板
 *   tsx eval/checkHoldout5.ts --targets   # 标定：锚点档要 ≥ 90% 且零结果 ≤ 10%
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printGateRows } from './holdoutCli';
import {
  bucketStats,
  evaluateHoldout5Gate,
  evaluateHoldout5Targets,
} from './holdout5Gate';
import type { BaselineFile } from './gate';
import type { ReportLike } from './holdout2Gate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.holdout5.json');
const LATEST = join(ROOT, 'eval', 'latest.holdout5.json');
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
const TARGETS_MODE = process.argv.includes('--targets');

function main(): number {
  if (!existsSync(MODEL_DIR)) {
    console.log(`[SKIP] 缺本地 embedding 模型（${MODEL_DIR}）；干净 clone / CI 上不跑留出集评估。`);
    return SKIP_EXIT;
  }
  if (!existsSync(BASELINE)) {
    console.log('[FAIL] 缺基线 eval/baseline.holdout5.json；先在 main 上跑 eval:holdout5:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.holdout5.json；先跑 npm run eval:holdout5');
    return 1;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineFile;
  const latest = JSON.parse(readFileSync(LATEST, 'utf8')) as ReportLike & {
    bySubset?: Record<string, { n?: number; hits?: number; zeroResult?: number }>;
  };
  const { rows, failed } = TARGETS_MODE
    ? evaluateHoldout5Targets(baseline, latest)
    : evaluateHoldout5Gate(baseline, latest);

  printGateRows(
    TARGETS_MODE ? '第五留出集（块覆盖标定 · 目标模式）' : '第五留出集（块覆盖标定 · 回归模式）',
    rows,
  );

  const anchor = bucketStats(latest.bySubset, 'hold5DeepAnchor');
  const recall = bucketStats(latest.bySubset, 'hold5DeepRecall');
  const pair = bucketStats(latest.bySubset, 'hold5DeepPair5');
  const miss = bucketStats(latest.bySubset, 'hold5NearMiss5');
  const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
  console.log('\n分档：');
  console.log(
    `  hold5DeepAnchor   ${anchor.hits}/${anchor.n}  命中 ${pct(anchor.hits, anchor.n)}  返空 ${pct(anchor.zero, anchor.n)}`,
  );
  console.log(`  hold5DeepRecall   ${recall.hits}/${recall.n}  命中 ${pct(recall.hits, recall.n)}`);
  console.log(`  hold5DeepPair5    ${pair.hits}/${pair.n}  命中 ${pct(pair.hits, pair.n)}`);
  console.log(
    `  hold5NearMiss5    ${miss.n} 条负例 ·  整卷误召回 ${(latest.metrics.falseRecallRate * 100).toFixed(1)}%`,
  );

  if (failed) {
    console.log('\n结论：存在越线项。');
    if (TARGETS_MODE) {
      console.log('标定模式下锚点档未达标，说明这块覆盖还不够；不要拿它去验收 holdout4。');
    } else {
      console.log('先看「绝对 ·」和「相对基线」那几行：块数改动把整卷打坏了。');
    }
    console.log('提醒：holdout5 是标定集，可以选点；选完必须回 hard#1 + holdout2 复核。');
    return 1;
  }
  console.log(
    TARGETS_MODE
      ? '\n结论：锚点档与整卷目标均达标，可以回 holdout4 做验收。'
      : '\n结论：相对基线与绝对地板都在界内。',
  );
  return 0;
}

process.exitCode = main();
