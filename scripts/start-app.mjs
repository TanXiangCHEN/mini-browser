#!/usr/bin/env node
/**
 * Electron 真浏览器启动器（npm run app）。
 *
 * 等价于 `electron .`，但显式清除宿主环境可能残留的 ELECTRON_RUN_AS_NODE：
 * 主进程是 ESM（electron/main.mjs），以纯 Node 身份运行会让
 * `import { app, BrowserWindow } from "electron"` 失败（electron 模块导出的是
 * 可执行文件路径而不是 API）。检索引擎子进程才需要这个变量，由 main.mjs
 * 在 spawn 时单独设置，不影响主进程。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let electronBin;
try {
  const mod = await import('electron');
  electronBin = mod.default ?? mod;
} catch {
  electronBin = null;
}

if (!electronBin || typeof electronBin !== 'string' || !existsSync(electronBin)) {
  console.error(
    '[app] 找不到 Electron 可执行文件。请先安装：\n' +
      '  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm i -D electron\n' +
      '若已装包但缺二进制，执行：node node_modules/electron/install.js',
  );
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBin, ['.'], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
  windowsHide: false,
});
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[app] 启动失败：', err.message);
  process.exit(1);
});
