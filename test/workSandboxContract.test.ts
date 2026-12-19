import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWinHost, validateSandboxPlan } from '../electron/work/sandbox/win-host.mjs';

const roots: string[] = [];

class FakeChild extends EventEmitter {
  pid = 100;
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = { write: vi.fn(), end: vi.fn() };
  kill = vi.fn(() => true);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-sandbox-contract-'));
  roots.push(root);
  const exePath = join(root, 'mbx-sandbox-host.exe');
  writeFileSync(exePath, '');
  return { root, exePath };
}

function childFor(lines: string[], exitCode = 0) {
  const child = new FakeChild();
  queueMicrotask(() => {
    for (const line of lines) child.stdout.write(line + '\n');
    child.stdout.end();
    child.stderr.end();
    child.emit('close', exitCode, null);
  });
  return child;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('sandbox host protocol', () => {
  it('fails closed when the helper is absent and never claims isolation', async () => {
    const missing = join(tmpdir(), 'missing-mbx-sandbox-' + Date.now() + '.exe');
    const host = createWinHost({ exePath: missing });
    await expect(host.probe()).resolves.toMatchObject({ ok: false, code: 'HELPER_MISSING' });
    expect(host.snapshot()).toMatchObject({ isolated: false, kind: 'guarded' });
  });

  it('rejects an incompatible protocol version', async () => {
    const f = fixture();
    const spawn = vi.fn(() =>
      childFor([
        JSON.stringify({
          type: 'probe',
          protocolVersion: 2,
          appContainer: true,
          jobObject: true,
        }),
      ]),
    );
    const host = createWinHost({ exePath: f.exePath, spawn });
    await expect(host.probe()).resolves.toMatchObject({ ok: false, code: 'HANDSHAKE_FAILED' });
    expect(host.snapshot()).toMatchObject({ isolated: false, kind: 'guarded' });
  });

  it('marks isolated only after a valid AppContainer and Job Object handshake', async () => {
    const f = fixture();
    const spawn = vi.fn(() =>
      childFor([
        JSON.stringify({
          type: 'probe',
          protocolVersion: 1,
          appContainer: true,
          jobObject: true,
          networkCapability: true,
        }),
      ]),
    );
    const host = createWinHost({ exePath: f.exePath, spawn });
    expect(host.snapshot()).toMatchObject({ isolated: false, kind: 'guarded' });
    await expect(host.probe()).resolves.toMatchObject({
      ok: true,
      protocolVersion: 1,
      appContainer: true,
      jobObject: true,
      isolated: true,
    });
    expect(host.snapshot()).toMatchObject({ isolated: true, kind: 'isolated' });
  });

  it('runs JSONL protocol events and reports malformed events as handshake failures', async () => {
    const f = fixture();
    const children = [
      childFor([
        JSON.stringify({
          type: 'probe',
          protocolVersion: 1,
          appContainer: true,
          jobObject: true,
          networkCapability: true,
        }),
      ]),
      childFor([
        JSON.stringify({ type: 'handshake', protocolVersion: 1 }),
        JSON.stringify({
          type: 'started',
          pid: 200,
          isolated: true,
          appContainer: true,
          jobObject: true,
        }),
        JSON.stringify({
          type: 'stdout',
          data: Buffer.from('hello').toString('base64'),
        }),
        JSON.stringify({ type: 'exit', exitCode: 0 }),
      ]),
      childFor([JSON.stringify({ type: 'handshake', protocolVersion: 1 }), 'not-json']),
    ];
    const spawn = vi.fn(() => children.shift()!);
    const host = createWinHost({ exePath: f.exePath, spawn });
    await host.probe();
    const events: any[] = [];
    const handle = await host.run(
      {
        cwd: f.root,
        command: f.exePath,
        args: [],
        env: { PATH: 'C:\\Windows' },
        readRoots: [f.root],
        writeRoots: [f.root],
        network: 'off',
        timeoutMs: 1000,
        memoryMb: 128,
        cpuPercent: 25,
        maxOutputBytes: 1024,
      },
      (event: unknown) => events.push(event),
    );
    expect(handle.ok).toBe(true);
    await expect(handle.promise).resolves.toMatchObject({ ok: true, exitCode: 0 });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'started' }),
        expect.objectContaining({ type: 'stdout', text: 'hello' }),
      ]),
    );

    const malformed = await host.run(
      {
        cwd: f.root,
        command: f.exePath,
        args: [],
        env: {},
        readRoots: [f.root],
        writeRoots: [f.root],
        network: 'off',
        timeoutMs: 1000,
        memoryMb: 128,
        cpuPercent: 25,
        maxOutputBytes: 1024,
      },
      () => {},
    );
    expect(malformed.ok).toBe(true);
    await expect(malformed.promise).resolves.toMatchObject({
      ok: false,
      code: 'HANDSHAKE_FAILED',
    });
  });

  it('validates plan roots and network modes before helper launch', () => {
    const f = fixture();
    expect(
      validateSandboxPlan({
        cwd: 'relative',
        command: f.exePath,
        readRoots: [f.root],
        writeRoots: [f.root],
        network: 'off',
      }),
    ).toMatchObject({ ok: false, code: 'BAD_SANDBOX_PLAN' });
    expect(
      validateSandboxPlan({
        cwd: f.root,
        command: f.exePath,
        readRoots: [f.root],
        writeRoots: [f.root],
        network: 'proxy',
      }),
    ).toMatchObject({ ok: false, code: 'BAD_SANDBOX_PLAN' });
  });
});
