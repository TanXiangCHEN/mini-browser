//
// AI Chat 多连接模型选择栏的渲染契约：
//   - 供应商模板预填地址/模型，不写 Key；
//   - 已存密钥的连接一点即切，不需要重新填 Key；
//   - 同一 Key 下自动/手动选模型，切换即时保存；
//   - Key 明文只通过 IPC 交给主进程保险库，渲染层不留副本。
//
// 仍用 new Function 抽 app.js 里 renderAiChatConfig 的真实源码执行，
// 避免复制实现导致测试自欺。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');

interface Model {
  id: string;
  label: string;
  note?: string;
}
interface Provider {
  id: string;
  label: string;
  endpoint: string;
  autoModel: string;
  note: string;
  models: Model[];
}
interface Conn {
  id: string;
  label: string;
  endpoint: string;
  hasKey: boolean;
  maskedKey: string;
  ready: boolean;
  modelMode: 'auto' | 'manual';
  model: string;
  autoModel: string;
  models: Model[];
}

const PROVIDERS: Provider[] = [
  {
    id: 'glm',
    label: '智谱 GLM',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    autoModel: 'glm-4.7-flash',
    note: '同一 Key 可切换免费 / 低价模型；自动模式优先用免费档。',
    models: [
      { id: 'glm-4.7-flash', label: 'GLM-4.7-Flash（免费）' },
      { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash（低价）' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    autoModel: 'deepseek-flash',
    note: '同一 Key 可切换快省 / 强推理模型。',
    models: [
      { id: 'deepseek-flash', label: 'V4.1-Flash-1017（快省）', note: '日常对话、看图默认用' },
      {
        id: 'deepseek-v4-pro',
        label: 'V4-Pro-0813（强推理）',
        note: '复杂推理/代码才用，更慢更贵',
      },
      { id: 'deepseek-chat', label: 'deepseek-chat（旧名）' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner（旧名）' },
    ],
  },
  {
    id: 'kimi',
    label: 'Kimi',
    endpoint: 'https://api.moonshot.cn/v1',
    autoModel: 'moonshot-v1-8k',
    note: '',
    models: [{ id: 'moonshot-v1-8k', label: '8k' }],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    endpoint: 'http://127.0.0.1:11434/v1',
    autoModel: 'qwen2.5:7b',
    note: '',
    models: [{ id: 'qwen2.5:7b', label: '7b' }],
  },
];

const CONNS: Conn[] = [
  {
    id: 'glm',
    label: '智谱 GLM',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    hasKey: true,
    maskedKey: 'd51***8Ve',
    ready: true,
    modelMode: 'auto',
    model: 'glm-4.7-flash',
    autoModel: 'glm-4.7-flash',
    models: PROVIDERS[0].models,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    hasKey: true,
    maskedKey: 'sk-***xyz',
    ready: true,
    modelMode: 'manual',
    model: 'deepseek-v4-pro',
    autoModel: 'deepseek-flash',
    models: PROVIDERS[1].models,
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

function makeHarness(ready = false) {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  doc.body.innerHTML = '<div id="aiChatCfg"></div>';
  const box = doc.getElementById('aiChatCfg')!;
  const cfg = {
    version: 2,
    endpoint: CONNS[0].endpoint,
    model: CONNS[0].model,
    hasKey: true,
    maskedKey: CONNS[0].maskedKey,
    ready,
    activeId: 'glm',
    connections: CONNS,
    providers: PROVIDERS,
    presets: [],
  };
  const $ = (id: string) => doc.getElementById(id);
  const escapeHtml = (v: unknown) => String(v ?? '');
  const toast = (_m: string) => {};
  const calls: Record<string, unknown>[] = [];

  const fnSource = extractRenderFn();
  (win as unknown as { omnibox: unknown }).omnibox = {
    aiChatConfigSet: async (patch: Record<string, unknown>) => {
      calls.push(patch);
      if (patch.activeId) cfg.activeId = String(patch.activeId);
      if (patch.connection) {
        const p = patch.connection as Record<string, unknown>;
        const i = cfg.connections.findIndex((c) => c.id === p.id);
        if (i >= 0) {
          cfg.connections[i] = {
            ...cfg.connections[i],
            ...(p.modelMode ? { modelMode: p.modelMode as 'auto' | 'manual' } : {}),
            ...(p.model ? { model: String(p.model) } : {}),
            ...(p.autoModel ? { autoModel: String(p.autoModel) } : {}),
            ...(p.models ? { models: p.models as Model[] } : {}),
          };
        }
      }
      return { ok: true, state: cfg };
    },
  };
  const factory = new Function(
    'window',
    '$',
    'escapeHtml',
    'toast',
    'aiChatCfgCache',
    // Task 10：app.js 调用点统一走 omni facade；new Function 沙箱需显式注入。
    'omni',
    `${fnSource}\nreturn renderAiChatConfig;`,
  );
  const render = factory(
    win,
    $,
    escapeHtml,
    toast,
    null,
    (win as unknown as { omnibox: unknown }).omnibox,
  ) as (c: typeof cfg) => void;
  const el = (id: string) => doc.getElementById(id) as unknown as HTMLInputElement;
  const click = (sel: string) => (box.querySelector(sel) as unknown as HTMLElement).click();
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { doc, box, cfg, render, el, click, calls, settle };
}

describe('AI Chat 多连接模型选择栏', () => {
  it('未就绪时渲染全部供应商模板，智谱在首位，点模板只预填不写 Key', () => {
    const h = makeHarness();
    h.render(h.cfg);
    const btns = h.box.querySelectorAll('.ai-cfg-preset');
    expect(btns.length).toBe(PROVIDERS.length);
    const first = btns[0] as unknown as HTMLElement;
    expect(first.textContent).toContain('智谱 GLM');
    expect(first.getAttribute('data-model')).toBe('glm-4.7-flash');
    expect(first.getAttribute('data-endpoint')).toBe('https://open.bigmodel.cn/api/paas/v4');

    const keyBefore = h.el('aiCfgKey').value;
    first.click();
    expect(h.el('aiCfgEndpoint').value).toBe('https://open.bigmodel.cn/api/paas/v4');
    expect(h.el('aiCfgModel').value).toBe('glm-4.7-flash');
    expect(h.el('aiCfgModelsInput').value).toContain('glm-5.3-flash');
    expect(h.el('aiCfgKey').value).toBe(keyBefore);
    expect(
      (h.doc.getElementById('aiCfgPresetNote') as unknown as HTMLElement).textContent,
    ).toContain('免费');
  });

  it('已就绪收起态显示当前连接/模式/掩码，点模型名展开连接列表', () => {
    const h = makeHarness(true);
    h.render(h.cfg);
    const line = h.box.querySelector('.ai-cfg-line') as unknown as HTMLElement;
    expect(line.textContent).toContain('智谱 GLM');
    expect(line.textContent).toContain('自动');
    expect(line.textContent).toContain('d51***8Ve');
    expect(h.box.querySelector('[data-use]')).toBeNull();

    h.click('#aiCfgPick');
    const uses = h.box.querySelectorAll('[data-use]');
    expect(uses.length).toBe(CONNS.length);
    expect(
      (h.box.querySelector('.ai-cfg-conn.active') as unknown as HTMLElement).textContent,
    ).toContain('智谱 GLM');
  });

  it('点已存密钥的连接一键切换，只传 activeId 不传 Key', async () => {
    const h = makeHarness(true);
    h.render(h.cfg);
    h.click('#aiCfgPick');
    h.click('[data-use="deepseek"]');
    await h.settle();
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].activeId).toBe('deepseek');
    expect(h.calls[0].apiKey).toBeUndefined();
    expect(h.calls[0].connection).toBeUndefined();
  });

  it('同一 Key 下自动/手动切换即时保存，手动档列出两个模型', async () => {
    const h = makeHarness(true);
    h.render(h.cfg);
    h.click('#aiCfgPick');
    const autoWrap = h.box.querySelector('.ai-cfg-auto') as unknown as HTMLElement;
    const manualWrap = h.box.querySelector('.ai-cfg-manual') as unknown as HTMLElement;
    expect(autoWrap.getAttribute('style')).toContain('display:flex');
    expect(manualWrap.getAttribute('style')).toContain('display:none');

    const manual = h.box.querySelector('[data-mode="manual"]') as unknown as HTMLElement;
    manual.click();
    await h.settle();
    expect(h.calls[0].connection).toMatchObject({ id: 'glm', modelMode: 'manual' });
    const select = h.el('aiCfgModelSelect') as unknown as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(
      (h.box.querySelector('.ai-cfg-manual') as unknown as HTMLElement).getAttribute('style'),
    ).toContain('display:flex');
    expect(select.options.length).toBe(PROVIDERS[0].models.length + 1); // 模型 + 自定义项
    expect(Array.from(select.options).some((o) => o.value === 'glm-5.3-flash')).toBe(true);
  });

  it('手动档显示所选模型的适用场景，切换 DeepSeek 快省/强推理即时更新说明', async () => {
    const h = makeHarness(true);
    h.cfg.activeId = 'deepseek';
    h.render(h.cfg);
    h.click('#aiCfgPick');
    const select = h.el('aiCfgModelSelect') as unknown as HTMLSelectElement;
    expect(select.value).toBe('deepseek-v4-pro');
    const note = h.el('aiCfgModelNote') as unknown as HTMLElement;
    expect(note.textContent).toContain('复杂推理');
    select.value = 'deepseek-flash';
    const EventCtor = (
      h.doc.defaultView as unknown as {
        Event: new (type: string) => Event;
      }
    ).Event;
    select.dispatchEvent(new EventCtor('change'));
    expect(note.textContent).toContain('日常对话');
  });

  it('添加连接：模板预填后填写 Key，一次性提交连接与 activeId', async () => {
    const h = makeHarness();
    h.render(h.cfg);
    h.click('[data-provider="deepseek"]');
    (h.el('aiCfgKey') as unknown as HTMLInputElement).value = 'sk-user-secret';
    h.click('#aiCfgAddSave');
    await h.settle();
    expect(h.calls.length).toBe(1);
    const patch = h.calls[0];
    const conn = patch.connection as Record<string, unknown>;
    expect(conn.endpoint).toBe('https://api.deepseek.com/v1');
    expect(conn.autoModel).toBe('deepseek-flash');
    expect(conn.modelMode).toBe('auto');
    expect(conn.apiKey).toBe('sk-user-secret');
    expect(patch.activeId).toBe(conn.id);
    expect((conn.models as Model[]).map((m) => m.id)).toContain('deepseek-v4-pro');
  });
});
