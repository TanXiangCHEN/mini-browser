import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createTurnFileStore } from '../electron/aichat/turn-files.mjs';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createWorkApproval } from '../electron/work/approval.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createPatchToolDescriptors } from '../electron/work/patch/tool-descriptors.mjs';
import { createPatchTransactionStore } from '../electron/work/patch/transaction.mjs';
import { createProcessRegistry } from '../electron/work/process/registry.mjs';
import { createProcessToolDescriptors } from '../electron/work/process/tools.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';
import { createWorkspaceService } from '../electron/work/workspace/service.mjs';
import { createWorkspaceReadDescriptors } from '../electron/work/workspace/tool-descriptors.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'work-p2-repo');
const roots: string[] = [];

// 不用 cpSync：部分 Node 构建在 Windows 上对中文临时路径会抛 EIO。
function copyTree(source: string, destination: string) {
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

function harness(runId = 'r1') {
  const base = mkdtempSync(join(tmpdir(), 'mb-work-p2-e2e-'));
  roots.push(base);
  const repo = join(base, 'repo');
  const state = join(base, 'state');
  copyTree(FIXTURE, repo);
  for (const dir of [
    state,
    join(state, 'legacy-backups'),
    join(state, 'patch-backups'),
    join(state, 'patch-journal'),
    join(state, 'processes'),
    join(state, 'turn-quarantine'),
    join(state, 'sandbox'),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  const outside = join(base, 'outside.txt');
  writeFileSync(outside, 'outside-unchanged');
  const pathPolicy = createPathPolicy({ root: repo });
  const workspaceService = createWorkspaceService({ root: repo, pathPolicy });
  const turnFiles = createTurnFileStore({
    file: join(state, 'turn-files.json'),
    workspaceRoot: repo,
    backupRoot: join(state, 'legacy-backups'),
    sandboxRoot: join(state, 'sandbox'),
    quarantineDir: join(state, 'turn-quarantine'),
  });
  const transaction = createPatchTransactionStore({
    root: repo,
    backupRoot: join(state, 'patch-backups'),
    journalRoot: join(state, 'patch-journal'),
    pathPolicy,
    turnFiles,
  });
  const processRegistry = createProcessRegistry({
    workspaceRoot: repo,
    pathPolicy,
    outputRoot: join(state, 'processes'),
  });
  const gateRunners = new Map<string, any>();
  const gate = createCliGate({
    run: async (task: any) => {
      const runner = task.workGateId ? gateRunners.get(task.workGateId) : null;
      return runner ? runner.run(task) : { ok: false, code: 'WORK_GATE_UNKNOWN' };
    },
    multiQueue: true,
    strictMismatch: true,
    maxPending: 8,
  });
  const approval = createWorkApproval({ cliGate: gate });
  const provider = createWorkRuntimeProvider({
    dir: join(state, 'work-runs'),
    approval,
    workGateRunners: gateRunners,
    turnFiles,
    extensionFactories: [
      ({ config, runStore }: any) => {
        const extensions = [
          ...createWorkspaceReadDescriptors({ service: workspaceService }),
          ...createPatchToolDescriptors({ transaction, gateRunners }),
          ...createProcessToolDescriptors({
            processRegistry,
            workspaceRoot: config.workspaceRoot,
            workspaceService,
            runStore,
            gateRunners,
          }),
        ];
        return { extensions, services: { processRegistry } };
      },
    ],
  });
  const normalized = normalizeWorkConfig({ workspaceRoot: repo });
  if (!('value' in normalized)) throw new Error(normalized.error);
  const runtime = provider.createRuntime({
    config: normalized.value,
    dispatcher: { execute: async () => ({ ok: false }) },
  });
  runtime.begin({
    runId,
    convId: 'c1',
    turnId: 't-' + runId,
    goalPreview: 'fix fixture',
    config: normalized.value,
  });

  async function approvedTool(name: string, args: Record<string, unknown>): Promise<any> {
    const execution = runtime.executeTool({ runId, call: { name, args } });
    let finished: any = null;
    execution.then((value) => {
      finished = value;
    });
    let pendingValue: any = null;
    for (let index = 0; index < 200 && !pendingValue; index += 1) {
      pendingValue =
        (gate.state() as any).pendings.find((item: any) => item.runId === runId) || null;
      if (!pendingValue && finished) {
        throw new Error('tool finished before approval: ' + JSON.stringify(finished));
      }
      if (!pendingValue) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    if (!pendingValue) throw new Error('approval did not become pending');
    await gate.confirm({ id: pendingValue.id, approve: true, origin: 'ui' });
    return execution;
  }

  return {
    base,
    repo,
    state,
    outside,
    runtime,
    provider,
    workspaceService,
    transaction,
    approvedTool,
    runId,
  };
}

const MATH_PATCH = `--- a/src/math.mjs
+++ b/src/math.mjs
@@ -1,3 +1,3 @@
 export function add(a, b) {
-  return a - b;
+  return a + b;
 }
`;

const MESSAGE_PATCH = `--- a/src/message.mjs
+++ b/src/message.mjs
@@ -1 +1 @@
-export const message = 'helo';
+export const message = 'hello';
`;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('P2 fixture repository end to end', () => {
  it('searches, reads, patches, verifies and reports a passing fixture repository', async () => {
    const h = harness('r1');
    const baseline = spawnSync(process.execPath, [join(h.repo, 'test', 'math.test.mjs')], {
      cwd: h.repo,
      encoding: 'utf8',
    });
    expect(baseline.status).not.toBe(0);

    const rules = h.workspaceService.rulesFor('src/math.mjs') as any;
    expect(rules.blocks[0].text).toContain('omnibox-verification');
    await expect(
      h.runtime.executeTool({
        runId: h.runId,
        call: { name: 'workspace_glob', args: { pattern: 'src/**/*.mjs' } },
      }),
    ).resolves.toMatchObject({ ok: true, paths: ['src/math.mjs', 'src/message.mjs'] });
    await expect(
      h.runtime.executeTool({
        runId: h.runId,
        call: { name: 'workspace_grep', args: { query: 'assert.equal' } },
      }),
    ).resolves.toMatchObject({
      ok: true,
      items: expect.arrayContaining([expect.objectContaining({ path: 'test/math.test.mjs' })]),
    });
    await expect(
      h.runtime.executeTool({
        runId: h.runId,
        call: { name: 'workspace_read_lines', args: { path: 'src/math.mjs' } },
      }),
    ).resolves.toMatchObject({ ok: true, text: expect.stringContaining('return a - b') });
    await expect(
      h.runtime.executeTool({
        runId: h.runId,
        call: { name: 'workspace_read_lines', args: { path: 'test/math.test.mjs' } },
      }),
    ).resolves.toMatchObject({ ok: true, text: expect.stringContaining('add(2, 3), 5') });

    const prepared = await h.approvedTool('workspace_apply_patch', {
      patch: MATH_PATCH + MESSAGE_PATCH,
    });
    expect(prepared).toMatchObject({ ok: true, changed: 2 });
    expect(readFileSync(join(h.repo, 'src', 'math.mjs'), 'utf8')).toContain('return a + b');
    expect(readFileSync(join(h.repo, 'src', 'message.mjs'), 'utf8')).toContain("'hello'");
    expect(readFileSync(h.outside, 'utf8')).toBe('outside-unchanged');

    const verification = await h.approvedTool('verification_run', {});
    expect(verification).toMatchObject({
      ok: true,
      status: 'passed',
      source: 'agents',
      commands: [expect.objectContaining({ label: 'fixture tests', exitCode: 0 })],
    });
    const rerun = await h.approvedTool('verification_run', {});
    expect(rerun).toMatchObject({ ok: true, status: 'passed' });
    h.runtime.finish(h.runId, { status: 'done' });
    const run = h.provider.getStore().get(h.runId)!;
    expect(run).toMatchObject({
      status: 'done',
      verification: { status: 'passed', source: 'agents' },
    });
    expect((run.verification as any).commands[0].label).toBe('fixture tests');
    const journals = readFileSync(
      join(h.state, 'patch-journal', h.runId, `${prepared.previewId}.json`),
      'utf8',
    );
    expect(JSON.parse(journals).state).toBe('applied');
    const summary = `changed=${prepared.files.map((file: any) => file.path).join(',')} verification=${(run.verification as any).commands[0].label}:${(run.verification as any).status}`;
    expect(summary).toBe('changed=src/math.mjs,src/message.mjs verification=fixture tests:passed');
  });

  it('rejects an outside write and recovers from a failed first verification', async () => {
    const h = harness('r2');
    const outsidePatch = await h.runtime.executeTool({
      runId: h.runId,
      call: {
        name: 'workspace_apply_patch',
        args: {
          patch: `--- a/../outside.txt\n+++ b/../outside.txt\n@@ -1 +1 @@\n-outside-unchanged\n+changed\n`,
        },
      },
    });
    expect(outsidePatch).toMatchObject({ ok: false, code: 'UNSAFE_PATH' });
    expect(readFileSync(h.outside, 'utf8')).toBe('outside-unchanged');

    await expect(
      h.approvedTool('workspace_apply_patch', { patch: MATH_PATCH }),
    ).resolves.toMatchObject({
      ok: true,
      changed: 1,
    });
    const failed = await h.approvedTool('verification_run', {});
    expect(failed).toMatchObject({ ok: false, status: 'failed' });
    expect(h.provider.getStore().get(h.runId)?.verification?.status).toBe('failed');
    expect(h.provider.getStore().get(h.runId)?.status).toBe('running');

    await expect(
      h.approvedTool('workspace_apply_patch', { patch: MESSAGE_PATCH }),
    ).resolves.toMatchObject({ ok: true, changed: 1 });
    await expect(h.approvedTool('verification_run', {})).resolves.toMatchObject({
      ok: true,
      status: 'passed',
    });
    h.runtime.finish(h.runId, { status: 'done' });
    expect(h.provider.getStore().get(h.runId)?.verification?.status).toBe('passed');
    expect(existsSync(join(h.repo, 'src', 'message.mjs'))).toBe(true);
  });
});
