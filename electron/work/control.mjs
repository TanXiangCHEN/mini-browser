/**
 * 工作模式 V2 · 控制面（Task 13）
 *
 * 把 UI 的任务启动 / 状态查询 / 暂停恢复停止 / 审批 / 回滚，收敛成一组可单测的
 * 纯编排逻辑。本模块不接触 Electron、不直接读写文件：
 * - 运行实例由 workRuntimeProvider 注册（按 runId 查询）；
 * - 审批仍走既有 cliGate，模型永远拿不到 confirm；
 * - 事件通过注入的 emit 广播给渲染层（work-event / work-approval / work-state）。
 */
import { normalizeWorkConfig } from "./contracts.mjs";

const RUN_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const ACTIVE_STATUSES = new Set(["preparing", "running", "paused", "waiting-approval"]);
const MAX_TRACKED_PENDING = 32;

/** cliGate 待确认项的 app → 工具名与影响面（审批卡据此显示「工具 · 命令 · 影响」）。 */
const APP_PREVIEW = Object.freeze({
  "workspace-patch": { toolName: "workspace_apply_patch", effects: ["fs.write"] },
  "workspace-process": { toolName: "process_run", effects: ["process", "fs.write"] },
  "workspace-verification": { toolName: "verification_run", effects: ["process"] },
  browser: { toolName: "browser_action", effects: ["browser"] },
});

/** 按工具名推断影响面（未知工具不臆造影响）。 */
export function effectsForTool(tool) {
  const name = String(tool || "");
  if (!name) return [];
  if (name.startsWith("desktop_")) return ["desktop"];
  if (name === "process_run" || name === "verification_run" || name === "process_stop") {
    return ["process"];
  }
  if (name === "workspace_apply_patch" || name === "workspace_write") return ["fs.write"];
  if (name.startsWith("workspace_")) return ["fs.read"];
  if (name === "browser_action" || name.startsWith("browser_")) return ["browser"];
  return [];
}

function fail(code, error) {
  return { ok: false, code, error };
}

function clean(value, max) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function createWorkControl({
  provider = null,
  gate = null,
  isEnabled = () => true,
  isolation = () => false,
  startRun = null,
  activeRun = null,
  findSession = null,
  workspaceRootFor = null,
  changedFiles = null,
  emit = () => {},
  now = Date.now,
  log = () => {},
} = {}) {
  /** 已启动但 runtime 尚未 begin 的运行（start 返回后立刻 workState 也能看到 preparing）。 */
  const pendingStarts = new Map();
  /** 已回滚的 runId（内存态，重启后回滚按钮按实际文件变化重新判断）。 */
  const rolledBack = new Set();
  let seq = 0;
  let lastEventKey = "";
  let lastEventAt = 0;

  function safeProvider() {
    try {
      const value = typeof provider === "function" ? provider() : provider;
      return value && typeof value === "object" ? value : null;
    } catch (error) {
      log("work control provider 不可用：" + String(error?.message || error));
      return null;
    }
  }

  function enabled() {
    try {
      return isEnabled() === true;
    } catch {
      return false;
    }
  }

  function isolated() {
    try {
      return isolation() === true;
    } catch {
      return false;
    }
  }

  function nextRunId() {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const at = Number(now()) || Date.now();
      const id = "run-t" + at.toString(36) + "-" + (++seq).toString(36);
      if (RUN_ID_RE.test(id) && !pendingStarts.has(id) && !runtimeFor(id)) return id;
    }
    return "run-t" + (Number(now()) || Date.now()).toString(36) + "-" + Date.now().toString(36);
  }

  function runtimeEntry(runId) {
    const p = safeProvider();
    if (!p || typeof p.getRuntime !== "function") return null;
    try {
      return p.getRuntime(runId) || null;
    } catch {
      return null;
    }
  }

  function runtimeFor(runId) {
    const entry = runtimeEntry(runId);
    return entry && entry.runtime ? entry.runtime : null;
  }

  function pendingsForRun(runId) {
    if (!gate || typeof gate.state !== "function") return [];
    try {
      const state = gate.state();
      const list = Array.isArray(state?.pendings) ? state.pendings : [];
      return list.filter((item) => String(item?.runId || "") === runId);
    } catch {
      return [];
    }
  }

  function filesForRun(run) {
    if (typeof changedFiles !== "function") return [];
    try {
      const list = changedFiles(run);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function enrich(run) {
    const runId = String(run.runId || "");
    const config = run.config && typeof run.config === "object" ? run.config : {};
    const isIsolated = isolated() && config.sandbox !== "full-access";
    return {
      ...run,
      isolation: isIsolated ? "isolated" : "guarded",
      pending: pendingsForRun(runId),
      changedFiles: filesForRun(run),
      rolledBack: rolledBack.has(runId),
    };
  }

  /** 原始（未投影）运行状态：内存 runtime → 落盘 store → 启动中的 preparing 占位。 */
  function rawState(runId) {
    const rid = String(runId || "");
    if (!rid || !RUN_ID_RE.test(rid)) return null;
    let run = null;
    const runtime = runtimeFor(rid);
    if (runtime && typeof runtime.state === "function") {
      try {
        run = runtime.state(rid);
      } catch {
        run = null;
      }
    }
    if (!run) {
      const p = safeProvider();
      try {
        run = p && typeof p.getStore === "function" ? p.getStore()?.get?.(rid) || null : null;
      } catch {
        run = null;
      }
    }
    if (run) {
      pendingStarts.delete(rid);
    } else {
      run = pendingStarts.get(rid) || null;
    }
    return run ? enrich(run) : null;
  }

  function emitSafe(event) {
    try {
      emit(event);
    } catch (error) {
      log("work control 事件发送失败：" + String(error?.message || error));
    }
  }

  function emitState(runId) {
    const rid = String(runId || "");
    if (!rid) return;
    const state = rawState(rid);
    if (!state) return;
    emitSafe({ type: "work-state", runId: rid, state });
  }

  function checkRunId(runId) {
    const id = String(runId || "").trim();
    if (!id) return fail("BAD_RUN_ID", "缺少 runId");
    if (!RUN_ID_RE.test(id)) return fail("BAD_RUN_ID", "runId 只能是字母、数字、下划线和连字符");
    return { ok: true, id };
  }

  async function start(input = {}, windowId) {
    if (!enabled()) return fail("WORK_DISABLED", "工作运行时 V2 未开启");
    if (typeof startRun !== "function") return fail("START_UNAVAILABLE", "工作运行时不可用");
    const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const goal = String(raw.goal || "")
      .trim()
      .slice(0, 4000);
    if (!goal) return fail("EMPTY_GOAL", "请先填写任务目标");
    const convId = clean(raw.convId, 80);
    let workspaceRoot = String(raw.workspaceRoot || "").trim();
    if (!workspaceRoot && typeof workspaceRootFor === "function") {
      try {
        workspaceRoot = String(workspaceRootFor(windowId, convId) || "").trim();
      } catch (error) {
        log("work control 解析工作区失败：" + String(error?.message || error));
        workspaceRoot = "";
      }
    }
    const normalized = normalizeWorkConfig({
      workspaceRoot,
      sandbox: raw.sandbox,
      approval: raw.approval,
      network: raw.network,
      desktop: raw.desktop,
      reasoning: raw.reasoning,
    });
    if (!normalized.ok) return normalized;

    const runId = nextRunId();
    const at = Number(now()) || Date.now();
    pendingStarts.set(runId, {
      runId,
      convId,
      goalPreview: goal.slice(0, 200),
      status: "preparing",
      config: normalized.value,
      plan: [],
      stepIndex: 0,
      toolCalls: 0,
      approvals: 0,
      errorCode: "",
      createdAt: at,
      updatedAt: at,
    });
    while (pendingStarts.size > MAX_TRACKED_PENDING)
      pendingStarts.delete(pendingStarts.keys().next().value);

    let started;
    try {
      started = await startRun({
        windowId,
        runId,
        goal,
        config: normalized.value,
        convId,
      });
    } catch (error) {
      pendingStarts.delete(runId);
      return fail("START_FAILED", String(error?.message || error));
    }
    if (!started || started.ok === false) {
      pendingStarts.delete(runId);
      return started && typeof started === "object"
        ? started
        : fail("START_FAILED", "任务启动失败");
    }
    const resolvedConv = clean(started.convId || convId, 80);
    const pending = pendingStarts.get(runId);
    if (pending && resolvedConv) pending.convId = resolvedConv;
    emitState(runId);
    return { ok: true, runId, convId: resolvedConv };
  }

  function state(runId, windowId) {
    let rid = String(runId || "").trim();
    if (!rid && typeof activeRun === "function") {
      try {
        rid = String(activeRun(windowId)?.runId || "").trim();
      } catch {
        rid = "";
      }
    }
    const checked = checkRunId(rid);
    if (!checked.ok) return rid ? checked : fail("RUN_NOT_FOUND", "当前没有运行中的任务");
    const snapshot = rawState(checked.id);
    if (!snapshot) return fail("RUN_NOT_FOUND", "没有这个运行");
    return { ok: true, runId: checked.id, state: snapshot };
  }

  function pause(runId) {
    const checked = checkRunId(runId);
    if (!checked.ok) return checked;
    const session = typeof findSession === "function" ? findSession(checked.id) : null;
    if (session && typeof session.pause === "function") {
      const r = session.pause();
      if (r && r.ok === false) return fail("RUN_NOT_RUNNING", String(r.error || "运行不在执行态"));
      emitState(checked.id);
      return { ok: true, runId: checked.id, status: "paused" };
    }
    const runtime = runtimeFor(checked.id);
    if (!runtime || typeof runtime.pause !== "function")
      return fail("RUN_NOT_FOUND", "没有这个运行");
    const r = runtime.pause(checked.id);
    if (r && r.ok === false) return r;
    emitState(checked.id);
    return { ok: true, runId: checked.id, ...(r || {}) };
  }

  function resume(runId) {
    const checked = checkRunId(runId);
    if (!checked.ok) return checked;
    const session = typeof findSession === "function" ? findSession(checked.id) : null;
    if (session && typeof session.resume === "function") {
      const r = session.resume();
      if (r && r.ok === false) return fail("RUN_NOT_PAUSED", String(r.error || "运行未暂停"));
      emitState(checked.id);
      return { ok: true, runId: checked.id, status: "running" };
    }
    const runtime = runtimeFor(checked.id);
    if (!runtime || typeof runtime.resume !== "function")
      return fail("RUN_NOT_FOUND", "没有这个运行");
    const r = runtime.resume(checked.id);
    if (r && r.ok === false) return r;
    emitState(checked.id);
    return { ok: true, runId: checked.id, ...(r || {}) };
  }

  function stop(runId) {
    const checked = checkRunId(runId);
    if (!checked.ok) return checked;
    const session = typeof findSession === "function" ? findSession(checked.id) : null;
    if (session && typeof session.stop === "function") {
      session.stop();
      emitState(checked.id);
      return { ok: true, runId: checked.id, status: "stopped" };
    }
    const runtime = runtimeFor(checked.id);
    if (!runtime || typeof runtime.stop !== "function")
      return fail("RUN_NOT_FOUND", "没有这个运行");
    const r = runtime.stop(checked.id, "用户停止");
    if (r && r.ok === false) return r;
    emitState(checked.id);
    return { ok: true, runId: checked.id, ...(r || {}) };
  }

  function findPending(id) {
    if (!gate || typeof gate.state !== "function") return null;
    try {
      const state = gate.state();
      const list = Array.isArray(state?.pendings) ? state.pendings : [];
      return list.find((item) => String(item?.id || "") === id) || null;
    } catch {
      return null;
    }
  }

  /** 只允许处理工作运行产生的待确认项（origin=work:<runId> 或 runId=run-*）。 */
  function isWorkPending(pending) {
    if (!pending) return false;
    const origin = String(pending.origin || "");
    const runId = String(pending.runId || "");
    return origin.startsWith("work:") || runId.startsWith("run-");
  }

  async function approve(input = {}) {
    const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const id = String(raw.id || "").trim();
    if (!id) return fail("BAD_APPROVAL_ID", "缺少待确认项 id");
    if (!gate || typeof gate.confirm !== "function")
      return fail("APPROVAL_UNAVAILABLE", "确认闸不可用");
    const scope = raw.scope === "session" ? "session" : "once";
    const token = typeof raw.token === "string" ? raw.token : "";
    const pending = findPending(id);
    if (!pending) return fail("APPROVAL_NOT_FOUND", "找不到这个待确认项（可能已处理或已过期）");
    if (!isWorkPending(pending)) return fail("APPROVAL_NOT_WORK", "该待确认项不属于工作运行时");
    const origin = "work:" + String(pending.runId || "");
    let terminal;
    try {
      terminal = await gate.confirm({ id, approve: true, scope, token, origin });
    } catch (error) {
      return fail("APPROVE_FAILED", String(error?.message || error));
    }
    if (!terminal || terminal.ok === false) {
      return {
        ok: false,
        code: String(terminal?.code || "APPROVAL_REJECTED"),
        error: String(terminal?.error || terminal?.msg || "确认未生效"),
        gate: terminal || null,
      };
    }
    if (pending.runId) emitState(String(pending.runId));
    return { ok: true, id, scope, gate: terminal };
  }

  function reject(input = {}) {
    const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const id = String(raw.id || "").trim();
    if (!id) return fail("BAD_APPROVAL_ID", "缺少待确认项 id");
    if (!gate || typeof gate.reject !== "function")
      return fail("APPROVAL_UNAVAILABLE", "确认闸不可用");
    const reason = clean(raw.reason, 120) || "用户拒绝";
    const pending = findPending(id);
    if (!pending) return fail("APPROVAL_NOT_FOUND", "找不到这个待确认项（可能已处理或已过期）");
    if (!isWorkPending(pending)) return fail("APPROVAL_NOT_WORK", "该待确认项不属于工作运行时");
    let r;
    try {
      r = gate.reject({ id, reason });
    } catch (error) {
      return fail("REJECT_FAILED", String(error?.message || error));
    }
    if (!r || r.ok === false) return fail("REJECT_FAILED", String(r?.error || "拒绝未生效"));
    if (pending.runId) emitState(String(pending.runId));
    return { ok: true, id, rejected: true };
  }

  function rollback(runId) {
    const checked = checkRunId(runId);
    if (!checked.ok) return checked;
    const run = rawState(checked.id);
    if (!run) return fail("RUN_NOT_FOUND", "没有这个运行");
    if (ACTIVE_STATUSES.has(String(run.status || ""))) {
      return fail("RUN_ACTIVE", "任务仍在执行，先停止再回滚");
    }
    if (rolledBack.has(checked.id)) return fail("ALREADY_ROLLED_BACK", "本次改动已经回滚过");
    const entry = runtimeEntry(checked.id);
    const rollbackRun = entry && typeof entry.rollback === "function" ? entry.rollback : null;
    if (!rollbackRun)
      return fail("ROLLBACK_UNAVAILABLE", "回滚不可用（未启用补丁事务或找不到运行）");
    let result;
    try {
      result = rollbackRun(checked.id);
    } catch (error) {
      return fail("ROLLBACK_FAILED", String(error?.message || error));
    }
    if (!result || result.ok === false) {
      return fail(String(result?.code || "ROLLBACK_FAILED"), String(result?.error || "回滚失败"));
    }
    rolledBack.add(checked.id);
    emitState(checked.id);
    return { ok: true, runId: checked.id, rollback: result };
  }

  /** runtime / tool registry 事件出口：短窗去重后转发，并在状态类事件后补发完整 work-state。 */
  function onRuntimeEvent(event) {
    if (!event || typeof event !== "object") return;
    const type = String(event.type || "");
    const runId = String(event.runId || "");
    const at = Number(now()) || Date.now();
    const key =
      type + "|" + runId + "|" + String(event.tool || "") + "|" + String(event.code || "");
    // tool-registry 与 runtime 都会发 tool-end，60ms 内同键只保留一条，避免时间线重复。
    if (key === lastEventKey && at - lastEventAt < 60) return;
    lastEventKey = key;
    lastEventAt = at;
    emitSafe({ type: "work-event", event });
    if (type === "run-end") pendingStarts.delete(runId);
    if (
      runId &&
      (type === "run-start" ||
        type === "run-status" ||
        type === "run-end" ||
        type === "approval-pending" ||
        type === "approval-result")
    ) {
      emitState(runId);
    }
  }

  function pendingPreview(pending) {
    const app = String(pending?.app || "");
    const mapped = APP_PREVIEW[app] || null;
    const toolName = mapped
      ? mapped.toolName
      : clean(pending?.label || pending?.cmd || app || "工具动作", 80) || "工具动作";
    const effects = mapped ? mapped.effects.slice() : effectsForTool(toolName);
    const runId = String(pending?.runId || "");
    let cwd = "";
    if (runId) {
      const run = rawState(runId);
      cwd = String(run?.config?.workspaceRoot || "");
    }
    return {
      toolName,
      command: clean(pending?.cmdText || pending?.cmd || "", 200),
      cwd,
      effects,
    };
  }

  /** cliGate 事件出口：工作运行入待确认时，转成审批卡事件（带 id/token/expiresAt/preview）。 */
  function onGateEvent(event) {
    if (!event || typeof event !== "object") return;
    if (String(event.type || "") !== "cli-confirm") return;
    const runId = String(event.runId || "");
    if (!runId || !RUN_ID_RE.test(runId)) return;
    if (String(event.phase || "") !== "pending") return;
    const pending = findPending(String(event.id || "")) || event;
    emitSafe({
      type: "work-approval",
      id: String(event.id || ""),
      runId,
      token: typeof pending?.token === "string" ? pending.token : "",
      expiresAt: Number(pending?.expiresAt) || 0,
      note: String(pending?.reason || "").slice(0, 120),
      preview: pendingPreview({ ...pending, runId }),
    });
    emitState(runId);
  }

  function activeIds() {
    const p = safeProvider();
    if (!p || typeof p.listRuntimes !== "function") return [...pendingStarts.keys()];
    try {
      return [...p.listRuntimes()];
    } catch {
      return [...pendingStarts.keys()];
    }
  }

  return {
    start,
    state,
    pause,
    resume,
    stop,
    approve,
    reject,
    rollback,
    onRuntimeEvent,
    onGateEvent,
    activeIds,
  };
}
