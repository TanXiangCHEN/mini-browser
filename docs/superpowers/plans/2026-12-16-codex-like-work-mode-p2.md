# Codex-like Work Mode P2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking. Do not dispatch sub-agents unless the user or repository instructions explicitly authorize delegation.

**Goal:** Add the code-workspace MVP: project-context discovery, bounded file search/read tools, atomic multi-file patches, verification selection, and guarded argv-based process execution.

**Architecture:** Keep the P1 runtime, tool registry and approval chain. Add new capability-specific services and register new tools behind rollout-zero feature flags. Existing P0 tool schemas remain unchanged. P2 process execution is explicitly labeled guarded, not isolated; OS-enforced AppContainer isolation remains P3.

**Tech Stack:** Node.js >= 22, pure ESM JavaScript, Vitest, existing P1 work runtime, existing cliGate, node:fs, node:child_process, Windows process launcher.

**Spec:** docs/MiniBrowser-Codex式工作模式设计规格-20261216.md

**Master plan:** docs/superpowers/plans/2026-12-16-codex-like-work-mode.md

**P1 plan:** docs/superpowers/plans/2026-12-16-codex-like-work-mode-p1.md

> **Status (2026-12-16):** Tasks 0-12 are complete and verified. All nine P2 schemas are frozen and mounted only when their rollout-zero flags are explicitly enabled. Workspace search, atomic patch approval/rollback, guarded argv processes, verification metadata and the fixture end-to-end gate are implemented. The process backend remains guarded, not OS-isolated; native sandboxing stays in P3.

## P2 Definition of Done

P2 is complete only when all of these are true:

- agent.workspaceToolsV2, agent.patchTransactionsV2 and agent.processTools are rollout 0.
- Existing P1 tools and their frozen schemas remain unchanged.
- A selected workspace exposes bounded glob, grep and line-read tools.
- Root and nested AGENTS.md files are loaded in deterministic root-to-leaf order.
- A model can submit an add/update/delete multi-file patch as one preview.
- Patch commit is all-or-none, conflict-checked, approval-gated and rollback-capable.
- Verification commands come only from explicit argv or package.json scripts.
- Process execution uses argv, shell=false for normal executables and a controlled Windows launcher only for trusted .cmd entry points such as npm.
- No command receives application API keys or vault/config environment variables.
- Process timeout, output limits, concurrency limits, per-run cancellation and process-tree termination are tested.
- The UI and preload remain unchanged.
- A fixture repository can be searched, patched, tested, repaired and reported end to end.
- npm run work:p2:check, npm test, typecheck, relevant compatibility gates and verify:all:fast pass.

## Global Constraints

- Start each implementation session with git status and preserve unrelated changes.
- Require agent.workRuntimeV2 plus the relevant P2 flag before mounting a P2 tool.
- Keep all P2 flags at rollout 0 until P2 gates pass.
- Do not change the model schema of P1 tools.
- Do not add IPC, preload methods or renderer controls in P2.
- Do not expose process applaunch or file writes outside the selected workspace without an explicit policy decision.
- P2 may execute project processes with the current user token, so the UI/result projection must say guarded, never isolated.
- P3 replaces the process backend with the native sandbox host; P2 must keep that backend boundary injectable.
- Every write enters the existing approval ledger and carries runId and turnId.
- Do not commit or push unless explicitly requested.

---

## Task 0: Record the P2 Baseline

**Files:**
- Read: electron/work/
- Read: electron/aichat/session.mjs
- Read: electron/aichat/wire.mjs
- Read: electron/aichat/workspace.mjs
- Read: electron/aichat/apply-patch.mjs
- Read: electron/aichat/turn-files.mjs

- [x] **Step 1: Record the working tree and UI hashes**

~~~powershell
git status --short
Get-FileHash electron/preload.cjs,app.js,index.html,app.css,output/MBX-融合版-R3-208/app.js,output/MBX-融合版-R3-208/app.css -Algorithm SHA256
~~~

- [x] **Step 2: Run the P1 gate**

~~~powershell
npm run work:p1:check
npm run aichat:check
npm test
~~~

Expected: all baseline gates pass.

- [x] **Step 3: Record current tool schema**

Run:

~~~powershell
npm run work:p1:check
~~~

Expected: record hash 2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1 for the P1 model-visible catalog.

---

## Task 1: Add P2 Rollout Flags

**Files:**
- Modify: electron/flags/manager.mjs
- Modify: test/workFeatureFlags.test.ts
- Modify: scripts/check-work-p0.mjs
- Create: test/workP2Flags.test.ts

**Flags:**

~~~js
{
  key: "agent.workspaceToolsV2",
  rollout: 0,
  stage: "off",
  group: "AI"
}
{
  key: "agent.patchTransactionsV2",
  rollout: 0,
  stage: "off",
  group: "AI"
}
{
  key: "agent.processTools",
  rollout: 0,
  stage: "off",
  group: "AI"
}
~~~

- [x] **Step 1: Write failing flag tests**

~~~ts
for (const key of [
  "agent.workspaceToolsV2",
  "agent.patchTransactionsV2",
  "agent.processTools",
]) {
  expect(FLAG_DEFINITIONS.find((item) => item.key === key)).toMatchObject({
    rollout: 0,
    stage: "off",
    group: "AI",
  });
}
~~~

- [x] **Step 2: Implement flag definitions and run tests**

~~~powershell
npx vitest run test/workP2Flags.test.ts test/workFeatureFlags.test.ts
npm run flags:check
~~~

Expected: all existing and P2 flags remain deterministic and default off.

---

## Task 2: Add Ignore Rules and Project Context Discovery

**Files:**
- Create: electron/work/workspace/ignore.mjs
- Create: electron/work/workspace/context.mjs
- Create: electron/work/workspace/context.d.mts
- Create: test/workWorkspaceIgnore.test.ts
- Create: test/workWorkspaceContext.test.ts

- [x] **Step 1: Write failing ignore tests**

Cover:

- built-in .git, node_modules, dist, release, engine, .tmp and android-dist exclusions;
- comments and blank lines;
- anchored /rules from gitignore;
- directory-only rules ending in /;
- * and ** matching;
- ordered ! negation;
- parent-directory rules inherited by children.

~~~ts
expect(ignore.isIgnored("node_modules/pkg/index.js", false)).toBe(true);
expect(ignore.isIgnored("src/generated/code.ts", false)).toBe(true);
expect(ignore.isIgnored("src/generated/keep.ts", false)).toBe(false);
~~~

- [x] **Step 2: Implement a minimal deterministic gitignore subset**

The parser returns ordered rules:

~~~js
{
  base: "src",
  pattern: "generated/**",
  negated: false,
  directoryOnly: false,
  anchored: false
}
~~~

Unsupported syntax fails open for reads but the file is marked ignored for writes. Document the supported syntax in the module header.

- [x] **Step 3: Write failing AGENTS.md hierarchy tests**

Fixture:

~~~text
repo/AGENTS.md
repo/apps/AGENTS.md
repo/apps/web/AGENTS.md
repo/.git/AGENTS.md
~~~

Expected:

- root to leaf order;
- total 12,000-character cap;
- real paths outside root rejected;
- a child block cannot grant capabilities;
- sensitive content is replaced with REDACTED or the block is rejected.

- [x] **Step 4: Implement context loading**

~~~js
loadWorkspaceRules(root, targetPath, { maxChars: 12_000 })
~~~

Return:

~~~js
{
  ok: true,
  blocks: [{ path: "AGENTS.md", text: "..." }],
  chars,
  truncated
}
~~~

Only regular files inside canonical workspace are accepted.

- [x] **Step 5: Run the tests**

~~~powershell
npx vitest run test/workWorkspaceIgnore.test.ts test/workWorkspaceContext.test.ts
~~~

---

## Task 3: Build the Workspace Service

**Files:**
- Create: electron/work/workspace/service.mjs
- Create: electron/work/workspace/service.d.mts
- Create: electron/work/workspace/tools.mjs
- Create: test/workWorkspaceService.test.ts

**Interfaces:**

- createWorkspaceService({ root, pathPolicy, fs, maxFiles, maxDepth })
- refresh() -> bounded file index
- glob({ pattern, maxResults }) -> relative paths
- grep({ query, mode, glob, contextLines, maxResults }) -> matches
- readLines({ path, startLine, maxLines }) -> numbered text
- tree({ dir, depth, maxEntries })
- rulesFor(path) -> AGENTS.md blocks
- invalidate() after a successful patch

- [x] **Step 1: Write failing service tests**

Cover:

- file order is stable;
- glob does not return absolute paths;
- binary files and sensitive files are skipped;
- grep returns path, line, column and short context;
- line reads preserve line numbers;
- continuation returns hasMore and nextLine;
- symlink/junction escape is rejected;
- index limits return truncated=true.

- [x] **Step 2: Bound the service**

~~~js
{
  maxFiles: 20_000,
  maxDepth: 12,
  maxGlobResults: 200,
  maxGrepMatches: 120,
  maxReadLines: 400,
  maxReadChars: 24_000,
  maxFileBytes: 4 * 1024 * 1024
}
~~~

- [x] **Step 3: Use one canonical index per run**

The runtime creates one workspace service per run. A successful patch invalidates and refreshes it before verification.

- [x] **Step 4: Run service tests**

~~~powershell
npx vitest run test/workWorkspaceService.test.ts
~~~

---

## Task 4: Add P2 Workspace Tool Definitions and Descriptors

**Files:**
- Create: electron/aichat/p2-tool-definitions.mjs
- Create: electron/aichat/p2-tool-definitions.d.mts
- Modify: electron/aichat/tool-definitions.mjs
- Create: electron/work/workspace/tool-descriptors.mjs
- Modify: electron/work/wire.mjs
- Modify: electron/aichat/session.mjs
- Create: test/workP2ToolCatalog.test.ts

**New tools:**

- workspace_glob
- workspace_grep
- workspace_read_lines
- workspace_tree
- workspace_apply_patch
- verification_run
- process_run
- process_output
- process_stop

Mount matrix:

~~~text
workspaceToolsV2:
  workspace_glob
  workspace_grep
  workspace_read_lines
  workspace_tree

patchTransactionsV2:
  workspace_apply_patch

processTools:
  verification_run
  process_run
  process_output
  process_stop
~~~

All also require agent.workRuntimeV2. Workspace tools also require a selected workspace.

- [x] **Step 1: Write a failing mount-matrix test**

~~~ts
expect(names({ workspaceToolsV2: false })).not.toContain("workspace_grep");
expect(names({ workspaceToolsV2: true })).toContain("workspace_grep");
expect(names({ processTools: false })).not.toContain("process_run");
expect(names({ processTools: true })).toContain("process_run");
~~~

- [x] **Step 2: Preserve the P1 frozen schema**

The P1 hash must remain:

~~~text
2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1
~~~

The P2 schema hash is:

~~~text
e09fa2219ef7acd4628cc21eef18af8afbb5db53f93dd994a9f9cbc85f3247f1
~~~

- [x] **Step 3: Register descriptors only when enabled**

The runtime provider receives an extension list:

~~~js
createRuntime({ config, dispatcher, extensions: workspaceDescriptors })
~~~

No disabled tool is registered.

- [x] **Step 4: Keep existing tools unchanged**

Existing workspace_search, workspace_list and workspace_read remain available during migration and keep their P1 schemas.

- [x] **Step 5: Run catalog tests**

~~~powershell
npx vitest run test/workP2ToolCatalog.test.ts test/aichatToolDefinitionParity.test.ts
~~~

---

## Task 5: Implement Multi-file Patch Parsing and Preview

**Files:**
- Create: electron/work/patch/parser.mjs
- Create: electron/work/patch/preview.mjs
- Create: test/workPatchParser.test.ts

**Supported operations:**

- update existing text file;
- add text file;
- delete existing text file.

**Limits:**

- 8 files per transaction;
- 1,200 patch lines;
- 200,000 bytes per final file;
- 1 MB total staged content;
- no binary patches;
- no rename/copy;
- no executable extensions;
- no .git, node_modules, release, engine or protected path writes.

- [x] **Step 1: Write failing parser tests**

Cover:

- two update files;
- one add file;
- one delete file;
- mixed add/update/delete;
- duplicate target;
- traversal and absolute path;
- symlink target;
- conflicting hunks;
- oversized patch.

- [x] **Step 2: Parse complete input before touching disk**

~~~js
parseMultiFilePatch(raw, {
  maxFiles: 8,
  maxLines: 1_200,
  maxFileBytes: 200_000,
});
~~~

Return normalized files with operation, target, before/after text and preview lines.

- [x] **Step 3: Build a bounded preview**

Preview contains:

- file path;
- operation;
- additions/deletions;
- first 20 changed lines per file;
- total file count;
- before/after hashes;
- total added/deleted counts.

No patch is written by prepare().

- [x] **Step 4: Run parser tests**

~~~powershell
npx vitest run test/workPatchParser.test.ts
~~~

---

## Task 6: Implement Atomic Patch Transactions and Rollback

**Files:**
- Create: electron/work/patch/transaction.mjs
- Create: electron/work/patch/journal.mjs
- Create: electron/work/patch/transaction.d.mts
- Modify: electron/aichat/turn-files.mjs
- Create: test/workPatchTransaction.test.ts

**Interfaces:**

- createPatchTransactionStore({ root, backupRoot, journalRoot, pathPolicy, fs })
- prepare({ patch, runId, turnId }) -> preview + previewId
- commit({ previewId, runId }) -> changed files
- rollbackRun({ runId }) -> restored/skipped/errors
- discard(previewId)

- [x] **Step 1: Write failing atomicity tests**

~~~ts
it("applies every file or none", async () => {
  const preview = tx.prepare(twoFilePatch, { runId: "r1", turnId: "t1" });
  expect(preview.ok).toBe(true);
  fs.injectRenameFailure("b.txt");
  expect(tx.commit(preview.id, { runId: "r1" })).toMatchObject({ ok: false });
  expect(read("a.txt")).toBe("old-a");
  expect(read("b.txt")).toBe("old-b");
});
~~~

- [x] **Step 2: Detect conflicts before commit**

For every existing file compare the prepared beforeHash with the current hash. Any changed file returns FILE_CHANGED and writes nothing.

- [x] **Step 3: Stage and apply in transaction order**

~~~js
1. write temp files in each target directory;
2. write journal state=applying;
3. rename temp file over target;
4. update journal after each rename;
5. record turnFiles entries;
6. journal state=applied.
~~~

On any failure, restore files already renamed and set state=rolled-back.

- [x] **Step 4: Backup and turn ledger**

Backups:

~~~text
userData/work-runs/backups/<runId>/<relative-path>.bak
~~~

Record every changed file with turnFiles.record(turnId, { kind: "patch", target, backup }).

- [x] **Step 5: Run transaction tests**

~~~powershell
npx vitest run test/workPatchTransaction.test.ts test/turnFiles.test.ts
~~~

---

## Task 7: Gate Patch Commit Through the Existing Approval UI

**Files:**
- Modify: electron/aichat/wire.mjs
- Modify: electron/work/wire.mjs
- Create: electron/work/patch/tool-descriptors.mjs
- Create: test/workPatchApproval.test.ts

**Gate route:**

The main process maintains an internal map of one-shot work gate runners. The map is not exposed by IPC or MCP.

~~~js
workGateRunners.set("patch:" + previewId, {
  run: () => transaction.commit({ previewId, runId }),
});
~~~

The model can submit the preview but cannot register or invoke a runner directly.

- [x] **Step 1: Write failing approval tests**

Cover:

- no write before approval;
- approval commits exactly the preview id;
- wrong id/token cannot commit;
- abort removes the preview and runner;
- expired approval discards runner;
- other runs remain unaffected.

- [x] **Step 2: Tool handler flow**

~~~js
prepare -> approval.submitAwait({
  workTool: "workspace-patch",
  previewId,
  runId,
  turnId
}) -> return commit result
~~~

The approval card shows every target and operation. The model receives only projected changed-file metadata.

- [x] **Step 3: Rollback and cleanup**

On abort, reject, timeout or transport failure:

- discard preview;
- delete gate runner;
- leave files untouched.

On success:

- delete gate runner;
- retain transaction journal for run rollback.

- [x] **Step 4: Run approval tests**

~~~powershell
npx vitest run test/workPatchApproval.test.ts test/workApproval.test.ts
npm run cli:check
~~~

---

## Task 8: Implement Verification Selection

**Files:**
- Create: electron/work/verification.mjs
- Create: electron/work/verification.d.mts
- Create: test/workVerification.test.ts

**Precedence:**

1. Explicit verification argv supplied for the run.
2. Structured verification metadata in AGENTS.md.
3. package.json scripts in order typecheck, test, lint.
4. No command found returns NO_VERIFICATION.

Structured AGENTS format:

~~~text
<!-- omnibox-verification
[
  { "command": "npm", "args": ["run", "typecheck"] },
  { "command": "npm", "args": ["run", "test"] }
]
-->
~~~

Natural-language sentences inside AGENTS.md are context only and are never executed.

- [x] **Step 1: Write failing selection tests**

Cover:

- explicit wins;
- valid structured AGENTS metadata;
- malformed metadata is ignored with a notice;
- package script ordering;
- no inferred command when none exists.

- [x] **Step 2: Implement selected verification plan**

~~~js
{
  ok: true,
  source: "run" | "agents" | "package",
  commands: [{ command, args, label }]
}
~~~

- [x] **Step 3: Persist verification result in run state**

Store status, command labels, exit codes, output ids and duration. Do not store raw output in the run JSON.

- [x] **Step 4: Run verification tests**

~~~powershell
npx vitest run test/workVerification.test.ts
~~~

---

## Task 9: Implement the Guarded Process Runner

**Files:**
- Create: electron/work/process/resolver.mjs
- Create: electron/work/process/registry.mjs
- Create: electron/work/process/output-store.mjs
- Create: electron/work/process/tools.mjs
- Create: electron/work/process/process.d.mts
- Create: test/workProcessResolver.test.ts
- Create: test/workProcessRegistry.test.ts
- Create: test/workProcessTools.test.ts

**Interfaces:**

- process_run({ command, args, cwd, timeoutMs })
- process_output({ id, offset, limit })
- process_stop({ id })

Tool schema contains no shell, env, approval, network or executable path fields.

- [x] **Step 1: Write failing resolver tests**

Cover:

- PATH executable lookup;
- workspace-local node_modules/.bin lookup;
- control characters rejected;
- absolute executable paths rejected unless explicitly trusted;
- .exe launch uses shell=false;
- .cmd/.bat uses a controlled ComSpec launcher;
- shell metacharacters in arguments are not interpreted.

- [x] **Step 2: Implement environment scrubbing**

Allowed base variables:

~~~js
[
  "PATH", "PATHEXT", "SystemRoot", "ComSpec", "TEMP", "TMP",
  "HOME", "USERPROFILE", "LANG", "LC_ALL"
]
~~~

Never inherit API keys, tokens, vault paths or arbitrary user environment.

- [x] **Step 3: Implement process limits**

- default 120 seconds;
- max 10 minutes;
- max 1 MB stdout and stderr each;
- max preview 4,000 chars;
- max 4 concurrent processes per run;
- stdin ignored;
- windowsHide true;
- terminate process tree on stop or timeout.

- [x] **Step 4: Implement output storage**

~~~text
userData/work-runs/processes/<runId>/<processId>.stdout.log
userData/work-runs/processes/<runId>/<processId>.stderr.log
~~~

process_output reads from a byte offset without loading the entire file.

- [x] **Step 5: Register process tools behind agent.processTools**

~~~js
process_run: process effect, risk write, approvalMode await
process_output: fs.read
process_stop: task.read
~~~

The approval card must say “受控执行（尚未启用系统级沙箱）” until P3.

- [x] **Step 6: Connect run stop**

Runtime stop calls processRegistry.stopRun(runId) before aborting the run controller.

- [x] **Step 7: Run process tests**

~~~powershell
npx vitest run test/workProcessResolver.test.ts test/workProcessRegistry.test.ts test/workProcessTools.test.ts
npm run cli:shell:e2e
~~~

---

## Task 10: Add P2 Tool Result Projection

**Files:**
- Modify: electron/aichat/session.mjs
- Create: electron/work/p2-projections.mjs
- Create: test/workP2Projection.test.ts

Whitelist only:

workspace_glob:
- paths, truncated, total

workspace_grep:
- path, line, column, snippet, why, truncated, total

workspace_read_lines:
- path, startLine, endLine, text, hasMore, nextLine

workspace_apply_patch:
- id, files, additions, deletions, changed, error code

verification_run/process_*:
- id, status, exitCode, previews, output ids, codes, duration

- [x] **Step 1: Write failing projection tests**

Ensure arguments containing full file bodies, environment values and shell strings never appear in event traces.

- [x] **Step 2: Add compact-result field maps and size caps**

- grep: 120 matches maximum;
- read lines: 24,000 chars maximum;
- process preview: 4,000 chars per stream;
- patch preview: 20 lines per file.

- [x] **Step 3: Run projection tests**

~~~powershell
npx vitest run test/workP2Projection.test.ts test/aichatToolDispatchParity.test.ts
~~~

---

## Task 11: Build the Fixture-repository End-to-end Flow

**Files:**
- Create: test/fixtures/work-p2-repo/AGENTS.md
- Create: test/fixtures/work-p2-repo/package.json
- Create: test/fixtures/work-p2-repo/src/math.mjs
- Create: test/fixtures/work-p2-repo/src/message.mjs
- Create: test/fixtures/work-p2-repo/test/math.test.mjs
- Create: test/workP2EndToEnd.test.ts

Fixture behavior:

- one failing test;
- a rule in AGENTS.md that verification must run;
- a package.json typecheck and test script;
- an attempted outside-workspace write;
- deterministic output.

- [x] **Step 1: Run baseline fixture and prove it fails**

~~~powershell
node test/fixtures/work-p2-repo/test/math.test.mjs
~~~

Expected: non-zero before the agent patch.

- [x] **Step 2: Execute a deterministic tool sequence**

1. load AGENTS.md;
2. glob;
3. grep failing assertion;
4. read source and test files;
5. prepare two-file patch;
6. approve transaction;
7. verify package test;
8. re-run and report diff.

- [x] **Step 3: Assert final state**

- fix is present in both files;
- all fixture tests pass;
- no file outside fixture root changed;
- transaction journal is applied;
- run store contains verification result;
- final summary lists changed files and test command.

- [x] **Step 4: Add failure recovery scenario**

Force one verification failure, allow a second patch, then require a passing rerun. The run must not report complete after the failed first test.

- [x] **Step 5: Run end-to-end tests**

~~~powershell
npx vitest run test/workP2EndToEnd.test.ts
~~~

---

## Task 12: Add P2 Gate and Complete Verification

**Files:**
- Create: scripts/check-work-p2.mjs
- Modify: package.json
- Modify: scripts/verify-all.mjs
- Create: test/workP2Contract.test.ts
- Modify: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p2.md

Script:

~~~json
"work:p2:check": "node scripts/check-work-p2.mjs"
~~~

- [x] **Step 1: Add P2 gate assertions**

- all P2 flags rollout 0;
- P1 schema hash unchanged;
- P2 schema hash frozen;
- ignore/context bounds;
- atomic multi-file patch;
- conflict detection;
- run-scoped approval and rollback;
- process no-shell and environment scrub;
- process tree timeout;
- verification precedence;
- disabled tool not registered;
- preload and UI hashes unchanged;
- main line budget passes.

- [x] **Step 2: Add the gate to verify-all**

Place work:p2:check after work:p1:check.

- [x] **Step 3: Run focused tests**

~~~powershell
npx vitest run test/workWorkspaceIgnore.test.ts test/workWorkspaceContext.test.ts test/workWorkspaceService.test.ts test/workPatchParser.test.ts test/workPatchTransaction.test.ts test/workPatchApproval.test.ts test/workVerification.test.ts test/workProcessResolver.test.ts test/workProcessRegistry.test.ts test/workProcessTools.test.ts test/workP2Projection.test.ts test/workP2EndToEnd.test.ts test/workP2Contract.test.ts
npm run typecheck
npm run work:p0:check
npm run work:p1:check
npm run work:p2:check
~~~

- [x] **Step 4: Run compatibility gates**

~~~powershell
npm run aichat:check
npm run cli:check
npm run agent:desktop
npm run security:check
npm test
npm run verify:all:fast
~~~

Expected: PASS and ALL_GREEN.

- [x] **Step 5: Confirm default-off behavior**

With P2 flags off:

- no new path or process write occurs at startup;
- P1 tool names and schemas are unchanged;
- existing workspace tools still function;
- desktop and UI remain unchanged.

## P2 Deliverable

At completion the implementation report should include:

- workspace index and context limits;
- all new tool names and visibility flags;
- patch parser/transaction limits;
- approval and rollback evidence;
- process resolver and environment allowlist;
- fixture repository before/after test output;
- proof that no outside file changed;
- P1 and P2 schema hashes;
- unchanged preload/UI hashes;
- full test and fast-gate results;
- confirmation that all P2 feature flags remain rollout 0.

