#!/usr/bin/env node
/** Work runtime P1 gate: pure state, registry, approval, session wiring and hashes. */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as catalog from '../electron/aichat/session.mjs';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createFlagManager } from '../electron/flags/manager.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createRunStore } from '../electron/work/run-store.mjs';
import { createToolRegistry } from '../electron/work/tool-registry.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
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

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'mb-work-p1-'));
}

function configFor(root) {
  const normalized = normalizeWorkConfig({ workspaceRoot: root });
  ok(normalized.ok, normalized.error);
  return normalized.value;
}

function strictTool() {
  return {
    definition: {
      name: 'workspace_read',
      description: 'read',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
      effects: ['fs.read'],
      risk: 'read',
    },
    modelDefinition: {
      type: 'function',
      function: {
        name: 'workspace_read',
        description: 'read',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          additionalProperties: false,
        },
      },
    },
  };
}

console.log('[work-p1] 统一运行时与回滚门禁 -----------------------------');

await check('flags: work runtime remains rollout 0', () => {
  const dir = tempDir();
  try {
    eq(createFlagManager({ dir }).isEnabled('agent.workRuntimeV2'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check('tool schema: frozen model-visible hash', () => {
  const value = {
    TOOL_DEFS: catalog.TOOL_DEFS,
    PLAN_TOOL_DEF: catalog.PLAN_TOOL_DEF,
    MEMORY_TOOL_DEFS: catalog.MEMORY_TOOL_DEFS,
    S3_TOOL_DEFS: catalog.S3_TOOL_DEFS,
    WEB_TOOL_DEFS: catalog.WEB_TOOL_DEFS,
    WORKSPACE_TOOL_DEFS: catalog.WORKSPACE_TOOL_DEFS,
    DOC_TOOL_DEFS: catalog.DOC_TOOL_DEFS,
    AUTOMATION_TOOL_DEFS: catalog.AUTOMATION_TOOL_DEFS,
    CLI_TOOL_DEFS: catalog.CLI_TOOL_DEFS,
  };
  eq(
    createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    '2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1',
  );
});

await check('run-store: persists and marks restart interruptions', () => {
  const dir = tempDir();
  try {
    const store = createRunStore({ dir });
    const run = store.createRun({
      runId: 'r1',
      convId: 'c1',
      turnId: 't1',
      goalPreview: 'goal',
      config: configFor(dir),
    });
    ok(!run.ok, run.error);
    eq(store.markInterrupted().count, 1);
    eq(store.get('r1').status, 'interrupted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check('approval: run cancellation is isolated', () => {
  const gate = createCliGate({
    run: async () => ({ ok: true }),
    multiQueue: true,
    strictMismatch: true,
  });
  const task = (runId, origin) => ({
    app: 'test',
    cmd: 'write',
    mutating: true,
    runId,
    origin,
  });
  const a = gate.submit(task('r1', 'a'));
  const b = gate.submit(task('r2', 'b'));
  eq(gate.cancelRun('r1', 'stop').cancelled, 1);
  eq(gate.result(a.id).code, 'ABORTED');
  eq(gate.result(b.id).state, 'pending');
  gate.reject({ id: b.id, reason: 'cleanup' });
});

await check('registry: shape and policy deny happen before handler', async () => {
  let called = 0;
  const registry = createToolRegistry({
    policy: { decide: () => ({ decision: 'deny', code: 'POLICY_DENIED', error: 'denied' }) },
  });
  const tool = strictTool();
  registry.register({
    ...tool,
    handler: async () => {
      called += 1;
      return { ok: true };
    },
    project: (result) => result,
  });
  const bad = await registry.execute({
    runId: 'r1',
    call: { name: 'workspace_read', args: { path: 'a', approve: true } },
  });
  eq(bad.code, 'UNKNOWN_FIELD');
  const denied = await registry.execute({
    runId: 'r1',
    call: { name: 'workspace_read', args: { path: 'a' } },
  });
  eq(denied.code, 'POLICY_DENIED');
  eq(called, 0);
});

await check('provider: all existing descriptors register and runtime finishes', () => {
  const root = tempDir();
  try {
    const config = configFor(root);
    const provider = createWorkRuntimeProvider({
      dir: join(root, 'runs'),
      approval: {
        submitAwait: async () => ({ ok: true }),
        submitPending: () => ({ ok: true, pending: true }),
        cancelRun: () => ({ ok: true }),
      },
    });
    const runtime = provider.createRuntime({
      config,
      dispatcher: { execute: async ({ name }) => ({ ok: true, name }) },
    });
    const run = runtime.begin({
      runId: 'r1',
      convId: 'c1',
      turnId: 't1',
      goalPreview: 'goal',
      config,
    });
    ok(!run.ok, run.error);
    eq(runtime.finish('r1', { status: 'done' }).status, 'done');
    eq(provider.getStore().get('r1').status, 'done');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('wire: session and main contain only lazy feature-flag wiring', () => {
  const session = readFileSync(join(ROOT, 'electron/aichat/session.mjs'), 'utf8');
  const wire = readFileSync(join(ROOT, 'electron/aichat/wire.mjs'), 'utf8');
  const main = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
  ok(session.includes('workRuntimeEnabled'));
  ok(session.includes('executeTool'));
  ok(wire.includes('agent.workRuntimeV2'));
  ok(main.includes('isFeatureEnabled: (key) => product.p3.flags.isEnabled(key)'));
});

await check('surface: runtime modules contain no Electron or ipcMain', () => {
  const names = [
    'runtime.mjs',
    'tool-registry.mjs',
    'tool-descriptors.mjs',
    'approval.mjs',
    'wire.mjs',
  ];
  for (const name of names) {
    const src = readFileSync(join(ROOT, 'electron/work', name), 'utf8');
    ok(!/from\s+["']electron["']|require\(\s*["']electron["']\s*\)/.test(src));
    ok(!/\bipcMain\s*\./.test(src));
  }
});

await check('surface: preload and renderer hashes unchanged', () => {
  // Task 13 控制面更新：electron/preload.cjs 新增 9 个 ai 域工作方法、index.html 引入两个 work-mode 脚本。
  const expected = {
    'electron/preload.cjs': 'b2e5e22c509bfce77eb6ddc1a37b6a8b0fb6e29f33d79f3e7a83907464766822',
    'app.js': '7c5414613a674294704fe73b455635caebb6a624520d76cecaa9f6a3e9a257a2',
    'index.html': 'd3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814',
    'app.css': '48de53aeb0f8ade425eb64fe3b5683a655ba774354cd9b5c02c8cb4d3c4a5734',
  };
  for (const [file, hash] of Object.entries(expected)) {
    const actual = createHash('sha256')
      .update(readFileSync(join(ROOT, file)))
      .digest('hex');
    eq(actual, hash, file);
  }
});

await check('main: line ratchet still passes', () => {
  const main = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
  const budget = readFileSync(join(ROOT, 'scripts/main-line-budget.mjs'), 'utf8');
  const match = budget.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/);
  ok(match, '缺少 MAIN_LINE_LIMIT');
  ok(main.replace(/\n$/, '').split('\n').length < Number(match[1]));
});

console.log('[work-p1] ' + passed + '/' + (passed + failures.length) + ' 项通过');
if (failures.length) {
  console.log('[work-p1] 失败：' + failures.join(' | '));
  process.exit(1);
}
