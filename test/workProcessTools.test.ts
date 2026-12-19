import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createWorkApproval } from '../electron/work/approval.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createProcessToolDescriptors } from '../electron/work/process/tools.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';

const roots: string[] = [];

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'mb-process-tools-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({ scripts: { test: 'node test.mjs', typecheck: 'node typecheck.mjs' } }),
  );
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
  const processRegistry = {
    preview: vi.fn(({ command, args = [], timeoutMs }: any) => ({
      ok: true,
      command,
      args,
      cwd: workspace,
      timeoutMs: timeoutMs || 120_000,
      label: [command, ...args].join(' '),
    })),
    run: vi.fn(async ({ command, args = [] }: any) => ({
      ok: true,
      id: 'process-1',
      status: 'exited',
      exitCode: 0,
      command,
      args,
      durationMs: 42,
      previews: { stdout: 'passed', stderr: '' },
      stdout: { outputId: 'process-1', bytes: 6, truncated: false },
      stderr: { outputId: 'process-1', bytes: 0, truncated: false },
    })),
    readOutput: vi.fn(() => ({
      ok: true,
      id: 'process-1',
      stream: 'stdout',
      offset: 0,
      nextOffset: 6,
      text: 'passed',
      hasMore: false,
      totalBytes: 6,
    })),
    stop: vi.fn(() => ({ ok: true, id: 'process-1', status: 'stopping' })),
    stopRun: vi.fn(() => ({ ok: true, runId: 'r1', stopped: 1 })),
  };
  const workspaceService = {
    rulesFor: () => ({ ok: true, blocks: [{ path: 'AGENTS.md', text: 'Run tests.' }] }),
  };
  const provider = createWorkRuntimeProvider({
    dir: join(root, 'work-runs'),
    approval,
    workGateRunners: gateRunners,
    extensionFactories: [
      ({ config, runStore }: any) => ({
        extensions: createProcessToolDescriptors({
          processRegistry,
          workspaceRoot: config.workspaceRoot,
          workspaceService,
          runStore,
          gateRunners,
        }),
        services: { processRegistry },
      }),
    ],
  });
  const normalized = normalizeWorkConfig({ workspaceRoot: workspace });
  if (!('value' in normalized)) throw new Error(normalized.error);
  const runtime = provider.createRuntime({
    config: normalized.value,
    dispatcher: { execute: async () => ({ ok: false }) },
  });
  runtime.begin({
    runId: 'r1',
    convId: 'c1',
    turnId: 't1',
    goalPreview: 'process',
    config: normalized.value,
  });
  return { root, workspace, processRegistry, gate, gateRunners, runtime, provider };
}

async function pendingFor(gate: any, runId: string) {
  for (let index = 0; index < 50; index += 1) {
    const pending = gate.state().pendings.find((item: any) => item.runId === runId);
    if (pending) return pending;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('approval did not become pending');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('guarded process tools', () => {
  it('waits for approval and labels process execution as non-isolated', async () => {
    const h = harness();
    const execution = h.runtime.executeTool({
      runId: 'r1',
      call: {
        name: 'process_run',
        args: { command: 'node', args: ['check.mjs'], cwd: '.', timeoutMs: 5_000 },
      },
    });
    const pending = await pendingFor(h.gate, 'r1');
    expect(pending).toMatchObject({
      app: 'workspace-process',
      label: expect.stringContaining('尚未启用系统级沙箱'),
    });
    expect(h.processRegistry.run).not.toHaveBeenCalled();
    h.gate.confirm({ id: pending.id, approve: true, origin: 'ui' });
    await expect(execution).resolves.toMatchObject({
      ok: true,
      id: 'process-1',
      status: 'exited',
      exitCode: 0,
      durationMs: 42,
    });
    expect(h.processRegistry.run).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'r1', command: 'node', timeoutMs: 5_000 }),
    );
  });

  it('reads and stops only process output owned by the current run', async () => {
    const h = harness();
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'process_output', args: { id: 'process-1', offset: 0, limit: 100 } },
      }),
    ).resolves.toMatchObject({ ok: true, text: 'passed', hasMore: false });
    expect(h.processRegistry.readOutput).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'r1', id: 'process-1' }),
    );
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'process_stop', args: { id: 'process-1' } },
      }),
    ).resolves.toMatchObject({ ok: true, id: 'process-1', status: 'stopping' });
    expect(h.processRegistry.stop).toHaveBeenCalledWith('process-1', 'r1', '模型请求停止');
  });

  it('selects package verification, persists metadata and returns command labels', async () => {
    const h = harness();
    const execution = h.runtime.executeTool({
      runId: 'r1',
      call: { name: 'verification_run', args: { scripts: ['test'] } },
    });
    const pending = await pendingFor(h.gate, 'r1');
    expect(pending.label).toContain('尚未启用系统级沙箱');
    h.gate.confirm({ id: pending.id, approve: true, origin: 'ui' });
    await expect(execution).resolves.toMatchObject({
      ok: true,
      status: 'passed',
      source: 'run',
      commands: [expect.objectContaining({ label: 'npm run test', exitCode: 0 })],
    });
    expect(h.provider.getStore().get('r1')?.verification).toMatchObject({
      status: 'passed',
      source: 'run',
      commands: [{ label: 'npm run test', exitCode: 0, outputId: 'process-1', durationMs: 42 }],
    });
    expect(h.processRegistry.run).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'npm', args: ['run', 'test'], cwd: '.' }),
    );
  });

  it('connects runtime stop to processRegistry.stopRun before abort', () => {
    const h = harness();
    expect(h.runtime.stop('r1', 'user stop')).toMatchObject({ ok: true, status: 'stopped' });
    expect(h.processRegistry.stopRun).toHaveBeenCalledWith('r1', 'user stop');
  });
});
