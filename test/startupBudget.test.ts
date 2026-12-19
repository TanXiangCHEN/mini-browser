import { describe, expect, it } from 'vitest';
import {
  STARTUP_BUDGET,
  analyzeSegments,
  checkBudget,
  cleanSamples,
  compareRuns,
  formatReport,
  main,
} from '../electron/perf/startup-budget.mjs';

/** 构造三段自洽的样本：toReady + toWindow + toFirstPaint === total。 */
function row(
  total: number,
  seg: { toReady?: number; toWindow?: number } = {},
  extra: Record<string, unknown> = {},
) {
  const toReady = seg.toReady ?? 250;
  const toWindow = seg.toWindow ?? 300;
  return {
    total,
    toReady,
    toWindow,
    toFirstPaint: total - toReady - toWindow,
    ready: toReady,
    window: toReady + toWindow,
    firstPaint: total,
    paintSource: 'raf',
    degraded: false,
    ...extra,
  };
}

function rows(
  totals: number[],
  seg?: { toReady?: number; toWindow?: number },
  extra?: Record<string, unknown>,
) {
  return totals.map((t) => row(t, seg, extra));
}

describe('U3 启动性能预算判定', () => {
  it('样本卫生：丢弃 degraded / 缺段 / 非有限值 / 三段和不自洽的脏样本', () => {
    const degraded = cleanSamples([row(2000), row(1800, {}, { degraded: true })]);
    expect(degraded.samples).toHaveLength(1);
    expect(degraded.dropped.degraded).toBe(1);

    const incomplete = cleanSamples([row(2000), { total: 1800, toReady: 200 }, row(NaN)]);
    expect(incomplete.samples).toHaveLength(1);
    expect(incomplete.dropped.incomplete).toBe(2);

    const dirty = cleanSamples([row(2000), { ...row(2000), toFirstPaint: 9000 }]);
    expect(dirty.samples).toHaveLength(1);
    expect(dirty.dropped.invalid).toBe(1);

    const withDegraded = cleanSamples([row(2000), row(1800, {}, { degraded: true })], {
      includeDegraded: true,
    });
    expect(withDegraded.samples).toHaveLength(2);
  });

  it('红线判定四态：PASS / PASS_WITHIN_REDLINE / FAIL / INCONCLUSIVE', () => {
    expect(checkBudget(rows([1750, 1780, 1790, 1760, 1770])).status).toBe('PASS');
    expect(checkBudget(rows([1900, 1920, 1880, 1910, 1890])).status).toBe('PASS_WITHIN_REDLINE');
    const fail = checkBudget(rows([2100, 2080, 2120, 2090, 2110]));
    expect(fail.status).toBe('FAIL');
    expect(fail.notes.some((n) => n.includes('P50'))).toBe(true);
    expect(checkBudget([row(1500), row(1600)]).status).toBe('INCONCLUSIVE');
    expect(checkBudget(rows([1900, 2000, 2100, 2200, 2300], {}, { degraded: true })).status).toBe(
      'INCONCLUSIVE',
    );
  });

  it('三段分解定位瓶颈并计算占比（模拟 1497ms 首帧瓶颈）', () => {
    const a = analyzeSegments(rows([2000, 2000, 2000, 2000], { toReady: 200, toWindow: 300 }));
    expect(a.bottleneck).toBe('toFirstPaint');
    expect(a.segments.toFirstPaint.p50).toBe(1500);
    expect(Math.abs(a.segments.toFirstPaint.shareP50 - 0.75)).toBeLessThan(0.001);
    expect(STARTUP_BUDGET.total).toEqual({ p50Hard: 2000, p50Target: 1800, p95Hard: 2100 });
    expect(STARTUP_BUDGET.minSamples).toBe(3);
  });

  it('前后对照：显著改善 IMPROVED，噪声带内或样本不足 INCONCLUSIVE', () => {
    const base = rows([2050, 2060, 2040, 2055, 2045, 2050, 2060, 2040, 2055, 2045]);
    const after = rows([1750, 1760, 1740, 1755, 1745, 1750, 1760, 1740, 1755, 1745]);
    const improved = compareRuns(base, after);
    expect(improved.status).toBe('IMPROVED');
    expect(improved.deltaP50).toBeGreaterThan(0);

    const noisyBase = rows([2000, 2010, 1990, 2005, 1995, 2000, 2010, 1990, 2005, 1995]);
    const noisyAfter = rows([1998, 2002, 1996, 2004, 1999, 2001, 1997, 2003, 2000, 1998]);
    expect(compareRuns(noisyBase, noisyAfter).status).toBe('INCONCLUSIVE');

    const tooFew = compareRuns(rows([2050, 2040]), rows([1750, 1740]));
    expect(tooFew.status).toBe('INCONCLUSIVE');
    expect(tooFew.reason).toMatch(/样本不足/);
  });

  it('main CLI：PASS 输出报告并定位瓶颈；FAIL 返回 ok=false；无参数提示用法', () => {
    const lines = [1750, 1780, 1770, 1760, 1790]
      .map((t) => row(t, { toReady: 210, toWindow: 290 }))
      .map((r) => JSON.stringify(r))
      .join('\n');
    let printed = '';
    const pass = main(['--input', 'fake.jsonl'], {
      readFileSync: () => lines,
      print: (s: string) => {
        printed = s;
      },
    });
    expect(pass.ok).toBe(true);
    expect(pass.budget.status).toBe('PASS');
    expect(printed).toMatch(/启动性能预算报告/);
    expect(printed).toMatch(/瓶颈=toFirstPaint/);

    const failLines = rows([2150, 2180, 2160, 2170, 2190])
      .map((r) => JSON.stringify(r))
      .join('\n');
    const fail = main(['--input', 'fake.jsonl'], {
      readFileSync: () => failLines,
      print: () => {},
    });
    expect(fail.ok).toBe(false);
    expect(fail.budget.status).toBe('FAIL');

    const empty = main([], { readFileSync: () => '', print: () => {} });
    expect(empty.ok).toBe(false);
    expect(empty.error).toMatch(/用法/);
  });

  it('formatReport 在只有 compare 时也能生成可读文本', () => {
    const base = rows([2050, 2060, 2040, 2055, 2045, 2050, 2060, 2040, 2055, 2045]);
    const after = rows([1750, 1760, 1740, 1755, 1745, 1750, 1760, 1740, 1755, 1745]);
    const text = formatReport({ compare: compareRuns(base, after) });
    expect(text).toContain('前后对照: IMPROVED');
  });
});
