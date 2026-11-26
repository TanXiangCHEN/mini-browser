#!/usr/bin/env node
/**
 * 粘贴地址整片拷贝 · 真实 UI 验证（npm run paste:ui:check）
 *
 * 加载真实的 index.html / app.js / app.css / preload.cjs，注册一个记录参数的
 * 假 grabber:stream-save handler，然后模拟用户操作：
 *   1) 点工具栏 🧲 → 打开资源拷贝面板
 *   2) 粘贴视频地址 m3u8
 *   3) 来源页留空 → 应自动回退到当前标签页地址
 *   4) 点「开始整片拷贝」→ 断言 IPC 收到正确的 {url, pageUrl, fromPaste}
 *
 * 只验证「UI 接线 / 参数组装」，真正的下载与合并链路由 grabber:e2e 覆盖。
 * 不访问外网、不写用户文件。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'paste-copy-ui-child.mjs');
const UD = mkdtempSync(join(tmpdir(), 'mb-paste-ui-'));
const EVIDENCE = join(UD, 'evidence.json');

if (!existsSync(ELECTRON)) {
  console.error('[paste-ui] 找不到 Electron 二进制：' + ELECTRON);
  process.exit(1);
}

// 关键：必须从 env 里**删除** ELECTRON_RUN_AS_NODE（而不是置空字符串），
// 否则 Electron 会以 Node 模式启动，子进程里的 BrowserWindow / ipcMain 全不可用。
const childEnv = { ...process.env };
for (const k of Object.keys(childEnv)) {
  if (/^electron_run_as_node$/i.test(k)) delete childEnv[k];
}
Object.assign(childEnv, {
  PASTE_UI_ROOT: ROOT,
  PASTE_UI_UD: UD,
  PASTE_UI_EVIDENCE: EVIDENCE,
});

const r = spawnSync(ELECTRON, [CHILD], {
  cwd: ROOT,
  env: childEnv,
  encoding: 'utf8',
  timeout: 120000,
});
const childOut = (r.stdout || '') + (r.stderr || '');
// 子进程日志里过滤掉 Chromium 噪音，只保留我们的标记
for (const line of childOut.split(/\r?\n/)) {
  if (/\[paste-ui\]/.test(line)) console.log(line);
}

if (!existsSync(EVIDENCE)) {
  console.error('[paste-ui] 子进程未产出证据文件');
  if (r.error) console.error('[paste-ui] ' + r.error.message);
  process.exit(1);
}
const ev = JSON.parse(readFileSync(EVIDENCE, 'utf8'));
const failures = [];
const check = (name, cond) => {
  if (cond) console.log('  ok  ' + name);
  else {
    failures.push(name);
    console.log('  FAIL  ' + name);
  }
};

console.log('[paste-ui] 真实 UI 粘贴拷贝验证');
check('面板渲染出粘贴地址输入框', ev.hasMediaInput === true);
check('面板渲染出来源页输入框', ev.hasPageInput === true);
check('面板渲染出「开始整片拷贝」按钮', ev.hasCopyButton === true);
check('来源页输入框有地址占位提示', typeof ev.pagePlaceholder === 'string');
check('粘贴的地址原样提交给 IPC', ev.called === true && ev.url === 'https://cdn.test/hls/pl.m3u8');
check('来源页地址原样提交（用于 Referer）', ev.pageUrl === 'https://site.test/watch/123');
check('提交标记 fromPaste=true', ev.fromPaste === true);
check('提交后给出开始提示', /已开始整片拷贝/.test(ev.toast || ''));

if (failures.length) {
  console.error(`[paste-ui] 结论：FAIL（${failures.length} 项）：${failures.join(' / ')}`);
  process.exit(1);
}
console.log('[paste-ui] 结论：PASS（8 项）');
