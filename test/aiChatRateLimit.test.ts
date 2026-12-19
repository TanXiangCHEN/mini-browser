import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiChatSession } from '../electron/aichat/session.mjs';

const client: any = await import(`${process.cwd()}/electron/aichat/client.mjs`);

const SSE_OK =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
  'data: [DONE]\n\n';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AI chat rate-limit delays', () => {
  it('uses a short Retry-After value when it is longer than exponential backoff', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('{"error":{"code":1305,"message":"rate limited"}}', {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '1' },
        });
      }
      return new Response(SSE_OK, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const sleep = vi.fn(async () => {});
    const onRetry = vi.fn();

    const result = await client.chatCompletion(
      {
        endpoint: 'https://ark.example/v1',
        apiKey: 'k',
        model: 'm',
        messages: [],
        retry: { max: 1, baseMs: 0, sleep },
      },
      { onRetry },
    );

    expect(result.text).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1_000, expect.any(AbortSignal));
    expect(onRetry).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, waitMs: 1_000, retryAfterMs: 1_000 }),
    );
  });

  it('fails immediately when Retry-After would require a long wait', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":{"message":"429 Too Many Requests"}}', {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '20' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const sleep = vi.fn(async () => {});

    await expect(
      client.chatCompletion({
        endpoint: 'https://ark.example/v1',
        apiKey: 'k',
        model: 'm',
        messages: [],
        retry: { max: 3, baseMs: 0, sleep },
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429, retryAfterMs: 20_000 });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('returns actionable retry timing when retries are exhausted', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":{"code":1305,"message":"rate limited"}}', {
          status: 429,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    let error: any;
    try {
      await client.chatCompletion({
        endpoint: 'https://ark.example/v1',
        apiKey: 'k',
        model: 'm',
        messages: [],
        retry: { max: 0, baseMs: 0 },
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({ code: 'RATE_LIMITED', status: 429, retryAfterMs: 30_000 });
    expect(error.message).toContain('稍后再试或换用其它模型');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe('AI chat rate-limit cooldown', () => {
  it('blocks a repeated request without fetching and tells the user to wait or switch models', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":{"message":"429 Too Many Requests"}}', {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '20' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const events: Array<Record<string, unknown>> = [];
    const session = createAiChatSession({
      config: () => ({ endpoint: 'https://ark.example/v1', model: 'm', apiKey: 'k' }),
      agentEnabled: () => false,
      onEvent: (event: Record<string, unknown>) => events.push(event),
    });

    const first = await session.send({ text: 'first' });
    const second = await session.send({ text: 'second' });

    expect(first).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(second).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(String(second.error)).toMatch(/等待约 \d+ 秒或切换其它模型/);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === 'error')).toHaveLength(2);
  });
});
