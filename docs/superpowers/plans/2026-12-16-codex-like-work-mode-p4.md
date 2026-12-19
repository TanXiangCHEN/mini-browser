# Codex-like Work Mode P4 Implementation Plan

**Goal:** Add semantic desktop tools for Notepad and Explorer behind `agent.desktopSemanticTools`, with per-run opaque references, confirmation, read-back verification, handoff conditions and a trusted global emergency stop.

**Scope:** Desktop semantic control only. Native sandboxing is P3; reasoning controls are P5.

## Definition of Done

- `agent.desktopSemanticTools` remains `rollout=0 / stage=off`.
- Desktop tools are absent when desktop mode is off.
- Model-visible tools expose no HWND or raw process handle; all window/element refs are per run.
- Invoke, set value, key and launch require the existing approval gate when desktop is write-approved.
- Every write reports read-back or snapshot verification; unverifiable actions return `verified:false`.
- Password controls, UAC/secure desktop, elevated targets and repeated failures require human takeover.
- Ctrl+Alt+Shift+Esc cancels approvals, runtimes and desktop actions through trusted main-process code.
- Existing desktop controller/UIA checks, `npm test` and `verify:all:fast` pass.

## Task 0: Baseline

- [x] Record desktop tests, UIA checks and current preload/UI hashes.
- [x] Preserve existing desktop controller action semantics.

## Task 1: App Profiles and Semantic Service

- [x] Create `app-profiles.mjs` for Notepad and Explorer.
- [x] Create `semantic.mjs` with per-run window/element refs.
- [x] Implement list, inspect, invoke, set value, key, screenshot, launch and result.
- [x] Add handoff and verification logic.

## Task 2: Tool Schemas and Runtime Mounting

- [x] Create frozen P4 tool definitions.
- [x] Add descriptors and policy hints.
- [x] Mount only with work runtime + desktop semantic flag + desktop permission.
- [x] Release run refs when the runtime ends.

## Task 3: Controller and Runner Integration

- [x] Add a serialized semantic execution path to the desktop controller.
- [x] Add a persistent UIA semantic bridge and trusted app launcher.
- [x] Keep model callers unable to enable, approve, resume or halt desktop mode.

## Task 4: Global Emergency Stop

- [x] Register Ctrl+Alt+Shift+Esc through Electron `globalShortcut`.
- [x] Cancel pending approvals, all active work sessions and desktop semantic actions.
- [x] Unregister on app quit.

## Task 5: Verification

- [x] Add semantic and tool tests for permission, stale refs, sensitive controls, verification and handoff.
- [x] Run desktop controller/UIA/notepad/explorer/agent checks.
- [x] Run `npm test` and `verify:all:fast`.
- [x] Keep the P4 flag off.

## Verification Results

- `npm test`: 148 Vitest files / 1245 tests and 109 Node tests passed.
- `npm run verify:all:fast`: 94/94 gates passed.
- `desktop:controller`, `desktop:uia`, `desktop:notepad`, `desktop:explorer`, `agent:desktop` and `agent:mcp` passed.
- `agent.desktopSemanticTools` remains `rollout=0 / stage=off`.

