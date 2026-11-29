//
// AI Chat 配置模板的渲染契约：一键预填地址/模型名，但绝不触碰 Key。
//
// 为什么抽函数体跑而不是整页加载：app.js 是普通脚本，依赖数十个全局与
// window.omnibox IPC，整页 happy-dom 加载脆弱且慢。这里用 new Function 把
// renderAiChatConfig 的**真实源码**连同最小桩注入执行——测的仍是 app.js 里的
// 实际代码，复制粘贴式的断言会被格式改动蒙混过去，这种方式不会。
//
// presets 数据本身的合法性（GLM 端点/模型名/publicState 带出）由
// scripts/check-aichat.mjs 验证；这里只测「app.js 能把 presets 渲染成按钮并预填」。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

interface Preset {
  id: string;
  label: string;
  endpoint: string;
  model: string;
  note: string;
}

const PRESETS: Preset[] = [
  {
    id: 'glm-4.7-flash',
    label: '智谱 GLM-4.7-Flash（免费）',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash',
    note: '国内直连、OpenAI 兼容、支持工具调用；单价标免费，以官网控制台为准。',
  },
  {
    id: 'glm-5.3-flash',
    label: '智谱 GLM-5.3-Flash（低价）',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flash',
    note: '更强但非免费：输入约 0.8 元 / 输出约 2.8 元每百万 Tokens，以官网为准。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    note: '国内直连，单价低。',
  },
  {
    id: 'ollama',
    label: 'Ollama（本机模型）',
    endpoint: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    note: '本机回环、无需 Key。',
  },
];

/** 从 app.js 精确切出 renderAiChatConfig 的源码（到下一个顶层函数注释为止）。 */
function extractRenderFn(): string {
  const start = appSrc.indexOf('function renderAiChatConfig(cfg) {');
  if (start < 0) throw new Error('app.js 找不到 renderAiChatConfig');
  const end = appSrc.indexOf('/** 抽屉面板', start);
  if (end < 0) throw new Error('app.js 找不到 renderAiChatConfig 结束位置');
  return appSrc.slice(start, end);
}

function makeHarness() {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  doc.body.innerHTML = '<div id="aiChatCfg"></div>';
  const box = doc.getElementById('aiChatCfg')!;
  const cfg = {
    endpoint: '',
    model: '',
    hasKey: false,
    maskedKey: '',
    ready: false,
    presets: PRESETS,
  };
  const $ = (id: string) => doc.getElementById(id);
  const escapeHtml = (v: unknown) => String(v ?? '');
  const toast = (_m: string) => {};

  const fnSource = extractRenderFn();
  (win as unknown as { omnibox: unknown }).omnibox = {
    aiChatConfigSet: async (patch: Record<string, unknown>) => ({
      ok: true,
      state: { ...cfg, ...patch },
    }),
  };
  const factory = new Function(
    'window',
    '$',
    'escapeHtml',
    'toast',
    'aiChatCfgCache',
    `${fnSource}\nreturn renderAiChatConfig;`,
  );
  const render = factory(win, $, escapeHtml, toast, null) as (c: typeof cfg) => void;
  const el = (id: string) => doc.getElementById(id) as unknown as HTMLInputElement;
  return { doc, box, cfg, render, el };
}

describe('AI Chat 配置模板渲染', () => {
  it('未就绪时渲染全部模板按钮，GLM-4.7-Flash 免费模板在首位', () => {
    const h = makeHarness();
    h.render(h.cfg);
    const btns = h.box.querySelectorAll('.ai-cfg-preset');
    expect(btns.length).toBe(PRESETS.length);
    const first = btns[0] as unknown as HTMLElement;
    expect(first.textContent).toContain('GLM-4.7-Flash');
    expect(first.getAttribute('data-model')).toBe('glm-4.7-flash');
    expect(first.getAttribute('data-endpoint')).toBe('https://open.bigmodel.cn/api/paas/v4');
  });

  it('点模板只预填地址与模型，不写 Key 输入框', () => {
    const h = makeHarness();
    h.render(h.cfg);
    const keyBefore = h.el('aiCfgKey').value;
    const glmBtn = h.box.querySelector('.ai-cfg-preset') as unknown as HTMLElement;
    glmBtn.click();
    expect(h.el('aiCfgEndpoint').value).toBe('https://open.bigmodel.cn/api/paas/v4');
    expect(h.el('aiCfgModel').value).toBe('glm-4.7-flash');
    expect(h.el('aiCfgKey').value).toBe(keyBefore);
    const note = h.doc.getElementById('aiCfgPresetNote') as unknown as HTMLElement;
    expect(note.textContent).toContain('以官网控制台为准');
  });
});
