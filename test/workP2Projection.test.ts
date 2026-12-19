import { describe, expect, it } from 'vitest';
import { compactToolResult } from '../electron/aichat/session.mjs';
import { projectP2ToolResult, projectP2TraceArguments } from '../electron/work/p2-projections.mjs';

describe('P2 result projection', () => {
  it('projects workspace search and line reads with hard caps', () => {
    const glob = projectP2ToolResult('workspace_glob', {
      ok: true,
      paths: Array.from({ length: 250 }, (_, index) => 'src/' + index + '.js'),
      total: 250,
      truncated: true,
      absoluteRoot: 'D:\\secret-root',
    }) as any;
    expect(glob).toMatchObject({ ok: true, total: 250, truncated: true });
    expect(glob.paths).toHaveLength(200);
    expect(glob).not.toHaveProperty('absoluteRoot');

    const grep = projectP2ToolResult('workspace_grep', {
      ok: true,
      total: 130,
      truncated: true,
      items: Array.from({ length: 130 }, (_, index) => ({
        path: 'src/a.js',
        line: index + 1,
        column: 1,
        snippet: 'needle',
        why: 'literal',
        before: ['before'],
        after: ['after'],
        absolute: 'C:\\secret',
      })),
      rawFileBody: 'FULL BODY',
    }) as any;
    expect(grep.items).toHaveLength(120);
    expect(grep.items[0]).toEqual({
      path: 'src/a.js',
      line: 1,
      column: 1,
      snippet: 'needle',
      why: 'literal',
      before: ['before'],
      after: ['after'],
    });
    expect(grep).not.toHaveProperty('rawFileBody');

    const read = projectP2ToolResult('workspace_read_lines', {
      ok: true,
      path: 'src/a.js',
      startLine: 1,
      endLine: 400,
      text: 'x'.repeat(30_000),
      chars: 30_000,
      hasMore: true,
      nextLine: 401,
      before: 'FULL BODY SENTINEL',
    }) as any;
    expect(read.text).toHaveLength(24_000);
    expect(read).not.toHaveProperty('before');
  });

  it('projects patch, process and verification metadata without raw arguments', () => {
    expect(
      projectP2ToolResult('workspace_apply_patch', {
        ok: true,
        previewId: 'pv1',
        changed: 2,
        files: [
          { path: 'a.js', operation: 'update', added: 2, deleted: 1, before: 'FULL BODY' },
          { path: 'b.js', operation: 'add', added: 1, deleted: 0 },
        ],
        patch: 'SECRET PATCH BODY',
      }),
    ).toEqual({
      ok: true,
      id: 'pv1',
      changed: 2,
      additions: 3,
      deletions: 1,
      files: [
        { path: 'a.js', operation: 'update', added: 2, deleted: 1 },
        { path: 'b.js', operation: 'add', added: 1, deleted: 0 },
      ],
    });

    const process = projectP2ToolResult('process_run', {
      ok: false,
      id: 'p1',
      status: 'failed',
      exitCode: 2,
      code: 'PROCESS_FAILED',
      durationMs: 100,
      previews: { stdout: 'out', stderr: 'err' },
      stdout: { outputId: 'p1', bytes: 3, truncated: false, internalPath: 'C:\\secret' },
      stderr: { outputId: 'p1', bytes: 3, truncated: true },
      env: { OPENAI_API_KEY: 'sk-secret' },
      shell: 'bash -lc evil',
    });
    expect(process).toMatchObject({
      ok: false,
      id: 'p1',
      status: 'failed',
      exitCode: 2,
      code: 'PROCESS_FAILED',
      durationMs: 100,
      stdout: { outputId: 'p1', bytes: 3, truncated: false },
      stderr: { outputId: 'p1', bytes: 3, truncated: true },
    });
    expect(process).not.toHaveProperty('env');
    expect(process).not.toHaveProperty('shell');

    const verify = projectP2ToolResult('verification_run', {
      ok: true,
      id: 'v1',
      status: 'passed',
      source: 'package',
      durationMs: 80,
      commands: Array.from({ length: 9 }, (_, index) => ({
        label: 'npm run test-' + index,
        exitCode: 0,
        outputId: 'p' + index,
        durationMs: 10,
        env: 'SECRET_ENV',
      })),
      rawOutput: 'RAW OUTPUT SENTINEL',
    }) as any;
    expect(verify.commands).toHaveLength(8);
    expect(verify.commands[0]).toEqual({
      label: 'npm run test-0',
      exitCode: 0,
      outputId: 'p0',
      durationMs: 10,
    });
    expect(verify).not.toHaveProperty('rawOutput');
  });

  it('keeps trace arguments to bounded metadata', () => {
    const patch = projectP2TraceArguments('workspace_apply_patch', {
      patch: 'diff --git a/a b/a\n+SECRET FULL FILE BODY',
    });
    expect(patch).toEqual({ tool: 'workspace_apply_patch', patchChars: expect.any(Number) });
    expect(JSON.stringify(patch)).not.toContain('SECRET');

    const process = projectP2TraceArguments('process_run', {
      command: 'node',
      args: ['-e', 'shell && secret'],
      cwd: '.',
      timeoutMs: 1000,
      env: { TOKEN: 'SECRET' },
    });
    expect(process).toEqual({
      tool: 'process_run',
      command: 'node',
      argCount: 2,
      cwd: '.',
      timeoutMs: 1000,
    });
    expect(JSON.stringify(process)).not.toContain('shell && secret');
    expect(JSON.stringify(process)).not.toContain('SECRET');
  });

  it('integrates P2 projection and dynamic caps into compactToolResult', () => {
    const compact = compactToolResult(
      {
        ok: true,
        items: Array.from({ length: 130 }, (_, index) => ({
          path: 'a.js',
          line: index + 1,
          column: 1,
          snippet: 'needle',
          why: 'literal',
          hidden: 'FULL BODY',
        })),
        total: 130,
        truncated: true,
      },
      'workspace_grep',
    );
    const parsed = JSON.parse(compact);
    expect(parsed.items).toHaveLength(120);
    expect(compact).not.toContain('FULL BODY');
    expect(compact.length).toBeGreaterThan(4_000);
  });
});
