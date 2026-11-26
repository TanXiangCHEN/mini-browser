/**
 * 第二留出集（queries.holdout2.jsonl，202 条）的门禁逻辑。
 *
 * 与 hardGate 的分工：
 * - hard#1（166 条）偏中文，守整体召回 / 误召回；
 * - holdout2（202 条，语种更均衡）是**第二道门**：守 ko / ru / fr 这些回退语种。
 *
 * 口径：分语种阈值是在「hard#1 + holdout2」上一起选出来的，两者都已是标定集。
 * 这条门禁能拦住「换模型后变差」，但不能冒充「没见过的留出集」——
 * 真正的独立验证要等第三份留出集。
 *
 * 两道保险，缺一不可：
 * 1. **相对基线**不许掉（MRR / Recall@10 / 零结果 / 误召回 / 分语种召回）；
 * 2. **绝对红线**不许破——否则「把基线重立一遍」就能把任何退化洗绿。
 *    绝对线按换模型后的实测值下留余量，写在 HOLDOUT2_FLOORS 里，改它就要写理由。
 */
import type { BaselineFile, Metrics } from './gate';

export interface SubsetStatLike {
  positives?: number;
  hits?: number;
  recallAt10?: number;
  zeroResult?: number;
}

export interface ReportLike {
  metrics: Metrics;
  bySubset?: Record<string, SubsetStatLike>;
  dataset?: {
    corpus: { pages: number; sha256: string };
    queries: { count: number; sha256: string };
  };
}

/**
 * 绝对红线（换 bge-small-zh-v1.5 + 分语种阈值后的实测值）：
 *   整体 Recall@10 69.48% · MRR 0.6581 · 零结果 11.04% · 误召回 31.25%
 *   ko 69.57% · ru 80.00% · fr 68.18%
 * 各留约 3–5pp 余量：低于它说明「换模型这事白干了」，不是正常抖动。
 */
export const HOLDOUT2_FLOORS = {
  recallAt10: 0.66,
  mrr: 0.63,
  zeroResultMax: 0.16,
  falseRecallMax: 0.38,
  perLangRecall: { ko: 0.66, ru: 0.75, fr: 0.63 } as Record<string, number>,
  /** 饱和保护：留出集必须仍然难 */
  recallAt10Max: 0.95,
} as const;

/** 相对基线允许的退化（holdout2 比 hard 大，容差可以更紧） */
export const HOLDOUT2_RELATIVE = {
  rankDropAbs: 0.03,
  zeroRiseAbs: 0.04,
  falseRiseAbs: 0.03,
  perLangDropAbs: 0.05,
} as const;

export interface GateRow {
  label: string;
  before: number;
  after: number;
  unit: 'ratio' | 'percent';
  changeText: string;
  basis: string;
  ok: boolean;
}

/** 一套留出集的判据：绝对红线 + 相对基线容差 */
export interface HoldoutGateConfig {
  floors: {
    recallAt10: number;
    mrr: number;
    zeroResultMax: number;
    falseRecallMax: number;
    perLangRecall: Record<string, number>;
    recallAt10Max: number;
  };
  relative: {
    rankDropAbs: number;
    zeroRiseAbs: number;
    falseRiseAbs: number;
    perLangDropAbs: number;
  };
}

function signedPct(v: number): string {
  const p = v * 100;
  return `${p >= 0 ? '+' : ''}${p.toFixed(2)}pp`;
}

/** 同一语种的多个变体合并统计，避免单变体（n=3）把结论带偏 */
export function pooledByLang(
  bySubset: Record<string, SubsetStatLike> | undefined,
): Record<string, { positives: number; hits: number; recall: number }> {
  const acc: Record<string, { positives: number; hits: number }> = {};
  for (const [key, v] of Object.entries(bySubset ?? {})) {
    const lang = key.split('.').pop() ?? '';
    const positives = Number(v.positives) || 0;
    if (positives === 0 || lang === '') continue;
    acc[lang] ??= { positives: 0, hits: 0 };
    acc[lang].positives += positives;
    acc[lang].hits += Number(v.hits) || 0;
  }
  const out: Record<string, { positives: number; hits: number; recall: number }> = {};
  for (const [lang, v] of Object.entries(acc)) {
    out[lang] = { ...v, recall: v.hits / v.positives };
  }
  return out;
}

/** 通用留出集门禁：holdout2 / holdout3 共用同一套判定，只是红线与容差不同 */
export function evaluateHoldoutGate(
  baseline: BaselineFile,
  latest: ReportLike,
  cfg: HoldoutGateConfig,
): { rows: GateRow[]; failed: boolean } {
  const rows: GateRow[] = [];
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

  const lower = (label: string, before: number, after: number, dropAbs: number, basis: string) =>
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis,
      ok: after >= before - dropAbs,
    });
  const higher = (label: string, before: number, after: number, riseAbs: number, basis: string) =>
    rows.push({
      label,
      before,
      after,
      unit: 'percent',
      changeText: signedPct(after - before),
      basis,
      ok: after <= before + riseAbs,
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

  lower('MRR', base.mrr ?? 0, latest.metrics.mrr, cfg.relative.rankDropAbs, '相对基线允许 ≤3pp');
  lower(
    'Recall@10',
    base.recallAt10 ?? 0,
    latest.metrics.recallAt10,
    cfg.relative.rankDropAbs,
    '相对基线允许 ≤3pp',
  );
  higher(
    '零结果率',
    base.zeroResultRate ?? 0,
    latest.metrics.zeroResultRate,
    cfg.relative.zeroRiseAbs,
    '相对基线允许 ≤4pp',
  );
  higher(
    '误召回率',
    base.falseRecallRate ?? 0,
    latest.metrics.falseRecallRate,
    cfg.relative.falseRiseAbs,
    '相对基线允许 ≤3pp',
  );

  floor('绝对 · MRR', latest.metrics.mrr, cfg.floors.mrr);
  floor('绝对 · Recall@10', latest.metrics.recallAt10, cfg.floors.recallAt10);
  higher(
    '绝对 · 零结果上限',
    cfg.floors.zeroResultMax,
    latest.metrics.zeroResultRate,
    0,
    `不得超过 ${(cfg.floors.zeroResultMax * 100).toFixed(0)}%`,
  );
  higher(
    '绝对 · 误召回上限',
    cfg.floors.falseRecallMax,
    latest.metrics.falseRecallRate,
    0,
    `不得超过 ${(cfg.floors.falseRecallMax * 100).toFixed(0)}%`,
  );

  // 旧基线的类型里没有 bySubset（那是 runEval 额外写进 JSON 的字段），这里按可选字段读
  const baseSubsets = (baseline as BaselineFile & { bySubset?: Record<string, SubsetStatLike> })
    .bySubset;
  const baseLang = pooledByLang(baseSubsets);
  const nowLang = pooledByLang(latest.bySubset);
  for (const [lang, min] of Object.entries(cfg.floors.perLangRecall)) {
    const now = nowLang[lang];
    if (!now) {
      rows.push({
        label: `语种 · ${lang}`,
        before: min,
        after: 0,
        unit: 'percent',
        changeText: '缺数据',
        basis: '回退语种必须有正例结果',
        ok: false,
      });
      continue;
    }
    floor(`语种 · ${lang} Recall@10`, now.recall, min);
    const prev = baseLang[lang]?.recall;
    if (typeof prev === 'number') {
      lower(
        `语种 · ${lang} vs 基线`,
        prev,
        now.recall,
        cfg.relative.perLangDropAbs,
        `单语种允许 ≤${(cfg.relative.perLangDropAbs * 100).toFixed(0)}pp`,
      );
    }
  }

  rows.push({
    label: '区分度 · Recall@10',
    before: cfg.floors.recallAt10Max,
    after: latest.metrics.recallAt10,
    unit: 'percent',
    changeText: latest.metrics.recallAt10 <= cfg.floors.recallAt10Max ? '仍然有缺口' : '已饱和',
    basis: `必须 < ${(cfg.floors.recallAt10Max * 100).toFixed(0)}%`,
    ok: latest.metrics.recallAt10 < cfg.floors.recallAt10Max,
  });

  return { rows, failed: rows.some((r) => !r.ok) };
}

/** holdout2：语种均衡、样本更大，阈值就是在这上面选的 */
export function evaluateHoldout2Gate(
  baseline: BaselineFile,
  latest: ReportLike,
): { rows: GateRow[]; failed: boolean } {
  return evaluateHoldoutGate(baseline, latest, {
    floors: HOLDOUT2_FLOORS,
    relative: HOLDOUT2_RELATIVE,
  });
}
