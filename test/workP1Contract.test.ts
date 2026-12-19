import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('work P1 gate wiring', () => {
  it('registers the standalone and fast-gate commands', () => {
    const pkg = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['work:p1:check']).toBe('node scripts/check-work-p1.mjs');
    expect(read('scripts/verify-all.mjs')).toContain('work:p1:check');
  });

  it('wires the runtime lazily behind the feature flag', () => {
    expect(read('electron/aichat/session.mjs')).toContain('workRuntimeEnabled');
    expect(read('electron/aichat/session.mjs')).toContain('executeTool');
    expect(read('electron/aichat/wire.mjs')).toContain('agent.workRuntimeV2');
    expect(read('electron/main.mjs')).toContain('isFeatureEnabled:');
  });

  it('keeps preload and renderer surfaces outside P1 changes', () => {
    const session = read('electron/aichat/session.mjs');
    const wire = read('electron/aichat/wire.mjs');
    expect(session).not.toContain('ipcMain.handle');
    expect(wire).not.toContain('work:p1');
    expect(read('electron/work/tool-registry.mjs')).not.toMatch(
      /from\s+["']electron["']|ipcMain\s*\./,
    );
    expect(read('electron/work/runtime.mjs')).not.toMatch(/from\s+["']electron["']|ipcMain\s*\./);
  });
});
