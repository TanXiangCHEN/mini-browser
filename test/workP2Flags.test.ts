import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFlagManager, FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';

const roots: string[] = [];

function manager() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-p2-flags-'));
  roots.push(dir);
  return createFlagManager({ dir });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('P2 feature flags', () => {
  it('defines all P2 capabilities as rollout-zero off switches', () => {
    for (const key of [
      'agent.workspaceToolsV2',
      'agent.patchTransactionsV2',
      'agent.processTools',
    ]) {
      expect(FLAG_DEFINITIONS.find((item) => item.key === key)).toMatchObject({
        rollout: 0,
        stage: 'off',
        group: 'AI',
      });
    }
  });

  it('keeps P2 disabled by default', () => {
    const flags = manager();
    expect(flags.isEnabled('agent.workspaceToolsV2')).toBe(false);
    expect(flags.isEnabled('agent.patchTransactionsV2')).toBe(false);
    expect(flags.isEnabled('agent.processTools')).toBe(false);
  });
});
