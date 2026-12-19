#!/usr/bin/env node
/**
 * V5a 跨源搜索真机 UI 回读（驱动方）
 * 用法：node scripts/check-v5a-ui.mjs [app-root]
 * 证据：<userData>/v5a-ui-evidence.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'v5a-ui-child.mjs');
const UD = join(tmpdir(), 'v5a-ui-' + Date.now() + '-' + process.pid);

if (!existsSync(ELECTRON)) {
  console.error('[v5a-ui] 找不到 Electron 运行时');
  process.exit(1);
}
if (!existsSync(join(APP_ROOT, 'index.html'))) {
  console.error('[v5a-ui] 找不到 index.html：' + APP_ROOT);
  process.exit(1);
}
mkdirSync(UD, { recursive: true });

const env = { ...process.env, V5A_ROOT: APP_ROOT, V5A_UD: UD };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;

const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
  cwd: ROOT,
  env,
  encoding: 'utf8',
  timeout: 120000,
});
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);

const evPath = join(UD, 'v5a-ui-evidence.json');
if (!existsSync(evPath)) {
  console.error('[v5a-ui] 未产出证据 JSON，退出码=' + r.status);
  process.exit(1);
}
const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
const checks = Object.entries(evidence.checks || {});
const required = ['V5a_explainableRanking', 'Task9_explicitSelection', 'Task9_preview'];
const missing = required.filter((key) => !(key in (evidence.checks || {})));
if (missing.length) console.error('[v5a-ui] 缺证据项：' + missing.join(', '));
const pass =
  missing.length === 0 &&
  checks.length > 0 &&
  checks.every(([, v]) => v === true) &&
  r.status === 0;
console.log('[v5a-ui] 证据：' + evPath);
if (!pass) process.exit(1);
