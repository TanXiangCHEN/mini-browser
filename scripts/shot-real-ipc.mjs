#!/usr/bin/env node
/**
 * 真 IPC 截图驱动：Electron 真机加载安装版 UI，主进程侧用真实配置 + 真实模型请求
 * 注册 aichat:send / config-get，UI 点「发送」按钮走完整链路（preload → IPC → 模型 →
 * omnibox:aichat-event → 渲染）。除与对话无关的 UI 通道外，不再 mock 对话 IPC。
 * 用法：node scripts/shot-real-ipc.mjs [app-root]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-real-ipc-child.mjs');
const OUT = join(ROOT, 'release', 'answer-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[real-ipc] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[real-ipc] 找不到 index.html'); process.exit(1); }
  mkdirSync(OUT, { recursive: true });
  const ud = join(tmpdir(), 'real-ipc-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, RIP_ROOT: APP_ROOT, RIP_OUT: OUT, RIP_SRC: ROOT };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[real-ipc] 加载安装版渲染：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 180000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) { console.error('[real-ipc] 子进程退出码 ' + r.status); process.exit(r.status || 1); }
}
main();
