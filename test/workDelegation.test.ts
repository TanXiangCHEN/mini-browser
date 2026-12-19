import { describe, expect, it } from 'vitest';
import {
  DELEGATION_LIMITS,
  allocateWorktree,
  canonicalPath,
  checkPermissionEscalation,
  createDelegation,
  pathsOverlap,
} from '../electron/work/delegation.mjs';
import { createOrchestrator } from '../electron/manager/orchestrator.mjs';

const PARENT = {
  workspaceRoot: 'C:\\work',
  sandbox: 'full-access',
  approval: 'always',
  network: 'on',
  desktop: 'write-approved',
};

function childConfig(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...PARENT, ...over };
}

function makeDelegation(extra: Record<string, unknown> = {}) {
  let clock = 1000;
  let seq = 0;
  return createDelegation({
    platform: 'win32',
    root: 'C:\\work',
    now: () => (clock += 1),
    idGen: (kind: string) => `${kind}-${(seq += 1)}`,
    ...extra,
  });
}

describe('Task 14 多智能体委派（U6）', () => {
  it('规则1 权限不升级：更宽松的子配置被拒绝，等权/更严放行', () => {
    const d = makeDelegation();
    const escalated = d.start({
      parentRunId: 'P',
      goal: '做点事',
      parentConfig: PARENT,
      config: childConfig({ sandbox: 'read-only', approval: 'never' }),
    });
    expect(escalated.ok).toBe(false);
    expect(escalated.code).toBe('PERMISSION_ESCALATION');
    expect(escalated.escalated[0].dimension).toBe('approval');

    const parentOff = childConfig({ network: 'off' });
    expect(
      d.start({
        parentRunId: 'P',
        goal: 'net-on',
        parentConfig: parentOff,
        config: childConfig({ network: 'on' }),
      }).code,
    ).toBe('PERMISSION_ESCALATION');
    expect(
      d.start({
        parentRunId: 'P',
        goal: 'net-off',
        parentConfig: parentOff,
        config: childConfig({ network: 'off' }),
      }).ok,
    ).toBe(true);

    expect(
      d.start({
        parentRunId: 'P',
        goal: 'stricter',
        parentConfig: PARENT,
        config: childConfig({ sandbox: 'read-only', approval: 'always' }),
      }).ok,
    ).toBe(true);
  });

  it('规则1 未知枚举值 fail-closed', () => {
    const d = makeDelegation();
    const r = d.start({
      parentRunId: 'P',
      goal: 'x',
      parentConfig: PARENT,
      config: childConfig({ sandbox: 'god-mode' }),
    });
    expect(r.code).toBe('PERMISSION_ESCALATION');
    expect(checkPermissionEscalation(PARENT, null).code).toBe('PERMISSION_ESCALATION');
  });

  it('规则2 同工作区写路径重叠 → FILE_CLAIM_CONFLICT；独立 worktree 消除冲突', () => {
    const d = makeDelegation();
    expect(
      d.start({
        parentRunId: 'P',
        goal: '1',
        parentConfig: PARENT,
        config: childConfig(),
        writePaths: ['C:\\work\\src'],
      }).ok,
    ).toBe(true);
    const overlap = d.start({
      parentRunId: 'P',
      goal: '2',
      parentConfig: PARENT,
      config: childConfig(),
      writePaths: ['C:\\work\\src\\index.js'],
    });
    expect(overlap.code).toBe('FILE_CLAIM_CONFLICT');

    const separate = d.start({
      parentRunId: 'P',
      goal: '3',
      parentConfig: PARENT,
      config: childConfig(),
      worktree: 'C:\\work\\.worktrees\\child2',
      writePaths: ['C:\\work\\src\\index.js'],
    });
    expect(separate.ok).toBe(true);
    expect(allocateWorktree('C:\\work', 'child2')).toBe('c:/work\\.worktrees\\child2');

    expect(
      d.start({
        parentRunId: 'P',
        goal: '4',
        parentConfig: PARENT,
        config: childConfig(),
        writePaths: ['C:\\work\\other.js'],
      }).ok,
    ).toBe(true);
  });

  it('规则3 父停止级联取消全部后代并触发 model/approval/process handle', () => {
    const d = makeDelegation();
    const fired: string[] = [];
    const handles = {
      model: [({ phase }: { phase: string }) => fired.push('model:' + phase)],
      approval: [({ phase }: { phase: string }) => fired.push('approval:' + phase)],
      process: [({ phase }: { phase: string }) => fired.push('process:' + phase)],
    };
    d.start({ parentRunId: 'P', goal: 'c1', parentConfig: PARENT, config: childConfig(), handles });
    d.start({ parentRunId: 'P', goal: 'c2', parentConfig: PARENT, config: childConfig(), handles });
    const r = d.cancelParent('P', 'user-stop');
    expect(r.ok).toBe(true);
    expect(r.cancelled).toHaveLength(2);
    expect(fired.filter((x) => x === 'model:model')).toHaveLength(2);
    expect(fired.filter((x) => x === 'approval:approval')).toHaveLength(2);
    expect(fired.filter((x) => x === 'process:process')).toHaveLength(2);
    expect(d.snapshot().runs.filter((x) => x.status === 'interrupted')).toHaveLength(2);
  });

  it('规则3 多级嵌套后代同样被级联取消', () => {
    const d = makeDelegation();
    let fires = 0;
    const handles = { process: [() => (fires += 1)] };
    d.start({
      parentRunId: 'P',
      goal: 'c1',
      parentConfig: PARENT,
      config: childConfig(),
      handles,
      runId: 'c1',
    });
    d.start({
      parentRunId: 'c1',
      goal: 'grand',
      parentConfig: PARENT,
      config: childConfig(),
      handles,
    });
    expect(d.cancelParent('P').cancelled).toHaveLength(2);
    expect(fires).toBe(2);
  });

  it('规则4 并发上限含父 4（子 3），结束后释放名额', () => {
    const d = makeDelegation({ maxConcurrentIncludingParent: 4 });
    expect(d.limits()).toEqual({ maxConcurrent: 4, childSlots: 3 });
    for (let i = 0; i < 3; i += 1) {
      expect(
        d.start({
          parentRunId: 'P',
          goal: 'g' + i,
          parentConfig: PARENT,
          config: childConfig(),
          writePaths: [`C:\\work\\f${i}.js`],
        }).ok,
      ).toBe(true);
    }
    expect(
      d.start({
        parentRunId: 'P',
        goal: 'g4',
        parentConfig: PARENT,
        config: childConfig(),
        writePaths: ['C:\\work\\f4.js'],
      }).code,
    ).toBe('CONCURRENCY_LIMIT');
    const first = d.snapshot().runs[0];
    d.finish(first.runId, { ok: true });
    expect(d.snapshot().active).toBe(2);
    expect(
      d.start({
        parentRunId: 'P',
        goal: 'g5',
        parentConfig: PARENT,
        config: childConfig(),
        writePaths: ['C:\\work\\f5.js'],
      }).ok,
    ).toBe(true);
  });

  it('规则5 敏感动作 reviewer 不得自批；非敏感或不同 reviewer 放行', () => {
    const d = makeDelegation();
    const r = d.start({
      parentRunId: 'P',
      goal: 'g',
      parentConfig: PARENT,
      config: childConfig(),
      authorId: 'alice',
      reviewerId: 'alice',
    });
    const self = d.submitReview({ runId: r.runId, reviewerId: 'alice', sensitive: true });
    expect(self.code).toBe('REVIEWER_SELF_APPROVAL');
    expect(d.status(r.runId).review).toBeNull();
    expect(d.submitReview({ runId: r.runId, reviewerId: 'alice', sensitive: false }).ok).toBe(true);

    const r2 = d.start({
      parentRunId: 'P',
      goal: 'g2',
      parentConfig: PARENT,
      config: childConfig(),
      authorId: 'alice',
      reviewerId: 'bob',
    });
    expect(d.submitReview({ runId: r2.runId, reviewerId: 'bob', sensitive: true }).ok).toBe(true);
  });

  it('路径正规化：win32 大小写不敏感与目录前缀判定', () => {
    expect(canonicalPath('c:\\WORK\\a/b\\', { platform: 'win32' })).toBe('c:/work/a/b');
    expect(pathsOverlap('C:\\WORK\\A', 'c:\\work\\a', { platform: 'win32' })).toBe(true);
    expect(pathsOverlap('c:\\work\\a', 'C:/WORK/a/b', { platform: 'win32' })).toBe(true);
    expect(pathsOverlap('c:\\work\\a', 'c:\\work\\ab', { platform: 'win32' })).toBe(false);
    expect(DELEGATION_LIMITS.DEFAULT_CONCURRENT_INCLUDING_PARENT).toBe(4);
  });

  it('非法参数 fail-closed', () => {
    const d = makeDelegation();
    expect(d.start(null).code).toBe('BAD_DELEGATION_ARGS');
    expect(d.start({ goal: '' }).code).toBe('BAD_GOAL');
    expect(d.start({ goal: 'x', writePaths: 'not-array' }).code).toBe('BAD_WRITE_PATHS');
    expect(d.cancelChild('nope').code).toBe('NO_SUCH_RUN');
    expect(d.submitReview({ runId: 'nope', reviewerId: 'x' }).code).toBe('NO_SUCH_RUN');
  });

  it('orchestrator 注入 delegation 时 stop 级联取消；未注入行为不变', () => {
    let cancelled: { id: string; reason: string } | null = null;
    const orch = createOrchestrator({
      delegation: {
        cancelParent: (id: string, reason: string) => {
          cancelled = { id, reason };
        },
      },
      now: () => Date.now(),
    });
    orch.start({ goal: '父任务', durationMs: 5 * 60 * 1000 });
    orch.stop('human', 'immediate');
    expect(cancelled).not.toBeNull();
    expect(cancelled!.reason).toMatch(/parent-stop/);

    const plain = createOrchestrator({ now: () => Date.now() });
    const snap = plain.start({ goal: '父任务', durationMs: 5 * 60 * 1000 });
    expect(snap.status).toBe('planning');
    expect(plain.stop('human', 'immediate').status).toBe('done');
  });
});
