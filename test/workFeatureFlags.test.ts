import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFlagManager, FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';

const roots: string[] = [];

function makeManager() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-flags-'));
  roots.push(dir);
  return createFlagManager({ dir });
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('work feature flags', () => {
  it('defines every work flag with rollout zero and stage off', () => {
    for (const key of [
      'agent.workRuntimeV2',
      'agent.desktopSemanticTools',
      'agent.nativeSandbox',
      'agent.reasoningControls',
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

  it('keeps all work capabilities disabled by default', () => {
    const manager = makeManager();
    expect(manager.isEnabled('agent.workRuntimeV2')).toBe(false);
    expect(manager.isEnabled('agent.desktopSemanticTools')).toBe(false);
    expect(manager.isEnabled('agent.nativeSandbox')).toBe(false);
    expect(manager.isEnabled('agent.reasoningControls')).toBe(false);
    expect(manager.isEnabled('agent.workspaceToolsV2')).toBe(false);
    expect(manager.isEnabled('agent.patchTransactionsV2')).toBe(false);
    expect(manager.isEnabled('agent.processTools')).toBe(false);
  });

  it('still permits explicit local test overrides', () => {
    const manager = makeManager();
    expect(manager.setOverride('agent.workRuntimeV2', true).ok).toBe(true);
    expect(manager.isEnabled('agent.workRuntimeV2')).toBe(true);
  });
});
