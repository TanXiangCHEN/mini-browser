import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createWorkspaceService } from '../electron/work/workspace/service.mjs';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-service-'));
  roots.push(root);
  mkdirSync(join(root, 'src', 'nested'), { recursive: true });
  mkdirSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), '# Rules\nrun tests');
  writeFileSync(join(root, '.gitignore'), 'generated/**\n!generated/keep.txt\n');
  mkdirSync(join(root, 'generated'), { recursive: true });
  writeFileSync(join(root, 'generated', 'drop.txt'), 'drop');
  writeFileSync(join(root, 'generated', 'keep.txt'), 'keep needle');
  writeFileSync(join(root, 'src', 'a.mjs'), 'const target = "needle";\nsecond line\n');
  writeFileSync(join(root, 'src', 'nested', 'b.txt'), 'other needle\n');
  writeFileSync(join(root, 'dist', 'bundle.js'), 'needle bundle');
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'needle dependency');
  writeFileSync(join(root, 'assets.bin'), Buffer.from([0, 1, 2, 3]));
  writeFileSync(join(root, 'secret.txt'), 'api_key=sk-supersecret12345');
  return root;
}

function makeService(root: string, limits: Record<string, number> = {}) {
  return createWorkspaceService({
    root,
    pathPolicy: createPathPolicy({ root }),
    ...limits,
  });
}

function mustOk<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  if (!value.ok) throw new Error('expected ok result');
  return value as Extract<T, { ok: true }>;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('workspace service', () => {
  it('builds a stable bounded index and applies ignore rules', () => {
    const service = makeService(fixture());
    const snapshot = service.refresh();
    const paths = mustOk(snapshot).files.map((file) => file.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toContain('src/a.mjs');
    expect(paths).toContain('generated/keep.txt');
    expect(paths).not.toContain('generated/drop.txt');
    expect(paths).not.toContain('dist/bundle.js');
    expect(paths).not.toContain('node_modules/pkg/index.js');
  });

  it('supports glob without returning absolute paths', () => {
    const service = makeService(fixture());
    const result = service.glob({ pattern: 'src/**/*.mjs', maxResults: 20 });
    const ok = mustOk(result);
    expect(ok.paths).toEqual(['src/a.mjs']);
    expect(ok.paths.join('\n')).not.toContain(':\\');
  });

  it('greps text files and returns line and column context', () => {
    const service = makeService(fixture());
    const result = service.grep({ query: 'needle', maxResults: 20 });
    const ok = mustOk(result);
    expect(ok.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'src/a.mjs', line: 1, column: 17 }),
        expect.objectContaining({ path: 'src/nested/b.txt', line: 1, column: 7 }),
        expect.objectContaining({ path: 'generated/keep.txt', line: 1 }),
      ]),
    );
    expect(ok.items.map((item) => item.path)).not.toContain('assets.bin');
    expect(ok.items.map((item) => item.path)).not.toContain('secret.txt');
  });

  it('reads numbered line ranges with continuation', () => {
    const service = makeService(fixture());
    const first = service.readLines({ path: 'src/a.mjs', startLine: 1, maxLines: 1 });
    const firstOk = mustOk(first);
    expect(firstOk).toMatchObject({
      ok: true,
      startLine: 1,
      endLine: 1,
      hasMore: true,
      nextLine: 2,
    });
    expect(firstOk.text).toContain('1 | const target');
    const second = service.readLines({ path: 'src/a.mjs', startLine: 2, maxLines: 1 });
    const secondOk = mustOk(second);
    expect(secondOk.text).toContain('2 | second line');
    expect(secondOk.hasMore).toBe(false);
  });

  it('rejects binary, sensitive and escaped paths', () => {
    const service = makeService(fixture());
    expect(service.readLines({ path: 'assets.bin' })).toMatchObject({
      ok: false,
      code: 'BINARY_FILE',
    });
    expect(service.readLines({ path: 'secret.txt' })).toMatchObject({
      ok: false,
      code: 'SENSITIVE_FILE',
    });
    expect(service.readLines({ path: '../outside.txt' })).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });
  });

  it('does not index or read through a junction escape', () => {
    const root = fixture();
    const outside = mkdtempSync(join(tmpdir(), 'mb-work-service-outside-'));
    roots.push(outside);
    writeFileSync(join(outside, 'outside.txt'), 'outside needle');
    symlinkSync(outside, join(root, 'escape'), 'junction');

    const service = makeService(root);
    const snapshot = mustOk(service.refresh());
    expect(snapshot.files.map((file) => file.path)).not.toContain('escape/outside.txt');
    expect(service.grep({ query: 'outside needle' })).toMatchObject({ ok: true, items: [] });
    expect(service.readLines({ path: 'escape/outside.txt' })).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });
  });

  it('returns truncation flags at configured limits', () => {
    const root = fixture();
    const service = makeService(root, { maxFiles: 6, maxGrepMatches: 1 });
    expect(service.refresh()).toMatchObject({ ok: true, truncated: true });
    const first = service.grep({ query: 'needle', maxResults: 10 });
    expect(first).toMatchObject({
      ok: true,
      truncated: true,
    });
    expect(mustOk(first).items).toHaveLength(1);
  });

  it('reloads changed files after invalidate', () => {
    const root = fixture();
    const service = makeService(root);
    expect(mustOk(service.grep({ query: 'after-invalidate' })).items).toHaveLength(0);
    writeFileSync(join(root, 'src', 'new.mjs'), 'after-invalidate');
    service.invalidate();
    expect(mustOk(service.grep({ query: 'after-invalidate' })).items[0]).toMatchObject({
      path: 'src/new.mjs',
    });
  });

  it('loads AGENTS rules for a target path', () => {
    const service = makeService(fixture());
    expect(service.rulesFor('src/a.mjs')).toMatchObject({
      ok: true,
      blocks: [expect.objectContaining({ path: 'AGENTS.md' })],
    });
  });
});
