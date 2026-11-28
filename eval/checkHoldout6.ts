#!/usr/bin/env tsx
/**
 * 第六留出集门禁（npm run eval:holdout6:gate 的后半段）。
 * 退出码：0 通过 / 1 失败 / 78 缺前提跳过（与 verify:all 三态约定一致）。
 *
 * 口径说明：这卷是短查询精确排序卷，Recall@10 天然饱和（目标总能进前 10），
 * 所以门禁用 Top1 / MRR / 误召回，不用 Recall@10 的区分度断言。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printGateRows } from './holdoutCli';
import { evaluateHoldout6Gate, type Report6Like } from './holdout6Gate';
import type { BaselineFile } from './gate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'eval', 'baseline.holdout6.json');
const LATEST = join(ROOT, 'eval', 'latest.holdout6.json');
const SKIP_EXIT = 78;

function defaultModelDir(): string {
  try {
    const registry = JSON.parse(readFileSync(join(ROOT, 'models.registry.json'), 'utf8')) as {
      default?: string;
    };
    if (registry.default) return join(ROOT, 'models', registry.default);
  } catch {
    /* 兜底 */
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
    console.log('[FAIL] 缺基线 eval/baseline.holdout6.json；先在 main 上跑 eval:holdout6:rebuild');
    return 1;
  }
  if (!existsSync(LATEST)) {
    console.log('[FAIL] 缺本次结果 eval/latest.holdout6.json；先跑 npm run eval:holdout6');
    return 1;
  }
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as BaselineFile;
  const latest = JSON.parse(readFileSync(LATEST, 'utf8')) as Report6Like;
  const { rows, failed } = evaluateHoldout6Gate(baseline, latest);
  printGateRows('第六留出集（短查询精确排序）', rows);

  console.log(
    '\n口径：Recall@10 在这卷天然饱和（短查询目标总能进前 10），故只用 Top1 / MRR / 误召回判读。',
  );
  console.log(
    `  Top1 ${(latest.metrics.top1 * 100).toFixed(2)}% · MRR ${latest.metrics.mrr.toFixed(4)} · 误召回 ${(latest.metrics.falseRecallRate * 100).toFixed(2)}%`,
  );

  if (failed) {
    console.log('\n结论：存在越线项。先看「绝对 ·」与「相对基线」那几行。');
    console.log('提醒：holdout6 是独立验收集，不参与选点；掉分说明短查询排序被改坏了。');
    return 1;
  }
  console.log('\n结论：短查询精确排序相对基线与绝对地板都在界内。');
  return 0;
}

process.exitCode = main();
