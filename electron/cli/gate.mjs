/**
 * CLI-Anything · 写操作确认闸（P2）
 *
 * 与桌面控制器 D1 同一套语义，但只服务 CLI 本机命令：
 *   - 只读命令直接跑；mutating 命令先入 pending，绝不在此等待人工确认
 *     （人工确认时间不可控，会把工具调用的 30 秒超时撞穿）；
 *   - approve 必须严格 === true 且 id 与当前 pending 一致，防止旧确认 / 错确认
 *     触发另一条命令；
 *   - 模型无法自确认、无法解急停：确认只能来自可信 UI 的 cli:confirm；
 *   - P3：确认 5 分钟过期、按 origin 隔离多队列、一次性 token 防重放，
 *     错 id / 错 token 单独留痕，高频尝试广播 suspicious；
 *   - 审计只留在本地内存与本地日志文件，不外发。
 *
 * 纯模块：run 由注入的执行器提供，onEvent 把状态推给 UI，可被 Node 直接自检。
 */

import { randomBytes } from "node:crypto";
import { digestArgv, previewArgv } from "./capabilities.mjs";

const AUDIT_MAX = 200;
const DEFAULT_EXPIRE_MS = 5 * 60 * 1000;
const MISMATCH_WINDOW = 10 * 1000;
const MISMATCH_BURST = 5;

export function createCliGate({
  run,
  onEvent,
  log,
  auditDir = null,
  auditSink = null,
  isAllowed = null,
  now = () => Date.now(),
  // P3：以下开关默认关闭，旧调用行为完全不变；由 wire 在主进程显式启用。
  expiresMs = DEFAULT_EXPIRE_MS,
  multiQueue = false,
  strictMismatch = false,
  requireToken = false,
  maxPending = 8,
} = {}) {
  if (typeof run !== "function") throw new Error("cli gate 需要 run 执行器");
  const emit = typeof onEvent === "function" ? onEvent : () => {};
  const logger = typeof log === "function" ? log : () => {};
  // P5：审计落盘钩子与回滚开关均为可选。不传时行为与 P1–P4 完全一致。
  const sink = typeof auditSink === "function" ? auditSink : () => {};
  const allowed = typeof isAllowed === "function" ? isAllowed : () => true;

  let seq = 0;
  // P3：pending 由单条改为 id -> entry 的 Map；单闸默认行为由 multiQueue 开关保持。
  const pendings = new Map();
  let lastPendingId = null;
  let halted = false;
  const mismatchTimes = [];
  let lastBurstAt = 0;
  // P2：用户显式选择「本次会话」后，同一 来源|应用|命令|argv 摘要 不再重复询问；
  // 仅内存有效，重启即失效；外部通道无法自行写入这个集合。
  const sessionGrants = new Set();
  const grantKey = (e) => [e.source, e.app, e.cmd, e.argvDigest].join("|");
  const results = new Map(); // id -> 终态
  const waiters = new Map(); // id -> [{ resolve, timer }]
  const audit = [];

  function auditLog(event, fields = {}) {
    const entry = { at: now(), event, ...fields };
    audit.push(entry);
    if (audit.length > AUDIT_MAX) audit.shift();
    try {
      sink(entry);
    } catch (e) {
      logger("[cli-gate] 审计落盘失败（不影响命令）：" + String(e?.message || e));
    }
  }

  function pendingView(e) {
    if (!e) return null;
    return {
      id: e.id,
      app: e.app,
      cmd: e.cmd,
      cmdText: e.cmdText,
      label: e.label,
      mutating: e.mutating,
      source: e.source,
      createdAt: e.createdAt,
      capability: e.capability,
      level: e.level,
      reason: e.reason,
      escalated: e.escalated,
      argvPreview: e.argvPreview,
      argvDigest: e.argvDigest,
      origin: e.origin,
      runId: e.runId,
      expiresAt: e.expiresAt,
      token: e.token,
    };
  }

  function currentPending() {
    if (lastPendingId && pendings.has(lastPendingId)) return pendings.get(lastPendingId);
    return pendings.size ? pendings.values().next().value : null;
  }

  function dropPending(id) {
    pendings.delete(id);
    if (lastPendingId === id) lastPendingId = pendings.size ? [...pendings.keys()].at(-1) : null;
  }

  /** 过期条目自动作废：不执行命令，回终态 EXPIRED，并推事件让 UI 撤卡。 */
  function expireDue() {
    const t = now();
    for (const [id, e] of [...pendings]) {
      if (!e.expiresAt || t < e.expiresAt) continue;
      dropPending(id);
      settle(id, {
        ok: false,
        id,
        runId: e.runId,
        app: e.app,
        cmd: e.cmd,
        code: "EXPIRED",
        msg: "确认已超时，命令未执行",
      });
      emit({
        type: "cli-confirm",
        phase: "expired",
        id,
        ok: false,
        app: e.app,
        cmd: e.cmd,
        origin: e.origin,
        runId: e.runId,
      });
      auditLog("expired", {
        id,
        app: e.app,
        cmd: e.cmd,
        source: e.source,
        origin: e.origin,
        level: e.level,
      });
    }
  }

  /** 错 id / 错 token 单独留痕；短时高频时广播一次 suspicious 供 UI 提示。 */
  function recordMismatch(fields) {
    auditLog("confirm-mismatch", fields);
    const t = now();
    mismatchTimes.push(t);
    while (mismatchTimes.length && t - mismatchTimes[0] > MISMATCH_WINDOW) mismatchTimes.shift();
    if (mismatchTimes.length >= MISMATCH_BURST && t - lastBurstAt > MISMATCH_WINDOW) {
      lastBurstAt = t;
      auditLog("confirm-mismatch-burst", { count: mismatchTimes.length });
      emit({
        type: "cli-confirm",
        phase: "suspicious",
        count: mismatchTimes.length,
        origin: String(fields?.origin || ""),
      });
    }
  }

  function state() {
    expireDue();
    const current = currentPending();
    return {
      pending: pendingView(current),
      pendings: [...pendings.values()].map(pendingView),
      pendingCount: pendings.size,
      halted,
      sessionGrants: sessionGrants.size,
      auditCount: audit.length,
      recent: results.size ? [...results.keys()].slice(-5) : [],
    };
  }

  function settle(id, result) {
    if (results.has(id)) return; // 先到者为准，避免拒绝与正常完成互相覆盖
    results.set(id, result);
    const list = waiters.get(id) || [];
    waiters.delete(id);
    for (const w of list) {
      if (typeof w.cleanup === "function") w.cleanup();
      else clearTimeout(w.timer);
      w.resolve(result);
    }
    if (results.size > AUDIT_MAX * 2) results.delete(results.keys().next().value);
  }

  async function execute(entry) {
    const id = entry.id;
    try {
      const r = await run({ ...(entry.task || entry), turnId: entry.turnId });
      const out = {
        ok: r?.ok !== false,
        id,
        runId: entry.runId,
        app: entry.app,
        cmd: entry.cmd,
        text: typeof r?.text === "string" ? r.text.slice(0, 4000) : undefined,
        code: r?.code,
        msg: r?.msg,
      };
      settle(id, out);
      emit({
        type: "cli-confirm",
        phase: "done",
        id,
        ok: out.ok,
        app: entry.app,
        cmd: entry.cmd,
        runId: entry.runId,
      });
      auditLog("done", { id, app: entry.app, cmd: entry.cmd, ok: out.ok, source: entry.source });
      return out;
    } catch (e) {
      const out = {
        ok: false,
        id,
        runId: entry.runId,
        app: entry.app,
        cmd: entry.cmd,
        code: e?.code || "EXEC_FAILED",
        msg: String(e?.message || e).slice(0, 200),
      };
      settle(id, out);
      emit({
        type: "cli-confirm",
        phase: "done",
        id,
        ok: false,
        app: entry.app,
        cmd: entry.cmd,
        runId: entry.runId,
      });
      auditLog("failed", {
        id,
        app: entry.app,
        cmd: entry.cmd,
        error: out.msg,
        source: entry.source,
      });
      return out;
    }
  }

  /**
   * 提交一条命令。只读的直接执行并返回终态；mutating 的入 pending 立即返回。
   */
  function submit(task) {
    expireDue();
    if (halted) return { ok: false, code: "HALTED", msg: "命令执行已急停，需用户在面板恢复" };
    // P5 回滚：外部来源被总闸关掉时，即使来源层缓存了旧命令也在这里二次拒绝。
    const source = String(task?.source || "local");
    if (!allowed(source, task?.capability))
      return {
        ok: false,
        code: "SOURCE_DISABLED",
        msg: "该来源已被安全回滚停用，请先在设置页恢复",
      };
    // execTask：P2 插件命令的「显示 app/cmd」与「runner 实际 target」不同，
    // 显式分离；未传时沿用整包（既有本机命令行为不变）。
    const execTask = task?.execTask || task;
    const entry = {
      id: "c" + ++seq,
      app: String(task?.app || ""),
      cmd: String(task?.cmd || ""),
      cmdText: String(task?.cmdText || ""),
      label: String(task?.label || task?.cmd || ""),
      mutating: !!task?.mutating,
      source: String(task?.source || "local"),
      task: execTask,
      createdAt: now(),
      capability: String(task?.capability || ""),
      level: String(task?.level || ""),
      reason: String(task?.reason || ""),
      escalated: !!task?.escalated,
      argvPreview: previewArgv(task?.argv),
      argvDigest: digestArgv(task?.argv),
      origin: String(task?.origin || "ui").slice(0, 40),
      // S10b：生成轮次（不是确认时刻）决定文件产物归属，延后确认仍能回退到原对话轮次
      turnId: String(task?.turnId || "").slice(0, 80),
      runId: String(task?.runId || "").slice(0, 80),
      expiresAt: expiresMs > 0 ? now() + expiresMs : 0,
      token: requireToken ? randomBytes(6).toString("hex") : null,
    };
    if (!entry.mutating) return execute(entry);
    // 本次会话授权只对完全相同的命令签名生效；升级过的命令不享受免确认。
    if (!entry.escalated && sessionGrants.has(grantKey(entry))) {
      auditLog("session-grant-used", {
        id: entry.id,
        app: entry.app,
        cmd: entry.cmd,
        source: entry.source,
        level: entry.level,
        argvDigest: entry.argvDigest,
        scope: "session",
      });
      return execute(entry);
    }
    if (multiQueue) {
      // 先判同通道重复，给调用方更准确的错误；再判总量上限。
      for (const [id, e] of pendings) {
        if (e.origin === entry.origin)
          return {
            ok: false,
            code: "PENDING_EXISTS",
            msg: "该通道已有待确认命令，请先确认或拒绝",
            pendingId: id,
          };
      }
      if (pendings.size >= maxPending)
        return {
          ok: false,
          code: "PENDING_LIMIT",
          msg: "待确认命令已达上限（" + maxPending + "），请先处理已有命令",
        };
    } else if (pendings.size) {
      const first = pendings.values().next().value;
      return {
        ok: false,
        code: "PENDING_EXISTS",
        msg: "已有待确认命令，请先确认或拒绝",
        pendingId: first.id,
      };
    }
    pendings.set(entry.id, entry);
    lastPendingId = entry.id;
    auditLog("pending", {
      id: entry.id,
      app: entry.app,
      cmd: entry.cmd,
      source: entry.source,
      origin: entry.origin,
      runId: entry.runId,
      expiresAt: entry.expiresAt,
    });
    emit({
      type: "cli-confirm",
      phase: "pending",
      id: entry.id,
      app: entry.app,
      cmd: entry.cmd,
      cmdText: entry.cmdText,
      label: entry.label,
      mutating: entry.mutating,
      source: entry.source,
      capability: entry.capability,
      level: entry.level,
      reason: entry.reason,
      escalated: entry.escalated,
      argvPreview: entry.argvPreview,
      argvDigest: entry.argvDigest,
      origin: entry.origin,
      runId: entry.runId,
      expiresAt: entry.expiresAt,
      token: entry.token,
    });
    logger("[cli-gate] 写操作已入待确认：" + entry.cmdText);
    return {
      ok: true,
      pending: true,
      id: entry.id,
      runId: entry.runId,
      state: "pending",
      note:
        "写操作需用户在面板确认；模型不能自行确认。确认后用 cli_result(id=" +
        entry.id +
        ") 读取终态。",
    };
  }

  /** 用户确认：approve 严格 true、id 与 token 匹配。返回 Promise<终态>。 */
  function confirm({ id, approve, scope, token, origin } = {}) {
    expireDue();
    const key = String(id || "");
    const entry = pendings.get(key);
    const mismatchFields = { id: key, origin: String(origin || "") };
    if (!entry) {
      const cur = currentPending();
      if (strictMismatch) {
        recordMismatch({ ...mismatchFields, reason: "UNKNOWN_ID" });
        return {
          ok: false,
          code: "CONFIRM_MISMATCH",
          error: "确认目标不匹配，请核对当前待确认命令",
        };
      }
      if (!cur) return { ok: false, error: "当前没有待确认的命令" };
      // 旧语义：错 id 丢弃当前唯一待确认项。
      const ref = { id: cur.id, app: cur.app, cmd: cur.cmd };
      dropPending(cur.id);
      settle(ref.id, {
        ok: false,
        id: ref.id,
        runId: cur.runId,
        app: ref.app,
        cmd: ref.cmd,
        code: "DENIED",
        msg: "确认被拒绝或目标不匹配，命令已丢弃",
      });
      auditLog("confirm-denied", ref);
      emit({
        type: "cli-confirm",
        phase: "done",
        id: ref.id,
        ok: false,
        app: ref.app,
        cmd: ref.cmd,
        runId: cur.runId,
      });
      return { ok: false, error: "确认被拒绝或目标不匹配，命令已丢弃" };
    }
    const tokenOk = !requireToken || !entry.token || token === entry.token;
    if (approve !== true || !tokenOk) {
      const reason = approve !== true ? "NOT_APPROVED" : "BAD_TOKEN";
      if (strictMismatch) {
        recordMismatch({ ...mismatchFields, reason });
        return {
          ok: false,
          code: "CONFIRM_MISMATCH",
          error: "确认被拒绝或凭据不匹配，命令保持待确认",
        };
      }
      dropPending(entry.id);
      settle(entry.id, {
        ok: false,
        id: entry.id,
        runId: entry.runId,
        app: entry.app,
        cmd: entry.cmd,
        code: "DENIED",
        msg: "确认被拒绝或目标不匹配，命令已丢弃",
      });
      auditLog("confirm-denied", { id: entry.id, app: entry.app, cmd: entry.cmd });
      emit({
        type: "cli-confirm",
        phase: "done",
        id: entry.id,
        ok: false,
        app: entry.app,
        cmd: entry.cmd,
        runId: entry.runId,
      });
      return { ok: false, error: "确认被拒绝或目标不匹配，命令已丢弃" };
    }
    dropPending(entry.id);
    const grantScope = scope === "session" ? "session" : "once";
    if (grantScope === "session" && !entry.escalated) sessionGrants.add(grantKey(entry));
    auditLog("confirm-approved", {
      id: entry.id,
      app: entry.app,
      cmd: entry.cmd,
      source: entry.source,
      level: entry.level,
      argvDigest: entry.argvDigest,
      scope: grantScope,
      origin: entry.origin,
    });
    emit({
      type: "cli-confirm",
      phase: "running",
      id: entry.id,
      app: entry.app,
      cmd: entry.cmd,
      origin: entry.origin,
      runId: entry.runId,
    });
    return execute(entry);
  }

  /** 用户拒绝。多队列下按 id 精确拒绝，不误伤其他通道的待确认项。 */
  function reject({ id, reason } = {}) {
    expireDue();
    const entry = pendings.get(String(id || ""));
    if (!entry) {
      if (strictMismatch) recordMismatch({ id: String(id || ""), reason: "UNKNOWN_REJECT" });
      return { ok: false, error: "当前没有待确认的命令" };
    }
    const ref = { id: entry.id, app: entry.app, cmd: entry.cmd };
    dropPending(entry.id);
    settle(ref.id, {
      ok: false,
      id: ref.id,
      runId: entry.runId,
      app: ref.app,
      cmd: ref.cmd,
      code: "REJECTED",
      msg: String(reason || "用户拒绝").slice(0, 120),
    });
    auditLog("rejected", {
      ...ref,
      reason: String(reason || "").slice(0, 120),
      origin: entry.origin,
    });
    emit({
      type: "cli-confirm",
      phase: "done",
      id: ref.id,
      ok: false,
      app: ref.app,
      cmd: ref.cmd,
      origin: entry.origin,
      runId: entry.runId,
    });
    return { ok: true, rejected: true, ...ref };
  }

  /** 急停：丢弃待确认项，之后所有提交都拒绝；只有用户能 resume。 */
  function halt(reason = "UI 急停") {
    halted = true;
    // 急停即撤销所有「本次会话」免确认授权，恢复后需要重新逐条确认。
    sessionGrants.clear();
    for (const [id, e] of [...pendings]) {
      dropPending(id);
      settle(id, {
        ok: false,
        id,
        runId: e.runId,
        app: e.app,
        cmd: e.cmd,
        code: "HALTED",
        msg: "已急停，待确认命令丢弃",
      });
    }
    auditLog("halt", { reason: String(reason).slice(0, 120) });
    emit({ type: "cli-confirm", phase: "halt", halted: true });
    return state();
  }

  function resume() {
    halted = false;
    auditLog("resume", {});
    emit({ type: "cli-confirm", phase: "resume", halted: false });
    return state();
  }

  /** 取消指定运行拥有的全部待确认项；其他运行不受影响。 */
  function cancelRun(runId, reason = "任务停止") {
    expireDue();
    const key = String(runId || "");
    if (!key) return { ok: false, code: "NO_RUN_ID", msg: "缺少 runId" };
    let cancelled = 0;
    for (const [id, entry] of [...pendings]) {
      if (entry.runId !== key) continue;
      dropPending(id);
      settle(id, {
        ok: false,
        id,
        runId: key,
        app: entry.app,
        cmd: entry.cmd,
        code: "ABORTED",
        msg: String(reason || "任务停止").slice(0, 120),
      });
      auditLog("run-cancelled", {
        id,
        runId: key,
        app: entry.app,
        cmd: entry.cmd,
        source: entry.source,
        origin: entry.origin,
      });
      emit({
        type: "cli-confirm",
        phase: "done",
        id,
        ok: false,
        app: entry.app,
        cmd: entry.cmd,
        origin: entry.origin,
        runId: key,
      });
      cancelled += 1;
    }
    if (!cancelled) auditLog("run-cancel-empty", { runId: key });
    return { ok: true, runId: key, cancelled };
  }

  /** 取消当前所有待确认项，保留其它 gate 语义不动。 */
  function cancelAll(reason = "任务停止") {
    expireDue();
    let cancelled = 0;
    for (const [id, entry] of [...pendings]) {
      dropPending(id);
      settle(id, {
        ok: false,
        id,
        runId: entry.runId,
        app: entry.app,
        cmd: entry.cmd,
        code: "ABORTED",
        msg: String(reason || "任务停止").slice(0, 120),
      });
      emit({
        type: "cli-confirm",
        phase: "done",
        id,
        ok: false,
        app: entry.app,
        cmd: entry.cmd,
        origin: entry.origin,
        runId: entry.runId,
      });
      cancelled += 1;
    }
    auditLog("cancel-all", { cancelled, reason: String(reason).slice(0, 120) });
    return { ok: true, cancelled };
  }

  /** 读取终态：pending/running 立即返回 state，不阻塞工具调用 */
  /**
   * P4-A：异步等待某条命令的终态（确认执行 / 拒绝 / 过期 / 执行失败）。
   * 复用现成的 waiters + results + settle：settle 时会 resolve 全部 waiter。
   * - 已是终态：立即返回；
   * - 超时：返回明确 TIMEOUT 终态，不误报成功；
   * - 只等终态，不触发执行、不改变确认语义；模型无法用它绕过确认闸。
   */
  function waitTerminal(id, timeoutMs = 5 * 60 * 1000, signal = null) {
    expireDue();
    const key = String(id || "");
    if (results.has(key)) {
      const r = results.get(key);
      return Promise.resolve({ ok: r.ok !== false, ...r });
    }
    // P4-D：用户点「停止」（abort）时立即解除等待，避免卡到确认超时；
    // 注意 pause 不传 signal、不解除——已投递的动作仍可被用户确认执行。
    if (signal?.aborted)
      return Promise.resolve({
        ok: false,
        id: key,
        code: "ABORTED",
        msg: "已停止，未等待用户确认",
      });
    return new Promise((resolve) => {
      const cleanup = () => {
        clearTimeout(timer);
        if (signal?.removeEventListener) signal.removeEventListener("abort", onAbort);
        const list = (waiters.get(key) || []).filter((w) => w !== entry);
        if (list.length) waiters.set(key, list);
        else waiters.delete(key);
      };
      const onAbort = () => {
        cleanup();
        resolve({ ok: false, id: key, code: "ABORTED", msg: "已停止，未等待用户确认" });
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve({
          ok: false,
          id: key,
          code: "TIMEOUT",
          msg: "等待用户确认超时，命令未执行",
        });
      }, Math.max(1, Number(timeoutMs) || 5 * 60 * 1000));
      const entry = { resolve, timer, cleanup };
      const list = waiters.get(key) || [];
      list.push(entry);
      waiters.set(key, list);
      if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function result(id) {
    expireDue();
    const key = String(id || "");
    if (results.has(key)) return { ok: results.get(key).ok !== false, ...results.get(key) };
    const e = pendings.get(key);
    if (e)
      return {
        ok: true,
        id: key,
        runId: e.runId,
        state: "pending",
        origin: e.origin,
        expiresAt: e.expiresAt,
        msg: e.expiresAt
          ? "命令待用户确认（限时 " + Math.round((e.expiresAt - now()) / 1000) + " 秒）"
          : "命令待用户确认",
      };
    return { ok: false, code: "UNKNOWN_RESULT", msg: "没有这个命令 id：" + key };
  }

  return {
    submit,
    confirm,
    reject,
    halt,
    resume,
    cancelRun,
    cancelAll,
    result,
    waitTerminal,
    state,
    isHalted: () => halted,
    expireDue,
    audit: () => audit.slice(),
  };
}
