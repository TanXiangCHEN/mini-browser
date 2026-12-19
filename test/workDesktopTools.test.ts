import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { P4_TOOL_DEFS, selectP4ToolDefinitions } from '../electron/aichat/p4-tool-definitions.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createDesktopSemanticToolDescriptors } from '../electron/desktop/semantic-tool-descriptors.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';

const roots: string[] = [];

function fakeService() {
  return {
    listWindows: vi.fn(async () => ({
      ok: true,
      windows: [{ windowId: 'w1', appId: 'notepad', title: 'notes' }],
      count: 1,
    })),
    inspect: vi.fn(async () => ({ ok: true, windowId: 'w1', nodes: [] })),
    invoke: vi.fn(async () => ({ ok: true, windowId: 'w1', ref: 'e1', verified: true })),
    setValue: vi.fn(async () => ({ ok: true, verified: true, readBack: 'hello' })),
    key: vi.fn(async () => ({ ok: true, shortcut: 'CTRL+A', verified: false })),
    screenshot: vi.fn(async () => ({ ok: true, artifactId: 'shot-1' })),
    launch: vi.fn(async () => ({ ok: true, appId: 'notepad', launched: true })),
    result: vi.fn(async () => ({ ok: true, status: 'done' })),
  };
}

function runtimeFor(desktop: 'read' | 'write-approved') {
  const root = mkdtempSync(join(tmpdir(), 'mb-desktop-tools-'));
  roots.push(root);
  const config = normalizeWorkConfig({ workspaceRoot: root, desktop });
  if (!config.ok) throw new Error(config.error);
  const service = fakeService();
  const approval = {
    submitAwait: vi.fn(async () => ({ ok: true, confirmed: true })),
    cancelRun: vi.fn(() => ({ ok: true })),
  };
  const provider = createWorkRuntimeProvider({
    dir: join(root, 'runs'),
    approval,
    extensionFactories: [() => createDesktopSemanticToolDescriptors({ service })],
  });
  const runtime = provider.createRuntime({
    config: config.value,
    dispatcher: { execute: async () => ({ ok: false }) },
  });
  runtime.begin({
    runId: 'r1',
    convId: 'c1',
    turnId: 't1',
    goalPreview: 'desktop',
    config: config.value,
  });
  return { root, config: config.value, service, approval, runtime };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('P4 desktop tool catalog', () => {
  it('freezes eight safe schemas and mounts by desktop permission', () => {
    expect(P4_TOOL_DEFS.map((item: any) => item.function.name)).toEqual([
      'desktop_list_windows',
      'desktop_inspect',
      'desktop_screenshot',
      'desktop_result',
      'desktop_invoke',
      'desktop_set_value',
      'desktop_key',
      'desktop_launch',
    ]);
    expect(createHash('sha256').update(JSON.stringify(P4_TOOL_DEFS)).digest('hex')).toBe(
      'f9d14288441f6b5bd58c33b2f62c2463587e58f05a37e0655e34f96fb57e12d5',
    );
    expect(selectP4ToolDefinitions({ enabled: false, desktop: 'write-approved' })).toEqual([]);
    expect(selectP4ToolDefinitions({ enabled: true, desktop: 'off' })).toEqual([]);
    expect(
      selectP4ToolDefinitions({ enabled: true, desktop: 'read' }).map(
        (item: any) => item.function.name,
      ),
    ).toEqual(['desktop_list_windows', 'desktop_inspect', 'desktop_screenshot', 'desktop_result']);
    expect(selectP4ToolDefinitions({ enabled: true, desktop: 'write-approved' })).toHaveLength(8);
  });

  it('allows read tools without approval', async () => {
    const h = runtimeFor('read');
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'desktop_list_windows', args: {} },
      }),
    ).resolves.toMatchObject({ ok: true, count: 1 });
    expect(h.service.listWindows).toHaveBeenCalledWith({ runId: 'r1', appIds: undefined });
    expect(h.approval.submitAwait).not.toHaveBeenCalled();
  });

  it('denies write tools under desktop=read', async () => {
    const h = runtimeFor('read');
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'desktop_invoke', args: { windowId: 'w1', ref: 'e1' } },
      }),
    ).resolves.toMatchObject({ ok: false, code: 'DESKTOP_WRITE_DISABLED' });
    expect(h.service.invoke).not.toHaveBeenCalled();
  });

  it('requires approval and executes write tools under desktop=write-approved', async () => {
    const h = runtimeFor('write-approved');
    await expect(
      h.runtime.executeTool({
        runId: 'r1',
        call: { name: 'desktop_invoke', args: { windowId: 'w1', ref: 'e1' } },
      }),
    ).resolves.toMatchObject({ ok: true, verified: true });
    expect(h.approval.submitAwait).toHaveBeenCalledOnce();
    expect(h.service.invoke).toHaveBeenCalledWith({ runId: 'r1', windowId: 'w1', ref: 'e1' });
  });
});
