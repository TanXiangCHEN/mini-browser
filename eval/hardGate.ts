/**
 * 硬例留出集的回归红线（纯逻辑，便于单测）。
 *
 * 与 `eval/gate.ts` 的分工：
 * - gate.ts 是**相对**阈值（劣化 > 2%），用于已经稳定、接近饱和的集合；
 * - 本文件是**绝对**阈值，用于 `queries.hard.jsonl` 这种基线在 0.42–0.77 的集合。
 *   相对 2% 在 0.75 上只对应 1.5pp，读起来不直观；直接写「掉 2 个百分点就红」
 *   更适合回答「换模型到底亏了多少」。
 *
 * 额外一条**元门禁**（饱和保护）：如果留出集变得太好做（Recall@10 ≥ 95%，
 * 或 hardSpanPair ≥ 90%），说明考题被改简单了，此时绿灯不再证明任何事，
 * 必须重做留出集——这是本项目「假绿比红更危险」原则的直接落地。
 */
import type { BaselineFile, Metrics } from './gate';

export interface HardGateRow {
  label: string;
  before: number;
  after: number;
  unit: 'ratio' | 'percent' | 'ms';
  changeText: string;
  basis: string;
  ok: boolean;
}

/** 绝对红线：任何一项越线即 FAIL */
export const HARD_LIMITS = {
  /** MRR / Recall@10 / Top-1 允许的绝对下降 */
  rankDropAbs: 0.02,
  /** 零结果率允许的绝对上升 */
  zeroResultRiseAbs: 0.03,
  /** 误召回率允许的绝对上升（负例集很小，1pp ≈ 0.5 条，按条数取整后仍可判定） */
  falseRecallRiseAbs: 0.01,
  /** p95 延迟允许的倍数（评估进程冷/热双峰实测可达 ±20%，再留余量） */
  latencyRatio: 1.6,
} as const;

/** 饱和保护：留出集必须仍然「难」 */
export const HARD_SATURATION = {
  recallAt10Max: 0.95,
  spanPairRecallMax: 0.9,
} as const;

interface ReportLike {
  metrics: Metrics;
  byVariant?: Record<string, { recallAt10?: number }>;
  dataset?: {
    corpus: { pages: number; sha256: string };
    queries: { count: number; sha256: string };
  };
}

function signedPct(value: number): string {
  const pct = value * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}pp`;
}

/**
 * 判定本次结果是否越过绝对红线。
 * 数据集指纹不一致时直接 FAIL：那说明基线对应的不是这份考卷，
 * 此时任何指标对比都没有意义（最容易出现「换了题还拿旧分数」的假绿）。
 */
export function evaluateHardGate(
  baseline: BaselineFile,
  latest: ReportLike,
): { rows: HardGateRow[]; failed: boolean } {
  const rows: HardGateRow[] = [];
  const base = baseline.metrics ?? {};

  const identityOk =
    baseline.dataset !== undefined &&
    latest.dataset !== undefined &&
    baseline.dataset.queries.sha256 === latest.dataset.queries.sha256 &&
    baseline.dataset.corpus.sha256 === latest.dataset.corpus.sha256;
  rows.push({
    label: '考题指纹',
    before: baseline.dataset?.queries.count ?? 0,
    after: latest.dataset?.queries.count ?? 0,
    unit: 'ratio',
    changeText: identityOk ? '一致' : '不一致',
    basis: '基线与此轮必须是同一份查询集与语料',
    ok: identityOk,
  });

  const lowerBetter = (label: string, before: number, after: number, dropAbs: number): void => {
    const ok = after >= before - dropAbs;
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis: `允许下降 ≤ ${(dropAbs * 100).toFixed(0)}pp`,
      ok,
    });
  };

  const higherBetter = (label: string, before: number, after: number, riseAbs: number): void => {
    const ok = after <= before + riseAbs;
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis: `允许上升 ≤ ${(riseAbs * 100).toFixed(0)}pp`,
      ok,
    });
  };

  lowerBetter('MRR', base.mrr ?? 0, latest.metrics.mrr, HARD_LIMITS.rankDropAbs);
  lowerBetter(
    'Recall@10',
    base.recallAt10 ?? 0,
    latest.metrics.recallAt10,
    HARD_LIMITS.rankDropAbs,
  );
  lowerBetter('Top-1', base.top1 ?? 0, latest.metrics.top1, HARD_LIMITS.rankDropAbs);
  higherBetter(
    '零结果率',
    base.zeroResultRate ?? 0,
    latest.metrics.zeroResultRate,
    HARD_LIMITS.zeroResultRiseAbs,
  );
  higherBetter(
    '误召回率',
    base.falseRecallRate ?? 0,
    latest.metrics.falseRecallRate,
    HARD_LIMITS.falseRecallRiseAbs,
  );

  const p95Before = base.p95LatencyMs ?? 0;
  const p95After = latest.metrics.p95LatencyMs;
  rows.push({
    label: 'p95 延迟',
    before: p95Before,
    after: p95After,
    unit: 'ms',
    changeText: `${p95After >= p95Before ? '+' : ''}${(p95After - p95Before).toFixed(1)}ms`,
    basis: `允许 ≤ ${HARD_LIMITS.latencyRatio}× 基线`,
    ok: p95Before <= 0 || p95After <= p95Before * HARD_LIMITS.latencyRatio,
  });

  // 饱和保护：单一指标被「修好」不是目的，保留区分度才是
  const recall = latest.metrics.recallAt10;
  rows.push({
    label: '区分度 · 整体 Recall@10',
    before: HARD_SATURATION.recallAt10Max,
    after: recall,
    unit: 'percent',
    changeText: recall <= HARD_SATURATION.recallAt10Max ? '仍然有缺口' : '已饱和',
    basis: `必须 < ${(HARD_SATURATION.recallAt10Max * 100).toFixed(0)}%，否则考卷失去区分度`,
    ok: recall <= HARD_SATURATION.recallAt10Max,
  });
  const spanRecall = latest.byVariant?.hardSpanPair?.recallAt10;
  if (typeof spanRecall === 'number') {
    rows.push({
      label: '区分度 · hardSpanPair',
      before: HARD_SATURATION.spanPairRecallMax,
      after: spanRecall,
      unit: 'percent',
      changeText: spanRecall <= HARD_SATURATION.spanPairRecallMax ? '仍然有缺口' : '已饱和',
      basis: `必须 < ${(HARD_SATURATION.spanPairRecallMax * 100).toFixed(0)}%`,
      ok: spanRecall <= HARD_SATURATION.spanPairRecallMax,
    });
  }

  return { rows, failed: rows.some((row) => !row.ok) };
}
