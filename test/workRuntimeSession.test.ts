import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiChatSession } from '../electron/aichat/session.mjs';

const roots: string[] = [];

function sse(events: Array<Record<string, unknown>>): string {
  return (
    events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n'
  );
}

function toolThenDone(): string[] {
  return [
    sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-1',
                  type: 'function',
                  function: {
                    name: 'workspace_read',
                    arguments: JSON.stringify({ path: 'a.ts' }),
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ]),
    sse([
      { choices: [{ delta: { content: '完成' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]),
  ];
}

function makeSession(flag: boolean, extraDeps: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mb-runtime-session-'));
  roots.push(root);
  const events: Array<Record<string, unknown>> = [];
  const workspaceRead = vi.fn(async ({ path }: { path: string }) => ({
    ok: true,
    path,
    text: 'hello',
  }));
  const runtime = {
    begin: vi.fn(({ runId, config }) => ({ runId, config, status: 'running' })),
    executeTool: vi.fn(async ({ call }) => workspaceRead(call.args)),
    finish: vi.fn(() => ({ ok: true })),
    stop: vi.fn(() => ({ ok: true, status: 'stopped' })),
    pause: vi.fn(() => ({ ok: true, status: 'paused' })),
    resume: vi.fn(() => ({ ok: true, status: 'running' })),
  };
  const workRuntimeFactory = vi.fn(() => runtime);
  const session = createAiChatSession({
    convId: 'c1',
    initialTurns: [],
    config: () => ({
      endpoint: 'https://x.test/v1',
      model: 'm',
      apiKey: 'k',
      chain: [
        {
          endpoint: 'https://x.test/v1',
          model: 'm',
          apiKey: 'k',
          label: 'test',
        },
      ],
      cliAnything: true,
      webSearchEnabled: false,
    }),
    agentEnabled: () => false,
    runAction: vi.fn(),
    workspaceInfo: () => ({ workspace: root }),
    workspaceRead,
    workspaceSearch: vi.fn(),
    workspaceList: vi.fn(),
    workRuntimeEnabled: () => flag,
    workRuntimeFactory,
    workScratchRoot: () => root,
    ...extraDeps,
    onEvent: (event: Record<string, unknown>) => events.push(event),
  });
  session.setWorkEnabled(true);
  return { root, session, events, workspaceRead, runtime, workRuntimeFactory };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('work runtime session integration', () => {
  it('keeps the legacy dispatcher path when the flag is off', async () => {
    const responses = toolThenDone();
    const fetchMock = vi.fn(async () => {
      const body = responses.shift();
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(false);

    await expect(h.session.send({ text: '读文件' })).resolves.toMatchObject({ ok: true });
    expect(h.workRuntimeFactory).not.toHaveBeenCalled();
    expect(h.workspaceRead).toHaveBeenCalledOnce();
    expect(h.runtime.executeTool).not.toHaveBeenCalled();
  });

  it('uses the runtime when the flag is on and finishes the run', async () => {
    const responses = toolThenDone();
    const fetchMock = vi.fn(async () => {
      const body = responses.shift();
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(true);

    await expect(h.session.send({ text: '读文件' })).resolves.toMatchObject({ ok: true });
    expect(h.workRuntimeFactory).toHaveBeenCalledOnce();
    expect(h.runtime.begin).toHaveBeenCalledOnce();
    expect(h.runtime.executeTool).toHaveBeenCalledOnce();
    expect(h.runtime.finish).toHaveBeenCalledWith(expect.stringContaining('run-'), {
      status: 'done',
    });
    expect(h.session.state()).toMatchObject({
      workRuntime: false,
      workRunId: expect.stringContaining('run-'),
    });
  });

  it('keeps the user-visible event sequence identical', async () => {
    const responses = [...toolThenDone(), ...toolThenDone()];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = responses.shift();
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );
    const legacy = makeSession(false);
    const runtime = makeSession(true);
    await legacy.session.send({ text: '读文件' });
    await runtime.session.send({ text: '读文件' });
    const normalize = (events: Array<Record<string, unknown>>) =>
      events.map((event) => {
        const copy = { ...event };
        delete copy.ms;
        delete copy.turnId;
        return copy;
      });
    expect(normalize(runtime.events)).toEqual(normalize(legacy.events));
  });

  it('mounts only P2 tool groups whose rollout flag is on', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          sse([
            { choices: [{ delta: { content: '完成' } }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(true, {
      workFeatureEnabled: (key: string) => key === 'agent.workspaceToolsV2',
    });
    await h.session.send({ text: '探索项目' });
    const init = fetchMock.mock.calls[0]?.[1];
    if (!init?.body) throw new Error('missing request body');
    const body = JSON.parse(String(init.body)) as {
      tools: Array<{ function: { name: string } }>;
    };
    const names = body.tools.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'workspace_glob',
        'workspace_grep',
        'workspace_read_lines',
        'workspace_tree',
      ]),
    );
    expect(names).not.toContain('workspace_apply_patch');
    expect(names).not.toContain('process_run');
  });

  it('mounts patch approval schema without exposing unfinished process tools', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          sse([
            { choices: [{ delta: { content: 'ready' } }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(true, {
      workFeatureEnabled: (key: string) =>
        key === 'agent.workspaceToolsV2' || key === 'agent.patchTransactionsV2',
    });
    await h.session.send({ text: 'apply patch' });
    const init = fetchMock.mock.calls[0]?.[1];
    if (!init?.body) throw new Error('missing request body');
    const body = JSON.parse(String(init.body)) as {
      tools: Array<{ function: { name: string } }>;
    };
    const names = body.tools.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'workspace_glob',
        'workspace_grep',
        'workspace_read_lines',
        'workspace_tree',
        'workspace_apply_patch',
      ]),
    );
    expect(names).not.toContain('verification_run');
    expect(names).not.toContain('process_run');
  });

  it('mounts the process group only when agent.processTools is enabled', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          sse([
            { choices: [{ delta: { content: 'ready' } }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(true, {
      workFeatureEnabled: (key: string) => key === 'agent.processTools',
    });
    await h.session.send({ text: 'verify' });
    const init = fetchMock.mock.calls[0]?.[1];
    if (!init?.body) throw new Error('missing request body');
    const body = JSON.parse(String(init.body)) as {
      tools: Array<{ function: { name: string } }>;
    };
    const names = body.tools.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining(['verification_run', 'process_run', 'process_output', 'process_stop']),
    );
    expect(names).not.toContain('workspace_glob');
    expect(names).not.toContain('workspace_apply_patch');
  });

  it('mounts semantic desktop tools only when P4 flag and desktop permission are on', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          sse([
            { choices: [{ delta: { content: 'ready' } }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const h = makeSession(true, {
      desktopEnabled: () => true,
      workFeatureEnabled: (key: string) => key === 'agent.desktopSemanticTools',
    });
    await h.session.send({ text: 'desktop' });
    const init = fetchMock.mock.calls[0]?.[1];
    if (!init?.body) throw new Error('missing request body');
    const body = JSON.parse(String(init.body)) as {
      tools: Array<{ function: { name: string } }>;
    };
    const names = body.tools.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'desktop_list_windows',
        'desktop_inspect',
        'desktop_screenshot',
        'desktop_result',
        'desktop_invoke',
        'desktop_set_value',
        'desktop_key',
        'desktop_launch',
      ]),
    );
    expect(h.runtime.begin).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ desktop: 'write-approved' }) }),
    );
  });

  it('accepts an explicit runId and workConfig from the work control plane', async () => {
    const responses = toolThenDone();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(responses.shift(), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      ),
    );
    const h = makeSession(true);
    await expect(
      h.session.send({
        text: '修复失败测试',
        runId: 'run-fixed-1',
        workConfig: {
          workspaceRoot: h.root,
          sandbox: 'read-only',
          approval: 'always',
          network: 'allowlist',
          desktop: 'off',
          reasoning: 'deep',
        },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(h.runtime.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run-fixed-1',
        config: expect.objectContaining({
          workspaceRoot: h.root,
          sandbox: 'read-only',
          approval: 'always',
          network: 'allowlist',
          desktop: 'off',
          reasoning: 'deep',
        }),
      }),
    );
    expect(h.runtime.finish).toHaveBeenCalledWith('run-fixed-1', { status: 'done' });
    expect(h.session.state()).toMatchObject({ workRunId: 'run-fixed-1', workRuntime: false });
  });

  it('resolves workspaceRoot from the real workspaceInfo().workspace.path object shape', async () => {
    const responses = toolThenDone();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(responses.shift(), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      ),
    );
    const dir = mkdtempSync(join(tmpdir(), 'mb-runtime-ws-'));
    roots.push(dir);
    const h = makeSession(true, { workspaceInfo: () => ({ workspace: { path: dir } }) });
    await expect(h.session.send({ text: '读文件' })).resolves.toMatchObject({ ok: true });
    expect(h.runtime.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ workspaceRoot: dir }),
      }),
    );
  });
});
