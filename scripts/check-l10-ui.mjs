#!/usr/bin/env node
/**
 * L10 自绘窗口控制三键 真机 UI 回读（驱动方）
 * 用法：node scripts/check-l10-ui.mjs [app-root]
 * 口径：Electron 真机 DOM / computed-style / IPC 回读，不是真人观感。
 * 证据：release/l10-ui-evidence/after.json
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = process.cwd();
const APP_ROOT = process.argv[2] ? resolve(process.argv[2]) : ROOT;
const ELECTRON = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const CHILD = join(ROOT, 'scripts', 'l10-ui-child.mjs');
const OUT = join(ROOT, 'release', 'l10-ui-evidence');

function main() {
  if (!existsSync(ELECTRON)) { console.error('[l10-ui] 找不到 Electron'); process.exit(1); }
  if (!existsSync(join(APP_ROOT, 'index.html'))) { console.error('[l10-ui] 找不到 index.html'); process.exit(1); }
  const ud = join(tmpdir(), 'l10-ui-' + Date.now());
  mkdirSync(ud, { recursive: true });
  const env = { ...process.env, L10_ROOT: APP_ROOT, L10_UD: ud };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  console.log('[l10-ui] 启动真实 Electron 回读：' + APP_ROOT);
  const r = spawnSync(ELECTRON, ['--no-proxy-server', CHILD], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr || '');
  const evPath = join(ud, 'l10-ui-evidence.json');
  if (!existsSync(evPath)) { console.error('[l10-ui] 未产出证据 JSON（退出码 ' + r.status + '）'); process.exit(1); }
  const evidence = JSON.parse(readFileSync(evPath, 'utf8'));

  // 真实链路诊断：加载真实 controls.mjs + 真实 BrowserWindow，验证窗口真能被控制。
  // 主探针用 stub 顶替 IPC 以避免关窗，这里补齐「真实 handler」盲区（曾漏掉 isClosed() bug）。
  const DIAG = join(ROOT, 'scripts', 'diag-l10-real.mjs');
  if (existsSync(DIAG)) {
    const dr = spawnSync(ELECTRON, ['--no-proxy-server', DIAG], {
      cwd: ROOT, env, encoding: 'utf8', timeout: 120000,
    });
    process.stdout.write(dr.stdout || '');
    const realPath = join(ud, 'real-evidence.json');
    if (existsSync(realPath)) {
      const real = JSON.parse(readFileSync(realPath, 'utf8'));
      Object.assign(evidence.checks, real.checks || {});
      evidence.realLink = real.checks || {};
    } else {
      evidence.checks.L10_realLinkEvidence = false;
    }
  } else {
    evidence.checks.L10_realLinkEvidence = false;
  }

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'after.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks || {});
  for (const [k, v] of checks) console.log('[l10-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  if (evidence.fatal) console.log('[l10-ui] FATAL ' + evidence.fatal);
  const allPass = checks.length > 0 && !evidence.fatal && checks.every(([, v]) => v);
  console.log('[l10-ui] 结论：' + (allPass ? 'ALL PASS' : 'FAIL') + '（' + checks.filter(([, v]) => v).length + '/' + checks.length + '）');
  if (!allPass) process.exit(1);
}
main();
