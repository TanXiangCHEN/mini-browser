#!/usr/bin/env node
/**
 * 粒子改动 bug 实验 · 驱动方
 * 用法：node scripts/check-bug-hunt.mjs [app-root]
 * 口径：Electron 真机只读实验，监听 pageerror/console + 高风险交互场景。
 * 证据：release/bug-hunt-evidence.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'bug-hunt-child.mjs');
const OUT = join(ROOT, 'release');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[bug-hunt] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[bug-hunt] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'bug-hunt-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, SG_ROOT: APP_ROOT, SG_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[bug-hunt] 启动真实 Electron bug 实验：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 150000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'bug-hunt-evidence.json');
  if (!existsSync(evPath)) { console.error('[bug-hunt] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'bug-hunt-evidence.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  const allPass = checks.length > 0 && checks.every(([, v]) => v);
  console.log('[bug-hunt] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  console.log('[bug-hunt] 证据：' + join(OUT, 'bug-hunt-evidence.json'));
  if (!allPass) process.exit(1);
}
main();
