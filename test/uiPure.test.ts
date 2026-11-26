// @vitest-environment happy-dom
//
// 渲染层纯函数的第一批单测（P1-3）。
//
// 为什么值得先测这五个：它们全都参与 innerHTML 拼接——页面标题、下载文件名、
// 备注都来自外部，一旦转义漏一处就是渲染进程内的 XSS；而 app.js 里
// 既没有模块边界也没有任何测试，只能靠 Electron 端到端碰运气。
//
// 这里同时锁一条「不重复实现」的契约：app.js 里的同名函数必须只剩包装，
// 否则逻辑会分裂成两份，测试通过而线上走的是另一份。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const PURE = require('../app/ui-pure.cjs') as {
  escapeHtml: (s: unknown) => string;
  hostOf: (u: unknown) => string;
  omniMark: (text: unknown, q: string) => string;
  fmtBytes: (n: unknown) => string;
  matchDlFilter: (
    d: { state?: string; filename?: string; url?: string; note?: string },
    isLive: boolean,
    filter: { q?: string; state?: string },
  ) => boolean;
};

describe('escapeHtml', () => {
  it('五个字符全部转义，且不重复转义', () => {
    expect(PURE.escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('非字符串输入按 String() 处理，null 不会抛错', () => {
    expect(PURE.escapeHtml(0)).toBe('0');
    expect(PURE.escapeHtml(null)).toBe('null');
  });
});

describe('hostOf', () => {
  it('去掉 www. 前缀，保留多级域名', () => {
    expect(PURE.hostOf('https://www.baidu.com/s?wd=1')).toBe('baidu.com');
    expect(PURE.hostOf('https://docs.python.org/3/')).toBe('docs.python.org');
  });

  it('本地文件单独给中文标签，非法输入原样返回', () => {
    expect(PURE.hostOf('file:///C:/a.html')).toBe('本地文件');
    expect(PURE.hostOf('not a url')).toBe('not a url');
    expect(PURE.hostOf('')).toBe('');
  });
});

describe('omniMark', () => {
  it('命中片段包 mark，大小写不敏感但保留原文大小写', () => {
    expect(PURE.omniMark('Google Docs', 'docs')).toBe('Google <mark>Docs</mark>');
  });

  it('未命中 / 空查询：整串转义，不产生标签', () => {
    expect(PURE.omniMark('<b>x</b>', 'zzz')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(PURE.omniMark('<b>x</b>', '')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(PURE.omniMark(null, 'x')).toBe('');
  });

  it('命中片段本身也要转义：不会把标签拼进 mark 里', () => {
    const out = PURE.omniMark('<img src=x>', '<img');
    expect(out).toBe('<mark>&lt;img</mark> src=x&gt;');
  });

  it('DOM 级：恶意标题渲染后不产生 img 元素，文本内容不被篡改', () => {
    const payload = '<img src=x onerror=alert(1)> 百度一下';
    const host = document.createElement('div');
    host.innerHTML = PURE.omniMark(payload, '百度');

    expect(host.querySelectorAll('mark')).toHaveLength(1);
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toBe(payload);
  });
});

describe('fmtBytes', () => {
  it('四档边界：B / KB / MB / GB', () => {
    expect(PURE.fmtBytes(0)).toBe('0 B');
    expect(PURE.fmtBytes(1023)).toBe('1023 B');
    expect(PURE.fmtBytes(1024)).toBe('1.0 KB');
    expect(PURE.fmtBytes(1024 * 1024)).toBe('1.0 MB');
    expect(PURE.fmtBytes(1024 * 1024 * 1024)).toBe('1.00 GB');
  });

  it('脏数据不产生 NaN 文案', () => {
    expect(PURE.fmtBytes(undefined)).toBe('0 B');
    expect(PURE.fmtBytes('abc')).toBe('0 B');
  });
});

describe('matchDlFilter', () => {
  const done = { state: 'completed', filename: 'report.pdf', url: 'https://x/y', note: '' };
  const failed = {
    state: 'failed',
    filename: 'movie.mp4',
    url: 'https://bilibili.com/v',
    note: 'HTTP 403',
  };
  const running = { state: 'progressing', filename: 'a.zip', url: '', note: '' };

  it('状态筛选：completed / failed / active 各自只放行对应记录', () => {
    expect(PURE.matchDlFilter(done, false, { state: 'completed' })).toBe(true);
    expect(PURE.matchDlFilter(failed, false, { state: 'completed' })).toBe(false);
    expect(PURE.matchDlFilter(failed, false, { state: 'failed' })).toBe(true);
    expect(PURE.matchDlFilter(running, false, { state: 'active' })).toBe(true);
    expect(PURE.matchDlFilter(done, false, { state: 'active' })).toBe(false);
  });

  it('active 也包含 cancelled / interrupted / 仍有 session 的记录', () => {
    expect(PURE.matchDlFilter({ state: 'cancelled' }, false, { state: 'active' })).toBe(true);
    expect(PURE.matchDlFilter({ state: 'interrupted' }, false, { state: 'active' })).toBe(true);
    expect(PURE.matchDlFilter({ state: 'completed' }, true, { state: 'active' })).toBe(true);
  });

  it('关键字覆盖文件名 / URL / 备注，大小写与空白都归一', () => {
    expect(PURE.matchDlFilter(failed, false, { q: '  BILIBILI ' })).toBe(true);
    expect(PURE.matchDlFilter(failed, false, { q: '403' })).toBe(true);
    expect(PURE.matchDlFilter(failed, false, { q: 'movie' })).toBe(true);
    expect(PURE.matchDlFilter(done, false, { q: 'movie' })).toBe(false);
    expect(PURE.matchDlFilter(done, false, {})).toBe(true);
  });
});

describe('app.js 只保留包装，不复制实现', () => {
  const appSource = readFileSync(join(ROOT, 'app.js'), 'utf8');

  it('五个函数都转调 MB_PURE', () => {
    for (const name of ['escapeHtml', 'hostOf', 'omniMark', 'fmtBytes', 'matchDlFilter']) {
      expect(appSource).toContain(`MB_PURE.${name}(`);
    }
  });

  it('app.js 里不再有第二份转义表 / 体积换算分支', () => {
    expect(appSource).not.toContain("'&': '&amp;'");
    expect(appSource).not.toContain(".toFixed(2) + ' GB'");
  });
});
