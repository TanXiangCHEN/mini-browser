import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTurnFileStore } from '../electron/aichat/turn-files.mjs';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createWorkApproval } from '../electron/work/approval.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createPatchToolDescriptors } from '../electron/work/patch/tool-descriptors.mjs';
import { createPatchTransactionStore } from '../electron/work/patch/transaction.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';

const fixtures: string[] = [];

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'mb-patch-approval-'));
  fixtures.push(base);
  const root = join(base, 'repo');
  const state = join(base, 'state');
  for (const dir of [root, state, join(state, 'backups'), join(state, 'journal')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(root, 'a.txt'), 'old\n');
  writeFileSync(join(state, 'turn-files.json'), JSON.stringify({ version: 1, turns: {} }));
  return { base, root, state };
}

function harness(options: { now?: () => number; expiresMs?: number } = {}) {
  const f = fixture();
  const gateRunners = new Map();
  const gate = createCliGate({
    run: async (task: any) => {
      if (!task.workGateId) return { ok: false, code: 'NO_WORK_GATE' };
      const runner = gateRunners.get(task.workGateId);
      if (!runner) return { ok: false, code: 'WORK_GATE_UNKNOWN' };
      return runner.run(task);
    },
    now: options.now,
    expiresMs: options.expiresMs,
    multiQueue: true,
    strictMismatch: true,
    requireToken: true,
    maxPending: 8,
  });
  const approval = createWorkApproval({ cliGate: gate });
  const pathPolicy = createPathPolicy({ root: f.root });
  const turnFiles = createTurnFileStore({
    file: join(f.state, 'turn-files.json'),
    workspaceRoot: f.root,
    backupRoot: join(f.state, 'apply-patch-backups'),
    sandboxRoot: join(f.state, 'sandbox'),
    quarantineDir: join(f.state, 'quarantine'),
  });
  const transaction = createPatchTransactionStore({
    root: f.root,
    backupRoot: join(f.state, 'backups'),
    journalRoot: join(f.state, 'journal'),
    pathPolicy,
    turnFiles,
  });
  const provider = createWorkRuntimeProvider({
    dir: join(f.state, 'runs'),
    approval,
    workGateRunners: gateRunners,
    turnFiles,
    extensionFactories: [() => createPatchToolDescriptors({ transaction, gateRunners })],
  });
  const configResult = normalizeWorkConfig({ workspaceRoot: f.root });
  if (!('value' in configResult)) throw new Error(configResult.error);
  const config = configResult.value;
  function runtime(runId: string) {
    const value = provider.createRuntime({
      config,
      dispatcher: { execute: async () => ({ ok: false }) },
    });
    value.begin({
      runId,
      convId: 'c1',
      turnId: 't-' + runId,
      goalPreview: 'patch',
      config,
    });
    return value;
  }
  return { ...f, gate, gateRunners, transaction, provider, runtime };
}

const PATCH = `--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old
+new
`;

const SECOND_PATCH = `--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-old-b
+new-b
`;

async function pendingFor(gate: any, runId: string, execution?: Promise<unknown>) {
  let finished: unknown = null;
  execution?.then((value) => {
    finished = value;
  });
  for (let index = 0; index < 30; index += 1) {
    const pending = gate.state().pendings.find((item: any) => item.runId === runId);
    if (pending) return pending;
    if (finished)
      throw new Error('execution finished before approval: ' + JSON.stringify(finished));
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('approval did not become pending');
}

afterEach(() => {
  for (const base of fixtures.splice(0)) rmSync(base, { recursive: true, force: true });
});

describe('patch approval gate', () => {
  it('writes no file before approval and commits exactly the approved preview', async () => {
    const h = harness();
    const execution = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    const pending = await pendingFor(h.gate, 'r1', execution);
    expect(readFileSync(join(h.root, 'a.txt'), 'utf8')).toBe('old\n');
    expect(pending).toMatchObject({ app: 'workspace-patch', mutating: true });
    expect(pending.cmdText).toContain('update:a.txt');

    await h.gate.confirm({ id: pending.id, approve: true, token: pending.token, origin: 'ui' });
    await expect(execution).resolves.toMatchObject({
      ok: true,
      changed: 1,
      files: [expect.objectContaining({ path: 'a.txt', operation: 'update' })],
    });
    expect(readFileSync(join(h.root, 'a.txt'), 'utf8')).toBe('new\n');
    expect(JSON.stringify(await execution)).not.toContain(String(pending.token));
    expect(h.gateRunners.size).toBe(0);
  });

  it('discards the preview and runner when the user rejects', async () => {
    const h = harness();
    const execution = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    const pending = await pendingFor(h.gate, 'r1');
    h.gate.reject({ id: pending.id, reason: 'user declined' });
    await expect(execution).resolves.toMatchObject({ ok: false, code: 'REJECTED' });
    expect(readFileSync(join(h.root, 'a.txt'), 'utf8')).toBe('old\n');
    expect(h.transaction.count()).toBe(0);
    expect(h.gateRunners.size).toBe(0);
  });

  it('cleans the approved runner when commit fails after the file changed', async () => {
    const h = harness();
    const execution = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    const pending = await pendingFor(h.gate, 'r1', execution);
    writeFileSync(join(h.root, 'a.txt'), 'user-change\n');
    await h.gate.confirm({ id: pending.id, approve: true, token: pending.token, origin: 'ui' });
    await expect(execution).resolves.toMatchObject({ ok: false, code: 'FILE_CHANGED' });
    expect(readFileSync(join(h.root, 'a.txt'), 'utf8')).toBe('user-change\n');
    expect(h.transaction.count()).toBe(0);
    expect(h.gateRunners.size).toBe(0);
  });

  it('does not accept a wrong id or token and leaves the correct preview pending', async () => {
    const h = harness();
    const execution = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    const pending = await pendingFor(h.gate, 'r1');
    expect(
      h.gate.confirm({ id: 'wrong', approve: true, token: pending.token, origin: 'ui' }),
    ).toMatchObject({ ok: false, code: 'CONFIRM_MISMATCH' });
    expect(
      h.gate.confirm({ id: pending.id, approve: true, token: 'wrong', origin: 'ui' }),
    ).toMatchObject({ ok: false, code: 'CONFIRM_MISMATCH' });
    expect(readFileSync(join(h.root, 'a.txt'), 'utf8')).toBe('old\n');
    expect((h.gate.state() as { pending: { id: string } }).pending.id).toBe(pending.id);

    await h.gate.confirm({ id: pending.id, approve: true, token: pending.token, origin: 'ui' });
    await expect(execution).resolves.toMatchObject({ ok: true, changed: 1 });
  });

  it('cleans preview and runner on abort or expiry', async () => {
    const h = harness();
    const controller = new AbortController();
    const aborted = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
      signal: controller.signal,
    });
    await pendingFor(h.gate, 'r1');
    controller.abort();
    await expect(aborted).resolves.toMatchObject({ ok: false, code: 'ABORTED' });
    expect(h.transaction.count()).toBe(0);
    expect(h.gateRunners.size).toBe(0);

    let clock = 1_000;
    const expiring = harness({ now: () => clock, expiresMs: 10 });
    const expired = expiring.runtime('r2').executeTool({
      runId: 'r2',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    await pendingFor(expiring.gate, 'r2');
    clock += 20;
    expiring.gate.expireDue();
    await expect(expired).resolves.toMatchObject({ ok: false, code: 'EXPIRED' });
    expect(expiring.transaction.count()).toBe(0);
    expect(expiring.gateRunners.size).toBe(0);
  });

  it('keeps another run pending when one run is approved', async () => {
    const h = harness();
    writeFileSync(join(h.root, 'b.txt'), 'old-b\n');
    const first = h.runtime('r1').executeTool({
      runId: 'r1',
      call: { name: 'workspace_apply_patch', args: { patch: PATCH } },
    });
    const second = h.runtime('r2').executeTool({
      runId: 'r2',
      call: { name: 'workspace_apply_patch', args: { patch: SECOND_PATCH } },
    });
    const p1 = await pendingFor(h.gate, 'r1');
    const p2 = await pendingFor(h.gate, 'r2', second);

    await h.gate.confirm({ id: p1.id, approve: true, token: p1.token, origin: 'ui' });
    await expect(first).resolves.toMatchObject({ ok: true, changed: 1 });
    expect(readFileSync(join(h.root, 'b.txt'), 'utf8')).toBe('old-b\n');
    expect(h.gate.state().pendings).toEqual([expect.objectContaining({ id: p2.id, runId: 'r2' })]);
    h.gate.reject({ id: p2.id, reason: 'cleanup' });
    await expect(second).resolves.toMatchObject({ ok: false, code: 'REJECTED' });
  });
});
