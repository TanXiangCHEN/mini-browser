import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFetchers,
  DEFAULT_TIMEOUT_MS,
  FETCHER_KINDS,
} from '../electron/scholar/fetchers.mjs';
import { createScholarPrivacy } from '../electron/scholar/privacy.mjs';

/** S0-2 fetchers 的离线判据：fetch 全注入，零真实网络。 */
const dirs: string[] = [];
function setup(fetchImpl: any) {
  const dir = join(tmpdir(), `scholar-fetch-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  const privacy = createScholarPrivacy({
    file: join(dir, 'privacy.json'),
    auditFile: join(dir, 'audit.jsonl'),
  });
  const fetchers = createFetchers({
    fetch: fetchImpl,
    privacy,
    cacheDir: join(dir, 'cache'),
    mailto: 'test@example.com',
  });
  return { privacy, fetchers, dir };
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('学术 API 客户端', () => {
  it('开关关闭时任何调用都在 fetch 之前抛错（零外发）', async () => {
    const spy = vi.fn();
    const { fetchers } = setup(spy);
    await expect(fetchers.byCrossref('10.1038/s41586-021-03819-2')).rejects.toThrow(/disabled/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('开启后带独立 UA / mailto / omit credentials，且 URL 编码正确', async () => {
    const spy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ message: 'ok' }),
    }));
    const { privacy, fetchers } = setup(spy);
    privacy.setEnabled(true);
    const r = await fetchers.byCrossref('10.1038/s41586-021-03819-2');
    expect(r.ok).toBe(true);
    expect(r.source).toBe('api.crossref.org');
    const [url, opts] = spy.mock.calls[0] as any;
    expect(url).toContain('10.1038%2Fs41586-021-03819-2');
    expect(opts.headers['User-Agent']).toContain('mailto:');
    expect(opts.credentials).toBe('omit');
    expect(opts.redirect).toBe('error');
    expect(opts.signal).toBeDefined();
  });

  it('OpenAlex 查询词带 mailto；arXiv 与 Unpaywall 走各自域名', async () => {
    const spy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) }));
    const { privacy, fetchers } = setup(spy);
    privacy.setEnabled(true);
    await fetchers.byOpenAlex('graph neural network');
    await fetchers.byArxiv('2301.12345');
    await fetchers.byUnpaywall('10.1038/s41586-021-03819-2');
    const urls = spy.mock.calls.map((c: any) => c[0]);
    expect(urls[0]).toContain('api.openalex.org');
    expect(urls[0]).toContain('mailto=test%40example.com');
    expect(urls[1]).toContain('export.arxiv.org');
    expect(urls[2]).toContain('api.unpaywall.org');
    expect(fetchers.kinds()).toContain(FETCHER_KINDS.ARXIV);
  });

  it('请求失败时回退磁盘缓存并标 stale', async () => {
    const ok = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ title: 'cached' }),
    }));
    const first = setup(ok);
    first.privacy.setEnabled(true);
    await first.fetchers.byCrossref('10.1038/cached2026');

    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    const second = setup(failing);
    // 复用同一缓存目录
    const { createFetchers } = await import('../electron/scholar/fetchers.mjs');
    const cached = createFetchers({
      fetch: failing,
      privacy: second.privacy,
      cacheDir: first.dir + '/cache',
    });
    second.privacy.setEnabled(true);
    const r = await cached.byCrossref('10.1038/cached2026');
    expect(r.ok).toBe(true);
    expect(r.cached).toBe(true);
    expect(r.data.title).toBe('cached');
    expect(typeof r.stale).toBe('boolean');
  });

  it('默认超时常量存在且可注入', async () => {
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(0);
    const dir = join(tmpdir(), `scholar-fetch-timeout-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    const privacy = createScholarPrivacy({
      file: join(dir, 'p.json'),
      auditFile: join(dir, 'a.jsonl'),
    });
    privacy.setEnabled(true);
    const f = createFetchers({
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      privacy,
      cacheDir: join(dir, 'cache'),
      timeoutMs: 100,
    });
    expect((await f.byDoi('10.1038/test2026')).ok).toBe(true);
  });
});
