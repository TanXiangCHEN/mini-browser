import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTurnFileStore } from '../electron/aichat/turn-files.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createPatchTransactionStore } from '../electron/work/patch/transaction.mjs';

const fixtures: Array<{ root: string; state: string }> = [];

function fixture(options: { fs?: typeof nodeFs } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'mb-work-tx-'));
  const root = join(base, 'repo');
  const state = join(base, 'state');
  fixtures.push({ root: base, state });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(state, 'backups'), { recursive: true });
  mkdirSync(join(state, 'journal'), { recursive: true });
  mkdirSync(join(state, 'sandbox'), { recursive: true });
  mkdirSync(join(state, 'quarantine'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.txt'), 'old-a\n');
  writeFileSync(join(root, 'src', 'b.txt'), 'old-b\n');
  writeFileSync(join(root, 'src', 'delete.txt'), 'old-delete\n');
  const turnFiles = createTurnFileStore({
    file: join(state, 'turn-files.json'),
    workspaceRoot: root,
    backupRoot: join(state, 'backups'),
    sandboxRoot: join(state, 'sandbox'),
    quarantineDir: join(state, 'quarantine'),
  });
  const transaction = createPatchTransactionStore({
    root,
    backupRoot: join(state, 'backups'),
    journalRoot: join(state, 'journal'),
    pathPolicy: createPathPolicy({ root }),
    fs: options.fs,
    turnFiles,
    createId: () => 'preview-1',
  });
  return { base, root, state, turnFiles, transaction };
}

const UPDATE_TWO = `--- a/src/a.txt
+++ b/src/a.txt
@@ -1 +1 @@
-old-a
+new-a
--- a/src/b.txt
+++ b/src/b.txt
@@ -1 +1 @@
-old-b
+new-b
`;

const MIXED = `--- a/src/a.txt
+++ b/src/a.txt
@@ -1 +1 @@
-old-a
+new-a
--- /dev/null
+++ b/src/new.txt
@@ -0,0 +1 @@
+created
--- a/src/delete.txt
+++ /dev/null
@@ -1 +0,0 @@
-old-delete
`;

afterEach(() => {
  for (const item of fixtures.splice(0)) rmSync(item.root, { recursive: true, force: true });
});

describe('patch transaction', () => {
  it('commits a prepared multi-file update and records backups and turn files', () => {
    const f = fixture();
    const prepared = f.transaction.prepare({ patch: UPDATE_TWO, runId: 'r1', turnId: 't1' });
    expect(prepared).toMatchObject({ ok: true, id: 'preview-1', preview: { totalFiles: 2 } });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('old-a\n');

    const committed = f.transaction.commit({ previewId: prepared.id!, runId: 'r1' });
    expect(committed).toMatchObject({ ok: true, changed: 2 });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('new-a\n');
    expect(readFileSync(join(f.root, 'src', 'b.txt'), 'utf8')).toBe('new-b\n');
    expect(f.turnFiles.list('t1')).toHaveLength(2);
    expect(f.turnFiles.list('t1').every((item: any) => existsSync(item.backup))).toBe(true);
    const journal = JSON.parse(
      readFileSync(join(f.state, 'journal', 'r1', 'preview-1.json'), 'utf8'),
    );
    expect(journal).toMatchObject({ state: 'applied', runId: 'r1', turnId: 't1' });
  });

  it('detects a changed file before writing any target', () => {
    const f = fixture();
    const prepared = f.transaction.prepare({ patch: UPDATE_TWO, runId: 'r1', turnId: 't1' });
    writeFileSync(join(f.root, 'src', 'a.txt'), 'user-change\n');

    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r1' })).toMatchObject({
      ok: false,
      code: 'FILE_CHANGED',
      path: 'src/a.txt',
    });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('user-change\n');
    expect(readFileSync(join(f.root, 'src', 'b.txt'), 'utf8')).toBe('old-b\n');
    expect(f.turnFiles.list('t1')).toEqual([]);
  });

  it('restores every already-renamed file when a later rename fails', () => {
    let failed = false;
    const fsProxy = new Proxy(nodeFs, {
      get(target, property, receiver) {
        if (property === 'renameSync') {
          return (from: string, to: string) => {
            if (!failed && to.endsWith('b.txt') && String(from).includes('.mbpatch-')) {
              failed = true;
              const error = new Error('injected rename failure');
              (error as NodeJS.ErrnoException).code = 'EIO';
              throw error;
            }
            return target.renameSync(from, to);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const f = fixture({ fs: fsProxy });
    const prepared = f.transaction.prepare({ patch: UPDATE_TWO, runId: 'r1', turnId: 't1' });

    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r1' })).toMatchObject({
      ok: false,
      code: 'WRITE_FAILED',
    });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('old-a\n');
    expect(readFileSync(join(f.root, 'src', 'b.txt'), 'utf8')).toBe('old-b\n');
    expect(f.turnFiles.list('t1')).toEqual([]);
    const journal = JSON.parse(
      readFileSync(join(f.state, 'journal', 'r1', 'preview-1.json'), 'utf8'),
    );
    expect(journal.state).toBe('rolled-back');
  });

  it('rolls an applied run back across add, update and delete operations', () => {
    const f = fixture();
    const prepared = f.transaction.prepare({ patch: MIXED, runId: 'r1', turnId: 't1' });
    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r1' })).toMatchObject({
      ok: true,
      changed: 3,
    });
    expect(readFileSync(join(f.root, 'src', 'new.txt'), 'utf8')).toBe('created\n');
    expect(existsSync(join(f.root, 'src', 'delete.txt'))).toBe(false);

    expect(f.transaction.rollbackRun({ runId: 'r1' })).toMatchObject({
      ok: true,
      restored: expect.arrayContaining(['src/a.txt', 'src/delete.txt']),
      removed: expect.arrayContaining(['src/new.txt']),
    });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('old-a\n');
    expect(readFileSync(join(f.root, 'src', 'delete.txt'), 'utf8')).toBe('old-delete\n');
    expect(existsSync(join(f.root, 'src', 'new.txt'))).toBe(false);
    expect(f.turnFiles.list('t1')).toEqual([]);
  });

  it('rejects a different run and consumes a preview once', () => {
    const f = fixture();
    const prepared = f.transaction.prepare({ patch: UPDATE_TWO, runId: 'r1', turnId: 't1' });
    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r2' })).toMatchObject({
      ok: false,
      code: 'RUN_MISMATCH',
    });
    expect(readFileSync(join(f.root, 'src', 'a.txt'), 'utf8')).toBe('old-a\n');
    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r1' }).ok).toBe(true);
    expect(f.transaction.commit({ previewId: prepared.id!, runId: 'r1' })).toMatchObject({
      ok: false,
      code: 'UNKNOWN_PREVIEW',
    });
  });
});
