/**
 * 工作模式 V2 · 审批门面
 *
 * 不重新实现确认机制，只把现有 cliGate 的提交、等待和定向取消包装成运行时
 * 需要的接口。模型没有任何方法可以确认自己的动作。
 */

function project(value = {}) {
  const out = {};
  for (const key of [
    "ok",
    "pending",
    "id",
    "runId",
    "state",
    "app",
    "cmd",
    "text",
    "code",
    "msg",
    "confirmed",
    "note",
    "cancelled",
  ]) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out;
}

export function createWorkApproval({ cliGate } = {}) {
  if (
    !cliGate ||
    typeof cliGate.submit !== "function" ||
    typeof cliGate.waitTerminal !== "function"
  ) {
    throw new Error("work approval 需要 cliGate");
  }

  function submitPending(task = {}) {
    try {
      return project(cliGate.submit(task));
    } catch (error) {
      return { ok: false, code: "APPROVAL_FAILED", msg: String(error?.message || error) };
    }
  }

  async function submitAwait(task = {}, { signal = null, timeoutMs = null } = {}) {
    const submitted = cliGate.submit(task);
    if (!submitted?.ok || !submitted.pending) {
      try {
        task.cleanup?.(submitted?.code || "SUBMIT_FAILED");
      } catch {
        /* cleanup is best effort */
      }
      return project(submitted);
    }
    try {
      const waitMs = Math.max(
        1,
        Math.min(Number(timeoutMs) || Number(task.approvalWaitMs) || 330_000, 20 * 60 * 1000),
      );
      const terminal = await cliGate.waitTerminal(submitted.id, waitMs, signal);
      const projected = project({
        ...terminal,
        id: terminal?.id || submitted.id,
        runId: terminal?.runId || submitted.runId || task.runId || "",
        confirmed: !["EXPIRED", "TIMEOUT", "ABORTED", "REJECTED", "DENIED"].includes(
          String(terminal?.code || ""),
        ),
      });
      if (!projected.confirmed) {
        if (terminal?.code === "TIMEOUT" && typeof cliGate.reject === "function") {
          cliGate.reject({ id: submitted.id, reason: "等待补丁审批超时" });
        } else if (terminal?.code === "ABORTED" && typeof cliGate.cancelRun === "function") {
          cliGate.cancelRun(submitted.runId || task.runId, "任务停止");
        }
        task.cleanup?.(terminal?.code || "REJECTED");
      }
      return projected;
    } catch (error) {
      try {
        task.cleanup?.("APPROVAL_FAILED");
      } catch {
        /* cleanup is best effort */
      }
      return { ok: false, code: "APPROVAL_FAILED", msg: String(error?.message || error) };
    }
  }

  function cancelRun(runId, reason = "任务停止") {
    if (typeof cliGate.cancelRun !== "function") {
      return { ok: false, code: "CANCEL_UNAVAILABLE", msg: "确认闸不支持运行级取消" };
    }
    return cliGate.cancelRun(runId, reason);
  }

  function cancelAll(reason = "任务停止") {
    if (typeof cliGate.cancelAll !== "function") {
      return { ok: false, code: "CANCEL_UNAVAILABLE", msg: "确认闸不支持全部取消" };
    }
    return cliGate.cancelAll(reason);
  }

  function result(id) {
    return project(cliGate.result(id));
  }

  function state() {
    return cliGate.state();
  }

  return {
    submitPending,
    submitAwait,
    cancelRun,
    cancelAll,
    result,
    state,
  };
}
