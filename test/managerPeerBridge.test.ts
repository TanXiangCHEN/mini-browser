import { describe, expect, it } from 'vitest';
import { createPeerBridge, isLoopbackUrl } from '../electron/manager/peer-bridge.mjs';

const okJson = (data: any) => ({ ok: true, status: 200, json: async () => data });

describe('M7 跨进程回报桥', () => {
  it('只接受回环地址，公网/畸形地址构造期拒绝', () => {
    expect(isLoopbackUrl('http://127.0.0.1:17861')).toBe(true);
    expect(isLoopbackUrl('http://localhost:1234')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:17861')).toBe(true);
    expect(isLoopbackUrl('https://evil.example.com')).toBe(false);
    expect(() =>
      createPeerBridge({
        baseUrl: 'https://evil.example.com',
        fetchImpl: async () => okJson({}) as any,
      }),
    ).toThrow();
  });

  it('report 群消息只带内容；complete 带 taskId/artifact；token 只进 header', async () => {
    let seen: any = null;
    const bridge = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return okJson({ ok: true }) as any;
      },
    });
    const r0 = await bridge.report({
      token: 'SECRET_TOKEN',
      name: '外部 Agent',
      content: '汇报内容',
    });
    expect(r0.ok).toBe(true);
    expect(seen.url).toBe('http://127.0.0.1:17861/report');
    expect(JSON.parse(seen.init.body).content).toBe('汇报内容');

    const r = await bridge.complete({
      token: 'SECRET_TOKEN',
      taskId: 't-1',
      artifact: '交付正文',
      name: '外部 Agent',
    });
    expect(r.ok).toBe(true);
    expect(r.taskId).toBe('t-1');
    expect(seen.url).toBe('http://127.0.0.1:17861/task');
    expect(seen.init.headers['x-mb-roundtable-token']).toBe('SECRET_TOKEN');
    expect(seen.url).not.toContain('SECRET_TOKEN');
    expect(seen.init.body).not.toContain('SECRET_TOKEN');
    const body = JSON.parse(seen.init.body);
    expect(body.action).toBe('complete');
    expect(body.taskId).toBe('t-1');
    expect(body.artifact).toBe('交付正文');
  });

  it('缺 token / 缺内容 / 缺 taskId 时 fail-closed，不发请求', async () => {
    let called = 0;
    const bridge = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async () => {
        called += 1;
        return okJson({ ok: true }) as any;
      },
    });
    expect((await bridge.report({ content: 'x' })).code).toBe('PEER_REJECTED');
    expect((await bridge.report({ token: 'tk' })).code).toBe('PEER_REJECTED');
    expect((await bridge.complete({ token: 'tk', artifact: 'x' })).code).toBe('PEER_REJECTED');
    expect((await bridge.complete({ token: 'tk', taskId: 't' })).code).toBe('PEER_REJECTED');
    expect(called).toBe(0);
  });

  it('桥拒绝 / 不可达返回结构化错误，不抛异常', async () => {
    const denied = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async () =>
        ({ ok: false, status: 401, json: async () => ({ ok: false, error: '令牌无效' }) }) as any,
    });
    const r1 = await denied.report({ token: 'bad', taskId: 't', artifact: 'x' });
    expect(r1.code).toBe('PEER_REJECTED');
    expect(r1.error).toContain('令牌无效');

    const down = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const r2 = await down.report({ token: 'tk', taskId: 't', artifact: 'x' });
    expect(r2.code).toBe('PEER_UNREACHABLE');
  });

  it('readTask 回读 artifact，group 走 query 且 token 仍在 header', async () => {
    let seen: any = null;
    const bridge = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return okJson({
          ok: true,
          tasks: [{ id: 't-9', artifact: '回报正文', status: 'done' }],
        }) as any;
      },
    });
    const r = await bridge.readTask({ token: 'TK', taskId: 't-9', group: '项目A' });
    expect(r.artifact).toBe('回报正文');
    expect(seen.url).toContain('group=' + encodeURIComponent('项目A'));
    expect(seen.init.headers['x-mb-roundtable-token']).toBe('TK');
  });

  it('回报正文按上限截断，避免超长内容进桥', async () => {
    let body: any = null;
    const bridge = createPeerBridge({
      baseUrl: 'http://127.0.0.1:17861',
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init.body));
        return okJson({ ok: true }) as any;
      },
    });
    await bridge.complete({ token: 'tk', taskId: 't', artifact: 'x'.repeat(100000) });
    expect(body.artifact.length).toBeLessThanOrEqual(4000);
  });
});
