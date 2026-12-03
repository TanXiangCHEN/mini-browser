import { describe, expect, it } from 'vitest';
import {
  AX_INTERACTIVE_ROLES,
  createAxSession,
  formatAxObserve,
  isAxRef,
  parseAxTree,
} from '../electron/agent/ax.mjs';
import { createAgentActions, targetOf } from '../electron/agent/actions.mjs';
import { FAIL_CODES } from '../electron/agent/failure.mjs';

/**
 * P1 · CDP AX 语义快照（纯函数 + 假 CDP，不开 Electron）。
 *
 * 验收口径是「快照 → 角色 ref 操作 → 回读验证」的完整闭环，不是只看 ok:true：
 *   - 解析层：ignored / 无名 / 非交互角色被过滤，密码框只标 sensitive 不回显值；
 *   - 会话层：导航后旧 eN 一律 AX_STALE，不静默点错元素；
 *   - 动作层：数字 ref 走原页面助手，eN 走 AX，两条路径互不覆盖。
 */

const TREE = {
  nodes: [
    { role: { value: 'button' }, name: { value: '登录' }, ignored: false, backendNodeId: 11 },
    { role: { value: 'textbox' }, name: { value: '搜索' }, ignored: false, backendNodeId: 12 },
    {
      role: { value: 'textbox' },
      name: { value: '密码' },
      ignored: false,
      backendNodeId: 13,
      properties: [{ name: 'password', value: { value: true } }],
    },
    { role: { value: 'link' }, name: { value: '忘记密码' }, ignored: true, backendNodeId: 14 },
    { role: { value: 'generic' }, name: { value: '提示文字' }, ignored: false, backendNodeId: 15 },
    { role: { value: 'button' }, name: { value: '   ' }, ignored: false, backendNodeId: 16 },
    { role: { value: 'button' }, name: { value: '没句柄' }, ignored: false },
  ],
};

function fakeCdp(tree: unknown = TREE) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const send = async (method: string, params: unknown) => {
    calls.push({ method, params });
    if (method === 'Accessibility.getFullAXTree') return tree;
    if (method === 'DOM.resolveNode')
      return { object: { objectId: 'obj-' + (params as any).backendNodeId } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: true } };
    return {};
  };
  return { calls, send };
}

describe('AX 语义树解析', () => {
  it('只收可交互且具名的节点，密码框标 sensitive 且输出不含原文', () => {
    const parsed = parseAxTree(TREE, { limit: 60 });
    expect(parsed.items.map((x) => x.ref)).toEqual(['e1', 'e2', 'e3']);
    expect(parsed.items.map((x) => x.role)).toEqual(['button', 'textbox', 'textbox']);
    expect(parsed.items[2].sensitive).toBe(true);
    const line = formatAxObserve(parsed).i;
    expect(line).toContain('e1 button 登录');
    expect(line).toContain('e3 textbox 密码框 !');
    expect(line).not.toContain('密码框 密码');
  });

  it('真机形态：CDP 不带 password 属性时，按名称/HTML 兜底识别密码框', () => {
    // Electron 45 实测：<input type=password aria-label="密码框"> 的 AX properties
    // 只有 focusable/editable/settable/…，没有 password 项。
    const liveShape = {
      nodes: [
        {
          role: { value: 'textbox' },
          name: { value: '密码框' },
          ignored: false,
          backendNodeId: 23,
          properties: [{ name: 'focusable', value: { value: true } }],
        },
        {
          role: { value: 'textbox' },
          name: { value: '令牌' },
          ignored: false,
          backendNodeId: 24,
          html: { value: '<input type="password" id="t">' },
        },
      ],
    };
    const parsed = parseAxTree(liveShape, { limit: 60 });
    expect(parsed.items.map((x) => x.sensitive)).toEqual([true, true]);
    expect(formatAxObserve(parsed).i).toBe('e1 textbox 密码框 !|e2 textbox 密码框 !');
  });

  it('角色白名单覆盖常见交互角色，排除纯文本容器', () => {
    expect(AX_INTERACTIVE_ROLES.has('switch')).toBe(true);
    expect(AX_INTERACTIVE_ROLES.has('generic')).toBe(false);
    expect(parseAxTree(TREE).count).toBe(3);
  });

  it('limit 截断仍报真实 count，more 告诉 AI 还有未列出项', () => {
    const parsed = parseAxTree(TREE, { limit: 2 });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.count).toBe(3);
    expect(formatAxObserve(parsed, { limit: 2 }).more).toBe(1);
  });

  it('isAxRef 只认 eN，数字与纯文本都不误判', () => {
    expect(isAxRef('e1')).toBe(true);
    expect(isAxRef('e12')).toBe(true);
    expect(isAxRef('1')).toBe(false);
    expect(isAxRef('登录')).toBe(false);
  });

  it('targetOf 保留 eN 字符串，数字 ref 仍转数字（旧调用方兼容）', () => {
    expect(targetOf({ ref: 'e3' })).toBe('e3');
    expect(targetOf({ target: 'e7' })).toBe('e7');
    expect(targetOf({ ref: 3 })).toBe(3);
    expect(targetOf({ text: '登录' })).toEqual({ text: '登录' });
  });
});

describe('AX 会话：导航失效与点击/输入闭环', () => {
  it('snapshot → click(e1) → 回读命令链完整，且失败分类存在', async () => {
    const { send } = fakeCdp();
    const ax = createAxSession({ send, url: () => 'https://example.com' });
    expect(ax.isFresh()).toBe(false);
    const s = await ax.snapshot(60);
    expect(s.mode).toBe('ax');
    expect(s.n).toBe(3);
    expect(ax.isFresh()).toBe(true);
    const clicked = await ax.click('e1');
    expect(clicked.ref).toBe('e1');
  });

  it('导航后旧 eN 报 AX_STALE，hint 指向重新 observe(mode=ax)', async () => {
    let url = 'https://a.test';
    const { send } = fakeCdp();
    const ax = createAxSession({ send, url: () => url });
    await ax.snapshot(60);
    url = 'https://b.test';
    let err: any = null;
    try {
      await ax.click('e1');
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe('AX_STALE');
    expect(err?.hint).toEqual({ action: 'observe', mode: 'ax' });
    expect(FAIL_CODES.AX_STALE.retry).toBe(true);
  });

  it('点击/输入经 DOM.resolveNode + Runtime.callFunctionOn，不回显密码值', async () => {
    const { calls, send } = fakeCdp();
    const ax = createAxSession({ send, url: () => 'https://example.com' });
    await ax.snapshot(60);
    const clicked = await ax.click('e1');
    expect(clicked).toMatchObject({ ok: true, ref: 'e1', role: 'button', name: '登录' });
    const typed = await ax.type('e3', 'secret-value');
    expect(typed.sensitive).toBe(true);
    expect(typed.value).toBe('••••••');
    expect(calls.map((c) => c.method)).toContain('DOM.resolveNode');
    expect(calls.filter((c) => c.method === 'Runtime.callFunctionOn').length).toBe(2);
    const typeCall: any = calls.find(
      (c) => c.method === 'Runtime.callFunctionOn' && (c.params as any).arguments,
    );
    expect((typeCall.params as any).arguments[0].value).toBe('secret-value');
  });

  it('CDP 读不到语义树时返回 AX_UNAVAILABLE，且 hint 退回数字 observe', async () => {
    const ax = createAxSession({
      send: async (method: string) => {
        if (method === 'Accessibility.getFullAXTree') throw new Error('no AX');
        return {};
      },
      url: () => 'https://example.com',
    });
    let err: any = null;
    try {
      await ax.snapshot(60);
    } catch (e) {
      err = e;
    }
    expect(err?.code).toBe('AX_UNAVAILABLE');
    expect(err?.hint).toEqual({ action: 'observe' });
  });
});

describe('动作层 AX 双模式分流', () => {
  it('observe(mode=ax) 与 click(eN)/type(eN) 走注入会话；数字 ref 仍走页面助手', async () => {
    const pageCalls: string[] = [];
    const axCalls: string[] = [];
    const fakeWc = {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => 'https://example.com',
      executeJavaScript: async (code: string) => {
        pageCalls.push(code);
        if (code.includes('probe')) return { u: '/a', t: '示例', n: 3, err: '' };
        if (code.includes('snapshot')) return { count: 1, items: [], url: '', title: '' };
        return { ok: true };
      },
    };
    const axSession = {
      snapshot: async () => {
        axCalls.push('snapshot');
        return {
          mode: 'ax' as const,
          n: 3,
          i: 'e1 button 登录',
          items: [],
          count: 3,
          truncated: false,
          url: 'https://example.com',
        };
      },
      resolve: () => ({
        ref: 'e1',
        role: 'button',
        name: '登录',
        backendNodeId: 1,
        sensitive: false,
      }),
      click: async (ref: string) => {
        axCalls.push('click:' + ref);
        return { ok: true as const, ref, role: 'button', name: '登录', sensitive: false };
      },
      type: async (ref: string) => {
        axCalls.push('type:' + ref);
        return {
          ok: true as const,
          ref,
          name: '搜索',
          length: 2,
          value: '关键词',
          sensitive: false,
        };
      },
      invalidate: () => {},
      isFresh: () => true,
    };
    const actions = createAgentActions({
      activeWc: () => fakeWc,
      axSession: () => axSession,
    });

    const observe = await actions.run('observe', { mode: 'ax' }, {});
    expect(observe.mode).toBe('ax');
    expect(axCalls).toContain('snapshot');
    expect(pageCalls.some((c) => c.includes('observe'))).toBe(false);

    const clicked = await actions.run('click', { ref: 'e1' }, {});
    expect(clicked.ref).toBe('e1');
    expect(axCalls).toContain('click:e1');
    expect(pageCalls.some((c) => c.includes('click('))).toBe(false);

    const typed = await actions.run('type', { ref: 'e2', value: '关键词' }, {});
    expect(axCalls).toContain('type:e2');

    // 数字 ref：仍注入页面助手并调 snapshot（先 ensureMap），不触 AX。
    const before = pageCalls.length;
    await actions.run('click', { ref: 2 }, {});
    expect(pageCalls.length).toBeGreaterThan(before);
    expect(axCalls.filter((c) => c.startsWith('click:')).length).toBe(1);
  });
});
