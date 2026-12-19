import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createWorkPolicy } from '../electron/work/policy.mjs';

const roots: string[] = [];

function makeHarness(configPatch: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-policy-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, '.git'), { recursive: true });
  const normalized = normalizeWorkConfig({ workspaceRoot: root, ...configPatch });
  if (!normalized.ok) throw new Error(normalized.error);
  const pathPolicy = createPathPolicy({ root });
  return {
    root,
    config: normalized.value,
    policy: createWorkPolicy({ config: normalized.value, pathPolicy }),
  };
}

function tool(name: string, effects: string[], risk: 'read' | 'write' | 'destructive') {
  return {
    name,
    description: 'fixture',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    effects,
    risk,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('work policy', () => {
  it('allows workspace reads', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('workspace_read', ['fs.read'], 'read'),
        readPaths: ['src/a.ts'],
      }),
    ).toMatchObject({ decision: 'allow', risk: 'read' });
  });

  it('denies all writes in read-only mode', () => {
    const h = makeHarness({ sandbox: 'read-only' });
    expect(
      h.policy.decide({
        tool: tool('workspace_apply_patch', ['fs.write'], 'write'),
        writePaths: ['src/a.ts'],
      }),
    ).toMatchObject({ decision: 'deny', code: 'READ_ONLY_WRITE' });
  });

  it('denies outside-workspace writes', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('workspace_apply_patch', ['fs.write'], 'write'),
        writePaths: [join(dirname(h.root), 'outside-secret.txt')],
      }),
    ).toMatchObject({ decision: 'deny', code: 'PATH_OUTSIDE_WORKSPACE' });
  });

  it('denies outside-workspace reads in workspace-write mode', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('workspace_read', ['fs.read'], 'read'),
        readPaths: [join(dirname(h.root), 'outside-secret.txt')],
      }),
    ).toMatchObject({ decision: 'deny', code: 'PATH_OUTSIDE_WORKSPACE' });
  });

  it('requires confirmation for outside reads in full-access mode', () => {
    const h = makeHarness({ sandbox: 'full-access' });
    expect(
      h.policy.decide({
        tool: tool('workspace_read', ['fs.read'], 'read'),
        readPaths: [join(dirname(h.root), 'outside-secret.txt')],
      }),
    ).toMatchObject({ decision: 'confirm', code: 'OUTSIDE_READ_CONFIRM' });
  });

  it('denies .git writes', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('workspace_apply_patch', ['fs.write'], 'write'),
        writePaths: ['.git/config'],
      }),
    ).toMatchObject({ decision: 'deny', code: 'PATH_PROTECTED' });
  });

  it('denies network tools in network-off mode', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('web_fetch', ['network'], 'read'),
        networkHosts: ['example.com'],
      }),
    ).toMatchObject({ decision: 'deny', code: 'NETWORK_DISABLED' });
  });

  it('treats explicit network-on selection as task preapproval', () => {
    const h = makeHarness({ network: 'on' });
    expect(
      h.policy.decide({
        tool: tool('web_fetch', ['network'], 'read'),
        networkHosts: ['example.com'],
      }),
    ).toMatchObject({ decision: 'allow', code: 'ALLOW' });
  });

  it('still confirms network in allowlist mode', () => {
    const h = makeHarness({ network: 'allowlist' });
    expect(
      h.policy.decide({
        tool: tool('web_fetch', ['network'], 'read'),
        networkHosts: ['example.com'],
      }),
    ).toMatchObject({ decision: 'confirm', code: 'NETWORK_CONFIRM' });
  });

  it('rejects invalid or special network targets', () => {
    const h = makeHarness({ network: 'on' });
    const web = tool('web_fetch', ['network'], 'read');
    expect(h.policy.decide({ tool: web, networkHosts: ['localhost'] })).toMatchObject({
      decision: 'deny',
      code: 'BAD_NETWORK_TARGET',
    });
    expect(h.policy.decide({ tool: web, networkHosts: [] })).toMatchObject({
      decision: 'deny',
      code: 'NETWORK_TARGET_REQUIRED',
    });
  });

  it('requires confirmation for process execution', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('process_run', ['process', 'fs.write'], 'write'),
        writePaths: ['src'],
      }),
    ).toMatchObject({ decision: 'confirm', code: 'PROCESS_CONFIRM' });
  });

  it('requires confirmation for desktop writes', () => {
    const h = makeHarness({ desktop: 'write-approved' });
    expect(
      h.policy.decide({
        tool: tool('desktop_invoke', ['desktop.write'], 'write'),
        desktopTarget: { appId: 'notepad', windowId: 'w1', action: 'invoke' },
      }),
    ).toMatchObject({ decision: 'confirm', code: 'DESKTOP_WRITE_CONFIRM' });
  });

  it('denies desktop effects when desktop mode is off', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('desktop_invoke', ['desktop.write'], 'write'),
        desktopTarget: { appId: 'notepad', windowId: 'w1', action: 'invoke' },
      }),
    ).toMatchObject({ decision: 'deny', code: 'DESKTOP_DISABLED' });
  });

  it('denies system effects outside full access', () => {
    const h = makeHarness();
    expect(
      h.policy.decide({
        tool: tool('system_update', ['system'], 'destructive'),
      }),
    ).toMatchObject({ decision: 'deny', code: 'SYSTEM_REQUIRES_FULL_ACCESS' });
  });

  it('uses confirmation for always-approval low-risk writes', () => {
    const h = makeHarness({ approval: 'always' });
    expect(
      h.policy.decide({
        tool: tool('workspace_apply_patch', ['fs.write'], 'write'),
        writePaths: ['src/a.ts'],
      }),
    ).toMatchObject({ decision: 'confirm', code: 'WRITE_CONFIRM' });
  });
});
