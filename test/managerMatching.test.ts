import { describe, expect, it } from 'vitest';
import { createExecutor } from '../electron/manager/executor.mjs';
import {
  capabilityOfGuest,
  matchPeer,
  preferredCapabilities,
} from '../electron/manager/matching.mjs';

const guests = () => [
  {
    id: 'g1',
    name: '小搜',
    role: '检索员',
    hint: '负责资料检索与汇总',
    capability: 'general',
    hasToken: true,
  },
  {
    id: 'g2',
    name: '小审',
    role: '验收员',
    hint: '质检与校验成果',
    capability: 'fast',
    hasToken: true,
  },
  {
    id: 'g3',
    name: '架构师',
    role: '规划者',
    hint: '方案设计与推理',
    capability: 'reasoning',
    hasToken: false,
  },
];

describe('M7 peer 嘉宾匹配器', () => {
  it('显式 capability 优先，未识别时按 role/hint 推断', () => {
    expect(capabilityOfGuest({ capability: 'code', role: '验收员' })).toBe('code');
    expect(capabilityOfGuest({ role: '验收员', hint: '质检' })).toBe('fast');
    expect(capabilityOfGuest({ role: '普通成员' })).toBe('general');
  });

  it('label 映射能力偏好，未命中回退 general', () => {
    expect(preferredCapabilities({ label: '验收' })).toEqual(['fast', 'reasoning']);
    expect(preferredCapabilities({ label: '方案' })).toEqual(['reasoning', 'general']);
    expect(preferredCapabilities({})).toEqual(['general']);
  });

  it('按 label 选中对应能力嘉宾，且偏好有 token 可回报者', () => {
    const m = matchPeer({ label: '验收', title: '检查交付物' }, guests());
    expect(m?.id).toBe('g2');
    expect(m?.owner).toBe('小审');
    expect(m && 'joinToken' in m).toBe(false);
  });

  it('能力相同时 prefer hasToken（g1 有 token、g3 没有）', () => {
    const list = [
      { id: 'g3', name: '推理者', role: '规划', capability: 'reasoning', hasToken: false },
      { id: 'g4', name: '推理甲', role: '规划', capability: 'reasoning', hasToken: true },
    ];
    expect(matchPeer({ label: '方案' }, list)?.id).toBe('g4');
  });

  it('无嘉宾 / 无效画像返回 null，不硬派', () => {
    expect(matchPeer({ label: '验收' }, [])).toBeNull();
    expect(matchPeer({ label: '验收' }, [{}] as any)).toBeNull();
  });

  it('超长字段被截断，不放大文本', () => {
    const m = matchPeer({ label: 'x'.repeat(5000) }, guests());
    expect(m?.name.length).toBeLessThanOrEqual(40);
  });

  it('executor 从 roundtable.stateForUI 自动匹配 owner，输出脱敏', async () => {
    const calls: any[] = [];
    const ex = createExecutor({
      roundtable: {
        stateForUI: () => ({ participants: guests() }),
        taskAction: (input: any) => {
          calls.push(input);
          return { ok: true, task: { id: 'rt-1' } };
        },
      },
    });
    const r = await ex.dispatch({ id: 't1', channel: 'peer', label: '验收', title: '验收成果' });
    expect(r.ok).toBe(true);
    expect(r.owner).toBe('小审');
    expect(r.guest?.id).toBe('g2');
    expect(JSON.stringify(r)).not.toContain('joinToken');
  });

  it('显式 owner 或 autoMatch=false 时保持旧行为', async () => {
    const ex = createExecutor({
      autoMatch: false,
      roundtable: {
        stateForUI: () => ({ participants: guests() }),
        taskAction: () => ({ ok: true, task: { id: 'rt-2' } }),
      },
    });
    const r = await ex.dispatch({ id: 't2', channel: 'peer', label: '验收' });
    expect(r.owner).toBe('项目群嘉宾');
    expect(r.guest).toBeUndefined();
  });
});
