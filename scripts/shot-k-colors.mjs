#!/usr/bin/env node
/**
 * 安装版配色观感截图（驱动方）
 * 用法：node scripts/shot-k-colors.mjs [app-root]
 * 口径：Electron 真机加载指定 app-root 的 index.html，capturePage 抓取渲染结果，
 *       深色 / 浅色各一张。不是人工肉眼评价，仅呈现真实渲染画面。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-k-colors-child.mjs');
const OUT = join(ROOT, 'release', 'k-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[k-shot] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[k-shot] 找不到 index.html'); process.exit(1); }
  mkdirSync(OUT, { recursive: true });
  const ud = join(tmpdir(), 'k-shot-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, K_ROOT: APP_ROOT, K_OUT: OUT };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[k-shot] 加载安装版渲染：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) { console.error('[k-shot] 子进程退出码 ' + r.status); process.exit(r.status || 1); }
}
main();
