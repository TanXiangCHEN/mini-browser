//
// AI Chat 多对话 UI 契约：对话条渲染（活跃/未读/执行中锁定）+ 被操作网页标签特效。
//
// 与 aiChatPresets.test.ts 同款做法：从 app.js 抽出**真实函数源码**，注入最小桩
// 用 happy-dom 跑，避免整页加载 app.js（几十个全局 + IPC，脆弱且慢）。
// 主进程侧的多对话/压缩逻辑由 scripts/check-aichat.mjs 覆盖，这里只测渲染层。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

/** 精确切出一个顶层函数（按下一个顶层 function 声明为界）。 */
function extractFn(name: string): string {
  const sig = 'function ' + name + '(';
  const start = appSrc.indexOf(sig);
  if (start < 0) throw new Error('app.js 找不到 ' + sig);
  // 找函数体结尾：从 start 起第一个「换行 + }」且其后是空行/新 top-level 声明
  const braceStart = appSrc.indexOf('{', start);
  let depth = 0;
  let i = braceStart;
  for (; i < appSrc.length; i++) {
    if (appSrc[i] === '{') depth++;
    else if (appSrc[i] === '}') {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
  }
  return appSrc.slice(start, i);
}

interface Conv {
  id: string;
  title: string;
  running: boolean;
  messageCount: number;
  linkedTabs: unknown[];
}

function makeBarHarness(convs: Conv[], activeId: string, fullscreen = false) {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  doc.body.innerHTML = '<div class="ai-conv-bar" id="aiConvBar"></div>';
  const $ = (id: string) => doc.getElementById(id);
  const switchSpy = vi.fn(async (_id: string) => ({ ok: true }));
  const createSpy = vi.fn(async () => ({ ok: true }));
  const renameSpy = vi.fn(async (_id: string) => ({ ok: true }));
  const removeSpy = vi.fn(async (_id: string) => ({ ok: true }));
  const fullSpy = vi.fn();
  const stubVars: Record<string, unknown> = {
    aiChatConvs: { activeId, conversations: convs, active: convs.find((c) => c.id === activeId) },
    aiChatActiveId: activeId,
    aiChatFullscreen: fullscreen,
    aiConvUnread: new Map<string, number>([['c2', 3]]),
  };
  const src = extractFn('renderAiConvBar');
  const names = [
    'document',
    '$',
    'aiChatConvs',
    'aiChatActiveId',
    'aiChatFullscreen',
    'aiConvUnread',
    'switchAiConversation',
    'createAiConversation',
    'renameAiConversation',
    'removeAiConversation',
    'toggleAiChatFullscreen',
  ];
  const fn = new Function(
    ...names,
    `${src}\nreturn function(){ renderAiConvBar(); return { aiChatConvs, aiChatActiveId, aiChatFullscreen }; };`,
  ) as (...args: unknown[]) => () => Record<string, unknown>;
  const run = fn(
    doc,
    $,
    stubVars.aiChatConvs,
    stubVars.aiChatActiveId,
    stubVars.aiChatFullscreen,
    stubVars.aiConvUnread,
    switchSpy,
    createSpy,
    renameSpy,
    removeSpy,
    fullSpy,
  );
  return { doc, run, switchSpy, createSpy, fullSpy };
}

describe('AI Chat 多对话条渲染', () => {
  const convs: Conv[] = [
    { id: 'c1', title: '总结本页', running: false, messageCount: 4, linkedTabs: [] },
    { id: 'c2', title: '另一个话题', running: true, messageCount: 9, linkedTabs: [] },
  ];

  it('渲染全部对话，活跃项带 active，执行中的带锁定点，未读带徽标', () => {
    const h = makeBarHarness(convs, 'c1');
    h.run();
    const chips = h.doc.querySelectorAll('.ai-conv-chip');
    expect(chips.length).toBe(2);
    expect((chips[0] as unknown as HTMLElement).classList.contains('active')).toBe(true);
    expect((chips[1] as unknown as HTMLElement).querySelector('.ai-conv-busy')).not.toBeNull();
    const badge = chips[1].querySelector('.ai-conv-unread');
    expect(badge?.textContent).toBe('3');
    expect(chips[0].querySelector('.ai-conv-name')?.textContent).toBe('总结本页');
  });

  it('新建/全屏按钮存在，全屏按钮按状态高亮', () => {
    const h = makeBarHarness(convs, 'c1', true);
    h.run();
    const add = h.doc.getElementById('aiConvAdd') as unknown as HTMLElement;
    const full = h.doc.getElementById('aiConvFull') as unknown as HTMLElement;
    expect(add).not.toBeNull();
    expect(full.classList.contains('on')).toBe(true);
    expect(full.textContent).toBe('⤡'); // 退出全屏图标
  });
});

describe('AI Chat 网页标签特效', () => {
  it('apply/clear 走真实源码：标记 data-ai-linked 并可清除', () => {
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const tabA = doc.createElement('button');
    tabA.className = 'tab';
    doc.body.appendChild(tabA);
    const tabEls = new Map<string, { root: HTMLElement }>([
      ['t1', { root: tabA as unknown as HTMLElement }],
    ]);
    const aiLinkedTabs = new Map<string, unknown>();
    const emit = (_ev: unknown) => {};
    const applySrc = extractFn('applyAiLinkedTab');
    const clearSrc = extractFn('clearAiLinkedTabs');
    const make = new Function(
      'aiLinkedTabs',
      'tabEls',
      'emit',
      `${applySrc}\n${clearSrc}\nreturn { applyAiLinkedTab, clearAiLinkedTabs };`,
    );
    const { applyAiLinkedTab, clearAiLinkedTabs } = make(aiLinkedTabs, tabEls, emit) as {
      applyAiLinkedTab: (e: { tabId: string; title: string; url: string; reason: string }) => void;
      clearAiLinkedTabs: () => void;
    };
    applyAiLinkedTab({ tabId: 't1', title: 'X', url: 'https://x.test', reason: 'read' });
    expect(tabA.dataset.aiLinked).toBe('1');
    expect(aiLinkedTabs.has('t1')).toBe(true);
    clearAiLinkedTabs();
    expect(tabA.dataset.aiLinked).toBeUndefined();
    expect(aiLinkedTabs.size).toBe(0);
  });
});

describe('AI Chat 全屏对话布局（侧栏消失回归）', () => {
  it('CSS 不再给 #stage 设 opacity（否则作为其子元素的 #chatSide 一起透明消失）', () => {
    const css = readFileSync(join(ROOT, 'app.css'), 'utf8');
    expect(css).not.toMatch(/body\.ai-chat-fullscreen\s+#stage/);
    expect(css).toMatch(/body\.ai-chat-fullscreen\s+\.chat-side/);
  });

  it('contentLayoutNow 全屏时隐藏原生视图、非全屏时保持可见', () => {
    const src = extractFn('contentLayoutNow');
    const make = new Function(
      'document',
      'IS_ELECTRON',
      'stageBoundsNow',
      `${src}\nreturn contentLayoutNow;`,
    ) as (...args: unknown[]) => () => { hidden: boolean };
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const chat = doc.createElement('aside');
    chat.id = 'chatSide';
    chat.hidden = false;
    doc.body.appendChild(chat);
    const base = { x: 0, y: 0, width: 1000, height: 800 };
    const fn = make(doc, true, () => base);

    doc.body.classList.remove('ai-chat-fullscreen');
    expect(fn().hidden).toBe(false);
    doc.body.classList.add('ai-chat-fullscreen');
    expect(fn().hidden).toBe(true);
  });

  it('关闭侧栏会退出全屏态，避免 body class 残留', () => {
    const closeSrc = extractFn('closeAiChat');
    expect(closeSrc).toContain('exitAiChatFullscreen()');
    const exitSrc = extractFn('exitAiChatFullscreen');
    expect(exitSrc).toContain("classList.remove('ai-chat-fullscreen')");
  });
});

describe('AI Chat 限流重试提示', () => {
  it('retry 事件只在状态行提示、不进日志；done/error 恢复标题', () => {
    // 静态接线：retry 分支存在且调用 restoreAiChatSub；分流守卫含 retry
    expect(appSrc).toContain("ev.type === 'retry'");
    expect(appSrc).toContain("['work', 'compact', 'retry'].includes(ev.type)");
    const handler = extractFn('handleAiChatEvent');
    const retryIdx = handler.indexOf("ev.type === 'retry'");
    expect(retryIdx).toBeGreaterThan(-1);
    const retryBlock = handler.slice(retryIdx, retryIdx + 500);
    expect(retryBlock).toContain('waitMs');
    expect(retryBlock).not.toContain('pushAiChatEntry'); // 不刷屏
    // done/error 都恢复 sub
    expect(handler).toContain('restoreAiChatSub()');

    // restoreAiChatSub 真实源码：happy-dom 里验证文案
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const sub = doc.createElement('span');
    sub.id = 'aiChatSub';
    doc.body.appendChild(sub);
    const $ = (id: string) => doc.getElementById(id);
    const make = new Function(
      '$',
      'aiChatConvs',
      'aiChatWork',
      'aiChatTurnUsage',
      'aiChatTaskStats',
      `${extractFn('restoreAiChatSub')}\nreturn restoreAiChatSub;`,
    ) as (...args: unknown[]) => () => void;
    const restore = make($, { active: { title: '总结本页' } }, false, null, null);
    sub.textContent = '模型繁忙，1.2s 后自动重试（1/3）';
    restore();
    expect(sub.textContent).toBe('总结本页');
  });

  it('本轮 token 用量在状态行显示，千位用 k 缩写', () => {
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const sub = doc.createElement('span');
    sub.id = 'aiChatSub';
    doc.body.appendChild(sub);
    const $ = (id: string) => doc.getElementById(id);
    const make = new Function(
      '$',
      'aiChatConvs',
      'aiChatWork',
      'aiChatTurnUsage',
      'aiChatTaskStats',
      `${extractFn('restoreAiChatSub')}\nreturn restoreAiChatSub;`,
    ) as (...args: unknown[]) => () => void;
    const small = make($, { active: { title: '对话' } }, false, { prompt: 120, completion: 30 }, null);
    small();
    expect(sub.textContent).toBe('对话 · 本轮 150 tokens');
    const large = make($, { active: { title: '对话' } }, false, { prompt: 1800, completion: 200 }, null);
    large();
    expect(sub.textContent).toBe('对话 · 本轮 2.0k tokens');
    const none = make($, { active: { title: '对话' } }, false, { prompt: 0, completion: 0 }, null);
    none();
    expect(sub.textContent).toBe('对话');
  });

  it('S9 任务指标在状态行显示工具数、跳过数与轮次', () => {
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const sub = doc.createElement('span');
    sub.id = 'aiChatSub';
    doc.body.appendChild(sub);
    const $ = (id: string) => doc.getElementById(id);
    const make = new Function(
      '$',
      'aiChatConvs',
      'aiChatWork',
      'aiChatTurnUsage',
      'aiChatTaskStats',
      `${extractFn('restoreAiChatSub')}\nreturn restoreAiChatSub;`,
    ) as (...args: unknown[]) => () => void;
    const restore = make(
      $,
      {
        active: {
          title: '分析文档',
          taskStats: { budget: 10, rounds: 3, tools: 5, cacheHits: 1, repeatSkips: 1 },
        },
      },
      true,
      null,
      null,
    );
    restore();
    expect(sub.textContent).toBe('分析文档 · 工作模式 · 5 工具 / 2 跳过 · 3/10 轮');
  });
});

describe('AI Chat 工作模式终答落条', () => {
  it('done 带回正式结论时，即使已有过渡话术也单独成条', () => {
    const win = new Window({ url: 'http://localhost/' });
    const doc = win.document;
    const log = doc.createElement('div');
    log.id = 'aiChatLog';
    doc.body.appendChild(log);
    const sub = doc.createElement('span');
    sub.id = 'aiChatSub';
    doc.body.appendChild(sub);
    const $ = (id: string) => doc.getElementById(id);

    const pushed: Array<{ kind: string; text: string }> = [];
    const state: Record<string, unknown> = {
      aiChatActiveId: 'c1',
      aiChatConvs: { activeId: 'c1', active: { title: '对话' } },
      aiConvUnread: new Map<string, number>(),
      aiChatStreamEntry: { kind: 'ai', text: '我来帮你查看接口文档…' },
      aiChatRunning: true,
      aiChatWork: true,
      aiChatSources: [], // S12b：done 分支会读引用来源，沙箱需注入空数组
    };

    const make = new Function(
      'state',
      'window',
      '$',
      // Task 10：app.js 调用点统一走 omni facade；new Function 沙箱需显式注入。
      'omni',
      'renderAiConvBar',
      'applyAiLinkedTab',
      'clearAiLinkedTabs',
      'pushAiChatEntry',
      'renderAiChatLog',
      'aiChatLog',
      'isAiChatOpen',
      'aiChatScrollToEnd',
      'restoreAiChatSub',
      'syncAiChatComposer',
      'syncAiChatButton',
      `let { aiChatActiveId, aiChatConvs, aiConvUnread, aiChatStreamEntry, aiChatRunning, aiChatWork, aiChatTurnUsage, aiChatSources } = state;
       ${extractFn('handleAiChatEvent')}
       return function (ev) {
         handleAiChatEvent(ev);
         return { aiChatStreamEntry, aiChatRunning };
       };`,
    ) as (...args: unknown[]) => (ev: unknown) => {
      aiChatStreamEntry: unknown;
      aiChatRunning: boolean;
    };

    const run = make(
      state,
      { omnibox: { windowId: 1 } },
      $,
      { windowId: 1 },
      () => {},
      () => {},
      () => {},
      (e: { kind: string; text: string }) => pushed.push(e),
      () => {},
      [],
      () => true,
      () => {},
      () => {},
      () => {},
      () => {},
    );
    const after = run({
      windowId: 1,
      convId: 'c1',
      type: 'done',
      text: '结论：可用模型为 deepseek-chat 与 deepseek-reasoner',
    });
    expect(after.aiChatRunning).toBe(false);
    expect(after.aiChatStreamEntry).toBeNull();
    expect(pushed.length).toBe(1);
    expect(pushed[0].kind).toBe('ai');
    expect(pushed[0].text).toContain('结论');
  });
});
