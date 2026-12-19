# Codex-like Work Mode P1 Implementation Plan

> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。依据：
> 文档自带 Implementation status：P1 于 2026-12-16 完成（Task 0–9 测试、npm test 与 verify:all:fast 通过）+ 任务表第 0 节基线。
> 本文档无 U1–U4 阻塞项（55 个 Step 全部按完成回填）；原始未回填版本已备份至 `.workbuddy/backups/plans-original-before-u9-20261217/`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking. Do not dispatch sub-agents unless the user or repository instructions explicitly authorize delegation.

**Goal:** Add a feature-flagged unified work runtime that records durable run state, routes existing tools through one registry, funnels approvals through the existing security gate, and preserves the current tool schemas, event contract and user-visible behavior.

**Architecture:** Keep the model streaming loop in electron/aichat/session.mjs. Extract tool definitions and dispatch into shared modules, wrap existing handlers in electron/work/tool-registry.mjs, persist projected state in electron/work/run-store.mjs, and let electron/work/runtime.mjs decide allow, confirm or deny before invoking the shared dispatcher. The existing path remains the fallback until agent.workRuntimeV2 is deliberately enabled.

**Tech Stack:** Node.js >= 22, pure ESM JavaScript, Vitest, existing cliGate and desktop controller, existing aichat event stream, feature flags, JSON atomic persistence.

**Spec:** docs/MiniBrowser-Codex式工作模式设计规格-20261216.md

**Master plan:** docs/superpowers/plans/2026-12-16-codex-like-work-mode.md

**P0 plan:** docs/superpowers/plans/2026-12-16-codex-like-work-mode-p0.md

> **Implementation status:** Complete on 2026-12-16. Task 0–9 passed focused tests, full npm test and verify:all:fast. The runtime remains rollout 0 and is enabled only through explicit local feature override.

## P1 Definition of Done

P1 is complete only when all of these are true:

- agent.workRuntimeV2 remains rollout 0.
- The legacy and V2 paths use the same tool definitions and handlers.
- Opening V2 for a task creates a durable run record with status transitions, plan and projected tool trace.
- Stopping a task cancels model work, run-scoped approval waiters and the active run state.
- Restarting the app marks previously running work as interrupted rather than replaying side effects.
- Existing confirmation gates remain the only place a user can approve a write.
- A model cannot approve, enable, resume or halt its own work.
- Existing tool names and JSON schemas are unchanged.
- Existing user-visible event names and ordering remain unchanged for representative browser, workspace, web, patch, CLI, automation and delegation tools.
- Work-store failures do not block a user task; policy and approval failures do.
- New runtime modules remain free of Electron and ipcMain imports.
- electron/preload.cjs, app.js, index.html, app.css and R3 UI assets are unchanged.
- electron/main.mjs grows by no more than three lines and remains under the line ratchet.
- npm run work:p1:check, npm test, npm run typecheck, relevant compatibility gates and npm run verify:all:fast pass.

## Global Constraints

- Start with git status and preserve all unrelated working-tree changes.
- Do not enable agent.workRuntimeV2 in production or set a user override.
- Do not add new model tools, file editing, shell execution or desktop semantic actions in P1.
- Do not add IPC or renderer controls in P1.
- Keep electron/preload.cjs, app.js, index.html, app.css and output/MBX-融合版-R3-208 unchanged.
- Keep main-process imports limited to electron and node:*.
- All approval confirmation remains trusted-UI only.
- No tool result or raw command should enter the durable run store.
- Keep existing cliGate, desktop controller and action-layer security semantics intact.
- Do not commit or push unless the user explicitly requests it.
- Use TDD for every behavior. Run the failing test before implementation.

---

## Task 0: Record the P1 Baseline

**Files:**
- Read only: electron/work/
- Read only: electron/aichat/session.mjs
- Read only: electron/aichat/wire.mjs
- Read only: electron/cli/gate.mjs
- Read only: electron/desktop/controller.mjs
- Evidence: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p1.md

- [x] **Step 1: Record worktree state**

~~~powershell
git status --short
git branch --show-current
git rev-parse --show-toplevel
~~~

Expected: record all pre-existing changes. Do not clean or revert them.

- [x] **Step 2: Capture UI and preload hashes**

~~~powershell
Get-FileHash electron/preload.cjs,app.js,index.html,app.css,output/MBX-融合版-R3-208/app.js,output/MBX-融合版-R3-208/app.css -Algorithm SHA256
~~~

Expected: these hashes must be unchanged at P1 completion.

- [x] **Step 3: Capture main line budget**

~~~powershell
node scripts/main-line-budget.mjs
~~~

Expected: record the current main.mjs line count and remaining budget.

- [x] **Step 4: Run P0 and baseline gates**

~~~powershell
npm run work:p0:check
npm run flags:check
npm run aichat:check
npm run agent:check
npm run cli:check
npm test
~~~

Expected: all commands pass before P1 changes. Save any pre-existing failure.

---

## Task 1: Add Strict Tool Argument Shaping

**Files:**
- Create: electron/work/argument-shape.mjs
- Create: electron/work/argument-shape.d.mts
- Create: test/workArgumentShape.test.ts

- [x] **Step 1: Write failing schema-shaping tests**

~~~ts
import { describe, expect, it } from "vitest";
import { shapeArguments } from "../electron/work/argument-shape.mjs";

const schema = {
  type: "object",
  properties: {
    path: { type: "string" },
    limit: { type: "number" },
    options: {
      type: "object",
      properties: { mode: { type: "string", enum: ["read", "write"] } },
      required: ["mode"],
      additionalProperties: false,
    },
  },
  required: ["path"],
  additionalProperties: false,
};

describe("shapeArguments", () => {
  it("keeps known fields and strips no required values", () => {
    expect(shapeArguments(schema, { path: "a", limit: 2 })).toEqual({
      ok: true,
      value: { path: "a", limit: 2 },
    });
  });

  it("rejects unknown top-level and nested fields", () => {
    expect(shapeArguments(schema, { path: "a", approve: true }))
      .toMatchObject({ ok: false, code: "UNKNOWN_FIELD" });
    expect(shapeArguments(schema, {
      path: "a",
      options: { mode: "read", token: "x" },
    })).toMatchObject({ ok: false, code: "UNKNOWN_FIELD" });
  });

  it("rejects missing required fields and wrong types", () => {
    expect(shapeArguments(schema, {})).toMatchObject({ ok: false, code: "MISSING_FIELD" });
    expect(shapeArguments(schema, { path: 2 })).toMatchObject({
      ok: false,
      code: "BAD_TYPE",
    });
  });

  it("enforces array item and enum constraints", () => {
    expect(shapeArguments({
      type: "object",
      properties: {
        formats: { type: "array", items: { type: "string", enum: ["md", "pdf"] } },
      },
      additionalProperties: false,
    }, { formats: ["md", "docx"] })).toMatchObject({ ok: false, code: "BAD_ENUM" });
  });
});
~~~

- [x] **Step 2: Run the failing test**

~~~powershell
npx vitest run test/workArgumentShape.test.ts
~~~

Expected: FAIL because electron/work/argument-shape.mjs does not exist.

- [x] **Step 3: Implement the supported JSON-schema subset**

Support:

- object with properties, required and additionalProperties=false;
- string, number, boolean and array;
- enum;
- array items;
- nested object schemas.

Reject every unsupported schema keyword at registration time rather than silently accepting it.

Legacy tool schemas that contain intentionally broad branches must use a tool-specific shape function instead of weakening the generic shaper. The model-facing schema still remains unchanged.

- [x] **Step 4: Cap shape output**

~~~js
const LIMITS = Object.freeze({
  depth: 6,
  objectKeys: 64,
  arrayItems: 200,
  stringChars: 64_000,
});
~~~

Return BAD_ARGS when any bound is exceeded.

- [x] **Step 5: Run the argument-shape tests**

~~~powershell
npx vitest run test/workArgumentShape.test.ts
node --check electron/work/argument-shape.mjs
~~~

Expected: all tests pass.

---

## Task 2: Implement the Durable Run Store

**Files:**
- Create: electron/work/run-store.mjs
- Create: electron/work/run-store.d.mts
- Create: test/workRunStore.test.ts

**Interfaces:**
- createRunStore({ dir, fs = node:fs, now, log })
- init()
- createRun({ runId, convId, turnId, goalPreview, config })
- update(runId, patch)
- appendEvent(runId, event)
- finish(runId, { status, errorCode })
- get(runId)
- list({ convId, status, limit })
- markInterrupted()

Storage:

~~~text
userData/work-runs/
  index.json
  runs/<runId>.json
  events/<runId>.jsonl
~~~

Stored run:

~~~js
{
  version: 1,
  runId,
  convId,
  turnId,
  goalPreview,
  status,
  config,
  plan,
  stepIndex,
  toolCalls,
  approvals,
  errorCode,
  createdAt,
  updatedAt
}
~~~

- [x] **Step 1: Write failing persistence tests**

~~~ts
it("writes atomically and reloads a run", () => {
  const store = createRunStore({ dir, fs, now });
  const run = store.createRun({
    runId: "r1",
    convId: "c1",
    turnId: "t1",
    goalPreview: "检查页面",
    config,
  });
  expect(createRunStore({ dir, fs, now }).get(run.runId)).toMatchObject({
    runId: "r1",
    status: "running",
  });
});

it("does not overwrite a terminal status", () => {
  store.finish("r1", { status: "done" });
  store.update("r1", { status: "running" });
  expect(store.get("r1").status).toBe("done");
});

it("marks stale running rows interrupted", () => {
  const next = createRunStore({ dir, fs, now });
  expect(next.get("r1").status).toBe("interrupted");
});
~~~

- [x] **Step 2: Run the failing tests**

~~~powershell
npx vitest run test/workRunStore.test.ts
~~~

Expected: FAIL because run-store.mjs does not exist.

- [x] **Step 3: Add atomic replacement**

~~~js
function writeJsonAtomic(file, value, fs) {
  const temp = file + ".tmp-" + process.pid;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(temp, file);
}
~~~

- [x] **Step 4: Enforce projection and retention**

- Keep at most 100 run bodies.
- Keep at most 2,000 projected events per run.
- Store argument hashes and tool names, never raw arguments.
- Cap goalPreview at 200 characters.
- Cap each event JSON at 8 KB.
- Delete terminal run bodies older than 30 days; retain aggregate counts.
- Corrupt run files are skipped without affecting the current conversation.

- [x] **Step 5: Add event redaction**

Allowed event fields:

~~~js
["type", "at", "round", "tool", "argHash", "ok", "code", "chars", "ms", "approvalId"]
~~~

Unknown event fields are removed before persistence.

- [x] **Step 6: Run the run-store suite**

~~~powershell
npx vitest run test/workRunStore.test.ts
node --check electron/work/run-store.mjs
~~~

Expected: atomic reload, terminal-state, interruption, projection and retention tests pass.

---

## Task 3: Add Run-Scoped Approval Support to the Existing Gate

**Files:**
- Modify: electron/cli/gate.mjs
- Create: electron/work/approval.mjs
- Create: electron/work/approval.d.mts
- Create: test/workApproval.test.ts
- Modify: scripts/check-cli-anything.mjs

**Interfaces:**
- Existing cliGate receives an optional runId.
- cliGate.cancelRun(runId, reason) rejects only approvals owned by that run.
- createWorkApproval({ cliGate, onEvent, now }) provides:
  - submitAwait(task, { signal, timeoutMs })
  - submitPending(task)
  - cancelRun(runId, reason)
  - result(id)
  - state()

**Compatibility rule:** cli:confirm remains the only UI confirmation path. No model-facing tool can call confirm, cancelRun or set approved=true.

- [x] **Step 1: Write failing run isolation tests**

~~~ts
it("cancels only pending entries owned by the stopped run", async () => {
  const a = gate.submit({ ...writeTask, runId: "r1", origin: "a" });
  const b = gate.submit({ ...writeTask, runId: "r2", origin: "b" });
  gate.cancelRun("r1", "user stop");
  expect(gate.result(a.id)).toMatchObject({ code: "ABORTED" });
  expect(gate.result(b.id)).toMatchObject({ state: "pending" });
});

it("does not expose confirmation fields to model tools", () => {
  expect(JSON.stringify(TOOL_DEFS)).not.toMatch(/"approve"|"approved"|"token"|"halt"/);
});
~~~

- [x] **Step 2: Add runId to gate entries and projections**

Update pendingView, pending events, audit records and result records. Extra runId is additive and ignored by current UI.

- [x] **Step 3: Implement targeted cancellation**

~~~js
function cancelRun(runId, reason = "任务停止") {
  const key = String(runId || "");
  if (!key) return { ok: false, code: "NO_RUN_ID" };
  for (const [id, entry] of [...pendings]) {
    if (entry.runId !== key) continue;
    dropPending(id);
    settle(id, { ok: false, id, code: "ABORTED", msg: reason });
    emit({ type: "cli-confirm", phase: "done", id, ok: false, runId: key });
  }
  return { ok: true, cancelled: true, runId: key };
}
~~~

- [x] **Step 4: Implement the approval facade**

submitAwait must:

1. call cliGate.submit;
2. return immediately if submit fails;
3. wait for terminal state with the caller signal;
4. project only code, msg, text, id, confirmed and note.

submitPending returns the current gate pending payload unchanged except projected metadata.

- [x] **Step 5: Run gate and approval tests**

~~~powershell
npx vitest run test/workApproval.test.ts
npm run cli:check
npm run desktop:controller
npm run agent:desktop
~~~

Expected: existing gate security tests remain green and run isolation passes.

---

## Task 4: Extract Existing Tool Definitions and Dispatch

**Files:**
- Create: electron/aichat/tool-definitions.mjs
- Create: electron/aichat/tool-definitions.d.mts
- Create: electron/aichat/tool-dispatch.mjs
- Create: electron/aichat/tool-dispatch.d.mts
- Modify: electron/aichat/session.mjs
- Create: test/aichatToolDefinitionParity.test.ts
- Create: test/aichatToolDispatchParity.test.ts

**Required moves:**

- DELEGATE_TOOL_DEF
- TOOL_DEFS
- PLAN_TOOL_DEF
- MEMORY_TOOL_DEFS
- S3_TOOL_DEFS
- WEB_TOOL_DEFS
- WORKSPACE_TOOL_DEFS
- DOC_TOOL_DEFS
- AUTOMATION_TOOL_DEFS
- CLI_TOOL_DEFS re-export
- tool-to-action mapping
- dispatch branches for workspace, memory, web, apply_patch, delegate, automation, document save, CLI and browser actions

session.mjs re-exports existing constants so existing imports and static checks do not break.

- [x] **Step 1: Freeze the legacy definitions before moving code**

Create a test fixture by serializing the current exported definitions:

~~~ts
const before = {
  TOOL_DEFS,
  PLAN_TOOL_DEF,
  MEMORY_TOOL_DEFS,
  S3_TOOL_DEFS,
  WEB_TOOL_DEFS,
  WORKSPACE_TOOL_DEFS,
  DOC_TOOL_DEFS,
  AUTOMATION_TOOL_DEFS,
  CLI_TOOL_DEFS,
};
expect(JSON.stringify(after)).toBe(JSON.stringify(before));
~~~

The checked-in fixture must be stable JSON, not source-text matching.

- [x] **Step 2: Run the parity test before extraction**

~~~powershell
npx vitest run test/aichatToolDefinitionParity.test.ts
~~~

Expected: fixture generation passes before the move.

- [x] **Step 3: Move definitions without changing schema**

Keep names, descriptions, parameter keys and array ordering exactly as they are. The new module must not import Electron.

- [x] **Step 4: Implement one shared dispatcher**

~~~js
export function createToolDispatcher(deps) {
  return {
    async execute(call, context) {
      // Same branches and ordering as the current session runTool switch.
    }
  };
}
~~~

Session creates one dispatcher per conversation. The dispatcher receives current turnId and AbortSignal through context rather than closing over session internals.

- [x] **Step 5: Preserve browser risk and timeout behavior**

Keep classifyBrowserRisk and the existing 30 second tool timeout semantics. Existing browserActionGate remains the approval executor.

- [x] **Step 6: Run dispatch parity tests**

~~~powershell
npx vitest run test/aichatToolDispatchParity.test.ts
npm run aichat:check
~~~

Expected: all representative tools call the same dependencies with the same projected result and error code.

---

## Task 5: Implement the Unified Tool Registry

**Files:**
- Create: electron/work/tool-registry.mjs
- Create: electron/work/tool-registry.d.mts
- Create: electron/work/tool-descriptors.mjs
- Create: test/workToolRegistry.test.ts

**Interfaces:**
- createToolRegistry({ policy, approval, events, log })
- register({
    definition,
    modelDefinition,
    shape,
    handler,
    project,
    policyHint(args, context),
    approvalMode: "none" | "await" | "pending" | "legacy-gate"
  })
- list(config)
- shape(name, args)
- execute({ runId, call, context, signal })

Registration is immutable after seal().

definition is the strict shadow descriptor used by policy and argument shaping. modelDefinition is the exact legacy OpenAI schema sent to the model. The two schemas must have the same name and property keys; modelDefinition may omit additionalProperties only when the frozen legacy fixture does.

- [x] **Step 1: Write failing registry tests**

~~~ts
it("does not execute a policy-denied handler", async () => {
  const result = await registry.execute({
    runId: "r1",
    call: { name: "desktop_invoke", args: {} },
  });
  expect(result).toMatchObject({ ok: false, code: "DESKTOP_DISABLED" });
  expect(handler).not.toHaveBeenCalled();
});

it("shapes arguments before policy and handler", async () => {
  const result = await registry.execute({
    runId: "r1",
    call: { name: "workspace_read", args: { path: 1, approve: true } },
  });
  expect(result).toMatchObject({ ok: false, code: "BAD_ARGS" });
  expect(policy.decide).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});

it("rejects duplicate and unknown tools after seal", async () => {
  expect(registry.register(duplicate)).toMatchObject({ ok: false, code: "DUPLICATE_TOOL" });
  expect(await registry.execute({ call: { name: "unknown", args: {} } }))
    .toMatchObject({ ok: false, code: "UNKNOWN_TOOL" });
});
~~~

- [x] **Step 2: Implement registration order**

For every call:

1. find tool;
2. shape arguments;
3. build policy invocation;
4. call policy.decide;
5. deny returns without handler;
6. confirm uses the declared approval mode;
7. allow invokes handler;
8. project result;
9. emit projected trace.

- [x] **Step 3: Define compatibility descriptors for existing tools**

Build strict shadow definitions with additionalProperties=false while preserving the exact modelDefinition exposed to the model. Existing dedicated shapers such as shapeAutomationArgs and shapeDelegateArgs remain authoritative for their tools.

Map:

- plan -> task read;
- browser read actions -> browser.read;
- click/type -> browser.write;
- workspace tools -> fs.read;
- doc_save -> fs.write;
- memory tools -> external.read;
- web tools -> network;
- apply_patch -> fs.write;
- CLI read branches -> external.read;
- CLI run/batch -> legacy-gate;
- automation and delegation -> legacy-gate;
- desktop tools -> desktop effects, hidden while desktop=off.

Only descriptors listed here may use legacy-gate in P1.

- [x] **Step 4: Never double-confirm legacy tools**

For approvalMode=legacy-gate, the policy stage records the decision but does not submit a second approval. The existing handler gate remains authoritative.

- [x] **Step 5: Run registry tests**

~~~powershell
npx vitest run test/workToolRegistry.test.ts
node --check electron/work/tool-registry.mjs
~~~

Expected: shape-before-policy, deny-before-handler, approval, projection and immutability tests pass.

- [x] **Step 6: Treat explicit network selection as task preapproval**

For P1, config.network=on is derived only from the user's existing webSearchEnabled switch. Update the P0 policy test and behavior so a declared public host with network=on is allowed by policy; loopback, IP literals and metadata targets remain denied. This avoids adding a second network confirmation to the existing user-visible workflow.

---

## Task 6: Implement the Work Runtime Coordinator

**Files:**
- Create: electron/work/runtime.mjs
- Create: electron/work/runtime.d.mts
- Create: electron/work/events.mjs
- Create: test/workRuntime.test.ts

**Interfaces:**
- createWorkRuntime({ runStore, registry, approval, events, now })
- begin({ runId, convId, turnId, goalPreview, config }) -> run
- executeTool({ runId, call, context, signal }) -> projected tool result
- pause(runId), resume(runId)
- finish(runId, { status, errorCode })
- stop(runId, reason)
- state(runId)
- markInterrupted()

Runtime is a coordinator, not a second model loop. Session remains responsible for model calls, tool-round budgets and final answer generation.

- [x] **Step 1: Write failing runtime lifecycle tests**

~~~ts
it("moves running -> waiting -> running during approval", async () => {
  const pending = runtime.executeTool({ runId, call, signal });
  expect(runtime.state(runId).status).toBe("waiting-approval");
  approval.resolve();
  await pending;
  expect(runtime.state(runId).status).toBe("running");
});

it("stop cancels approvals and prevents later handlers", async () => {
  const pending = runtime.executeTool({ runId, call, signal });
  runtime.stop(runId, "user");
  expect(await pending).toMatchObject({ ok: false, code: "ABORTED" });
  expect(handler).not.toHaveBeenCalled();
});

it("store failure is fail-open for the task", async () => {
  runStore.update.mockImplementation(() => { throw new Error("disk"); });
  await expect(runtime.executeTool({ runId, call })).resolves.toMatchObject({ ok: true });
});
~~~

- [x] **Step 2: Map runtime statuses**

~~~js
const STATUS = Object.freeze({
  PREPARING: "preparing",
  RUNNING: "running",
  PAUSED: "paused",
  WAITING_APPROVAL: "waiting-approval",
  DONE: "done",
  FAILED: "failed",
  INTERRUPTED: "interrupted",
  STOPPED: "stopped",
});
~~~

- [x] **Step 3: Add fail-open and fail-closed boundaries**

- Store and event persistence errors: log, continue.
- Invalid config, policy deny, approval rejection and cancellation: stop/return error.
- Tool handler errors: project into the normal tool error result expected by session.
- Unexpected runtime bugs: return RUNTIME_FAILED rather than letting the renderer hang.

- [x] **Step 4: Project events through events.mjs**

Allowed runtime events:

- run-start;
- run-status;
- tool-start;
- tool-end;
- approval-pending;
- approval-result;
- plan-update;
- run-end.

No raw arguments or tool result text enter the run store.

- [x] **Step 5: Run runtime tests**

~~~powershell
npx vitest run test/workRuntime.test.ts
node --check electron/work/runtime.mjs
~~~

Expected: lifecycle, cancellation and failure-isolation tests pass.

---

## Task 7: Integrate the Runtime Behind agent.workRuntimeV2

**Files:**
- Modify: electron/aichat/session.mjs
- Modify: electron/aichat/wire.mjs
- Modify: electron/main.mjs by no more than three lines
- Create: test/workRuntimeSession.test.ts
- Modify: test/mainSplitContract.test.ts only to record the approved small wiring if needed

**Feature callback:**
- registerAiChat receives isFeatureEnabled(key).
- The callback is lazy because the flag manager is initialized after registerAiChat.
- Only agent.workRuntimeV2 is read in P1.

- [x] **Step 1: Write failing flag-path tests**

~~~ts
it("uses the old path when the flag is off", async () => {
  await session.send({ text: "打开页面" });
  expect(workRuntime.begin).not.toHaveBeenCalled();
  expect(dispatcher.execute).toHaveBeenCalled();
});

it("uses the runtime path when the flag is on", async () => {
  await session.send({ text: "打开页面" });
  expect(workRuntime.begin).toHaveBeenCalledOnce();
  expect(workRuntime.executeTool).toHaveBeenCalled();
});
~~~

- [x] **Step 2: Build the run configuration from existing state**

~~~js
{
  workspaceRoot: workspace?.info()?.workspace || scratchDir,
  sandbox: "workspace-write",
  approval: "on-risk",
  network: cfg.webSearchEnabled ? "on" : "off",
  desktop: "off",
  reasoning: "auto",
}
~~~

If the user has no workspace, use a per-window scratch directory under userData/work-scratch. It is only a safe path anchor for browser-only tasks.

- [x] **Step 3: Begin and finish the run**

Begin after the model config is validated and before the first tool round when any tool is available:

~~~js
const runtimeEligible =
  workEnabled ||
  workspacePossible ||
  deps.config()?.webSearchEnabled === true;
~~~

Finish as:

- done on normal completion;
- stopped on signal.abort;
- failed with error code on exception;
- interrupted on process restart and next initialization.

- [x] **Step 4: Route tool execution through one line**

~~~js
const result = useWorkRuntime
  ? await deps.workRuntime.executeTool({ runId, call, context, signal })
  : await dispatcher.execute(call, context);
~~~

Do not alter the existing action, tool_trace, process_detail, delivery, done or error event emitters in this task.

- [x] **Step 5: Wire pause, resume and stop**

- pause: mark the run paused after the current tool returns;
- resume: mark running;
- stop: abort model request, call runtime.stop, then call approval.cancelRun;
- clear/rollback while idle: finish an orphan run if one exists.

- [x] **Step 6: Add the lazy feature callback in main**

Use one property line in the existing registerAiChat call:

~~~js
isFeatureEnabled: (key) => product.p3.flags.isEnabled(key),
~~~

The callback must not be invoked until a send begins. Remove any temporary environment-only enable path from tests.

- [x] **Step 7: Run parity and lifecycle tests**

~~~powershell
npx vitest run test/workRuntimeSession.test.ts
npx vitest run test/aiChatMultiConv.test.ts test/aiChatRollback.test.ts test/aiChatPauseUI.test.ts
node scripts/main-line-budget.mjs
npm run aichat:check
~~~

Expected: both flag paths pass, event sequences are equal and main stays within the ratchet.

---

## Task 8: Prove Representative Tool Parity

**Files:**
- Create: test/workRuntimeToolParity.test.ts
- Modify: test/aichatToolDispatchParity.test.ts if additional fixture coverage is needed

Cover at least:

1. plan;
2. observe;
3. navigate;
4. benign click;
5. risky click through browserActionGate;
6. workspace_search and workspace_read;
7. memory_search;
8. web_search with network enabled;
9. apply_patch pending;
10. cli_help, cli_run and cli_result;
11. automation_run pending;
12. delegate start through its gate.

For each fixture compare:

- dependency call order;
- argument shaping;
- projected result JSON;
- tool error code;
- order of action, tool_trace, process_detail, notice and sources events.

- [x] **Step 1: Write the failing parity harness**

~~~ts
for (const fixture of fixtures) {
  it("matches legacy output: " + fixture.name, async () => {
    const legacy = await runLegacy(fixture);
    const v2 = await runRuntime(fixture);
    expect(v2.result).toEqual(legacy.result);
    expect(v2.events).toEqual(legacy.events);
  });
}
~~~

- [x] **Step 2: Allow only documented differences**

The only permitted differences are:

- new internal work-run events that do not reach UI;
- run status persistence;
- absence of a second confirmation for legacy-gate tools.

Any tool result, UI event or error-code difference is a failure.

- [x] **Step 3: Run the parity suite**

~~~powershell
npx vitest run test/workRuntimeToolParity.test.ts
~~~

Expected: every representative tool passes.

---

## Task 9: Add P1 Gate and Complete Verification

**Files:**
- Create: scripts/check-work-p1.mjs
- Modify: package.json
- Modify: scripts/verify-all.mjs
- Create: test/workP1Contract.test.ts
- Modify: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p1.md

**Script:**
- work:p1:check -> node scripts/check-work-p1.mjs

- [x] **Step 1: Add P1 checks**

check-work-p1.mjs must assert:

- workRuntimeV2 remains rollout 0;
- all tool names and schemas match the frozen fixture;
- argument shaping rejects control fields;
- run-store atomicity and interrupted recovery;
- run-scoped cancellation does not affect another run;
- policy deny prevents handler execution;
- registry unknown tool and duplicate registration;
- runtime lifecycle and stop behavior;
- flag-off/flag-on representative parity;
- no Electron or ipcMain imports in new work runtime modules;
- preload and UI hashes remain unchanged;
- main line budget passes.

- [x] **Step 2: Add the npm and verify-all entries**

~~~json
"work:p1:check": "node scripts/check-work-p1.mjs"
~~~

Add it immediately after work:p0:check in scripts/verify-all.mjs.

- [x] **Step 3: Add contract tests for wiring**

~~~ts
expect(pkg.scripts["work:p1:check"]).toBe("node scripts/check-work-p1.mjs");
expect(read("scripts/verify-all.mjs")).toContain("work:p1:check");
expect(read("electron/aichat/wire.mjs")).toContain("isFeatureEnabled");
expect(read("electron/aichat/session.mjs")).toContain("executeTool");
~~~

- [x] **Step 4: Run focused and compatibility tests**

~~~powershell
npx vitest run test/workArgumentShape.test.ts test/workRunStore.test.ts test/workApproval.test.ts test/workToolRegistry.test.ts test/workRuntime.test.ts test/workRuntimeSession.test.ts test/workRuntimeToolParity.test.ts test/workP1Contract.test.ts
npx vitest run test/aiChatMultiConv.test.ts test/aiChatRollback.test.ts test/ipcFacade.test.ts test/ipcSenderGuard.test.ts test/mainSplitContract.test.ts
npm run typecheck
npm run work:p0:check
npm run work:p1:check
~~~

Expected: all focused tests pass.

- [x] **Step 5: Verify unchanged surfaces**

Compare the preload and R3 UI hashes captured in Task 0. They must match exactly. main.mjs may differ only by the approved lazy feature callback.

- [x] **Step 6: Run existing gates**

~~~powershell
npm run agent:check
npm run aichat:check
npm run cli:check
npm run agent:desktop
npm run agent:mcp
npm run security:check
node scripts/main-line-budget.mjs
~~~

Expected: all existing security semantics remain green.

- [x] **Step 7: Run the full suite and fast gate**

~~~powershell
npm test
npm run verify:all:fast
~~~

Expected: PASS and ALL_GREEN. Existing documented WARN / SKIP values remain allowed; any new FAIL blocks P1.

- [x] **Step 8: Confirm rollback remains trivial**

Because workRuntimeV2 remains rollout 0 and the legacy dispatcher remains fully functional:

1. disable any local test override;
2. restart the app;
3. verify no run is resumed automatically;
4. verify old work mode, approvals and stop behavior still pass.

## P1 Deliverable

At completion the implementation report should include:

- run-store location and retention;
- list of registered P1 tools and any legacy-gate compatibility entries;
- event parity fixtures and results;
- proof that confirmation remains UI-only;
- flag-off and flag-on behavior comparison;
- main line count;
- unchanged preload/UI hashes;
- full test and fast-gate results;
- confirmation that agent.workRuntimeV2 is still rollout 0.

