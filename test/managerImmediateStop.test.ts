//
// 第一期：立即终止契约
//   - immediate：pending/inflight/review 全部标 interrupted，直接 done，绝不谎报完成
//   - grace：仍按旧语义进 draining，等在途收尾（兼容旧调用）
//   - 用户指定任务即使模型拆解失败也能进入运行
//
import { describe, expect, it } from 'vitest';
import { createOrchestrator } from '../electron/manager/orchestrator.mjs';

function harness(specs: any[] = [{ id: 't1', title: '模型任务' }]) {
  let clock = 1_000_000;
  const events: any[] = [];
  const orch = createOrchestrator({
    now: () => clock,
    planner: { plan: async () => specs },
    reviewer: { review: async () => ({ verdict: 'pass', reasons: ['ok'] }) },
    executor: {
      dispatch: async () => ({ ok: true, channel: 'local', owner: '本地' }),
      collect: async () => null,
      finalize: async () => ({ ok: true, synced: false }),
    },
    onLog: (e) => events.push(e),
    limits: { defaultDurationMs: 30 * 60 * 1000 },
  });
  return { orch, events, tick: () => clock++ , now: () => clock };
}

describe('立即终止', () => {
  it('immediate 把所有在途任务标 interrupted 并直接 done', async () => {
    const h = harness();
    h.orch.start({ goal: '测试目标', durationMs: 30 * 60 * 1000 });
    await h.orch.tick(); // planning → running，任务已建
    expect(h.orch.state().status).toBe('running');
    const st = h.orch.stop('human', 'immediate');
    expect(st.status).toBe('done');
    expect(st.endReason).toContain('immediate');
    const tasks = h.orch.tasks();
    expect(tasks.length).toBe(1);
    expect(tasks[0].status).toBe('interrupted');
    expect((st.stats as any).interrupted).toBe(1);
    expect((st.stats as any).accepted).toBe(0);
  });

  it('grace 保持旧语义：进 draining 而非立刻 done', () => {
    const h = harness();
    h.orch.start({ goal: '测试目标', durationMs: 30 * 60 * 1000 });
    const st = h.orch.stop('human');
    expect(st.status).toBe('draining');
  });

  it('用户指定任务在模型拆解返回空时仍可运行', async () => {
    const h = harness([]);
    h.orch.start({
      goal: '测试目标',
      durationMs: 30 * 60 * 1000,
      manualTasks: [{ id: 'u1', title: '用户指定', channel: 'local' }],
      adminStyle: 'rigorous',
    });
    await h.orch.tick();
    expect(h.orch.state().status).toBe('running');
    const tasks = h.orch.tasks();
    expect(tasks.length).toBe(1);
    expect(tasks[0].title).toBe('用户指定');
    expect(tasks[0].origin).toBe('user');
  });

  it('管理员风格与来源写入总结，便于报告追溯', async () => {
    const h = harness();
    h.orch.start({ goal: 'g', durationMs: 30 * 60 * 1000, adminStyle: 'brisk' });
    await h.orch.tick();
    h.orch.stop('human', 'immediate');
    const summary = h.orch.state().summary as any;
    expect(summary.tasks[0].origin).toBe('admin');
    expect(summary.endReason).toContain('immediate');
  });
});
