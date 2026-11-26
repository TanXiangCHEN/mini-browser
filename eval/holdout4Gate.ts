/**
 * 第四留出集（queries.holdout4.jsonl，238 条）的门禁逻辑。
 *
 * 与前三份的分工：
 * - hard#1 / holdout2 是标定集（选过阈值）；
 * - holdout3 是「换模型」的独立验收卷；
 * - holdout4 是**「正文深处细节」专项卷**，专门给 P1（标题单独成块 / 正文逐块挂向量）
 *   做改动前后的对照。它的每一档都指向同一个失效机制：
 *   查询词落在正文 1000 字之后，而当前文档向量只看得到 title + 前 1000 字里的 128 token。
 *
 * ## 两种模式（这是与前三份最大的不同）
 * - **默认（回归）**：相对基线不许掉 + 绝对地板。地板按第一次测量值下留 3–5pp，
 *   所以改动前是绿的，改动后也得是绿的——它防的是「修 A 打坏 B」；
 * - **`--targets`（验收）**：额外断言深处档的目标线（Recall@10 ≥ 85%、零结果 ≤ 12%）。
 *   这个模式在改动前**必然红**，红基线就是它存在的意义；P1 落地后才允许它变绿。
 *
 * 两种模式下都不许拿这份卷子调块长、调阈值、调排序权重——
 * 一旦调过，它就脏了，得再造 holdout5。
 *
 * 第一次测量（2026-11-26，bge-small-zh-v1.5 + 分语种表 ko/en=0.72，P1 改动之前）：
 *   整体 Recall@10 77.20%（149/193）· MRR 0.7569 · 零结果 18.65% · 误召回 28.89%（13/45）
 *   hold4DeepDetail 59.63%（65/109）· 零结果 33.03%（36/109）· MRR 0.5696
 *   hold4DeepOnly   100.00%（47/47）—— 字面通道已覆盖，作对照
 *   hold4DeepPair   100.00%（37/37）—— 跨块字面通道已覆盖，作对照
 *   分语种（只算正例）：fr 95.24（20/21）· es 85.00（17/20）· en 84.00（21/25）·
 *           zh 81.48（22/27）· ko 76.19（16/21）· ja 75.00（12/16）·
 *           de 71.43（15/21）· pt 61.90（13/21）· ru 61.90（13/21）
 */
import type { BaselineFile } from './gate';
import { evaluateHoldoutGate, type GateRow, type ReportLike } from './holdout2Gate';

export const HOLDOUT4_FLOORS = {
  recallAt10: 0.73,
  mrr: 0.72,
  zeroResultMax: 0.23,
  falseRecallMax: 0.34,
  /** 每语种 16–27 条正例，1 条 ≈ 4–6pp；地板按实测值下留 6pp（等于「最多漏一条」） */
  perLangRecall: {
    zh: 0.75,
    en: 0.78,
    de: 0.65,
    pt: 0.55,
    ko: 0.7,
    ru: 0.55,
    fr: 0.89,
    es: 0.79,
    ja: 0.69,
  } as Record<string, number>,
  /** 饱和保护：这份卷子整体必须仍然难 */
  recallAt10Max: 0.95,
} as const;

/** 与 holdout2 / holdout3 同一套相对容差：卷子难度不同，「抖动多大算退化」是一个标准 */
export const HOLDOUT4_RELATIVE = {
  rankDropAbs: 0.03,
  zeroRiseAbs: 0.04,
  falseRiseAbs: 0.03,
  perLangDropAbs: 0.06,
} as const;

/**
 * P1 的验收目标（`--targets` 模式）。
 * 深处档现在是 59.63% / 零结果 33.03%；逐块向量要把「深处细节」捞回来，
 * 目标定在 85% 召回、返空不超过 12%——低于这个数说明路走得不值。
 */
export const HOLDOUT4_TARGETS = {
  deepRecallAt10: 0.85,
  deepZeroResultMax: 0.12,
  recallAt10: 0.88,
} as const;

interface SubsetStatLikeLoose {
  n?: number;
  hits?: number;
  zeroResult?: number;
}

/** 把某一档散在各语种下的 subset 合成一行（n / 命中 / 返空） */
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

export function evaluateHoldout4Gate(
  baseline: BaselineFile,
  latest: ReportLike,
): { rows: GateRow[]; failed: boolean } {
  return evaluateHoldoutGate(baseline, latest, {
    floors: HOLDOUT4_FLOORS,
    relative: HOLDOUT4_RELATIVE,
  });
}

/** 验收模式：在回归门禁之上，追加「深处档必须真的被修好」的目标行 */
export function evaluateHoldout4Targets(
  baseline: BaselineFile,
  latest: ReportLike & { bySubset?: Record<string, SubsetStatLikeLoose> },
): { rows: GateRow[]; failed: boolean } {
  const base = evaluateHoldout4Gate(baseline, latest);
  const rows = [...base.rows];
  const deep = bucketStats(latest.bySubset, 'hold4DeepDetail');
  const deepRecall = deep.n > 0 ? deep.hits / deep.n : 0;
  const deepZero = deep.n > 0 ? deep.zero / deep.n : 1;

  rows.push({
    label: '深处档 · Recall@10',
    before: HOLDOUT4_TARGETS.deepRecallAt10,
    after: deepRecall,
    unit: 'percent',
    changeText: deepRecall >= HOLDOUT4_TARGETS.deepRecallAt10 ? '达标' : '未达标',
    basis: `P1 目标 ≥ ${(HOLDOUT4_TARGETS.deepRecallAt10 * 100).toFixed(0)}%（改动前 59.63%）`,
    ok: deepRecall >= HOLDOUT4_TARGETS.deepRecallAt10,
  });
  rows.push({
    label: '深处档 · 返空率',
    before: HOLDOUT4_TARGETS.deepZeroResultMax,
    after: deepZero,
    unit: 'percent',
    changeText: deepZero <= HOLDOUT4_TARGETS.deepZeroResultMax ? '达标' : '未达标',
    basis: `P1 目标 ≤ ${(HOLDOUT4_TARGETS.deepZeroResultMax * 100).toFixed(0)}%（改动前 33.03%）`,
    ok: deepZero <= HOLDOUT4_TARGETS.deepZeroResultMax,
  });
  rows.push({
    label: '整卷 · Recall@10',
    before: HOLDOUT4_TARGETS.recallAt10,
    after: latest.metrics.recallAt10,
    unit: 'percent',
    changeText: latest.metrics.recallAt10 >= HOLDOUT4_TARGETS.recallAt10 ? '达标' : '未达标',
    basis: `P1 目标 ≥ ${(HOLDOUT4_TARGETS.recallAt10 * 100).toFixed(0)}%（改动前 77.20%）`,
    ok: latest.metrics.recallAt10 >= HOLDOUT4_TARGETS.recallAt10,
  });

  return { rows, failed: rows.some((r) => !r.ok) };
}
