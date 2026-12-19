#!/usr/bin/env node
/**
 * 工作模式 V2 P0 门禁：纯契约 / Windows 路径 / 权限决策 / 急停开关。
 * 不启动 Electron、不发网络请求、不执行任何工具。
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeWorkConfig, WORK_PROTOCOL_VERSION } from '../electron/work/contracts.mjs';
import { createFlagManager } from '../electron/flags/manager.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createWorkPolicy } from '../electron/work/policy.mjs';
import {
  toOpenAiTool,
  validateToolCatalog,
  validateToolDefinition,
} from '../electron/work/tool-contract.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (error) {
    failures.push(name + ' → ' + String(error?.message || error));
    console.log('  [FAIL] ' + name + ' → ' + String(error?.message || error));
  }
}

function ok(value, message) {
  if (!value) throw new Error(message || '断言失败');
}

function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      (message || '值') + ' 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual),
    );
  }
}

function fixtureTool(name, effects, risk) {
  return {
    name,
    description: 'fixture',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    effects,
    risk,
  };
}

function fakePaths() {
  const root = 'D:\\repo';
  const outside = 'D:\\secrets';
  const existing = new Set([
    'd:\\',
    'd:\\repo',
    'd:\\repo\\src',
    'd:\\repo\\.git',
    'd:\\repo\\escape',
    'd:\\secrets',
    'd:\\secrets\\key.txt',
  ]);
  const realpaths = new Map([['d:\\repo\\escape', outside]]);
  return {
    root,
    fs: {
      existsSync(path) {
        return existing.has(String(path).toLowerCase());
      },
      realpathSync(path) {
        return realpaths.get(String(path).toLowerCase()) || path;
      },
    },
  };
}

function listMjs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listMjs(full));
    else if (full.endsWith('.mjs')) out.push(full);
  }
  return out;
}

console.log('[work-p0] 契约、路径与权限基底 -----------------------------');

check('contracts: safe defaults', () => {
  const r = normalizeWorkConfig({ workspaceRoot: 'D:\\repo' });
  ok(r.ok, r.error);
  eq(r.value.version, WORK_PROTOCOL_VERSION);
  eq(r.value.sandbox, 'workspace-write');
  eq(r.value.approval, 'on-risk');
  eq(r.value.network, 'off');
  eq(r.value.desktop, 'off');
  eq(r.value.reasoning, 'auto');
});

check('contracts: unsafe combinations rejected', () => {
  ok(
    !normalizeWorkConfig({
      workspaceRoot: 'D:\\repo',
      sandbox: 'full-access',
      approval: 'never',
    }).ok,
  );
  ok(
    !normalizeWorkConfig({
      workspaceRoot: 'D:\\repo',
      sandbox: 'read-only',
      desktop: 'write-approved',
    }).ok,
  );
});

check('flags: work runtime off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p0-flags-'));
  try {
    const manager = createFlagManager({ dir });
    eq(manager.isEnabled('agent.workRuntimeV2'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('flags: desktop semantic tools off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p0-flags-'));
  try {
    eq(createFlagManager({ dir }).isEnabled('agent.desktopSemanticTools'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('flags: native sandbox off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p0-flags-'));
  try {
    eq(createFlagManager({ dir }).isEnabled('agent.nativeSandbox'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check('flags: P2 workspace, patch and process tools off', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p0-flags-'));
  try {
    const manager = createFlagManager({ dir });
    eq(manager.isEnabled('agent.workspaceToolsV2'), false);
    eq(manager.isEnabled('agent.patchTransactionsV2'), false);
    eq(manager.isEnabled('agent.processTools'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const readTool = fixtureTool('workspace_read', ['fs.read'], 'read');

check('tools: duplicate names rejected', () => {
  const r = validateToolCatalog([readTool, readTool], {});
  eq(r.ok, false);
  eq(r.code, 'DUPLICATE_TOOL');
});

check('tools: control fields rejected', () => {
  const r = validateToolDefinition({
    ...readTool,
    parameters: {
      type: 'object',
      properties: { approve: { type: 'boolean' } },
      additionalProperties: false,
    },
  });
  eq(r.ok, false);
  eq(r.code, 'CONTROL_FIELD_EXPOSED');
});

check('tools: desktop tools hidden when off', () => {
  const desktop = fixtureTool('desktop_invoke', ['desktop.write'], 'write');
  const r = validateToolCatalog([readTool, desktop], { desktop: 'off' });
  ok(r.ok, r.error);
  ok(r.exposed.some((item) => item.name === 'workspace_read'));
  ok(!r.exposed.some((item) => item.name === 'desktop_invoke'));
  eq(r.hidden[0].reason, 'DESKTOP_DISABLED');
});

check('tools: OpenAI projection contains no internal fields', () => {
  const projected = toOpenAiTool(readTool);
  eq(Object.keys(projected.function).sort().join(','), 'description,name,parameters');
});

const paths = fakePaths();
const pathPolicy = createPathPolicy({ root: paths.root, fs: paths.fs });

check('path: traversal rejected', () => {
  const r = pathPolicy.classify('..\\secret.txt', 'read');
  eq(r.ok, false);
  eq(r.code, 'PATH_OUTSIDE_WORKSPACE');
});

check('path: symlink escape rejected', () => {
  const r = pathPolicy.classify('escape\\key.txt', 'read');
  eq(r.ok, false);
  eq(r.code, 'PATH_OUTSIDE_WORKSPACE');
});

check('path: .git write protected', () => {
  const r = pathPolicy.classify('.git\\config', 'write');
  ok(r.ok, r.error);
  eq(r.scope, 'protected');
});

function policyFor(overrides = {}) {
  const config = normalizeWorkConfig({ workspaceRoot: paths.root, ...overrides });
  ok(config.ok, config.error);
  return createWorkPolicy({ config: config.value, pathPolicy });
}

check('policy: read-only write denied', () => {
  const r = policyFor({ sandbox: 'read-only' }).decide({
    tool: fixtureTool('workspace_apply_patch', ['fs.write'], 'write'),
    writePaths: ['src\\a.ts'],
  });
  eq(r.decision, 'deny');
  eq(r.code, 'READ_ONLY_WRITE');
});

check('policy: network off denied', () => {
  const r = policyFor().decide({
    tool: fixtureTool('web_fetch', ['network'], 'read'),
    networkHosts: ['example.com'],
  });
  eq(r.decision, 'deny');
  eq(r.code, 'NETWORK_DISABLED');
});

check('policy: process requires confirmation', () => {
  const r = policyFor().decide({
    tool: fixtureTool('process_run', ['process', 'fs.write'], 'write'),
    writePaths: ['src'],
  });
  eq(r.decision, 'confirm');
  eq(r.code, 'PROCESS_CONFIRM');
});

check('surface: no Electron imports in electron/work', () => {
  for (const file of listMjs(join(ROOT, 'electron', 'work'))) {
    const src = readFileSync(file, 'utf8');
    ok(
      !/from\s+["']electron["']|require\(\s*["']electron["']\s*\)/.test(src),
      relative(ROOT, file) + ' import 了 electron',
    );
  }
});

check('surface: no ipcMain usage in electron/work', () => {
  for (const file of listMjs(join(ROOT, 'electron', 'work'))) {
    ok(
      !/\bipcMain\s*\./.test(readFileSync(file, 'utf8')),
      relative(ROOT, file) + ' 使用了 ipcMain',
    );
  }
});

check('surface: no process execution in P0 modules', () => {
  for (const file of listMjs(join(ROOT, 'electron', 'work'))) {
    const rel = relative(ROOT, file).replace(/\\/g, '/');
    if (rel.startsWith('electron/work/process/') || rel.startsWith('electron/work/sandbox/'))
      continue;
    const src = readFileSync(file, 'utf8');
    ok(
      !/node:child_process|\bspawn\s*\(|\bexecFile\s*\(/.test(src),
      relative(ROOT, file) + ' 启动了进程',
    );
  }
});

console.log('[work-p0] ' + passed + '/' + (passed + failures.length) + ' 项通过');
if (failures.length) {
  console.log('[work-p0] 失败：' + failures.join(' | '));
  process.exit(1);
}
