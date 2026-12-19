import { describe, expect, it, vi } from 'vitest';
import { createToolDispatcher } from '../electron/aichat/tool-dispatch.mjs';

function makeDispatcher(overrides = {}) {
  const deps = {
    workspaceRead: vi.fn(async ({ path }: { path: string }) => ({
      ok: true,
      path,
      text: 'hello',
    })),
    memorySearch: vi.fn(async ({ query }: { query: string }) => ({
      ok: true,
      query,
      items: [],
    })),
    webFetch: vi.fn(async ({ url }: { url: string }) => ({
      ok: true,
      url,
      text: 'page',
    })),
    runAction: vi.fn(async () => ({ ok: true, url: 'https://example.com' })),
    browserActionGate: vi.fn(async () => ({ ok: true, confirmed: true })),
    ...overrides,
  };
  const cli = { call: vi.fn(async () => ({ ok: true, text: 'cli' })) };
  const onPlan = vi.fn();
  const dispatcher = createToolDispatcher({
    deps,
    getTurnId: () => 't1',
    getSignal: () => null,
    getCli: () => cli,
    classifyBrowserRisk: (_name: string, args: Record<string, unknown>) => ({
      needConfirm: String(args.text || args.value || '').includes('提交'),
      word: '提交',
    }),
    onPlan,
  });
  return { dispatcher, deps, cli, onPlan };
}

describe('aichat tool dispatcher', () => {
  it('dispatches plan, workspace, memory and web tools', async () => {
    const { dispatcher, deps, onPlan } = makeDispatcher();
    await expect(
      dispatcher.execute({ name: 'plan', args: { steps: ['一', '二'] } }),
    ).resolves.toMatchObject({ ok: true, steps: ['一', '二'] });
    expect(onPlan).toHaveBeenCalledWith(['一', '二']);
    await dispatcher.execute({ name: 'workspace_read', args: { path: 'a.ts' } });
    await dispatcher.execute({ name: 'memory_search', args: { query: 'q' } });
    await dispatcher.execute({ name: 'web_fetch', args: { url: 'https://x.test' } });
    expect(deps.workspaceRead).toHaveBeenCalledWith(expect.objectContaining({ path: 'a.ts' }));
    expect(deps.memorySearch).toHaveBeenCalledWith(expect.objectContaining({ query: 'q' }));
    expect(deps.webFetch).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://x.test' }));
  });

  it('routes CLI through the executor with the current turn', async () => {
    const { dispatcher, cli } = makeDispatcher();
    await dispatcher.execute({ name: 'cli_result', args: { id: 'c1' } });
    expect(cli.call).toHaveBeenCalledWith(
      'cli_result',
      expect.objectContaining({ id: 'c1' }),
      expect.objectContaining({ turnId: 't1', runId: '' }),
    );
  });

  it('uses the existing risk gate only for risky browser writes', async () => {
    const { dispatcher, deps } = makeDispatcher();
    await dispatcher.execute({
      name: 'click',
      args: { text: '提交订单' },
    });
    expect(deps.browserActionGate).toHaveBeenCalledOnce();
    expect(deps.runAction).not.toHaveBeenCalled();

    await dispatcher.execute({ name: 'click', args: { text: '查看详情' } });
    expect(deps.runAction).toHaveBeenCalledWith(
      'click',
      expect.objectContaining({ text: '查看详情' }),
      {},
    );
  });

  it('rejects unknown tools', async () => {
    const { dispatcher } = makeDispatcher();
    await expect(dispatcher.execute({ name: 'unknown', args: {} })).rejects.toThrow('不认识的工具');
  });
});
