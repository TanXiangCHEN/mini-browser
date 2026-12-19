import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('work P0 gate wiring', () => {
  it('registers the standalone and fast-gate commands', () => {
    const pkg = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['work:p0:check']).toBe('node scripts/check-work-p0.mjs');
    expect(read('scripts/verify-all.mjs')).toContain('work:p0:check');
  });

  it('keeps P0 modules free of Electron, IPC and process execution', () => {
    const files = [
      'electron/work/contracts.mjs',
      'electron/work/tool-contract.mjs',
      'electron/work/path-policy.mjs',
      'electron/work/policy.mjs',
    ];
    for (const file of files) {
      const src = read(file);
      expect(src).not.toMatch(/from\s+["']electron["']|require\(\s*["']electron["']\s*\)/);
      expect(src).not.toMatch(/\bipcMain\s*\./);
      expect(src).not.toMatch(/node:child_process|\bspawn\s*\(|\bexecFile\s*\(/);
    }
  });
});
