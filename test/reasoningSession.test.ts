import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiChatSession } from '../electron/aichat/session.mjs';

const SSE_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
  'data: [DONE]\n\n';

const OPENAI = {
  toolCalling: true,
  reasoning: { adapter: 'openai-effort', field: 'reasoning_effort', levels: {} },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sessionFor(flag: boolean, config: Record<string, unknown>) {
  const events: Array<Record<string, unknown>> = [];
  const session = createAiChatSession({
    config: () => ({
      endpoint: 'https://api.example.test/v1',
      apiKey: 'k',
      model: 'm',
      ...config,
    }),
    workFeatureEnabled: (key: string) => key === 'agent.reasoningControls' && flag,
    onEvent: (event: Record<string, unknown>) => events.push(event),
  });
  return { session, events };
}

function sseToolRead(): string {
  return (
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"workspace_read","arguments":"{\\"path\\":\\"a.ts\\",\\"limit\\":3600}"}}]}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n' +
    'data: [DONE]\n\n'
  );
}

describe('P5 session reasoning controls', () => {
  it('applies the fast budget and native field when the flag is on', async () => {
    let body: any;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body || '{}'));
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = sessionFor(true, { capability: OPENAI, reasoningLevel: 'fast' });

    const result = await h.session.send({ text: '简单问题' });

    expect(result).toMatchObject({ ok: true });
    expect(body.reasoning_effort).toBe('low');
    expect(result.stats).toMatchObject({
      budget: 4,
      reasoningLevel: 'fast',
      reasoningRequested: 'fast',
      reasoningNative: true,
    });
    expect(h.events.find((event) => event.type === 'reasoning-profile')).toMatchObject({
      level: 'fast',
      budgetRounds: 4,
      contextLines: 240,
      native: true,
    });
  });

  it('preserves legacy budgets and sends no native field when the flag is off', async () => {
    let body: any;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body || '{}'));
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = sessionFor(false, { capability: OPENAI, reasoningLevel: 'deep' });

    const result = await h.session.send({ text: '普通问题' });

    expect(result).toMatchObject({ ok: true, stats: { budget: 6 } });
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(h.events.some((event) => event.type === 'reasoning-profile')).toBe(false);
  });

  it('raises explicit fast for a write request', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(SSE_OK, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const h = sessionFor(true, {
      capability: { toolCalling: true, reasoning: { adapter: 'none' } },
      reasoningLevel: 'fast',
    });

    const result = await h.session.send({ text: '修复文件并运行测试' });

    expect(result.stats).toMatchObject({
      budget: 10,
      reasoningLevel: 'balanced',
      reasoningRequested: 'fast',
      reasoningNative: false,
    });
  });

  it('clamps workspace reads to the selected context budget', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return new Response(calls === 1 ? sseToolRead() : SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const workspaceRead = vi.fn(async ({ path, limit }: { path: string; limit: number }) => ({
      ok: true,
      path,
      text: 'export const a = 1;',
      chars: 19,
      hasMore: false,
      limit,
    }));
    const events: Array<Record<string, unknown>> = [];
    const session = createAiChatSession({
      config: () => ({
        endpoint: 'https://api.example.test/v1',
        apiKey: 'k',
        model: 'm',
        capability: { toolCalling: true, reasoning: { adapter: 'none' } },
        reasoningLevel: 'fast',
      }),
      workspaceInfo: () => ({ workspace: 'D:\\repo' }),
      workspaceRead,
      workFeatureEnabled: (key: string) => key === 'agent.reasoningControls',
      onEvent: (event: Record<string, unknown>) => events.push(event),
    });

    const result = await session.send({ text: '读一个文件' });

    expect(result).toMatchObject({ ok: true, stats: { budget: 4, tools: 1 } });
    expect(workspaceRead).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'a.ts', limit: 1_200 }),
    );
    expect(events.find((event) => event.type === 'reasoning-profile')).toMatchObject({
      level: 'fast',
      contextLines: 240,
    });
  });

  it('returns a structured terminal error when the total reasoning budget times out', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        async (_url: string, init?: RequestInit) =>
          await new Promise<Response>((_resolve, reject) => {
            const abort = () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            };
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener('abort', abort, { once: true });
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const h = sessionFor(true, {
        capability: { toolCalling: true, reasoning: { adapter: 'none' } },
        reasoningLevel: 'fast',
      });
      const pending = h.session.send({ text: '慢请求' });
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: false, code: 'REASONING_TIMEOUT' });
      expect(result.stats).toMatchObject({ endReason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});
