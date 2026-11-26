/**
 * 第三留出集（queries.holdout3.jsonl，194 条）的门禁：
 * **只验收，不参与选点**。
 *
 * 为什么它比前两份更「干净」：hard#1 与 holdout2 都被用来选过分语种阈值
 * （holdout2 是主判据）。这一份从造出来到现在，没有参与过任何参数选择；
 * 它上面的数字是「换模型 + 分语种阈值」这套东西第一次见新卷子的成绩。
 *
 * 三条纪律：
 * 1. 只许判红/判绿。拿它调阈值或排序权重，它就和前两份一样「脏」了；
 * 2. 绝对红线按第一次测量值下留 3–6pp。改红线必须写清理由；
 * 3. 相对基线是「和自己上一次比」，不是「和 holdout2 比」——两份卷子难度不同，
 *    跨卷比数字没有意义。
 *
 * 第一次测量（2026-11-26，bge-small-zh-v1.5 + 分语种表 ko/en=0.72）：
 *   Recall@10 65.52%（95/145）· MRR 0.6483 · 零结果 26.90% · 误召回 14.29%（7/49）
 *   ko 72.22% · ru 66.67% · fr 72.22%
 *
 * 读法：这个数比 holdout2（69.48%）低 4pp，主要是「标题 + 远距正文」这一档
 * 天生难——那一档单独只有 56.5%、零结果 33.9%。引擎在「标题锚点 + 页尾细节」
 * 这类查询上确实会返回空，这是真实短板，不是判卷噪声。
 */
import type { BaselineFile } from './gate';
import { evaluateHoldoutGate, type GateRow, type ReportLike } from './holdout2Gate';

export const HOLDOUT3_FLOORS = {
  recallAt10: 0.62,
  mrr: 0.62,
  zeroResultMax: 0.31,
  falseRecallMax: 0.19,
  /** 每语种 15–18 条正例，1 条 ≈ 6pp；红线按「掉一条仍在线」留 */
  perLangRecall: { ko: 0.66, ru: 0.61, fr: 0.66 } as Record<string, number>,
  recallAt10Max: 0.95,
} as const;

/** 与 holdout2 同一套相对容差：卷子难度不同，但「抖动多大算退化」是一个标准 */
export const HOLDOUT3_RELATIVE = {
  rankDropAbs: 0.03,
  zeroRiseAbs: 0.04,
  falseRiseAbs: 0.03,
  perLangDropAbs: 0.06,
} as const;

export function evaluateHoldout3Gate(
  baseline: BaselineFile,
  latest: ReportLike,
): { rows: GateRow[]; failed: boolean } {
  return evaluateHoldoutGate(baseline, latest, {
    floors: HOLDOUT3_FLOORS,
    relative: HOLDOUT3_RELATIVE,
  });
}
