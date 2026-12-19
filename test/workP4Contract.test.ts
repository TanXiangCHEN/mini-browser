import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';
import { P4_TOOL_DEFS, selectP4ToolDefinitions } from '../electron/aichat/p4-tool-definitions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('P4 gate wiring', () => {
  it('registers the gate and keeps the flag off', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['work:p4:check']).toBe('node scripts/check-work-p4.mjs');
    expect(read('scripts/verify-all.mjs').indexOf('work:p3:check')).toBeLessThan(
      read('scripts/verify-all.mjs').indexOf('work:p4:check'),
    );
    expect(
      FLAG_DEFINITIONS.find((item) => item.key === 'agent.desktopSemanticTools'),
    ).toMatchObject({
      rollout: 0,
      stage: 'off',
    });
  });

  it('mounts only read tools until desktop write is explicitly allowed', () => {
    expect(selectP4ToolDefinitions({ enabled: false, desktop: 'write-approved' })).toEqual([]);
    expect(selectP4ToolDefinitions({ enabled: true, desktop: 'read' })).toHaveLength(4);
    expect(selectP4ToolDefinitions({ enabled: true, desktop: 'write-approved' })).toEqual(
      P4_TOOL_DEFS,
    );
  });
});
