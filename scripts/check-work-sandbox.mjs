#!/usr/bin/env node
/** P3 static and Windows E2E gate for the optional isolated sandbox backend. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFlagManager } from '../electron/flags/manager.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HELPER = join(ROOT, 'dist', 'sandbox-host', 'mbx-sandbox-host.exe');
const SKIP_EXIT = 78;
let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (error) {
    failures.push(name + ' -> ' + String(error?.message || error));
    console.log('  [FAIL] ' + name + ' -> ' + String(error?.message || error));
  }
}

function ok(value, message) {
  if (!value) throw new Error(message || 'assertion failed');
}

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function runNode(rel, args = []) {
  const result = spawnSync(process.execPath, [join(ROOT, rel), ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
  return result.error || result.status !== 0 ? result.status || 1 : 0;
}

console.log('[work-p3] isolated sandbox gate -----------------------------');

check('flag: agent.nativeSandbox remains rollout 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p3-flags-'));
  try {
    const manager = createFlagManager({ dir });
    ok(manager.isEnabled('agent.nativeSandbox') === false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('native helper source contains AppContainer, capability, ACL and Job Object APIs', () => {
  const source = read('native/sandbox-host/WindowsSandbox.cs');
  for (const token of [
    'CreateAppContainerProfile',
    'DeriveCapabilitySidsFromName',
    'SetEntriesInAcl',
    'SetNamedSecurityInfo',
    'CreateProcess',
    'CreateJobObject',
    'AssignProcessToJobObject',
    'JobLimitKillOnJobClose',
  ])
    ok(source.includes(token), token);
});

check('Node adapter and main process keep the native boundary', () => {
  const host = read('electron/work/sandbox/win-host.mjs');
  ok(host.includes('PROTOCOL_VERSION') || host.includes('SANDBOX_PROTOCOL_VERSION'));
  const main = read('electron/main.mjs');
  ok(!/\.node["']|require\([^)]*sandbox-host/i.test(main));
  ok(read('electron/work/process/registry.mjs').includes('sandboxHost'));
});

check('electron-builder includes the helper and manifest as extra resources', () => {
  const yml = read('electron-builder.yml');
  ok(yml.includes('to: sandbox-host/mbx-sandbox-host.exe'));
  ok(yml.includes('to: sandbox-host/sandbox-host.json'));
});

if (failures.length) {
  console.log(`[work-p3] ${passed}/${passed + failures.length} checks failed`);
  process.exit(1);
}

if (!existsSync(HELPER)) {
  console.log('[work-p3] SKIP native E2E: helper not built (npm run build:sandbox)');
  process.exit(SKIP_EXIT);
}

const verified = runNode('scripts/build-sandbox-host.mjs', ['--verify']);
if (verified !== 0) {
  console.log('[work-p3] FAIL helper manifest/probe verification');
  process.exit(1);
}
passed += 1;
console.log('  [OK] helper manifest and protocol handshake');

const e2e = runNode('scripts/check-work-sandbox-e2e.mjs');
if (e2e === SKIP_EXIT) {
  // 宿主能力已证明，但当前 Windows 会话拒绝在 AppContainer 内启动子进程。
  // 按 verify-all 三态约定：环境前提缺失 → SKIP，不计 FAIL。
  console.log('[work-p3] SKIP native isolation E2E: AppContainer cannot start child processes in this session');
  process.exit(SKIP_EXIT);
}
if (e2e !== 0) {
  console.log('[work-p3] FAIL native isolation E2E');
  process.exit(1);
}
passed += 1;
console.log('  [OK] native file/network/tree isolation E2E');
console.log(`[work-p3] ${passed}/${passed} checks passed`);
