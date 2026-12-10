import { describe, expect, it } from 'vitest';
import { createRunRegistry, MAX_RUNS } from '../electron/manager/run-registry.mjs';
import { createOrchestrator } from '../electron/manager/orchestrator.mjs';
import { createMemoryStore } from '../electron/manager/store.mjs';

const ctx = (groupId: string) => ({ groupId, lastSummary: null, timer: null });

describe('M7 多群并发隔离', () => {
  it('不同 runId 的 ctx 彼此隔离，互不覆盖', () => {
    const reg = createRunRegistry();
    expect(reg.add('run-a', ctx('群A'))).toBe('run-a');
    expect(reg.add('run-b', ctx('群B'))).toBe('run-b');
    expect(reg.size()).toBe(2);
    expect(reg.resolve('run-a')?.ctx.groupId).toBe('群A');
    expect(reg.resolve('run-b')?.ctx.groupId).toBe('群B');
  });

  it('不传 runId 取最近启动的 active', () => {
    const reg = createRunRegistry();
    reg.add('run-a', ctx('群A'));
    reg.add('run-b', ctx('群B'));
    expect(reg.resolve(undefined)?.id).toBe('run-b');
  });

  it('删除 active 后回退到剩余 run，全部删除后为 null', () => {
    const reg = createRunRegistry();
    reg.add('a', ctx('A'));
    reg.add('b', ctx('B'));
    expect(reg.remove('b')).toBe(true);
    expect(reg.resolve(undefined)?.id).toBe('a');
    reg.remove('a');
    expect(reg.resolve(undefined)).toBeNull();
  });

  it('并发上限 fail-closed，拒绝超额与重复 id', () => {
    const reg = createRunRegistry({ maxRuns: 2 });
    reg.add('1', ctx('1'));
    reg.add('2', ctx('2'));
    expect(reg.add('3', ctx('3'))).toBeNull();
    expect(reg.add('1', ctx('dup'))).toBeNull();
    expect(reg.size()).toBe(2);
  });

  it('两个 orchestrator 实例各跑各的 runId，状态不串', async () => {
    const plans: Record<string, any> = {
      A: [{ id: 'a1', title: '群A任务', channel: 'local' }],
      B: [{ id: 'b1', title: '群B任务', channel: 'local' }],
    };
    const store = createMemoryStore(); // 两个 run 共享同一 store，验证按 runId 隔离
    const make = (tag: string) => {
      return createOrchestrator({
        store,
        planner: { plan: async () => plans[tag] },
        executor: {
          dispatch: async () => ({ ok: true, channel: 'local' }),
          collect: async () => null,
          finalize: async () => ({ ok: true }),
        },
        reviewer: { review: async () => ({ verdict: 'pass' }) },
        idGen: () => 'run-' + tag,
        limits: { defaultDurationMs: 3_600_000 },
      });
    };
    const a = make('A');
    const b = make('B');
    const sa = a.start({ goal: 'A 目标', groupId: '群A' });
    const sb = b.start({ goal: 'B 目标', groupId: '群B' });
    expect(sa.runId).toBe('run-A');
    expect(sb.runId).toBe('run-B');
    await Promise.all([a.tick(), b.tick()]);
    expect(a.state().goal).toBe('A 目标');
    expect(b.state().goal).toBe('B 目标');
    expect(a.state().groupId).toBe('群A');
    expect(b.state().groupId).toBe('群B');
  });

  it('wire 使用统一并发上限常量', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const wire = require('node:fs').readFileSync('electron/manager/wire.mjs', 'utf8');
    expect(wire).toContain('import { MAX_RUNS } from "./run-registry.mjs"');
    expect(wire).toContain('runs.set(id, ctx)');
    expect(wire).toContain('for (const ctx of runs.values()) stopTimer(ctx)');
    expect(MAX_RUNS).toBeGreaterThanOrEqual(2);
  });
});
