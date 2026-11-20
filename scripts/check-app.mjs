#!/usr/bin/env node
/**
 * 启动自检：用 electron 跑 main.mjs 的自检模式，透传退出码。
 *
 * 跨平台设置环境变量不依赖 cross-env：直接在 node 里 spawn 并注入 env。
 * 用法：
 *   npm run app:check
 *   npm run app:check -- --url https://developer.mozilla.org/zh-CN/
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// electron 的入口是可执行文件路径，由 electron 包导出
let electronBin;
try {
  const mod = await import('electron');
  electronBin = mod.default ?? mod;
} catch {
  electronBin = null;
}

if (!electronBin || typeof electronBin !== 'string' || !existsSync(electronBin)) {
  console.error(
    '[check] 找不到 Electron 可执行文件。请先安装：\n' +
      '  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm i -D electron\n' +
      '若已装包但缺二进制，执行：node node_modules/electron/install.js',
  );
  process.exit(1);
}

const args = process.argv.slice(2);
let url = '';
const urlIdx = args.indexOf('--url');
if (urlIdx >= 0) url = args[urlIdx + 1] ?? '';
else if (args[0] && !args[0].startsWith('-')) url = args[0];

const env = {
  ...process.env,
  OMNIBOX_SELFTEST: '1',
  OMNIBOX_HEADLESS: '1',
  OMNIBOX_NO_ENGINE: '1', // 自检只验渲染链路，不依赖引擎
};
// 主进程是 ESM：若宿主环境残留 ELECTRON_RUN_AS_NODE=1，electron.exe 会以纯 Node
// 身份运行，导致 `import { app } from "electron"` 报「不提供命名导出」。
// 该变量只应由 main.mjs 给检索引擎子进程设置，主进程自身必须清掉。
delete env.ELECTRON_RUN_AS_NODE;
if (url) env.OMNIBOX_SELFTEST_URL = url;

const child = spawn(electronBin, [join(ROOT, 'electron', 'main.mjs')], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[check] 启动失败：', err.message);
  process.exit(1);
});
