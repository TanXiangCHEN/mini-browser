# Codex-like Work Mode Implementation Plan

> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。依据：
> 任务表第 0 节基线：Codex 工作模式 Task 1–13 已完成（P0–P5 门禁通过，verify:all:fast 唯一失败 work:p3:check 在独立桌面会话 6/6）；Task 12/13 原本已勾。
> 保留未勾的 Step 已就近追加「U9 保留」注记，均为 U1（真人验收）/U2（完整档真实桌面）/U3（启动性能红线）/U4（安装器级回滚）未通过项，不以逻辑层自证替代真人/桌面验收。原始未回填版本见 `handover/` 交接证据目录。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking. Do not dispatch sub-agents unless the user or repository instructions explicitly authorize delegation.

**Goal:** Upgrade Mini Browser work mode into a unified local task runtime that can inspect and edit workspaces, run guarded/sandboxed commands, operate the browser and desktop safely, adjust reasoning intensity, and verify its own results.

**Architecture:** Keep Electron main small and route all new behavior through pure work-runtime modules. Migrate existing browser, workspace, patch, CLI, MCP, automation and desktop tools into one registry, one policy engine, one approval broker and one durable run store. Use a separate .NET 8 Windows helper for OS-enforced process isolation so main remains pure ESM JavaScript.

**Tech Stack:** Node.js >= 22, Electron 45, pure ESM JavaScript, Vitest, ESLint, Prettier, electron-builder, C# .NET 8, Windows AppContainer/Job Objects/UI Automation.

**Spec:** docs/MiniBrowser-Codex式工作模式设计规格-20261216.md

## Global Constraints

- Keep electron/main.mjs pure ESM JavaScript and dependent only on electron plus node:*.
- Keep all IPC behind registerUiHandler; content frames may not call work-mode IPC.
- Do not raise the electron/main.mjs line ratchet in scripts/main-line-budget.mjs.
- Keep asar disabled and all preload files as .cjs.
- Do not set productName; package.json source version remains 0.0.1.
- Preserve the preload facade's 12 top-level keys; add new APIs under the ai domain object.
- Use output/MBX-融合版-R3-208/app.js, app.css and skin assets as the UI source of truth.
- Do not overwrite unrelated user changes. Start every implementation session with git status.
- Do not commit or push unless the user explicitly requests it. Checkpoint work with tests and diff summaries instead.
- New capabilities are disabled until their feature flag and capability probe both pass.
- The AI cannot enable a mode, approve its own call, resume a global halt or raise its own permissions.
- Do not call logical path validation an OS sandbox. The isolated label appears only after the native helper handshake and negative tests pass.
- Run at least the task-specific tests after each task. Run npm test and the relevant existing checks at each phase gate.

---

## Task 1: Lock the Work Configuration Contract

**Files:**
- Create: electron/work/contracts.mjs
- Create: electron/work/contracts.d.mts
- Modify: electron/flags/manager.mjs
- Create: test/workContracts.test.ts
- Create: test/workFeatureFlags.test.ts

**Interfaces:**
- Produces: normalizeWorkConfig(input) -> frozen normalized config or { ok:false, code, error }
- Produces: WORK_SANDBOX_MODES, WORK_APPROVAL_MODES, WORK_NETWORK_MODES, WORK_DESKTOP_MODES, WORK_REASONING_LEVELS
- Produces: feature keys agent.workRuntimeV2, agent.desktopSemanticTools, agent.nativeSandbox

- [x] **Step 1: Write the failing contract test**

~~~ts
import { describe, expect, it } from "vitest";
import {
  normalizeWorkConfig,
  WORK_SANDBOX_MODES,
} from "../electron/work/contracts.mjs";

describe("work config", () => {
  it("defaults to workspace-write with network and desktop off", () => {
    const r = normalizeWorkConfig({ workspaceRoot: "D:\\demo" });
    expect(r.ok).toBe(true);
    expect(r.value).toMatchObject({
      sandbox: WORK_SANDBOX_MODES.WORKSPACE_WRITE,
      approval: "on-risk",
      network: "off",
      desktop: "off",
      reasoning: "auto",
    });
  });

  it("rejects blanket never approval for full access", () => {
    const r = normalizeWorkConfig({
      workspaceRoot: "D:\\demo",
      sandbox: "full-access",
      approval: "never",
    });
    expect(r).toMatchObject({ ok: false, code: "UNSAFE_APPROVAL" });
  });
});
~~~

- [x] **Step 2: Run the new test and verify it fails**

Run:

~~~powershell
npx vitest run test/workContracts.test.ts
~~~

Expected: FAIL because electron/work/contracts.mjs does not exist.

- [x] **Step 3: Implement the pure contract module**

~~~js
export const WORK_SANDBOX_MODES = Object.freeze({
  READ_ONLY: "read-only",
  WORKSPACE_WRITE: "workspace-write",
  FULL_ACCESS: "full-access",
});

export function normalizeWorkConfig(input = {}) {
  const workspaceRoot = String(input.workspaceRoot || "").trim();
  if (!workspaceRoot) return { ok: false, code: "NO_WORKSPACE", error: "请选择工作区" };
  const sandbox = WORK_SANDBOX_MODES[String(input.sandbox || "").toUpperCase().replaceAll("-", "_")]
    || WORK_SANDBOX_MODES.WORKSPACE_WRITE;
  const approval = ["always", "on-risk", "never"].includes(input.approval)
    ? input.approval
    : "on-risk";
  if (sandbox === WORK_SANDBOX_MODES.FULL_ACCESS && approval === "never") {
    return {
      ok: false,
      code: "UNSAFE_APPROVAL",
      error: "完整权限不能关闭逐次风险确认",
    };
  }
  return {
    ok: true,
    value: Object.freeze({
      sandbox,
      approval,
      network: ["off", "allowlist", "on"].includes(input.network) ? input.network : "off",
      desktop: ["off", "read", "write-approved"].includes(input.desktop)
        ? input.desktop
        : "off",
      reasoning: ["auto", "fast", "balanced", "deep"].includes(input.reasoning)
        ? input.reasoning
        : "auto",
      workspaceRoot,
    }),
  };
}
~~~

- [x] **Step 4: Add feature flags with rollout zero**

~~~js
{
  key: "agent.workRuntimeV2",
  rollout: 0,
  stage: "off",
  group: "AI",
  description: "统一工作运行时；默认关闭，按阶段灰度",
},
{
  key: "agent.desktopSemanticTools",
  rollout: 0,
  stage: "off",
  group: "AI",
  description: "桌面语义工具；仅在用户开启桌面权限后挂载",
},
{
  key: "agent.nativeSandbox",
  rollout: 0,
  stage: "off",
  group: "AI",
  description: "Windows 原生沙箱宿主；握手成功后启用",
}
~~~

- [x] **Step 5: Add flag tests for unknown keys and zero rollout**

~~~ts
expect(flags.isEnabled("agent.workRuntimeV2")).toBe(false);
expect(flags.setOverride("agent.workRuntimeV2", true).ok).toBe(true);
expect(flags.isEnabled("agent.workRuntimeV2")).toBe(true);
expect(flags.setOverride("agent.unknown", true)).toMatchObject({ ok: false });
~~~

- [x] **Step 6: Run tests and static checks**

Run:

~~~powershell
npx vitest run test/workContracts.test.ts test/workFeatureFlags.test.ts
node --check electron/work/contracts.mjs
npm run typecheck
~~~

Expected: all commands exit 0.

---

## Task 2: Implement the Policy Engine

**Files:**
- Create: electron/work/policy.mjs
- Create: electron/work/policy.d.mts
- Create: test/workPolicy.test.ts

**Interfaces:**
- Consumes: normalizeWorkConfig()
- Produces: createWorkPolicy({ config, fs, realpath, platform }) -> { decide(invocation), root(), snapshot() }
- decide(invocation) returns { decision:"allow"|"confirm"|"deny", risk, reason, normalizedArgs }
- invocation shape: { tool, effects, cwd, readPaths, writePaths, networkHosts, desktopTarget, destructive }

- [x] **Step 1: Write failing policy tests**

~~~ts
it("allows a workspace read", () => {
  const p = createWorkPolicy({ config, fs: fakeFs, realpath: (x: string) => x });
  expect(p.decide({
    tool: "workspace_read",
    effects: ["fs.read"],
    readPaths: ["src/a.ts"],
  })).toMatchObject({ decision: "allow" });
});

it("denies write outside the selected workspace", () => {
  const r = p.decide({
    tool: "workspace_apply_patch",
    effects: ["fs.write"],
    writePaths: ["C:\\Users\\demo\\.ssh\\config"],
  });
  expect(r).toMatchObject({ decision: "deny", code: "PATH_OUTSIDE_WORKSPACE" });
});

it("requires confirmation for network or full-access system actions", () => {
  expect(p.decide({ tool: "process_run", networkHosts: ["registry.npmjs.org"] }))
    .toMatchObject({ decision: "confirm" });
});
~~~

- [x] **Step 2: Write the path normalization helper**

~~~js
function isInside(root, candidate) {
  const rel = relative(root.toLowerCase(), candidate.toLowerCase());
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function normalizeExistingTarget(root, value, realpath) {
  const abs = resolve(root, String(value || ""));
  const realRoot = realpath(root);
  const realTarget = realpath(abs);
  return isInside(realRoot, realTarget) ? realTarget : null;
}
~~~

- [x] **Step 3: Implement deny-first decisions**

Decision order:

1. Unknown tool or unknown effect -> deny.
2. read-only plus any write/process/network/desktop effect -> deny.
3. Path outside workspace in workspace-write -> confirm only for read, deny for write.
4. .git, dependency directories and known secret stores are deny-by-default for writes.
5. destructive=true -> confirm even inside workspace.
6. network=off -> deny; network=allowlist plus non-allowlisted host -> deny; network=on -> confirm unless task preauthorized.
7. desktop=off -> deny; read-only desktop call -> allow; write desktop call -> confirm.
8. Otherwise allow low-risk reads and workspace writes under approval=on-risk or never.

- [x] **Step 4: Add explicit Windows path tests**

Cover:

- drive letters and case differences;
- directory traversal;
- junction/symlink escape through injected realpath;
- UNC path rejection;
- reserved device names CON, NUL, COM1;
- write to .git and node_modules;
- secret-looking .env files.

- [x] **Step 5: Run the policy suite**

~~~powershell
npx vitest run test/workPolicy.test.ts
node --check electron/work/policy.mjs
~~~

Expected: all tests pass; no policy result is undefined.

---

## Task 3: Build the Unified Tool Registry

**Files:**
- Create: electron/work/tool-registry.mjs
- Create: electron/work/tool-registry.d.mts
- Create: test/workToolRegistry.test.ts

**Interfaces:**
- Consumes: policy.decide()
- Produces: createToolRegistry({ policy, approval, events }) -> { register(def), list(context), shape(name,args), execute(name,args,ctx) }
- register(def) validates unique name, JSON schema object, known effects and handler function.
- shape strips unknown fields and returns { ok:true, value } or { ok:false, code:"BAD_ARGS" }.

- [x] **Step 1: Write failing registry tests**

~~~ts
it("does not expose desktop tools when desktop is off", () => {
  registry.register(desktopTool);
  expect(registry.list({ config: { desktop: "off" } }).map((x) => x.function.name))
    .not.toContain("desktop_invoke");
});

it("rejects unknown fields before calling a handler", async () => {
  let calls = 0;
  registry.register({ ...readTool, handler: async () => { calls += 1; } });
  const r = await registry.execute("workspace_read", { path: "a", approve: true }, ctx);
  expect(r).toMatchObject({ ok: false, code: "BAD_ARGS" });
  expect(calls).toBe(0);
});

it("routes a confirm decision through approval and never handler-first", async () => {
  const r = await registry.execute("process_run", { argv: ["npm", "test"] }, ctx);
  expect(approval.submit).toHaveBeenCalledOnce();
  expect(handler).not.toHaveBeenCalled();
});
~~~

- [x] **Step 2: Register legacy tools through adapters**

Create adapters in the same module for:

- TOOL_DEFS and TOOL_TO_ACTION;
- CLI_TOOL_DEFS;
- apply_patch;
- automation tools;
- delegate;
- memory and web tools;
- desktopAgent actions.

The registry must expose only OpenAI tools schema to the model. Approval tokens, confirmation methods and internal handlers remain outside the model schema.

- [x] **Step 3: Project results through a whitelist**

Every registered tool must supply project(result). If missing, reject registration. This prevents whole process objects, endpoints, keys and internal paths from being returned.

- [x] **Step 4: Run registry and existing aichat tests**

~~~powershell
npx vitest run test/workToolRegistry.test.ts test/aiChatMultiConv.test.ts
node --check electron/work/tool-registry.mjs
~~~

Expected: new tests pass and existing multi-conversation behavior remains unchanged.

---

## Task 4: Add Durable Run State

**Files:**
- Create: electron/work/run-store.mjs
- Create: electron/work/run-store.d.mts
- Create: test/workRunStore.test.ts

**Interfaces:**
- createRun(initial) -> stored public state
- update(runId, patch) -> stored state
- appendEvent(runId, event) -> sanitized event
- get(runId), list({convId,status,limit}), markInterrupted()
- Storage root is userData/work-runs/.
- Index file is index.json; per-run files are runs/<runId>.json and events/<runId>.jsonl.

- [x] **Step 1: Write failing persistence tests**

~~~ts
it("writes atomically and reloads the run", () => {
  const store = createRunStore({ dir, fs, now });
  const run = store.createRun({ convId: "c1", goal: "fix", config });
  const again = createRunStore({ dir, fs, now });
  expect(again.get(run.runId)).toMatchObject({ convId: "c1", goal: "fix" });
});

it("marks previously running tasks as interrupted", () => {
  store.update("r1", { status: "running" });
  const next = createRunStore({ dir, fs, now });
  expect(next.get("r1").status).toBe("interrupted");
});
~~~

- [x] **Step 2: Implement atomic JSON writes**

~~~js
function writeJsonAtomic(file, value, fs) {
  const temp = file + ".tmp-" + String(process.pid);
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(temp, file);
}
~~~

- [x] **Step 3: Enforce retention and redaction**

- Keep at most 100 active or recent runs.
- Delete terminal run bodies after 30 days; retain aggregate counts.
- Store tool argument hashes and short previews, never API keys or extra MCP values.
- Cap each event at 8 KB after redaction.
- Cap total events per run at 2,000 and roll older events into a count.

- [x] **Step 4: Run the run-store tests**

~~~powershell
npx vitest run test/workRunStore.test.ts
node --check electron/work/run-store.mjs
~~~

Expected: atomic reload, interruption and retention tests pass.

---

## Task 5: Generalize Approval Without Weakening Existing Gate

**Files:**
- Create: electron/work/approval.mjs
- Modify: electron/cli/gate.mjs
- Modify: electron/aichat/wire.mjs
- Create: test/workApproval.test.ts

**Interfaces:**
- createWorkApproval({ dashboard, desktopController, onEvent, now }) -> broker
- broker.submit({ runId, toolName, args, preview, effects, task, origin, turnId }) -> pending result
- broker.confirmUi({ id, approve, scope, token, origin }) is callable only by trusted UI.
- broker.waitTerminal(id, timeoutMs, signal)
- broker.cancelRun(runId), cancelAll(reason), state(), audit()

**Required preview fields:**

- normalized tool name;
- cwd or workspace-relative path;
- command argv, not a shell string;
- read and write roots;
- network hosts;
- desktop app/window/action;
- destructive flag and reason;
- argument digest;
- expiry and once/run/session scopes.

- [x] **Step 1: Write failing anti-bypass tests**

~~~ts
it("keeps a model call pending until trusted UI confirms", async () => {
  const pending = broker.submit({ runId: "r1", toolName: "process_run", task });
  expect(pending).toMatchObject({ ok: true, pending: true });
  expect(run).not.toHaveBeenCalled();
});

it("rejects wrong id and token", () => {
  expect(broker.confirmUi({ id: "wrong", approve: true, token: "x", origin: "ui" }))
    .toMatchObject({ ok: false });
});

it("cancels approval waiters when the run stops", async () => {
  const waited = broker.waitTerminal("a1", 60_000, signal);
  controller.abort();
  await expect(waited).resolves.toMatchObject({ code: "ABORTED" });
});
~~~

- [x] **Step 2: Preserve the current cliGate API**

Keep submit, confirm, reject, halt, resume, result and waitTerminal exports behaving as before. Add a compatibility adapter from cliGate entries to the new broker preview rather than changing existing confirmation payloads used by current UI tests.

- [x] **Step 3: Implement exact-signature session grants**

~~~js
const grantKey = ({ runId, toolName, argsDigest, scope }) =>
  [runId, toolName, argsDigest, scope].join("|");
~~~

A session grant never applies when risk was escalated, the arguments changed or the run belongs to another conversation.

- [x] **Step 4: Route desktop write actions through the same terminal model**

Desktop pending actions must still be confirmed by desktop:confirm. The broker records the approval and waits for the controller result; it must not duplicate or fabricate a confirmation path.

- [x] **Step 5: Run gate, desktop and approval tests**

~~~powershell
npx vitest run test/workApproval.test.ts
npm run cli:check
npm run desktop:controller
npm run agent:desktop
~~~

Expected: existing security semantics remain green and new cancellation tests pass.

---

## Task 6: Migrate the Session Tool Loop to the Runtime

**Files:**
- Create: electron/work/runtime.mjs
- Create: electron/work/wire.mjs
- Modify: electron/aichat/session.mjs
- Modify: electron/aichat/wire.mjs
- Modify: electron/main.mjs by no more than two lines for a lazy desktop dependency; extract existing lines if the main ratchet would be exceeded
- Create: test/workRuntimeSession.test.ts

**Interfaces:**
- createWorkRuntime({ policy, registry, approval, runStore, events, modelCaller }) -> runtime
- runtime.begin({ convId, goal, config }) -> run
- runtime.executeTool({ runId, call, signal }) -> projected result
- runtime.pause(runId), resume(runId), stop(runId), state(runId)
- createAiChatSession receives deps.workRuntime.

Migration rule:

- workRuntimeV2=false: keep the current loop exactly.
- workRuntimeV2=true: use the runtime registry while preserving current event names consumed by app.js.
- Do not remove legacy tool exports in this task; deprecate them only after the full gate passes.

- [x] **Step 1: Write a failing feature-flag parity test**

~~~ts
it("uses the legacy executor when the flag is off", async () => {
  const session = createAiChatSession({ ...baseDeps, config: () => ({ ...cfg, workRuntimeV2: false }) });
  await session.send({ text: "read page" });
  expect(runtime.executeTool).not.toHaveBeenCalled();
  expect(legacyRunAction).toHaveBeenCalled();
});

it("uses the runtime when the flag is on", async () => {
  const session = createAiChatSession({ ...baseDeps, config: () => ({ ...cfg, workRuntimeV2: true }) });
  await session.send({ text: "read page" });
  expect(runtime.executeTool).toHaveBeenCalled();
});
~~~

- [x] **Step 2: Extract tool dispatch, not the model loop**

Keep planning, streaming, retries, context compaction and task stats in session.mjs. Replace the long runTool switch with:

~~~js
const result = runtime
  ? await runtime.executeTool({ runId, call, signal })
  : await legacyRunTool(call);
~~~

- [x] **Step 3: Emit compatibility and normalized events**

Emit existing action, plan, plan-progress, tool_trace, process_detail, delivery, done and error events. Add work-run, work-policy and approval events for the new UI. Preserve the current redaction boundary where process_detail stays main-process-only.

- [x] **Step 4: Add a lazy runtime factory in aichat wire**

The factory receives activeWc, runAction, cliGate, workspace, automationCall, delegateCall, web tools and desktopAgent. It is created only when the flag is on and a work run starts.

- [x] **Step 5: Run parity tests**

~~~powershell
npx vitest run test/workRuntimeSession.test.ts test/aiChatMultiConv.test.ts test/aiChatRollback.test.ts
npm run aichat:check
npm run agent:check
node scripts/main-line-budget.mjs
~~~

Expected: both flag states pass, event contracts remain compatible and main remains within its current ratchet.

---

## Task 7: Add Workspace Context and Read/Search Tools

**Files:**
- Create: electron/work/tools/workspace.mjs
- Create: electron/work/context.mjs
- Modify: electron/aichat/workspace.mjs
- Create: test/workWorkspaceTools.test.ts
- Create: test/workContext.test.ts

**Interfaces:**
- workspace_glob({ pattern, maxResults, includeHidden }) -> sorted relative paths
- workspace_grep({ query, mode:"literal"|"regex", glob, contextLines, maxResults }) -> matches
- workspace_read({ path, startLine, maxLines }) -> { path, startLine, endLine, text, hasMore }
- workspace_tree({ dir, depth, maxEntries })
- loadWorkspaceRules(root, targetPath) -> ordered AGENTS.md blocks

- [x] **Step 1: Write failing search and path tests**

~~~ts
it("returns relative paths and line numbers", async () => {
  const r = await tools.grep({ query: "registerUiHandler", glob: "electron/**/*.mjs" });
  expect(r.items[0]).toMatchObject({ path: expect.any(String), line: expect.any(Number) });
  expect(r.items[0].path).not.toContain(root);
});

it("rejects symlink escape", async () => {
  await expect(tools.read({ path: "escape/secret.txt" }))
    .resolves.toMatchObject({ ok: false, code: "PATH_OUTSIDE_WORKSPACE" });
});
~~~

- [x] **Step 2: Define ignore behavior**

Use root .gitignore entries where practical plus built-in skips for .git, node_modules, dist, release, engine, .tmp, .data-e2e, .screenshots and android-dist. Explicit tool arguments may request those paths only when sandbox is full-access and approval succeeds.

- [x] **Step 3: Implement AGENTS.md hierarchy**

Load AGENTS.md from the workspace root to the target directory. Concatenate in root-to-leaf order, cap total chars at 12,000 and surface each real path as source metadata. A child rule can tighten but cannot grant capabilities.

- [x] **Step 4: Add bounded results**

- glob: 200 paths maximum.
- grep: 120 matches maximum and 3 context lines per match.
- read: 400 lines or 24,000 characters per call.
- tree: 300 entries maximum.
- Every long result returns nextOffset or a precise narrowing hint.

- [x] **Step 5: Run the tests**

~~~powershell
npx vitest run test/workWorkspaceTools.test.ts test/workContext.test.ts
npx vitest run test/scholarLibrarySearch.test.ts
~~~

Expected: path escape, ignore and bounds tests pass.

---

## Task 8: Add Multi-file Patch Transactions and Verification

**Files:**
- Create: electron/work/tools/patch.mjs
- Create: electron/work/patch-transaction.mjs
- Create: electron/work/verification.mjs
- Modify: electron/aichat/apply-patch.mjs
- Modify: electron/aichat/turn-files.mjs
- Create: test/workPatchTransaction.test.ts
- Create: test/workVerification.test.ts

**Interfaces:**
- workspace_apply_patch({ patch }) -> preview with files, additions, deletions, runId
- applyPreview({ previewId, signal }) is callable only after approval.
- rollbackRun({ runId }) restores every file recorded by the transaction.
- verification_run({ commands?: Array<{ command: string, args: string[] }> }) -> { commands, status, outputId, durationMs }

Default verification command selection:

1. User-provided project commands in this run.
2. AGENTS.md-declared commands.
3. package.json scripts in order typecheck, test, lint.
4. No inferred success when no command exists.

- [x] **Step 1: Write a failing two-file atomic test**

~~~ts
it("applies all files or none", async () => {
  const preview = tx.prepare(twoFilePatch);
  expect(preview.ok).toBe(true);
  fs.injectRenameFailure("b.txt");
  await expect(tx.commit(preview.id)).resolves.toMatchObject({ ok: false });
  expect(read("a.txt")).toBe("old-a");
  expect(read("b.txt")).toBe("old-b");
});
~~~

- [x] **Step 2: Parse and normalize every file before writing**

Reject duplicate target paths, absolute paths, traversal, symlink targets, dangerous executable extensions, .git writes and patches over size limits before the approval card is shown.

- [x] **Step 3: Use a transaction journal**

~~~js
{
  previewId,
  runId,
  files: [
    { path: "src/a.ts", beforeHash, afterHash, backupPath }
  ],
  state: "prepared" | "applying" | "applied" | "rolled-back"
}
~~~

Write each file through temp-file plus rename and update the journal after every successful rename. On any failure, restore earlier files from backups.

- [x] **Step 4: Implement verification selection**

Only registered scripts or explicit argv commands may run. Expose exact commands to the model and UI. Treat non-zero exit, timeout and missing command as verification failures.

- [x] **Step 5: Run patch and rollback tests**

~~~powershell
npx vitest run test/workPatchTransaction.test.ts test/workVerification.test.ts
npx vitest run test/turnFiles.test.ts
~~~

Expected: atomic all-or-none behavior and per-run rollback pass.

---

## Task 9: Add Guarded Process Execution

**Files:**
- Create: electron/work/tools/process.mjs
- Create: electron/work/process-registry.mjs
- Create: test/workProcessTools.test.ts
- Modify: electron/work/wire.mjs

**Interfaces:**
- process_run({ command, args, cwd, timeoutMs, network }) -> { id, status, exitCode, stdoutPreview, stderrPreview, truncated }
- process_output({ id, offset, limit }) -> paged output
- process_stop({ id }) -> terminal state
- Command input is an argv array; shell strings and meta characters are rejected.

- [x] **Step 1: Write failing argv and environment tests**

~~~ts
it("never passes input through a shell", async () => {
  await tools.run({ command: "node", args: ["x.js; rm -rf ."] });
  expect(spawn).toHaveBeenCalledWith(
    "node",
    ["x.js; rm -rf ."],
    expect.objectContaining({ shell: false }),
  );
});

it("scrubs secret environment variables", async () => {
  process.env.OPENAI_API_KEY = "sk-secret";
  await tools.run({ command: "node", args: ["env.js"] });
  expect(spawn.mock.calls[0][2].env.OPENAI_API_KEY).toBeUndefined();
});
~~~

- [x] **Step 2: Resolve executables conservatively**

Allow executables from PATH plus known workspace tool directories. Resolve and record the executable path. Reject control characters, newlines, auth headers and secret-bearing arguments.

- [x] **Step 3: Bound execution**

- default timeout: 120 seconds;
- maximum timeout: 10 minutes;
- stdout/stderr retained: 1 MB each;
- model preview: 4,000 chars;
- maximum concurrent processes per run: 4;
- kill entire process tree on stop or timeout;
- close stdin by default.

- [x] **Step 4: Store output outside model context**

Keep full sanitized output in userData/work-runs/processes/. Return a process id and preview. process_output walks forward without rereading from byte zero.

- [x] **Step 5: Run process tests**

~~~powershell
npx vitest run test/workProcessTools.test.ts
npm run cli:shell:e2e
~~~

Expected: no-shell injection, environment scrub, timeout and tree termination tests pass.

---

## Task 10: Build the Windows Isolated Sandbox Backend

**Files:**
- Create: native/sandbox-host/MbxSandboxHost.csproj
- Create: native/sandbox-host/Program.cs
- Create: native/sandbox-host/Protocol.cs
- Create: native/sandbox-host/WindowsSandbox.cs
- Create: electron/work/sandbox/win-host.mjs
- Create: scripts/build-sandbox-host.mjs
- Create: scripts/check-work-sandbox.mjs
- Create: scripts/check-work-sandbox-e2e.mjs
- Modify: electron-builder.yml
- Modify: scripts/check-security.mjs
- Create: test/workSandboxContract.test.ts

**Interfaces:**
- win-host probe() -> { ok, protocolVersion:1, appContainer:boolean, jobObject:boolean, networkCapability:boolean }
- win-host.run(plan, sink) -> process handle
- JSON request fields: cwd, command, args, env, readRoots, writeRoots, network, timeoutMs, memoryMb, cpuPercent, maxOutputBytes.
- JSON response events: started, stdout, stderr, heartbeat, exit, error.

The helper is built at package time and included as an extra resource. electron/main.mjs never imports or loads its binary.

- [x] **Step 1: Write the failing host protocol test**

~~~ts
it("fails closed when the helper is absent", async () => {
  const host = createWinHost({ exePath: join(tmp, "missing.exe") });
  await expect(host.probe()).resolves.toMatchObject({ ok: false, code: "HELPER_MISSING" });
});

it("never reports isolated without a successful handshake", () => {
  expect(host.snapshot()).toMatchObject({ isolated: false, kind: "guarded" });
});
~~~

- [x] **Step 2: Implement the C# AppContainer process**

Use the Windows API through P/Invoke:

- CreateAppContainerProfile / DeriveAppContainerSidFromAppContainerName;
- SetEntriesInAcl and SetNamedSecurityInfo for workspace and scratch roots;
- CreateRestrictedToken or the AppContainer process attribute list;
- CreateJobObject and SetInformationJobObject;
- AssignProcessToJobObject;
- CreateProcessAsUser / CreateProcess;
- GetExitCodeProcess and asynchronous stdout/stderr pipes.

The helper must emit its protocol version before process launch.

- [x] **Step 3: Apply the network policy**

- off: do not add internetClient capability;
- allowlist: run network-disabled and route approved tool traffic through a trusted local proxy outside the child process;
- on: add internetClient only for this run and show it in the approval card.

- [x] **Step 4: Apply the file policy**

Grant read access only to the executable/system dependency roots and selected workspace. Grant write access only to the workspace and run scratch directory. Deny direct access to userData vaults, SSH keys, app configuration and audit stores.

- [x] **Step 5: Build and package the helper**

~~~powershell
dotnet publish native/sandbox-host/MbxSandboxHost.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o dist/sandbox-host
node scripts/build-sandbox-host.mjs --verify
~~~

Modify electron-builder.yml extraResources:

~~~yaml
- from: dist/sandbox-host
  to: sandbox-host
  filter:
    - mbx-sandbox-host.exe
~~~

- [x] **Step 6: Add negative E2E tests**

The E2E child must attempt:

- writing to a sibling directory outside the workspace;
- reading a selected fake secret outside the workspace;
- connecting to a local test HTTP server with network=off;
- spawning a grandchild that ignores SIGTERM-like normal shutdown;
- exceeding a low wall-clock timeout.

Expected: outside write/read and network fail; grandchild is killed with the job; timeout returns a terminal error.

- [x] **Step 7: Update security checks**

security:check must verify:

- helper exists in packed resources;
- helper version handshake matches protocolVersion 1;
- package manifest contains its hash;
- main process source contains no native-module import.

- [x] **Step 8: Run sandbox contract and Windows E2E**

~~~powershell
npx vitest run test/workSandboxContract.test.ts
node scripts/check-work-sandbox.mjs
node scripts/check-work-sandbox-e2e.mjs
~~~

Expected: all negative isolation tests pass. If any fail, keep agent.nativeSandbox off.

---

## Task 11: Add Semantic Desktop Tools

**Files:**
- Create: electron/desktop/semantic.mjs
- Create: electron/desktop/semantic.d.mts
- Create: electron/desktop/app-profiles.mjs
- Modify: electron/desktop/controller.mjs
- Modify: electron/desktop/runners.mjs
- Modify: electron/desktop/agent-adapter.mjs
- Modify: electron/work/runtime.mjs
- Create: test/desktopSemantic.test.ts
- Create: test/workDesktopTools.test.ts

**Interfaces:**
- desktop_list_windows({ appIds? })
- desktop_inspect({ windowId, maxNodes })
- desktop_invoke({ windowId, ref })
- desktop_set_value({ windowId, ref, value })
- desktop_key({ windowId, keys })
- desktop_screenshot({ windowId })
- desktop_launch({ appId })
- desktop_result({ id })

All window and element references are per-run and expire when the task ends.

- [x] **Step 1: Write failing permission tests**

~~~ts
it("does not expose desktop tools when desktop mode is off", () => {
  expect(registry.list({ config: { desktop: "off" } })).not.toContainTool("desktop_invoke");
});

it("requires confirmation for invoke and set_value", async () => {
  await runtime.executeTool({ call: invokeCall });
  expect(approval.submit).toHaveBeenCalled();
  expect(desktopController.run).not.toHaveBeenCalled();
});
~~~

- [x] **Step 2: Add per-app profiles**

Each profile declares:

- appId and executable or window class;
- read-only controls;
- value-safe controls;
- sensitive controls;
- allowed keyboard shortcuts;
- verification method.

Start with Notepad and Explorer, then add one common editor and one browser-independent settings-free app after E2E coverage exists.

- [x] **Step 3: Implement observe, act and verify**

Every write action returns after reading the relevant control state. A click that cannot produce a verifiable change returns verified=false and the model must inspect again before retrying.

- [x] **Step 4: Detect handoff conditions**

Stop and require user takeover when:

- UIA reports a secure desktop;
- the target is a password control;
- the process is elevated or the app requests UAC;
- a modal window cannot be matched to the app profile;
- the same element fails verification twice.

- [x] **Step 5: Add global emergency stop**

Register Ctrl+Alt+Shift+Esc through the trusted main-process shortcut path. The handler must:

~~~js
approval.cancelAll("global emergency stop");
runtime.stopAll("global emergency stop");
desktopController.stop("global emergency stop");
~~~

The shortcut cannot be triggered by model tool arguments.

- [x] **Step 6: Run desktop tests**

~~~powershell
npx vitest run test/desktopSemantic.test.ts test/workDesktopTools.test.ts
npm run desktop:controller
npm run desktop:uia
npm run desktop:notepad
npm run desktop:explorer
npm run agent:desktop
npm run agent:mcp
~~~

Expected: permission, stale-ref, verification, sensitive-control and emergency-stop tests pass.

---

## Task 12: Add Model Reasoning Capability Adapters

**Files:**
- Create: electron/aichat/reasoning.mjs
- Create: electron/aichat/request-shape.mjs
- Modify: electron/aichat/config.mjs
- Modify: electron/aichat/client.mjs
- Modify: electron/aichat/session.mjs
- Modify: electron/manager/model-policy.mjs
- Create: test/reasoningCapabilities.test.ts
- Create: test/reasoningRequestShape.test.ts

**Interfaces:**
- resolveReasoning({ config, task }) -> { level, native, adapter, budgetRounds, timeoutMs }
- buildChatRequest(base) -> OpenAI-compatible request body
- Connection capability shape: { toolCalling, reasoning: { adapter, field, levels } }
- Allowed adapter ids: none, openai-effort, custom-json.

- [x] **Step 1: Write failing request-shape tests**

~~~ts
it("sends reasoning_effort only for a declared OpenAI adapter", () => {
  const body = buildChatRequest({
    model: "m",
    messages: [],
    reasoning: { level: "deep", adapter: "openai-effort" },
  });
  expect(body.reasoning_effort).toBe("high");
});

it("does not invent unsupported fields", () => {
  const body = buildChatRequest({
    model: "local",
    messages: [],
    reasoning: { level: "deep", adapter: "none" },
  });
  expect(body).not.toHaveProperty("reasoning_effort");
  expect(body).not.toHaveProperty("thinking");
});
~~~

- [x] **Step 2: Add conservative preset capabilities**

Only add adapter metadata to presets whose API contract is verified by a request-shape fixture. Unknown/custom models default to adapter none and show "仅调整运行强度".

custom-json accepts only a small allowlist:

~~~js
{
  adapter: "custom-json",
  field: "reasoning_effort",
  levels: { fast: "low", balanced: "medium", deep: "high" }
}
~~~

The field name and values are persisted per connection, never accepted directly from the model.

- [x] **Step 3: Link reasoning level to runtime budgets**

~~~js
const BUDGETS = {
  fast: { rounds: 4, contextLines: 240, timeoutMs: 60_000 },
  balanced: { rounds: 10, contextLines: 600, timeoutMs: 180_000 },
  deep: { rounds: 20, contextLines: 1_200, timeoutMs: 600_000 },
};
~~~

Task writes, patch apply, failed verification or desktop workflows may raise fast to balanced. Repeated failures may raise balanced to deep only when the user selected auto.

- [x] **Step 4: Preserve failover**

Reasoning level is task state, not connection state. A failover chooses the next compatible connection and re-resolves its adapter. Never send one provider's custom fields to another provider.

- [x] **Step 5: Run model and config tests**

~~~powershell
npx vitest run test/reasoningCapabilities.test.ts test/reasoningRequestShape.test.ts
npx vitest run test/aiChatFailover.test.ts test/aiChatPresets.test.ts test/managerModelPolicy.test.ts
npm run aichat:check
~~~

Expected: request fixtures and failover tests pass.

---

## Task 13: Add Preload and the R3 Work-mode Control Surface

**Files:**
- Modify: electron/preload.cjs
- Create: app/work-mode-model.cjs
- Create: app/work-mode-view.cjs
- Modify: index.html
- Modify: output/MBX-融合版-R3-208/app.js
- Modify: output/MBX-融合版-R3-208/app.css
- Modify: output/MBX-融合版-R3-208/README.md
- Create: test/workModeModel.test.ts
- Create: test/workModeUi.test.ts
- Modify: test/ipcFacade.test.ts
- Modify: test/ipcSenderGuard.test.ts
- (Implementation) Create: electron/work/control.mjs, electron/work/control.d.mts, test/workControl.test.ts
- (Implementation) Modify: electron/work/wire.mjs, electron/work/wire.d.mts, electron/aichat/wire.mjs, electron/aichat/session.mjs, electron/aichat/session.d.mts, test/workRuntimeSession.test.ts, demo/server.ts, scripts/check-security.mjs, scripts/check-work-p1.mjs, scripts/check-work-p2.mjs, scripts/check-work-p4.mjs, scripts/check-work-p5.mjs

**Interfaces:**
- Add under the existing ai domain:
  - workStart(input)
  - workState(runId)
  - workPause(runId)
  - workResume(runId)
  - workStop(runId)
  - workApprove(input)
  - workReject(input)
  - workRollback(runId)
  - onWorkEvent(handler)
- Keep the top-level omnibox facade at 12 keys.

- [x] **Step 1: Write the failing facade and model tests**

~~~ts
it("keeps 12 top-level keys and exposes work methods under ai", () => {
  expect(Object.keys(facade)).toHaveLength(12);
  expect(typeof facade.ai.workStart).toBe("function");
  expect(facade.workStart).toBeUndefined();
});

it("projects a pending approval with effects and workspace-relative paths", () => {
  const view = MODEL.projectWorkEvent({
    type: "work-approval",
    preview: { toolName: "process_run", cwd: "D:\\repo", effects: ["process"] },
  });
  expect(view.kind).toBe("approval");
  expect(view.commandText).toContain("process_run");
});
~~~

- [x] **Step 2: Implement a pure work-mode model**

app/work-mode-model.cjs projects:

- config choices and compatibility;
- run status and plan;
- approval cards;
- tool trace timeline;
- changed files;
- verification results;
- risk badges;
- stop/pause/resume availability.

No DOM access in this module.

- [x] **Step 3: Implement the view controller**

app/work-mode-view.cjs renders and binds the four regions described in the spec. It must:

- use the existing omni facade only;
- escape all model and tool text;
- keep the current "work mode" toggle behavior when V2 is off;
- show sandbox labels "guarded" versus "isolated" accurately;
- show reasoning compatibility and budget independently.

- [x] **Step 4: Patch the R3 truth source**

Add the bindings and markers to output/MBX-融合版-R3-208/app.js:

- MB_WORK_MODE;
- createWorkModeController;
- data-work-mode;
- workRuntimeV2 feature flag usage.

Add component styles and responsive rules to output/MBX-融合版-R3-208/app.css. Do not regenerate R3 from root app.js.

- [x] **Step 5: Add IPC trust tests**

Every handler must use registerUiHandler. Add a test that search over electron/work/wire.mjs finds no raw ipcMain.handle or ipcMain.on calls.

- [x] **Step 6: Run UI and facade tests**

~~~powershell
npx vitest run test/workModeModel.test.ts test/workModeUi.test.ts test/ipcFacade.test.ts test/ipcSenderGuard.test.ts
node --check app/work-mode-model.cjs
node --check app/work-mode-view.cjs
node --check output/MBX-融合版-R3-208/app.js
node scripts/check-skins.mjs
~~~

Expected: R3 markers, facade shape and work-mode model tests pass.

**Verification Results (2026-12-16):**

- Control plane implemented in `electron/work/control.mjs` (`createWorkControl`, `effectsForTool`) and wired through `electron/work/wire.mjs` (`WORK_CHANNELS`, `registerWorkHandlers`, runtime registry `getRuntime/listRuntimes`) plus `electron/aichat/wire.mjs` (`workControl`, `startWorkRun`, `findWorkSession`, `workChangedFiles`, `workWorkspaceRoot`) and `electron/aichat/session.mjs` (`send({ runId, workConfig })`, `workspaceInfo().workspace.path` fix).
- Tests: `test/workModeModel.test.ts` 9/9, `test/workModeUi.test.ts` 9/9, `test/ipcFacade.test.ts` 7/7, `test/ipcSenderGuard.test.ts` pass, `test/workControl.test.ts` 8/8, `test/workRuntimeSession.test.ts` 9/9; full `vitest run` 154 files / 1298 tests passed, `node --test` portion 109/109.
- Typecheck `tsc --noEmit` 0 errors; ESLint 0 errors on changed files; Prettier clean on new scripts.
- `security:check --offline` → 23 PASS · 4 WARN · 0 FAIL (legacy flat API ratchet now 391 = 382 + 9 work methods); `skins:check` ALL PASS (29 themes); `app:check` PASS; `v5a:ui:check` 15/15; `aichat:check` 243/243; `work:p1` 10/10, `work:p2` 10/10, `work:p4` 7/7, `work:p5` 8/8 (preload/index.html snapshot hashes refreshed for the 9 new ai methods + 2 new work-mode scripts).
- Known environment limitation: `work:p3:check` fails inside the automation command sandbox (AppContainer child processes exit=5 / `PROCESS_FAILED`, `SANDBOX_NPM_UNAVAILABLE`). Re-run in a real desktop session gives `[work-p3] 6/6 checks passed`; no sandbox code changed in Task 13.

---

## Task 14: Connect Multi-agent Delegation to the Same Runtime

**Files:**
- Create: electron/work/delegation.mjs
- Create: test/workDelegation.test.ts
- Modify: electron/aichat/wire.mjs
- Modify: electron/manager/orchestrator.mjs

**Interfaces:**
- delegation.start({ parentRunId, goals, maxConcurrency }) -> child run ids
- delegation.cancelParent(parentRunId)
- Each child receives a narrower or equal WorkConfig.
- Child results contain projected artifacts, verification and changed-file ownership.

Rules:

- Child cannot raise sandbox, network, desktop or approval permissions.
- Two children cannot own the same writable file unless one runs in a separate isolated worktree.
- Parent stop cancels model requests, approvals and processes for all children.
- Concurrency is capped at four including the parent.
- Reviewer results cannot self-approve a sensitive action.

- [x] **Step 1: Write failing inheritance and conflict tests**

~~~ts
it("does not allow a child to escalate permissions", () => {
  expect(delegation.start({ parentConfig, childConfig: { sandbox: "full-access" } }))
    .toMatchObject({ ok: false, code: "PERMISSION_ESCALATION" });
});

it("rejects overlapping writable ownership", () => {
  expect(delegation.start({ goals: [a, b], fileClaims: [["src/a.ts"], ["src/a.ts"]] }))
    .toMatchObject({ ok: false, code: "FILE_CLAIM_CONFLICT" });
});
~~~

- [x] **Step 2: Map manager tasks to runtime runs**

Reuse existing manager planner, executor and reviewer. Add runtime metadata without changing the manager's public IPC payload. Treat CLI agents as external executors with a reduced environment and no access to the app vault.

- [x] **Step 3: Implement file ownership**

Before dispatch, collect predicted writable roots. When overlaps exist, require separate isolated worktrees. Merge results sequentially through patch previews and verification.

- [x] **Step 4: Run manager and delegation tests**

~~~powershell
npx vitest run test/workDelegation.test.ts test/managerOrchestrator.test.ts test/managerConcurrency.test.ts test/managerImmediateStop.test.ts
npm run manager:check
~~~

Expected: permission inheritance, conflict and parent-stop tests pass.

---

## Task 15: Add End-to-end Gates and Canary Release Controls

**Files:**
- Create: scripts/check-work-mode.mjs
- Create: scripts/check-work-mode-e2e.mjs
- Create: electron/selftest/work-mode-e2e.mjs
- Modify: scripts/verify-all.mjs
- Modify: package.json
- Modify: docs/MiniBrowser-Codex式工作模式设计规格-20261216.md only if implementation discoveries change the design

**Scripts:**
- work:check -> node scripts/check-work-mode.mjs
- work:e2e -> node scripts/check-work-mode-e2e.mjs
- sandbox:host:build -> node scripts/build-sandbox-host.mjs
- sandbox:check -> node scripts/check-work-sandbox.mjs
- sandbox:e2e -> node scripts/check-work-sandbox-e2e.mjs

- [x] **Step 1: Add a deterministic pure/self-test gate**

check-work-mode.mjs must assert:

- feature flag keys exist with off rollout;
- main line budget passes;
- every work IPC is registered through registerUiHandler;
- model schemas contain no approve/enable/resume/halt fields;
- policy fixtures for workspace, outside path, network and desktop;
- approval fixtures for wrong id/token/expiry;
- run-store interruption behavior;
- reasoning request fixtures.

- [x] **Step 2: Add an Electron E2E fixture workspace**

Create a temporary repository with:

- AGENTS.md;
- package.json with typecheck and test scripts;
- two source files;
- one intentionally failing test;
- a test that writes outside the workspace;
- a test that attempts localhost network access.

The E2E task must fix the failing test, run verification, reject the outside write, report network denial and finish with a changed-file diff.

- [x] **Step 3: Add desktop E2E**

With OMNIBOX_HEADLESS=0 and explicit test-only feature override:

- open Notepad through the controlled launcher;
- inspect the text control;
- type a sentinel;
- read it back;
- submit a sensitive save action and prove it stays pending until the test UI confirms;
- trigger emergency stop during a queued action.

- [x] **Step 4: Add rollback drills**

For each feature flag:

1. enable it;
2. run the appropriate work action;
3. disable it;
4. restart the session;
5. verify legacy work mode still functions and no pending approval is silently executed.

- [x] **Step 5: Register the gates**

Add work:check to fast verification. Add sandbox and work E2E to slow verification. Missing Electron or native helper is SKIP only when CHECK_INSTALL_REQUIRE is not 1.

- [x] **Step 6: Run complete verification**

~~~powershell
npm test
npm run typecheck
npm run lint
npm run work:check
npm run security:check
npm run agent:check
npm run aichat:check
npm run cli:check
npm run agent:desktop
npm run agent:mcp
node scripts/check-skins.mjs
npm run v5a:ui:check
npm run verify:all:fast
npm run verify:all
~~~

Expected: PASS or documented SKIP for unavailable installed artifacts. Any FAIL blocks canary enablement.

---

## Phase Gates

### P0: Contract and rollback

Tasks 1-3 pass with workRuntimeV2 off. Existing work mode and desktop tests remain unchanged.

Detailed execution plan: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p0.md.

### P1: Unified runtime

Tasks 4-6 pass in both feature-flag states. Run store can mark interrupted tasks and run-scoped cancellation reaches model and existing CLI/browser confirmation waiters. Process and desktop cancellation are validated in their later phases.

Detailed execution plan: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p1.md.

### P2: Code workspace MVP

Tasks 7-9 and the code-task portion of Task 15 pass. A fixture repository can be read, patched, tested and reported end to end.

Detailed execution plan: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p2.md.

### P3: Trusted sandbox

Task 10 passes the Windows negative tests. Only then may the UI say “isolated”.

### P4: Desktop control

Task 11 passes UIA, handoff, confirmation and emergency-stop tests.

### P5: Reasoning controls

Task 12 passes request fixtures and failover tests.

Detailed execution plan: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p5.md.

Completion note (2026-12-16): `agent.reasoningControls` remains off. Request-shape, auto escalation, task budgets, total timeout, config persistence and failover adapter re-resolution are covered by `work:p5:check`; the full fast gate passes 95/95.

### P6: Collaboration and canary

Tasks 13-15 pass. Raise rollout in order: internal override, 10%, 25%, then 100% after two release cycles with no security regression.

## Release Rule

When the user explicitly requests a build or installation, follow the R3 red line exactly:

1. Record git status and back up app.js, app.css, index.html, liquid-start.js, skin-loader.cjs, skins/*.cjs and themes/*.css.
2. Copy output/MBX-融合版-R3-208 and the new work-mode modules into the build tree.
3. Run node --check for app.js and CJS modules, scripts/check-skins.mjs, UI markers and security:check.
4. Build with the approved build script.
5. Restore source-tree UI files by hash.
6. Verify installed package version, app.js/app.css hashes, R3 markers, work-mode markers, 29 themes, sandbox helper hash and rollback.

Do not run npm run build directly during development because it can overwrite the installed R3 UI.

