# Codex-like Work Mode P5 Implementation Plan

**Goal:** Add conservative model reasoning capability adapters and make fast / balanced / deep change real request fields and agent runtime budgets behind `agent.reasoningControls`.

**Scope:** Backend reasoning adapters, connection capability metadata, request shaping, runtime budgets and failover compatibility. The R3 control-surface UI remains unchanged; existing config IPC can persist the selected default profile for a later UI task.

## Definition of Done

- `agent.reasoningControls` remains `rollout=0 / stage=off`.
- Unknown/custom connections default to adapter `none`; no reasoning header or JSON field is invented.
- Declared `openai-effort` connections send only `reasoning_effort` with `low / medium / high`.
- Declared `custom-json` connections use only a small persisted allowlist; model output cannot name fields or values.
- Fast / balanced / deep resolve to bounded rounds, context lines, workspace read limits and total timeout.
- Automatic mode raises write, desktop and verification tasks to the required level; explicit levels are not silently raised to deep.
- Failover re-resolves each candidate's native adapter and skips candidates that cannot call tools when tools are required.
- Existing UI/preload hashes and main-process line ratchet remain unchanged.

## Task 0: Baseline and Rollback Flag

- [x] Record current UI/preload hashes and P0-P4 verification baseline.
- [x] Add `agent.reasoningControls` with rollout `0` and stage `off`.
- [x] Preserve legacy budgets whenever the flag is off.

## Task 1: Pure Reasoning Model

- [x] Create `electron/aichat/reasoning.mjs`.
- [x] Normalize only `none`, `openai-effort` and `custom-json` adapters.
- [x] Define bounded budgets for fast `4`, balanced `10` and deep `20` rounds.
- [x] Implement auto task inference and controlled escalation.
- [x] Expose a safe capability summary without provider keys.

## Task 2: Request Shape and Client Integration

- [x] Create `electron/aichat/request-shape.mjs`.
- [x] Build the OpenAI-compatible body through one pure function.
- [x] Send native reasoning fields only when the connection declares an adapter.
- [x] Preserve SSE, tools, usage and existing retry behavior.

## Task 3: Configuration and Failover

- [x] Persist `reasoningLevel` and per-connection capability metadata.
- [x] Add capability metadata to built-in providers conservatively.
- [x] Expose capability only in sanitized public/config views.
- [x] Carry task level through failover while re-resolving each candidate adapter.
- [x] Skip tool-incompatible candidates and report a clear terminal error when none remain.

## Task 4: Session Budgets and Escalation

- [x] Resolve the task profile at the start of each send.
- [x] Apply rounds, context/read limits and a total timeout only when the flag is on.
- [x] Emit a metadata-only reasoning profile event and task statistics.
- [x] Escalate fast to balanced on writes or failed verification.
- [x] Escalate balanced to deep after repeated failure only when the requested level is auto.
- [x] Clear timers and profile state on done, stop, error and clear.

## Task 5: Tests and Gate

- [x] Add capability/auto-resolution tests.
- [x] Add request-shape, flag-off, config-persistence and failover tests.
- [x] Add session budget/escalation tests.
- [x] Add `scripts/check-work-p5.mjs` and `npm run work:p5:check`.
- [x] Add P5 to `verify:all:fast`.

## Task 6: Verification

- [x] Run P5 tests.
- [x] Run `npm run work:p5:check`.
- [x] Run `npm test`.
- [x] Run `npm run verify:all:fast`.
- [x] Confirm UI/preload hashes, main line budget and rollout `0 / off`.

## Verification Results

- P5 targeted tests passed across capability, request-shape, session and model-policy files.
- `npm test`: 151 Vitest files / 1267 tests and 109 Node tests passed.
- `work:p5:check`: 8/8 passed.
- `verify:all:fast`: 95/95 passed.
- UI/preload hashes and `electron/main.mjs` line budget are unchanged.
- `agent.reasoningControls` remains `rollout=0 / stage=off`.
