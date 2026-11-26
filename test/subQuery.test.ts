import { describe, expect, it } from 'vitest';
import {
  SUBQUERY_MIN_CHARS,
  splitQueryHalves,
  subQueryFloor,
} from '../src/recall/subQuery';

describe('长查询拆半（子查询校验）', () => {
  it('短查询不拆：拆开只会把同一个概念切碎', () => {
    expect(splitQueryHalves('react hooks')).toBeNull();
    expect(splitQueryHalves('react hooks useState useEffect')).toBeNull();
  });

  it('中英混合长查询在标点/空格附近拆成两半', () => {
    const query =
      'DOM 事件 special key combinations that modify keyboard presses to rep';
    const halves = splitQueryHalves(query);
    expect(halves).not.toBeNull();
    const [head, tail] = halves!;
    expect(head.length).toBeGreaterThanOrEqual(6);
    expect(tail.length).toBeGreaterThanOrEqual(6);
    expect(head.length + tail.length).toBeLessThanOrEqual(query.length);
    expect(`${head} ${tail}`.replace(/\s+/g, ' ')).toContain('DOM');
    expect(tail).toContain('keyboard');
  });

  it('中文长句没有空格时按字符中点切，两半都不为空', () => {
    const query =
      '正文深处的细节需要逐块向量才能召回而整篇向量只看得到开头部分这是一段足够长的中文查询';
    const halves = splitQueryHalves(query);
    expect(halves).not.toBeNull();
    const [head, tail] = halves!;
    expect(head.length).toBeGreaterThan(0);
    expect(tail.length).toBeGreaterThan(0);
    expect(head + tail).toBe(query);
  });

  it('正好短于门槛一个字符时不拆，达到门槛才拆', () => {
    const base = '这是一个用于验证拆分长度门槛的中文查询语句';
    const exactly = base.repeat(2).slice(0, SUBQUERY_MIN_CHARS - 1);
    const reached = base.repeat(2).slice(0, SUBQUERY_MIN_CHARS);
    expect(splitQueryHalves(exactly)).toBeNull();
    expect(splitQueryHalves(reached)).not.toBeNull();
  });

  it('默认门槛 = 0.70（hard#1 上 0.60 的误召回明显更高）', () => {
    const prev = process.env.OMNIBOX_SUBQ_FLOOR;
    delete process.env.OMNIBOX_SUBQ_FLOOR;
    try {
      expect(subQueryFloor()).toBe(0.7);
      expect(SUBQUERY_MIN_CHARS).toBe(32);
    } finally {
      if (prev === undefined) delete process.env.OMNIBOX_SUBQ_FLOOR;
      else process.env.OMNIBOX_SUBQ_FLOOR = prev;
    }
  });
});
