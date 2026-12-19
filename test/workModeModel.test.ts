import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { REASONING_BUDGETS } from '../electron/aichat/reasoning.mjs';

const require = createRequire(import.meta.url);
const MODEL = require('../app/work-mode-model.cjs') as {
  REASONING_BUDGETS: Record<string, { rounds: number; contextLines: number; timeoutMs: number }>;
  cleanText: (value: unknown, limit?: number) => string;
  reasoningCompatibility: (capability: unknown) => {
    native: boolean;
    adapter: string;
    label: string;
    detail: string;
    levels: string[];
  };
  reasoningBudget: (
    level: string,
  ) => { rounds: number; contextLines: number; timeoutMs: number } | null;
  projectConfigChoices: (
    input?: Record<string, unknown>,
    capability?: unknown,
  ) => {
    ok: boolean;
    code: string;
    error: string;
    config: Record<string, string>;
    groups: Array<{
      key: string;
      label: string;
      value: string;
      options: Array<{ value: string; label: string; disabled?: boolean }>;
    }>;
    compatibility: { native: boolean; label: string };
    budget: { rounds: number } | null;
    warnings: Array<{ code: string; level: string; text: string }>;
    errors: Array<{ code: string; text: string }>;
  };
  projectWorkState: (state?: Record<string, unknown>) => any;
  projectWorkEvent: (event?: unknown) => any;
  projectWorkTimeline: (events: unknown[], limit?: number) => any[];
  projectApproval: (input: unknown) => any;
  projectVerification: (record: unknown) => any;
};

describe('Task 13 工作模式纯模型', () => {
  it('推理预算与主进程 reasoning.mjs 保持一致', () => {
    for (const level of ['fast', 'balanced', 'deep']) {
      expect(MODEL.REASONING_BUDGETS[level].rounds).toBe(REASONING_BUDGETS[level as 'fast'].rounds);
      expect(MODEL.REASONING_BUDGETS[level].contextLines).toBe(
        REASONING_BUDGETS[level as 'fast'].contextLines,
      );
      expect(MODEL.REASONING_BUDGETS[level].timeoutMs).toBe(
        REASONING_BUDGETS[level as 'fast'].timeoutMs,
      );
      expect(MODEL.reasoningBudget(level)).toEqual({
        rounds: REASONING_BUDGETS[level as 'fast'].rounds,
        contextLines: REASONING_BUDGETS[level as 'fast'].contextLines,
        timeoutMs: REASONING_BUDGETS[level as 'fast'].timeoutMs,
      });
    }
    expect(MODEL.reasoningBudget('auto')).toBeNull();
  });

  it('未知连接只显示「仅调整运行强度」，声明适配器才显示原生参数', () => {
    expect(MODEL.reasoningCompatibility(null)).toMatchObject({
      native: false,
      adapter: 'none',
      label: '仅调整运行强度',
    });
    expect(MODEL.reasoningCompatibility({ reasoning: { adapter: 'none' } }).native).toBe(false);
    const native = MODEL.reasoningCompatibility({
      reasoning: { adapter: 'openai-effort', field: 'reasoning_effort', levels: { deep: 'high' } },
    });
    expect(native.native).toBe(true);
    expect(native.adapter).toBe('openai-effort');
    expect(native.label).not.toContain('仅调整运行强度');
    expect(native.levels).toEqual(['deep']);
  });

  it('任务启动区归一化默认配置并给出兼容性与风险提示', () => {
    const view = MODEL.projectConfigChoices({}, null);
    expect(view.ok).toBe(true);
    expect(view.config).toEqual({
      sandbox: 'workspace-write',
      approval: 'on-risk',
      network: 'off',
      networkEffective: 'off',
      desktop: 'off',
      reasoning: 'auto',
    });
    expect(view.groups.map((g) => g.key)).toEqual([
      'sandbox',
      'approval',
      'network',
      'desktop',
      'reasoning',
    ]);
    expect(view.compatibility.label).toBe('仅调整运行强度');
    expect(view.warnings).toEqual([]);
    // U7-①：allowlist 暂不支持，投影为 effective=off 并给出回落警告。
    const allowlist = MODEL.projectConfigChoices({ network: 'allowlist' }, null);
    expect(allowlist.ok).toBe(true);
    expect(allowlist.config.networkEffective).toBe('off');
    expect(allowlist.warnings.map((w) => w.code)).toContain('NETWORK_ALLOWLIST_FALLBACK');
    const allowlistGroup = allowlist.groups.find((g) => g.key === 'network')!;
    expect(allowlistGroup.options.find((o) => o.value === 'allowlist')!.label).toContain('暂不支持');
  });

  it('非法组合被拒绝，并禁用对应选项', () => {
    const unsafe = MODEL.projectConfigChoices({ sandbox: 'full-access', approval: 'never' });
    expect(unsafe.ok).toBe(false);
    expect(unsafe.code).toBe('UNSAFE_APPROVAL');
    const approvalGroup = unsafe.groups.find((g) => g.key === 'approval')!;
    expect(approvalGroup.options.find((o) => o.value === 'never')!.disabled).toBe(true);
    expect(unsafe.warnings.some((w) => w.code === 'FULL_ACCESS')).toBe(true);

    const readOnly = MODEL.projectConfigChoices({
      sandbox: 'read-only',
      desktop: 'write-approved',
    });
    expect(readOnly.ok).toBe(false);
    expect(readOnly.code).toBe('READ_ONLY_DESKTOP_WRITE');
    const desktopGroup = readOnly.groups.find((g) => g.key === 'desktop')!;
    expect(desktopGroup.options.find((o) => o.value === 'write-approved')!.disabled).toBe(true);

    const network = MODEL.projectConfigChoices({ network: 'on', desktop: 'read' });
    expect(network.ok).toBe(true);
    expect(network.warnings.map((w) => w.code)).toEqual(['NETWORK_ON', 'DESKTOP_ON']);
  });

  it('把运行状态投影成四区视图：计划、控制可用性、隔离文案与风险徽标', () => {
    const running = MODEL.projectWorkState({
      runId: 'run-1',
      status: 'running',
      goalPreview: '修复失败的单元测试',
      plan: ['读取 AGENTS.md', '定位失败测试', '修改并验证'],
      stepIndex: 1,
      toolCalls: 3,
      approvals: 1,
      config: {
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'balanced',
      },
      isolation: 'guarded',
      verification: { status: 'not-run', source: 'none', commands: [] },
    });
    expect(running.statusLabel).toBe('执行中');
    expect(running.plan.map((p: any) => p.state)).toEqual(['done', 'current', 'todo']);
    expect(running.controls).toEqual({
      canPause: true,
      canResume: false,
      canStop: true,
      canRollback: false,
    });
    expect(running.sandbox.isolationLabel).toBe('受控执行');
    expect(running.reasoning).toMatchObject({ level: 'balanced', label: '均衡' });
    expect(running.reasoning.budget.rounds).toBe(10);
    expect(running.risk).toEqual([]);

    const done = MODEL.projectWorkState({
      runId: 'run-2',
      status: 'done',
      changedFiles: [{ path: 'src/a.ts', change: 'modified' }, 'src/b.ts'],
      toolCalls: 4,
      config: {
        sandbox: 'full-access',
        approval: 'on-risk',
        network: 'on',
        desktop: 'off',
        reasoning: 'deep',
      },
      isolation: 'isolated',
      verification: {
        status: 'failed',
        source: 'package',
        commands: [
          { label: 'npm run test', exitCode: 1, durationMs: 1200 },
          { label: 'npm run typecheck', exitCode: 0 },
        ],
      },
    });
    expect(done.controls).toEqual({
      canPause: false,
      canResume: false,
      canStop: false,
      canRollback: true,
    });
    expect(done.sandbox.isolationLabel).toBe('已隔离');
    expect(done.changedFiles).toHaveLength(2);
    expect(done.changedFiles[0]).toMatchObject({ path: 'src/a.ts', changeLabel: '修改' });
    expect(done.verification).toMatchObject({
      status: 'failed',
      label: '验证失败',
      summary: '1/2 项通过',
    });
    expect(done.risk.map((r: any) => r.label)).toEqual(['完整权限', '网络开启', '验证失败']);
    expect(done.risk[0].level).toBe('high');
  });

  it('未验证但有改动时给出风险徽标，暂停态可恢复不可暂停', () => {
    const paused = MODEL.projectWorkState({
      runId: 'run-3',
      status: 'paused',
      changedFiles: ['src/a.ts'],
      config: {
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'fast',
      },
    });
    expect(paused.controls).toMatchObject({ canPause: false, canResume: true, canStop: true });
    expect(paused.risk.map((r: any) => r.label)).toContain('未运行验证');
  });

  it('事件投影：审批卡包含工具名与影响，不含令牌明文的展示文案', () => {
    const view = MODEL.projectWorkEvent({
      type: 'work-approval',
      id: 'c12',
      runId: 'run-1',
      token: 'secret-token',
      expiresAt: 1700000000000,
      preview: { toolName: 'process_run', cwd: 'D:\\repo', effects: ['process', 'fs.write'] },
    });
    expect(view.kind).toBe('approval');
    expect(view.commandText).toContain('process_run');
    expect(view.commandText).toContain('运行命令');
    expect(view.risk).toBe('write');
    expect(view.token).toBe('secret-token');
    expect(view.commandText).not.toContain('secret-token');
  });

  it('事件投影：运行/工具/审批事件进入时间线，未知事件返回 unknown', () => {
    const trace = MODEL.projectWorkEvent({
      type: 'tool-end',
      tool: 'process_run',
      ok: false,
      code: 'FAILED',
    });
    expect(trace.kind).toBe('trace');
    expect(trace.entry.text).toContain('失败');
    expect(trace.entry.text).toContain('process_run');
    expect(MODEL.projectWorkEvent({ type: 'mystery' }).kind).toBe('unknown');
    expect(MODEL.projectWorkEvent(null).kind).toBe('unknown');

    const wrapped = MODEL.projectWorkEvent({
      type: 'work-event',
      event: { type: 'run-status', code: 'paused', runId: 'run-1' },
    });
    expect(wrapped.kind).toBe('trace');
    expect(wrapped.entry.text).toBe('状态：已暂停');

    const state = MODEL.projectWorkEvent({
      type: 'work-state',
      state: { runId: 'run-9', status: 'done' },
    });
    expect(state.kind).toBe('state');
    expect(state.state.statusLabel).toBe('已完成');

    const timeline = MODEL.projectWorkTimeline(
      [
        { type: 'run-start', code: 'running' },
        { type: 'unknown-type' },
        { type: 'tool-start', tool: 'workspace_read' },
        { type: 'tool-end', tool: 'workspace_read', ok: true },
      ],
      2,
    );
    expect(timeline).toHaveLength(2);
    expect(timeline.map((e: any) => e.type)).toEqual(['tool-start', 'tool-end']);
  });

  it('审批待确认项与验证记录投影会脱敏并丢弃空 id', () => {
    const pending = MODEL.projectApproval({
      id: 'c7',
      app: 'npm',
      cmd: 'run test',
      cmdText: 'npm run test --token=abc123',
      mutating: true,
      reason: '写操作需确认',
      runId: 'run-1',
      token: 't-1',
    });
    expect(pending.id).toBe('c7');
    expect(pending.risk).toBe('write');
    expect(pending.commandText).not.toContain('abc123');
    expect(pending.commandText).toContain('[已脱敏]');
    expect(MODEL.projectApproval({ cmd: 'x' })).toBeNull();

    const verification = MODEL.projectVerification({
      status: 'passed',
      source: 'package',
      commands: [{ label: 'npm run test', exitCode: 0, durationMs: 100 }],
    });
    expect(verification).toMatchObject({
      status: 'passed',
      label: '验证通过',
      summary: '1/1 项通过',
    });
    expect(MODEL.projectVerification(null)).toMatchObject({
      status: 'not-run',
      summary: '还没有验证记录',
    });
    expect(MODEL.cleanText('sk-abcdef123456', 40)).toBe('[已脱敏]');
  });
});
