import { describe, expect, it } from "vitest";
import {
  MIN_DEDUP_RECALL,
  evaluateDedupGate,
  type DedupBaselineFile,
} from "../eval/dedupEval";

/**
 * 去重硬门禁的自测：
 * - 误合并对数 > 0 → FAIL，无容差；
 * - 真重复召回率 < 95% → FAIL（不靠放松判据换召回）；
 * - 零误合并 + 召回达标 + 分簇一致 + 与基准一致 → PASS；
 * - 标注集变化 / 合并结果与基准不一致 → FAIL 并提示重新确认基准；
 * - 基准文件缺失 → FAIL，不允许静默按新分母计算。
 */

const BASELINE: DedupBaselineFile = {
  generatedAt: "2026-11-09T00:00:00.000Z",
  corpus: { pages: 540, annotationSha256: "a".repeat(64) },
  truthPairs: 72,
  result: { tp: 70, fp: 0, fn: 2, recall: 70 / 72, precision: 1 },
  minRecall: MIN_DEDUP_RECALL,
  note: "1 对缺 hreflang 的跨语言镜像 + 1 对同语言镜像",
};

const ANNOTATION = { pages: 540, digest: "a".repeat(64) };
const COUNTS = { tp: 70, fp: 0, fn: 2 };

const CLEAN = {
  fp: 0,
  precision: 1,
  recall: 70 / 72,
  consistencyOk: true,
  annotation: ANNOTATION,
  counts: COUNTS,
  baseline: BASELINE,
};

describe("去重硬门禁", () => {
  it("干净结果（与基准一致 + 零误合并 + 召回达标）→ ok", () => {
    const decision = evaluateDedupGate(CLEAN);
    expect(decision.ok).toBe(true);
    expect(decision.failures).toEqual([]);
    expect(decision.needsRebaseline).toBe(false);
  });

  it("构造 1 对误合并 → FAIL", () => {
    const decision = evaluateDedupGate({
      ...CLEAN,
      fp: 1,
      precision: 70 / 71,
      counts: { tp: 70, fp: 1, fn: 2 },
    });
    expect(decision.ok).toBe(false);
    expect(decision.failures).toContain("误合并 1 对（规则：> 0 即 FAIL，无容差）");
  });

  it("召回降到 94%（低于 95% 下限）→ FAIL", () => {
    const decision = evaluateDedupGate({
      ...CLEAN,
      recall: 0.94,
      counts: { tp: 68, fp: 0, fn: 4 },
    });
    expect(decision.ok).toBe(false);
    expect(decision.failures.join("")).toContain("95%");
  });

  it("标注集变化 → FAIL 且提示需要重新确认基准", () => {
    const decision = evaluateDedupGate({
      ...CLEAN,
      annotation: { pages: 541, digest: "b".repeat(64) },
    });
    expect(decision.ok).toBe(false);
    expect(decision.needsRebaseline).toBe(true);
    const text = decision.failures.join("");
    expect(text).toContain("标注集已变化");
    expect(text).toContain("需要重新确认基准");
  });

  it("标注集未变但 TP/FP/FN 与基准不一致 → 需要重新确认基准", () => {
    const decision = evaluateDedupGate({
      ...CLEAN,
      counts: { tp: 69, fp: 0, fn: 3 },
    });
    expect(decision.ok).toBe(false);
    expect(decision.needsRebaseline).toBe(true);
    expect(decision.failures.join("")).toContain("合并结果与基准不一致");
  });

  it("基准文件缺失 → FAIL 并提示建立基准", () => {
    const decision = evaluateDedupGate({ ...CLEAN, baseline: null });
    expect(decision.ok).toBe(false);
    expect(decision.failures.join("")).toContain("缺少去重基准文件");
  });

  it("一致性校验失败 → FAIL（即使零误合并）", () => {
    const decision = evaluateDedupGate({ ...CLEAN, consistencyOk: false });
    expect(decision.ok).toBe(false);
    expect(decision.failures.join("")).toContain("分簇不一致");
  });
});
