import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import {
  resolveProcessCommand,
  scrubProcessEnvironment,
} from '../electron/work/process/resolver.mjs';

const roots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-process-resolver-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  const pathDir = join(root, 'path');
  const localBin = join(workspace, 'node_modules', '.bin');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(pathDir, { recursive: true });
  mkdirSync(localBin, { recursive: true });
  writeFileSync(join(pathDir, 'tool.EXE'), '');
  writeFileSync(join(pathDir, 'external.CMD'), '');
  writeFileSync(join(localBin, 'npm.cmd'), '');
  return { root, workspace, pathDir, localBin };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('process resolver', () => {
  it('resolves PATH executables with shell disabled', () => {
    const f = fixture();
    const result = resolveProcessCommand({
      command: 'tool',
      args: ['alpha', 'two words'],
      cwd: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      env: {
        PATH: f.pathDir,
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
        SystemRoot: 'C:\\Windows',
        ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      },
      platform: 'win32',
    }) as any;
    expect(result).toMatchObject({
      ok: true,
      kind: 'exe',
      launch: {
        file: join(f.pathDir, 'tool.EXE'),
        args: ['alpha', 'two words'],
        shell: false,
        windowsHide: true,
      },
    }) as any;
  });

  it('prefers workspace node_modules/.bin and uses a controlled ComSpec for .cmd', () => {
    const f = fixture();
    const result = resolveProcessCommand({
      command: 'npm',
      args: ['run', 'test'],
      cwd: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      env: {
        PATH: f.pathDir,
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
        SystemRoot: 'C:\\Windows',
        ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      },
      platform: 'win32',
    }) as any;
    expect(result).toMatchObject({
      ok: true,
      kind: 'comspec',
      launch: {
        file: 'C:\\Windows\\System32\\cmd.exe',
        shell: false,
        windowsHide: true,
      },
    });
    expect(result.resolvedPath.toLowerCase()).toBe(join(f.localBin, 'npm.cmd').toLowerCase());
    expect(result.launch.args.slice(0, 3)).toEqual(['/d', '/c', 'call']);
    expect(result.launch.args[3].toLowerCase()).toContain('npm.cmd');
    expect(result.launch.args.slice(4)).toEqual(['run', 'test']);
  });

  it('rejects untrusted absolute paths and control characters', () => {
    const f = fixture();
    const policy = createPathPolicy({ root: f.workspace });
    expect(
      resolveProcessCommand({
        command: join(f.pathDir, 'tool.EXE'),
        cwd: f.workspace,
        pathPolicy: policy,
        env: { PATH: f.pathDir, ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        platform: 'win32',
      }),
    ).toMatchObject({ ok: false, code: 'ABSOLUTE_COMMAND_REJECTED' });
    expect(
      resolveProcessCommand({
        command: join(f.pathDir, 'tool.EXE'),
        cwd: f.workspace,
        pathPolicy: policy,
        trustedExecutables: [join(f.pathDir, 'tool.EXE')],
        env: { PATH: f.pathDir, ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        platform: 'win32',
      }),
    ).toMatchObject({ ok: true, kind: 'exe' });
    expect(
      resolveProcessCommand({
        command: 'tool\nname',
        cwd: f.workspace,
        pathPolicy: policy,
        env: { PATH: f.pathDir },
        platform: 'win32',
      }),
    ).toMatchObject({ ok: false, code: 'UNSAFE_COMMAND' });
  });

  it('keeps shell metacharacters as argv for direct executables', () => {
    const f = fixture();
    const result = resolveProcessCommand({
      command: 'tool',
      args: ['a&b', '$(not-a-shell)', '>file.txt'],
      cwd: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      env: { PATH: f.pathDir, PATHEXT: '.EXE', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      platform: 'win32',
    }) as any;
    expect(result.launch.args).toEqual(['a&b', '$(not-a-shell)', '>file.txt']);
    expect(result.launch.file).toBe(join(f.pathDir, 'tool.EXE'));
  });

  it('scrubs secrets and rejects a cwd outside the workspace', () => {
    const f = fixture();
    const env = scrubProcessEnvironment({
      PATH: f.pathDir,
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      HOME: 'C:\\Users\\test',
      LANG: 'zh_CN.UTF-8',
      OPENAI_API_KEY: 'sk-secret',
      GITHUB_TOKEN: 'token',
      VAULT_PATH: 'D:\\vault',
      NODE_OPTIONS: '--require evil.js',
    });
    expect(env).toMatchObject({
      PATH: f.pathDir,
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      HOME: 'C:\\Users\\test',
      LANG: 'zh_CN.UTF-8',
    });
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    expect(env).not.toHaveProperty('GITHUB_TOKEN');
    expect(env).not.toHaveProperty('VAULT_PATH');
    expect(env).not.toHaveProperty('NODE_OPTIONS');

    const outside = mkdtempSync(join(tmpdir(), 'mb-process-outside-'));
    roots.push(outside);
    expect(
      resolveProcessCommand({
        command: 'tool',
        cwd: outside,
        pathPolicy: createPathPolicy({ root: f.workspace }),
        env: { PATH: f.pathDir },
        platform: 'win32',
      }),
    ).toMatchObject({ ok: false, code: 'PATH_OUTSIDE_WORKSPACE' });
  });
});
