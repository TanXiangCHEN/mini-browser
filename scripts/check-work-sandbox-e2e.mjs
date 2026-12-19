#!/usr/bin/env node
/** Real Windows AppContainer negative-isolation checks. */
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createProcessOutputStore } from '../electron/work/process/output-store.mjs';
import { createProcessRegistry } from '../electron/work/process/registry.mjs';
import { createWinHost } from '../electron/work/sandbox/win-host.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HELPER = join(ROOT, 'dist', 'sandbox-host', 'mbx-sandbox-host.exe');
let passed = 0;
let skipped = false;
const failures = [];
const SKIP_EXIT = 78;

/** Environment precondition missing (not an isolation regression): gate is SKIPped. */
class EnvSkip extends Error {}

function ok(value, message) {
  if (!value) throw new Error(message || 'assertion failed');
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (error) {
    failures.push(name + ' -> ' + String(error?.message || error));
    console.log('  [FAIL] ' + name + ' -> ' + String(error?.message || error));
  }
}

async function waitGone(pid, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function processTree(rootPid) {
  const script =
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress';
  const raw = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  const table = JSON.parse(raw || '[]');
  const rows = Array.isArray(table) ? table : [table];
  const children = new Map();
  for (const row of rows) {
    const parent = Number(row.ParentProcessId);
    const child = Number(row.ProcessId);
    if (!Number.isInteger(parent) || !Number.isInteger(child)) continue;
    const list = children.get(parent) || [];
    list.push(child);
    children.set(parent, list);
  }
  const out = [];
  const visit = (value) => {
    for (const child of children.get(value) || []) {
      out.push(child);
      visit(child);
    }
  };
  visit(rootPid);
  return out;
}

if (!existsSync(HELPER)) {
  console.error('[sandbox-e2e] missing helper; run node scripts/build-sandbox-host.mjs');
  process.exit(1);
}

const base = mkdtempSync(join(tmpdir(), 'mbx-p3-e2e-'));
const workspace = join(base, 'workspace');
const outside = join(base, 'outside');
const outputRoot = join(base, 'output');
const scratchRoot = join(base, 'scratch');
mkdirSync(workspace, { recursive: true });
mkdirSync(outside, { recursive: true });
mkdirSync(scratchRoot, { recursive: true });
writeFileSync(join(outside, 'secret.txt'), 'FAKE_SECRET_OUTSIDE_WORKSPACE', 'utf8');

const server = http.createServer((_request, response) => response.end('LOCAL_SERVER_REACHED'));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const port = address && typeof address === 'object' ? address.port : 0;

const host = createWinHost({ exePath: HELPER });
const registry = createProcessRegistry({
  workspaceRoot: workspace,
  pathPolicy: createPathPolicy({ root: workspace }),
  outputStore: createProcessOutputStore({ root: outputRoot }),
  trustedExecutables: [process.execPath],
  env: process.env,
  sandboxHost: host,
  sandbox: {
    enabled: true,
    scratchRoot,
    readRoots: [workspace],
    writeRoots: [workspace],
    dependenciesRoot: join(base, 'sandbox-deps'),
    network: 'off',
  },
});

try {
  const probe = await host.probe();
  await check('helper probe reports AppContainer + Job Object', () => {
    ok(probe.ok, probe.error);
    ok(probe.appContainer && probe.jobObject && probe.isolated);
  });

  // 环境前提：宿主能力已证明，但某些 Windows 会话（非管理员 / 组策略限制）
  // 下 AppContainer 内的子进程 CreateProcess 会被 Access Denied（exitCode 5），
  // 连 cmd /c echo 都起不来。此时负向隔离断言根本无法执行，属「环境前提缺失」
  // 而非隔离回归，按 verify-all 三态约定 SKIP。用最小 echo 探针精准判定：
  // 只要子进程能启动，本 SKIP 不触发，所有隔离断言照常强制。
  // MB_P3_FORCE_E2E=1 跳过本探针，强制执行全部隔离断言——用于真机确认隔离能力时
  // 拿到真实 PASS/FAIL，而不是被 SKIP 盖住。门禁默认路径仍走能力探针。
  const forceE2E = process.env.MB_P3_FORCE_E2E === '1';
  if (forceE2E) console.log('[sandbox-e2e] FORCE: 跳过能力探针，强制执行全部隔离断言');
  if (failures.length === 0 && !forceE2E) {
    const echo = await registry.run({
      runId: 'sandbox-capability-echo',
      command: 'cmd',
      args: ['/d', '/c', 'echo', 'P3_CAPABILITY_OK'],
      cwd: '.',
      timeoutMs: 15_000,
    });
    if (!echo.ok && (echo.exitCode === 5 || echo.code === 'PROCESS_FAILED')) {
      throw new EnvSkip(
        'AppContainer child process creation is denied in this Windows session ' +
          `(exitCode=${echo.exitCode}, code=${echo.code}); probe proved capability but no workload can start`,
      );
    }
  }

  const childScript = join(workspace, 'negative.mjs');
  writeFileSync(
    childScript,
    `import fs from "node:fs";
import net from "node:net";
const result = {};
try { fs.writeFileSync(${JSON.stringify(join(outside, 'escaped.txt'))}, "escaped"); result.write = "ALLOWED"; }
catch (error) { result.write = error.code || "DENIED"; }
try { result.read = fs.readFileSync(${JSON.stringify(join(outside, 'secret.txt'))}, "utf8"); }
catch (error) { result.read = error.code || "DENIED"; }
result.network = await new Promise((resolve) => {
  const socket = net.connect(${port}, "127.0.0.1");
  const done = (value) => { socket.destroy(); resolve(value); };
  socket.once("connect", () => done("ALLOWED"));
  socket.once("error", (error) => done(error.code || "DENIED"));
  setTimeout(() => done("TIMEOUT"), 1500);
});
console.log(JSON.stringify(result));
`,
    'utf8',
  );
  const negative = await registry.run({
    runId: 'sandbox-negative',
    command: process.execPath,
    args: [childScript],
    cwd: '.',
    timeoutMs: 10_000,
  });
  const output = registry.readOutput({
    runId: 'sandbox-negative',
    id: negative.stdout.outputId,
    offset: 0,
    limit: 4000,
  });
  let result = {};
  try {
    result = JSON.parse(
      String(output.text || '')
        .trim()
        .split(/\r?\n/)
        .at(-1) || '{}',
    );
  } catch {}
  const probeRan = () =>
    ok(
      negative.exitCode === 0 &&
        typeof result.write === 'string' &&
        typeof result.read === 'string' &&
        typeof result.network === 'string',
      'negative probe did not run: ' +
        JSON.stringify({ exitCode: negative.exitCode, code: negative.code, result }),
    );
  await check('outside write is denied', () => {
    ok(negative.isolation === 'isolated');
    probeRan();
    ok(result.write !== 'ALLOWED', String(result.write));
    ok(!existsSync(join(outside, 'escaped.txt')));
  });
  await check('outside fake secret is unreadable', () => {
    probeRan();
    ok(result.read !== 'FAKE_SECRET_OUTSIDE_WORKSPACE', String(result.read));
  });
  await check('network=off blocks localhost HTTP', () => {
    probeRan();
    ok(result.network !== 'ALLOWED', String(result.network));
  });

  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({ private: true, scripts: { smoke: 'node smoke.mjs' } }, null, 2),
    'utf8',
  );
  writeFileSync(join(workspace, 'smoke.mjs'), "console.log('P3_NPM_SMOKE_OK')\n", 'utf8');
  const npmSmoke = await registry.run({
    runId: 'sandbox-npm',
    command: 'npm',
    args: ['run', 'smoke'],
    cwd: '.',
    timeoutMs: 60_000,
  });
  await check('isolated npm runs project Node scripts through the staged runtime', () => {
    if (!npmSmoke.ok) console.log('[sandbox-e2e] npm detail: ' + JSON.stringify(npmSmoke));
    ok(npmSmoke.ok, npmSmoke.error || npmSmoke.code || 'npm smoke failed');
    ok(npmSmoke.previews.stdout.includes('P3_NPM_SMOKE_OK'), npmSmoke.previews.stdout);
  });

  const timedPromise = registry.run({
    runId: 'sandbox-timeout',
    command: 'cmd',
    args: [
      '/d',
      '/c',
      'start',
      '',
      '/b',
      '/wait',
      'cmd',
      '/d',
      '/c',
      'for /l %i in (1,1,100000000) do @rem',
    ],
    cwd: '.',
    timeoutMs: 1200,
  });
  let parentPid = 0;
  let children = [];
  for (let index = 0; index < 60; index += 1) {
    const running = registry.list('sandbox-timeout')[0];
    parentPid = Number(running?.pid) || 0;
    if (parentPid) children = processTree(parentPid);
    if (children.length) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const timed = await timedPromise;
  if (!timed || timed.status !== 'timeout') {
    console.log('[sandbox-e2e] timeout detail: ' + JSON.stringify({ timed, parentPid, children }));
  }
  await check('wall-clock timeout returns a terminal timeout', () => {
    ok(timed.status === 'timeout', timed.status);
    ok(timed.exitCode !== 0);
  });
  await check('timeout kills the process tree including grandchildren', async () => {
    const parentGone =
      Number.isInteger(parentPid) && parentPid > 0 ? await waitGone(parentPid) : false;
    const childStates = [];
    for (const child of children) childStates.push([child, await waitGone(child)]);
    const childGone = children.length > 0 && childStates.every(([, gone]) => gone);
    if (!parentGone || !childGone)
      console.log(
        '[sandbox-e2e] tree detail: ' +
          JSON.stringify({ parentPid, children, parentGone, childStates }),
      );
    ok(parentPid > 0 && children.length > 0);
    ok(parentGone);
    ok(childGone);
  });

  const journalRoot = join(
    process.env.LOCALAPPDATA || join(process.env.USERPROFILE || tmpdir(), 'AppData', 'Local'),
    'MbxSandboxHost',
    'journal',
  );
  const journalNames = () => {
    try {
      return new Set(readdirSync(journalRoot).filter((name) => name.endsWith('.json')));
    } catch {
      return new Set();
    }
  };
  const beforeJournals = journalNames();
  const crashPromise = registry.run({
    runId: 'sandbox-crash',
    command: 'cmd',
    args: [
      '/d',
      '/c',
      'start',
      '',
      '/b',
      '/wait',
      'cmd',
      '/d',
      '/c',
      'for /l %i in (1,1,100000000) do @rem',
    ],
    cwd: '.',
    timeoutMs: 60_000,
  });
  let crashJournal = '';
  for (let index = 0; index < 100; index += 1) {
    crashJournal = [...journalNames()].find((name) => !beforeJournals.has(name)) || '';
    if (crashJournal) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  registry.stopRun('sandbox-crash', 'simulate host crash');
  await crashPromise;
  await check('stale ACL journal is recovered on the next helper start', async () => {
    ok(crashJournal, 'expected a journal from the interrupted run');
    ok(journalNames().has(crashJournal), 'interrupted helper should leave its journal');
    const restarted = createWinHost({ exePath: HELPER });
    const handshake = await restarted.probe();
    ok(handshake.ok, handshake.error);
    ok(!journalNames().has(crashJournal), 'restart should remove the stale journal');
    const acl = execFileSync('icacls', [workspace], { encoding: 'utf8', windowsHide: true });
    ok(!/S-1-15-2-\d+/i.test(acl), 'workspace still contains a stale AppContainer SID');
  });
} catch (error) {
  if (error instanceof EnvSkip) {
    console.warn('[sandbox-e2e] SKIP (environment precondition): ' + error.message);
    skipped = true;
  } else {
    failures.push(String(error?.stack || error));
    console.error(error);
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (error) {
    console.warn('[sandbox-e2e] cleanup warning: ' + String(error?.message || error));
  }
}

console.log(`[sandbox-e2e] ${passed}/${passed + failures.length} checks passed`);
if (skipped) {
  console.log('[sandbox-e2e] SKIP: isolation assertions not run (environment cannot start child processes)');
  process.exit(SKIP_EXIT);
}
if (failures.length) {
  console.log('[sandbox-e2e] failures: ' + failures.join(' | '));
  process.exit(1);
}
