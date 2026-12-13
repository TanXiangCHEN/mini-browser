#!/usr/bin/env node
/**
 * Q3–Q4 真机回读（驱动方）
 * 用法：node scripts/check-motion-ui.mjs [app-root]
 * 口径：Electron 真机 computed-style 回读（明暗双主题），不是真人观感体验。
 * 证据：release/motion-evidence/after.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'motion-ui-child.mjs');
const OUT = join(ROOT, 'release', 'motion-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[motion-ui] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[motion-ui] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'motion-ui-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, M_ROOT: APP_ROOT, M_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[motion-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'motion-evidence.json');
  if (!existsSync(evPath)) { console.error('[motion-ui] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'after.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  for (const [k, v] of checks) console.log('[motion-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const allPass = checks.length > 0 && checks.every(([, v]) => v);
  console.log('[motion-ui] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  if (!allPass) process.exit(1);
}
main();
