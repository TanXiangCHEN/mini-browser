#!/usr/bin/env node
/**
 * P2 对话化自动化 / 工作模式内委派 · 真机 UI 回读（驱动方）
 *
 * spawn 真实 Electron 加载 index.html / app.js / app.css / preload.cjs，
 * 用 IPC stub 注入定时任务与委派事件，回读真实 DOM。
 * 这是 DOM 回读，不是真人点击或真实主进程链路验证。
 * 用法：node scripts/check-p2-ui.mjs
 * 产物：release/p2-ui-evidence/
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'p2-ui-child.mjs');
const OUT = join(ROOT, 'release', 'p2-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) {
    console.error('[p2-ui] 找不到 Electron：' + ELECTRON);
    process.exit(1);
  }
  const ud = mkdtempSync(join(tmpdir(), 'p2-ui-'));
  const env = { ...process.env, P2_ROOT: ROOT, P2_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;

  console.log('[p2-ui] 启动真实 Electron UI 回读…');
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 90000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');

  const evPath = join(ud, 'p2-ui-evidence.json');
  if (!existsSync(evPath)) {
    console.error('[p2-ui] 未产出证据 JSON（子进程退出码 ' + r.status + '）');
    process.exit(1);
  }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  copyFileSync(evPath, join(OUT, 'p2-ui-evidence.json'));
  if (existsSync(join(ud, 'p2-ui-shot.png')))
    copyFileSync(join(ud, 'p2-ui-shot.png'), join(OUT, 'p2-ui-shot.png'));

  const keys = [
    'panelOpened', 'autoPanelOpened', 'autoRowsPass', 'notifySwitchPass',
    'notifyTogglePass', 'delegateCardPass', 'delegateDonePass', 'delegateFailPass',
    'delegateStopPass', 'artifactJumpPass', 'actionJumpPass', 'toolContractPass',
  ];
  console.log('\n[p2-ui] 判据：');
  for (const k of keys) console.log('  ' + (evidence.checks[k] === true ? '[PASS]' : '[FAIL]') + ' ' + k);
  console.log('  → 证据：release/p2-ui-evidence/');

  const ok = r.status === 0 && evidence.allPass === true;
  console.log('[p2-ui] ' + (ok ? 'ALL PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
}

main();
