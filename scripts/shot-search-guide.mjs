#!/usr/bin/env node
/**
 * GS1 进入搜索 · 粒子引导动效截图（驱动方）
 * 用法：node scripts/shot-search-guide.mjs [app-root]
 * 口径：Electron 真机 capturePage；触发「开始浏览」后在光点飞行中途定格截帧。
 * 证据：release/search-guide-evidence/guide-flight.png / guide-settled.png
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-search-guide-child.mjs');

function main() {
  if (!existsSync(ELECTRON)) { console.error('找不到 Electron'); process.exit(1); }
  const ud = join(tmpdir(), 'shot-search-guide-' + Date.now());
  mkdirSync(ud, { recursive: true });
  mkdirSync(join(ROOT, 'release', 'search-guide-evidence'), { recursive: true });
  const env = { ...process.env, GS_ROOT: APP_ROOT, GS_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], { cwd: ROOT, env, encoding: 'utf8', timeout: 120000 });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) { console.error('截图子进程退出码 ' + r.status); process.exit(1); }
}
main();
