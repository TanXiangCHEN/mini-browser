import { describe, expect, it } from 'vitest';

import {
  CHANNELS,
  DEFAULT_LIMITS,
  RUN_STATES,
  TASK_STATES,
  createOrchestrator,
  validateStart,
} from '../electron/manager/orchestrator.mjs';
import { createMemoryStore } from '../electron/manager/store.mjs';
import { TASK_FAIL_CODES, recoverTask, taskFail } from '../electron/manager/failures.mjs';
import { RESNAPSHOT_CODES } from '../electron/agent/failure.mjs';

type Spec = { id?: string; title: string; channel?: string; acceptance?: string };

function fakePlanner(specs: Spec[]) {
  return { plan: async () => specs.map((s) => ({ ...s })) };
}

function fakeExecutor() {
  const dispatched: string[] = [];
  const completed = new Map<string, unknown>();
  const failDispatch = new Set<string>();
  return {
    dispatched,
    completed,
    failDispatch,
    dispatch: async (task: { id: string }) => {
      dispatched.push(task.id);
      if (failDispatch.has(task.id)) return { ok: false, error: '通道不可用' };
      return { ok: true, owner: 'agent-a' };
    },
    collect: async ({ taskId }: { taskId: string }) => completed.get(taskId) ?? null,
  };
}

function fakeReviewer() {
  const verdicts = new Map<string, unknown>();
  return {
    verdicts,
    review: async ({ taskId }: { taskId: string }) =>
      verdicts.get(taskId) ?? { verdict: 'pass', reasons: [] },
  };
}

function harness(opts: { limits?: Record<string, number>; specs?: Spec[] } = {}) {
  let t = 1_000_000;
  const planner = fakePlanner(
    opts.specs ?? [
      { id: 'task-1', title: '任务A', channel: 'local', acceptance: '有成果' },
      { id: 'task-2', title: '任务B', channel: 'peer' },
      { id: 'task-3', title: '任务C' },
    ],
  );
  const executor = fakeExecutor();
  const reviewer = fakeReviewer();
  const store = createMemoryStore();
  const orch = createOrchestrator({
    now: () => t,
    planner,
    executor,
    reviewer,
    store,
    idGen: () => 'run-test',
    limits: {
      defaultDurationMs: 60 * 60 * 1000,
      defaultTaskTimeoutMs: 10 * 60 * 1000,
      defaultGraceMs: 120 * 1000,
      ...(opts.limits ?? {}),
    },
  });
  return {
    orch,
    planner,
    executor,
    reviewer,
    store,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const task = (o: ReturnType<typeof harness>, id: string) =>
  o.orch.tasks().find((x) => x.id === id) as Record<string, any> | undefined;
const statusOf = (o: ReturnType<typeof harness>) => o.orch.state().status as string;

describe('M1 run 状态机与启动校验', () => {
  it('validateStart 对空目标 / 越界时长 / 非法通道 fail-closed', () => {
    expect(validateStart({ goal: '' }).ok).toBe(false);
    expect(validateStart({ goal: 'x', durationMs: 1000 }).ok).toBe(false);
    expect(validateStart({ goal: 'x', channels: ['bogus'] }).ok).toBe(false);
    expect(validateStart({ goal: 'x', durationMs: DEFAULT_LIMITS.minDurationMs }).ok).toBe(true);
    const ok = validateStart({ goal: 'x', durationMs: 5 * 60 * 1000 }, DEFAULT_LIMITS, 123);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.at).toBe(123);
    expect([...RUN_STATES]).toEqual(['idle', 'planning', 'running', 'draining', 'done', 'failed']);
    expect([...CHANNELS]).toEqual(['local', 'peer']);
    expect(TASK_STATES).toContain('interrupted');
  });

  it('start 只进入 planning，不提前派单；运行中重复 start 被拒', () => {
    const h = harness();
    expect(h.orch.start({ goal: '自动化测试' }).status).toBe('planning');
    expect(h.executor.dispatched.length).toBe(0);
    expect(() => h.orch.start({ goal: '再来一次' })).toThrow();
  });

  it('首个 tick 完成规划并按并发上限派单', async () => {
    const h = harness({ limits: { defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    expect(statusOf(h)).toBe('running');
    expect(h.executor.dispatched).toEqual(['task-1']);
    expect((h.orch.state().stats as any).planned).toBe(3);
  });

  it('缺少 planner / executor / reviewer 时明确失败，不静默空转', async () => {
    const bare = createOrchestrator({ now: () => 1_000_000, idGen: () => 'r' });
    bare.start({ goal: '测试' });
    await bare.tick();
    const s = bare.state() as any;
    expect(s.status).toBe('failed');
    expect(s.failure.code).toBe('NO_PLANNER');
  });
});

describe('M1 派单、验收与回炉', () => {
  it('成果回收 → 模型通过 → 继续派下一单', async () => {
    const h = harness({ limits: { defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.executor.completed.set('task-1', { artifact: '成果一' });
    h.reviewer.verdicts.set('task-1', { verdict: 'pass', reasons: [] });
    await h.orch.tick();
    expect((h.orch.state().stats as any).accepted).toBe(1);
    expect(task(h, 'task-1')?.status).toBe('accepted');
    expect(h.executor.dispatched).toEqual(['task-1', 'task-2']);
  });

  it('驳回带理由回炉，attempts 递增且不静默丢弃成果', async () => {
    const h = harness({ limits: { defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.executor.completed.set('task-1', { artifact: '半成品' });
    h.reviewer.verdicts.set('task-1', { verdict: 'fail', reasons: ['缺少验收点', '格式不对'] });
    await h.orch.tick();
    const t1 = task(h, 'task-1');
    expect(t1?.status).toBe('pending');
    expect(t1?.attempts).toBe(1);
    expect(t1?.note).toContain('缺少验收点');
    expect((h.orch.state().stats as any).rejected).toBe(1);
  });

  it('达到重试上限后转 failed，不再无限派单', async () => {
    // 单任务场景：多任务时另一个任务会占住唯一并发位，掩盖重试收敛行为
    const h = harness({
      limits: { defaultConcurrency: 1, defaultMaxAttempts: 3 },
      specs: [{ id: 'task-1', title: '任务A', channel: 'local' }],
    });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    // 回炉任务要等下一 tick 才重派，所以每轮驳回跨两个 tick
    for (let i = 0; i < 10 && task(h, 'task-1')?.status !== 'failed'; i += 1) {
      h.executor.completed.set('task-1', { artifact: '成果' + i });
      h.reviewer.verdicts.set('task-1', { verdict: 'fail', reasons: ['不达标'] });
      await h.orch.tick();
    }
    expect(task(h, 'task-1')?.status).toBe('failed');
    expect((h.orch.state().stats as any).exhausted).toBe(1);
  });

  it('单任务超时按 TASK_TIMEOUT 回炉，不是静默点空', async () => {
    const h = harness({
      limits: { defaultConcurrency: 1, defaultTaskTimeoutMs: 30 * 1000 },
    });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.advance(31_000);
    await h.orch.tick();
    expect((h.orch.state().stats as any).timedOut).toBe(1);
    expect(task(h, 'task-1')?.attempts).toBe(1);
    expect(task(h, 'task-1')?.note).toContain('超时');
  });

  it('派单通道不可用时换原因回炉，不抛穿整轮 tick', async () => {
    const h = harness({ limits: { defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    h.executor.failDispatch.add('task-1');
    await h.orch.tick();
    expect(task(h, 'task-1')?.note).toContain('通道不可用');
    expect(statusOf(h)).toBe('running');
  });
});

describe('M1 倒计时、急停与交付数据', () => {
  it('倒计时到点进 draining，不再派新单；grace 后收尾为 done', async () => {
    const h = harness({
      limits: {
        defaultDurationMs: 5 * 60 * 1000,
        defaultGraceMs: 120 * 1000,
        defaultConcurrency: 1,
      },
    });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.advance(5 * 60 * 1000);
    await h.orch.tick();
    expect(statusOf(h)).toBe('draining');
    expect((h.orch.state() as any).endReason).toBe('deadline');
    const dispatchedAtDrain = [...h.executor.dispatched];
    await h.orch.tick();
    expect(h.executor.dispatched).toEqual(dispatchedAtDrain);
    h.advance(120 * 1000);
    await h.orch.tick();
    expect(statusOf(h)).toBe('done');
    expect((h.orch.state().stats as any).interrupted).toBeGreaterThan(0);
  });

  it('人工 stop 立即停止派单，grace=0 时同轮完成收尾', async () => {
    const h = harness({ limits: { defaultGraceMs: 0, defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.orch.stop('human');
    expect(statusOf(h)).toBe('draining');
    expect((h.orch.state() as any).endReason).toBe('human');
    const dispatchedAtStop = [...h.executor.dispatched];
    await h.orch.tick();
    expect(statusOf(h)).toBe('done');
    expect(h.executor.dispatched).toEqual(dispatchedAtStop);
  });

  it('done 后生成总结数据，任务快照与审计链完整且不可外部篡改', async () => {
    const h = harness({ limits: { defaultGraceMs: 0, defaultConcurrency: 1 } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    h.orch.stop('human');
    await h.orch.tick();
    const s = h.orch.state() as any;
    expect(s.summary.runId).toBe('run-test');
    expect(s.summary.tasks.length).toBe(3);
    expect(s.summary.stats.dispatched).toBe(1);
    expect(s.summary.endReason).toBe('human');
    expect(s.summary.elapsedMs).toBe(0);
    const events = h.orch.audit().map((e) => e.event);
    expect(events).toContain('run:start');
    expect(events).toContain('plan:done');
    expect(events).toContain('task:dispatched');
    expect(events).toContain('run:drain');
    expect(events).toContain('task:interrupted');
    expect(events).toContain('run:done');
    const snapshot = h.orch.tasks();
    (snapshot[0] as any).status = 'hacked';
    expect(task(h, 'task-1')?.status).not.toBe('hacked');
  });
});

describe('M1 任务级失败分类独立于浏览器快照族', () => {
  it('可重试 / 不可重试边界清晰，且不混入 AX_STALE 语义族', () => {
    expect(TASK_FAIL_CODES.TASK_TIMEOUT.retry).toBe(true);
    expect(TASK_FAIL_CODES.TASK_REJECTED.retry).toBe(true);
    expect(TASK_FAIL_CODES.CHANNEL_UNAVAILABLE.retry).toBe(true);
    expect(TASK_FAIL_CODES.MAX_ATTEMPTS.retry).toBe(false);
    expect(TASK_FAIL_CODES.RUN_CANCELLED.retry).toBe(false);
    for (const code of Object.keys(TASK_FAIL_CODES)) expect(RESNAPSHOT_CODES).not.toContain(code);
    expect(taskFail('TASK_TIMEOUT', '详情').code).toBe('TASK_TIMEOUT');
    expect(recoverTask(taskFail('TASK_TIMEOUT')).retryable).toBe(true);
    expect(recoverTask(new Error('未知')).retryable).toBe(false);
  });
});
