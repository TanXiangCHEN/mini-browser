//
// AI Chat 暂停按钮 UI 契约（P1-D）：暂停能力从「仅工作模式」放开到所有对话。
// 抽取 app.js 里 syncAiChatComposer 的真实源码，注入最小桩用 happy-dom 跑，
// 只断言暂停按钮的显隐 / 文案 / 状态，不整页加载 app.js。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

/** 精确切出一个顶层函数（按括号配平），与 aiChatMultiConv.test.ts 同款。 */
function extractFn(name: string): string {
  const sig = 'function ' + name + '(';
  const start = appSrc.indexOf(sig);
  if (start < 0) throw new Error('app.js 找不到 ' + sig);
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

type Flags = {
  aiChatRunning?: boolean;
  aiChatPaused?: boolean;
  aiChatWork?: boolean;
  aiChatWithPage?: boolean;
  aiChatWebEnabled?: boolean;
};

function makeHarness(flags: Flags) {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  // 只放函数会触碰的节点；其余 $() 返回 null 由可选链跳过。
  const ids = [
    'aiChatSend',
    'aiChatPause',
    'aiChatPageToggle',
    'aiChatWorkToggle',
    'rtWorkToggle',
    'aiDistillToggle',
    'aiChatWebToggle',
  ];
  for (const id of ids) {
    const el = doc.createElement('button');
    el.id = id;
    doc.body.appendChild(el);
  }
  const $ = (id: string) => doc.getElementById(id);
  const src = extractFn('syncAiChatComposer');
  const names = [
    '$',
    'aiChatRunning',
    'aiChatPaused',
    'aiChatWork',
    'aiChatWithPage',
    'aiChatWebEnabled',
    'agentStateCache',
    'aiCliPanelShown',
    'renderAiCliPanel',
    'syncAiChatMotionState',
  ];
  const values = [
    $,
    flags.aiChatRunning ?? false,
    flags.aiChatPaused ?? false,
    flags.aiChatWork ?? false,
    flags.aiChatWithPage ?? false,
    flags.aiChatWebEnabled ?? false,
    { enabled: false },
    flags.aiChatWork ?? false, // aiCliPanelShown 初始与 work 同值，避免触发 IPC 桩
    () => {},
    () => {},
  ];
  const factory = new Function(...names, `${src}\nreturn syncAiChatComposer;`);
  const sync = factory(...values) as () => void;
  sync();
  const pause = $('aiChatPause') as unknown as HTMLElement;
  const send = $('aiChatSend') as unknown as HTMLElement;
  return { pause, send };
}

describe('P1-D 暂停按钮在普通对话也可见', () => {
  it('普通对话（未开工作模式）+ 运行中：暂停按钮显示，文案为暂停', () => {
    const h = makeHarness({ aiChatRunning: true, aiChatWork: false });
    expect(h.pause.hidden).toBe(false);
    expect(h.pause.textContent).toBe('❚❚');
    expect(h.pause.title).toContain('暂停');
    expect(h.pause.classList.contains('on')).toBe(false);
  });

  it('普通对话暂停态：按钮变继续 ▶ 且高亮', () => {
    const h = makeHarness({ aiChatRunning: true, aiChatPaused: true, aiChatWork: false });
    expect(h.pause.hidden).toBe(false);
    expect(h.pause.textContent).toBe('▶');
    expect(h.pause.title).toContain('继续');
    expect(h.pause.classList.contains('on')).toBe(true);
  });

  it('工作模式 + 运行中：与对话模式共用同一个暂停按钮，同样显示', () => {
    const h = makeHarness({ aiChatRunning: true, aiChatWork: true });
    expect(h.pause.hidden).toBe(false);
    expect(h.pause.textContent).toBe('❚❚');
  });

  it('工作模式暂停态：同一个按钮变继续 ▶ 且高亮', () => {
    const h = makeHarness({ aiChatRunning: true, aiChatPaused: true, aiChatWork: true });
    expect(h.pause.hidden).toBe(false);
    expect(h.pause.textContent).toBe('▶');
    expect(h.pause.classList.contains('on')).toBe(true);
  });

  it('空闲时暂停按钮始终隐藏（无论是否工作模式）', () => {
    expect(makeHarness({ aiChatRunning: false, aiChatWork: false }).pause.hidden).toBe(true);
    expect(makeHarness({ aiChatRunning: false, aiChatWork: true }).pause.hidden).toBe(true);
  });

  it('运行中发送键仍是停止 ■，与暂停按钮并存', () => {
    const h = makeHarness({ aiChatRunning: true, aiChatWork: false });
    expect(h.send.textContent).toBe('■');
    expect(h.pause.hidden).toBe(false);
  });
});
