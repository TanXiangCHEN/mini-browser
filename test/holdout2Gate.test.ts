import { describe, expect, it } from 'vitest';
import type { BaselineFile, Metrics } from '../eval/gate';
import {
  HOLDOUT2_FLOORS,
  evaluateHoldout2Gate,
  pooledByLang,
  type ReportLike,
} from '../eval/holdout2Gate';

function metrics(over: Partial<Metrics> = {}): Metrics {
  return {
    mrr: 0.6581,
    recallAt10: 0.6948,
    top1: 0.35,
    zeroResultRate: 0.1039,
    falseRecallRate: 0.3333,
    p95LatencyMs: 40,
    ...over,
  };
}

const DATASET = {
  corpus: { pages: 840, sha256: 'corpus-sha' },
  queries: { count: 202, sha256: 'queries-sha' },
};

function subset(recalls: Record<string, [hits: number, positives: number]>) {
  const out: Record<string, { positives: number; hits: number; recallAt10: number }> = {};
  for (const [lang, [hits, positives]] of Object.entries(recalls)) {
    out[`holdShort.${lang}`] = { positives, hits, recallAt10: hits / positives };
    out[`holdTailSpan.${lang}`] = { positives: 0, hits: 0, recallAt10: 0 };
  }
  return out;
}

const HEALTHY = subset({
  ko: [16, 23],
  ru: [16, 20],
  fr: [15, 22],
});

function baseline(over: Partial<BaselineFile> = {}): BaselineFile {
  return {
    metrics: metrics(),
    dataset: DATASET,
    bySubset: HEALTHY,
    ...over,
  } as BaselineFile;
}

function report(over: Partial<ReportLike> = {}): ReportLike {
  return { metrics: metrics(), dataset: DATASET, bySubset: HEALTHY, ...over };
}

describe('第二留出集门禁', () => {
  it('指标在线上时通过', () => {
    const { rows, failed } = evaluateHoldout2Gate(baseline(), report());
    expect(failed).toBe(false);
    expect(rows.every((r) => r.ok)).toBe(true);
  });

  it('考题指纹不一致直接失败（换了题不许拿旧基线判绿）', () => {
    const other = { ...DATASET, queries: { count: 202, sha256: 'other' } };
    const { rows, failed } = evaluateHoldout2Gate(baseline(), report({ dataset: other }));
    expect(failed).toBe(true);
    expect(rows.find((r) => r.label === '考题指纹')?.ok).toBe(false);
  });

  it('Recall@10 掉超过 3pp 失败', () => {
    const { failed } = evaluateHoldout2Gate(
      baseline(),
      report({ metrics: metrics({ recallAt10: 0.6948 - 0.031 }) }),
    );
    expect(failed).toBe(true);
  });

  it('误召回超过绝对上限失败（哪怕基线也是同样差）', () => {
    const bad = metrics({ falseRecallRate: HOLDOUT2_FLOORS.falseRecallMax + 0.05 });
    const { rows, failed } = evaluateHoldout2Gate(
      baseline({ metrics: bad }),
      report({ metrics: bad }),
    );
    expect(failed).toBe(true);
    expect(rows.find((r) => r.label === '绝对 · 误召回上限')?.ok).toBe(false);
  });

  it('ko 召回破绝对红线失败', () => {
    const { failed } = evaluateHoldout2Gate(
      baseline(),
      report({ bySubset: subset({ ko: [14, 23], ru: [16, 20], fr: [15, 22] }) }),
    );
    expect(failed).toBe(true);
  });

  it('留出集被改简单（Recall@10 ≥ 95%）时绿灯失效', () => {
    const easy = metrics({ recallAt10: 0.96 });
    const { failed } = evaluateHoldout2Gate(baseline({ metrics: easy }), report({ metrics: easy }));
    expect(failed).toBe(true);
  });

  it('分语种合并统计按 hits/positives 汇总，不平均各变体', () => {
    const pooled = pooledByLang({
      'a.ko': { positives: 1, hits: 1 },
      'b.ko': { positives: 9, hits: 0 },
      'c.en': { positives: 0, hits: 0 },
    });
    expect(pooled.ko.positives).toBe(10);
    expect(pooled.ko.recall).toBeCloseTo(0.1, 6);
    expect(pooled.en).toBeUndefined();
  });
});
