import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunStore } from '../electron/work/run-store.mjs';
import type { WorkRun } from '../electron/work/run-store.mjs';
import type { NormalizedWorkConfig } from '../electron/work/contracts.mjs';

const roots: string[] = [];

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-work-runs-'));
  roots.push(dir);
  let clock = 1_800_000_000_000;
  const store = createRunStore({
    dir,
    now: () => ++clock,
  });
  return { dir, store, now: () => ++clock };
}

const config: NormalizedWorkConfig = {
  version: 1,
  workspaceRoot: 'D:\\repo',
  sandbox: 'workspace-write',
  approval: 'on-risk',
  network: 'off',
  desktop: 'off',
  reasoning: 'auto',
};

function mustRun(value: WorkRun | { ok: false; code: string; error: string }): WorkRun {
  if ('ok' in value) throw new Error(value.code + ': ' + value.error);
  return value;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('work run store', () => {
  it('writes atomically and reloads a run', () => {
    const { dir, store } = makeStore();
    const run = mustRun(
      store.createRun({
        runId: 'r1',
        convId: 'c1',
        turnId: 't1',
        goalPreview: '检查页面',
        config,
      }),
    );
    expect(run).toMatchObject({
      version: 1,
      runId: 'r1',
      status: 'running',
      toolCalls: 0,
      approvals: 0,
    });
    const again = createRunStore({ dir });
    expect(again.get('r1')).toMatchObject({
      convId: 'c1',
      goalPreview: '检查页面',
      status: 'running',
    });
    expect(readdirSync(join(dir, 'runs')).some((name) => name.includes('.tmp-'))).toBe(false);
  });

  it('does not overwrite a terminal status', () => {
    const { store } = makeStore();
    store.createRun({ runId: 'r1', convId: 'c1', turnId: 't1', goalPreview: 'x', config });
    store.finish('r1', { status: 'done' });
    store.update('r1', { status: 'running', toolCalls: 5 });
    expect(store.get('r1')).toMatchObject({
      status: 'done',
      toolCalls: 0,
    });
  });

  it('marks stale active runs interrupted on restart', () => {
    const { dir, store } = makeStore();
    store.createRun({ runId: 'r1', convId: 'c1', turnId: 't1', goalPreview: 'x', config });
    const next = createRunStore({ dir });
    expect(next.markInterrupted()).toEqual({ ok: true, count: 1 });
    expect(next.get('r1')).toMatchObject({
      status: 'interrupted',
      errorCode: 'PROCESS_RESTART',
    });
  });

  it('projects events and never persists raw tool text', () => {
    const { dir, store } = makeStore();
    store.createRun({ runId: 'r1', convId: 'c1', turnId: 't1', goalPreview: 'x', config });
    expect(
      store.appendEvent('r1', {
        type: 'tool-end',
        tool: 'workspace_read',
        argHash: 'abc123',
        ok: true,
        code: 'OK',
        chars: 42,
        resultText: 'SECRET TOOL OUTPUT',
        args: { token: 'secret' },
      }),
    ).toMatchObject({ ok: true });
    const raw = readFileSync(join(dir, 'events', 'r1.jsonl'), 'utf8');
    expect(raw).toContain('"tool":"workspace_read"');
    expect(raw).not.toContain('SECRET TOOL OUTPUT');
    expect(raw).not.toContain('secret');
  });

  it('redacts secrets and caps goal preview', () => {
    const { store } = makeStore();
    const run = mustRun(
      store.createRun({
        runId: 'r1',
        convId: 'c1',
        turnId: 't1',
        goalPreview: 'key sk-supersecretvalue ' + 'x'.repeat(400),
        config,
      }),
    );
    expect(run.goalPreview.length).toBeLessThanOrEqual(200);
    expect(run.goalPreview).not.toContain('sk-supersecretvalue');
  });

  it('filters and sorts list results', () => {
    const { store } = makeStore();
    store.createRun({ runId: 'r1', convId: 'c1', turnId: 't1', goalPreview: 'one', config });
    store.createRun({ runId: 'r2', convId: 'c2', turnId: 't2', goalPreview: 'two', config });
    store.finish('r1', { status: 'done' });
    expect(store.list({ convId: 'c2' }).map((item) => item.runId)).toEqual(['r2']);
    expect(store.list({ status: 'done' }).map((item) => item.runId)).toEqual(['r1']);
    expect(store.list({ limit: 1 })[0].runId).toBe('r1');
  });

  it('retains only the newest 100 completed run bodies', () => {
    const { dir, store } = makeStore();
    for (let i = 0; i < 105; i++) {
      const id = 'r' + String(i).padStart(3, '0');
      store.createRun({ runId: id, convId: 'c', turnId: id, goalPreview: id, config });
      store.finish(id, { status: 'done' });
    }
    expect(store.list({ limit: 200 })).toHaveLength(100);
    expect(store.get('r000')).toBeNull();
    expect(existsSync(join(dir, 'runs', 'r000.json'))).toBe(false);
    expect(store.get('r104')).toMatchObject({ runId: 'r104', status: 'done' });
  }, 20000);

  it('skips corrupt files without breaking the store', () => {
    const { dir, store } = makeStore();
    writeFileSync(join(dir, 'runs', 'bad.json'), '{not-json', 'utf8');
    expect(store.get('bad')).toBeNull();
    expect(store.list()).toEqual([]);
  });

  it('rejects unsafe run ids and unknown patches', () => {
    const { store } = makeStore();
    expect(
      store.createRun({
        runId: '../escape',
        convId: 'c',
        turnId: 't',
        goalPreview: 'x',
        config,
      }),
    ).toMatchObject({ ok: false, code: 'BAD_RUN_ID' });

    store.createRun({ runId: 'r1', convId: 'c', turnId: 't', goalPreview: 'x', config });
    expect(store.update('r1', { unexpected: true } as never)).toMatchObject({
      ok: false,
      code: 'BAD_PATCH',
    });
  });
});
