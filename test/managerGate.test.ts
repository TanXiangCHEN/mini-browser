import { describe, expect, it } from 'vitest';

import { createOrchestrator } from '../electron/manager/orchestrator.mjs';
import { createExecutor, isLoopbackEndpoint } from '../electron/manager/executor.mjs';
import { createMemoryStore } from '../electron/manager/store.mjs';
import { TASK_FAIL_CODES, recoverTask, taskFail } from '../electron/manager/failures.mjs';

/**
 * M4 审核回写闭环单测。
 * 用真实 executor + 假 roundtable 内核（有 taskAction / taskList），
 * 验证 reviewer 结论经 finalize 回写内核 accept/reject、回炉重派、人工否决与 fail-closed。
 */

type KernelTask = { id: string; title: string; status: string; note: string; artifact: string };

function fakeKernel(opts: { failAccept?: boolean; throwOnAction?: boolean } = {}) {
  const tasks = new Map<string, KernelTask>();
  const calls: Array<{ action: string; taskId: string; note: string; name: string }> = [];
  let seq = 0;
  return {
    calls,
    tasks,
    async taskAction(input: Record<string, any>) {
      const action = String(input.action ?? '');
      calls.push({
        action,
        taskId: String(input.taskId ?? ''),
        note: String(input.note ?? ''),
        name: String(input.name ?? ''),
      });
      if (opts.throwOnAction && (action === 'accept' || action === 'reject'))
        throw new Error('内核忙');
      if (action === 'create') {
        const id = 'rt-' + ++seq;
        const t: KernelTask = {
          id,
          title: String(input.title ?? ''),
          status: 'open',
          note: String(input.note ?? ''),
          artifact: '',
        };
        tasks.set(id, t);
        return { ok: true, task: { ...t } };
      }
      const t = tasks.get(String(input.taskId));
      if (!t) return { ok: false, error: '任务不存在' };
      if (action === 'accept') {
        if (opts.failAccept) return { ok: false, error: '内核拒绝验收' };
        if (t.status !== 'done') return { ok: false, error: '只有 done 可验收' };
        t.status = 'accepted';
      } else if (action === 'reject') {
        if (t.status !== 'done') return { ok: false, error: '只有 done 可驳回' };
        t.status = 'open';
        t.note = String(input.note ?? '');
        t.artifact = '';
      }
      return { ok: true, task: { ...t } };
    },
    taskList() {
      return [...tasks.values()].map((t) => ({ ...t }));
    },
    markDone(id: string, artifact: string) {
      const t = tasks.get(id);
      if (t) {
        t.status = 'done';
        t.artifact = artifact;
      }
    },
    markAllOpenDone(artifact: string) {
      for (const t of tasks.values()) if (t.status === 'open') this.markDone(t.id, artifact);
    },
  };
}

function harness(opts: { kernelOpts?: Record<string, any>; maxAttempts?: number } = {}) {
  let t = 1_000_000;
  const kernel = fakeKernel(opts.kernelOpts ?? {});
  const executor = createExecutor({ roundtable: kernel as any, onLog: () => {} });
  const verdicts = new Map<string, any>();
  const reviewer = {
    review: async ({ taskId }: { taskId: string }) =>
      verdicts.get(taskId) ?? { verdict: 'pass', reasons: [] },
  };
  const store = createMemoryStore();
  const orch = createOrchestrator({
    now: () => t,
    planner: {
      plan: async () => [
        {
          id: 'task-1',
          title: '综述目录',
          channel: 'peer',
          project: '自动化验收',
          acceptance: '含小标题',
        },
      ],
    },
    executor,
    reviewer,
    store,
    idGen: () => 'run-gate',
    limits: {
      defaultDurationMs: 3_600_000,
      defaultConcurrency: 1,
      defaultMaxAttempts: opts.maxAttempts ?? 3,
    },
  });
  return {
    orch,
    kernel,
    executor,
    verdicts,
    store,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const statusOf = (h: ReturnType<typeof harness>, id = 'task-1') =>
  h.orch.tasks().find((x) => x.id === id)?.status;

describe('M4 审核回写：模型通过 → 内核 accept', () => {
  it('pass 经 finalize 回写内核 accept，本地 accepted 且审计 synced=true', async () => {
    const h = harness();
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick(); // planning → running，派单 create
    const rtId = [...h.kernel.tasks.keys()][0];
    h.kernel.markDone(rtId, '## 一、基础\n## 二、进阶');
    await h.orch.tick(); // collect → review → finalize
    expect(statusOf(h)).toBe('accepted');
    expect(h.kernel.tasks.get(rtId)?.status).toBe('accepted');
    expect(h.kernel.calls.some((c) => c.action === 'accept' && c.taskId === rtId)).toBe(true);
    const evt = h.orch.audit().find((e) => e.event === 'task:accepted');
    expect(evt?.synced).toBe(true);
    expect(evt?.origin).toBe('model');
    expect((h.orch.state().stats as any).accepted).toBe(1);
  });
});

describe('M4 审核回写：驳回 → 内核 reject → 回炉', () => {
  it('fail 回写内核 reject（回 open），attempts+1 且驳回理由进 note 与下轮 prompt', async () => {
    const h = harness();
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    const rtId = [...h.kernel.tasks.keys()][0];
    h.kernel.markDone(rtId, '半成品');
    h.verdicts.set('task-1', { verdict: 'fail', reasons: ['缺少小节', '格式不对'] });
    await h.orch.tick();
    expect(statusOf(h)).toBe('pending');
    const task = h.orch.tasks().find((x) => x.id === 'task-1') as any;
    expect(task.attempts).toBe(1);
    expect(task.note).toContain('缺少小节');
    expect(h.kernel.tasks.get(rtId)?.status).toBe('open');
    expect(h.kernel.tasks.get(rtId)?.note).toContain('缺少小节');
    expect(h.kernel.calls.some((c) => c.action === 'reject')).toBe(true);
    expect((h.orch.state().stats as any).rejected).toBe(1);
    // 下一 tick 重派，驳回理由应进入执行 prompt（local 通道可捕获 send）
    let prompt = '';
    const localExec = createExecutor({
      send: async (messages: any) => {
        prompt = JSON.stringify(messages);
        return { text: '重做成果' };
      },
    });
    await localExec.dispatch({ ...task, channel: 'local', id: 'task-retry' });
    expect(prompt).toContain('缺少小节');

    // 重派后再次通过，闭环收敛（重派会新建内核任务，取最后一个 id）
    h.advance(1);
    await h.orch.tick(); // dispatch（复用被 reject 的内核任务）
    const rtAgain = [...h.kernel.tasks.keys()].pop() as string;
    h.kernel.markDone(rtAgain, '补齐小节的完整成果');
    h.verdicts.set('task-1', { verdict: 'pass', reasons: [] });
    await h.orch.tick();
    expect(statusOf(h)).toBe('accepted');
    expect(h.kernel.tasks.get(rtAgain)?.status).toBe('accepted');
  });

  it('三次失败后转 failed，不再派单', async () => {
    const h = harness({ maxAttempts: 3 });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    for (let i = 0; i < 12 && statusOf(h) !== 'failed'; i += 1) {
      h.kernel.markAllOpenDone('成果' + i);
      h.verdicts.set('task-1', { verdict: 'fail', reasons: ['不达标'] });
      await h.orch.tick();
      await h.orch.tick();
    }
    expect(statusOf(h)).toBe('failed');
    expect((h.orch.state().stats as any).exhausted).toBe(1);
    expect(h.kernel.calls.filter((c) => c.action === 'reject').length).toBeGreaterThanOrEqual(3);
  });
});

describe('M4 人工否决与 fail-closed', () => {
  it('rejectHuman 把待验收任务回炉，origin=human 落到 task/审计/总结', async () => {
    const h = harness();
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    const rtId = [...h.kernel.tasks.keys()][0];
    h.kernel.markDone(rtId, '成果');
    await h.orch.tick();
    expect(statusOf(h)).toBe('accepted'); // 模型默认 pass 已验收

    // 构造待验收态：内核任务停在 done，编排任务停在 review，不先跑模型审核
    const h2 = harness();
    h2.orch.start({ goal: '人工否决测试' });
    await h2.orch.tick(); // 派单 create，内核任务 open
    const h2Rt = [...h2.kernel.tasks.keys()][0];
    h2.kernel.markDone(h2Rt, '待判定成果'); // 内核 done
    const tasks = h2.store.getTasks('run-gate');
    tasks[0].status = 'review'; // 编排待验收，不经过 reviewer
    tasks[0].artifact = '待判定成果';
    h2.store.saveTasks('run-gate', tasks);
    await h2.orch.rejectHuman('task-1', '客户要求重做', 'alice');
    const task = h2.orch.tasks().find((x) => x.id === 'task-1') as any;
    expect(task.reviewOrigin).toBe('human');
    expect(task.note).toContain('alice');
    expect(task.note).toContain('客户要求重做');
    expect(h2.orch.audit().some((e) => e.event === 'task:human-decision')).toBe(true);
    expect(h2.orch.audit().some((e) => e.event === 'task:rejected' && e.origin === 'human')).toBe(
      true,
    );
  });

  it('内核 accept 失败时 fail-closed：pass 也降级为回炉，不谎报 accepted', async () => {
    const h = harness({ kernelOpts: { failAccept: true } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    const rtId = [...h.kernel.tasks.keys()][0];
    h.kernel.markDone(rtId, '成果');
    await h.orch.tick();
    expect(statusOf(h)).toBe('pending');
    expect((h.orch.state().stats as any).accepted).toBe(0);
    expect((h.orch.state().stats as any).rejected).toBe(1);
    expect(h.orch.audit().some((e) => e.event === 'task:gate-failed')).toBe(true);
    const t = h.orch.tasks().find((x) => x.id === 'task-1') as any;
    expect(t.note).toContain('内核验收回写失败');
  });

  it('内核动作抛错也被 finalize 吞掉并 fail-closed', async () => {
    const h = harness({ kernelOpts: { throwOnAction: true } });
    h.orch.start({ goal: '自动化测试' });
    await h.orch.tick();
    const rtId = [...h.kernel.tasks.keys()][0];
    h.kernel.markDone(rtId, '成果');
    await h.orch.tick();
    expect(statusOf(h)).toBe('pending');
    expect(h.orch.audit().some((e) => e.event === 'task:gate-failed')).toBe(true);
  });
});

describe('M4 finalize 端口与失败分类', () => {
  it('local 通道 finalize 不谎报内核同步；peer 未接线内核 fail-closed', async () => {
    const local = createExecutor({ send: async () => ({ text: 'x' }) });
    await local.dispatch({ id: 'L', channel: 'local', title: '本地任务' });
    const lr = await local.finalize({ taskId: 'L', verdict: 'pass' });
    expect(lr.ok).toBe(true);
    expect(lr.synced).toBe(false);
    expect(lr.channel).toBe('local');

    const noRt = createExecutor({ send: async () => ({ text: 'x' }) });
    // 无 peer 映射时 finalize 走 local 确认分支
    const nr = await noRt.finalize({ taskId: 'missing', verdict: 'fail' });
    expect(nr.ok).toBe(true);
    expect(nr.synced).toBe(false);
    expect(isLoopbackEndpoint('http://[::1]:17861')).toBe(true);
  });

  it('GATE_FAILED / BAD_TASK 分类可恢复性正确且不混浏览器族', () => {
    expect(TASK_FAIL_CODES.GATE_FAILED.retry).toBe(true);
    expect(TASK_FAIL_CODES.BAD_TASK.retry).toBe(false);
    expect(recoverTask(taskFail('GATE_FAILED')).retryable).toBe(true);
    expect(taskFail('BAD_TASK').code).toBe('BAD_TASK');
  });
});
