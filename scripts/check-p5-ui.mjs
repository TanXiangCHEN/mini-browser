#!/usr/bin/env node
/**
 * 新一轮 P0-A 全局搜索 · 真机 UI 回读（驱动方）
 *
 * spawn 真实 Electron 加载 index.html / app.js / app.css / preload.cjs，
 * 用 IPC stub 注入搜索投影，回读真实 DOM。
 * 这是 DOM 回读，不是真人点击或真实主进程链路验证。
 * 用法：node scripts/check-p5-ui.mjs
 * 产物：release/p5-ui-evidence/
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'p5-ui-child.mjs');
const OUT = join(ROOT, 'release', 'p5-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[p5-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'p5-ui-'));
  const env = { ...process.env, P5_ROOT: ROOT, P5_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[p5-ui] 启动真实 Electron UI 回读…');
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'p5-ui-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[p5-ui] 未产出证据 JSON（子进程退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  copyFileSync(evPath, join(OUT, 'p5-ui-evidence.json'));
  if (existsSync(join(ud, 'p5-ui-shot.png')))
    copyFileSync(join(ud, 'p5-ui-shot.png'), join(OUT, 'p5-ui-shot.png'));

  const keys = [
    'panelOpened', 'searchToggle', 'inputFocused', 'tabsPass',
    'queryPass', 'highlightPass', 'scopePass', 'keyboardPass',
    'resultJumpPass', 'emptyPass', 'escapePass',
    // 新一轮 P0-B：置顶 / 最近 / 分组三段视图
    'p0bSections', 'p0bPinnedOrder', 'p0bRecentOrder', 'p0bGroupRows',
    'p0bAggregate', 'p0bPinButtons', 'p0bPinAction', 'p0bGroupCollapse',
    'p0bGroupMove', 'p0bMarkRead', 'p0bGroupActions',
  ];
  console.log('\n[p5-ui] 判据：');
  for (const k of keys) console.log('  ' + (evidence.checks[k] === true ? '[PASS]' : '[FAIL]') + ' ' + k);
  console.log('  → 证据：release/p5-ui-evidence/');

  const ok = r.status === 0 && evidence.allPass === true;
  console.log('[p5-ui] ' + (ok ? 'ALL PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
}

main();
