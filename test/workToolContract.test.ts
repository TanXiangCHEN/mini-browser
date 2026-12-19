import { describe, expect, it } from 'vitest';
import {
  toOpenAiTool,
  toolVisible,
  validateToolCatalog,
  validateToolDefinition,
} from '../electron/work/tool-contract.mjs';
import type {
  WorkToolDefinition,
  WorkToolVisibilityConfig,
} from '../electron/work/tool-contract.mjs';

const config: WorkToolVisibilityConfig = {
  sandbox: 'workspace-write',
  network: 'off',
  desktop: 'off',
};

const readTool: WorkToolDefinition = {
  name: 'workspace_read',
  description: '读取工作区文件',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  effects: ['fs.read'],
  risk: 'read',
};

describe('tool contract', () => {
  it('accepts a valid model-safe definition', () => {
    expect(validateToolDefinition(readTool)).toMatchObject({ ok: true });
  });

  it('rejects duplicate names', () => {
    expect(validateToolCatalog([readTool, readTool], config)).toMatchObject({
      ok: false,
      code: 'DUPLICATE_TOOL',
    });
  });

  it('rejects model control fields recursively', () => {
    expect(
      validateToolDefinition({
        ...readTool,
        parameters: {
          ...readTool.parameters,
          properties: {
            ...(readTool.parameters.properties as Record<string, unknown>),
            options: {
              type: 'object',
              properties: { approve: { type: 'boolean' } },
            },
          },
        },
      }),
    ).toMatchObject({ ok: false, code: 'CONTROL_FIELD_EXPOSED' });
  });

  it('rejects unknown effects and risks', () => {
    expect(validateToolDefinition({ ...readTool, effects: ['eval'] })).toMatchObject({
      ok: false,
      code: 'BAD_EFFECT',
    });
    expect(validateToolDefinition({ ...readTool, risk: 'critical' })).toMatchObject({
      ok: false,
      code: 'BAD_RISK',
    });
  });

  it('filters desktop tools when desktop mode is off', () => {
    const desktop: WorkToolDefinition = {
      ...readTool,
      name: 'desktop_invoke',
      effects: ['desktop.write'],
      risk: 'write',
    };
    const r = validateToolCatalog([readTool, desktop], config);
    if (!r.ok) throw new Error(r.error);
    expect(r.exposed.map((item) => item.name)).toEqual(['workspace_read']);
    expect(r.hidden).toContainEqual({ name: 'desktop_invoke', reason: 'DESKTOP_DISABLED' });
  });

  it('filters process and system tools from non-full profiles', () => {
    expect(
      toolVisible(
        { ...readTool, effects: ['process'], risk: 'write' },
        { ...config, sandbox: 'read-only' },
      ),
    ).toBe(false);
    expect(toolVisible({ ...readTool, effects: ['system'], risk: 'destructive' }, config)).toBe(
      false,
    );
  });

  it('emits only OpenAI model fields', () => {
    expect(Object.keys(toOpenAiTool(readTool).function).sort()).toEqual([
      'description',
      'name',
      'parameters',
    ]);
  });
});
