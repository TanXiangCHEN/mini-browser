#!/usr/bin/env node
/** 包装：用 Electron 运行 scripts/verify-media-relay-inpage.mjs（页面内重定向端到端）。 */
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
  console.error('[relay:e2e] 找不到 Electron 可执行文件');
  process.exit(1);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronBin, [join(ROOT, 'scripts', 'verify-media-relay-inpage.mjs')], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[relay:e2e] 启动失败：', err.message);
  process.exit(1);
});
