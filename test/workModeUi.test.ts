import { createRequire } from 'node:module';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const MODEL = require('../app/work-mode-model.cjs');
const VIEW = require('../app/work-mode-view.cjs') as {
  createWorkModeController: (deps: Record<string, unknown>) => any;
  escapeHtml: (value: unknown) => string;
};

function makeHarness(options: { capability?: unknown } = {}) {
  const win = new Window({ url: 'http://localhost/' }) as any;
  const doc = win.document;
  const root = doc.createElement('div');
  root.id = 'workModePanel';
  doc.body.appendChild(root);
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const api: Record<string, any> = {
    workStart: vi.fn(async (input: any) => {
      calls.push({ name: 'workStart', args: [input] });
      return { ok: true, runId: 'run-1', convId: 'c-1' };
    }),
    workState: vi.fn(async () => ({ ok: true, run: null })),
    workPause: vi.fn(async (runId: string) => {
      calls.push({ name: 'workPause', args: [runId] });
      return { ok: true, status: 'paused' };
    }),
    workResume: vi.fn(async (runId: string) => {
      calls.push({ name: 'workResume', args: [runId] });
      return { ok: true, status: 'running' };
    }),
    workStop: vi.fn(async (runId: string) => {
      calls.push({ name: 'workStop', args: [runId] });
      return { ok: true, status: 'stopped' };
    }),
    workApprove: vi.fn(async (input: any) => {
      calls.push({ name: 'workApprove', args: [input] });
      return { ok: true };
    }),
    workReject: vi.fn(async (input: any) => {
      calls.push({ name: 'workReject', args: [input] });
      return { ok: true, rejected: true };
    }),
    workRollback: vi.fn(async (runId: string) => {
      calls.push({ name: 'workRollback', args: [runId] });
      return { ok: true, restored: [] };
    }),
  };
  let eventHandler: ((event: unknown) => void) | null = null;
  const off = vi.fn();
  api.onWorkEvent = vi.fn((handler: (event: unknown) => void) => {
    eventHandler = handler;
    return off;
  });
  const toasts: string[] = [];
  const controller = VIEW.createWorkModeController({
    document: doc,
    omni: { ai: api },
    model: MODEL,
    onToast: (message: string) => toasts.push(message),
    ...(options.capability ? { capability: options.capability } : {}),
  });
  controller.mount(root);
  return {
    win,
    doc,
    root,
    api,
    calls,
    toasts,
    controller,
    fireEvent: (event: unknown) => eventHandler && eventHandler(event),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Task 13 工作模式视图控制器', () => {
  it('V2 未开启时保持降级文案与 data-work-mode=legacy，不调用任何 work 接口', () => {
    const h = makeHarness();
    expect(h.root.getAttribute('data-work-mode')).toBe('legacy');
    expect(h.root.querySelector('[data-work-legacy]')).toBeTruthy();
    expect(h.root.querySelectorAll('[data-work-region]').length).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it('V2 开启后渲染四个区域、默认配置选择器与推理兼容文案', () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    expect(h.root.getAttribute('data-work-mode')).toBe('v2');
    const regions = [...h.root.querySelectorAll('[data-work-region]')].map((el: any) =>
      el.getAttribute('data-work-region'),
    );
    expect(regions).toEqual(['start', 'process', 'changes', 'audit']);
    const selects = [...h.root.querySelectorAll('[data-work-config]')].map((el: any) =>
      el.getAttribute('data-work-config'),
    );
    expect(selects).toEqual(['sandbox', 'approval', 'network', 'desktop', 'reasoning']);
    expect(h.root.querySelector('[data-work-compat]').textContent).toContain('仅调整运行强度');
    expect(h.root.querySelector('[data-work-budget]').textContent).toContain('自动选择');
    expect(h.root.querySelector('[data-work-isolation]').textContent).toBe('受控执行');
  });

  it('选择非法组合时禁用选项并展示错误，不提交启动', async () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    const sandbox = h.root.querySelector('[data-work-config="sandbox"]');
    sandbox.value = 'full-access';
    sandbox.dispatchEvent(new h.win.Event('change', { bubbles: true }));
    const approval = h.root.querySelector('[data-work-config="approval"]');
    const never = [...approval.querySelectorAll('option')].find((o: any) => o.value === 'never');
    expect(never.disabled).toBe(true);
    expect(h.root.querySelector('.wm-warnings').textContent).toContain('完整权限');

    approval.value = 'never';
    approval.dispatchEvent(new h.win.Event('change', { bubbles: true }));
    expect(h.root.querySelector('[data-work-config-error]').textContent).toContain(
      '完整权限不能关闭风险确认',
    );
    const goal = h.root.querySelector('[data-work-field="goal"]');
    goal.value = '修复测试';
    goal.dispatchEvent(new h.win.Event('input', { bubbles: true }));
    const startBtn = h.root.querySelector('[data-work-action="start"]');
    expect(startBtn.disabled).toBe(true);
    startBtn.click();
    await tick();
    expect(h.calls).toEqual([]);
  });

  it('填写目标并选择档位后启动任务，提交归一化配置并记录 runId', async () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    const goal = h.root.querySelector('[data-work-field="goal"]');
    goal.value = '定位并修复失败测试';
    goal.dispatchEvent(new h.win.Event('input', { bubbles: true }));
    const reasoning = h.root.querySelector('[data-work-config="reasoning"]');
    reasoning.value = 'deep';
    reasoning.dispatchEvent(new h.win.Event('change', { bubbles: true }));
    expect(h.root.querySelector('[data-work-budget]').textContent).toContain('20 轮');
    h.root.querySelector('[data-work-action="start"]').click();
    await tick();
    expect(h.api.workStart).toHaveBeenCalledWith({
      goal: '定位并修复失败测试',
      sandbox: 'workspace-write',
      approval: 'on-risk',
      network: 'off',
      networkEffective: 'off',
      desktop: 'off',
      reasoning: 'deep',
    });
    expect(h.controller.state().runId).toBe('run-1');
    expect(h.toasts).toContain('任务已启动');
  });

  it('渲染运行状态、计划步骤、变更文件、验证与隔离文案，并按状态启用控制按钮', () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    h.controller.applyState({
      runId: 'run-2',
      status: 'running',
      goalPreview: '修复失败测试',
      plan: ['读取 AGENTS.md', '定位失败测试'],
      stepIndex: 1,
      toolCalls: 2,
      approvals: 1,
      config: {
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'balanced',
      },
      isolation: 'guarded',
      changedFiles: [{ path: 'src/a.ts', change: 'modified' }],
      verification: {
        status: 'failed',
        source: 'package',
        commands: [{ label: 'npm run test', exitCode: 1 }],
      },
    });
    expect(h.root.querySelector('[data-work-status]').textContent).toContain('执行中');
    const steps = [...h.root.querySelectorAll('.wm-plan__step')].map((el: any) => el.className);
    expect(steps[0]).toContain('done');
    expect(steps[1]).toContain('current');
    expect(h.root.querySelector('[data-work-isolation]').textContent).toBe('受控执行');
    expect(h.root.querySelector('.wm-file').textContent).toContain('src/a.ts');
    expect(
      h.root.querySelector('[data-work-verification]').getAttribute('data-work-verification'),
    ).toBe('failed');
    expect(h.root.querySelector('[data-work-verification]').textContent).toContain('0/1 项通过');
    const pause = h.root.querySelector('[data-work-action="pause"]');
    const resume = h.root.querySelector('[data-work-action="resume"]');
    const stop = h.root.querySelector('[data-work-action="stop"]');
    expect(pause.disabled).toBe(false);
    expect(resume.disabled).toBe(true);
    expect(stop.disabled).toBe(false);

    pause.click();
    h.controller.applyState({ runId: 'run-2', status: 'paused', config: {} });
    expect(h.root.querySelector('[data-work-action="pause"]').disabled).toBe(true);
    expect(h.root.querySelector('[data-work-action="resume"]').disabled).toBe(false);
    h.root.querySelector('[data-work-action="resume"]').click();

    h.controller.applyState({
      runId: 'run-2',
      status: 'done',
      config: {
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'fast',
      },
      isolation: 'isolated',
      changedFiles: ['src/a.ts'],
    });
    expect(h.root.querySelector('[data-work-isolation]').textContent).toBe('已隔离');
    expect(h.root.querySelector('[data-work-action="stop"]').disabled).toBe(true);
    const rollback = h.root.querySelector('[data-work-action="rollback"]');
    expect(rollback.disabled).toBe(false);
    rollback.click();
  });

  it('所有模型与工具文本转义后再进入 DOM', () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    h.controller.applyState({
      runId: 'run-3',
      status: 'running',
      goalPreview: '<img src=x onerror=alert(1)>',
      plan: ['<script>alert(1)</script>'],
      changedFiles: ['<b>evil</b>.ts'],
      pending: [
        {
          id: 'c1',
          cmdText: '<svg onload=alert(1)>',
          mutating: true,
          runId: 'run-3',
        },
      ],
    });
    const html = h.root.innerHTML;
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<svg onload');
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)');
    expect(VIEW.escapeHtml(`"'&<>`)).toBe('&quot;&#39;&amp;&lt;&gt;');
  });

  it('审批事件进入审批卡，批准/拒绝只走 workApprove / workReject 并带 token', async () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    const projected = h.controller.handleEvent({
      type: 'work-approval',
      id: 'c9',
      runId: 'run-4',
      token: 'tk-9',
      preview: { toolName: 'process_run', cwd: 'D:\\repo', effects: ['process', 'fs.write'] },
    });
    expect(projected.kind).toBe('approval');
    expect(h.root.querySelectorAll('.wm-approval')).toHaveLength(1);
    expect(h.root.querySelector('.wm-approval').textContent).toContain('process_run');
    expect(h.root.innerHTML).not.toContain('tk-9');

    h.root.querySelector('[data-work-action="approve"][data-scope="once"]').click();
    await tick();
    expect(h.api.workApprove).toHaveBeenCalledWith({ id: 'c9', scope: 'once', token: 'tk-9' });
    expect(h.root.querySelectorAll('.wm-approval')).toHaveLength(0);

    h.controller.handleEvent({
      type: 'work-approval',
      id: 'c10',
      runId: 'run-4',
      preview: { toolName: 'workspace_apply_patch', effects: ['fs.write'] },
    });
    h.root.querySelector('[data-work-action="reject"]').click();
    await tick();
    expect(h.api.workReject).toHaveBeenCalledWith({ id: 'c10', reason: '用户拒绝' });
  });

  it('事件订阅、时间线与能力切换：openai-effort 不再显示「仅调整运行强度」', async () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    expect(h.controller.subscribe()).toBe(true);
    expect(h.api.onWorkEvent).toHaveBeenCalledTimes(1);
    h.fireEvent({ type: 'tool-start', tool: 'workspace_read' });
    h.fireEvent({ type: 'tool-end', tool: 'workspace_read', ok: true });
    h.fireEvent({
      type: 'work-event',
      event: { type: 'run-status', code: 'paused', runId: 'run-5' },
    });
    const traceText = h.root.querySelector('.wm-trace').textContent;
    expect(traceText).toContain('开始执行 workspace_read');
    expect(traceText).toContain('完成：workspace_read');
    expect(traceText).toContain('状态：已暂停');

    h.controller.setCapability({
      reasoning: { adapter: 'openai-effort', field: 'reasoning_effort', levels: { deep: 'high' } },
    });
    const compat = h.root.querySelector('[data-work-reasoning-compat]').textContent;
    expect(compat).not.toContain('仅调整运行强度');
    expect(h.root.querySelector('[data-work-compat]').textContent).toContain('reasoning_effort');

    h.controller.destroy();
  });

  it('work-state 事件按原始运行态渲染（不重复投影），cli-confirm 终态撤掉审批卡', () => {
    const h = makeHarness();
    h.controller.setRuntimeEnabled(true);
    const projected = h.controller.handleEvent({
      type: 'work-state',
      runId: 'run-6',
      state: {
        runId: 'run-6',
        status: 'waiting-approval',
        goalPreview: '修复失败测试',
        config: { sandbox: 'read-only', approval: 'always', reasoning: 'fast' },
        plan: ['定位失败用例', '修改实现'],
        stepIndex: 1,
        toolCalls: 3,
        approvals: 1,
        pending: [
          {
            id: 'c21',
            runId: 'run-6',
            cmdText: 'npm test',
            mutating: true,
            token: 'tk-21',
            origin: 'work:run-6',
          },
        ],
      },
    });
    expect(projected.kind).toBe('state');
    expect(projected.state.plan.map((s: any) => s.text)).toEqual(['定位失败用例', '修改实现']);
    expect(h.root.querySelector('[data-work-status]').getAttribute('data-work-status')).toBe(
      'waiting-approval',
    );
    expect(h.root.querySelectorAll('.wm-approval')).toHaveLength(1);
    expect(h.root.querySelector('.wm-approval').textContent).toContain('npm test');
    expect(h.root.querySelector('.wm-approval').textContent).toContain('写入动作');
    expect(h.root.innerHTML).not.toContain('tk-21');

    const resolved = h.controller.handleEvent({
      type: 'cli-confirm',
      phase: 'expired',
      id: 'c21',
      runId: 'run-6',
    });
    expect(resolved).toEqual({ kind: 'approval-resolved', id: 'c21' });
    expect(h.root.querySelectorAll('.wm-approval')).toHaveLength(0);

    // 未知事件（流式 delta 等）不触发重渲染，也不改变视图
    const htmlBefore = h.root.innerHTML;
    expect(h.controller.handleEvent({ type: 'delta', text: 'x' }).kind).toBe('unknown');
    expect(h.root.innerHTML).toBe(htmlBefore);
  });
});
