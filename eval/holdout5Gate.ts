/**
 * 第五留出集（queries.holdout5.jsonl，183 条）的门禁逻辑。
 *
 * holdout5 是**标定集**：用来选「每篇挂多少个块向量」。它和 holdout4 的区别是
 * 页面更长（正文 ≥ 3000 字）、深处偏移 ≥ 2500 字、块参数 120 字，而且
 * **页面级不复用 holdout4 的目标页**。这样改块覆盖时，不会隔着 holdout5
 * 对 holdout4 的页面调参。
 *
 * 基线（2026-11-26，main 分支、P1 改动前）：
 *   整卷 Recall@10 87.50% · MRR 0.8717 · 零结果 9.87% · 误召回 19.35%
 *   hold5DeepAnchor 77.65% · 零结果 17.65%
 *   hold5DeepRecall / hold5DeepPair5 100%（字面通道已覆盖，作对照）
 *
 * 两种模式：
 * - 默认（回归）：相对基线不塌 + 绝对地板，防止改块数时把整卷打坏；
 * - `--targets`（标定目标）：深处锚点档要真的提上去，才值得回 holdout4 验收。
 */
import type { BaselineFile } from './gate';
import { evaluateHoldoutGate, type GateRow, type ReportLike } from './holdout2Gate';

export const HOLDOUT5_FLOORS = {
  recallAt10: 0.84,
  mrr: 0.84,
  zeroResultMax: 0.14,
  falseRecallMax: 0.26,
  /**
   * 只给正例 ≥ 12 条的语种设地板；ru / ja 各 9 条，单条就是 11pp，
   * 放进相对门禁会变成「掉一条就红」的噪声，所以只在大盘和分档里看。
   */
  perLangRecall: {
    zh: 0.9,
    en: 0.8,
    es: 0.68,
    fr: 0.78,
    pt: 0.76,
    de: 0.7,
    ko: 0.8,
  } as Record<string, number>,
  /** 饱和保护：标定集如果整体跑到 95% 以上，说明它已经量不出块覆盖差异 */
  recallAt10Max: 0.95,
} as const;

export const HOLDOUT5_RELATIVE = {
  rankDropAbs: 0.03,
  zeroRiseAbs: 0.04,
  falseRiseAbs: 0.03,
  /** n=12 的语种掉一条是 8.3pp；给到 9pp，掉两条才红 */
  perLangDropAbs: 0.09,
} as const;

/**
 * 标定目标：锚点档 ≥ 90% 且零结果 ≤ 10%，整卷 ≥ 90%，误召回不超过 23%。
 * 这不是 holdout4 的验收线（那条线是 85%），只是「块覆盖加大后有没有效果」
 * 的筛选线；真正验收仍回 holdout4。
 */
export const HOLDOUT5_TARGETS = {
  anchorRecallAt10: 0.9,
  anchorZeroResultMax: 0.1,
  recallAt10: 0.9,
  falseRecallMax: 0.23,
} as const;

interface SubsetStatLikeLoose {
  n?: number;
  hits?: number;
  zeroResult?: number;
}

export function bucketStats(
  bySubset: Record<string, SubsetStatLikeLoose> | undefined,
  variant: string,
): { n: number; hits: number; zero: number } {
  let n = 0;
  let hits = 0;
  let zero = 0;
  for (const [key, v] of Object.entries(bySubset ?? {})) {
    if (!key.startsWith(`${variant}.`)) continue;
    n += Number(v.n) || 0;
    hits += Number(v.hits) || 0;
    zero += Number(v.zeroResult) || 0;
  }
  return { n, hits, zero };
}

export function evaluateHoldout5Gate(
  baseline: BaselineFile,
  latest: ReportLike,
): { rows: GateRow[]; failed: boolean } {
  return evaluateHoldoutGate(baseline, latest, {
    floors: HOLDOUT5_FLOORS,
    relative: HOLDOUT5_RELATIVE,
  });
}

export function evaluateHoldout5Targets(
  baseline: BaselineFile,
  latest: ReportLike & { bySubset?: Record<string, SubsetStatLikeLoose> },
): { rows: GateRow[]; failed: boolean } {
  const base = evaluateHoldout5Gate(baseline, latest);
  const rows = [...base.rows];
  const anchor = bucketStats(latest.bySubset, 'hold5DeepAnchor');
  const anchorRecall = anchor.n > 0 ? anchor.hits / anchor.n : 0;
  const anchorZero = anchor.n > 0 ? anchor.zero / anchor.n : 1;

  rows.push({
    label: '锚点档 · Recall@10',
    before: HOLDOUT5_TARGETS.anchorRecallAt10,
    after: anchorRecall,
    unit: 'percent',
    changeText: anchorRecall >= HOLDOUT5_TARGETS.anchorRecallAt10 ? '达标' : '未达标',
    basis: `标定目标 ≥ ${(HOLDOUT5_TARGETS.anchorRecallAt10 * 100).toFixed(0)}%（改前 77.65%）`,
    ok: anchorRecall >= HOLDOUT5_TARGETS.anchorRecallAt10,
  });
  rows.push({
    label: '锚点档 · 零结果率',
    before: HOLDOUT5_TARGETS.anchorZeroResultMax,
    after: anchorZero,
    unit: 'percent',
    changeText: anchorZero <= HOLDOUT5_TARGETS.anchorZeroResultMax ? '达标' : '未达标',
    basis: `标定目标 ≤ ${(HOLDOUT5_TARGETS.anchorZeroResultMax * 100).toFixed(0)}%（改前 17.65%）`,
    ok: anchorZero <= HOLDOUT5_TARGETS.anchorZeroResultMax,
  });
  rows.push({
    label: '整卷 · Recall@10',
    before: HOLDOUT5_TARGETS.recallAt10,
    after: latest.metrics.recallAt10,
    unit: 'percent',
    changeText: latest.metrics.recallAt10 >= HOLDOUT5_TARGETS.recallAt10 ? '达标' : '未达标',
    basis: `标定目标 ≥ ${(HOLDOUT5_TARGETS.recallAt10 * 100).toFixed(0)}%（改前 87.50%）`,
    ok: latest.metrics.recallAt10 >= HOLDOUT5_TARGETS.recallAt10,
  });
  rows.push({
    label: '整卷 · 误召回率',
    before: HOLDOUT5_TARGETS.falseRecallMax,
    after: latest.metrics.falseRecallRate,
    unit: 'percent',
    changeText:
      latest.metrics.falseRecallRate <= HOLDOUT5_TARGETS.falseRecallMax ? '达标' : '未达标',
    basis: `标定目标 ≤ ${(HOLDOUT5_TARGETS.falseRecallMax * 100).toFixed(0)}%（改前 19.35%）`,
    ok: latest.metrics.falseRecallRate <= HOLDOUT5_TARGETS.falseRecallMax,
  });

  return { rows, failed: rows.some((r) => !r.ok) };
}
