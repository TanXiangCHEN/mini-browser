import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { parseMultiFilePatch, preparePatch } from '../electron/work/patch/parser.mjs';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-patch-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.txt'), 'old-a\nold-b\n');
  writeFileSync(join(root, 'src', 'b.txt'), 'old-c\nold-d\n');
  writeFileSync(join(root, 'src', 'delete.txt'), 'old-1\nold-2\n');
  return root;
}

function prepare(root: string, patch: string, limits: Record<string, number> = {}) {
  return preparePatch({
    patch,
    pathPolicy: createPathPolicy({ root }),
    limits,
  });
}

function mustOk<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  if (value.ok !== true) throw new Error('expected ok result');
  return value as Extract<T, { ok: true }>;
}

const MIXED_PATCH = `diff --git a/src/a.txt b/src/a.txt
index 1111111..2222222 100644
--- a/src/a.txt
+++ b/src/a.txt
@@ -1,2 +1,2 @@
 old-a
-old-b
+new-b
diff --git a/src/new.txt b/src/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.txt
@@ -0,0 +1,2 @@
+new-1
+new-2
diff --git a/src/delete.txt b/src/delete.txt
deleted file mode 100644
index 4444444..0000000
--- a/src/delete.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-old-1
-old-2
`;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('multi-file patch parser', () => {
  it('parses and prepares mixed add, update and delete operations without writing', () => {
    const root = fixture();
    const parsed = parseMultiFilePatch(MIXED_PATCH);
    const parsedOk = mustOk(parsed);
    expect(parsed).toMatchObject({ ok: true });
    expect(parsedOk.files.map((file) => [file.operation, file.path])).toEqual([
      ['update', 'src/a.txt'],
      ['add', 'src/new.txt'],
      ['delete', 'src/delete.txt'],
    ]);

    const result = prepare(root, MIXED_PATCH);
    const resultOk = mustOk(result);
    expect(result).toMatchObject({
      ok: true,
      preview: {
        totalFiles: 3,
        totalAdded: 3,
        totalDeleted: 3,
        truncated: false,
      },
    });
    expect(resultOk.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'src/a.txt',
          before: 'old-a\nold-b\n',
          after: 'old-a\nnew-b\n',
        }),
        expect.objectContaining({ path: 'src/new.txt', before: '', after: 'new-1\nnew-2\n' }),
        expect.objectContaining({ path: 'src/delete.txt', before: 'old-1\nold-2\n', after: '' }),
      ]),
    );
    expect(resultOk.files[0].beforeHash).toBe(
      createHash('sha256').update('old-a\nold-b\n').digest('hex'),
    );
    expect(resultOk.files[0].afterHash).toBe(
      createHash('sha256').update('old-a\nnew-b\n').digest('hex'),
    );
  });

  it('limits each file preview while keeping full change counts', () => {
    const root = fixture();
    const removals = Array.from({ length: 25 }, (_, index) => `-line-${index}`).join('\n');
    const additions = Array.from({ length: 25 }, (_, index) => `+next-${index}`).join('\n');
    writeFileSync(
      join(root, 'src', 'many.txt'),
      Array.from({ length: 25 }, (_, index) => `line-${index}`).join('\n') + '\n',
    );
    const patch = `--- a/src/many.txt\n+++ b/src/many.txt\n@@ -1,25 +1,25 @@\n${removals}\n${additions}\n`;

    const result = prepare(root, patch);
    const resultOk = mustOk(result);
    expect(result).toMatchObject({ ok: true });
    expect(resultOk.preview.files[0]).toMatchObject({ added: 25, deleted: 25 });
    expect(resultOk.preview.files[0].changes).toHaveLength(20);
    expect(resultOk.preview.totalAdded).toBe(25);
    expect(resultOk.preview.totalDeleted).toBe(25);
  });

  it('rejects duplicate targets and path escapes before applying anything', () => {
    const root = fixture();
    const duplicate = `--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old-a\n+one\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -2 +2 @@\n-old-b\n+two\n`;
    expect(parseMultiFilePatch(duplicate)).toMatchObject({ ok: false, code: 'DUPLICATE_TARGET' });

    const traversal = `--- /dev/null\n+++ b/../escape.txt\n@@ -0,0 +1 @@\n+x\n`;
    expect(parseMultiFilePatch(traversal)).toMatchObject({ ok: false, code: 'UNSAFE_PATH' });

    const absolute = `--- /dev/null\n+++ b/C:/escape.txt\n@@ -0,0 +1 @@\n+x\n`;
    expect(parseMultiFilePatch(absolute)).toMatchObject({ ok: false, code: 'UNSAFE_PATH' });
  });

  it('rejects symlink targets and protected directories', () => {
    const root = fixture();
    const outside = mkdtempSync(join(tmpdir(), 'mb-work-patch-outside-'));
    roots.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    symlinkSync(outside, join(root, 'escape'), 'junction');

    const symlinkPatch = `--- a/escape/secret.txt\n+++ b/escape/secret.txt\n@@ -1 +1 @@\n-secret\n+changed\n`;
    expect(prepare(root, symlinkPatch)).toMatchObject({ ok: false });

    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'old\n');
    const protectedPatch = `--- a/node_modules/pkg/index.js\n+++ b/node_modules/pkg/index.js\n@@ -1 +1 @@\n-old\n+new\n`;
    expect(prepare(root, protectedPatch)).toMatchObject({ ok: false, code: 'PROTECTED_PATH' });
  });

  it('rejects conflicting hunks and mismatched context', () => {
    const root = fixture();
    const conflict = `--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1,2 +1,2 @@\n old-a\n-old-b\n+new-b\n@@ -2 +2 @@\n-old-b\n+other\n`;
    expect(parseMultiFilePatch(conflict)).toMatchObject({ ok: false, code: 'CONFLICTING_HUNKS' });

    const mismatch = `--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-not-present\n+new\n`;
    expect(prepare(root, mismatch)).toMatchObject({ ok: false, code: 'CONTEXT_MISMATCH' });
  });

  it('enforces file, patch-line and executable limits', () => {
    const root = fixture();
    const tooManyFiles = Array.from({ length: 9 }, (_, index) => {
      return `--- /dev/null\n+++ b/src/new-${index}.txt\n@@ -0,0 +1 @@\n+x\n`;
    }).join('');
    expect(parseMultiFilePatch(tooManyFiles)).toMatchObject({ ok: false, code: 'TOO_MANY_FILES' });

    const tooLong = `--- /dev/null\n+++ b/src/long.txt\n@@ -0,0 +1,1201 @@\n${Array.from(
      { length: 1201 },
      () => '+x',
    ).join('\n')}\n`;
    expect(parseMultiFilePatch(tooLong)).toMatchObject({ ok: false, code: 'PATCH_TOO_LARGE' });

    const executable = `--- /dev/null\n+++ b/tools/run.cmd\n@@ -0,0 +1 @@\n+echo bad\n`;
    expect(prepare(root, executable)).toMatchObject({ ok: false, code: 'EXECUTABLE_REJECTED' });

    const executableMode = `new file mode 100755\n--- /dev/null\n+++ b/tools/run.txt\n@@ -0,0 +1 @@\n+echo bad\n`;
    expect(prepare(root, executableMode)).toMatchObject({
      ok: false,
      code: 'UNSUPPORTED_MODE_CHANGE',
    });
  });
});
