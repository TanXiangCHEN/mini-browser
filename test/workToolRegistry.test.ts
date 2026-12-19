import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '../electron/work/tool-registry.mjs';
import { createToolDescriptors } from '../electron/work/tool-descriptors.mjs';
import type { WorkToolDefinition } from '../electron/work/tool-contract.mjs';
import type { ModelFunctionTool } from '../electron/work/tool-registry.mjs';

const definition: WorkToolDefinition = {
  name: 'workspace_read',
  description: 'read a workspace file',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  effects: ['fs.read'],
  risk: 'read',
};

const modelDefinition: ModelFunctionTool = {
  type: 'function',
  function: {
    name: 'workspace_read',
    description: 'read a workspace file',
    parameters: definition.parameters,
  },
};

function makeRegistry(decision: Record<string, unknown> = { decision: 'allow', code: 'ALLOW' }) {
  const handler = vi.fn(async (args: Record<string, unknown>) => ({ ok: true, args }));
  const project = vi.fn((result: unknown) => result);
  const policy = { decide: vi.fn(() => decision) };
  const approval = {
    submitAwait: vi.fn(async () => ({ ok: true, confirmed: true })),
    submitPending: vi.fn(() => ({ ok: true, pending: true })),
  };
  const events = { emit: vi.fn() };
  return {
    registry: createToolRegistry({ policy, approval, events }),
    handler,
    project,
    policy,
    approval,
    events,
  };
}

describe('unified tool registry', () => {
  it('shapes arguments before policy and handler', async () => {
    const h = makeRegistry();
    h.registry.register({
      definition,
      modelDefinition,
      handler: h.handler,
      project: h.project,
      policyHint: () => ({ readPaths: ['a.ts'] }),
    });
    const result = await h.registry.execute({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 1, approve: true } },
    });
    expect(result).toMatchObject({ ok: false, code: 'UNKNOWN_FIELD' });
    expect(h.policy.decide).not.toHaveBeenCalled();
    expect(h.handler).not.toHaveBeenCalled();
  });

  it('does not execute a policy-denied handler', async () => {
    const h = makeRegistry({ decision: 'deny', code: 'DESKTOP_DISABLED' });
    h.registry.register({
      definition,
      modelDefinition,
      handler: h.handler,
      project: h.project,
    });
    const result = await h.registry.execute({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    expect(result).toMatchObject({ ok: false, code: 'DESKTOP_DISABLED' });
    expect(h.handler).not.toHaveBeenCalled();
  });

  it('awaits explicit approval before executing a confirm tool', async () => {
    const h = makeRegistry({ decision: 'confirm', code: 'WRITE_CONFIRM' });
    h.registry.register({
      definition,
      modelDefinition,
      handler: h.handler,
      project: h.project,
      approvalMode: 'await',
      approvalTask: () => ({
        app: 'test',
        cmd: 'write',
        mutating: true,
        runId: 'r1',
      }),
    });
    const result = await h.registry.execute({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    expect(h.approval.submitAwait).toHaveBeenCalledOnce();
    expect(h.handler).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ok: true });
  });

  it('returns a preparation failure before submitting an invalid approval task', async () => {
    const h = makeRegistry({ decision: 'confirm', code: 'WRITE_CONFIRM' });
    h.registry.register({
      definition,
      modelDefinition,
      handler: h.handler,
      project: h.project,
      approvalMode: 'await',
      approvalTask: () => ({ ok: false, code: 'PREPARE_FAILED', error: 'bad patch' }),
    });
    const result = await h.registry.execute({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    expect(result).toMatchObject({ ok: false, code: 'PREPARE_FAILED' });
    expect(h.approval.submitAwait).not.toHaveBeenCalled();
    expect(h.handler).not.toHaveBeenCalled();
  });

  it('does not double-confirm a legacy-gated handler', async () => {
    const h = makeRegistry({ decision: 'confirm', code: 'WRITE_CONFIRM' });
    h.registry.register({
      definition,
      modelDefinition,
      handler: h.handler,
      project: h.project,
      approvalMode: 'legacy-gate',
    });
    await h.registry.execute({
      runId: 'r1',
      call: { name: 'workspace_read', args: { path: 'a.ts' } },
    });
    expect(h.approval.submitAwait).not.toHaveBeenCalled();
    expect(h.approval.submitPending).not.toHaveBeenCalled();
    expect(h.handler).toHaveBeenCalledOnce();
  });

  it('rejects duplicate and post-seal registrations', () => {
    const h = makeRegistry();
    expect(
      h.registry.register({ definition, modelDefinition, handler: h.handler, project: h.project })
        .ok,
    ).toBe(true);
    expect(
      h.registry.register({ definition, modelDefinition, handler: h.handler, project: h.project }),
    ).toMatchObject({
      ok: false,
      code: 'DUPLICATE_TOOL',
    });
    expect(h.registry.seal()).toMatchObject({ ok: true, count: 1 });
    expect(
      h.registry.register({
        definition: { ...definition, name: 'other' },
        modelDefinition: {
          ...modelDefinition,
          function: { ...modelDefinition.function, name: 'other' },
        },
        handler: h.handler,
        project: h.project,
      }),
    ).toMatchObject({ ok: false, code: 'REGISTRY_SEALED' });
  });

  it('builds existing tool descriptors with unique names and exact model schemas', () => {
    const descriptors = createToolDescriptors({
      dispatcher: { execute: async (call: unknown) => call },
    });
    const names = descriptors.map((item) => item.modelDefinition.function.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('plan');
    expect(names).toContain('workspace_read');
    expect(names).toContain('web_fetch');
    expect(names).toContain('cli_run');
    expect(names).toContain('automation_run');
    expect(names).toContain('delegate');
    const webFetch = descriptors.find((item) => item.modelDefinition.function.name === 'web_fetch');
    expect(webFetch?.modelDefinition).toMatchObject({
      function: { parameters: { properties: { url: { type: 'string' } } } },
    });
  });
});
