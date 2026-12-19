import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkspaceIgnore } from '../electron/work/workspace/ignore.mjs';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-ignore-'));
  roots.push(root);
  mkdirSync(join(root, 'src', 'generated'), { recursive: true });
  mkdirSync(join(root, 'cache', 'nested'), { recursive: true });
  mkdirSync(join(root, 'packages', 'app', 'src'), { recursive: true });
  writeFileSync(
    join(root, '.gitignore'),
    [
      '# comment',
      'dist/',
      '*.log',
      '/root-only.txt',
      'src/generated/**',
      '!src/generated/keep.ts',
      'cache/',
      '!node_modules/keep.js',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'packages', 'app', '.gitignore'),
    ['*.tmp', '!important.tmp', ''].join('\n'),
  );
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('workspace ignore matcher', () => {
  it('always excludes built-in dependency and generated directories', () => {
    const ignore = createWorkspaceIgnore({ root: fixture() });
    expect(ignore.match('node_modules/pkg/index.js').ignored).toBe(true);
    expect(ignore.match('node_modules/keep.js').ignored).toBe(true);
    expect(ignore.match('release/app.exe').ignored).toBe(true);
    expect(ignore.match('.git/config').ignored).toBe(true);
  });

  it('supports basename, anchored, directory and double-star rules', () => {
    const ignore = createWorkspaceIgnore({ root: fixture() });
    expect(ignore.match('debug.log').ignored).toBe(true);
    expect(ignore.match('src/path/debug.log').ignored).toBe(true);
    expect(ignore.match('root-only.txt').ignored).toBe(true);
    expect(ignore.match('nested/root-only.txt').ignored).toBe(false);
    expect(ignore.match('cache/nested/file.js').ignored).toBe(true);
    expect(ignore.match('src/generated/code.ts').ignored).toBe(true);
  });

  it('applies ordered negation', () => {
    const ignore = createWorkspaceIgnore({ root: fixture() });
    expect(ignore.match('src/generated/keep.ts').ignored).toBe(false);
  });

  it('inherits nested .gitignore rules and supports negation there', () => {
    const ignore = createWorkspaceIgnore({ root: fixture() });
    expect(ignore.match('packages/app/src/a.tmp').ignored).toBe(true);
    expect(ignore.match('packages/app/src/important.tmp').ignored).toBe(false);
    expect(ignore.match('packages/other/a.tmp').ignored).toBe(false);
  });

  it('rejects paths outside the workspace', () => {
    const ignore = createWorkspaceIgnore({ root: fixture() });
    expect(ignore.match('../secret.txt')).toMatchObject({
      ignored: true,
      reason: 'ESCAPE_REJECTED',
    });
  });
});
