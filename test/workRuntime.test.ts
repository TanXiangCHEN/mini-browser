import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunStore } from '../electron/work/run-store.mjs';
import { createWorkRuntime } from '../electron/work/runtime.mjs';
import { createToolRegistry } from '../electron/work/tool-registry.mjs';
import type { NormalizedWorkConfig } from '../electron/work/contracts.mjs';

const roots: string[] = [];

function makeRuntime(decision: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-runtime-'));
  roots.push(root);
  const store = createRunStore({ dir: join(root, 'runs') });
  const handler = vi.fn(async () => ({ ok: true, text: 'done' }));
  const events: Array<Record<string, unknown>> = [];
  const config: NormalizedWorkConfig = {
    version: 1,
    workspaceRoot: root,
    sandbox: 'workspace-write',
    approval: 'on-risk',
    network: 'off',
    desktop: 'off',
    reasoning: 'auto',
  };
  let approveResolve: ((value: Record<string, unknown>) => void) | undefined;
  const approvePromise = new Promise<Record<string, unknown>>((resolve) => {
    approveResolve = resolve;
  });
  const approval = {
    submitAwait: vi.fn(() => approvePromise),
    submitPending: vi.fn(() => ({ ok: true, pending: true })),
    cancelRun: vi.fn(() => {
      approveResolve?.({ ok: false, code: 'ABORTED', msg: 'stopped' });
      return { ok: true, cancelled: 1 };
    }),
  };
  const registry = createToolRegistry({
    policy: { decide: () => decision },
    approval,
    events: { emit: (event) => events.push(event) },
  });
  registry.register({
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
    handler,
    project: (result) => result,
    approvalMode: 'await',
    approvalTask: () => ({ app: 'test', cmd: 'read', mutating: true, runId: 'r1' }),
  });
  registry.seal();
  const runtime = createWorkRuntime({
    runStore: store,
    registry,
    approval,
    events: { emit: (event) => events.push(event) },
  });
  const run = runtime.begin({
    runId: 'r1',
    convId: 'c1',
    turnId: 't1',
    goalPreview: 'goal',
    config,
  });
  if ('ok' in run && run.ok === false) throw new Error(run.error);
  return {
    root,
    store,
    handler,
    approval,
    runtime,
    run,
    events,
    config,
    approve: (value: Record<string, unknown>) => approveResolve?.(value),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('work runtime', () => {
  it('moves running -> waiting-approval -> running and executes after approval', async () => {
    const h = makeRuntime({ decision: 'confirm', code: 'WRITE_CONFIRM' });
    expect(h.run).toMatchObject({ runId: 'r1', status: 'running' });
    const pending = h.runtime.executeTool({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    await Promise.resolve();
    expect(h.runtime.state('r1')?.status).toBe('waiting-approval');
    h.approve({ ok: true, confirmed: true });
    await expect(pending).resolves.toMatchObject({ ok: true, text: 'done' });
    expect(h.runtime.state('r1')?.status).toBe('running');
    expect(h.handler).toHaveBeenCalledOnce();
  });

  it('stops an approval wait without executing the handler', async () => {
    const h = makeRuntime({ decision: 'confirm', code: 'WRITE_CONFIRM' });
    const pending = h.runtime.executeTool({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    await Promise.resolve();
    expect(h.runtime.stop('r1', 'user')).toMatchObject({ ok: true, status: 'stopped' });
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'ABORTED' });
    expect(h.handler).not.toHaveBeenCalled();
    expect(h.approval.cancelRun).toHaveBeenCalledWith('r1', 'user');
  });

  it('blocks tools while paused and resumes normally', async () => {
    const h = makeRuntime({ decision: 'allow', code: 'ALLOW' });
    expect(h.runtime.pause('r1')).toMatchObject({ ok: true, status: 'paused' });
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'workspace_read', args: { path: 'a.ts' } },
      }),
    ).resolves.toMatchObject({ ok: false, code: 'RUN_PAUSED' });
    expect(h.runtime.resume('r1')).toMatchObject({ ok: true, status: 'running' });
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'workspace_read', args: { path: 'a.ts' } },
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('keeps the task running when store persistence fails', async () => {
    const h = makeRuntime({ decision: 'allow', code: 'ALLOW' });
    vi.spyOn(h.store, 'appendEvent').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'workspace_read', args: { path: 'a.ts' } },
      }),
    ).resolves.toMatchObject({ ok: true, text: 'done' });
  });

  it('persists terminal state and projects lifecycle events', () => {
    const h = makeRuntime({ decision: 'allow', code: 'ALLOW' });
    expect(h.runtime.finish('r1', { status: 'done' })).toMatchObject({
      ok: true,
      status: 'done',
    });
    expect(h.store.get('r1')).toMatchObject({ status: 'done' });
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'run-start', runId: 'r1' }));
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'run-end', runId: 'r1' }));
  });
});
