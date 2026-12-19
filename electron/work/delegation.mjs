/**
 * 工作模式 Task 14 · 多智能体委派协调器（纯逻辑，零 Electron / 网络依赖）
 *
 * 一条铁律：子运行的权限永远不能高于父运行。委派只放大「谁来干」，绝不放大
 * 「能干什么」。本模块不启动模型、不写文件、不碰 IPC——它只做准入裁决、
 * 资源账本与级联取消，所有外部副作用通过依赖注入的 handle 完成，便于纯 Node 自检。
 *
 * 五条硬规则（对应 U6 / Task 14 验收）：
 *   1. 权限不升级：子运行每个安全维度 rank ≤ 父运行，否则 PERMISSION_ESCALATION；
 *   2. 可写文件所有权：同一命名空间（工作区 / 独立 worktree）内写路径重叠即
 *      FILE_CLAIM_CONFLICT，除非子运行使用独立 worktree；
 *   3. 父停止级联取消：cancelParent 逐个触发子运行的模型 / 审批 / 进程取消 handle；
 *   4. 并发上限：含父总计 4（父占 1 席，子最多 3），超限 CONCURRENCY_LIMIT；
 *   5. reviewer 不得自批敏感动作：sensitive 且 reviewer === author 时拒绝
 *      REVIEWER_SELF_APPROVAL。
 *
 * 设计约束：
 *   - 所有时间 / id / 平台 / 日志由依赖注入，测试用假 clock 可完整验收；
 *   - fail-closed：任何非法字段、越界、未知枚举值一律拒绝，不静默放行；
 *   - 状态可快照、可审计，终态绝不谎报完成。
 */

export const DELEGATION_LIMITS = Object.freeze({
  MIN_CONCURRENT_INCLUDING_PARENT: 2,
  MAX_CONCURRENT_INCLUDING_PARENT: 16,
  DEFAULT_CONCURRENT_INCLUDING_PARENT: 4,
  MAX_CHILDREN: 32,
  MAX_CLAIMS_PER_RUN: 64,
  MAX_PATH_CHARS: 4096,
  MAX_GOAL_CHARS: 300,
  MAX_ROLE_CHARS: 40,
  MAX_ID_CHARS: 80,
});

/** 安全维度权限等级：数值越大权限越高。approval 以「自治度」计（never 最高）。 */
export const PERMISSION_RANK = Object.freeze({
  sandbox: Object.freeze({ "read-only": 0, "workspace-write": 1, "full-access": 2 }),
  approval: Object.freeze({ always: 0, "on-risk": 1, never: 2 }),
  network: Object.freeze({ off: 0, allowlist: 1, on: 2 }),
  desktop: Object.freeze({ off: 0, read: 1, "write-approved": 2 }),
});

export const CHILD_STATUSES = Object.freeze(["active", "interrupted", "done", "failed"]);

const TERMINAL = new Set(["interrupted", "done", "failed"]);

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function cleanString(value, max) {
  const text = String(value ?? "");
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return "";
  return text;
}

/** 路径正规化：统一分隔符、去尾斜杠、win32 盘符小写，用于冲突判定。 */
export function canonicalPath(value, { platform = "win32" } = {}) {
  let text = String(value ?? "").trim();
  if (!text || text.length > DELEGATION_LIMITS.MAX_PATH_CHARS) return "";
  text = text.replace(/\\/g, "/");
  while (text.length > 1 && text.endsWith("/")) text = text.slice(0, -1);
  if (platform === "win32") {
    // Windows 文件系统大小写不敏感：整条路径小写，避免大小写变体绕过所有权冲突检测。
    text = text.toLowerCase();
  }
  return text;
}

/** 两条路径是否重叠（相等或一方是另一方的目录前缀）。 */
export function pathsOverlap(a, b, opts = {}) {
  const pa = canonicalPath(a, opts);
  const pb = canonicalPath(b, opts);
  if (!pa || !pb) return false;
  if (pa === pb) return true;
  return pa.startsWith(pb + "/") || pb.startsWith(pa + "/");
}

/**
 * 规则 1：权限不升级。
 * parentConfig / childConfig 为 work config（sandbox/approval/network/desktop）。
 * 未知父值 → 视为最严（rank 0）fail-closed；未知子值 → 直接拒绝。
 */
export function checkPermissionEscalation(parentConfig = {}, childConfig = {}) {
  if (!childConfig || typeof childConfig !== "object" || Array.isArray(childConfig)) {
    return fail("PERMISSION_ESCALATION", "子运行配置不合法");
  }
  const escalated = [];
  for (const [dim, ranks] of Object.entries(PERMISSION_RANK)) {
    const childVal = childConfig[dim];
    if (childVal === undefined || childVal === null || childVal === "") continue; // 未声明沿用父值
    if (!(childVal in ranks)) {
      return fail("PERMISSION_ESCALATION", `子运行 ${dim} 取值未知：${String(childVal)}`, {
        dimension: dim,
      });
    }
    const rawParent = parentConfig?.[dim];
    const parentRank = rawParent in ranks ? ranks[rawParent] : 0;
    if (ranks[childVal] > parentRank) {
      escalated.push({ dimension: dim, parent: rawParent ?? null, child: childVal });
    }
  }
  if (escalated.length) {
    return fail("PERMISSION_ESCALATION", "子运行权限不得高于父运行", { escalated });
  }
  return { ok: true };
}

/** 为子运行分配独立 worktree 路径（调用方负责实际建目录）。 */
export function allocateWorktree(root, runId, { platform = "win32" } = {}) {
  const base = canonicalPath(root, { platform });
  const id = cleanString(runId, DELEGATION_LIMITS.MAX_ID_CHARS) || "child";
  if (!base) return "";
  return platform === "win32" ? `${base}\\.worktrees\\${id}` : `${base}/.worktrees/${id}`;
}

/**
 * 创建委派协调器。
 *
 * @param {{
 *   now?:()=>number, idGen?:(kind:string)=>string, platform?:string,
 *   maxConcurrentIncludingParent?:number, log?:(m:string)=>void,
 *   root?:string
 * }} deps
 */
export function createDelegation(deps = {}) {
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const idGen =
    typeof deps.idGen === "function"
      ? deps.idGen
      : (kind) => `${kind}-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const platform = deps.platform === "posix" ? "posix" : "win32";
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const pathOpts = { platform };
  const root = canonicalPath(deps.root || "", pathOpts);

  let maxConcurrent = Number(deps.maxConcurrentIncludingParent);
  if (!Number.isFinite(maxConcurrent))
    maxConcurrent = DELEGATION_LIMITS.DEFAULT_CONCURRENT_INCLUDING_PARENT;
  maxConcurrent = Math.max(
    DELEGATION_LIMITS.MIN_CONCURRENT_INCLUDING_PARENT,
    Math.min(DELEGATION_LIMITS.MAX_CONCURRENT_INCLUDING_PARENT, Math.round(maxConcurrent)),
  );

  /** runId → run 记录。 */
  const runs = new Map();
  /** 命名空间 → Set<runId>：记录谁在哪个命名空间持有写所有权。 */
  const claimOwners = new Map();
  /** 审计事件。 */
  const auditLog = [];
  /** parentRunId → Set<childRunId>，级联取消用。 */
  const childrenByParent = new Map();
  /** parentRunId → AbortSignal（可选链接）。 */
  const parentSignals = new Map();

  function audit(event, data = {}) {
    const entry = { event, at: now(), ...data };
    auditLog.push(entry);
    if (auditLog.length > 2000) auditLog.shift();
    log(`[delegation] ${event} ${String(data.runId || "")}`);
  }

  function activeChildren() {
    let n = 0;
    for (const run of runs.values()) if (!TERMINAL.has(run.status)) n += 1;
    return n;
  }

  function namespaceOf(worktree, workspaceRoot) {
    if (worktree) return "wt:" + canonicalPath(worktree, pathOpts);
    if (workspaceRoot) return "ws:" + canonicalPath(workspaceRoot, pathOpts);
    return "ws:" + (root || "default");
  }

  function normalizeWritePaths(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) return null;
    if (value.length > DELEGATION_LIMITS.MAX_CLAIMS_PER_RUN) return null;
    const out = [];
    for (const raw of value) {
      const p = canonicalPath(raw, pathOpts);
      if (!p) return null;
      out.push(p);
    }
    return [...new Set(out)];
  }

  function normalizeHandles(value) {
    const out = { model: [], approval: [], process: [] };
    if (!value || typeof value !== "object") return out;
    for (const key of ["model", "approval", "process"]) {
      const raw = value[key];
      if (typeof raw === "function") out[key].push(raw);
      else if (Array.isArray(raw)) {
        for (const fn of raw) if (typeof fn === "function") out[key].push(fn);
      }
    }
    return out;
  }

  function releaseClaims(runId) {
    for (const [ns, owners] of [...claimOwners.entries()]) {
      owners.delete(runId);
      if (owners.size === 0) claimOwners.delete(ns);
    }
  }

  function checkClaims(runId, ns, writePaths) {
    const owners = claimOwners.get(ns) || new Set();
    const conflicts = [];
    for (const otherId of owners) {
      if (otherId === runId) continue;
      const other = runs.get(otherId);
      if (!other || TERMINAL.has(other.status)) continue;
      for (const a of writePaths) {
        for (const b of other.writePaths || []) {
          if (pathsOverlap(a, b, pathOpts)) {
            conflicts.push({ withRunId: otherId, pathA: a, pathB: b });
          }
        }
      }
    }
    if (conflicts.length) {
      return fail("FILE_CLAIM_CONFLICT", "可写文件所有权冲突：请使用独立 worktree", {
        conflicts: conflicts.slice(0, 8),
      });
    }
    return { ok: true };
  }

  /**
   * 规则 4 + 1 + 2：启动一个子运行。
   * input: {
   *   parentRunId, parentConfig, goal, config, worktree, writePaths,
   *   role, reviewerId, authorId, handles:{model,approval,process}, signal
   * }
   */
  function start(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return fail("BAD_DELEGATION_ARGS", "委派参数必须是对象");
    }
    const parentRunId =
      cleanString(input.parentRunId, DELEGATION_LIMITS.MAX_ID_CHARS) ||
      cleanString(input.parentId, DELEGATION_LIMITS.MAX_ID_CHARS) ||
      "parent";
    const goal = cleanString(input.goal, DELEGATION_LIMITS.MAX_GOAL_CHARS);
    if (!goal) return fail("BAD_GOAL", "子目标不能为空且不超过 300 字");

    // 并发上限：父占 1 席，子最多 maxConcurrent-1。
    if (activeChildren() + 1 > maxConcurrent - 1) {
      return fail("CONCURRENCY_LIMIT", `并行子运行已达上限（含父 ${maxConcurrent}）`, {
        active: activeChildren(),
        limit: maxConcurrent - 1,
      });
    }

    // 权限不升级。
    const perm = checkPermissionEscalation(input.parentConfig || {}, input.config || {});
    if (!perm.ok) return perm;

    const writePaths = normalizeWritePaths(input.writePaths);
    if (writePaths === null) return fail("BAD_WRITE_PATHS", "可写路径列表不合法");
    const worktree = cleanString(input.worktree, DELEGATION_LIMITS.MAX_PATH_CHARS);
    const workspaceRoot = canonicalPath(input.config?.workspaceRoot || root, pathOpts);
    const ns = namespaceOf(worktree, workspaceRoot);
    const claimCheck = checkClaims("", ns, writePaths);
    if (!claimCheck.ok) return claimCheck;

    const runId = cleanString(input.runId, DELEGATION_LIMITS.MAX_ID_CHARS) || idGen("child");
    if (runs.has(runId)) return fail("DUPLICATE_RUN", "子运行 id 已存在：" + runId);

    const handles = normalizeHandles(input.handles);
    const run = {
      runId,
      parentRunId,
      goal,
      role: cleanString(input.role, DELEGATION_LIMITS.MAX_ROLE_CHARS),
      status: "active",
      config: input.config ? { ...input.config } : {},
      parentConfig: input.parentConfig ? { ...input.parentConfig } : {},
      workspaceRoot,
      worktree,
      namespace: ns,
      writePaths,
      handles,
      reviewerId: cleanString(input.reviewerId, DELEGATION_LIMITS.MAX_ID_CHARS),
      authorId: cleanString(input.authorId, DELEGATION_LIMITS.MAX_ID_CHARS),
      startedAt: now(),
      endedAt: 0,
      endReason: "",
    };
    runs.set(runId, run);
    if (!childrenByParent.has(parentRunId)) childrenByParent.set(parentRunId, new Set());
    childrenByParent.get(parentRunId).add(runId);
    if (worktree) {
      if (!claimOwners.has(ns)) claimOwners.set(ns, new Set());
      claimOwners.get(ns).add(runId); // 独占 worktree 命名空间
    }
    if (writePaths.length) {
      if (!claimOwners.has(ns)) claimOwners.set(ns, new Set());
      claimOwners.get(ns).add(runId);
    }
    audit("child:start", { runId, parentRunId, namespace: ns, writePaths: writePaths.length });

    // 可选：父 AbortSignal 链接，触发时级联取消。
    if (input.signal && typeof input.signal.addEventListener === "function") {
      parentSignals.set(runId, input.signal);
      const onAbort = () => cancelParent(parentRunId, "parent-abort");
      input.signal.addEventListener("abort", onAbort, { once: true });
      run._removeAbort = () => {
        try {
          input.signal.removeEventListener?.("abort", onAbort);
        } catch {
          /* noop */
        }
      };
    }
    return { ok: true, runId, status: run.status };
  }

  function invokeHandles(run, reason) {
    const fired = [];
    for (const key of ["model", "approval", "process"]) {
      for (const fn of run.handles?.[key] || []) {
        try {
          fn({ runId: run.runId, parentRunId: run.parentRunId, reason, phase: key });
          fired.push(key);
        } catch (error) {
          audit("child:cancel-handle-error", {
            runId: run.runId,
            phase: key,
            error: String(error?.message || error).slice(0, 160),
          });
        }
      }
    }
    return fired;
  }

  function terminate(run, status, reason) {
    if (TERMINAL.has(run.status)) return false;
    run.status = status;
    run.endedAt = now();
    run.endReason = String(reason || "").slice(0, 120);
    releaseClaims(run.runId);
    const fired = invokeHandles(run, run.endReason);
    try {
      run._removeAbort?.();
    } catch {
      /* noop */
    }
    parentSignals.delete(run.runId);
    audit("child:end", { runId: run.runId, status, reason: run.endReason, cancelled: fired });
    return true;
  }

  /** 规则 3：父停止 → 级联取消全部后代（模型 / 审批 / 进程）。 */
  function cancelParent(parentRunId, reason = "parent-stopped") {
    const id = cleanString(parentRunId, DELEGATION_LIMITS.MAX_ID_CHARS) || "parent";
    const ids = [...(childrenByParent.get(id) || [])];
    const cancelled = [];
    let waves = 0;
    while (ids.length && waves < DELEGATION_LIMITS.MAX_CHILDREN) {
      waves += 1;
      const runId = ids.shift();
      const run = runs.get(runId);
      if (!run) continue;
      // 子运行自身若也是父，继续下钻。
      const nested = childrenByParent.get(runId);
      if (nested) for (const n of nested) ids.push(n);
      if (terminate(run, "interrupted", reason)) cancelled.push(runId);
    }
    audit("parent:cancel", {
      parentRunId: id,
      reason: String(reason).slice(0, 120),
      count: cancelled.length,
    });
    return { ok: true, reason: String(reason).slice(0, 120), cancelled };
  }

  function cancelChild(runId, reason = "cancelled") {
    const run = runs.get(cleanString(runId, DELEGATION_LIMITS.MAX_ID_CHARS));
    if (!run) return fail("NO_SUCH_RUN", "子运行不存在：" + String(runId));
    const changed = terminate(run, "interrupted", reason);
    return { ok: true, runId: run.runId, changed };
  }

  function finish(runId, { ok = true, reason = "" } = {}) {
    const run = runs.get(cleanString(runId, DELEGATION_LIMITS.MAX_ID_CHARS));
    if (!run) return fail("NO_SUCH_RUN", "子运行不存在：" + String(runId));
    const changed = terminate(run, ok ? "done" : "failed", reason);
    return { ok: true, runId: run.runId, changed, status: run.status };
  }

  /**
   * 规则 5：reviewer 不得自批敏感动作。
   * sensitive=true 且 reviewerId 与 authorId（或运行 owner）相同 → 拒绝。
   */
  function submitReview(input = {}) {
    const runId = cleanString(input.runId, DELEGATION_LIMITS.MAX_ID_CHARS);
    const run = runs.get(runId);
    if (!run) return fail("NO_SUCH_RUN", "子运行不存在：" + String(input.runId));
    const reviewerId = cleanString(input.reviewerId, DELEGATION_LIMITS.MAX_ID_CHARS);
    if (!reviewerId) return fail("BAD_REVIEWER", "缺少 reviewer 身份");
    const sensitive = input.sensitive === true;
    const authorId = cleanString(input.authorId, DELEGATION_LIMITS.MAX_ID_CHARS) || run.authorId;
    if (sensitive && authorId && reviewerId === authorId) {
      audit("review:self-approval-rejected", { runId, reviewerId });
      return fail("REVIEWER_SELF_APPROVAL", "reviewer 不得批准自己执行的敏感动作", {
        runId,
        reviewerId,
      });
    }
    const verdict = input.verdict === "reject" || input.verdict === false ? "reject" : "approve";
    const record = {
      reviewerId,
      verdict,
      sensitive,
      at: now(),
      reason: cleanString(input.reason, 500),
    };
    run.review = record;
    audit("review:submit", { runId, reviewerId, verdict, sensitive });
    return { ok: true, runId, ...record };
  }

  function snapshot() {
    return {
      maxConcurrent,
      active: activeChildren(),
      runs: [...runs.values()].map((r) => ({
        runId: r.runId,
        parentRunId: r.parentRunId,
        goal: r.goal,
        role: r.role,
        status: r.status,
        endReason: r.endReason,
        workspaceRoot: r.workspaceRoot,
        worktree: r.worktree,
        namespace: r.namespace,
        writePaths: [...r.writePaths],
        reviewerId: r.reviewerId,
        authorId: r.authorId,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        review: r.review || null,
      })),
    };
  }

  return {
    start,
    status: (runId) => {
      const run = runs.get(cleanString(runId, DELEGATION_LIMITS.MAX_ID_CHARS));
      return run
        ? { ok: true, ...snapshot().runs.find((x) => x.runId === run.runId) }
        : fail("NO_SUCH_RUN");
    },
    cancelParent,
    cancelChild,
    finish,
    submitReview,
    snapshot,
    audit: () => [...auditLog],
    limits: () => ({ maxConcurrent, childSlots: maxConcurrent - 1 }),
  };
}
