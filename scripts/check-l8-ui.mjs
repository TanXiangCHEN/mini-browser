#!/usr/bin/env node
/**
 * L8 浮层态产物面板可拖动/关闭 真机 UI 回读（驱动方）
 * 用法：node scripts/check-l8-ui.mjs [app-root]
 * 口径：Electron 真机 DOM / pointer 事件后状态回读，不是真人点击体验。
 * 证据：release/l8-ui-evidence/after.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'l8-ui-child.mjs');
const OUT = join(ROOT, 'release', 'l8-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[l8-ui] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[l8-ui] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'l8-ui-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, L8_ROOT: APP_ROOT, L8_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[l8-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'l8-ui-evidence.json');
  if (!existsSync(evPath)) { console.error('[l8-ui] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'after.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  for (const [k, v] of checks) console.log('[l8-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const allPass = checks.length > 0 && !evidence.fatal && checks.every(([, v]) => v);
  console.log('[l8-ui] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  if (!allPass) process.exit(1);
}
main();
