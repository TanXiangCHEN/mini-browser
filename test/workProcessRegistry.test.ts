import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createProcessOutputStore } from '../electron/work/process/output-store.mjs';
import { createProcessRegistry } from '../electron/work/process/registry.mjs';

const roots: string[] = [];

class FakeChild extends EventEmitter {
  pid: number;
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = { end: vi.fn(), destroy: vi.fn() };
  kill = vi.fn(() => true);

  constructor(pid: number) {
    super();
    this.pid = pid;
  }
}

function fixture(options: { maxBytes?: number } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'mb-process-registry-'));
  roots.push(base);
  const workspace = join(base, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const output = createProcessOutputStore({
    root: join(base, 'processes'),
    maxBytes: options.maxBytes,
  });
  return { base, workspace, output };
}

function inactiveChild(pid: number) {
  const child = new FakeChild(pid);
  queueMicrotask(() => {
    child.stdout.write('hello stdout');
    child.stderr.write('hello stderr');
    child.stdout.end();
    child.stderr.end();
    child.emit('close', 0, null);
  });
  return child;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('process output store', () => {
  it('reads a bounded byte range without loading the full file', () => {
    const f = fixture();
    f.output.prepare({ runId: 'r1', processId: 'p1' });
    f.output.append({
      runId: 'r1',
      processId: 'p1',
      stream: 'stdout',
      chunk: Buffer.from('0123456789abcdefghij'),
    });
    expect(
      f.output.read({ runId: 'r1', id: 'p1', stream: 'stdout', offset: 5, limit: 5 }),
    ).toMatchObject({
      ok: true,
      offset: 5,
      nextOffset: 10,
      text: '56789',
      hasMore: true,
      totalBytes: 20,
    });
    expect(
      f.output.read({ runId: 'r1', id: 'p1', stream: 'stdout', offset: 10, limit: 20 }),
    ).toMatchObject({
      text: 'abcdefghij',
      hasMore: false,
    });
  });
});

describe('process registry', () => {
  it('spawns with scrubbed env and captures bounded output and previews', async () => {
    const f = fixture({ maxBytes: 8 });
    const spawn = vi.fn((_file: string, _args: string[], _options: Record<string, unknown>) =>
      inactiveChild(100),
    );
    const registry = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn,
      trustedExecutables: [process.execPath],
      env: {
        PATH: 'C:\\Windows\\System32',
        ComSpec: 'C:\\Windows\\System32\\cmd.exe',
        OPENAI_API_KEY: 'sk-secret',
        VAULT_PATH: 'D:\\vault',
      },
      maxOutputBytes: 8,
    });
    const result = (await registry.run({
      runId: 'r1',
      command: process.execPath,
      args: ['-e', 'console.log(1)'],
      cwd: '.',
      timeoutMs: 1000,
    })) as any;
    expect(result).toMatchObject({
      ok: true,
      status: 'exited',
      exitCode: 0,
      stdout: { bytes: 8, truncated: true },
      stderr: { bytes: 8, truncated: true },
    });
    expect(result.previews.stdout).toBe('hello stdout');
    const options = spawn.mock.calls[0]?.[2] as Record<string, any>;
    expect(options).toMatchObject({ shell: false, windowsHide: true, cwd: f.workspace });
    expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(options.env).not.toHaveProperty('VAULT_PATH');
    const output = registry.readOutput({
      runId: 'r1',
      id: result.stdout.outputId,
      offset: 0,
      limit: 8,
    });
    expect(output).toMatchObject({ ok: true, text: 'hello st', hasMore: false });
    expect(
      registry.readOutput({
        runId: 'r1',
        id: result.stderr.outputId,
        offset: 0,
        limit: 8,
      }),
    ).toMatchObject({ ok: true, stream: 'stderr', text: 'hello st' });
  });

  it('enforces per-run concurrency and terminates timed-out process trees', async () => {
    const f = fixture();
    const children: FakeChild[] = [];
    let pid = 200;
    const spawn = vi.fn(() => {
      const child = new FakeChild(++pid);
      children.push(child);
      return child;
    });
    const killTree = vi.fn((child: FakeChild, info: Record<string, unknown>) => {
      child.emit('close', null, info.reason === 'timeout' ? 'TIMEOUT' : 'SIGTERM');
      return true;
    });
    const registry = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn,
      killTree,
      trustedExecutables: [process.execPath],
      env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      maxConcurrent: 2,
    });
    const first = registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 1000 });
    const second = registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 1000 });
    await expect(
      registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 1000 }),
    ).resolves.toMatchObject({ ok: false, code: 'PROCESS_LIMIT' });
    expect(children).toHaveLength(2);

    children[0].emit('close', 0, null);
    children[1].emit('close', 0, null);
    await expect(first).resolves.toMatchObject({ status: 'exited' });
    await expect(second).resolves.toMatchObject({ status: 'exited' });
    const timed = registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 10 });
    await expect(timed).resolves.toMatchObject({ ok: false, status: 'timeout' });
    expect(killTree).toHaveBeenCalledWith(
      expect.any(FakeChild),
      expect.objectContaining({ reason: 'timeout' }),
    );
  });

  it('stops by process id or run scope without crossing run boundaries', async () => {
    const f = fixture();
    const children: FakeChild[] = [];
    const spawn = vi.fn(() => {
      const child = new FakeChild(300 + children.length + 1);
      children.push(child);
      return child;
    });
    const killTree = vi.fn((child: FakeChild) => {
      child.emit('close', null, 'SIGTERM');
      return true;
    });
    const registry = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn,
      killTree,
      trustedExecutables: [process.execPath],
      env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    });
    const first = registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 1000 });
    const second = registry.run({ runId: 'r2', command: process.execPath, timeoutMs: 1000 });
    expect(registry.stopRun('r99')).toMatchObject({ ok: true, stopped: 0 });
    expect(registry.stopRun('r1')).toMatchObject({ ok: true, stopped: 1 });
    await expect(first).resolves.toMatchObject({ ok: false, status: 'stopped' });
    const secondId = String(registry.list('r2')[0].id);
    expect(registry.state(secondId)).toMatchObject({ runId: 'r2', status: 'running' });
    children[1].emit('close', 0, null);
    await expect(second).resolves.toMatchObject({ status: 'exited' });
  });

  it('writes stream files beneath the run-scoped output directory', async () => {
    const f = fixture();
    const registry = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn: vi.fn(() => inactiveChild(401)),
      trustedExecutables: [process.execPath],
      env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    });
    const result = await registry.run({ runId: 'run-safe', command: process.execPath });
    const stdout = join(f.base, 'processes', 'run-safe', result.id + '.stdout.log');
    expect(readFileSync(stdout, 'utf8')).toContain('hello stdout');
  });

  it('routes through the sandbox backend and never falls back to direct spawn', async () => {
    const f = fixture();
    const directSpawn = vi.fn(() => inactiveChild(500));
    const sandboxRun = vi.fn(async (_plan, sink) => {
      sink({ type: 'started', pid: 501, isolated: true });
      sink({ type: 'stdout', text: 'sandbox output' });
      return {
        ok: true,
        pid: 501,
        stop: vi.fn(),
        promise: Promise.resolve({
          ok: true,
          status: 'exited',
          exitCode: 0,
          isolated: true,
        }),
      };
    });
    const registry = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn: directSpawn,
      trustedExecutables: [process.execPath],
      env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      sandboxHost: {
        run: sandboxRun,
        snapshot: () => ({ isolated: true, kind: 'isolated' }),
      },
      sandbox: {
        enabled: true,
        scratchRoot: join(f.base, 'scratch'),
        network: 'off',
      },
    });
    expect(registry.isolationMode()).toBe('isolated');
    const result = await registry.run({
      runId: 'r1',
      command: process.execPath,
      timeoutMs: 1000,
    });
    expect(result).toMatchObject({
      ok: true,
      status: 'exited',
      isolation: 'isolated',
      previews: { stdout: 'sandbox output' },
    });
    expect(sandboxRun).toHaveBeenCalledOnce();
    expect(directSpawn).not.toHaveBeenCalled();

    const unavailable = createProcessRegistry({
      workspaceRoot: f.workspace,
      pathPolicy: createPathPolicy({ root: f.workspace }),
      outputStore: f.output,
      spawn: directSpawn,
      trustedExecutables: [process.execPath],
      env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      sandboxHost: {
        run: async () => ({ ok: false, code: 'HELPER_MISSING', error: 'missing' }),
        snapshot: () => ({ isolated: false, kind: 'guarded' }),
      },
      sandbox: { enabled: true, scratchRoot: join(f.base, 'scratch-2'), network: 'off' },
    });
    await expect(
      unavailable.run({ runId: 'r2', command: process.execPath, timeoutMs: 1000 }),
    ).resolves.toMatchObject({ ok: false, code: 'HELPER_MISSING' });
    expect(directSpawn).not.toHaveBeenCalled();
  });
});
