import { describe, it, expect } from 'vitest';
import { createChatter, adminPrefix } from '../electron/manager/chatter.mjs';

describe('第二期·自动化对话进群消息', () => {
  it('白名单事件转成管理员群消息，非法事件不写', () => {
    const writes: any[] = [];
    const c = createChatter({
      report: (i: any) => { writes.push(i); return { ok: true }; },
      styleId: 'rigorous',
      runId: 'run-1',
      lookupTask: (id: string) => id === 't1' ? { title: '写综述', assigneeName: '代码 agent' } : null,
    });
    c.onEvent({ event: 'plan:done', count: 3 });
    c.onEvent({ event: 'task:dispatched', taskId: 't1' });
    c.onEvent({ event: 'task:accepted', taskId: 't1' });
    c.onEvent({ event: 'unlisted:noise', secret: 'api-key-should-never-appear' });
    expect(writes.length).toBe(3);
    expect(writes[0].content).toContain('管理者·严谨');
    expect(writes[0].content).toContain('3 项任务');
    expect(writes[1].content).toContain('写综述 → 代码 agent');
    expect(JSON.stringify(writes)).not.toContain('api-key-should-never-appear');
  });

  it('同一事件重复触发只写一次（幂等）', () => {
    const writes: any[] = [];
    const c = createChatter({ report: (i: any) => { writes.push(i); return { ok: true }; }, runId: 'r' });
    c.onEvent({ event: 'run:done' });
    c.onEvent({ event: 'run:done' });
    expect(writes.length).toBe(1);
    expect(writes[0].idempotencyKey).toContain('r:run:done');
  });

  it('群消息写入抛错不穿透编排器', () => {
    const logs: string[] = [];
    const c = createChatter({
      report: () => { throw new Error('roundtable down'); },
      onLog: (m) => logs.push(m),
      runId: 'r',
    });
    expect(() => c.onEvent({ event: 'run:failed', message: 'x' })).not.toThrow();
    expect(logs[0]).toContain('群消息写入失败');
  });

  it('管理员风格前缀只影响标签，非法风格回退均衡', () => {
    expect(adminPrefix('brisk')).toContain('高效');
    expect(adminPrefix('??')).toContain('均衡');
  });
});
