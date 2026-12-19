import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/**
 * Task 10：IPC 门面契约。
 *
 * 用 mock 的 electron 真实加载 electron/preload.cjs，而不是照抄源码字符串：
 * 这样「顶层键 ≤15」「382 个旧键仍可达」「参数归一化没被重构弄丢」
 * 都直接对运行时暴露对象断言。渲染层 facade 也在同一组里验证路由行为。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(import.meta.url);

const mocks = {
  invoke: vi.fn(async () => ({ ok: true })),
  send: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  exposed: null as unknown,
};

// CJS require 不走 vitest 的 vi.mock；用 VM 沙箱注入 electron，仍然执行真实 preload 源码。
const preloadSrc = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
runInNewContext(
  preloadSrc,
  {
    process,
    console,
    require: (id: string) => {
      if (id === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld: (key: string, api: unknown) => {
              if (key === 'omnibox') mocks.exposed = api;
            },
          },
          ipcRenderer: mocks,
        };
      }
      return id.startsWith('.') ? req(join(ROOT, 'electron', id)) : req(id);
    },
  },
  { filename: 'electron/preload.cjs' },
);

type Fn = (...args: any[]) => unknown;
type Api = Record<string, any> & {
  legacy: Record<string, Fn>;
  tabs: Record<string, Fn>;
};

const api = mocks.exposed as Api;
const DOMAIN_NAMES = [
  'tabs',
  'search',
  'library',
  'ai',
  'workspace',
  'settings',
  'remaining',
] as const;
/** 映射从真实暴露对象反推：preload 内联表是唯一真相源，不再有第二个镜像文件。 */
const map = {
  META_KEYS: Object.keys(api).filter((k) => k !== 'legacy' && !DOMAIN_NAMES.includes(k as never)),
  DOMAIN_KEYS: Object.fromEntries(DOMAIN_NAMES.map((d) => [d, Object.keys(api[d] as object)])),
  LEGACY_KEYS: Object.keys(api.legacy),
};

/** 从 preload 源码里重新提取旧平铺键，防止映射表与实现悄悄漂移 */
function flatKeysFromSource(): string[] {
  const src = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const body = src.slice(src.indexOf('const flat = {'));
  const keys: string[] = [];
  let depth = 0;
  for (const line of body.split('\n')) {
    const m = /^  ([A-Za-z_$][A-Za-z0-9_$]*):/.exec(line);
    if (depth === 1 && m) keys.push(m[1]);
    for (const ch of line) {
      if (ch === '{') depth += 1;
      if (ch === '}') depth -= 1;
    }
    if (line.startsWith('const flat = {')) depth = 1;
    if (depth === 0 && keys.length) break;
  }
  return keys;
}

describe('Task 10 IPC 门面契约', () => {
  it('preload 顶层只暴露 4 元信息 + 7 域 + legacy，不超过 15 个', () => {
    expect(Object.keys(api)).toEqual([
      ...map.META_KEYS,
      ...Object.keys(map.DOMAIN_KEYS),
      'legacy',
    ]);
    expect(Object.keys(api).length).toBe(12);
    expect(Object.keys(api).length).toBeLessThanOrEqual(15);
    expect(api.ipcRenderer).toBeUndefined();
  });

  it('393 个旧平铺键完整保留（Task 13 新增 9 个工作控制面方法 + P0 3D 导出 2 个），且每个域都指向同一实现', () => {
    expect(map.LEGACY_KEYS.length).toBe(393);
    expect(new Set(map.LEGACY_KEYS).size).toBe(map.LEGACY_KEYS.length);
    expect(Object.keys(api.legacy).sort()).toEqual([...map.LEGACY_KEYS].sort());

    const grouped = Object.values(map.DOMAIN_KEYS).flat();
    expect(grouped.sort()).toEqual([...map.LEGACY_KEYS].sort());

    for (const [domain, keys] of Object.entries(map.DOMAIN_KEYS)) {
      const ns = api[domain] as Record<string, Fn>;
      expect(Object.keys(ns).sort(), `${domain} 域键不符`).toEqual([...keys].sort());
      for (const key of keys) expect(ns[key], `${domain}.${key}`).toBe(api.legacy[key]);
    }
  });

  it('映射表覆盖 preload 的全部平铺定义，没有未分类新增', () => {
    const expected = [...map.META_KEYS, ...map.LEGACY_KEYS].sort();
    expect(flatKeysFromSource().sort()).toEqual(expected);
  });

  it('命名空间迁移没有改变参数归一化与通道', () => {
    mocks.invoke.mockClear();
    api.legacy.ensure('t1', 'https://example.com');
    expect(mocks.invoke).toHaveBeenCalledWith('tab:ensure', {
      tabId: 't1',
      url: 'https://example.com',
      incognito: false,
    });

    mocks.invoke.mockClear();
    api.legacy.extractTabContext({ tabId: 7, maxChars: 'oops' });
    expect(mocks.invoke).toHaveBeenCalledWith('reader:tab-context', {
      tabId: '7',
      expectedUrl: '',
      maxChars: undefined,
    });

    mocks.invoke.mockClear();
    api.legacy.librarySearch({ query: '检'.repeat(200), includeNotes: 1, limit: '5' });
    expect(mocks.invoke).toHaveBeenCalledWith('library:search', {
      query: '检'.repeat(120),
      includeNotes: false,
      limit: 5,
    });

    // 域对象与 legacy 调用同一函数，归一化结果必须一致。
    mocks.invoke.mockClear();
    api.tabs.extractTabContext({ tabId: 't9', expectedUrl: 'https://a/', maxChars: 1000 });
    expect(mocks.invoke).toHaveBeenCalledWith('reader:tab-context', {
      tabId: 't9',
      expectedUrl: 'https://a/',
      maxChars: 1000,
    });
  });

  it('工作控制面方法只挂在 ai 域，顶层 12 键不变，通道与参数归一化正确', () => {
    const workMethods = [
      'workStart',
      'workState',
      'workPause',
      'workResume',
      'workStop',
      'workApprove',
      'workReject',
      'workRollback',
      'onWorkEvent',
    ];
    expect(Object.keys(api)).toHaveLength(12);
    for (const name of workMethods) {
      expect(typeof api.ai[name], `ai.${name}`).toBe('function');
      expect(api[name], `顶层不应平铺 ${name}`).toBeUndefined();
      expect(api.ai[name]).toBe(api.legacy[name]);
    }
    for (const domain of DOMAIN_NAMES) {
      if (domain === 'ai') continue;
      for (const name of workMethods) expect(api[domain][name], `${domain}.${name}`).toBeUndefined();
    }

    mocks.invoke.mockClear();
    api.ai.workStart({ goal: '修复测试', reasoning: 'deep' });
    expect(mocks.invoke).toHaveBeenCalledWith('work:start', { goal: '修复测试', reasoning: 'deep' });
    mocks.invoke.mockClear();
    api.ai.workState('run-1');
    api.ai.workPause('run-1');
    api.ai.workResume('run-1');
    api.ai.workStop('run-1');
    api.ai.workRollback('run-1');
    const invokeCalls = mocks.invoke.mock.calls as unknown as Array<[string, unknown]>;
    expect(invokeCalls.map((call) => call[0])).toEqual([
      'work:state',
      'work:pause',
      'work:resume',
      'work:stop',
      'work:rollback',
    ]);
    for (const call of invokeCalls) expect(call[1]).toEqual({ runId: 'run-1' });
    mocks.invoke.mockClear();
    api.ai.workApprove({ id: 'c1', scope: 'once', token: 'tk' });
    expect(mocks.invoke).toHaveBeenCalledWith('work:approve', { id: 'c1', scope: 'once', token: 'tk' });
    mocks.invoke.mockClear();
    api.ai.workReject({ id: 'c1', reason: '不' });
    expect(mocks.invoke).toHaveBeenCalledWith('work:reject', { id: 'c1', reason: '不' });

    mocks.on.mockClear();
    const off = api.ai.onWorkEvent(() => {});
    expect(mocks.on).toHaveBeenCalledWith('omnibox:aichat-event', expect.any(Function));
    expect(typeof off).toBe('function');
  });

  it('渲染层 facade 投影旧键但不扩大枚举面，也不暴露 ipcRenderer', () => {
    const g = globalThis as unknown as { window?: Record<string, unknown> };
    const previous = g.window;
    g.window = {};
    try {
      req(join(ROOT, 'app', 'omnibox-facade.cjs'));
      const facade = (g.window as { MB_OMNI: { create: (raw: unknown) => Record<string, any> } })
        .MB_OMNI;
      const routed = facade.create(api);

      expect(Object.keys(routed)).toEqual(Object.keys(api));
      expect(routed.ensure).toBe(api.legacy.ensure);
      expect(routed.tabs).toBe(api.tabs);
      expect('ensure' in routed).toBe(true);
      expect(routed.ipcRenderer).toBeUndefined();

      const stub = { ensure: () => 1 };
      expect(facade.create(stub)).toBe(stub);
      expect(facade.create(undefined)).toEqual({});
    } finally {
      g.window = previous;
    }
  });

  it('UI 调用点统一走 omni，源码树与 R3 真相源都不再平铺取属性', () => {
    for (const rel of ['app.js', 'output/MBX-融合版-R3-208/app.js']) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} 缺少 facade 初始化`).toContain(
        'const omni = MB_OMNI ? MB_OMNI.create(window.omnibox)',
      );
      const flatCalls = src
        .split('\n')
        .filter(
          (line) =>
            /window\.omnibox\.[A-Za-z_$]/.test(line) &&
            !/^\s*(\/\/|\*)/.test(line) &&
            !line.includes('const omni ='),
        );
      expect(flatCalls, `${rel} 仍有平铺调用：\n${flatCalls.join('\n')}`).toEqual([]);
    }
  });
});
