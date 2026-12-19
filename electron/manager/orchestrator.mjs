/**
 * AI 项目群 · 自动化任务管理编排器（M1：纯逻辑，零 Electron / 网络依赖）
 *
 * run 状态机：
 *   idle → planning → running → draining → done
 *                         └──────────────→ failed
 *   人工 stop / 倒计时到点都进 draining：停止派新单，等在途任务收尾（grace），
 *   超过 grace 仍未完成的标 interrupted，绝不谎报完成。
 *
 * 设计约束：
 *  1. 时间全部由注入的 now() 提供，测试用假 clock 可完整验收，不依赖定时器精度；
 *  2. tick() 是唯一推进入口，定时器/IPC 留给 M5 的 wire 层，本模块不持有 timer；
 *  3. planner / executor / reviewer / store 全部依赖注入，本模块不 import 模型与网络；
 *  4. 派单有上限（总数 + 并发 + 重试），防止自动化失控烧 token；
 *  5. 每个子步骤独立吞掉异常并分类，单任务失败不会中断整轮 tick。
 */
import { createMemoryStore } from "./store.mjs";
import { taskFail } from "./failures.mjs";
import { normalizeManualTasks, mergeTasks } from "./manual-tasks.mjs";
import { resolveStyle } from "./style.mjs";
import { finalCheck } from "../creed/final-check.mjs";
import { mergeRules } from "../creed/style-rules.mjs";

export const RUN_STATES = Object.freeze([
  "idle",
  "planning",
  "running",
  "draining",
  "done",
  "failed",
]);
export const TASK_STATES = Object.freeze([
  "pending",
  "inflight",
  "review",
  "accepted",
  "rejected",
  "timeout",
  "interrupted",
  "failed",
]);
export const CHANNELS = Object.freeze(["local", "peer"]);

export const DEFAULT_LIMITS = Object.freeze({
  minDurationMs: 5 * 60 * 1000,
  maxDurationMs: 8 * 60 * 60 * 1000,
  defaultDurationMs: 30 * 60 * 1000,
  minTickMs: 2000,
  maxTickMs: 30_000,
  defaultTickMs: 5000,
  maxMaxTasks: 100,
  defaultMaxTasks: 20,
  maxConcurrency: 8,
  defaultConcurrency: 2,
  minTaskTimeoutMs: 30 * 1000,
  maxTaskTimeoutMs: 60 * 60 * 1000,
  defaultTaskTimeoutMs: 10 * 60 * 1000,
  maxGraceMs: 30 * 60 * 1000,
  defaultGraceMs: 120 * 1000,
  maxAttempts: 10,
  defaultMaxAttempts: 3,
  maxConsecutiveErrors: 5,
});

function clone(value) {
  return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
}

function emptyStats() {
  return {
    planned: 0,
    dispatched: 0,
    completed: 0,
    accepted: 0,
    rejected: 0,
    timedOut: 0,
    exhausted: 0,
    interrupted: 0,
    errors: 0,
  };
}

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return NaN;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** 校验启动参数。fail-closed：任何越界都拒绝，不静默夹到默认值。 */
export function validateStart(input = {}, limits = DEFAULT_LIMITS, nowMs = Date.now()) {
  const goal = String(input?.goal ?? "").trim();
  if (!goal || goal.length > 2000)
    return { ok: false, code: "BAD_GOAL", error: "目标不能为空且不超过 2000 字" };
  const durationMs = Number(
    input?.durationMs === undefined ? limits.defaultDurationMs : input.durationMs,
  );
  if (
    !Number.isFinite(durationMs) ||
    durationMs < limits.minDurationMs ||
    durationMs > limits.maxDurationMs
  )
    return {
      ok: false,
      code: "BAD_DURATION",
      error: `时长需在 ${limits.minDurationMs / 60000}–${limits.maxDurationMs / 3600000}小时之间`,
    };
  const tickMs = clampInt(input?.tickMs, limits.defaultTickMs, limits.minTickMs, limits.maxTickMs);
  if (!Number.isFinite(tickMs)) return { ok: false, code: "BAD_TICK", error: "tick 间隔不合法" };
  const maxTasks = clampInt(input?.maxTasks, limits.defaultMaxTasks, 1, limits.maxMaxTasks);
  if (!Number.isFinite(maxTasks))
    return { ok: false, code: "BAD_MAX_TASKS", error: "任务上限不合法" };
  const concurrency = clampInt(
    input?.concurrency,
    limits.defaultConcurrency,
    1,
    limits.maxConcurrency,
  );
  if (!Number.isFinite(concurrency))
    return { ok: false, code: "BAD_CONCURRENCY", error: "并发上限不合法" };
  const taskTimeoutMs = Number(
    input?.taskTimeoutMs === undefined ? limits.defaultTaskTimeoutMs : input.taskTimeoutMs,
  );
  if (
    !Number.isFinite(taskTimeoutMs) ||
    taskTimeoutMs < limits.minTaskTimeoutMs ||
    taskTimeoutMs > limits.maxTaskTimeoutMs
  )
    return { ok: false, code: "BAD_TASK_TIMEOUT", error: "单任务超时不合法" };
  const graceMs = Number(input?.graceMs === undefined ? limits.defaultGraceMs : input.graceMs);
  if (!Number.isFinite(graceMs) || graceMs < 0 || graceMs > limits.maxGraceMs)
    return { ok: false, code: "BAD_GRACE", error: "收尾宽限期不合法" };
  const maxAttempts = clampInt(
    input?.maxAttempts,
    limits.defaultMaxAttempts,
    1,
    limits.maxAttempts,
  );
  if (!Number.isFinite(maxAttempts))
    return { ok: false, code: "BAD_ATTEMPTS", error: "重试上限不合法" };
  const channels =
    Array.isArray(input?.channels) && input.channels.length
      ? input.channels.map((c) => String(c))
      : [...CHANNELS];
  if (channels.some((c) => !CHANNELS.includes(c)))
    return { ok: false, code: "BAD_CHANNELS", error: "执行通道只支持 local / peer" };
  // 管理员风格：非法值回退 balanced，绝不因风格放宽验收闸门。
  const adminStyle = resolveStyle(input?.adminStyle).id;
  // 用户指定任务：按白名单成员收敛；数量/字段在 manual-tasks 里已限制。
  const manualTasks = normalizeManualTasks(input?.manualTasks, input?.members);
  const at = Number(nowMs);
  if (!Number.isFinite(at)) return { ok: false, code: "BAD_TIME", error: "当前时间不合法" };
  return {
    ok: true,
    value: {
      goal,
      durationMs: Math.floor(durationMs),
      tickMs,
      maxTasks,
      concurrency,
      taskTimeoutMs: Math.floor(taskTimeoutMs),
      graceMs: Math.floor(graceMs),
      maxAttempts,
      channels: [...new Set(channels)],
      groupId: String(input?.groupId ?? "")
        .trim()
        .slice(0, 80),
      adminStyle,
      manualTasks,
      members: Array.isArray(input?.members)
        ? input.members.map((m) => ({
            id: String(m?.id ?? "").slice(0, 80),
            kind: String(m?.kind ?? ""),
          }))
        : [],
      at,
    },
  };
}

function normalizeTask(spec, index, runId, channels, t) {
  const wanted = String(spec?.channel ?? "local");
  return {
    id: String(spec?.id || `task-${index + 1}`).slice(0, 80),
    runId,
    title:
      String(spec?.title ?? spec?.task ?? "")
        .trim()
        .slice(0, 120) || `任务 ${index + 1}`,
    project: String(spec?.project ?? "")
      .trim()
      .slice(0, 80),
    label:
      String(spec?.label ?? "general")
        .trim()
        .slice(0, 30) || "general",
    channel: channels.includes(wanted) ? wanted : "local",
    acceptance: String(spec?.acceptance ?? "")
      .trim()
      .slice(0, 500),
    // 来源与指派：user=用户指定，admin=管理员规划；默认 admin 兼容旧调用。
    origin: String(spec?.origin ?? "admin") === "user" ? "user" : "admin",
    assignee: String(spec?.assignee ?? "")
      .trim()
      .slice(0, 80),
    assigneeName: String(spec?.assigneeName ?? "")
      .trim()
      .slice(0, 40),
    status: "pending",
    attempts: 0,
    owner: "",
    note: "",
    artifact: "",
    createdAt: t,
    deadlineAt: 0,
  };
}

function buildSummary(run, tasks, deps = {}) {
  const summary = {
    runId: run.runId,
    goal: run.goal,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    elapsedMs: run.endedAt - run.startedAt,
    endReason: run.endReason,
    stats: { ...run.stats },
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      channel: task.channel,
      status: task.status,
      attempts: task.attempts,
      artifactChars: String(task.artifact || "").length,
      note: task.note,
      reviewOrigin: task.reviewOrigin || "",
      reviewChecklist: task.reviewChecklist || null,
      origin: task.origin || "admin",
      assignee: task.assignee || "",
      assigneeName: task.assigneeName || "",
    })),
  };
  // 第五层终检：任一拦网未过就标 pending，不让 done 变成「谎报完成」。
  summary.delivery = finalCheck({
    tasks,
    summary,
    workspace: deps.workspace || null,
    now: deps.now,
  });
  return summary;
}

/**
 * @param {{
 *   now?:()=>number, store?:object, planner?:object, executor?:object,
 *   reviewer?:object, limits?:object, onLog?:(e:object)=>void,
 *   idGen?:(kind:string)=>string,
 *   workspace?:object, ruleSource?:()=>any[],
 *   ruleSink?:(input:{reason:string,title:string,goal:string,origin:string,runId:string})=>object
 *   delegation?:{cancelParent?:(parentRunId:string,reason:string)=>any}  // Task 14：父停止级联取消子委派
 * }} deps
 */
export function createOrchestrator(deps = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(deps.limits || {}) };
  const store = deps.store || createMemoryStore();
  const planner = deps.planner || null;
  const executor = deps.executor || null;
  const reviewer = deps.reviewer || null;
  const onLog = typeof deps.onLog === "function" ? deps.onLog : () => {};
  const idGen =
    typeof deps.idGen === "function"
      ? deps.idGen
      : (kind) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  let current = null;
  const inflight = new Map(); // taskId → { dispatchedAt, deadlineAt }
  let consecutiveErrors = 0;

  function now() {
    const t = Number(typeof deps.now === "function" ? deps.now() : Date.now());
    return Number.isFinite(t) ? t : Date.now();
  }

  function audit(event, data = {}) {
    if (!current) return;
    try {
      store.appendAudit(current.runId, { event, at: now(), ...data });
    } catch {
      // 审计失败不能反过来打断状态机；M5 的持久化 store 会单独记录自身错误
    }
    onLog({ event, runId: current.runId, ...data });
  }

  function snapshot() {
    return current ? clone(current) : { status: "idle", stats: emptyStats() };
  }

  function saveTasks(tasks) {
    try {
      store.saveTasks(current.runId, tasks);
    } catch (e) {
      recordError(e, now());
    }
  }

  /** Task 14：父 run 停止/失败时级联取消其全部子委派（模型/审批/进程）。 */
  function cascadeCancelChildren(reason) {
    const delegation = deps.delegation;
    if (!current || !delegation || typeof delegation.cancelParent !== "function") return;
    try {
      delegation.cancelParent(current.runId, reason);
    } catch (e) {
      audit("delegation:cascade-failed", { error: String(e?.message || e).slice(0, 160) });
    }
  }

  function failRun(code, message, t = now()) {
    if (!current || current.status === "done" || current.status === "failed") return;
    current.status = "failed";
    current.endReason = code;
    current.endedAt = t;
    current.failure = { code, message: String(message).slice(0, 300) };
    audit("run:failed", { code, message: current.failure.message });
    cascadeCancelChildren("parent-failed:" + code);
  }

  function recordError(e, t) {
    if (!current) return;
    current.stats.errors += 1;
    consecutiveErrors += 1;
    audit("run:error", {
      code: String(e?.code || "TASK_INTERNAL"),
      message: String(e?.message || e).slice(0, 200),
    });
    if (consecutiveErrors >= limits.maxConsecutiveErrors)
      failRun("TOO_MANY_ERRORS", "连续错误过多，自动化已停止", t);
  }

  /** 失败回炉：attempts+1；到达上限则 failed，否则回 pending 等下一 tick 重派。 */
  function requeue(task, code, reason, t) {
    task.attempts += 1;
    const why = String(reason || "需要重试").slice(0, 300);
    if (task.attempts >= current.limits.maxAttempts) {
      task.status = "failed";
      task.note = `${why}（重试次数已用尽）`;
      current.stats.exhausted += 1;
      audit("task:exhausted", { taskId: task.id, code, attempts: task.attempts });
    } else {
      task.status = "pending";
      task.note = `${why}（第 ${task.attempts} 次重试）`;
      audit("task:requeued", { taskId: task.id, code, attempts: task.attempts });
    }
    void t;
  }

  function beginDrain(reason, t) {
    if (!current || !["planning", "running"].includes(current.status)) return;
    current.status = "draining";
    current.endReason = String(reason || "stop");
    current.drainDeadlineAt = t + current.limits.graceMs;
    audit("run:drain", { reason: current.endReason, drainDeadlineAt: current.drainDeadlineAt });
  }

  async function doPlan(t) {
    if (!planner) {
      failRun("NO_PLANNER", "未接线拆解器，无法开始自动化", t);
      return;
    }
    let specs;
    try {
      specs = await planner.plan({
        goal: current.goal,
        groupId: current.groupId,
        channels: current.channels,
        runId: current.runId,
        adminStyle: current.adminStyle,
        members: current.members,
      });
    } catch (e) {
      recordError(e, t);
      return;
    }
    // 用户指定任务优先于模型拆解；即使模型没返回任务，只要用户指定了也能跑。
    const adminSpecs = Array.isArray(specs) ? specs : [];
    const merged = mergeTasks(current.manualTasks, adminSpecs, current.limits.maxTasks);
    if (merged.length === 0) {
      recordError(taskFail("PLAN_FAILED", "拆解器没有返回任何任务，且没有用户指定任务"), t);
      return;
    }
    const tasks = merged
      .slice(0, current.limits.maxTasks)
      .map((s, i) => normalizeTask(s, i, current.runId, current.channels, t));
    saveTasks(tasks);
    current.stats.planned = tasks.length;
    consecutiveErrors = 0;
    current.status = "running";
    audit("plan:done", { count: tasks.length });
  }

  async function settleInflight(t) {
    if (inflight.size === 0) return;
    const tasks = store.getTasks(current.runId);
    let changed = false;
    for (const [taskId, meta] of [...inflight.entries()]) {
      const task = tasks.find((x) => x.id === taskId);
      if (!task) {
        inflight.delete(taskId);
        continue;
      }
      if (t >= meta.deadlineAt) {
        inflight.delete(taskId);
        task.status = "timeout";
        current.stats.timedOut += 1;
        requeue(task, "TASK_TIMEOUT", "任务执行超时", t);
        changed = true;
        continue;
      }
      if (!executor) continue;
      let result;
      try {
        result = await executor.collect({ taskId, runId: current.runId, channel: task.channel });
      } catch (e) {
        recordError(e, t);
        continue;
      }
      if (result && (result.artifact || result.status === "done")) {
        inflight.delete(taskId);
        task.artifact = String(result.artifact ?? "").slice(0, 4000);
        task.status = "review";
        current.stats.completed += 1;
        changed = true;
        audit("task:collected", { taskId, chars: task.artifact.length });
      }
    }
    if (changed) saveTasks(tasks);
  }

  /**
   * M4：落定一个验收结论——先经 executor.finalize 把 pass/fail 回写内核
   * （accept / reject），再做本地状态迁移。fail-closed：
   *   - 内核回写失败（ok:false）一律不放行，按 fail 回炉，绝不谎报 accepted；
   *   - 未接线 finalize（旧版假依赖）则跳过内核回写，保持本地迁移兼容。
   * origin 记为 model / human，落到 task.reviewOrigin 与审计，供人工否决追溯。
   */
  async function applyVerdict(task, verdict, reason, t, origin = "model") {
    const why = String(reason || (verdict === "pass" ? "验收通过" : "验收未通过"));
    let gate = null;
    if (executor && typeof executor.finalize === "function") {
      try {
        gate = await executor.finalize({
          taskId: task.id,
          runId: current.runId,
          verdict,
          note: verdict === "pass" ? "" : why,
          origin,
        });
      } catch (e) {
        gate = { ok: false, code: "GATE_FAILED", error: String(e?.message || e) };
      }
    }
    const synced = gate ? gate.synced === true : false;
    // 内核动作失败时降级为 fail，保守回炉；本地模型判 pass 也不能越过内核闸门。
    const effective = gate && gate.ok === false ? "fail" : verdict;
    task.reviewOrigin = origin === "human" ? "human" : "model";
    if (effective === "pass") {
      task.status = "accepted";
      current.stats.accepted += 1;
      consecutiveErrors = 0;
      audit("task:accepted", { taskId: task.id, synced, origin: task.reviewOrigin });
    } else {
      task.status = "rejected";
      current.stats.rejected += 1;
      let note = why;
      if (gate && gate.ok === false) {
        current.stats.errors += 1;
        audit("task:gate-failed", {
          taskId: task.id,
          code: gate.code,
          error: gate.error,
          origin: task.reviewOrigin,
        });
        note = `内核验收回写失败：${gate.error || gate.code || "未知错误"}`;
      }
      requeue(task, "TASK_REJECTED", note, t);
      audit("task:rejected", { taskId: task.id, synced, origin: task.reviewOrigin });
      // 第一层硬闸：验收未过的主题，可用件立刻挪进隔离目录，绝不留在正式位置。
      if (deps.workspace && typeof deps.workspace.quarantine === "function") {
        try {
          const q = deps.workspace.quarantine({ topic: task.title || current.goal });
          if (q && q.ok === false)
            audit("workspace:quarantine-failed", { taskId: task.id, code: q.code });
        } catch {
          audit("workspace:quarantine-failed", { taskId: task.id, code: "EXCEPTION" });
        }
      }
      // C3 元规则：每次驳回都把理由归类回写成可复用规则（补拦网），
      // 编排器只发回调，不碰文件；失败只记审计，绝不打断状态机。
      if (typeof deps.ruleSink === "function") {
        try {
          const written = deps.ruleSink({
            reason: why,
            title: task.title || "",
            goal: current.goal,
            origin,
            runId: current.runId,
          });
          if (written && written.ok)
            audit("creed:rule-recorded", {
              taskId: task.id,
              layer: String(written.layer || ""),
              scene: String(written.scene || ""),
              added: written.added === true,
              origin,
            });
          else
            audit("creed:rule-failed", {
              taskId: task.id,
              code: String(written?.code || "NO_RULE"),
              origin,
            });
        } catch (e) {
          audit("creed:rule-failed", { taskId: task.id, code: "EXCEPTION", origin });
        }
      }
    }
    return effective;
  }

  async function settleReviews(t) {
    const tasks = store.getTasks(current.runId);
    const waiting = tasks.filter((x) => x.status === "review");
    if (!waiting.length) return;
    if (!reviewer) {
      failRun("NO_REVIEWER", "未接线验收器，无法审核成果", t);
      return;
    }
    let changed = false;
    for (const task of waiting) {
      let verdict;
      try {
        verdict = await reviewer.review({
          taskId: task.id,
          title: task.title,
          artifact: task.artifact,
          acceptance: task.acceptance,
          goal: current.goal,
          runId: current.runId,
          adminStyle: current.adminStyle,
          rules: current.rules || [],
        });
      } catch (e) {
        recordError(e, t);
        continue;
      }
      // 第二层逐条判定结果随任务落盘，供终检核对；缺失视为未逐条判定。
      const check = verdict?.checklist;
      task.reviewChecklist =
        check && typeof check === "object"
          ? {
              total: Number(check.total) || 0,
              failed: Array.isArray(check.failed)
                ? check.failed
                    .slice(0, 5)
                    .map((x) => ({ id: String(x?.id || ""), reason: String(x?.reason || "") }))
                : [],
              passed: Number(check.passed) || 0,
              complete: check.complete === true,
              source: String(check.source || "unknown").slice(0, 20),
            }
          : { total: 0, failed: [], passed: 0, complete: false, source: "missing" };
      const passed = verdict?.verdict === "pass" || verdict?.ok === true;
      const raw = verdict?.reasons;
      const reason = Array.isArray(raw)
        ? raw.join("；")
        : String(raw ?? verdict?.message ?? "验收未通过");
      await applyVerdict(task, passed ? "pass" : "fail", reason, t, "model");
      changed = true;
    }
    if (changed) saveTasks(tasks);
  }

  async function dispatchPending(t, eligibleIds) {
    if (!executor) {
      failRun("NO_EXECUTOR", "未接线执行器，无法派单", t);
      return;
    }
    if (current.stats.dispatched >= current.limits.maxTasks) return;
    const free = current.limits.concurrency - inflight.size;
    if (free <= 0) return;
    const tasks = store.getTasks(current.runId);
    let changed = false;
    // 只派本轮开始时就已经 pending 的任务：驳回/超时回炉的任务要等下一 tick，
    // 否则执行者会在同一轮里立刻重做，来不及看到驳回理由。
    const candidates = tasks.filter((x) => x.status === "pending" && eligibleIds.has(x.id));
    for (const task of candidates.slice(0, free)) {
      if (current.stats.dispatched >= current.limits.maxTasks) break;
      let result;
      try {
        result = await executor.dispatch({ ...task, runId: current.runId });
      } catch (e) {
        requeue(task, "CHANNEL_UNAVAILABLE", "派单异常：" + String(e?.message || e), t);
        recordError(e, t);
        changed = true;
        continue;
      }
      if (!result || result.ok !== true) {
        requeue(task, "CHANNEL_UNAVAILABLE", String(result?.error || "通道不可用，未能派单"), t);
        changed = true;
        continue;
      }
      const deadlineAt = t + current.limits.taskTimeoutMs;
      task.status = "inflight";
      task.owner = String(result.owner ?? result.agent ?? "").slice(0, 80);
      task.deadlineAt = deadlineAt;
      inflight.set(task.id, { dispatchedAt: t, deadlineAt });
      current.stats.dispatched += 1;
      consecutiveErrors = 0;
      changed = true;
      audit("task:dispatched", { taskId: task.id, channel: task.channel, owner: task.owner });
    }
    if (changed) saveTasks(tasks);
  }

  function finishDrain(t) {
    const tasks = store.getTasks(current.runId);
    const active = tasks.filter((x) => ["pending", "inflight", "review"].includes(x.status));
    if (active.length && t < current.drainDeadlineAt) return;
    let changed = false;
    for (const task of active) {
      inflight.delete(task.id);
      task.status = "interrupted";
      current.stats.interrupted += 1;
      changed = true;
      audit("task:interrupted", { taskId: task.id });
    }
    if (changed) saveTasks(tasks);
    current.status = "done";
    current.endedAt = t;
    current.summary = buildSummary(current, tasks, deps);
    audit("run:done", { reason: current.endReason, stats: { ...current.stats } });
  }

  /** 推进一步。定时器不在这里——由 M5 的 wire 层按 tickMs 调用。 */
  async function tick() {
    if (!current || ["done", "failed"].includes(current.status)) return snapshot();
    const t = now();
    try {
      if (current.status === "planning") await doPlan(t);
      if (["running", "draining"].includes(current.status)) {
        // 本轮开始时的 pending 集合——回炉任务不在其中，要等下一 tick 才重派
        let eligibleIds = new Set();
        try {
          eligibleIds = new Set(
            store
              .getTasks(current.runId)
              .filter((x) => x.status === "pending")
              .map((x) => x.id),
          );
        } catch {
          eligibleIds = new Set();
        }
        if (current.status === "running" && t >= current.deadlineAt) beginDrain("deadline", t);
        await settleInflight(t);
        await settleReviews(t);
        if (current.status === "running" && !["done", "failed"].includes(current.status))
          await dispatchPending(t, eligibleIds);
        if (current.status === "draining" && !["done", "failed"].includes(current.status))
          finishDrain(t);
      }
    } catch (e) {
      recordError(e, t);
    }
    try {
      store.updateRun(current.runId, current);
    } catch (e) {
      recordError(e, t);
    }
    return snapshot();
  }

  function start(input = {}) {
    if (current && !["done", "failed"].includes(current.status))
      throw taskFail("BAD_START", "已有运行中的自动化任务，请先停止");
    const v = validateStart(input, limits, now());
    if (!v.ok) throw taskFail("BAD_START", v.error);
    const cfg = v.value;
    // 第三、四层项目规则：启动输入优先，否则取主进程注入的规则源（用户数据文件）。
    const rules = mergeRules(
      Array.isArray(input.rules)
        ? input.rules
        : typeof deps.ruleSource === "function"
          ? deps.ruleSource()
          : [],
    );
    current = {
      runId: idGen("run"),
      status: "planning",
      goal: cfg.goal,
      groupId: cfg.groupId,
      channels: cfg.channels,
      adminStyle: cfg.adminStyle,
      manualTasks: cfg.manualTasks,
      members: cfg.members,
      rules,
      startedAt: cfg.at,
      deadlineAt: cfg.at + cfg.durationMs,
      drainDeadlineAt: 0,
      endedAt: 0,
      endReason: "",
      limits: {
        tickMs: cfg.tickMs,
        maxTasks: cfg.maxTasks,
        concurrency: cfg.concurrency,
        taskTimeoutMs: cfg.taskTimeoutMs,
        graceMs: cfg.graceMs,
        maxAttempts: cfg.maxAttempts,
      },
      stats: emptyStats(),
      summary: null,
      failure: null,
    };
    inflight.clear();
    consecutiveErrors = 0;
    store.createRun(current);
    audit("run:start", { goal: current.goal, durationMs: cfg.durationMs });
    return snapshot();
  }

  /**
   * 停止运行。两种语义：
   *   grace（默认）：进 draining，等在途任务收尾，超宽限期标 interrupted；
   *   immediate    ：不等待，所有 pending/inflight/review 立即标 interrupted，直接 done。
   * 立即终止只标记状态，不撤销已发出的外部副作用（如已建的内核任务），
   * 通过审计留痕，绝不谎报完成。
   */
  function stop(reason = "human", mode = "grace") {
    if (!current || ["done", "failed"].includes(current.status)) return snapshot();
    const t = now();
    // Task 14：父停止即级联取消子委派，不等 grace——子运行不得超脱父生命周期。
    cascadeCancelChildren("parent-stop:" + String(reason || "human"));
    if (String(mode) === "immediate") {
      const tasks = store.getTasks(current.runId);
      let changed = false;
      for (const task of tasks) {
        if (!["pending", "inflight", "review"].includes(task.status)) continue;
        inflight.delete(task.id);
        task.status = "interrupted";
        current.stats.interrupted += 1;
        changed = true;
        audit("task:interrupted", { taskId: task.id, reason: "immediate-stop" });
      }
      if (changed) saveTasks(tasks);
      current.status = "done";
      current.endReason = String(reason || "human") + ":immediate";
      current.endedAt = t;
      current.summary = buildSummary(current, tasks, deps);
      audit("run:done", { reason: current.endReason, stats: { ...current.stats } });
    } else {
      beginDrain(reason, t);
    }
    try {
      store.updateRun(current.runId, current);
    } catch (e) {
      recordError(e, t);
    }
    return snapshot();
  }

  /**
   * M4 人工否决：把待验收任务按 reject 回炉，语义等同模型 fail，
   * 但 origin 固定记为 human（task / 审计 / 总结都可追溯），不受 reviewer 接线影响。
   * 只允许对 status === "review" 的任务否决，避免误伤在途/已验收任务。
   */
  async function rejectHuman(taskId, reason = "人工否决", by = "user") {
    if (!current || ["done", "failed"].includes(current.status))
      throw taskFail("BAD_TASK", "当前没有可人工否决的运行");
    const tasks = store.getTasks(current.runId);
    const task = tasks.find((x) => String(x.id) === String(taskId));
    if (!task || task.status !== "review")
      throw taskFail("BAD_TASK", "只能对待验收任务人工否决：" + String(taskId));
    const note = `[人工否决·${String(by).slice(0, 40)}] ${String(reason).slice(0, 260)}`;
    const t = now();
    audit("task:human-decision", { taskId: task.id, by: String(by).slice(0, 40) });
    await applyVerdict(task, "fail", note, t, "human");
    saveTasks(tasks);
    try {
      store.updateRun(current.runId, current);
    } catch (e) {
      recordError(e, t);
    }
    return snapshot();
  }

  return {
    start,
    tick,
    stop,
    rejectHuman,
    state: snapshot,
    tasks: () => (current ? store.getTasks(current.runId) : []),
    audit: () => (current ? store.auditFor(current.runId) : []),
  };
}
