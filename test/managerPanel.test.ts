//
// M5 自动化任务面板渲染契约（new Function 抽 app.js 真实源码执行，避免复制实现自欺）：
//   - 无 omnibox（Web 模式）时给出降级提示，不抛错；
//   - 有 omnibox 时渲染目标 / 时长 / 通道 / 开始停止 / 进度 / 任务列表 / 总结；
//   - 待验收任务显示人工否决按钮，点击走 managerApprove(verdict:reject)；
//   - 密钥 / 端点 / 令牌不在面板 DOM 里出现；面板只读归因。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

/** 用大括号配平从 app.js 抽取一个具名函数源码。 */
function extractFn(name: string): string {
  let start = appSrc.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('未找到函数 ' + name);
  // 保留 async 前缀：源码里是 `async function name(`，否则 await 会被当成普通函数里的非法语法。
  if (start >= 6 && appSrc.slice(start - 6, start) === 'async ') start -= 6;
  let depth = 0;
  let seen = false;
  for (let i = start; i < appSrc.length; i += 1) {
    const ch = appSrc[i];
    if (ch === '{') {
      depth += 1;
      seen = true;
    } else if (ch === '}') {
      depth -= 1;
      if (seen && depth === 0) return appSrc.slice(start, i + 1);
    }
  }
  throw new Error('函数未闭合 ' + name);
}

function makeHarness(opts: { status?: any; withApi?: boolean; ui?: any } = {}) {
  const win = new Window({ url: 'http://localhost/' }) as any;
  const doc = win.document;
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  const $ = (id: string) => doc.getElementById(id) as any;
  const escapeHtml = (v: any) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const toasts: string[] = [];
  const toast = (m: string) => toasts.push(m);
  const calls: Array<{ name: string; arg?: any }> = [];
  const withApi = opts.withApi !== false;
  const omnibox = withApi
    ? {
        managerStatus: async () => ({
          ok: true,
          state: opts.status || { status: 'idle', stats: {} },
          remainingMs: opts.status?.deadlineAt ? opts.status.deadlineAt - Date.now() : 0,
          tasks: opts.status?.tasks || [],
        }),
        managerStart: async (arg: any) => {
          calls.push({ name: 'managerStart', arg });
          return { ok: true, state: { runId: 'r1' } };
        },
        managerStop: async (reason: any, mode: any) => {
          calls.push({ name: 'managerStop', arg: { reason, mode } });
          return { ok: true };
        },
        managerApprove: async (arg: any) => {
          calls.push({ name: 'managerApprove', arg });
          return { ok: true };
        },
        managerSummary: async () => ({ ok: true, summary: null }),
        managerOpenReport: async () => ({ ok: true }),
      }
    : undefined;
  win.omnibox = omnibox;
  win.prompt = () => '重写';
  const managerUi = opts.ui || {
    goal: '',
    durationMs: 30 * 60 * 1000,
    channels: { local: true, peer: true },
    summary: null,
    lastReport: null,
  };
  const panelKind = 'manager';
  const source =
    extractFn('managerDurationLabel') +
    '\n' +
    extractFn('renderManagerPanel') +
    '\n' +
    extractFn('renderManagerSummary') +
    '\nreturn renderManagerPanel;';
  // 源码里 renderManagerPanel 是 async function 声明（已保留 async 前缀），
  // 作为普通 Function 的函数体合法；return 的是函数引用本身，不是 Promise。
  const factory = new Function(
    'window',
    '$',
    'escapeHtml',
    'toast',
    'managerUi',
    'panelKind',
    'managerTimer',
    'setInterval',
    'clearInterval',
    // Task 10：app.js 调用点统一走 omni facade；new Function 沙箱需显式注入。
    'omni',
    source,
  );
  const noop = () => 0;
  const render = factory(
    win,
    $,
    escapeHtml,
    toast,
    managerUi,
    panelKind,
    null,
    noop,
    noop,
    omnibox || {},
  ) as (
    b: any,
  ) => Promise<void>;
  return { win, doc, box, render, omnibox, calls, toasts, managerUi };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('项目群「自动化任务」Tab：切标签渲染进专用宿主', () => {
  it('切到 automation 时把 manager 面板渲染进 #rtManagerHost，且识别四标签', async () => {
    // 静态契约：源码里四个 tab + 宿主 + 白名单，防止 Tab 被误删
    expect(appSrc).toContain('data-rt-tab="automation"');
    expect(appSrc).toContain('data-rt-pane="automation"');
    expect(appSrc).toContain('id="rtManagerHost"');

    const win = new Window({ url: 'http://localhost/' }) as any;
    const doc = win.document;
    const body = doc.createElement('div') as any;
    doc.body.appendChild(body);
    body.innerHTML =
      '<div class="rt-tabs">' +
      '<button data-rt-tab="chat"></button>' +
      '<button data-rt-tab="settings"></button>' +
      '<button data-rt-tab="tasks"></button>' +
      '<button data-rt-tab="automation"></button>' +
      '</div>' +
      '<div class="rt-panes">' +
      '<div data-rt-pane="chat"></div>' +
      '<div data-rt-pane="settings"></div>' +
      '<div data-rt-pane="tasks"></div>' +
      '<div data-rt-pane="automation" hidden><div id="rtManagerHost"></div></div>' +
      '</div>';
    win.omnibox = {
      managerStatus: async () => ({ ok: true, state: { status: 'idle', stats: {} }, tasks: [] }),
      managerStart: async () => ({ ok: true }),
      managerStop: async () => ({ ok: true }),
      managerApprove: async () => ({ ok: true }),
      managerSummary: async () => ({ ok: true, summary: null }),
      managerOpenReport: async () => ({ ok: true }),
    };
    const $ = (id: string) => doc.getElementById(id) as any;
    const escapeHtml = (v: any) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const toasts: string[] = [];
    const toast = (m: string) => toasts.push(m);
    const managerUi = {
      goal: '',
      durationMs: 1800000,
      channels: { local: true, peer: true },
      summary: null,
      lastReport: null,
    };
    const source =
      extractFn('managerDurationLabel') +
      '\n' +
      extractFn('renderManagerPanel') +
      '\n' +
      extractFn('renderManagerSummary') +
      '\n' +
      extractFn('rtSwitchTab') +
      '\nreturn rtSwitchTab;';
    const factory = new Function(
      'window',
      '$',
      'escapeHtml',
      'toast',
      'managerUi',
      'rtActiveTab',
      'panelKind',
      'managerTimer',
      'setInterval',
      'clearInterval',
      // Task 10：app.js 调用点统一走 omni facade；new Function 沙箱需显式注入。
      'omni',
      source,
    );
    const noop = () => 0;
    const switchTab = factory(
      win,
      $,
      escapeHtml,
      toast,
      managerUi,
      'chat',
      'roundtable',
      null,
      noop,
      noop,
      win.omnibox || {},
    ) as (b: any, t: string) => void;
    switchTab(body, 'automation');
    await settle();
    const host = body.querySelector('#rtManagerHost');
    expect(host.querySelector('#mgrGoal')).not.toBeNull();
    expect(host.querySelector('#mgrStart')).not.toBeNull();
    const tab = body.querySelector('[data-rt-tab="automation"]');
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(body.querySelector('[data-rt-pane="automation"]').hasAttribute('hidden')).toBe(false);
  });
});

describe('M5 面板渲染：降级与结构', () => {
  it('无 omnibox 时渲染降级提示，不抛错', async () => {
    const h = makeHarness({ withApi: false });
    await h.render(h.box);
    expect(h.box.textContent).toContain('桌面端内核支持');
  });

  it('有 omnibox 时渲染目标/时长/通道/开始停止/进度，且不泄漏密钥或端点', async () => {
    const h = makeHarness({
      status: {
        status: 'running',
        stats: { planned: 2, dispatched: 1, accepted: 1, rejected: 0 },
        deadlineAt: Date.now() + 600000,
        tasks: [],
      },
    });
    await h.render(h.box);
    await settle();
    expect(h.box.querySelector('#mgrGoal')).not.toBeNull();
    expect(h.box.querySelector('#mgrDuration')).not.toBeNull();
    // 第一期：执行通道改为「成员」勾选 + 管理员风格 + 立即终止
    expect(h.box.querySelector('#mgrStyle')).not.toBeNull();
    expect(h.box.querySelector('.mgr-members')).not.toBeNull();
    expect(h.box.querySelector('#mgrKill')).not.toBeNull();
    expect(h.box.textContent).toContain('完成 1');
    const html = h.box.innerHTML;
    expect(html.toLowerCase()).not.toContain('apikey');
    expect(html.toLowerCase()).not.toContain('bearer');
    expect(html).not.toContain('sk-');
  });
});

describe('M5 面板交互：启动与人工否决', () => {
  it('填目标后点开始走 managerStart，字段按第一期契约提交', async () => {
    const h = makeHarness();
    await h.render(h.box);
    await settle();
    const goal = h.box.querySelector('#mgrGoal') as any;
    goal.value = '生成综述目录';
    goal.dispatchEvent(new h.win.Event('input'));
    const start = h.box.querySelector('#mgrStart') as any;
    start.click();
    await settle();
    expect(h.calls.some((c) => c.name === 'managerStart')).toBe(true);
    const call = h.calls.find((c) => c.name === 'managerStart')!;
    expect(call.arg.goal).toBe('生成综述目录');
    expect(call.arg.channels).toContain('local');
    expect(call.arg.channels).toContain('peer');
  });

  it('待验收任务显示驳回按钮，点击走 managerApprove 且 verdict=reject', async () => {
    const h = makeHarness({
      status: {
        status: 'running',
        stats: {},
        deadlineAt: Date.now() + 600000,
        tasks: [{ id: 't1', title: '综述', channel: 'peer', status: 'review', attempts: 0 }],
      },
    });
    await h.render(h.box);
    await settle();
    const btn = h.box.querySelector('[data-mgr-reject]') as any;
    expect(btn).not.toBeNull();
    btn.click();
    await settle();
    const call = h.calls.find((c) => c.name === 'managerApprove');
    expect(call?.arg.verdict).toBe('reject');
    expect(call?.arg.taskId).toBe('t1');
  });
});

describe('第一期面板：成员 / 风格 / 手动任务 / 立即终止', () => {
  const phase1Ui = {
    goal: '',
    durationMs: 45 * 60 * 1000,
    channels: { local: true, peer: true },
    adminStyle: 'rigorous',
    memberIds: ['local:c1', 'peer:p1'],
    members: [
      { id: 'local:c1', name: '主模型', kind: 'local', model: 'deepseek-v4', ready: true, removable: false },
      { id: 'peer:p1', name: '代码 agent', kind: 'peer', runner: 'cli', role: 'engineer', ready: true, removable: false },
    ],
    styles: [
      { id: 'balanced', label: '均衡' },
      { id: 'rigorous', label: '严谨' },
      { id: 'brisk', label: '高效' },
    ],
    policies: [
      { id: 'cost', label: '省钱优先' },
      { id: 'speed', label: '效率优先' },
    ],
    policy: 'speed',
    manualTasks: [{ title: '写综述', assigneeName: '代码 agent', channel: 'peer' }],
    summary: null,
    lastReport: null,
  };

  it('渲染两类成员、风格选中态、45 分钟、用户指定任务徽标与立即终止', async () => {
    const h = makeHarness({
      ui: phase1Ui,
      status: {
        status: 'running',
        stats: {},
        tasks: [{ id: 't1', title: '写综述', origin: 'user', assigneeName: '代码 agent', channel: 'peer', status: 'inflight' }],
      },
    });
    await h.render(h.box);
    await settle();
    expect((h.box.querySelector('#mgrDuration') as any).value).toBe('45');
    expect((h.box.querySelector('#mgrStyle') as any).value).toBe('rigorous');
    expect((h.box.querySelector('#mgrPolicy') as any).value).toBe('speed');
    expect(h.box.textContent).toContain('桌面成员');
    expect(h.box.querySelectorAll('[data-mgr-member-check]').length).toBe(2);
    expect(h.box.querySelector('.mgr-manual-row')?.textContent).toContain('写综述');
    expect(h.box.textContent).toContain('用户指定 → 代码 agent');
    expect(h.box.querySelector('#mgrKill')).not.toBeNull();
    // 脱敏：成员清单的 model/name 可见，但无 key / 端点 / token 泄漏
    const html = h.box.innerHTML.toLowerCase();
    expect(html).not.toContain('apikey');
    expect(html).not.toContain('jointoken');
  });

  it('立即终止按钮走 managerStop(mitigation: immediate)', async () => {
    const h = makeHarness({
      ui: phase1Ui,
      status: { status: 'running', stats: {} },
    });
    h.win.confirm = () => true;
    await h.render(h.box);
    await settle();
    (h.box.querySelector('#mgrKill') as any).click();
    await settle();
    const call = h.calls.find((c) => c.name === 'managerStop');
    expect(call).toBeDefined();
    expect((call as any).arg?.mode ?? (call as any).mode).toBe('immediate');
  });
});
