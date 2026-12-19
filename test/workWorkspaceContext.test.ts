import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { loadWorkspaceRules } from '../electron/work/workspace/context.mjs';

const roots: string[] = [];

function mustOk<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  if (!value.ok) throw new Error('expected ok result');
  return value as Extract<T, { ok: true }>;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-context-'));
  roots.push(root);
  mkdirSync(join(root, 'apps', 'web', 'src'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), '# Root\nroot rule');
  writeFileSync(join(root, 'apps', 'AGENTS.md'), '# Apps\napps rule');
  writeFileSync(join(root, 'apps', 'web', 'AGENTS.md'), '# Web\nweb rule');
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('workspace AGENTS.md context', () => {
  it('loads root-to-leaf rules for the target path', () => {
    const root = fixture();
    const result = loadWorkspaceRules({
      root,
      targetPath: 'apps/web/src/index.ts',
      pathPolicy: createPathPolicy({ root }),
    });
    const ok = mustOk(result);
    expect(ok.blocks.map((block) => block.path)).toEqual([
      'AGENTS.md',
      'apps/AGENTS.md',
      'apps/web/AGENTS.md',
    ]);
    expect(ok.blocks.map((block) => block.text).join('\n')).toMatch(/Root[\s\S]*Apps[\s\S]*Web/);
  });

  it('caps total context and reports truncation', () => {
    const root = fixture();
    writeFileSync(join(root, 'apps', 'web', 'AGENTS.md'), 'x'.repeat(20_000));
    const result = loadWorkspaceRules({
      root,
      targetPath: 'apps/web',
      pathPolicy: createPathPolicy({ root }),
      maxChars: 500,
    });
    const ok = mustOk(result);
    expect(ok.chars).toBeLessThanOrEqual(500);
    expect(ok.truncated).toBe(true);
  });

  it('skips, rather than executes, sensitive rule blocks', () => {
    const root = fixture();
    writeFileSync(join(root, 'apps', 'AGENTS.md'), 'api_key=sk-supersecret12345');
    const result = loadWorkspaceRules({
      root,
      targetPath: 'apps/web',
      pathPolicy: createPathPolicy({ root }),
    });
    const ok = mustOk(result);
    expect(ok.blocks.map((block) => block.path)).toEqual(['AGENTS.md', 'apps/web/AGENTS.md']);
    expect(ok.rejected).toContainEqual(
      expect.objectContaining({ path: 'apps/AGENTS.md', code: 'SENSITIVE' }),
    );
  });

  it('rejects targets outside the workspace', () => {
    const root = fixture();
    const result = loadWorkspaceRules({
      root,
      targetPath: '..',
      pathPolicy: createPathPolicy({ root }),
    });
    expect(result).toMatchObject({ ok: false, code: 'PATH_OUTSIDE_WORKSPACE' });
  });
});
