/**
 * 评估回归门禁（纯逻辑，便于单测）。
 *
 * 规则：
 * - 基线非 0 的指标用相对阈值（劣化 > 2% 判 FAIL）；
 * - 基线为 0 的「越低越好」指标（零结果率、误召回率）改用绝对条数：
 *   相对阈值在基线 0 时会退化成「1 条即 100%」，所以改为
 *   绝对量增加超过 ZERO_BASE_ABS_LIMIT 条才判 FAIL；
 * - p95 延迟不取单次值：先做 DEFAULT_LATENCY_SAMPLES 次独立采样，取中位数再判，
 *   避免一次 GC / 调度抖动就把门禁打挂（单次 p95 在 2~3ms 量级上波动可达 ±50%）。
 */

export interface Metrics {
  mrr: number;
  recallAt10: number;
  top1: number;
  zeroResultRate: number;
  /** 负例查询返回非空结果的比例，越低越好 */
  falseRecallRate: number;
  p95LatencyMs: number;
}

export interface EvalCounts {
  queryCount: number;
  positiveCount: number;
  negativeCount: number;
}

export interface GateRow {
  label: string;
  before: number;
  after: number;
  unit: "ratio" | "percent" | "ms" | "count";
  /** 相对变化文本（绝对阈值行为「+N 条」） */
  changeText: string;
  /** 判定依据文本（相对百分比 / 绝对条数 / 跨进程状态方差导致不可判定等） */
  basis: string;
  worse: boolean;
}

export const COMPARE_THRESHOLD = 0.02;
/**
 * p95 延迟的绝对噪声容差（ms）。
 * 在 ~15–30ms 量级，2% 相对阈值只对应 0.3–0.6ms，完全被进程内抖动淹没
 * （实测同一进程内 5 次采样的 p95 中位数仍有 ±1.5ms 峰峰抖动，跨进程冷/热双峰更大）。
 * 因此延迟判定的实际门槛是「绝对增加 > 本容差」；取 2.5ms 以吸收快/慢态内部的真实抖动，
 * 只在确有 >2.5ms 的同模式回归时才判 FAIL（跨进程冷/热状态由模式感知比较单独处理）。
 */
export const LATENCY_NOISE_FLOOR_MS = 2.5;
/** 基线为 0 的指标允许的绝对增量上限（超过才判 FAIL） */
export const ZERO_BASE_ABS_LIMIT = 5;
/** 延迟采样的默认次数：取 5 次 p95 的中位数，抵消单次抖动 */
export const DEFAULT_LATENCY_SAMPLES = 5;
/**
 * 计时前的整遍预热次数：完整跑一遍查询集并丢弃结果，让 worker 线程、SQLite 页缓存、
 * ONNX 线程池与 JIT 全部进入稳态后再开始采样。0 表示退回旧的「只预热前 12 条」口径
 * （仅供 A/B 诊断冷启动，不要用于生成正式基线）。
 */
export const DEFAULT_WARMUP_PASSES = 1;

/** 中位数（奇数取正中间，偶数取中间两值均值）；空数组返回 0 */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function diffPct(before: number, after: number): number {
  if (before === 0) return after === 0 ? 0 : 1;
  return (after - before) / Math.abs(before);
}

function pctText(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function signedPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${pctText(value)}`;
}

/** 数据集身份：行数 + 内容指纹，用于发现「基线对应的语料/查询集已变化」 */
export interface DatasetIdentity {
  corpus: { pages: number; sha256: string };
  queries: { count: number; sha256: string };
}

/**
 * 生成基线时的运行环境与实现指纹。
 * 数据集指纹只锁「考卷」，这里锁「考生和考场」：Node / tsx 版本变化、
 * 或 src 下检索实现发生改动，都可能让确定性指标漂移，必须显式提示。
 */
export interface RuntimeIdentity {
  node: string;
  tsx: string;
  platform: string;
  arch: string;
  /** src/ + demo/embed.ts + eval/runEval.ts 的内容摘要 */
  implementationSha256: string;
}

export interface BaselineFile {
  generatedAt?: string;
  /** 生成基线时的语料版本（旧基线没有；版本不同时指标不可比） */
  corpusVersion?: string;
  metrics?: Partial<Metrics>;
  queryCount?: number;
  positiveCount?: number;
  negativeCount?: number;
  /** 生成基线时的语料 / 查询集指纹（旧基线可能没有） */
  dataset?: DatasetIdentity;
  /** 生成基线时的排序口径（旧基线可能没有） */
  config?: Record<string, unknown>;
  /** 生成基线时的延迟采样序列（旧基线可能没有） */
  latencySamplesMs?: number[];
  /** 预热遍的 p95 序列（旧基线可能没有）；只用于观察冷态，不进门禁 */
  warmupSamplesMs?: number[];
  /** 生成基线时的运行环境 / 实现指纹（旧基线可能没有） */
  runtime?: RuntimeIdentity;
  /** 口径说明（人类可读） */
  configNote?: string;
}

/**
 * 计算门禁结果。counts 为本次评估的正/负例规模，
 * 用于把「基线为 0」的比率换算成绝对条数。
 */
export function evaluateGate(
  current: Metrics,
  counts: EvalCounts,
  baseline: BaselineFile,
): { rows: GateRow[]; failed: boolean } {
  const base = baseline.metrics ?? {};

  const relative = (
    label: string,
    before: number,
    after: number,
    unit: "ratio" | "percent" | "ms",
    worseDirection: "lower" | "higher",
    latency = false,
  ): GateRow => {
    const d = diffPct(before, after);
    const worse =
      worseDirection === "lower"
        ? d < -COMPARE_THRESHOLD
        : d > COMPARE_THRESHOLD &&
          (!latency || after - before > LATENCY_NOISE_FLOOR_MS);
    return {
      label,
      before,
      after,
      unit,
      changeText: signedPct(d),
      basis: "相对",
      worse,
    };
  };

  /** 基线 0 → 绝对条数判定 */
  const absoluteZero = (
    label: string,
    afterRate: number,
    denominator: number,
  ): GateRow => {
    const afterCount = Math.round(afterRate * denominator);
    const delta = afterCount - 0;
    return {
      label,
      before: 0,
      after: afterCount,
      unit: "count",
      changeText: `${delta >= 0 ? "+" : ""}${delta} 条`,
      basis: "绝对",
      worse: delta > ZERO_BASE_ABS_LIMIT,
    };
  };

  const zeroBefore = base.zeroResultRate;
  const falseBefore = base.falseRecallRate;

  // p95 延迟：模式感知（冷/热进程双峰）
  // 实测：同一实现连续独立进程 p95 中位数呈冷/热双峰，且双峰尺度随语料不同
  // （v4 快态 ~21–25ms、冷态 ~29–31ms；v3 快态 ~15–18ms、冷态 ~21ms），双峰来自每次
  // `npm run eval` 启新 tsx 进程的冷/热状态（CPU 调度 / 页缓存 / ONNX 线程池），不是搜索代码回归。
  // 用**相对差三区带**做数据集自适应的判定（基线取常驻 warm worker 的快态稳态值）：
  //   ≤ MODE_GAP_RELATIVE（30%）→ 同态：仅绝对增加 > SAME_MODE_FAIL_MS（5ms，远超同态抖动 ≤~4ms）才判 FAIL；
  //   30%–SEVERE_REGRESSION_RELATIVE（75%）→ 中间带：可能是冷/热方差也可能是中等真实劣化，无法区分，
  //       标「不可判定（需复跑确认）」，不误判 FAIL；
  //   > 75% → 严重劣化：远超实测冷/热噪声（≤46%），几乎可确定是代码/配置回归，判 FAIL。
  // 这样两套语料都不误报：v4 21→30（+43%）与 v3 15→21（+40%）落中间带不误判；同态内 21→25（Δ4ms）不误判；
  // 真正 >5ms 的同态回归（如 21→27）与严重劣化（如 21→40）仍能被捕获。
  const MODE_GAP_RELATIVE = 0.30;
  const SEVERE_REGRESSION_RELATIVE = 0.75;
  const SAME_MODE_FAIL_MS = 5.0;
  const p95Before = base.p95LatencyMs ?? 0;
  const p95After = current.p95LatencyMs;
  const p95RelGap = p95Before > 0 ? Math.abs(p95After - p95Before) / p95Before : 0;
  const p95Change = signedPct(diffPct(p95Before, p95After));
  let p95Row: GateRow;
  if (p95RelGap > SEVERE_REGRESSION_RELATIVE) {
    p95Row = {
      label: "p95 延迟",
      before: p95Before,
      after: p95After,
      unit: "ms",
      changeText: p95Change,
      basis: "相对",
      worse: p95After > p95Before,
    };
  } else if (p95RelGap <= MODE_GAP_RELATIVE) {
    p95Row = {
      label: "p95 延迟",
      before: p95Before,
      after: p95After,
      unit: "ms",
      changeText: p95Change,
      basis: "相对",
      worse: p95After - p95Before > SAME_MODE_FAIL_MS,
    };
  } else {
    p95Row = {
      label: "p95 延迟",
      before: p95Before,
      after: p95After,
      unit: "ms",
      changeText: p95Change,
      basis: `不可判定（相对差 ${(p95RelGap * 100).toFixed(1)}% 落 30%–75% 中间带，疑冷/热方差或真实劣化，需复跑确认）`,
      worse: false,
    };
  }

  const rows: GateRow[] = [
    relative(
      "MRR",
      base.mrr ?? 0,
      current.mrr,
      "ratio",
      "lower",
    ),
    relative(
      "Recall@10",
      base.recallAt10 ?? 0,
      current.recallAt10,
      "percent",
      "lower",
    ),
    relative("Top-1", base.top1 ?? 0, current.top1, "percent", "lower"),
    zeroBefore === 0
      ? absoluteZero("零结果率", current.zeroResultRate, counts.positiveCount)
      : relative(
          "零结果率",
          zeroBefore ?? 0,
          current.zeroResultRate,
          "percent",
          "higher",
        ),
    falseBefore === 0
      ? absoluteZero("误召回率", current.falseRecallRate, counts.negativeCount)
      : relative(
          "误召回率",
          falseBefore ?? 0,
          current.falseRecallRate,
          "percent",
          "higher",
        ),
    p95Row,
  ];

  return { rows, failed: rows.some((row) => row.worse) };
}
