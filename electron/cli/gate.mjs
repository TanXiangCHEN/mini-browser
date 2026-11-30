/**
 * CLI-Anything · 写操作确认闸（P2）
 *
 * 与桌面控制器 D1 同一套语义，但只服务 CLI 本机命令：
 *   - 只读命令直接跑；mutating 命令先入 pending，绝不在此等待人工确认
 *     （人工确认时间不可控，会把工具调用的 30 秒超时撞穿）；
 *   - approve 必须严格 === true 且 id 与当前 pending 一致，防止旧确认 / 错确认
 *     触发另一条命令；
 *   - 模型无法自确认、无法解急停：确认只能来自可信 UI 的 cli:confirm；
 *   - 审计只留在本地内存与本地日志文件，不外发。
 *
 * 纯模块：run 由注入的执行器提供，onEvent 把状态推给 UI，可被 Node 直接自检。
 */

const AUDIT_MAX = 200;

export function createCliGate({
  run,
  onEvent,
  log,
  auditDir = null,
  auditSink = null,
  isAllowed = null,
  now = () => Date.now(),
} = {}) {
  if (typeof run !== "function") throw new Error("cli gate 需要 run 执行器");
  const emit = typeof onEvent === "function" ? onEvent : () => {};
  const logger = typeof log === "function" ? log : () => {};
  // P5：审计落盘钩子与回滚开关均为可选。不传时行为与 P1–P4 完全一致。
  const sink = typeof auditSink === "function" ? auditSink : () => {};
  const allowed = typeof isAllowed === "function" ? isAllowed : () => true;

  let seq = 0;
  let pending = null; // { id, app, cmd, cmdText, label, task, createdAt }
  let halted = false;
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

  function state() {
    return {
      pending: pending
        ? {
            id: pending.id,
            app: pending.app,
            cmd: pending.cmd,
            cmdText: pending.cmdText,
            label: pending.label,
            mutating: pending.mutating,
            source: pending.source,
            createdAt: pending.createdAt,
          }
        : null,
      halted,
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
      clearTimeout(w.timer);
      w.resolve(result);
    }
    if (results.size > AUDIT_MAX * 2) results.delete(results.keys().next().value);
  }

  async function execute(entry) {
    const id = entry.id;
    try {
      const r = await run(entry.task || entry);
      const out = {
        ok: r?.ok !== false,
        id,
        app: entry.app,
        cmd: entry.cmd,
        text: typeof r?.text === "string" ? r.text.slice(0, 4000) : undefined,
        code: r?.code,
        msg: r?.msg,
      };
      settle(id, out);
      emit({ type: "cli-confirm", phase: "done", id, ok: out.ok, app: entry.app, cmd: entry.cmd });
      auditLog("done", { id, app: entry.app, cmd: entry.cmd, ok: out.ok, source: entry.source });
      return out;
    } catch (e) {
      const out = {
        ok: false,
        id,
        app: entry.app,
        cmd: entry.cmd,
        code: e?.code || "EXEC_FAILED",
        msg: String(e?.message || e).slice(0, 200),
      };
      settle(id, out);
      emit({ type: "cli-confirm", phase: "done", id, ok: false, app: entry.app, cmd: entry.cmd });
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
    if (halted) return { ok: false, code: "HALTED", msg: "命令执行已急停，需用户在面板恢复" };
    // P5 回滚：外部来源被总闸关掉时，即使来源层缓存了旧命令也在这里二次拒绝。
    const source = String(task?.source || "local");
    if (!allowed(source))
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
    };
    if (!entry.mutating) return execute(entry);
    if (pending) {
      return {
        ok: false,
        code: "PENDING_EXISTS",
        msg: "已有待确认命令，请先确认或拒绝",
        pendingId: pending.id,
      };
    }
    pending = entry;
    auditLog("pending", { id: entry.id, app: entry.app, cmd: entry.cmd, source: entry.source });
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
    });
    logger("[cli-gate] 写操作已入待确认：" + entry.cmdText);
    return {
      ok: true,
      pending: true,
      id: entry.id,
      state: "pending",
      note:
        "写操作需用户在面板确认；模型不能自行确认。确认后用 cli_result(id=" +
        entry.id +
        ") 读取终态。",
    };
  }

  /** 用户确认：approve 必须严格 true 且 id 匹配。返回 Promise<终态>。 */
  function confirm({ id, approve } = {}) {
    if (!pending) return { ok: false, error: "当前没有待确认的命令" };
    if (id !== pending.id || approve !== true) {
      const ref = { id: pending.id, app: pending.app, cmd: pending.cmd };
      pending = null;
      settle(ref.id, {
        ok: false,
        id: ref.id,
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
      });
      return { ok: false, error: "确认被拒绝或目标不匹配，命令已丢弃" };
    }
    const entry = pending;
    pending = null;
    auditLog("confirm-approved", { id: entry.id, app: entry.app, cmd: entry.cmd });
    emit({ type: "cli-confirm", phase: "running", id: entry.id, app: entry.app, cmd: entry.cmd });
    return execute(entry);
  }

  /** 用户拒绝。 */
  function reject({ id, reason } = {}) {
    if (!pending) return { ok: false, error: "当前没有待确认的命令" };
    const ref = { id: pending.id, app: pending.app, cmd: pending.cmd };
    if (id && id !== pending.id) return { ok: false, error: "确认目标不匹配" };
    pending = null;
    settle(ref.id, {
      ok: false,
      id: ref.id,
      app: ref.app,
      cmd: ref.cmd,
      code: "REJECTED",
      msg: String(reason || "用户拒绝").slice(0, 120),
    });
    auditLog("rejected", { ...ref, reason: String(reason || "").slice(0, 120) });
    emit({ type: "cli-confirm", phase: "done", id: ref.id, ok: false, app: ref.app, cmd: ref.cmd });
    return { ok: true, rejected: true, ...ref };
  }

  /** 急停：丢弃待确认项，之后所有提交都拒绝；只有用户能 resume。 */
  function halt(reason = "UI 急停") {
    halted = true;
    if (pending) {
      const ref = { id: pending.id, app: pending.app, cmd: pending.cmd };
      pending = null;
      settle(ref.id, {
        ok: false,
        id: ref.id,
        app: ref.app,
        cmd: ref.cmd,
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

  /** 读取终态：pending/running 立即返回 state，不阻塞工具调用 */
  function result(id) {
    const key = String(id || "");
    if (results.has(key)) return { ok: results.get(key).ok !== false, ...results.get(key) };
    if (pending && pending.id === key)
      return { ok: true, id: key, state: "pending", msg: "命令待用户确认" };
    return { ok: false, code: "UNKNOWN_RESULT", msg: "没有这个命令 id：" + key };
  }

  return {
    submit,
    confirm,
    reject,
    halt,
    resume,
    result,
    state,
    isHalted: () => halted,
    audit: () => audit.slice(),
  };
}
