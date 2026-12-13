#!/usr/bin/env node
/**
 * P6/P7 真机 UI 回读（驱动方）
 *
 * 用法：
 *   node scripts/check-p6p7-ui.mjs                     # 源码渲染层
 *   node scripts/check-p6p7-ui.mjs <app-root>          # 打包产物 resources/app
 *
 * 口径：Electron 真机 DOM / computed-style / 落盘回读，不是真人点击体验。
 * 证据：release/p6p7-ui-evidence/
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'p6p7-ui-child.mjs');
const OUT = join(ROOT, 'release', 'p6p7-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[p6p7-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  if (!existsSync(join(APP_ROOT, 'index.html'))) {
    console.error('[p6p7-ui] 找不到渲染入口：' + join(APP_ROOT, 'index.html'));
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'p6p7-ui-'));
  const file = join(ud, 'draft.txt');
  // 超过 96 KB：引用通道会拒绝，编辑器全文本通道必须完整读到
  writeFileSync(file, '本地文件编辑探针\n'.repeat(5000), 'utf8');
  const env = {
    ...process.env,
    P6P7_ROOT: APP_ROOT,
    P6P7_UD: ud,
    P6P7_FILE: file,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[p6p7-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'p6p7-ui-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[p6p7-ui] 未产出证据 JSON（子进程退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  copyFileSync(evPath, join(OUT, 'p6p7-ui-evidence.json'));

  const keys = [
    'panelOpened',
    'p6DefaultCollapsed', 'p6MainFullWidth', 'p6DrawerFloat',
    'p6DrawerNoSqueeze', 'p6AutoClose', 'p6ScrimClose',
    'p7Whitelisted', 'p7PreviewFullText', 'p7EditState', 'p7WriteBack',
  ];
  console.log('\n[p6p7-ui] 判据：');
  for (const k of keys) {
    console.log('  ' + (evidence.checks[k] === true ? '[PASS]' : '[FAIL]') + ' ' + k);
  }
  console.log('  → 证据：release/p6p7-ui-evidence/');

  const ok = r.status === 0 && evidence.allPass === true;
  console.log('[p6p7-ui] ' + (ok ? 'ALL PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
}

main();
