import { describe, expect, it } from "vitest";
import {
  DEFAULT_LATENCY_SAMPLES,
  evaluateGate,
  median,
  type EvalCounts,
  type Metrics,
} from "../eval/gate";

const counts: EvalCounts = {
  queryCount: 1050,
  positiveCount: 1000,
  negativeCount: 50,
};

function metrics(zeroResultRate: number, falseRecallRate: number): Metrics {
  return {
    mrr: 0.7219,
    recallAt10: 0.913,
    top1: 0.58,
    zeroResultRate,
    falseRecallRate,
    p95LatencyMs: 2.46,
  };
}

describe("评估门禁", () => {
  it("基线为 0 的指标按绝对条数判定：2/1000 不失败，60/1000 失败", () => {
    const zeroBase = {
      metrics: {
        mrr: 0.7047,
        recallAt10: 0.913,
        top1: 0.573,
        zeroResultRate: 0,
        falseRecallRate: 0,
        p95LatencyMs: 2.25,
      },
      queryCount: 1050,
      positiveCount: 1000,
      negativeCount: 50,
    };
    const wideCounts: EvalCounts = {
      queryCount: 2000,
      positiveCount: 1000,
      negativeCount: 1000,
    };
    const baseWithWideNegatives = { ...zeroBase, negativeCount: 1000 };

    const two = evaluateGate(metrics(2 / 1000, 2 / 1000), wideCounts, baseWithWideNegatives);
    expect(two.failed).toBe(false);
    expect(two.rows.filter((r) => r.basis === "绝对").map((r) => r.after)).toEqual([2, 2]);

    const sixty = evaluateGate(metrics(60 / 1000, 60 / 1000), wideCounts, baseWithWideNegatives);
    expect(sixty.failed).toBe(true);
    expect(sixty.rows.filter((r) => r.basis === "绝对" && r.worse).map((r) => r.after)).toEqual([
      60, 60,
    ]);
  });

  it("基线非 0 的指标仍用相对阈值", () => {
    const nonzeroBase = {
      metrics: {
        mrr: 0.7047,
        recallAt10: 0.913,
        top1: 0.573,
        zeroResultRate: 0.02,
        falseRecallRate: 0.06,
        p95LatencyMs: 2.25,
      },
      queryCount: counts.queryCount,
      positiveCount: counts.positiveCount,
      negativeCount: counts.negativeCount,
    };
    // 零结果 20 -> 21 条（+5%），超过 2% 相对阈值 → FAIL
    const slightlyWorse = evaluateGate(metrics(0.021, 0.06), counts, nonzeroBase);
    expect(slightlyWorse.failed).toBe(true);
    expect(slightlyWorse.rows.find((r) => r.label === "零结果率")?.basis).toBe("相对");

    // 20 -> 20.1 条（+0.5%），未超过相对阈值，也不触发绝对条数规则
    const stable = evaluateGate(metrics(0.0201, 0.0606), counts, nonzeroBase);
    expect(stable.failed).toBe(false);
    expect(stable.rows.every((r) => r.basis === "相对")).toBe(true);
  });
});

describe("延迟门禁：多次采样取中位数", () => {
  const latencyBase = {
    metrics: {
      mrr: 0.7219,
      recallAt10: 0.913,
      top1: 0.58,
      zeroResultRate: 0,
      falseRecallRate: 0,
      p95LatencyMs: 2.4,
    },
    queryCount: counts.queryCount,
    positiveCount: counts.positiveCount,
    negativeCount: counts.negativeCount,
  };

  const withP95 = (p95LatencyMs: number): Metrics => ({
    ...metrics(0, 0),
    p95LatencyMs,
  });

  it("默认 5 次采样，中位数抵消单次离群高值", () => {
    const samples = [2.41, 2.44, 6.2, 2.43, 2.42];
    expect(DEFAULT_LATENCY_SAMPLES).toBe(5);
    expect(median(samples)).toBeCloseTo(2.43, 6);

    // 中位数 2.43ms：相对 +1.25%、绝对 +0.03ms → 不判 FAIL
    const aggregated = evaluateGate(withP95(median(samples)), counts, latencyBase);
    expect(aggregated.failed).toBe(false);
    expect(
      aggregated.rows.find((r) => r.label === "p95 延迟")?.worse,
    ).toBe(false);

    // 同一组数据若拿单次最高值（6.2ms）拍板则误报，证明聚合方式确实起作用
    const singlePeak = evaluateGate(withP95(6.2), counts, latencyBase);
    expect(singlePeak.failed).toBe(true);
    expect(
      singlePeak.rows.find((r) => r.label === "p95 延迟")?.worse,
    ).toBe(true);
  });

  it("真实劣化序列（中位数整体抬高 >2% 且 >1ms）仍 FAIL", () => {
    const samples = [5.0, 5.2, 5.1, 5.3, 5.15];
    const degraded = evaluateGate(
      withP95(median(samples)),
      counts,
      latencyBase,
    );
    expect(degraded.failed).toBe(true);
    expect(degraded.rows.find((r) => r.label === "p95 延迟")?.worse).toBe(true);
  });

  it("同一采样序列重复计算得到相同判定（可复现）", () => {
    const samples = [2.42, 2.39, 2.46, 2.41, 2.44];
    const first = evaluateGate(withP95(median(samples)), counts, latencyBase);
    const second = evaluateGate(withP95(median(samples)), counts, latencyBase);
    expect(median(samples)).toBe(2.42);
    expect(first.failed).toBe(second.failed);
    expect(first.rows.map((r) => r.worse)).toEqual(second.rows.map((r) => r.worse));
  });
});
