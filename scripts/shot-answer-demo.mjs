#!/usr/bin/env node
/**
 * 安装版回答渲染观感截图（驱动方）
 * 用法：node scripts/shot-answer-demo.mjs [app-root]
 * 口径：Electron 真机加载指定 app-root 的 index.html + IPC mock，
 *       注入一条带加粗/表格/引用角标的回答，capturePage 抓取真实渲染画面。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'shot-answer-demo-child.mjs');
const OUT = join(ROOT, 'release', 'answer-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[answer-shot] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[answer-shot] 找不到 index.html'); process.exit(1); }
  mkdirSync(OUT, { recursive: true });
  const ud = join(tmpdir(), 'answer-shot-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, DEMO_ROOT: APP_ROOT, DEMO_OUT: OUT };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[answer-shot] 加载渲染：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  if (r.status !== 0) { console.error('[answer-shot] 子进程退出码 ' + r.status); process.exit(r.status || 1); }
}
main();
