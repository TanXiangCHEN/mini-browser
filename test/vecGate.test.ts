import { describe, expect, it } from 'vitest';
import { gateVecCandidates } from '../src/recall/vecConfig';

interface Cand {
  id: string;
  source: string;
  score: number;
}

function vec(id: string, score: number): Cand {
  return { id, source: 'vec', score };
}

describe('gateVecCandidates：需求 = store 下限 + 0.12 相对窗口', () => {
  it('没有 vec 候选时不动其它通道', () => {
    const input: Cand[] = [{ id: 'f', source: 'fts', score: 99 }];
    expect(gateVecCandidates(input)).toEqual(input);
  });

  it('单候选不再被 0.65 / 0.75 常数丢弃，只要它被 store 放出来就保留', () => {
    expect(gateVecCandidates([vec('v', 0.55)])).toHaveLength(1);
    expect(gateVecCandidates([vec('v', 0.4)])).toHaveLength(1);
  });

  it('只保留与最佳命中相差不超过 0.12 的一簇，其它通道原样保留', () => {
    const input: Cand[] = [
      vec('best', 0.64),
      vec('near', 0.55),
      vec('far', 0.5),
      { id: 'f', source: 'fts', score: 0.1 },
    ];
    const out = gateVecCandidates(input);
    expect(out.map((c) => c.id)).toEqual(['best', 'near', 'f']);
  });

  it('同一批里 rival 紧贴 best 时也不整批清空（旧 0.65 分支的行为已移除）', () => {
    const out = gateVecCandidates([vec('a', 0.52), vec('b', 0.51)]);
    expect(out.map((c) => c.id)).toEqual(['a', 'b']);
  });
});
