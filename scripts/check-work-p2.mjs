#!/usr/bin/env node
/** P2 gate: workspace, patch, approval, process, projection and compatibility invariants. */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import * as catalog from '../electron/aichat/session.mjs';
import { P2_TOOL_DEFS, selectP2ToolDefinitions } from '../electron/aichat/p2-tool-definitions.mjs';
import { createFlagManager } from '../electron/flags/manager.mjs';
import { createPathPolicy } from '../electron/work/path-policy.mjs';
import { createPatchTransactionStore } from '../electron/work/patch/transaction.mjs';
import { createProcessOutputStore } from '../electron/work/process/output-store.mjs';
import { createProcessRegistry } from '../electron/work/process/registry.mjs';
import {
  resolveProcessCommand,
  scrubProcessEnvironment,
} from '../electron/work/process/resolver.mjs';
import { selectVerificationPlan } from '../electron/work/verification.mjs';
import { loadWorkspaceRules } from '../electron/work/workspace/context.mjs';
import { createWorkspaceIgnore } from '../electron/work/workspace/ignore.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (error) {
    failures.push(name + ' → ' + String(error?.message || error));
    console.log('  [FAIL] ' + name + ' → ' + String(error?.message || error));
  }
}

function ok(value, message) {
  if (!value) throw new Error(message || '断言失败');
}

function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      (message || '值') + ' 期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual),
    );
  }
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'mb-work-p2-'));
}

function scanMjs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...scanMjs(full));
    else if (full.endsWith('.mjs')) out.push(full);
  }
  return out;
}

console.log('[work-p2] workspace / patch / process gate -------------------');

await check('flags: all P2 capabilities remain rollout 0', () => {
  const dir = tempDir();
  try {
    const manager = createFlagManager({ dir });
    for (const key of [
      'agent.workspaceToolsV2',
      'agent.patchTransactionsV2',
      'agent.processTools',
    ]) {
      eq(manager.isEnabled(key), false, key);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check('schemas: P1 and P2 hashes are frozen', () => {
  const p1 = {
    TOOL_DEFS: catalog.TOOL_DEFS,
    PLAN_TOOL_DEF: catalog.PLAN_TOOL_DEF,
    MEMORY_TOOL_DEFS: catalog.MEMORY_TOOL_DEFS,
    S3_TOOL_DEFS: catalog.S3_TOOL_DEFS,
    WEB_TOOL_DEFS: catalog.WEB_TOOL_DEFS,
    WORKSPACE_TOOL_DEFS: catalog.WORKSPACE_TOOL_DEFS,
    DOC_TOOL_DEFS: catalog.DOC_TOOL_DEFS,
    AUTOMATION_TOOL_DEFS: catalog.AUTOMATION_TOOL_DEFS,
    CLI_TOOL_DEFS: catalog.CLI_TOOL_DEFS,
  };
  eq(
    createHash('sha256').update(JSON.stringify(p1)).digest('hex'),
    '2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1',
  );
  eq(
    createHash('sha256').update(JSON.stringify(P2_TOOL_DEFS)).digest('hex'),
    'e09fa2219ef7acd4628cc21eef18af8afbb5db53f93dd994a9f9cbc85f3247f1',
  );
});

await check('workspace: built-in ignores cannot be negated and context is bounded', () => {
  const root = tempDir();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, '.gitignore'), 'src/generated/\n!src/generated/keep.txt\n');
    writeFileSync(join(root, 'AGENTS.md'), '# Rules\n' + 'x'.repeat(13_000));
    const ignore = createWorkspaceIgnore({ root });
    eq(ignore.match('node_modules/pkg/index.js').ignored, true);
    eq(ignore.match('src/generated/keep.txt').ignored, false);
    const rules = loadWorkspaceRules({
      root,
      targetPath: 'src/file.js',
      pathPolicy: createPathPolicy({ root }),
    });
    ok(rules.ok, rules.error);
    eq(rules.truncated, true);
    ok(rules.chars <= 12_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('patch: commit is all-or-none, conflict checked and rollback capable', () => {
  const root = tempDir();
  try {
    const state = join(root, 'state');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.txt'), 'old-a\n');
    writeFileSync(join(root, 'src/b.txt'), 'old-b\n');
    const tx = createPatchTransactionStore({
      root,
      backupRoot: join(state, 'backups'),
      journalRoot: join(state, 'journal'),
      pathPolicy: createPathPolicy({ root }),
    });
    const patch = `--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-old-a\n+new-a\n--- a/src/b.txt\n+++ b/src/b.txt\n@@ -1 +1 @@\n-old-b\n+new-b\n`;
    const prepared = tx.prepare({ patch, runId: 'r1', turnId: 't1' });
    ok(prepared.ok, prepared.error);
    eq(readFileSync(join(root, 'src/a.txt'), 'utf8'), 'old-a\n');
    ok(tx.commit({ previewId: prepared.id, runId: 'r1' }).ok);
    eq(readFileSync(join(root, 'src/b.txt'), 'utf8'), 'new-b\n');
    ok(tx.rollbackRun({ runId: 'r1' }).ok);
    eq(readFileSync(join(root, 'src/a.txt'), 'utf8'), 'old-a\n');
    const conflict = tx.prepare({ patch, runId: 'r2', turnId: 't2' });
    writeFileSync(join(root, 'src/a.txt'), 'user-change\n');
    eq(tx.commit({ previewId: conflict.id, runId: 'r2' }).code, 'FILE_CHANGED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check(
  'process: resolver uses shell=false, ComSpec only for scripts and scrubs secrets',
  () => {
    const root = tempDir();
    try {
      const workspace = join(root, 'workspace');
      const bin = join(workspace, 'node_modules/.bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'safe.exe'), '');
      writeFileSync(join(bin, 'safe.cmd'), '');
      const policy = createPathPolicy({ root: workspace });
      const exe = resolveProcessCommand({
        command: 'safe',
        args: ['a&b'],
        cwd: workspace,
        pathPolicy: policy,
        env: { PATH: '', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        platform: 'win32',
      });
      ok(exe.ok, exe.error);
      eq(exe.launch.shell, false);
      eq(exe.launch.args[0], 'a&b');
      const env = scrubProcessEnvironment({
        PATH: 'x',
        OPENAI_API_KEY: 'sk-secret',
        VAULT_PATH: 'x',
      });
      eq(env.OPENAI_API_KEY, undefined);
      eq(env.VAULT_PATH, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

await check('process: timeout terminates tree and output remains run scoped', async () => {
  const root = tempDir();
  try {
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    let killed = 0;
    const registry = createProcessRegistry({
      workspaceRoot: workspace,
      pathPolicy: createPathPolicy({ root: workspace }),
      outputStore: createProcessOutputStore({ root: join(root, 'out') }),
      trustedExecutables: [process.execPath],
      env: process.env,
      spawn: () => {
        const child = Object.assign(new EventEmitter(), {
          pid: 1234,
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          stdin: { end() {} },
        });
        return child;
      },
      killTree: (target) => {
        killed += 1;
        target.emit('close', null, 'TIMEOUT');
        return true;
      },
    });
    await registry.run({ runId: 'r1', command: process.execPath, timeoutMs: 10 });
    eq(killed, 1);
    eq(registry.list('r1')[0].status, 'timeout');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('verification: explicit > AGENTS > package and no command is NO_VERIFICATION', () => {
  eq(
    selectVerificationPlan({
      explicit: [{ command: 'node', args: ['explicit.mjs'] }],
      agentsText: '<!-- omnibox-verification [{"command":"npm","args":["run","test"]}] -->',
      packageJson: { scripts: { test: 'vitest' } },
    }).source,
    'run',
  );
  eq(
    selectVerificationPlan({
      agentsText: '<!-- omnibox-verification [{"command":"npm","args":["run","test"]}] -->',
      packageJson: { scripts: { test: 'vitest' } },
    }).source,
    'agents',
  );
  eq(selectVerificationPlan({ packageJson: { scripts: { test: 'vitest' } } }).source, 'package');
  eq(selectVerificationPlan({ packageJson: { scripts: {} } }).code, 'NO_VERIFICATION');
});

await check(
  'mount: disabled flags expose no P2 tools; process group mounts only four tools',
  () => {
    eq(
      selectP2ToolDefinitions({
        flags: {},
        workspaceReady: true,
        groups: ['workspace', 'patch', 'process'],
      }).length,
      0,
    );
    eq(
      selectP2ToolDefinitions({
        flags: { processTools: true },
        workspaceReady: true,
        groups: ['process'],
      })
        .map((item) => item.function.name)
        .join(','),
      'verification_run,process_run,process_output,process_stop',
    );
  },
);

await check(
  'surface: child_process is confined to process backend and no shell:true appears',
  () => {
    for (const file of scanMjs(join(ROOT, 'electron/work'))) {
      const rel = relative(ROOT, file).replace(/\\/g, '/');
      const src = readFileSync(file, 'utf8');
      if (!rel.startsWith('electron/work/process/') && !rel.startsWith('electron/work/sandbox/')) {
        ok(!/node:child_process|\bspawn\s*\(|\bexecFile\s*\(/.test(src), rel + ' 包含进程执行');
      } else {
        ok(!/shell\s*:\s*true/.test(src), rel + ' 使用了 shell:true');
      }
    }
  },
);

await check('compatibility: preload/UI hashes and main line budget are unchanged', () => {
  // Task 13 控制面更新：electron/preload.cjs 新增 9 个 ai 域工作方法、index.html 引入两个 work-mode 脚本。
  const expected = {
    'electron/preload.cjs': 'b2e5e22c509bfce77eb6ddc1a37b6a8b0fb6e29f33d79f3e7a83907464766822',
    'app.js': '7c5414613a674294704fe73b455635caebb6a624520d76cecaa9f6a3e9a257a2',
    'index.html': 'd3442d0bf210a0bd38805e846d58c1a9ed76130170a8f142abdd3c87d3ecc814',
    'app.css': '48de53aeb0f8ade425eb64fe3b5683a655ba774354cd9b5c02c8cb4d3c4a5734',
  };
  for (const [file, hash] of Object.entries(expected)) {
    eq(
      createHash('sha256')
        .update(readFileSync(join(ROOT, file)))
        .digest('hex'),
      hash,
      file,
    );
  }
  const budget = readFileSync(join(ROOT, 'scripts/main-line-budget.mjs'), 'utf8');
  const match = budget.match(/MAIN_LINE_LIMIT\s*=\s*(\d+)/);
  ok(match, '缺少主进程行数预算');
  ok(
    readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8').replace(/\n$/, '').split('\n').length <
      Number(match[1]),
  );
});

console.log('[work-p2] ' + passed + '/' + (passed + failures.length) + ' 项通过');
if (failures.length) {
  console.log('[work-p2] 失败：' + failures.join(' | '));
  process.exit(1);
}
