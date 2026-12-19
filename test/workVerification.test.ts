import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeWorkConfig } from '../electron/work/contracts.mjs';
import { createRunStore } from '../electron/work/run-store.mjs';
import { recordVerification, selectVerificationPlan } from '../electron/work/verification.mjs';

const roots: string[] = [];

function runFixture() {
  const root = mkdtempSync(join(tmpdir(), 'mb-work-verification-'));
  roots.push(root);
  const store = createRunStore({ dir: join(root, 'runs') });
  const config = normalizeWorkConfig({ workspaceRoot: root });
  if (!config.ok) throw new Error(config.error);
  store.createRun({ runId: 'r1', convId: 'c1', turnId: 't1', config: config.value });
  return { root, store, config: config.value };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('verification selection', () => {
  it('uses explicit run argv before structured AGENTS and package scripts', () => {
    const result = selectVerificationPlan({
      explicit: [{ command: 'node', args: ['scripts/check.mjs'], label: 'explicit check' }],
      agentsText: '<!-- omnibox-verification [{"command":"npm","args":["run","test"]}] -->',
      packageJson: { scripts: { typecheck: 'tsc', test: 'vitest', lint: 'eslint' } },
    });
    expect(result).toMatchObject({
      ok: true,
      source: 'run',
      commands: [{ command: 'node', args: ['scripts/check.mjs'], label: 'explicit check' }],
    });
  });

  it('loads valid structured metadata from AGENTS blocks', () => {
    const result = selectVerificationPlan({
      agents: [
        {
          path: 'AGENTS.md',
          text: `# Rules
<!-- omnibox-verification
[
  { "command": "npm", "args": ["run", "typecheck"] },
  { "command": "npm", "args": ["run", "test"], "label": "unit" }
]
-->
Run tests in your terminal.`,
        },
      ],
      packageJson: { scripts: { typecheck: 'tsc' } },
    });
    expect(result).toMatchObject({ ok: true, source: 'agents' });
    expect(result.commands.map((item: any) => item.label)).toEqual(['npm run typecheck', 'unit']);
  });

  it('ignores malformed metadata with a notice and falls back to package scripts', () => {
    const result = selectVerificationPlan({
      agentsText: '<!-- omnibox-verification {broken json} -->',
      packageJson: {
        scripts: {
          build: 'vite build',
          lint: 'eslint .',
          test: 'vitest run',
          typecheck: 'tsc --noEmit',
        },
      },
    });
    expect(result).toMatchObject({ ok: true, source: 'package' });
    expect(result.commands).toEqual([
      { command: 'npm', args: ['run', 'typecheck'], label: 'npm run typecheck' },
      { command: 'npm', args: ['run', 'test'], label: 'npm run test' },
      { command: 'npm', args: ['run', 'lint'], label: 'npm run lint' },
    ]);
    expect(result.notices).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'AGENTS_METADATA_INVALID' })]),
    );
  });

  it('returns NO_VERIFICATION when no trusted command exists', () => {
    expect(
      selectVerificationPlan({
        agentsText: 'Please run the tests manually.',
        packageJson: { scripts: { build: 'vite build' } },
      }),
    ).toMatchObject({ ok: false, code: 'NO_VERIFICATION', source: 'none', commands: [] });
  });

  it('rejects control characters and excessive command counts', () => {
    expect(
      selectVerificationPlan({ explicit: [{ command: 'node', args: ['bad\narg'] }] }),
    ).toMatchObject({ ok: false, code: 'BAD_VERIFICATION_COMMAND' });
    expect(
      selectVerificationPlan({
        explicit: Array.from({ length: 9 }, () => ({ command: 'npm', args: ['run', 'test'] })),
      }),
    ).toMatchObject({ ok: false, code: 'TOO_MANY_VERIFICATION_COMMANDS' });
  });
});

describe('verification run state', () => {
  it('persists only status, labels, exit codes, output ids and durations', () => {
    const f = runFixture();
    const result = recordVerification({
      runStore: f.store,
      runId: 'r1',
      verification: {
        status: 'passed',
        source: 'package',
        output: 'RAW OUTPUT MUST NOT PERSIST',
        commands: [
          {
            label: 'npm run test',
            exitCode: 0,
            outputId: 'process-1',
            durationMs: 123,
            stdout: 'secret stdout',
          },
        ],
      },
    });
    expect(result).toMatchObject({
      ok: true,
      verification: {
        status: 'passed',
        source: 'package',
        commands: [{ label: 'npm run test', exitCode: 0, outputId: 'process-1', durationMs: 123 }],
      },
    });
    const runFile = join(f.root, 'runs', 'runs', 'r1.json');
    const raw = readFileSync(runFile, 'utf8');
    expect(raw).toContain('npm run test');
    expect(raw).not.toContain('RAW OUTPUT MUST NOT PERSIST');
    expect(raw).not.toContain('secret stdout');
  });
});
