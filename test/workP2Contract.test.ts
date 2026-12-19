import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FLAG_DEFINITIONS } from '../electron/flags/manager.mjs';
import {
  P2_PROCESS_TOOL_DEFS,
  selectP2ToolDefinitions,
} from '../electron/aichat/p2-tool-definitions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('P2 gate wiring', () => {
  it('registers the standalone P2 gate immediately after P1', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['work:p2:check']).toBe('node scripts/check-work-p2.mjs');
    const verify = read('scripts/verify-all.mjs');
    expect(verify.indexOf('work:p1:check')).toBeLessThan(verify.indexOf('work:p2:check'));
    expect(verify.indexOf('work:p2:check')).toBeLessThan(verify.indexOf('assets:check'));
  });

  it('keeps all P2 flags disabled and process schema free of shell/env controls', () => {
    for (const key of [
      'agent.workspaceToolsV2',
      'agent.patchTransactionsV2',
      'agent.processTools',
    ]) {
      expect(FLAG_DEFINITIONS.find((item) => item.key === key)).toMatchObject({
        rollout: 0,
        stage: 'off',
      });
    }
    const serialized = JSON.stringify(P2_PROCESS_TOOL_DEFS);
    expect(serialized).not.toMatch(/"(shell|env|approval|network|executable)"/);
    expect(
      selectP2ToolDefinitions({ flags: {}, workspaceReady: true, groups: ['process'] }),
    ).toEqual([]);
  });

  it('confines child_process to the guarded process backend', () => {
    const files = [
      'electron/work/runtime.mjs',
      'electron/work/tool-registry.mjs',
      'electron/work/patch/transaction.mjs',
      'electron/work/workspace/service.mjs',
    ];
    for (const file of files) {
      expect(read(file)).not.toMatch(/node:child_process|\bspawn\s*\(|\bexecFile\s*\(/);
    }
    const registry = read('electron/work/process/registry.mjs');
    expect(registry).toContain('shell: false');
    expect(registry).toContain('stopRun');
    expect(registry).not.toContain('shell: true');
  });

  it('keeps preload and UI outside the P2 implementation surface', () => {
    const plan = read('docs/superpowers/plans/2026-12-16-codex-like-work-mode-p2.md');
    expect(plan).toContain('Tasks 0-12 are complete');
    expect(read('electron/work/wire.mjs')).not.toMatch(/from\s+["']electron["']/);
    expect(read('electron/work/process/registry.mjs')).not.toMatch(/\bipcMain\s*\./);
    expect(read('vitest.config.mjs')).toContain("'**/test/fixtures/**'");
  });
});
