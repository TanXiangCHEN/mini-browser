import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildChatRequest } from '../electron/aichat/request-shape.mjs';

const client: any = await import(`${process.cwd()}/electron/aichat/client.mjs`);

const SSE_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
  'data: [DONE]\n\n';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('reasoning request shape', () => {
  it('sends reasoning_effort only for a declared OpenAI adapter', () => {
    const body = buildChatRequest({
      model: 'm',
      messages: [],
      reasoning: { level: 'deep', adapter: 'openai-effort' },
    });
    expect(body.reasoning_effort).toBe('high');
    expect(body).not.toHaveProperty('adapter');
    expect(body).not.toHaveProperty('levels');
  });

  it('does not invent unsupported fields', () => {
    const body = buildChatRequest({
      model: 'local',
      messages: [],
      reasoning: { level: 'deep', adapter: 'none' },
    });
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('reasoning_budget');
  });

  it('uses only a declared custom field and mapped primitive value', () => {
    const body = buildChatRequest({
      model: 'custom',
      messages: [],
      reasoning: {
        level: 'balanced',
        adapter: 'custom-json',
        field: 'thinking_budget',
        levels: { fast: 512, balanced: 2048, deep: 8192 },
      },
    });
    expect(body.thinking_budget).toBe(2048);
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('drops an invalid custom field', () => {
    const body = buildChatRequest({
      model: 'custom',
      messages: [],
      reasoning: {
        level: 'deep',
        adapter: 'custom-json',
        field: 'api_key',
        levels: { fast: 'a', balanced: 'b', deep: 'c' },
      },
    });
    expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'stream', 'temperature']);
  });
});

describe('reasoning client and failover', () => {
  it('builds the actual fetch body through request-shape', async () => {
    let sent: any;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body || '{}'));
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    await client.chatCompletion({
      endpoint: 'https://api.example.test/v1',
      apiKey: 'k',
      model: 'm',
      messages: [],
      reasoning: { level: 'deep', adapter: 'openai-effort' },
    });
    expect(sent.reasoning_effort).toBe('high');
    expect(sent).not.toHaveProperty('adapter');
  });

  it('re-resolves adapters for each failover candidate', async () => {
    const bodies: any[] = [];
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body || '{}')));
      calls += 1;
      if (calls === 1) return new Response('temporary', { status: 500 });
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await client.chatCompletionWithFailover({
      endpoint: 'https://a.example/v1',
      apiKey: 'a',
      model: 'a-model',
      messages: [],
      reasoning: { level: 'deep', adapter: 'openai-effort' },
      chain: [
        {
          endpoint: 'https://a.example/v1',
          apiKey: 'a',
          model: 'a-model',
          capability: { reasoning: { adapter: 'openai-effort' } },
        },
        {
          endpoint: 'https://b.example/v1',
          apiKey: 'b',
          model: 'b-model',
          capability: { reasoning: { adapter: 'none' } },
        },
      ],
    });

    expect(result.text).toBe('ok');
    expect(bodies[0].reasoning_effort).toBe('high');
    expect(bodies[1]).not.toHaveProperty('reasoning_effort');
  });

  it('skips a tool-incompatible failover candidate', async () => {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      seen.push(String(url));
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const used: any[] = [];

    const result = await client.chatCompletionWithFailover(
      {
        endpoint: 'https://a.example/v1',
        apiKey: 'a',
        model: 'a-model',
        messages: [],
        tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }],
        requiresToolCalling: true,
        chain: [
          {
            endpoint: 'https://a.example/v1',
            apiKey: 'a',
            model: 'a-model',
            capability: { toolCalling: false },
          },
          {
            endpoint: 'https://b.example/v1',
            apiKey: 'b',
            model: 'b-model',
            capability: { toolCalling: true },
          },
        ],
      },
      { onFailover: (info: any) => used.push(info) },
    );

    expect(result.text).toBe('ok');
    expect(seen).toEqual(['https://b.example/v1/chat/completions']);
    expect(used).toContainEqual(expect.objectContaining({ type: 'used', index: 1 }));
  });

  it('fails clearly when no candidate can call tools', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      client.chatCompletionWithFailover({
        endpoint: 'https://a.example/v1',
        apiKey: 'a',
        model: 'a-model',
        messages: [],
        tools: [{ type: 'function', function: { name: 'x' } }],
        requiresToolCalling: true,
        chain: [
          {
            endpoint: 'https://a.example/v1',
            apiKey: 'a',
            model: 'a-model',
            capability: { toolCalling: false },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'TOOL_CALLING_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
