//
// Web 完整模式（`npm run app:web` → GET /app）的资源托管契约。
//
// 为什么需要这条：/app 是把根目录 index.html 直接喂给浏览器，页面里的相对路径
// 会按**站点根**解析。demo/server.ts 只托管它显式登记的几个路径，所以「index.html
// 引用了某个脚本，但服务端没托管」不会在 Electron 里暴露（file:// 直接读盘），
// 只会在 Web 模式里变成一次静默 404。
//
// 2026-11-26 就是这么踩到的：抽出 app/ui-pure.cjs 后只加了 <script>，忘了加路由，
// 结果 /app 页面的 app.js 在首个 escapeHtml 调用处抛错，verify:kernel 的
// 「遥控器 → 内核导航链路」「导航后焦点交回输入代理」两条用例直接 FAIL，
// 而 fast 门禁（不含 verify:kernel）全绿。本测试把这条口径前移到单测。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const server = readFileSync(join(ROOT, 'demo', 'server.ts'), 'utf8');

/** index.html 里以相对路径引用的脚本与样式（外链 / data: / hash 不算）。 */
function relativePageAssets(source: string): string[] {
  const found = new Set<string>();
  const patterns = [/<script\b[^>]*\bsrc="([^"]+)"/g, /<link\b[^>]*\bhref="([^"]+)"/g];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      const ref = m[1].trim();
      if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) continue;
      found.add(ref.replace(/^\.\//, ''));
    }
  }
  return [...found];
}

/** 相对路径在 /app 页面里实际请求的站点根 URL。 */
function servedUrl(rel: string): string {
  return '/' + rel.replace(/\\/g, '/');
}

describe('/app 页面资源托管', () => {
  const assets = relativePageAssets(html);

  it('index.html 至少有 4 个相对资源，解析本身没跑空', () => {
    expect(assets.length).toBeGreaterThanOrEqual(4);
    expect(assets).toContain('app.js');
    expect(assets).toContain('app/ui-pure.cjs');
  });

  it.each(assets)('demo/server.ts 托管了 %s', (rel) => {
    const url = servedUrl(rel);
    expect(server).toContain(`'${url}'`);
  });

  it('二进制页面资源（如品牌图标）必须按 Buffer 读，不能被 utf8 解码破坏', () => {
    // PAGE_ASSETS 首次托管二进制资源（app/brand.png）时踩过：服务端 readFileSync(...,'utf8')
    // 会把 PNG 的高位字节替换成 U+FFFD（EF BF BD），浏览器收到破图。这里断言二进制分支存在。
    expect(server).toMatch(/isBinary\s*=\s*\/\^image\\\/\//);
    expect(server).toMatch(/readFileSync\(full\)\s*:\s*readFileSync\(full,\s*['"]utf8['"]\)/);
  });

  it('页面脚本顺序：ui-pure 必须排在 app.js 之前', () => {
    const pureAt = html.indexOf('app/ui-pure.cjs');
    const appAt = html.indexOf('src="app.js"');
    expect(pureAt).toBeGreaterThan(-1);
    expect(appAt).toBeGreaterThan(-1);
    expect(pureAt).toBeLessThan(appAt);
  });

  it('ui-pure 是传统脚本（不能 defer/async），否则 app.js 先跑会拿到 undefined', () => {
    const tag = html.match(/<script\b[^>]*ui-pure\.cjs[^>]*>/)?.[0] ?? '';
    expect(tag).not.toBe('');
    expect(tag).not.toMatch(/\b(?:defer|async)\b/);
  });
});
