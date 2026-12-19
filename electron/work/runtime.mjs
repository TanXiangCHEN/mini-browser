/**
 * Work runtime coordinator.
 *
 * Session still owns the model loop. This module owns run status, approval
 * transitions, run-scoped cancellation and projection into the durable store.
 */
import { normalizeWorkConfig } from "./contracts.mjs";
import { RUN_STATUS } from "./run-store.mjs";
import { recordVerification as persistVerification } from "./verification.mjs";

const ACTIVE_STATUSES = new Set([
  RUN_STATUS.PREPARING,
  RUN_STATUS.RUNNING,
  RUN_STATUS.PAUSED,
  RUN_STATUS.WAITING_APPROVAL,
]);
const TERMINAL_STATUSES = new Set([
  RUN_STATUS.DONE,
  RUN_STATUS.FAILED,
  RUN_STATUS.INTERRUPTED,
  RUN_STATUS.STOPPED,
]);

function fail(code, error) {
  return { ok: false, code, error };
}

function clone(value) {
  return value ? JSON.parse(JSON.stringify(value)) : value;
}

export function createWorkRuntime({
  runStore,
  registry,
  approval,
  processRegistry = null,
  runCleanup = null,
  events,
  log = () => {},
} = {}) {
  if (!runStore) throw new Error("work runtime 需要 runStore");
  if (!registry || typeof registry.execute !== "function") {
    throw new Error("work runtime 需要 tool registry");
  }
  const runs = new Map();
  const controllers = new Map();
  const emitExternal = events && typeof events.emit === "function" ? events.emit : () => {};
  function cleanupRun(runId) {
    try {
      runCleanup?.(runId);
    } catch (error) {
      log("runtime cleanup failed：" + String(error?.message || error));
    }
  }

  function recordEvent(event) {
    const projected = {
      type: String(event?.type || "event"),
      at: Number.isFinite(event?.at) ? event.at : Date.now(),
      ...(event?.runId ? { runId: String(event.runId).slice(0, 80) } : {}),
      ...(event?.round !== undefined ? { round: Number(event.round) } : {}),
      ...(event?.tool ? { tool: String(event.tool).slice(0, 80) } : {}),
      ...(event?.code ? { code: String(event.code).slice(0, 80) } : {}),
      ...(event?.approvalId ? { approvalId: String(event.approvalId).slice(0, 80) } : {}),
    };
    try {
      emitExternal(projected);
    } catch (error) {
      log("runtime event 失败：" + String(error?.message || error));
    }
    try {
      runStore.appendEvent(event?.runId || "", projected);
    } catch (error) {
      log("runtime event 落盘失败：" + String(error?.message || error));
    }
  }

  function persistStatus(runId, status, extra = {}) {
    const run = runs.get(runId);
    if (!run) return;
    if (TERMINAL_STATUSES.has(run.status) && status !== run.status) return;
    Object.assign(run, extra, { status, updatedAt: Date.now() });
    try {
      runStore.update(runId, { status, ...extra });
    } catch (error) {
      log("runtime 状态落盘失败：" + String(error?.message || error));
    }
    recordEvent({ runId, type: "run-status", code: status });
  }

  function begin({ runId, convId = "", turnId = "", goalPreview = "", config = {} } = {}) {
    const normalized = normalizeWorkConfig(config);
    if (!normalized.ok) return normalized;
    let run = runStore.createRun({
      runId,
      convId,
      turnId,
      goalPreview,
      config: normalized.value,
    });
    if (!run || run.ok === false) {
      if (run?.code && !["WRITE_FAILED"].includes(run.code)) return run;
      const at = Date.now();
      run = {
        version: 1,
        runId: String(runId || ""),
        convId: String(convId || ""),
        turnId: String(turnId || ""),
        goalPreview: String(goalPreview || "").slice(0, 200),
        status: RUN_STATUS.RUNNING,
        config: clone(normalized.value),
        plan: [],
        stepIndex: 0,
        toolCalls: 0,
        approvals: 0,
        errorCode: "",
        createdAt: at,
        updatedAt: at,
      };
    }
    runs.set(run.runId, run);
    controllers.set(run.runId, new AbortController());
    recordEvent({ runId: run.runId, type: "run-start", code: run.status });
    return clone(run);
  }

  function state(runId) {
    const inMemory = runs.get(runId);
    if (inMemory) return clone(inMemory);
    return runStore.get(runId);
  }

  function markWaiting(runId, tool) {
    const run = runs.get(runId);
    if (!run || !ACTIVE_STATUSES.has(run.status) || run.status === RUN_STATUS.PAUSED) return;
    persistStatus(runId, RUN_STATUS.WAITING_APPROVAL);
    recordEvent({ runId, type: "approval-pending", tool });
  }

  function markApprovalResult(runId, tool) {
    const run = runs.get(runId);
    if (!run || run.status !== RUN_STATUS.WAITING_APPROVAL) return;
    persistStatus(runId, RUN_STATUS.RUNNING);
    recordEvent({ runId, type: "approval-result", tool });
  }

  function combineSignal(external, internal) {
    if (!external) return internal;
    if (external === internal) return internal;
    if (typeof AbortSignal.any === "function") return AbortSignal.any([external, internal]);
    return internal;
  }

  async function executeTool({ runId, call, context = {}, signal = null } = {}) {
    const run = runs.get(runId);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (run.status === RUN_STATUS.PAUSED) return fail("RUN_PAUSED", "运行已暂停");
    if (run.status === RUN_STATUS.WAITING_APPROVAL) {
      return fail("RUN_WAITING_APPROVAL", "运行正在等待审批");
    }
    if (TERMINAL_STATUSES.has(run.status)) return fail("RUN_TERMINAL", "运行已结束");
    const internal = controllers.get(runId)?.signal || new AbortController().signal;
    const effectiveSignal = combineSignal(signal, internal);
    const onApproval = (event) => {
      if (event?.phase === "pending") markWaiting(runId, event.tool);
      else if (event?.phase === "result") markApprovalResult(runId, event.tool);
    };
    const startedAt = Date.now();
    let result;
    try {
      result = await registry.execute({
        runId,
        call,
        signal: effectiveSignal,
        context: {
          ...context,
          turnId: String(context.turnId || run.turnId || "").slice(0, 80),
          runId,
          signal: effectiveSignal,
          onApproval,
        },
      });
    } catch (error) {
      const code = String(error?.code || "RUNTIME_FAILED");
      recordEvent({ runId, type: "tool-end", tool: call?.name, code });
      return fail(code, String(error?.message || error).slice(0, 240));
    }
    recordEvent({
      runId,
      type: "tool-end",
      tool: call?.name,
      code: result?.code || (result?.ok === false ? "FAILED" : "OK"),
      ms: Date.now() - startedAt,
    });
    return result;
  }

  function pause(runId) {
    const run = runs.get(runId);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (run.status !== RUN_STATUS.RUNNING) return fail("RUN_NOT_RUNNING", "运行不在执行态");
    persistStatus(runId, RUN_STATUS.PAUSED);
    return { ok: true, status: RUN_STATUS.PAUSED };
  }

  function resume(runId) {
    const run = runs.get(runId);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (run.status !== RUN_STATUS.PAUSED) return fail("RUN_NOT_PAUSED", "运行未暂停");
    persistStatus(runId, RUN_STATUS.RUNNING);
    return { ok: true, status: RUN_STATUS.RUNNING };
  }

  function finish(runId, { status = RUN_STATUS.DONE, errorCode = "" } = {}) {
    const run = runs.get(runId);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (!TERMINAL_STATUSES.has(status)) return fail("BAD_STATUS", "结束状态不合法");
    if (TERMINAL_STATUSES.has(run.status)) {
      return { ok: true, status: run.status, ignored: true };
    }
    persistStatus(runId, status, errorCode ? { errorCode } : {});
    cleanupRun(runId);
    recordEvent({ runId, type: "run-end", code: errorCode || status });
    return { ok: true, status };
  }

  function recordVerification(runId, verification) {
    const result = persistVerification({ runStore, runId, verification });
    if (result.ok && result.verification) {
      const run = runs.get(runId);
      if (run) run.verification = { ...result.verification };
    }
    return result;
  }

  function stop(runId, reason = "用户停止") {
    const run = runs.get(runId);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (TERMINAL_STATUSES.has(run.status)) {
      return { ok: true, status: run.status, ignored: true };
    }
    try {
      processRegistry?.stopRun?.(runId, reason);
    } catch (error) {
      log("runtime 终止进程失败：" + String(error?.message || error));
    }
    controllers.get(runId)?.abort();
    cleanupRun(runId);
    persistStatus(runId, RUN_STATUS.STOPPED, { errorCode: "USER_STOP" });
    try {
      approval?.cancelRun?.(runId, reason);
    } catch (error) {
      log("runtime 取消失败：" + String(error?.message || error));
    }
    recordEvent({ runId, type: "run-end", code: "USER_STOP" });
    return { ok: true, status: RUN_STATUS.STOPPED };
  }

  function cancelAll(reason = "用户停止") {
    let cancelled = 0;
    for (const [runId, run] of runs) {
      if (!ACTIVE_STATUSES.has(run.status)) continue;
      if (stop(runId, reason).ok) cancelled += 1;
    }
    return { ok: true, cancelled };
  }

  function markInterrupted() {
    try {
      return runStore.markInterrupted();
    } catch (error) {
      log("runtime 中断恢复失败：" + String(error?.message || error));
      return { ok: false, count: 0 };
    }
  }

  return {
    begin,
    executeTool,
    pause,
    resume,
    finish,
    recordVerification,
    stop,
    cancelAll,
    state,
    markInterrupted,
    activeIds: () => [...runs.keys()],
  };
}
