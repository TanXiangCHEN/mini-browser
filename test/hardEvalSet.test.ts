/**
 * 硬例留出集的两类契约：
 * 1. **考题本身合法**：ground truth 成立、词面唯一、与标定集零重叠、基线指纹对得上；
 * 2. **判卷逻辑正确**：绝对红线该红的红、该绿的绿，饱和保护能拦住「把题变简单」。
 *
 * 第 1 类如果不测，最大的风险不是「分数掉了」，而是「分数涨了」——
 * 那通常意味着新写的构造把题变简单了，而报告会把它当成算法收益。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BaselineFile, Metrics } from '../eval/gate';
import { evaluateHardGate } from '../eval/hardGate';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL = join(ROOT, 'eval');

interface QueryRow {
  query: string;
  expectedUrl: string | null;
  variant: string;
  ambiguous: boolean;
  subset?: string;
  literalUnreachable?: boolean;
}

interface PageRow {
  url: string;
  title: string;
  body: string;
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

function norm(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 与 eval/runEval.ts 的 rowsDigest 同口径 */
function rowsDigest(rows: readonly (readonly string[])[]): string {
  return createHash('sha256')
    .update(rows.map((r) => r.join('\u0001')).join('\u0002'))
    .digest('hex');
}

const hard = readJsonl<QueryRow>(join(EVAL, 'queries.hard.jsonl'));
const pages = readJsonl<PageRow>(join(EVAL, 'corpus.real.jsonl'));
const urls = new Set(pages.map((p) => p.url));

describe('硬例留出集：考题合法', () => {
  it('规模与变体分布：四类都在，且整体足够大', () => {
    expect(hard.length).toBeGreaterThanOrEqual(150);
    const variants = new Map<string, number>();
    for (const q of hard) variants.set(q.variant, (variants.get(q.variant) ?? 0) + 1);
    expect([...variants.keys()].sort()).toEqual([
      'hardBodyGap',
      'hardNearMiss',
      'hardSpanPair',
      'hardTitleGap',
    ]);
    for (const variant of ['hardBodyGap', 'hardSpanPair', 'hardNearMiss']) {
      expect(variants.get(variant) ?? 0).toBeGreaterThanOrEqual(40);
    }
  });

  it('ground truth 成立：每条正例的期望 URL 都在语料里，负例没有期望', () => {
    for (const q of hard) {
      if (q.variant === 'hardNearMiss') {
        expect(q.expectedUrl).toBeNull();
      } else {
        expect(q.expectedUrl).not.toBeNull();
        expect(urls.has(q.expectedUrl as string)).toBe(true);
      }
    }
  });

  it('难度口径成立：全部正例整串字面不可达，负例也不靠字面命中', () => {
    for (const q of hard) {
      expect(q.literalUnreachable).toBe(true);
    }
  });

  it('与标定集零重叠，且自身无重复：不能用练习册当考卷', () => {
    const calibration = new Set<string>();
    for (const name of ['queries.real.jsonl', 'queries.addressbar.jsonl']) {
      for (const q of readJsonl<QueryRow>(join(EVAL, name))) calibration.add(norm(q.query));
    }
    const seen = new Set<string>();
    for (const q of hard) {
      const key = norm(q.query);
      expect(calibration.has(key)).toBe(false);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it('基线指纹与当前查询集一致：换了题必须重建基线', () => {
    const baseline = JSON.parse(
      readFileSync(join(EVAL, 'baseline.hard.json'), 'utf8'),
    ) as BaselineFile;
    const digest = rowsDigest(
      hard.map((q) => [
        q.query,
        q.expectedUrl ?? '',
        q.variant,
        q.ambiguous ? '1' : '0',
        q.subset ?? '',
      ]),
    );
    expect(baseline.dataset?.queries.count).toBe(hard.length);
    expect(baseline.dataset?.queries.sha256).toBe(digest);
  });
});

function metrics(patch: Partial<Metrics> = {}): Metrics {
  return {
    mrr: 0.7507,
    recallAt10: 0.7672,
    top1: 0.7414,
    zeroResultRate: 0.1638,
    falseRecallRate: 0.54,
    p95LatencyMs: 41,
    ...patch,
  };
}

function baseline(): BaselineFile {
  return {
    metrics: metrics(),
    dataset: {
      corpus: { pages: 840, sha256: 'corpus-sha' },
      queries: { count: 166, sha256: 'queries-sha' },
    },
  };
}

function report(patch: Partial<Metrics> = {}, spanRecall = 0.46) {
  return {
    metrics: metrics(patch),
    byVariant: { hardSpanPair: { recallAt10: spanRecall } },
    dataset: {
      corpus: { pages: 840, sha256: 'corpus-sha' },
      queries: { count: 166, sha256: 'queries-sha' },
    },
  };
}

describe('硬例门禁：绝对红线', () => {
  it('同口径复跑全绿', () => {
    expect(evaluateHardGate(baseline(), report()).failed).toBe(false);
  });

  it('Recall 掉 3pp 判红（相对 2% 在 0.77 上只有 1.5pp，会漏）', () => {
    expect(evaluateHardGate(baseline(), report({ recallAt10: 0.7372 })).failed).toBe(true);
  });

  it('零结果率涨 4pp 判红', () => {
    expect(evaluateHardGate(baseline(), report({ zeroResultRate: 0.2038 })).failed).toBe(true);
  });

  it('负例误召回涨 1.5pp 判红：这是换小模型最先崩的指标', () => {
    expect(evaluateHardGate(baseline(), report({ falseRecallRate: 0.555 })).failed).toBe(true);
  });

  it('延迟涨到 2 倍判红', () => {
    expect(evaluateHardGate(baseline(), report({ p95LatencyMs: 90 })).failed).toBe(true);
  });

  it('考题变简单（Recall ≥ 95%）判红：绿灯本身失效', () => {
    expect(evaluateHardGate(baseline(), report({ recallAt10: 0.96 }, 0.5)).failed).toBe(true);
  });

  it('hardSpanPair 变简单（Recall ≥ 90%）判红', () => {
    expect(evaluateHardGate(baseline(), report({}, 0.91)).failed).toBe(true);
  });

  it('数据集指纹不一致判红：换了题还拿旧分数是最隐蔽的假绿', () => {
    const drifted = report();
    drifted.dataset.queries.sha256 = 'other-sha';
    expect(evaluateHardGate(baseline(), drifted).failed).toBe(true);
  });
});
