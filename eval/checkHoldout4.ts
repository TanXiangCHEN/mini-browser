#!/usr/bin/env tsx
/**
 * 第四留出集门禁（npm run eval:holdout4:gate 的后半段）。
 *
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 的三态约定一致）。
 *
 * 两种模式：
 *   tsx eval/checkHoldout4.ts             # 回归：相对基线不许掉 + 绝对地板
 *   tsx eval/checkHoldout4.ts --targets   # 验收：额外要求深处档达标（P1 落地前必红）
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printGateRows } from './holdoutCli';
import { bucketStats, evaluateHoldout4Gate, evaluateHoldout4Targets } from './holdout4Gate';
import type { BaselineFile } from './gate';
import type { ReportLike } from './holdout2Gate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.holdout4.json');
const LATEST = join(ROOT, 'eval', 'latest.holdout4.json');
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
    console.log('[FAIL] 缺基线 eval/baseline.holdout4.json；先跑 npm run eval:holdout4:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.holdout4.json；先跑 npm run eval:holdout4');
    return 1;
  }

  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineFile;
  const latest = JSON.parse(readFileSync(LATEST, 'utf8')) as ReportLike & {
    bySubset?: Record<string, { n?: number; hits?: number; zeroResult?: number }>;
  };
  const { rows, failed } = TARGETS_MODE
    ? evaluateHoldout4Targets(baseline, latest)
    : evaluateHoldout4Gate(baseline, latest);

  printGateRows(
    TARGETS_MODE
      ? '第四留出集（深处专项 · 验收模式）'
      : '第四留出集（深处专项 · 回归模式）',
    rows,
  );

  // 分档明细：正例档的命中数就是它的 Recall@10，负例档看返空
  const detail = bucketStats(latest.bySubset, 'hold4DeepDetail');
  const only = bucketStats(latest.bySubset, 'hold4DeepOnly');
  const pair = bucketStats(latest.bySubset, 'hold4DeepPair');
  const miss = bucketStats(latest.bySubset, 'hold4NearMiss4');
  const pct = (a: number, b: number): string => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
  console.log('\n分档：');
  console.log(
    `  hold4DeepDetail   ${detail.hits}/${detail.n}  命中 ${pct(detail.hits, detail.n)}  返空 ${pct(detail.zero, detail.n)}`,
  );
  console.log(`  hold4DeepOnly     ${only.hits}/${only.n}  命中 ${pct(only.hits, only.n)}`);
  console.log(`  hold4DeepPair     ${pair.hits}/${pair.n}  命中 ${pct(pair.hits, pair.n)}`);
  console.log(
    `  hold4NearMiss4    ${miss.n} 条负例  ·  整卷误召回 ${(latest.metrics.falseRecallRate * 100).toFixed(1)}%`,
  );

  if (failed) {
    console.log('\n结论：存在越线项。');
    if (TARGETS_MODE) {
      console.log('验收模式下「深处档」未达标是预期内的——P1（逐块向量）还没落地。');
      console.log('改完之后必须整卷重跑，并且回归模式也要同时是绿的。');
    } else {
      console.log('先看「绝对 ·」那几行：相对基线可以重立，绝对地板不能。');
    }
    console.log('提醒：这份卷子只许判红/判绿。拿它调过参，就得再造 holdout5。');
    return 1;
  }
  console.log(
    TARGETS_MODE
      ? '\n结论：深处档达标，整卷与分语种都在界内。'
      : '\n结论：相对基线与绝对地板都在界内。',
  );
  return 0;
}

process.exitCode = main();
