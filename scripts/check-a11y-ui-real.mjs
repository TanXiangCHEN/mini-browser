#!/usr/bin/env node
/**
 * Task 8 可访问性真机 UI 回读（驱动方）。
 * 用法：node scripts/check-a11y-ui-real.mjs [app-root]
 * 证据：<userData>/a11y-ui-evidence.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'a11y-ui-child.mjs');
const UD = join(tmpdir(), 'a11y-ui-' + Date.now() + '-' + process.pid);

if (!existsSync(ELECTRON)) {
  console.error('[a11y-ui] 找不到 Electron 运行时');
  process.exit(1);
}
if (!existsSync(join(APP_ROOT, 'index.html'))) {
  console.error('[a11y-ui] 找不到 index.html：' + APP_ROOT);
  process.exit(1);
}
mkdirSync(UD, { recursive: true });

const env = { ...process.env, A11Y_ROOT: APP_ROOT, A11Y_UD: UD };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;

const result = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
  cwd: ROOT,
  env,
  encoding: 'utf8',
  timeout: 120000,
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

const evidencePath = join(UD, 'a11y-ui-evidence.json');
if (!existsSync(evidencePath)) {
  console.error('[a11y-ui] 未产出证据 JSON，退出码=' + result.status);
  process.exit(1);
}
const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
const checks = Object.entries(evidence.checks || {});
const pass = checks.length > 0 && checks.every(([, ok]) => ok) && result.status === 0;
console.log('[a11y-ui] 证据：' + evidencePath);
if (!pass) process.exit(1);
