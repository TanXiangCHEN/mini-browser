/**
 * 第六留出集（queries.holdout6.jsonl，160 条）的门禁逻辑。
 *
 * ## 为什么只用 Top1 / MRR 做主指标
 * holdout6 是**短查询精确排序卷**：查询只有标题主语的 2~6 个实词，目标页几乎
 * 总能进前 10（Recall@10=100%），所以 Recall@10 在这份卷上**天然饱和**，
 * 不能当区分度指标。真实地址栏体验看的是**第一条对不对**（Top1）和
 * **目标排第几**（MRR）——这才是这份卷要守的东西。
 *
 * 有区分度的证据（当前 main 基线 2026-11-27）：
 *   Top1 99.2% · MRR 0.996 · ambiguous 档 Top1 97.9% · 误召回 12.5%
 * 歧义档（≥1 页部分命中）故意制造排序难度，是这卷最敏感的子集。
 *
 * 两道保险：
 * 1. 相对基线不退化（Top1 / MRR / 误召回 / 零结果）；
 * 2. 绝对地板不许破，避免「重立基线」把退化洗绿。
 */
import type { BaselineFile, Metrics } from './gate';

export interface Report6Like {
  metrics: Metrics;
  bySubset?: Record<
    string,
    { positives?: number; hits?: number; top1?: number; mrr?: number; zeroResult?: number }
  >;
  dataset?: { corpus: { sha256: string }; queries: { count: number; sha256: string } };
}

export const HOLDOUT6_FLOORS = {
  top1: 0.97,
  mrr: 0.97,
  zeroResultMax: 0.03,
  falseRecallMax: 0.16,
} as const;

/** 相对基线允许退化上限（单语种噪声下留 ~2pp） */
export const HOLDOUT6_RELATIVE = {
  top1DropAbs: 0.02,
  mrrDropAbs: 0.02,
  zeroRiseAbs: 0.02,
  falseRiseAbs: 0.02,
} as const;

export interface GateRow6 {
  label: string;
  before: number;
  after: number;
  unit: 'ratio' | 'percent';
  changeText: string;
  basis: string;
  ok: boolean;
}
const signedPct = (v: number): string => {
  const p = v * 100;
  return `${p >= 0 ? '+' : ''}${p.toFixed(2)}pp`;
};
function poolStats(bySubset: Report6Like['bySubset'], variant: string) {
  let n = 0,
    top1Sum = 0,
    mrrSum = 0;
  for (const [key, v] of Object.entries(bySubset ?? {})) {
    if (!key.startsWith(`${variant}.`)) continue;
    const positives = Number(v?.positives) || 0;
    if (!positives) continue;
    n += positives;
    top1Sum += (Number(v?.top1) || 0) * positives;
    mrrSum += (Number(v?.mrr) || 0) * positives;
  }
  return { n, top1: n ? top1Sum / n : 0, mrr: n ? mrrSum / n : 0 };
}

/** 判据：返回逐行结果与是否失败 */
export function evaluateHoldout6Gate(
  baseline: BaselineFile,
  latest: Report6Like,
): { rows: GateRow6[]; failed: boolean } {
  const rows: GateRow6[] = [];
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
    basis: '基线与本轮必须是同一份考题与同一份语料',
    ok: identityOk,
  });

  const lower = (label: string, before: number, after: number, drop: number, basis: string) =>
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis,
      ok: after >= before - drop,
    });
  const higher = (label: string, before: number, after: number, rise: number, basis: string) =>
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis,
      ok: after <= before + rise,
    });
  const floor = (label: string, after: number, min: number) =>
    rows.push({
      label,
      before: min,
      after,
      unit: 'percent',
      changeText: after >= min ? '在线上' : '破线',
      basis: `绝对红线 ≥ ${(min * 100).toFixed(0)}%`,
      ok: after >= min,
    });
  const ceiling = (label: string, after: number, max: number) =>
    rows.push({
      label,
      before: max,
      after,
      unit: 'percent',
      changeText: after <= max ? '在线内' : '越线',
      basis: `绝对上限 ≤ ${(max * 100).toFixed(0)}%`,
      ok: after <= max,
    });

  // 相对基线
  lower(
    'Top1 vs 基线',
    base.top1 ?? 0,
    latest.metrics.top1,
    HOLDOUT6_RELATIVE.top1DropAbs,
    '相对允许 ≤2pp',
  );
  lower(
    'MRR vs 基线',
    base.mrr ?? 0,
    latest.metrics.mrr,
    HOLDOUT6_RELATIVE.mrrDropAbs,
    '相对允许 ≤2pp',
  );
  higher(
    '零结果 vs 基线',
    base.zeroResultRate ?? 0,
    latest.metrics.zeroResultRate,
    HOLDOUT6_RELATIVE.zeroRiseAbs,
    '相对允许 ≤2pp',
  );
  higher(
    '误召回 vs 基线',
    base.falseRecallRate ?? 0,
    latest.metrics.falseRecallRate,
    HOLDOUT6_RELATIVE.falseRiseAbs,
    '相对允许 ≤2pp',
  );

  // 绝对地板
  floor('绝对 · Top1', latest.metrics.top1, HOLDOUT6_FLOORS.top1);
  floor('绝对 · MRR', latest.metrics.mrr, HOLDOUT6_FLOORS.mrr);
  ceiling('绝对 · 零结果上限', latest.metrics.zeroResultRate, HOLDOUT6_FLOORS.zeroResultMax);
  ceiling('绝对 · 误召回上限', latest.metrics.falseRecallRate, HOLDOUT6_FLOORS.falseRecallMax);

  // 歧义档专项：这卷最敏感的子集，单列出来防「大盘被简单档稀释」
  const amb = poolStats(latest.bySubset, 'hold6Ambiguous');
  const baseAmb = poolStats(
    (baseline as BaselineFile & { bySubset?: Report6Like['bySubset'] }).bySubset,
    'hold6Ambiguous',
  );
  rows.push({
    label: `歧义档 · Top1（n=${amb.n}）`,
    before: HOLDOUT6_FLOORS.top1,
    after: amb.top1,
    unit: 'percent',
    changeText: amb.top1 >= HOLDOUT6_FLOORS.top1 ? '在线上' : '破线',
    basis: `排序题真正敏感的子集，≥ ${(HOLDOUT6_FLOORS.top1 * 100).toFixed(0)}%`,
    ok: amb.n > 0 && amb.top1 >= HOLDOUT6_FLOORS.top1,
  });
  if (baseAmb.n > 0)
    lower(
      '歧义档 · Top1 vs 基线',
      baseAmb.top1,
      amb.top1,
      HOLDOUT6_RELATIVE.top1DropAbs,
      '相对允许 ≤2pp',
    );

  return { rows, failed: rows.some((r) => !r.ok) };
}
