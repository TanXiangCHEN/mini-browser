import { describe, expect, it, vi } from 'vitest';
import { createCliGate } from '../electron/cli/gate.mjs';
import { createWorkApproval } from '../electron/work/approval.mjs';

function task(runId: string, origin: string) {
  return {
    app: 'test',
    cmd: 'write',
    cmdText: 'write ' + runId,
    label: 'write ' + runId,
    mutating: true,
    source: 'test',
    capability: 'write-user',
    level: 'write-user',
    origin,
    runId,
    turnId: 't-' + runId,
    argv: [runId],
  };
}

function makeGate(run = vi.fn(async () => ({ ok: true, text: 'done' }))) {
  const events: unknown[] = [];
  const gate = createCliGate({
    run,
    onEvent: (event: unknown) => events.push(event),
    multiQueue: true,
    strictMismatch: true,
    maxPending: 8,
  });
  return { gate, run, events };
}

describe('run-scoped approval', () => {
  it('cancels only the stopped run and leaves another run pending', () => {
    const { gate } = makeGate();
    const first = gate.submit(task('r1', 'a'));
    const second = gate.submit(task('r2', 'b'));
    expect(first).toMatchObject({ ok: true, pending: true });
    expect(second).toMatchObject({ ok: true, pending: true });

    expect(gate.cancelRun('r1', 'user stop')).toMatchObject({
      ok: true,
      runId: 'r1',
      cancelled: 1,
    });
    const firstId = String(first.id);
    const secondId = String(second.id);
    expect(gate.result(firstId)).toMatchObject({ code: 'ABORTED', runId: 'r1' });
    expect(gate.result(secondId)).toMatchObject({ state: 'pending' });
    gate.reject({ id: secondId, reason: 'cleanup' });
  });

  it('waits for the existing trusted-UI confirmation before execution', async () => {
    const { gate, run } = makeGate();
    const approval = createWorkApproval({ cliGate: gate });
    const pending = approval.submitAwait(task('r1', 'a'));
    const id = (gate.state() as { pending: { id: string } }).pending.id;
    expect(run).not.toHaveBeenCalled();

    gate.confirm({ id, approve: true, origin: 'ui' });
    await expect(pending).resolves.toMatchObject({
      ok: true,
      id,
      runId: 'r1',
      text: 'done',
    });
    expect(run).toHaveBeenCalledOnce();
  });

  it('returns pending without fabricating approval', async () => {
    const { gate, run } = makeGate();
    const approval = createWorkApproval({ cliGate: gate });
    const result = approval.submitPending(task('r1', 'a'));
    expect(result).toMatchObject({ ok: true, pending: true, runId: 'r1' });
    expect(run).not.toHaveBeenCalled();
    approval.cancelRun('r1', 'user stop');
    expect(run).not.toHaveBeenCalled();
  });

  it('projects terminal results without exposing approval tokens', async () => {
    const { gate } = makeGate();
    const approval = createWorkApproval({ cliGate: gate });
    const pending = approval.submitAwait(task('r1', 'a'));
    const id = (gate.state() as { pending: { id: string } }).pending.id;
    gate.confirm({ id, approve: true, origin: 'ui' });
    const result = await pending;
    expect(result).not.toHaveProperty('token');
    expect(JSON.stringify(result)).not.toContain('approval-secret');
  });
});
