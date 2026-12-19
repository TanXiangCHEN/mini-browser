import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as p1 from '../electron/aichat/session.mjs';
import { P2_TOOL_DEFS, selectP2ToolDefinitions } from '../electron/aichat/p2-tool-definitions.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createWorkspaceService } from '../electron/work/workspace/service.mjs';
import { createWorkspaceReadDescriptors } from '../electron/work/workspace/tool-descriptors.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';

const P2_SCHEMA_HASH = 'e09fa2219ef7acd4628cc21eef18af8afbb5db53f93dd994a9f9cbc85f3247f1';

const roots: string[] = [];

function rootFixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-p2-tools-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.mjs'), 'needle');
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('P2 tool catalog and descriptors', () => {
  it('defines nine unique, model-safe P2 tools', () => {
    const names = P2_TOOL_DEFS.map((item) => item.function.name);
    expect(names).toEqual([
      'workspace_glob',
      'workspace_grep',
      'workspace_read_lines',
      'workspace_tree',
      'workspace_apply_patch',
      'verification_run',
      'process_run',
      'process_output',
      'process_stop',
    ]);
    expect(new Set(names).size).toBe(names.length);
    expect(JSON.stringify(P2_TOOL_DEFS)).not.toMatch(
      /"(approve|approved|enabled|resume|halt|token|sandbox)"/,
    );
    expect(createHash('sha256').update(JSON.stringify(P2_TOOL_DEFS)).digest('hex')).toBe(
      P2_SCHEMA_HASH,
    );
  });

  it('keeps the P1 schema hash unchanged', () => {
    const value = {
      TOOL_DEFS: p1.TOOL_DEFS,
      PLAN_TOOL_DEF: p1.PLAN_TOOL_DEF,
      MEMORY_TOOL_DEFS: p1.MEMORY_TOOL_DEFS,
      S3_TOOL_DEFS: p1.S3_TOOL_DEFS,
      WEB_TOOL_DEFS: p1.WEB_TOOL_DEFS,
      WORKSPACE_TOOL_DEFS: p1.WORKSPACE_TOOL_DEFS,
      DOC_TOOL_DEFS: p1.DOC_TOOL_DEFS,
      AUTOMATION_TOOL_DEFS: p1.AUTOMATION_TOOL_DEFS,
      CLI_TOOL_DEFS: p1.CLI_TOOL_DEFS,
    };
    expect(createHash('sha256').update(JSON.stringify(value)).digest('hex')).toBe(
      '2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1',
    );
  });

  it('mounts only tool groups whose flags and handlers are available', () => {
    expect(
      selectP2ToolDefinitions({
        flags: {
          workspaceToolsV2: true,
          patchTransactionsV2: true,
          processTools: true,
        },
        workspaceReady: true,
        groups: ['workspace'],
      }).map((item) => item.function.name),
    ).toEqual(['workspace_glob', 'workspace_grep', 'workspace_read_lines', 'workspace_tree']);

    expect(
      selectP2ToolDefinitions({
        flags: { workspaceToolsV2: false },
        workspaceReady: true,
        groups: ['workspace'],
      }),
    ).toEqual([]);

    expect(
      selectP2ToolDefinitions({
        flags: { workspaceToolsV2: true, patchTransactionsV2: true, processTools: true },
        workspaceReady: true,
        groups: ['workspace', 'patch'],
      }).map((item) => item.function.name),
    ).toEqual([
      'workspace_glob',
      'workspace_grep',
      'workspace_read_lines',
      'workspace_tree',
      'workspace_apply_patch',
    ]);

    expect(
      selectP2ToolDefinitions({
        flags: { processTools: true },
        workspaceReady: true,
        groups: ['process'],
      }).map((item) => item.function.name),
    ).toEqual(['verification_run', 'process_run', 'process_output', 'process_stop']);
  });

  it('registers workspace descriptors and executes glob through the runtime', async () => {
    const root = rootFixture();
    const configResult = normalizeWorkConfig({ workspaceRoot: root });
    if (!configResult.ok) throw new Error(configResult.error);
    const pathPolicy = createPathPolicy({ root });
    const service = createWorkspaceService({ root, pathPolicy });
    const extensionDescriptors = createWorkspaceReadDescriptors({ service });
    const provider = createWorkRuntimeProvider({
      dir: join(root, 'runs'),
      extensionFactories: [() => extensionDescriptors],
    });
    const runtime = provider.createRuntime({
      config: configResult.value,
      dispatcher: { execute: async () => ({ ok: false }) },
    });
    runtime.begin({
      runId: 'r1',
      convId: 'c1',
      turnId: 't1',
      goalPreview: 'glob',
      config: configResult.value,
    });
    await expect(
      runtime.executeTool({
        runId: 'r1',
        call: { name: 'workspace_glob', args: { pattern: 'src/**/*.mjs' } },
      }),
    ).resolves.toMatchObject({ ok: true, paths: ['src/a.mjs'] });
    runtime.finish('r1', { status: 'done' });
  });
});
