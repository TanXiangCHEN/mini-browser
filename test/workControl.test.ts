import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkControl, effectsForTool } from '../electron/work/control.mjs';
import {
  WORK_CHANNELS,
  createWorkRuntimeProvider,
  registerWorkHandlers,
} from '../electron/work/wire.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-control-'));
  roots.push(dir);
  return dir;
}

interface FakeRun {
  runId: string;
  status: string;
  config?: Record<string, unknown>;
  [key: string]: unknown;
}

function makeHarness(overrides: Record<string, unknown> = {}) {
  const events: Array<Record<string, any>> = [];
  const runs = new Map<string, FakeRun>();
  const runtimes = new Map<string, { runtime: any; rollback: any }>();
  const gatePendings: Array<Record<string, any>> = [];
  const gate = {
    state: vi.fn(() => ({ pendings: gatePendings.slice() })),
    confirm: vi.fn(async (input: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const idx = gatePendings.findIndex((p) => p.id === input.id);
      if (idx >= 0) gatePendings.splice(idx, 1);
      return { ok: true, id: input.id, code: 'OK', msg: '已执行' };
    }),
    reject: vi.fn((input: Record<string, unknown>): Record<string, unknown> => {
      const idx = gatePendings.findIndex((p) => p.id === input.id);
      if (idx >= 0) gatePendings.splice(idx, 1);
      return { ok: true, rejected: true, id: input.id };
    }),
  };
  const startRun = vi.fn(async ({ runId, config, convId }: any) => {
    runs.set(runId, {
      runId,
      status: 'running',
      config,
      convId,
      turnId: 't1',
      plan: [],
      stepIndex: 0,
      toolCalls: 0,
      approvals: 0,
    });
    return { ok: true, convId: convId || 'c-1' };
  });
  const provider = {
    getRuntime: (runId: string) => runtimes.get(runId) || null,
    listRuntimes: () => [...runtimes.keys()],
    getStore: () => ({ get: (runId: string) => runs.get(runId) || null }),
  };
  let clock = 1000;
  const control = createWorkControl({
    provider,
    gate,
    isEnabled: () => true,
    isolation: () => true,
    workspaceRootFor: () => 'D:\\repo',
    startRun,
    emit: (event: Record<string, any>) => events.push(event),
    now: () => clock,
    ...overrides,
  });
  return {
    control,
    gate,
    gatePendings,
    startRun,
    runs,
    runtimes,
    events,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('Task 13 工作控制面', () => {
  it('electron/work/wire.mjs 不出现裸 ipcMain.handle / ipcMain.on，工作 IPC 全部走 registerUiHandler', async () => {
    const src = readFileSync(join(ROOT, 'electron', 'work', 'wire.mjs'), 'utf8');
    expect(src).not.toMatch(/\bipcMain\s*\.\s*(handle|handleOnce|on|once|addListener)\b/);
    expect(src).toContain('registerWorkHandlers');
    expect([...WORK_CHANNELS]).toEqual([
      'work:start',
      'work:state',
      'work:pause',
      'work:resume',
      'work:stop',
      'work:approve',
      'work:reject',
      'work:rollback',
    ]);

    const registered: Array<{
      channel: string;
      handler: (event: unknown, arg?: unknown) => unknown;
    }> = [];
    const registerUiHandler = vi.fn((channel: string, handler: any) => {
      registered.push({ channel, handler });
    });
    const control = {
      start: vi.fn(async (input: any) => ({ ok: true, runId: 'run-1', echo: input })),
      state: vi.fn((runId: string) => ({ ok: true, runId })),
      pause: vi.fn((runId: string) => ({ ok: true, runId, status: 'paused' })),
      resume: vi.fn((runId: string) => ({ ok: true, runId, status: 'running' })),
      stop: vi.fn((runId: string) => ({ ok: true, runId, status: 'stopped' })),
      approve: vi.fn(async (input: any) => ({ ok: true, echo: input })),
      reject: vi.fn((input: any) => ({ ok: true, echo: input })),
      rollback: vi.fn((runId: string) => ({ ok: true, runId })),
    };
    const uiHandler = (fn: any) => async (event: any, arg: unknown) => {
      if (event?.trusted !== true) return { ok: false, error: 'untrusted sender' };
      return fn(arg || {}, 7);
    };
    registerWorkHandlers({ registerUiHandler, uiHandler, control });
    expect(registered.map((item) => item.channel)).toEqual([...WORK_CHANNELS]);
    expect(registerUiHandler).toHaveBeenCalledTimes(WORK_CHANNELS.length);

    const byChannel = Object.fromEntries(registered.map((item) => [item.channel, item.handler]));
    // 不可信来源：每个通道都必须被 uiHandler 挡下，控制面不被调用
    for (const channel of WORK_CHANNELS) {
      await expect(byChannel[channel]({ trusted: false }, {})).resolves.toEqual({
        ok: false,
        error: 'untrusted sender',
      });
    }
    expect(control.start).not.toHaveBeenCalled();

    await expect(byChannel['work:start']({ trusted: true }, { goal: '修测试' })).resolves.toEqual({
      ok: true,
      runId: 'run-1',
      echo: { goal: '修测试' },
    });
    expect(control.start).toHaveBeenCalledWith({ goal: '修测试' }, 7);
    await byChannel['work:state']({ trusted: true }, { runId: 'run-9' });
    expect(control.state).toHaveBeenCalledWith('run-9', 7);
    await byChannel['work:pause']({ trusted: true }, { runId: 'run-9' });
    await byChannel['work:resume']({ trusted: true }, { runId: 'run-9' });
    await byChannel['work:stop']({ trusted: true }, { runId: 'run-9' });
    await byChannel['work:rollback']({ trusted: true }, { runId: 'run-9' });
    expect(control.pause).toHaveBeenCalledWith('run-9');
    expect(control.resume).toHaveBeenCalledWith('run-9');
    expect(control.stop).toHaveBeenCalledWith('run-9');
    expect(control.rollback).toHaveBeenCalledWith('run-9');
    await byChannel['work:approve']({ trusted: true }, { id: 'c1', scope: 'once', token: 'tk' });
    expect(control.approve).toHaveBeenCalledWith({ id: 'c1', scope: 'once', token: 'tk' });
    await byChannel['work:reject']({ trusted: true }, { id: 'c1', reason: '不行' });
    expect(control.reject).toHaveBeenCalledWith({ id: 'c1', reason: '不行' });
  });

  it('start 归一化配置、拒绝非法组合与空目标，并在 runtime 接管前提供 preparing 状态', async () => {
    const disabled = makeHarness({ isEnabled: () => false });
    await expect(disabled.control.start({ goal: '做点事' })).resolves.toMatchObject({
      ok: false,
      code: 'WORK_DISABLED',
    });
    expect(disabled.startRun).not.toHaveBeenCalled();

    const h = makeHarness();
    await expect(h.control.start({ goal: '   ' })).resolves.toMatchObject({
      ok: false,
      code: 'EMPTY_GOAL',
    });
    await expect(
      h.control.start({ goal: '清理磁盘', sandbox: 'full-access', approval: 'never' }),
    ).resolves.toMatchObject({ ok: false, code: 'UNSAFE_APPROVAL' });
    await expect(
      h.control.start({ goal: '读文件', sandbox: 'read-only', desktop: 'write-approved' }),
    ).resolves.toMatchObject({ ok: false, code: 'READ_ONLY_DESKTOP_WRITE' });
    expect(h.startRun).not.toHaveBeenCalled();

    // 未知档位回落默认；工作区来自 workspaceRootFor
    const started = await h.control.start({
      goal: '定位并修复失败测试',
      sandbox: 'bogus',
      approval: 'bogus',
      network: 'bogus',
      desktop: 'bogus',
      reasoning: 'bogus',
    });
    expect(started.ok).toBe(true);
    expect(started.runId).toMatch(/^[a-zA-Z0-9_-]{1,80}$/);
    expect(started.convId).toBe('c-1');
    expect(h.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: started.runId,
        goal: '定位并修复失败测试',
        config: expect.objectContaining({
          workspaceRoot: 'D:\\repo',
          sandbox: 'workspace-write',
          approval: 'on-risk',
          network: 'off',
          desktop: 'off',
          reasoning: 'auto',
        }),
      }),
    );

    // startRun 里 runtime 尚未 begin 时：状态为 preparing 占位
    const pendingHarness = makeHarness({
      startRun: vi.fn(async () => ({ ok: true, convId: 'c-2' })),
    });
    const pending = await pendingHarness.control.start({ goal: '等待 runtime', reasoning: 'deep' });
    const st = pendingHarness.control.state(String(pending.runId), 1);
    expect(st).toMatchObject({
      ok: true,
      runId: pending.runId,
      state: expect.objectContaining({
        status: 'preparing',
        goalPreview: '等待 runtime',
        isolation: 'isolated',
        rolledBack: false,
        pending: [],
        config: expect.objectContaining({ reasoning: 'deep' }),
      }),
    });

    // startRun 失败：清理占位，不再能查到该 run
    const failing = makeHarness({
      startRun: vi.fn(async () => ({ ok: false, code: 'RUN_BUSY', error: '当前对话正在执行中' })),
    });
    await expect(failing.control.start({ goal: '冲突' })).resolves.toMatchObject({
      ok: false,
      code: 'RUN_BUSY',
    });
    expect(failing.control.activeIds()).toEqual([]);

    // state 不传 runId 时取窗口当前活动运行
    const active = makeHarness({ activeRun: () => ({ runId: 'run-active' }) });
    active.runs.set('run-active', { runId: 'run-active', status: 'paused' });
    expect(active.control.state('', 3)).toMatchObject({
      ok: true,
      runId: 'run-active',
      state: expect.objectContaining({ status: 'paused' }),
    });
    expect(active.control.state('bad id!')).toMatchObject({ ok: false, code: 'BAD_RUN_ID' });
    expect(active.control.state('run-missing')).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' });
  });

  it('runtime 事件去重后转发 work-event，并在状态类事件后补发完整 work-state', () => {
    const h = makeHarness({ changedFiles: () => [{ path: 'src/a.ts', change: 'modified' }] });
    h.runs.set('run-1', {
      runId: 'run-1',
      status: 'running',
      config: { sandbox: 'workspace-write' },
      plan: ['改代码'],
      stepIndex: 0,
      toolCalls: 1,
      approvals: 0,
    });
    h.control.onRuntimeEvent({ type: 'run-status', runId: 'run-1', code: 'running' });
    h.control.onRuntimeEvent({
      type: 'tool-end',
      runId: 'run-1',
      tool: 'workspace_read',
      code: 'OK',
    });
    // registry 与 runtime 会各发一次 tool-end：60ms 内同键去重
    h.advance(5);
    h.control.onRuntimeEvent({
      type: 'tool-end',
      runId: 'run-1',
      tool: 'workspace_read',
      code: 'OK',
    });
    h.advance(100);
    h.control.onRuntimeEvent({
      type: 'tool-end',
      runId: 'run-1',
      tool: 'workspace_read',
      code: 'OK',
    });

    const forwarded = h.events.filter((e) => e.type === 'work-event').map((e) => e.event);
    expect(forwarded.filter((e) => e.type === 'tool-end')).toHaveLength(2);
    const states = h.events.filter((e) => e.type === 'work-state');
    expect(states.length).toBeGreaterThanOrEqual(1);
    expect(states[0]).toMatchObject({
      runId: 'run-1',
      state: expect.objectContaining({
        status: 'running',
        isolation: 'isolated',
        changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
        pending: [],
      }),
    });

    // 非隔离环境或 full-access 档 → guarded
    const guarded = makeHarness({ isolation: () => false });
    guarded.runs.set('run-2', {
      runId: 'run-2',
      status: 'running',
      config: { sandbox: 'workspace-write' },
    });
    expect(guarded.control.state('run-2').state).toMatchObject({ isolation: 'guarded' });
    const full = makeHarness();
    full.runs.set('run-3', {
      runId: 'run-3',
      status: 'running',
      config: { sandbox: 'full-access' },
    });
    expect(full.control.state('run-3').state).toMatchObject({ isolation: 'guarded' });
  });

  it('cliGate 待确认事件转成带预览与 token 的 work-approval，且只处理工作运行的 pending', () => {
    const h = makeHarness();
    h.runs.set('run-7', {
      runId: 'run-7',
      status: 'waiting-approval',
      config: { sandbox: 'workspace-write', workspaceRoot: 'D:\\repo' },
    });
    const pending = {
      id: 'c31',
      runId: 'run-7',
      origin: 'work:run-7',
      app: 'workspace-process',
      cmd: 'npm test',
      cmdText: 'npm test',
      label: '运行命令：npm test',
      mutating: true,
      reason: '项目命令会以当前用户权限执行',
      token: 'tk-31',
      expiresAt: 123456,
    };
    h.gatePendings.push(pending);
    h.control.onGateEvent({ type: 'cli-confirm', phase: 'pending', ...pending });

    const card = h.events.find((e) => e.type === 'work-approval');
    expect(card).toMatchObject({
      id: 'c31',
      runId: 'run-7',
      token: 'tk-31',
      expiresAt: 123456,
      preview: {
        toolName: 'process_run',
        command: 'npm test',
        cwd: 'D:\\repo',
        effects: ['process', 'fs.write'],
      },
    });
    const state = h.events.filter((e) => e.type === 'work-state').at(-1);
    expect(state?.state?.pending).toHaveLength(1);

    // 非 pending 阶段、无 runId、非 run-* 的 runId 都不转成审批卡
    const before = h.events.length;
    h.control.onGateEvent({ type: 'cli-confirm', phase: 'done', id: 'c31', runId: 'run-7' });
    h.control.onGateEvent({ type: 'cli-confirm', phase: 'pending', id: 'c32', runId: '' });
    h.control.onGateEvent({
      type: 'cli-confirm',
      phase: 'pending',
      id: 'c33',
      runId: 'not a run id!',
    });
    h.control.onGateEvent({ type: 'notice', code: 'X', runId: 'run-7' });
    expect(h.events.length).toBe(before);

    expect(effectsForTool('process_run')).toEqual(['process']);
    expect(effectsForTool('desktop_click')).toEqual(['desktop']);
    expect(effectsForTool('workspace_apply_patch')).toEqual(['fs.write']);
    expect(effectsForTool('workspace_read')).toEqual(['fs.read']);
    expect(effectsForTool('unknown_tool')).toEqual([]);
  });

  it('approve / reject 只处理工作运行 pending，approve 严格带 approve:true、scope、token 与 origin', async () => {
    const h = makeHarness();
    await expect(h.control.approve({ id: '' })).resolves.toMatchObject({
      ok: false,
      code: 'BAD_APPROVAL_ID',
    });
    await expect(h.control.approve({ id: 'c99', token: 'x' })).resolves.toMatchObject({
      ok: false,
      code: 'APPROVAL_NOT_FOUND',
    });
    expect(h.gate.confirm).not.toHaveBeenCalled();

    // 非工作运行的 pending（例如 aichat 浏览器动作通道）不允许从工作控制面确认
    h.gatePendings.push({ id: 'c40', origin: 'aichat:1', runId: '', app: 'browser' });
    await expect(h.control.approve({ id: 'c40', token: 'x' })).resolves.toMatchObject({
      ok: false,
      code: 'APPROVAL_NOT_WORK',
    });
    expect(h.gate.confirm).not.toHaveBeenCalled();
    expect(h.control.reject({ id: 'c40', reason: '不' })).toMatchObject({
      ok: false,
      code: 'APPROVAL_NOT_WORK',
    });
    expect(h.gate.reject).not.toHaveBeenCalled();

    h.gatePendings.push({
      id: 'c41',
      origin: 'work:run-8',
      runId: 'run-8',
      app: 'workspace-patch',
      mutating: true,
      token: 'tk-41',
    });
    h.runs.set('run-8', {
      runId: 'run-8',
      status: 'waiting-approval',
      config: { workspaceRoot: 'D:\\repo' },
    });
    await expect(
      h.control.approve({ id: 'c41', scope: 'session', token: 'tk-41' }),
    ).resolves.toMatchObject({ ok: true, id: 'c41', scope: 'session' });
    expect(h.gate.confirm).toHaveBeenCalledWith({
      id: 'c41',
      approve: true,
      scope: 'session',
      token: 'tk-41',
      origin: 'work:run-8',
    });

    // scope 非法值回落 once
    h.gate.confirm.mockClear();
    h.gatePendings.push({
      id: 'c41',
      origin: 'work:run-8',
      runId: 'run-8',
      app: 'workspace-patch',
      mutating: true,
      token: 'tk-41',
    });
    await h.control.approve({ id: 'c41', scope: 'forever', token: 'tk-41' });
    expect(h.gate.confirm).toHaveBeenCalledWith(expect.objectContaining({ scope: 'once' }));

    // 闸拒绝（token 不匹配 / 已过期）时如实返回错误码，不吞掉
    h.gatePendings.push({
      id: 'c41',
      origin: 'work:run-8',
      runId: 'run-8',
      app: 'workspace-patch',
      mutating: true,
      token: 'tk-41',
    });
    h.gate.confirm.mockResolvedValueOnce({
      ok: false,
      code: 'CONFIRM_MISMATCH',
      error: '确认被拒绝或凭据不匹配，命令保持待确认',
    });
    await expect(h.control.approve({ id: 'c41', token: 'wrong' })).resolves.toMatchObject({
      ok: false,
      code: 'CONFIRM_MISMATCH',
    });
    h.gatePendings.splice(
      h.gatePendings.findIndex((p) => p.id === 'c41'),
      1,
    );

    // reject
    h.gatePendings.push({
      id: 'c42',
      origin: 'work:run-8',
      runId: 'run-8',
      app: 'workspace-patch',
      mutating: true,
    });
    expect(h.control.reject({ id: 'c42', reason: '   ' })).toMatchObject({
      ok: true,
      id: 'c42',
      rejected: true,
    });
    expect(h.gate.reject).toHaveBeenCalledWith({ id: 'c42', reason: '用户拒绝' });
    expect(h.control.reject({ id: 'c42' })).toMatchObject({
      ok: false,
      code: 'APPROVAL_NOT_FOUND',
    });
  });

  it('pause / resume / stop 优先驱动持有运行的会话，否则退回 runtime；未知 runId 如实报错', () => {
    const h = makeHarness();
    const session = {
      pause: vi.fn((): Record<string, unknown> => ({ ok: true, paused: true })),
      resume: vi.fn((): Record<string, unknown> => ({ ok: true, paused: false })),
      stop: vi.fn(),
    };
    const withSession = makeHarness({
      findSession: (runId: string) => (runId === 'run-1' ? session : null),
    });
    withSession.runs.set('run-1', { runId: 'run-1', status: 'running' });

    expect(withSession.control.pause('run-1')).toMatchObject({
      ok: true,
      runId: 'run-1',
      status: 'paused',
    });
    expect(session.pause).toHaveBeenCalledTimes(1);
    expect(withSession.control.resume('run-1')).toMatchObject({
      ok: true,
      runId: 'run-1',
      status: 'running',
    });
    expect(session.resume).toHaveBeenCalledTimes(1);
    expect(withSession.control.stop('run-1')).toMatchObject({
      ok: true,
      runId: 'run-1',
      status: 'stopped',
    });
    expect(session.stop).toHaveBeenCalledTimes(1);

    session.pause.mockReturnValueOnce({ ok: false, error: '当前没有进行中的任务' });
    expect(withSession.control.pause('run-1')).toMatchObject({
      ok: false,
      code: 'RUN_NOT_RUNNING',
    });

    // 没有会话时走 runtime 实例
    const runtime = {
      pause: vi.fn((): Record<string, unknown> => ({ ok: true, status: 'paused' })),
      resume: vi.fn((): Record<string, unknown> => ({ ok: true, status: 'running' })),
      stop: vi.fn((): Record<string, unknown> => ({ ok: true, status: 'stopped' })),
    };
    h.runtimes.set('run-2', { runtime, rollback: null });
    h.runs.set('run-2', { runId: 'run-2', status: 'running' });
    expect(h.control.pause('run-2')).toMatchObject({ ok: true, status: 'paused' });
    expect(runtime.pause).toHaveBeenCalledWith('run-2');
    expect(h.control.resume('run-2')).toMatchObject({ ok: true, status: 'running' });
    expect(runtime.resume).toHaveBeenCalledWith('run-2');
    expect(h.control.stop('run-2')).toMatchObject({ ok: true, status: 'stopped' });
    expect(runtime.stop).toHaveBeenCalledWith('run-2', '用户停止');

    runtime.pause.mockReturnValueOnce({
      ok: false,
      code: 'RUN_NOT_RUNNING',
      error: '运行不在执行态',
    });
    expect(h.control.pause('run-2')).toMatchObject({ ok: false, code: 'RUN_NOT_RUNNING' });

    expect(h.control.pause('run-nope')).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' });
    expect(h.control.pause('../x')).toMatchObject({ ok: false, code: 'BAD_RUN_ID' });
    expect(h.control.resume('run-nope')).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' });
    expect(h.control.stop('run-nope')).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' });
  });

  it('rollback 只对已结束且有回滚入口的运行生效，回滚后状态标记 rolledBack 并拒绝重复回滚', () => {
    const rollback = vi.fn((runId: string) => ({
      ok: true,
      runId,
      transactions: 1,
      restored: ['src/a.ts'],
      removed: [],
      skipped: [],
      errors: [],
    }));
    const h = makeHarness();
    h.runtimes.set('run-5', { runtime: {}, rollback });
    h.runs.set('run-5', { runId: 'run-5', status: 'running' });
    expect(h.control.rollback('run-5')).toMatchObject({ ok: false, code: 'RUN_ACTIVE' });
    expect(rollback).not.toHaveBeenCalled();

    h.runs.set('run-5', { runId: 'run-5', status: 'done' });
    const done = h.control.rollback('run-5');
    expect(done).toMatchObject({ ok: true, runId: 'run-5', rollback: { restored: ['src/a.ts'] } });
    expect(rollback).toHaveBeenCalledWith('run-5');
    expect(h.control.state('run-5').state).toMatchObject({ rolledBack: true });
    expect(h.control.rollback('run-5')).toMatchObject({ ok: false, code: 'ALREADY_ROLLED_BACK' });

    h.runs.set('run-6', { runId: 'run-6', status: 'failed' });
    expect(h.control.rollback('run-6')).toMatchObject({ ok: false, code: 'ROLLBACK_UNAVAILABLE' });
    h.runtimes.set('run-6', {
      runtime: {},
      rollback: () => ({ ok: false, code: 'ROLLBACK_FAILED', error: '备份缺失' }),
    });
    expect(h.control.rollback('run-6')).toMatchObject({ ok: false, code: 'ROLLBACK_FAILED' });
    expect(h.control.rollback('run-none')).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' });
  });

  it('provider 在 begin 时按 runId 登记 runtime 与 rollback 入口，控制面可直接查询与回滚', async () => {
    const dir = tempDir();
    const workspace = tempDir();
    const events: Array<Record<string, unknown>> = [];
    const provider = createWorkRuntimeProvider({
      dir,
      approval: {
        submitAwait: async () => ({ confirmed: true }),
        submitPending: () => ({ ok: true }),
        cancelRun: () => ({ ok: true }),
      },
      events: { emit: (event: Record<string, unknown>) => events.push(event) },
      extensionFactories: [
        () => ({
          extensions: [],
          services: {
            rollback: (runId: string) => ({
              ok: true,
              runId,
              transactions: 1,
              restored: ['a.ts'],
              removed: [],
              skipped: [],
              errors: [],
            }),
          },
        }),
      ],
    });
    const runtime = provider.createRuntime({
      config: {
        version: 1,
        workspaceRoot: workspace,
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'auto',
      },
      dispatcher: { execute: async () => ({ ok: true }) },
    });
    const begun = runtime.begin({
      runId: 'run-provider-1',
      convId: 'c1',
      turnId: 't1',
      goalPreview: '演示',
      config: {
        version: 1,
        workspaceRoot: workspace,
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'auto',
      },
    });
    expect(begun).toMatchObject({ runId: 'run-provider-1', status: 'running' });
    expect(provider.listRuntimes()).toContain('run-provider-1');
    const entry = provider.getRuntime('run-provider-1');
    expect(entry?.runtime).toBe(runtime);
    expect(typeof entry?.rollback).toBe('function');
    expect(provider.getRuntime('run-missing')).toBeNull();
    expect(events.some((e) => e.type === 'run-start' && e.runId === 'run-provider-1')).toBe(true);

    const control = createWorkControl({
      provider,
      gate: {
        state: () => ({ pendings: [] }),
        confirm: async () => ({ ok: true }),
        reject: () => ({ ok: true }),
      },
      isolation: () => true,
      changedFiles: () => [{ path: 'a.ts', change: 'modified' }],
    });
    expect(control.state('run-provider-1')).toMatchObject({
      ok: true,
      state: expect.objectContaining({
        status: 'running',
        isolation: 'isolated',
        goalPreview: '演示',
      }),
    });
    expect(control.pause('run-provider-1')).toMatchObject({ ok: true, status: 'paused' });
    expect(control.state('run-provider-1').state).toMatchObject({ status: 'paused' });
    expect(control.resume('run-provider-1')).toMatchObject({ ok: true, status: 'running' });
    runtime.finish('run-provider-1', { status: 'done' });
    expect(control.state('run-provider-1').state).toMatchObject({ status: 'done' });
    expect(control.rollback('run-provider-1')).toMatchObject({
      ok: true,
      runId: 'run-provider-1',
      rollback: { restored: ['a.ts'] },
    });
    expect(control.state('run-provider-1').state).toMatchObject({ rolledBack: true });
    expect(control.activeIds()).toContain('run-provider-1');
  });
});
