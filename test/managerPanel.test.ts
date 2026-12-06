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

function makeHarness(opts: { status?: any; withApi?: boolean } = {}) {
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
        managerStop: async () => {
          calls.push({ name: 'managerStop' });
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
  const managerUi = {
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
    source,
  );
  const noop = () => 0;
  const render = factory(win, $, escapeHtml, toast, managerUi, panelKind, null, noop, noop) as (
    b: any,
  ) => Promise<void>;
  return { win, doc, box, render, omnibox, calls, toasts, managerUi };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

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
    expect(h.box.querySelector('#mgrLocal')).not.toBeNull();
    expect(h.box.querySelector('#mgrPeer')).not.toBeNull();
    expect(h.box.textContent).toContain('完成 1');
    const html = h.box.innerHTML;
    expect(html.toLowerCase()).not.toContain('apikey');
    expect(html.toLowerCase()).not.toContain('bearer');
    expect(html).not.toContain('sk-');
  });
});

describe('M5 面板交互：启动与人工否决', () => {
  it('填目标后点开始走 managerStart，通道按勾选收集', async () => {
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
