#!/usr/bin/env node
/**
 * GS1 进入搜索 · 粒子引导真机回读（驱动方）
 * 用法：node scripts/check-search-guide-ui.mjs [app-root]
 * 口径：Electron 真机 DOM / computed 回读，不是真人观感体验。
 * 证据：release/search-guide-evidence/after.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'search-guide-ui-child.mjs');
const OUT = join(ROOT, 'release', 'search-guide-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[search-guide-ui] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[search-guide-ui] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'search-guide-ui-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, SG_ROOT: APP_ROOT, SG_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[search-guide-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'search-guide-evidence.json');
  if (!existsSync(evPath)) { console.error('[search-guide-ui] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'after.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  for (const [k, v] of checks) console.log('[search-guide-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const allPass = checks.length > 0 && checks.every(([, v]) => v);
  console.log('[search-guide-ui] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  if (!allPass) process.exit(1);
}
main();
