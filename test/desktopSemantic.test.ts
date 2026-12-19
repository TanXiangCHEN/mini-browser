import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppProfileRegistry } from '../electron/desktop/app-profiles.mjs';
import { createDesktopSemanticService } from '../electron/desktop/semantic.mjs';
import { createDesktopController } from '../electron/desktop/controller.mjs';
import {
  DESKTOP_EMERGENCY_ACCELERATOR,
  registerDesktopEmergencyStop,
} from '../electron/desktop/emergency-stop.mjs';
import { createSemanticBridge } from '../electron/desktop/runners.mjs';

function fakeController() {
  let version = 1;
  let failInvoke = false;
  const runSemantic = vi.fn(async (task: any) => {
    if (task.op === 'windows') {
      return {
        ok: true,
        windows: [
          { pid: 10, hwnd: 100, className: 'Notepad', name: 'notes.txt' },
          { pid: 20, hwnd: 200, className: 'CabinetWClass', name: 'Downloads' },
          { pid: 30, hwnd: 300, className: 'OtherClass', name: 'Other' },
        ],
      };
    }
    if (task.op === 'snapshot') {
      return {
        ok: true,
        title: 'notes.txt',
        pid: 10,
        hwnd: 100,
        nodes: [
          { index: 1, depth: 0, type: 'Window', name: 'notes.txt', enabled: true },
          { index: 2, depth: 1, type: 'Document', name: 'Edit', enabled: true },
          {
            index: 3,
            depth: 1,
            type: 'Edit',
            name: 'Password',
            enabled: true,
            isPassword: true,
          },
          { index: 4, depth: 1, type: 'Button', name: `Save-${version}`, enabled: true },
        ],
      };
    }
    if (task.op === 'invoke') {
      if (failInvoke) throw new Error('invoke failed');
      version += 1;
      return { ok: true, invoked: task.match.name };
    }
    if (task.op === 'setValue') {
      return { ok: true, readBack: task.value, written: String(task.value).length };
    }
    if (task.op === 'key') return { ok: true, sent: true };
    if (task.op === 'launch') return { ok: true, launched: task.appId };
    if (task.op === 'screenshot') return { ok: true, artifactId: 'shot-1' };
    throw new Error('unknown op');
  });
  return {
    isEnabled: () => true,
    isHalted: () => false,
    runSemantic,
    waitFor: vi.fn(async (id) => ({ ok: true, id, status: 'done' })),
    setFailInvoke(value: boolean) {
      failInvoke = value;
    },
  };
}

async function inspected(service: any, runId = 'r1') {
  const list = await service.listWindows({ runId });
  const windowId = list.windows[0].windowId;
  const inspect = await service.inspect({ runId, windowId, maxNodes: 20 });
  return { list, windowId, inspect };
}

describe('desktop semantic service', () => {
  it('exposes allowlisted apps with opaque per-run refs and no raw hwnd', async () => {
    const controller = fakeController();
    const service = createDesktopSemanticService({ controller });
    const { list, inspect } = await inspected(service);
    expect(list).toMatchObject({ ok: true, count: 2 });
    expect(list.windows).toEqual([
      expect.objectContaining({ appId: 'notepad', title: 'notes.txt' }),
      expect.objectContaining({ appId: 'explorer', title: 'Downloads' }),
    ]);
    expect(JSON.stringify(list)).not.toContain('hwnd');
    expect(inspect).toMatchObject({ ok: true, appId: 'notepad' });
    expect(inspect.nodes[0].ref).toMatch(/^e\d+$/);
    expect(JSON.stringify(inspect)).not.toContain('hwnd');
  });

  it('rejects stale refs and refs from another run', async () => {
    const service = createDesktopSemanticService({ controller: fakeController() });
    const { windowId, inspect } = await inspected(service, 'r1');
    const ref = inspect.nodes[1].ref;
    await expect(
      service.setValue({ runId: 'r1', windowId, ref, value: 'hello' }),
    ).resolves.toMatchObject({ ok: true, verified: true });
    await expect(
      service.setValue({ runId: 'r2', windowId, ref, value: 'hello' }),
    ).resolves.toMatchObject({ ok: false, code: 'STALE_REF' });
    service.releaseRun('r1');
    await expect(
      service.setValue({ runId: 'r1', windowId, ref, value: 'hello' }),
    ).resolves.toMatchObject({ ok: false, code: 'STALE_REF' });
  });

  it('requires handoff for password controls and verifies safe value read-back', async () => {
    const controller = fakeController();
    const service = createDesktopSemanticService({ controller });
    const { windowId, inspect } = await inspected(service);
    const passwordRef = inspect.nodes.find((node: any) => node.sensitive).ref;
    await expect(
      service.setValue({ runId: 'r1', windowId, ref: passwordRef, value: 'secret' }),
    ).resolves.toMatchObject({ ok: false, code: 'HANDOFF_REQUIRED' });
    const editRef = inspect.nodes.find((node: any) => node.type === 'Document').ref;
    await expect(
      service.setValue({ runId: 'r1', windowId, ref: editRef, value: 'hello' }),
    ).resolves.toMatchObject({ ok: true, verified: true, readBack: 'hello' });
  });

  it('verifies invoke by change and hands off after two failures', async () => {
    const controller = fakeController();
    const service = createDesktopSemanticService({ controller });
    const { windowId, inspect } = await inspected(service);
    const buttonRef = inspect.nodes.find((node: any) => node.type === 'Button').ref;
    await expect(service.invoke({ runId: 'r1', windowId, ref: buttonRef })).resolves.toMatchObject({
      ok: true,
      verified: true,
    });
    const refreshed = await service.inspect({ runId: 'r1', windowId, maxNodes: 20 });
    const refreshedButtonRef = (refreshed as any).nodes.find(
      (node: any) => node.type === 'Button',
    ).ref;
    controller.setFailInvoke(true);
    await expect(
      service.invoke({ runId: 'r1', windowId, ref: refreshedButtonRef }),
    ).resolves.toMatchObject({
      ok: false,
      verified: false,
    });
    await expect(
      service.invoke({ runId: 'r1', windowId, ref: refreshedButtonRef }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'HANDOFF_REQUIRED',
    });
  });

  it('fails closed when desktop permission is disabled or halted', async () => {
    const controller: any = fakeController();
    controller.isEnabled = () => false;
    const service = createDesktopSemanticService({ controller });
    await expect(service.listWindows({ runId: 'r1' })).resolves.toMatchObject({
      ok: false,
      code: 'DESKTOP_DISABLED',
    });
    controller.isEnabled = () => true;
    controller.isHalted = () => true;
    await expect(service.listWindows({ runId: 'r1' })).resolves.toMatchObject({
      ok: false,
      code: 'HANDOFF_REQUIRED',
    });
  });
});

describe('desktop semantic controller and emergency stop', () => {
  it('serializes semantic work and aborts it through the existing desktop stop', async () => {
    let observedSignal: AbortSignal | null = null;
    const bridge = {
      run: vi.fn(
        (_task, { signal }) =>
          new Promise((_resolve, reject) => {
            observedSignal = signal;
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
      ),
      stopAll: vi.fn(),
    };
    const dir = mkdtempSync(join(tmpdir(), 'mb-semantic-controller-'));
    const controller = createDesktopController({
      dir,
      requireConfirm: true,
    });
    controller.registerSemanticBridge(bridge);
    controller.setEnabled(true);
    const running = controller.runSemantic({ op: 'snapshot', actor: 'agent' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(controller.snapshot().semanticActive).toBe(1);
    controller.stop('global emergency stop');
    await expect(running).rejects.toThrow('aborted');
    expect((observedSignal as AbortSignal | null)?.aborted).toBe(true);
    expect(bridge.stopAll).toHaveBeenCalledWith('global emergency stop');
    rmSync(dir, { recursive: true, force: true });
  });

  it('registers the trusted global shortcut and disposes it on quit', () => {
    let callback: (() => void) | null = null;
    const globalShortcut = {
      register: vi.fn((_accelerator, fn) => {
        callback = fn;
        return true;
      }),
      unregister: vi.fn(),
    };
    const onStop = vi.fn();
    const registration = registerDesktopEmergencyStop({ globalShortcut, onStop });
    expect(registration).toMatchObject({ ok: true, accelerator: DESKTOP_EMERGENCY_ACCELERATOR });
    (callback as (() => void) | null)?.();
    expect(onStop).toHaveBeenCalledWith('global emergency stop');
    registration.dispose();
    expect(globalShortcut.unregister).toHaveBeenCalledWith(DESKTOP_EMERGENCY_ACCELERATOR);
  });

  it('maps semantic operations to the persistent UIA bridge and trusted launcher', async () => {
    const uia = {
      windows: vi.fn(async () => ({ windows: [], count: 0 })),
      snapshot: vi.fn(async () => ({ title: 'x', nodes: [] })),
      invoke: vi.fn(async () => ({ invoked: 'go' })),
      setValue: vi.fn(async () => ({ readBack: 'ok' })),
      key: vi.fn(async () => ({ sent: true })),
      close: vi.fn(async () => {}),
    };
    const child = { unref: vi.fn() };
    const spawn = vi.fn(() => child);
    const bridge = createSemanticBridge({ uiaFactory: () => uia, spawn });
    await expect(bridge.run({ op: 'windows' })).resolves.toMatchObject({ ok: true, count: 0 });
    await expect(
      bridge.run({
        op: 'setValue',
        window: { className: 'Notepad' },
        match: { name: 'Edit' },
        value: 'ok',
      }),
    ).resolves.toMatchObject({ ok: true, readBack: 'ok' });
    await expect(bridge.run({ op: 'launch', appId: 'notepad' })).resolves.toMatchObject({
      ok: true,
      launched: true,
    });
    expect(spawn).toHaveBeenCalledWith(
      'notepad.exe',
      [],
      expect.objectContaining({ shell: false, detached: true }),
    );
    await bridge.stopAll();
    expect(uia.close).toHaveBeenCalled();
  });
});
