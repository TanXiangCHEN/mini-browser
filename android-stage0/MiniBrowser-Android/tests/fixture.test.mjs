import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../www/fixture.js', import.meta.url), 'utf8');
const notice = fs.readFileSync(new URL('../NOTICE.md', import.meta.url), 'utf8');

test('fixture is explicitly distinguished from original Electron frontend', () => {
  // 断言"明确标注为 Android 诊断版"而非某个过时标题字面：标题随前端演进了，
  // 但"这不是原 Electron 前端"的声明必须一直在。
  assert.match(html, /Android 诊断版/);
  assert.match(notice, /does \*\*not\*\* contain Mini Browser's original/);
});
test('trusted UI uses restrictive CSP without inline script', () => {
  assert.match(html, /script-src 'self'/);
  // 诊断版需要本地检索引擎（localhost:4321），所以 connect-src 不再为 none；
  // 守护的是"只允许自身 + 本地回环"，不允许通配符或任意外网源。
  assert.match(html, /connect-src 'self' http:\/\/localhost:4321 http:\/\/127\.0\.0\.1:4321/);
  assert.doesNotMatch(html, /connect-src[^;"]*\*/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)/i);
});
test('native calls go through Capacitor plugin, not an untrusted page bridge', () => {
  assert.match(js, /window\.Capacitor\?\.Plugins\?\.MiniBrowser/);
  assert.doesNotMatch(js, /window\.omniboxNative/);
});
