#!/usr/bin/env node
/**
 * P0 任务化外壳 + 统一结果区 · 真机 UI 回读（驱动方）
 *
 * spawn 真实 Electron 加载 index.html / app.js / app.css / preload.cjs，注入对话与产物 IPC stub，
 * 回读真实 DOM：状态筛选、归档按钮、产物/变更页签、事件卡片、浮层互斥。
 * 用法：node scripts/check-p0-ui.mjs
 * 产物：release/p0-ui-evidence/
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'p0-ui-child.mjs');
const OUT = join(ROOT, 'release', 'p0-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[p0-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'p0-ui-'));
  const env = { ...process.env, P0_ROOT: ROOT, P0_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[p0-ui] 启动真实 Electron UI 回读…');
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'p0-ui-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[p0-ui] 未产出证据 JSON（子进程退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  copyFileSync(evPath, join(OUT, 'p0-ui-evidence.json'));
  if (existsSync(join(ud, 'p0-ui-shot.png')))
    copyFileSync(join(ud, 'p0-ui-shot.png'), join(OUT, 'p0-ui-shot.png'));

  const keys = [
    'panelOpened', 'statusFilterPass', 'archivePass', 'artifactTogglePass',
    'artifactRowsPass', 'changesPass', 'artifactEventPass', 'mutualExclusionPass',
  ];
  console.log('\n[p0-ui] 判据：');
  for (const k of keys) console.log('  ' + (evidence.checks[k] === true ? '[PASS]' : '[FAIL]') + ' ' + k);
  console.log('  → 证据：release/p0-ui-evidence/');

  const ok = r.status === 0 && evidence.allPass === true;
  console.log('[p0-ui] ' + (ok ? 'ALL PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
}

main();
