import { describe, expect, it } from 'vitest';
import {
  buildTabContextScript,
  normalizeTabContext,
  TAB_CONTEXT_CHAR_LIMIT,
} from '../electron/reader/extract.mjs';
import { createReaderEngine } from '../electron/reader/engine.mjs';

describe('显式标签正文读取', () => {
  it('注入脚本先 clone DOM，长度上限写死在脚本里且不改原页面', () => {
    const script = buildTabContextScript(500);
    expect(script).toContain('cloneNode(true)');
    expect(script).toContain('var LIMIT = 500');
    expect(script).not.toContain('appendChild');
    expect(script).not.toContain('document.body.append');
  });

  it('返回侧二次夹长度并清理空白', () => {
    const result = normalizeTabContext(
      { ok: true, url: 'https://a.test', title: 'A', text: '  中文正文  ', truncated: false },
      { maxChars: 4 },
    );
    expect(result).toMatchObject({ ok: true, chars: 4, text: '中文正文', truncated: true });
  });

  it('超限的 maxChars 不会突破 12000 字硬上限', () => {
    const script = buildTabContextScript(999999);
    expect(script).toContain(`var LIMIT = ${TAB_CONTEXT_CHAR_LIMIT}`);
    const normalized = normalizeTabContext(
      { ok: true, url: 'https://a.test', text: 'x'.repeat(12010) },
      { maxChars: 999999 },
    );
    expect(normalized.chars).toBe(TAB_CONTEXT_CHAR_LIMIT);
    expect(normalized.truncated).toBe(true);
  });

  it('目标 URL 与来源不一致时拒绝读取', async () => {
    const engine = createReaderEngine();
    const wc = {
      getURL: () => 'https://actual.test',
      getTitle: () => '实际页面',
      isDestroyed: () => false,
      executeJavaScript: async () => ({ ok: true, text: '不该被使用' }),
    };
    const result = await engine.extractContext(wc, { expectedUrl: 'https://expected.test' });
    expect(result).toMatchObject({ ok: false, reason: 'url-mismatch' });
  });

  it('正常读取返回最小上下文，失败只影响当前页', async () => {
    const engine = createReaderEngine();
    const wc = {
      getURL: () => 'https://a.test',
      getTitle: () => '页面 A',
      isDestroyed: () => false,
      executeJavaScript: async () => ({
        ok: true,
        url: 'https://a.test',
        title: '页面 A',
        text: '这是正文',
        chars: 4,
        truncated: false,
      }),
    };
    const ctx = await engine.extractContext(wc, { expectedUrl: 'https://a.test', maxChars: 12000 });
    expect(ctx).toMatchObject({ ok: true, title: '页面 A', text: '这是正文' });
    const broken = {
      getURL: () => 'https://b.test',
      isDestroyed: () => false,
      executeJavaScript: async () => {
        throw new Error('page crashed');
      },
    };
    await expect(engine.extractContext(broken)).resolves.toMatchObject({
      ok: false,
      reason: 'exec-failed',
    });
  });
});
