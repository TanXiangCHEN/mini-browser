import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToolDispatcher } from '../electron/aichat/tool-dispatch.mjs';
import { createWorkRuntimeProvider } from '../electron/work/wire.mjs';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';

const roots: string[] = [];

function cleanArgs(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cleanArgs);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (['signal', 'runId'].includes(key)) continue;
    out[key] = cleanArgs(child);
  }
  return out;
}

function makeHarness(root: string) {
  const calls: Array<Record<string, unknown>> = [];
  const record = (name: string, result: unknown) =>
    vi.fn(async (...args: unknown[]) => {
      calls.push({ name, args: cleanArgs(args) });
      return result;
    });
  const deps = {
    workspaceRead: record('workspace_read', { ok: true, path: 'a.ts', text: 'hello' }),
    workspaceSearch: record('workspace_search', { ok: true, items: [] }),
    workspaceList: record('workspace_list', { ok: true, items: [] }),
    memorySearch: record('memory_search', { ok: true, items: [] }),
    memoryGet: record('memory_get', { ok: true, item: null }),
    webSearch: record('web_search', { ok: true, items: [] }),
    webFetch: record('web_fetch', { ok: true, url: 'https://example.com', text: 'page' }),
    applyPatchPrepare: record('apply_patch', { ok: true, pending: true, id: 'p1' }),
    docSave: record('doc_save', { ok: true, name: 'a.md' }),
    automationCall: record('automation_call', { ok: true, status: 'pending' }),
    delegateCall: record('delegate_call', { ok: true, status: 'pending', runId: 'd1' }),
    delegateGate: record('delegate_gate', { ok: true }),
    browserActionGate: record('browser_gate', { ok: true, confirmed: true }),
    runAction: record('run_action', { ok: true, url: 'https://example.com' }),
  };
  const cli = {
    call: vi.fn(async (...args: unknown[]) => {
      calls.push({ name: 'cli', args: cleanArgs(args) });
      return { ok: true, text: 'cli' };
    }),
  };
  const planCalls: string[][] = [];
  const dispatcher = createToolDispatcher({
    deps,
    getTurnId: () => 't1',
    getSignal: () => null,
    getCli: () => cli,
    classifyBrowserRisk: (_name, args) => ({
      needConfirm: String(args.text || '').includes('提交'),
      word: '提交',
    }),
    onPlan: (steps) => planCalls.push(steps),
  });
  return { dispatcher, calls, planCalls };
}

const fixtures = [
  { name: 'plan', call: { name: 'plan', args: { steps: ['一', '二'] } } },
  { name: 'observe', call: { name: 'observe', args: { limit: 20 } } },
  { name: 'navigate', call: { name: 'navigate', args: { url: 'https://example.com' } } },
  { name: 'risky-click', call: { name: 'click', args: { text: '提交订单' } } },
  { name: 'workspace', call: { name: 'workspace_read', args: { path: 'a.ts' } } },
  { name: 'memory', call: { name: 'memory_search', args: { query: 'q' } } },
  { name: 'web', call: { name: 'web_search', args: { query: 'q' } } },
  { name: 'patch', call: { name: 'apply_patch', args: { patch: 'patch' } } },
  { name: 'cli', call: { name: 'cli_run', args: { cmd: 'browser snap 20' } } },
  { name: 'automation', call: { name: 'automation_run', args: { id: 'a1' } } },
  { name: 'delegate', call: { name: 'delegate', args: { action: 'start', goal: 'g' } } },
];

async function runFixture(root: string, fixture: (typeof fixtures)[number], runtimeMode: boolean) {
  const h = makeHarness(root);
  if (!runtimeMode) {
    const result = await h.dispatcher.execute(fixture.call, { turnId: 't1', signal: null });
    return { result, calls: h.calls, planCalls: h.planCalls };
  }
  const normalized = normalizeWorkConfig({
    workspaceRoot: root,
    network: 'on',
  });
  if (!normalized.ok) throw new Error(normalized.error);
  const provider = createWorkRuntimeProvider({
    dir: join(root, 'work-runs'),
    approval: {
      submitAwait: vi.fn(async () => ({ ok: true, confirmed: true })),
      submitPending: vi.fn(() => ({ ok: true, pending: true })),
      cancelRun: vi.fn(() => ({ ok: true, cancelled: 1 })),
    },
  });
  const runtime = provider.createRuntime({
    config: normalized.value,
    dispatcher: h.dispatcher,
  });
  const run = runtime.begin({
    runId: 'r1',
    convId: 'c1',
    turnId: 't1',
    goalPreview: fixture.name,
    config: normalized.value,
  });
  const result = await runtime.executeTool({
    runId: 'r1',
    call: fixture.call,
    context: { turnId: 't1' },
  });
  runtime.finish('r1', { status: 'done' });
  return { result, calls: h.calls, planCalls: h.planCalls, run };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('work runtime representative tool parity', () => {
  for (const fixture of fixtures) {
    it('matches legacy output: ' + fixture.name, async () => {
      const legacyRoot = mkdtempSync(join(tmpdir(), 'mb-work-parity-'));
      const runtimeRoot = mkdtempSync(join(tmpdir(), 'mb-work-parity-'));
      roots.push(legacyRoot, runtimeRoot);
      const legacy = await runFixture(legacyRoot, fixture, false);
      const runtime = await runFixture(runtimeRoot, fixture, true);
      expect(runtime.result).toEqual(legacy.result);
      expect(runtime.calls).toEqual(legacy.calls);
      expect(runtime.planCalls).toEqual(legacy.planCalls);
    });
  }
});
