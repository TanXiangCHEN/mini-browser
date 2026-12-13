#!/usr/bin/env node
/**
 * K1–K3 配色真机回读（驱动方）
 * 用法：node scripts/check-k-ui.mjs [app-root]
 * 口径：Electron 真机 computed-style 回读（含明暗双主题切换），不是真人观感体验。
 * 证据：release/k-ui-evidence/after.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'k-ui-child.mjs');
const OUT = join(ROOT, 'release', 'k-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[k-ui] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[k-ui] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'k-ui-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, K_ROOT: APP_ROOT, K_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[k-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'k-ui-evidence.json');
  if (!existsSync(evPath)) { console.error('[k-ui] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'after.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  for (const [k, v] of checks) console.log('[k-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const allPass = checks.length > 0 && checks.every(([, v]) => v);
  console.log('[k-ui] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  if (!allPass) process.exit(1);
}
main();
