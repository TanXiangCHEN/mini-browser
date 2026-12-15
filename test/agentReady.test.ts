import { describe, expect, it } from 'vitest';

import { createAgentActions, isStable, readyReason, targetOf } from '../electron/agent/actions.mjs';
import { PAGE_HELPERS_VERSION } from '../electron/agent/page.mjs';

/**
 * P0 递归 iframe + P1 就绪检测的契约测试。
 *
 * P0：帧内 ref（fN:M）保留字符串形态，不被 Number() 吃掉；助手版本升 v2。
 * P1：条件式等待的纯判定 + 动作层闭环，看 ready 而不是 ok；旧行为逐字兼容。
 */
describe('P0 帧内 ref 与助手版本', () => {
  it('fN:M 帧内 ref 保留字符串，数字 ref 仍转数字', () => {
    expect(targetOf({ ref: 'f1:2' })).toBe('f1:2');
    expect(targetOf({ ref: 'f1.f2:3' })).toBe('f1.f2:3');
    expect(targetOf({ ref: 3 })).toBe(3);
    expect(targetOf({ ref: '3' })).toBe(3);
    // AX 角色 ref 仍走原路径
    expect(targetOf({ ref: 'e1' })).toBe('e1');
  });

  it('页面助手版本升 v2', () => {
    expect(PAGE_HELPERS_VERSION).toBe(2);
  });
});

describe('P1 readyReason 条件判定（AND 关系）', () => {
  it('全部条件满足返回 null', () => {
    expect(readyReason({ nodes: 10, text: '提交', stable: 2 }, {
      n: 12, textSeen: true, selectorSeen: true, pending: 0, fingerprint: 'a',
    })).toBeNull();
  });

  it('逐项卡住时返回可诊断的原因串', () => {
    expect(readyReason({ nodes: 10 }, { n: 3 })).toMatch(/nodes<10\(3\)/);
    expect(readyReason({ text: '提交' }, { n: 12, textSeen: false })).toMatch(/text:提交/);
    expect(readyReason({ selector: '.q' }, { selectorSeen: false })).toMatch(/selector:\.q/);
    expect(readyReason({ networkIdle: true }, { pending: 2 })).toMatch(/networkIdle\(2\)/);
  });

  it('未指定的条件不参与判定，向后兼容', () => {
    expect(readyReason({}, {})).toBeNull();
    expect(readyReason({ nodes: 1 }, { n: 1 })).toBeNull();
  });
});

describe('P1 isStable 指纹稳定性', () => {
  it('连续 stable 次一致才为稳定', () => {
    expect(isStable(['a', 'a'], 2)).toBe(true);
    expect(isStable(['a', 'b'], 2)).toBe(false);
    expect(isStable(['a'], 2)).toBe(false);
    expect(isStable(['b', 'a', 'a'], 2)).toBe(true);
  });

  it('stable 默认 1，空历史不稳定', () => {
    expect(isStable(['a'], 0)).toBe(true);
    expect(isStable([], 1)).toBe(false);
  });
});

describe('P1 动作层 wait 闭环', () => {
  function makeWc(probeSeq: Array<{ n: number; h: string; err?: string }>) {
    let i = 0;
    const codes: string[] = [];
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => 'https://example.com/survey',
      executeJavaScript: async (code: string) => {
        codes.push(code);
        // inject() 的版本探测
        if (code.includes('__mbAgent.v ===')) return true;
        // inject() 注入助手
        if (code.includes('__mbAgent') && code.includes('function')) return undefined;
        if (code.includes('__mbAgent.probe')) {
          const p = probeSeq[Math.min(i, probeSeq.length - 1)];
          i += 1;
          return { u: '/survey', t: '评教', n: p.n, err: p.err || '', h: p.h, f: 2, x: 0 };
        }
        if (code.includes('hasText')) return true;
        if (code.includes('__mbAgent.net')) return { pending: 0, lastAt: 0 };
        if (code.includes('__mbAgent.find')) return { ok: true };
        return { ok: true };
      },
    };
    return { wc, codes };
  }

  it('条件满足且稳定时 ready:true', async () => {
    const { wc } = makeWc([
      { n: 3, h: 'shell' },
      { n: 20, h: 'ready' },
      { n: 20, h: 'ready' },
    ]);
    const actions = createAgentActions({ activeWc: () => wc });
    const r = await actions.run('wait', { until: { nodes: 15, stable: 2 }, ms: 3000, interval: 40 }, {});
    expect(r.ok).toBe(true);
    expect(r.ready).toBe(true);
    expect(r.n).toBeGreaterThanOrEqual(15);
    expect(r.why).toBe('ready');
  });

  it('超时返回 ok:true 但 ready:false，带现状供 AI 决策', async () => {
    const { wc } = makeWc([
      { n: 2, h: 'shell', err: '加载中' },
      { n: 2, h: 'shell', err: '加载中' },
    ]);
    const actions = createAgentActions({ activeWc: () => wc });
    const r = await actions.run('wait', { until: { nodes: 15 }, ms: 400, interval: 40 }, {});
    expect(r.ok).toBe(true);
    expect(r.ready).toBe(false);
    expect(r.why).toMatch(/^timeout:/);
    expect(r.n).toBe(2);
    expect(r.blocked).toBe('加载中');
  });

  it('无 until 时保持旧行为：固定 sleep', async () => {
    const { wc } = makeWc([]);
    const actions = createAgentActions({ activeWc: () => wc });
    const r = await actions.run('wait', { ms: 0 }, {});
    expect(r.ok).toBe(true);
    expect(r.waited).toBe(800);
  });

  it('只有 selector 时保持旧行为：轮询 find', async () => {
    const { wc } = makeWc([]);
    const actions = createAgentActions({ activeWc: () => wc });
    const r = await actions.run('wait', { selector: '.q' }, {});
    expect(r.ok).toBe(true);
    expect(r.found).toBe(true);
    expect(r.selector).toBe('.q');
  });
});
