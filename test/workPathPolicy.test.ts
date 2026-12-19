import { describe, expect, it } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';

function fakeDeps(
  root: string,
  opts: {
    existing?: string[];
    realpaths?: Record<string, string>;
    protectedRoots?: string[];
  } = {},
) {
  const existing = new Set(
    [root, 'D:\\', ...(opts.existing || [])].map((item) => item.toLowerCase()),
  );
  const realpaths = new Map(
    Object.entries(opts.realpaths || {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    root,
    protectedRoots: opts.protectedRoots || [],
    fs: {
      existsSync(path: string) {
        return existing.has(path.toLowerCase());
      },
      realpathSync(path: string) {
        return realpaths.get(path.toLowerCase()) || path;
      },
    },
  };
}

describe('path policy', () => {
  it('keeps a normal workspace path inside', () => {
    const p = createPathPolicy(fakeDeps('D:\\repo'));
    expect(p.classify('src\\a.ts', 'read')).toMatchObject({
      ok: true,
      scope: 'inside',
      path: 'D:\\repo\\src\\a.ts',
    });
  });

  it('is case-insensitive on Windows', () => {
    const p = createPathPolicy(fakeDeps('D:\\Repo'));
    expect(p.classify('SRC\\A.TS', 'read')).toMatchObject({
      ok: true,
      scope: 'inside',
    });
  });

  it('rejects traversal outside the workspace', () => {
    const p = createPathPolicy(fakeDeps('D:\\repo'));
    expect(p.classify('..\\secret.txt', 'read')).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });
  });

  it('rejects a symlink or junction escape returned by realpath', () => {
    const root = 'D:\\repo';
    const target = 'D:\\repo\\escape\\key.txt';
    const p = createPathPolicy(
      fakeDeps(root, {
        existing: [root, 'D:\\repo\\escape', target, 'D:\\secrets', 'D:\\secrets\\key.txt'],
        realpaths: {
          'D:\\repo\\escape': 'D:\\secrets',
          'D:\\repo\\escape\\key.txt': 'D:\\secrets\\key.txt',
        },
      }),
    );
    expect(p.classify(target, 'read')).toMatchObject({
      ok: false,
      code: 'PATH_OUTSIDE_WORKSPACE',
    });
  });

  it('denies reads from configured protected roots', () => {
    const root = 'D:\\repo';
    const protectedRoot = 'D:\\Users\\demo\\.ssh';
    const target = 'D:\\Users\\demo\\.ssh\\id_rsa';
    const p = createPathPolicy(
      fakeDeps(root, {
        existing: [root, protectedRoot, target],
        protectedRoots: [protectedRoot],
      }),
    );
    expect(p.classify(target, 'read')).toMatchObject({
      ok: true,
      scope: 'protected',
    });
  });

  it('marks .git writes protected but allows .git reads', () => {
    const p = createPathPolicy(fakeDeps('D:\\repo'));
    expect(p.classify('.git\\config', 'write')).toMatchObject({
      ok: true,
      scope: 'protected',
    });
    expect(p.classify('.git\\config', 'read')).toMatchObject({
      ok: true,
      scope: 'inside',
    });
  });

  it('rejects reserved Windows device names and control characters', () => {
    const p = createPathPolicy(fakeDeps('D:\\repo'));
    expect(p.classify('src\\CON.txt', 'read')).toMatchObject({
      ok: false,
      code: 'UNSAFE_PATH_SEGMENT',
    });
    expect(p.classify('src\\bad\u0001name', 'read')).toMatchObject({
      ok: false,
      code: 'UNSAFE_PATH_SEGMENT',
    });
  });

  it('supports mustExist checks without weakening containment', () => {
    const p = createPathPolicy(fakeDeps('D:\\repo'));
    expect(p.canonicalize('src\\missing.ts', { mustExist: true })).toMatchObject({
      ok: false,
      code: 'PATH_NOT_FOUND',
    });
  });
});
