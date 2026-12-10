#!/usr/bin/env node
/**
 * P4 闭环验证 · 真机 UI 回读（驱动方）
 *
 * spawn 真实 Electron 子进程加载 index.html/app.js/preload + 注入 P4 事件，回读 DOM。
 * 不动产品代码、不打包、不装：验证的是渲染层 UI 逻辑（非真人点击、非模型链路）。
 * 用法：node scripts/check-p4-ui.mjs
 * 产物：release/p4-ui-evidence/（证据 JSON + 截图）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'p4-ui-child.mjs');
const OUT = join(ROOT, 'release', 'p4-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[p4-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'p4-ui-'));
  const env = { ...process.env, P4_ROOT: ROOT, P4_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[p4-ui] 启动真实 Electron UI 回读…');
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'p4-ui-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[p4-ui] 未产出证据 JSON（子进程退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  copyFileSync(evPath, join(OUT, 'p4-ui-evidence.json'));
  if (existsSync(join(ud, 'p4-ui-shot.png')))
    copyFileSync(join(ud, 'p4-ui-shot.png'), join(OUT, 'p4-ui-shot.png'));

  console.log('\n[p4-ui] 判据：');
  for (const k of ['panelOpened', 'planPass', 'confirmPass', 'pausePass', 'usagePass'])
    console.log('  ' + (evidence.checks[k] === true ? '[PASS]' : '[FAIL]') + ' ' + k);
  console.log('  → 证据：release/p4-ui-evidence/');

  const ok = r.status === 0 && evidence.allPass === true;
  console.log('[p4-ui] ' + (ok ? 'ALL PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
}

main();
