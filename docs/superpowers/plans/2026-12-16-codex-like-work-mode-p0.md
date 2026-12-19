# Codex-like Work Mode P0 Implementation Plan

> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。依据：
> 文档自带 Implementation status：P0 于 2026-12-16 完成（P0 测试、typecheck、安全门禁与 verify:all:fast 通过）+ 任务表第 0 节基线。
> 本文档无 U1–U4 阻塞项（45 个 Step 全部按完成回填）；原始未回填版本已备份至 `.workbuddy/backups/plans-original-before-u9-20261217/`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking. Do not dispatch sub-agents unless the user or repository instructions explicitly authorize delegation.

**Goal:** Establish a behavior-neutral foundation for work-mode V2 by defining the configuration contract, Windows path policy, static tool contract and rollout flags, with all new capabilities disabled.

**Architecture:** Add pure ESM modules under electron/work/ and expose no IPC or UI yet. Bind the new behavior to feature flags with rollout 0, validate the modules through Vitest plus one deterministic Node gate, and leave electron/main.mjs, electron/preload.cjs and the R3 UI untouched.

**Tech Stack:** Node.js >= 22, pure ESM JavaScript, Vitest, ESLint, Prettier, existing feature-flag manager and verify-all gate.

**Spec:** docs/MiniBrowser-Codex式工作模式设计规格-20261216.md

**Master plan:** docs/superpowers/plans/2026-12-16-codex-like-work-mode.md

> **Implementation status:** Complete on 2026-12-16. P0 tests, typecheck, focused formatting/lint, security checks and verify:all:fast passed. Full-repository format:check and lint remain blocked by pre-existing unrelated baseline issues documented in the completion report.

## P0 Definition of Done

P0 is complete only when all of the following are true:

- New work modules are pure JavaScript and import neither electron nor ipcMain.
- The default configuration is workspace-write, on-risk approval, network off, desktop off and auto reasoning.
- Unsafe combinations such as full-access plus blanket never approval are rejected.
- Windows path decisions deny traversal, junction/symlink escape, UNC workspace roots, protected .git writes and outside-workspace writes.
- Tool descriptors cannot expose approval or mode-control fields to the model.
- Desktop, process and network tools can be filtered out statically by configuration.
- agent.workRuntimeV2, agent.desktopSemanticTools and agent.nativeSandbox all have rollout 0.
- No production IPC, preload facade, session behavior, main-process line budget or R3 UI changes are required.
- npm run work:p0:check and the existing relevant fast gates pass.

## Global Constraints

- Start with git status and preserve every unrelated working-tree change.
- Do not modify electron/main.mjs in P0.
- Do not modify electron/preload.cjs, app.js, index.html, app.css or output/MBX-融合版-R3-208 in P0.
- Do not add execution handlers, process spawning or native code in P0.
- Do not enable any feature flag by default.
- Do not commit or push unless the user explicitly requests it.
- Keep source package.json version at 0.0.1.
- Keep all IPC decisions out of P0; P0 only prepares contracts consumed by P1.
- Use Windows-aware path checks because the shipping target is Windows x64.

---

## Task 0: Capture the Behavior Baseline

**Files:**
- Read only: package.json
- Read only: electron/main.mjs
- Read only: electron/preload.cjs
- Read only: electron/aichat/session.mjs
- Read only: scripts/main-line-budget.mjs
- Evidence: docs/superpowers/plans/2026-12-16-codex-like-work-mode-p0.md

- [x] **Step 1: Record the working-tree state**

Run:

~~~powershell
git status --short
git branch --show-current
git rev-parse --show-toplevel
~~~

Expected: record pre-existing modifications in the implementation report. Do not clean or revert them.

- [x] **Step 2: Record the untouched-surface hashes**

Run:

~~~powershell
Get-FileHash electron/main.mjs,electron/preload.cjs,app.js,index.html,app.css -Algorithm SHA256
~~~

Expected: store the hashes in the implementation notes. At P0 completion, verify these five files have the same hashes.

- [x] **Step 3: Record the baseline gates**

Run:

~~~powershell
node scripts/main-line-budget.mjs
npm run flags:check
npm run agent:check
npm run aichat:check
~~~

Expected: all baseline checks that passed before P0 must still pass after P0. A pre-existing failure is recorded as pre-existing and is not hidden.

- [x] **Step 4: Run the existing unit suite**

Run:

~~~powershell
npm test
~~~

Expected: record the result. If the suite is already red, save the failing test names before making changes.

---

## Task 1: Define and Test the Work Configuration Contract

**Files:**
- Create: electron/work/contracts.mjs
- Create: electron/work/contracts.d.mts
- Create: test/workContracts.test.ts

**Interfaces:**
- Produces: WORK_PROTOCOL_VERSION = 1
- Produces: WORK_SANDBOX_MODES
- Produces: WORK_APPROVAL_MODES
- Produces: WORK_NETWORK_MODES
- Produces: WORK_DESKTOP_MODES
- Produces: WORK_REASONING_LEVELS
- Produces: normalizeWorkConfig(input) -> { ok:true, value } | { ok:false, code, error }
- Produces: workConfigDefaults() -> a fresh default object

Normalized value:

~~~js
{
  version: 1,
  workspaceRoot: "D:\\project",
  sandbox: "workspace-write",
  approval: "on-risk",
  network: "off",
  desktop: "off",
  reasoning: "auto"
}
~~~

- [x] **Step 1: Write failing default and rejection tests**

~~~ts
import { describe, expect, it } from "vitest";
import {
  WORK_PROTOCOL_VERSION,
  normalizeWorkConfig,
  workConfigDefaults,
} from "../electron/work/contracts.mjs";

describe("normalizeWorkConfig", () => {
  it("normalizes the safe defaults", () => {
    const r = normalizeWorkConfig({ workspaceRoot: "D:\\project" });
    expect(r).toEqual({
      ok: true,
      value: {
        version: WORK_PROTOCOL_VERSION,
        workspaceRoot: "D:\\project",
        sandbox: "workspace-write",
        approval: "on-risk",
        network: "off",
        desktop: "off",
        reasoning: "auto",
      },
    });
  });

  it("returns a fresh default object", () => {
    const a = workConfigDefaults();
    const b = workConfigDefaults();
    expect(a).not.toBe(b);
  });

  it("rejects a missing or relative workspace", () => {
    expect(normalizeWorkConfig({})).toMatchObject({ ok: false, code: "NO_WORKSPACE" });
    expect(normalizeWorkConfig({ workspaceRoot: "relative\\project" }))
      .toMatchObject({ ok: false, code: "WORKSPACE_NOT_ABSOLUTE" });
  });

  it("rejects full access with blanket never approval", () => {
    expect(normalizeWorkConfig({
      workspaceRoot: "D:\\project",
      sandbox: "full-access",
      approval: "never",
    })).toMatchObject({ ok: false, code: "UNSAFE_APPROVAL" });
  });

  it("rejects desktop writes in a read-only task", () => {
    expect(normalizeWorkConfig({
      workspaceRoot: "D:\\project",
      sandbox: "read-only",
      desktop: "write-approved",
    })).toMatchObject({ ok: false, code: "READ_ONLY_DESKTOP_WRITE" });
  });
});
~~~

- [x] **Step 2: Run the failing test**

Run:

~~~powershell
npx vitest run test/workContracts.test.ts
~~~

Expected: FAIL because electron/work/contracts.mjs does not exist.

- [x] **Step 3: Implement the enums and defaults**

~~~js
import { isAbsolute } from "node:path";

export const WORK_PROTOCOL_VERSION = 1;

export const WORK_SANDBOX_MODES = Object.freeze({
  READ_ONLY: "read-only",
  WORKSPACE_WRITE: "workspace-write",
  FULL_ACCESS: "full-access",
});

export const WORK_APPROVAL_MODES = Object.freeze({
  ALWAYS: "always",
  ON_RISK: "on-risk",
  NEVER: "never",
});

export const WORK_NETWORK_MODES = Object.freeze({
  OFF: "off",
  ALLOWLIST: "allowlist",
  ON: "on",
});

export const WORK_DESKTOP_MODES = Object.freeze({
  OFF: "off",
  READ: "read",
  WRITE_APPROVED: "write-approved",
});

export const WORK_REASONING_LEVELS = Object.freeze({
  AUTO: "auto",
  FAST: "fast",
  BALANCED: "balanced",
  DEEP: "deep",
});

export function workConfigDefaults() {
  return {
    version: WORK_PROTOCOL_VERSION,
    workspaceRoot: "",
    sandbox: WORK_SANDBOX_MODES.WORKSPACE_WRITE,
    approval: WORK_APPROVAL_MODES.ON_RISK,
    network: WORK_NETWORK_MODES.OFF,
    desktop: WORK_DESKTOP_MODES.OFF,
    reasoning: WORK_REASONING_LEVELS.AUTO,
  };
}
~~~

- [x] **Step 4: Implement normalization with fail-closed validation**

~~~js
const values = (obj) => new Set(Object.values(obj));

export function normalizeWorkConfig(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "BAD_INPUT", error: "工作配置必须是对象" };
  }
  const workspaceRoot = String(input.workspaceRoot || "").trim();
  if (!workspaceRoot) {
    return { ok: false, code: "NO_WORKSPACE", error: "请选择工作区" };
  }
  if (workspaceRoot.includes("\0")) {
    return { ok: false, code: "BAD_WORKSPACE", error: "工作区路径含非法字符" };
  }
  if (workspaceRoot.startsWith("\\\\")) {
    return { ok: false, code: "UNC_WORKSPACE_UNSUPPORTED", error: "P0 暂不接受 UNC 工作区" };
  }
  if (!isAbsolute(workspaceRoot)) {
    return { ok: false, code: "WORKSPACE_NOT_ABSOLUTE", error: "工作区必须是绝对路径" };
  }

  const value = {
    version: WORK_PROTOCOL_VERSION,
    workspaceRoot,
    sandbox: values(WORK_SANDBOX_MODES).has(input.sandbox)
      ? input.sandbox
      : WORK_SANDBOX_MODES.WORKSPACE_WRITE,
    approval: values(WORK_APPROVAL_MODES).has(input.approval)
      ? input.approval
      : WORK_APPROVAL_MODES.ON_RISK,
    network: values(WORK_NETWORK_MODES).has(input.network)
      ? input.network
      : WORK_NETWORK_MODES.OFF,
    desktop: values(WORK_DESKTOP_MODES).has(input.desktop)
      ? input.desktop
      : WORK_DESKTOP_MODES.OFF,
    reasoning: values(WORK_REASONING_LEVELS).has(input.reasoning)
      ? input.reasoning
      : WORK_REASONING_LEVELS.AUTO,
  };

  if (value.sandbox === WORK_SANDBOX_MODES.FULL_ACCESS
      && value.approval === WORK_APPROVAL_MODES.NEVER) {
    return { ok: false, code: "UNSAFE_APPROVAL", error: "完整权限不能关闭风险确认" };
  }
  if (value.sandbox === WORK_SANDBOX_MODES.READ_ONLY
      && value.desktop === WORK_DESKTOP_MODES.WRITE_APPROVED) {
    return { ok: false, code: "READ_ONLY_DESKTOP_WRITE", error: "只读任务不能启用桌面写入" };
  }

  return { ok: true, value: Object.freeze(value) };
}
~~~

- [x] **Step 5: Add the declaration file**

The .d.mts file must declare literal unions for every enum and an exported NormalizedWorkConfig interface. It must not use any.

- [x] **Step 6: Run the contract test and syntax check**

Run:

~~~powershell
npx vitest run test/workContracts.test.ts
node --check electron/work/contracts.mjs
npm run typecheck
~~~

Expected: all commands exit 0.

---

## Task 2: Add Rollout-Zero Feature Flags

**Files:**
- Modify: electron/flags/manager.mjs
- Create: test/workFeatureFlags.test.ts
- Modify: scripts/check-feature-flags.mjs

**Interfaces:**
- Produces: flags agent.workRuntimeV2, agent.desktopSemanticTools and agent.nativeSandbox.
- All three have rollout 0 and stage off.
- Existing user override, environment override and deterministic bucketing behavior remain unchanged.

- [x] **Step 1: Write failing flag tests**

~~~ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFlagManager, FLAG_DEFINITIONS } from "../electron/flags/manager.mjs";

const roots: string[] = [];
const make = () => {
  const dir = mkdtempSync(join(tmpdir(), "mb-work-flags-"));
  roots.push(dir);
  return createFlagManager({ dir });
};

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("work feature flags", () => {
  it("defines all work flags with rollout zero", () => {
    for (const key of [
      "agent.workRuntimeV2",
      "agent.desktopSemanticTools",
      "agent.nativeSandbox",
    ]) {
      expect(FLAG_DEFINITIONS.find((x) => x.key === key)).toMatchObject({
        rollout: 0,
        stage: "off",
      });
    }
  });

  it("cannot be enabled by the default rollout", () => {
    const manager = make();
    expect(manager.isEnabled("agent.workRuntimeV2")).toBe(false);
    expect(manager.isEnabled("agent.desktopSemanticTools")).toBe(false);
    expect(manager.isEnabled("agent.nativeSandbox")).toBe(false);
  });

  it("still permits explicit local test overrides", () => {
    const manager = make();
    expect(manager.setOverride("agent.workRuntimeV2", true).ok).toBe(true);
    expect(manager.isEnabled("agent.workRuntimeV2")).toBe(true);
  });
});
~~~

- [x] **Step 2: Run the failing test**

Run:

~~~powershell
npx vitest run test/workFeatureFlags.test.ts
~~~

Expected: FAIL because the three definitions do not exist.

- [x] **Step 3: Add the flag definitions**

~~~js
{
  key: "agent.workRuntimeV2",
  rollout: 0,
  stage: "off",
  group: "AI",
  description: "统一工作运行时；P0 仅建立契约，默认关闭",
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
  description: "Windows 原生沙箱宿主；握手和负向测试通过后才可启用",
}
~~~

- [x] **Step 4: Extend the existing flag self-check**

Add checks that:

~~~js
for (const key of [
  "agent.workRuntimeV2",
  "agent.desktopSemanticTools",
  "agent.nativeSandbox",
]) {
  const flag = manager.status().flags.find((x) => x.key === key);
  ok(flag, key + " 必须存在");
  eq(flag.rollout, 0, key + " 默认 rollout");
  eq(flag.stage, "off", key + " 默认阶段");
  eq(flag.enabled, false, key + " 默认关闭");
}
~~~

- [x] **Step 5: Run flag and existing contract tests**

Run:

~~~powershell
npx vitest run test/workFeatureFlags.test.ts test/p3Contract.test.ts
npm run flags:check
~~~

Expected: all existing flag behavior remains green.

---

## Task 3: Define the Static Tool Contract

**Files:**
- Create: electron/work/tool-contract.mjs
- Create: electron/work/tool-contract.d.mts
- Create: test/workToolContract.test.ts

**Interfaces:**
- Produces: WORK_EFFECTS
- Produces: WORK_TOOL_RISKS
- Produces: validateToolDefinition(def) -> { ok:true, value } | { ok:false, code,error }
- Produces: toOpenAiTool(def) -> { type:"function", function:{ name,description,parameters } }
- Produces: toolVisible(def, config) -> boolean
- Produces: validateToolCatalog(defs, config) -> { ok, exposed, hidden, error? }

Descriptor:

~~~js
{
  name: "workspace_read",
  description: "读取工作区文件",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  effects: ["fs.read"],
  risk: "read"
}
~~~

P0 does not include handler execution. P1 adds handlers and runtime dispatch.

- [x] **Step 1: Write failing validation tests**

~~~ts
import { describe, expect, it } from "vitest";
import {
  toOpenAiTool,
  validateToolCatalog,
  validateToolDefinition,
} from "../electron/work/tool-contract.mjs";

const readTool = {
  name: "workspace_read",
  description: "读取工作区文件",
  parameters: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  effects: ["fs.read"],
  risk: "read",
};

describe("tool contract", () => {
  it("accepts a valid model-safe definition", () => {
    expect(validateToolDefinition(readTool)).toMatchObject({ ok: true });
  });

  it("rejects duplicate names", () => {
    expect(validateToolCatalog([readTool, readTool], config))
      .toMatchObject({ ok: false, code: "DUPLICATE_TOOL" });
  });

  it("rejects model control fields", () => {
    expect(validateToolDefinition({
      ...readTool,
      parameters: {
        ...readTool.parameters,
        properties: { ...readTool.parameters.properties, approve: { type: "boolean" } },
      },
    })).toMatchObject({ ok: false, code: "CONTROL_FIELD_EXPOSED" });
  });

  it("does not expose desktop tools when desktop is off", () => {
    const desktop = {
      ...readTool,
      name: "desktop_invoke",
      effects: ["desktop.write"],
      risk: "write",
    };
    const r = validateToolCatalog([readTool, desktop], { ...config, desktop: "off" });
    expect(r.exposed.map((x) => x.name)).toEqual(["workspace_read"]);
    expect(r.hidden).toContainEqual({ name: "desktop_invoke", reason: "DESKTOP_DISABLED" });
  });

  it("emits only OpenAI model fields", () => {
    expect(Object.keys(toOpenAiTool(readTool).function).sort()).toEqual([
      "description",
      "name",
      "parameters",
    ]);
  });
});
~~~

- [x] **Step 2: Run the failing test**

Run:

~~~powershell
npx vitest run test/workToolContract.test.ts
~~~

Expected: FAIL because the module does not exist.

- [x] **Step 3: Define the effect and risk allowlists**

~~~js
export const WORK_EFFECTS = Object.freeze({
  FS_READ: "fs.read",
  FS_WRITE: "fs.write",
  PROCESS: "process",
  NETWORK: "network",
  BROWSER_READ: "browser.read",
  BROWSER_WRITE: "browser.write",
  DESKTOP_READ: "desktop.read",
  DESKTOP_WRITE: "desktop.write",
  EXTERNAL_READ: "external.read",
  EXTERNAL_WRITE: "external.write",
  SYSTEM: "system",
});

export const WORK_TOOL_RISKS = Object.freeze({
  READ: "read",
  WRITE: "write",
  DESTRUCTIVE: "destructive",
});
~~~

- [x] **Step 4: Reject unsafe model fields recursively**

~~~js
const CONTROL_FIELDS = new Set([
  "approve",
  "approved",
  "confirm",
  "enabled",
  "resume",
  "halt",
  "token",
  "scope",
  "permission",
  "sandbox",
]);

function hasControlField(schema) {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return false;
  for (const [key, child] of Object.entries(props)) {
    if (CONTROL_FIELDS.has(key.toLowerCase())) return true;
    if (hasControlField(child)) return true;
    if (child?.items && hasControlField(child.items)) return true;
  }
  return false;
}
~~~

- [x] **Step 5: Implement static visibility filters**

~~~js
export function toolVisible(def, config) {
  const effects = new Set(def.effects);
  if ([...effects].some((x) => x.startsWith("desktop."))
      && config.desktop === "off") return false;
  if (effects.has("process") && config.sandbox === "read-only") return false;
  if ((effects.has("network") || effects.has("browser.write"))
      && config.network === "off") {
    if (effects.has("network")) return false;
  }
  if (effects.has("system") && config.sandbox !== "full-access") return false;
  return true;
}
~~~

For P0, browser read tools remain visible with network off because they operate on the already open page; network-dependent tools must declare the network effect explicitly.

- [x] **Step 6: Run the tool-contract tests**

Run:

~~~powershell
npx vitest run test/workToolContract.test.ts
node --check electron/work/tool-contract.mjs
npm run typecheck
~~~

Expected: all tests pass.

---

## Task 4: Implement Windows-Safe Path Canonicalization

**Files:**
- Create: electron/work/path-policy.mjs
- Create: electron/work/path-policy.d.mts
- Create: test/workPathPolicy.test.ts

**Interfaces:**
- createPathPolicy({ root, protectedRoots, fs, platform = "win32" }) -> pathPolicy
- pathPolicy.root() -> canonical root
- pathPolicy.canonicalize(target, { mustExist }) -> { ok, path } | { ok:false, code,error }
- pathPolicy.inside(target) -> boolean
- pathPolicy.classify(target, mode:"read"|"write") -> { scope:"inside"|"outside"|"protected", path }

Dependencies are injected so tests do not need real junctions.

- [x] **Step 1: Write failing traversal and junction tests**

~~~ts
import { describe, expect, it } from "vitest";
import { createPathPolicy } from "../electron/work/path-policy.mjs";

describe("path policy", () => {
  it("keeps a normal workspace path inside", () => {
    const p = createPathPolicy(fakeDeps("D:\\repo"));
    expect(p.classify("src\\a.ts", "read"))
      .toMatchObject({ ok: true, scope: "inside", path: "D:\\repo\\src\\a.ts" });
  });

  it("rejects traversal outside the workspace", () => {
    const p = createPathPolicy(fakeDeps("D:\\repo"));
    expect(p.classify("..\\secret.txt", "read"))
      .toMatchObject({ ok: false, code: "PATH_OUTSIDE_WORKSPACE" });
  });

  it("rejects a symlink or junction escape returned by realpath", () => {
    const p = createPathPolicy(fakeDeps("D:\\repo", {
      realpaths: { "D:\\repo\\escape": "D:\\secrets" },
      existing: ["D:\\repo", "D:\\repo\\escape", "D:\\secrets"],
    }));
    expect(p.classify("escape\\key.txt", "read"))
      .toMatchObject({ ok: false, code: "PATH_OUTSIDE_WORKSPACE" });
  });

  it("denies reads from the configured protected roots", () => {
    const p = createPathPolicy(fakeDeps("D:\\repo", {
      protectedRoots: ["D:\\Users\\demo\\.ssh"],
    }));
    expect(p.classify("D:\\Users\\demo\\.ssh\\id_rsa", "read"))
      .toMatchObject({ ok: true, scope: "protected" });
  });

  it("marks .git writes protected", () => {
    const p = createPathPolicy(fakeDeps("D:\\repo"));
    expect(p.classify(".git\\config", "write"))
      .toMatchObject({ ok: true, scope: "protected", path: "D:\\repo\\.git\\config" });
  });
});
~~~

- [x] **Step 2: Run the failing path tests**

Run:

~~~powershell
npx vitest run test/workPathPolicy.test.ts
~~~

Expected: FAIL because the module does not exist.

- [x] **Step 3: Canonicalize a non-existent target through its nearest existing parent**

~~~js
function canonicalizeTarget(root, target, deps) {
  let cursor = resolve(root, target);
  const missing = [];
  for (let i = 0; i < 64 && !deps.existsSync(cursor); i++) {
    missing.unshift(basename(cursor));
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const realParent = deps.realpathSync(cursor);
  return resolve(realParent, ...missing);
}
~~~

- [x] **Step 4: Implement case-insensitive Windows containment**

~~~js
function comparable(path, platform) {
  return platform === "win32" ? path.toLowerCase() : path;
}

function isInside(root, target, platform) {
  const rel = relative(comparable(root, platform), comparable(target, platform));
  return rel === ""
    || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}
~~~

- [x] **Step 5: Reject reserved Windows names and control chars**

~~~js
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function safeSegments(path) {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.every((part) =>
    part !== "."
    && part !== ".."
    && !/[\u0000-\u001f<>:"|?*]/.test(part)
    && !RESERVED.test(part)
  );
}
~~~

Drive letters and the root prefix are handled before segment validation.

- [x] **Step 6: Run the path suite**

Run:

~~~powershell
npx vitest run test/workPathPolicy.test.ts
node --check electron/work/path-policy.mjs
~~~

Expected: all traversal, junction, reserved-name and atomic write tests pass.

---

## Task 5: Implement the Decision Engine

**Files:**
- Create: electron/work/policy.mjs
- Create: electron/work/policy.d.mts
- Create: test/workPolicy.test.ts

**Interfaces:**
- createWorkPolicy({ config, pathPolicy }) -> policy
- policy.decide(invocation) -> {
    decision: "allow" | "confirm" | "deny",
    code,
    risk: "read" | "write" | "destructive",
    reason,
    normalized: { readPaths, writePaths, networkHosts, desktopTarget }
  }

Invocation:

~~~js
{
  tool: validatedToolDefinition,
  readPaths?: string[],
  writePaths?: string[],
  networkHosts?: string[],
  desktopTarget?: null | { appId, windowId, action },
  destructive?: boolean
}
~~~

- [x] **Step 1: Write the complete decision-matrix tests**

~~~ts
describe("work policy", () => {
  it("allows workspace reads", () => {
    expect(decide("workspace_read", ["fs.read"], { readPaths: ["src/a.ts"] }))
      .toMatchObject({ decision: "allow", risk: "read" });
  });

  it("denies all writes in read-only mode", () => {
    expect(decide("workspace_apply_patch", ["fs.write"], {
      sandbox: "read-only",
      writePaths: ["src/a.ts"],
    })).toMatchObject({ decision: "deny", code: "READ_ONLY_WRITE" });
  });

  it("denies outside-workspace writes", () => {
    expect(decide("workspace_apply_patch", ["fs.write"], {
      writePaths: ["..\\secret.txt"],
    })).toMatchObject({ decision: "deny", code: "PATH_OUTSIDE_WORKSPACE" });
  });

  it("denies outside-workspace reads in workspace-write mode", () => {
    expect(decide("workspace_read", ["fs.read"], {
      readPaths: ["..\\secret.txt"],
    })).toMatchObject({ decision: "deny", code: "PATH_OUTSIDE_WORKSPACE" });
  });

  it("denies network tools in network-off mode", () => {
    expect(decide("web_fetch", ["network"], { networkHosts: ["example.com"] }))
      .toMatchObject({ decision: "deny", code: "NETWORK_DISABLED" });
  });

  it("requires confirmation for process execution", () => {
    expect(decide("process_run", ["process", "fs.write"], {
      writePaths: ["src"],
    })).toMatchObject({ decision: "confirm", code: "PROCESS_CONFIRM" });
  });

  it("requires confirmation for desktop writes", () => {
    expect(decide("desktop_invoke", ["desktop.write"], {
      desktop: "write-approved",
      desktopTarget: { appId: "notepad", windowId: "w1", action: "invoke" },
    })).toMatchObject({ decision: "confirm", code: "DESKTOP_WRITE_CONFIRM" });
  });

  it("denies system effects outside full access", () => {
    expect(decide("system_update", ["system"], {}))
      .toMatchObject({ decision: "deny", code: "SYSTEM_REQUIRES_FULL_ACCESS" });
  });
});
~~~

- [x] **Step 2: Run the failing policy tests**

Run:

~~~powershell
npx vitest run test/workPolicy.test.ts
~~~

Expected: FAIL because electron/work/policy.mjs does not exist.

- [x] **Step 3: Implement deny-first rule order**

The exact order must be:

1. Unknown effect -> deny UNKNOWN_EFFECT.
2. Invalid configuration -> deny CONFIG_INVALID.
3. System effect without full-access -> deny SYSTEM_REQUIRES_FULL_ACCESS.
4. Any write effect in read-only -> deny READ_ONLY_WRITE.
5. Outside or protected write -> deny PATH_OUTSIDE_WORKSPACE or PATH_PROTECTED.
6. Outside-workspace read in non-full-access -> deny PATH_OUTSIDE_WORKSPACE.
7. Outside-workspace read in full-access -> confirm OUTSIDE_READ_CONFIRM.
8. Protected-root read -> deny PATH_PROTECTED.
9. Network effect with network=off -> deny NETWORK_DISABLED.
10. Desktop effect with desktop=off -> deny DESKTOP_DISABLED.
11. Destructive risk -> confirm DESTRUCTIVE_CONFIRM.
12. Process effect -> confirm PROCESS_CONFIRM.
13. Desktop write -> confirm DESKTOP_WRITE_CONFIRM.
14. Network effect -> confirm NETWORK_CONFIRM.
15. approval=always and any write -> confirm WRITE_CONFIRM.
16. Low-risk workspace read/write -> allow.

- [x] **Step 4: Return normalized paths, never raw model strings**

Every returned path must come from pathPolicy.canonicalize. A path failure returns deny and never falls back to the original string.

- [x] **Step 5: Normalize network hostnames**

~~~js
function normalizeHost(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes("@")) return null;
  try {
    const u = new URL("https://" + raw);
    return u.hostname === raw && u.port === "" ? raw : null;
  } catch {
    return null;
  }
}
~~~

Reject IP literals, loopback, localhost and metadata hosts in P0 until P1 defines the allowlist policy.

- [x] **Step 6: Run the policy suite**

Run:

~~~powershell
npx vitest run test/workPolicy.test.ts test/workContracts.test.ts test/workPathPolicy.test.ts
node --check electron/work/policy.mjs
~~~

Expected: every decision-matrix case passes.

---

## Task 6: Add the P0 Gate Script

**Files:**
- Create: scripts/check-work-p0.mjs
- Modify: package.json
- Modify: scripts/verify-all.mjs
- Create: test/workP0Contract.test.ts

**Interfaces:**
- Produces npm script work:p0:check.
- Adds work:p0:check to the fast verify-all set.
- Gate exits non-zero on any failure.

- [x] **Step 1: Write the gate script checks**

The script must run and print each result:

~~~js
[
  "contracts: safe defaults",
  "contracts: unsafe combinations rejected",
  "flags: work runtime off",
  "flags: desktop semantic tools off",
  "flags: native sandbox off",
  "tools: duplicate names rejected",
  "tools: control fields rejected",
  "tools: desktop tools hidden when off",
  "path: traversal rejected",
  "path: symlink escape rejected",
  "path: .git write protected",
  "policy: read-only write denied",
  "policy: network off denied",
  "policy: process requires confirmation",
  "surface: no Electron imports in electron/work",
  "surface: no ipcMain usage in electron/work",
]
~~~

- [x] **Step 2: Implement the static surface check**

~~~js
function assertPureWorkModules() {
  for (const file of listFiles("electron/work", ".mjs")) {
    const src = readFileSync(file, "utf8");
    if (/from\s+["']electron["']|require\(\s*["']electron["']\s*\)/.test(src)) {
      throw new Error(file + " 不得 import electron");
    }
    if (/\bipcMain\s*\./.test(src)) {
      throw new Error(file + " 不得直接使用 ipcMain");
    }
    if (/\bchild_process\b|\bspawn\s*\(|\bexecFile\s*\(/.test(src)) {
      throw new Error(file + " 在 P0 不得启动进程");
    }
  }
}
~~~

- [x] **Step 3: Add the npm script**

~~~json
"work:p0:check": "node scripts/check-work-p0.mjs"
~~~

- [x] **Step 4: Add the fast gate**

In scripts/verify-all.mjs, add:

~~~js
{ name: "work:p0:check", label: "工作模式 P0 契约与权限底座", slow: false },
~~~

Place it near the existing aichat and agent checks.

- [x] **Step 5: Write the integration contract test**

~~~ts
it("registers the P0 gate in package.json and verify-all", () => {
  const pkg = JSON.parse(read("package.json"));
  expect(pkg.scripts["work:p0:check"]).toBe("node scripts/check-work-p0.mjs");
  expect(read("scripts/verify-all.mjs")).toContain("work:p0:check");
});
~~~

- [x] **Step 6: Run the new and existing gates**

Run:

~~~powershell
node scripts/check-work-p0.mjs
npx vitest run test/workP0Contract.test.ts
npm run work:p0:check
npm run flags:check
node scripts/main-line-budget.mjs
~~~

Expected: all commands pass.

---

## Task 7: Verify P0 Is Behavior-Neutral

**Files:**
- Verify only: electron/main.mjs
- Verify only: electron/preload.cjs
- Verify only: app.js
- Verify only: index.html
- Verify only: app.css
- Verify only: electron/aichat/session.mjs

- [x] **Step 1: Confirm untouched-surface hashes**

Run the same Get-FileHash command from Task 0.

Expected: hashes of main.mjs, preload.cjs, app.js, index.html and app.css match the baseline exactly. session.mjs is also expected to match because P0 does not integrate the runtime.

- [x] **Step 2: Run focused unit tests**

~~~powershell
npx vitest run test/workContracts.test.ts test/workFeatureFlags.test.ts test/workToolContract.test.ts test/workPathPolicy.test.ts test/workPolicy.test.ts test/workP0Contract.test.ts
~~~

Expected: all P0 test files pass.

- [x] **Step 3: Run existing compatibility tests**

~~~powershell
npx vitest run test/aiChatMultiConv.test.ts test/aiChatRollback.test.ts test/ipcFacade.test.ts test/ipcSenderGuard.test.ts test/mainSplitContract.test.ts test/p3Contract.test.ts
npm run agent:check
npm run aichat:check
npm run cli:check
npm run agent:desktop
~~~

Expected: behavior and security contracts remain unchanged.

- [x] **Step 4: Run static and fast gates**

~~~powershell
npm run typecheck
npm run lint
npm run format:check
npm run security:check
npm run verify:all:fast
~~~

Expected: PASS, with existing documented SKIP results allowed. Any new FAIL blocks P0 completion.

- [x] **Step 5: Review the final diff**

~~~powershell
git diff -- electron/work electron/flags/manager.mjs scripts/check-work-p0.mjs scripts/check-feature-flags.mjs scripts/verify-all.mjs package.json test
git status --short
~~~

Expected: only the planned P0 files plus pre-existing user changes appear.

- [x] **Step 6: Confirm rollback**

Because every flag has rollout 0 and no runtime code reads the flags yet, rollback is simply disabling any local test override. No data migration and no UI rollback are needed.

## P0 Deliverable Summary

At completion, the implementation report should list:

- exact files created or modified;
- all baseline and post-change commands;
- any pre-existing failures;
- confirmation that all three work flags remain rollout 0;
- confirmation that first-party and third-party surfaces remain byte-identical;
- the work:p0:check pass count;
- known limits intentionally deferred to P1, especially runtime integration, approval broker execution, run-store persistence and IPC.

