#!/usr/bin/env node
/**
 * 本地文件打开门禁：验证「内容标签页能打开本机 index.html，UI 主窗口绝不落到 file://」。
 *
 * 背景：地址栏输入 file:///D:/.../index.html 曾被 canNavigate() 一刀切拒绝，
 * 根因是 file:// 与「拖文件抢 preload」攻击共用同一条判定。修复后用 allowFile
 * 参数把两种上下文分开：内容视图（受限 content-preload）放行本机文件，
 * UI 窗口（preload.cjs 暴露全部敏感 IPC）仍严格拒绝。
 *
 * 纯模块测试，零 Electron / 零网络 / 零真实文件 IO。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUrlGuards } from '../electron/net/url-guards.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

let total = 0;
function check(cond, label) {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else throw new Error('本地文件门禁失败：' + label);
}

// 默认关闭 dev 全开关：验证「按上下文放行」而非「全局放行」
const guards = createUrlGuards({
  appHtml: 'C:/app/index.html',
  allowLocalFile: false,
  getWindowContexts: () => new Map(),
  getTabViews: () => new Map(),
});
const { canNavigate } = guards;

// --- 严格模式（UI 窗口 / window.open / 外部链接）：file:// 一律拒绝 -----------
check(canNavigate('file:///D:/proj/index.html') === false, '严格模式拒绝本机 file://');
check(
  canNavigate('file:///C:/Windows/System32/drivers/etc/hosts') === false,
  '严格模式拒绝系统文件',
);
check(canNavigate('file://server/share/index.html') === false, '严格模式拒绝 UNC 共享');
check(canNavigate('https://example.com/') === true, '严格模式放行 http(s)');
check(canNavigate('view-source:https://example.com/') === true, '严格模式放行 view-source:');
check(canNavigate('about:blank') === true, '严格模式放行 about:blank');

// --- 内容标签页模式：放行本机 file:// ---------------------------------------
check(
  canNavigate('file:///D:/proj/index.html', { allowFile: true }) === true,
  '内容标签页放行本机 file://（Windows 盘符路径）',
);
check(
  canNavigate('file:///home/me/index.html', { allowFile: true }) === true,
  '内容标签页放行本机 file://（POSIX 路径）',
);
check(
  canNavigate('file://localhost/D:/x.html', { allowFile: true }) === true,
  '内容标签页放行显式 localhost',
);
check(
  canNavigate('file:///D:/a%20b/index.html', { allowFile: true }) === true,
  '内容标签页放行含空格转义的路径',
);

// --- 即便内容标签页，危险协议 / 网络共享仍拒绝 ------------------------------
check(
  canNavigate('file://server/share/index.html', { allowFile: true }) === false,
  '内容标签页仍拒绝 UNC 网络共享',
);
check(
  canNavigate('javascript:alert(1)', { allowFile: true }) === false,
  '内容标签页仍拒绝 javascript:',
);
check(canNavigate('data:text/html,x', { allowFile: true }) === false, '内容标签页仍拒绝 data:');
check(canNavigate('custom://x', { allowFile: true }) === false, '内容标签页仍拒绝自定义协议');
check(canNavigate('', { allowFile: true }) === false, '内容标签页拒绝空地址');

// --- dev 全开关回归：OMNIBOX_ALLOW_FILE=1 时严格模式也放行本机文件 ----------
const devGuards = createUrlGuards({
  appHtml: 'C:/app/index.html',
  allowLocalFile: true,
  getWindowContexts: () => new Map(),
  getTabViews: () => new Map(),
});
check(devGuards.canNavigate('file:///D:/x.html') === true, 'dev 全开关放行本机文件');
check(devGuards.canNavigate('file://server/share/x.html') === false, 'dev 全开关仍拒绝 UNC');

// --- 静态接线：两处放行点 + UI 窗口导航锁仍在 -------------------------------
const main = read('electron/main.mjs');
check(
  main.includes('canNavigate(target, { allowFile: true })'),
  'tab:navigate 内容标签页放行本机文件',
);
check(main.includes('canNavigate(url, { allowFile: true })'), 'ensureView 建视图时放行本机文件');
check(
  main.includes('if (canNavigate(targetUrl))') &&
    main.includes('win.webContents.on("will-navigate"'),
  'UI 主窗口导航锁仍用严格 canNavigate（无 allowFile）',
);

console.log(`[local-file] ${total}/${total} 通过`);
