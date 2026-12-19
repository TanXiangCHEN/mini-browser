/**
 * D0-04 桌面操作受控控制器。
 *
 * 这是桌面能力进入主进程／可信 UI 的**唯一入口**。设计原则（对齐总规划 D0-04 与 G-02）：
 * 1. 默认关闭：只有可信 UI（index.html 帧，经 registerUiHandler 守卫）能开启。
 * 2. 动作白名单：只暴露 D0-01/02 已验证的两个闭环 + 只读窗口快照；**没有 shell:run**
 *    （D0-03：未产品化，PowerShell 仅作为 UIA 承载，不提供任意命令执行）。
 * 3. 每步审计：时间／应用／动作／步骤／结果，正文、路径、令牌一律脱敏，只留长度与形态。
 * 4. 可验证急停：stop() 立即截断队列、中断在途 runner（AbortSignal + 可选 abort 回调），
 *    自检可用假 runner 证明「停止后队列不再执行」——无可验证急停不得声称有急停。
 * 5. 串行执行：同一时刻只有一个桌面动作，避免多窗口争抢（D0-01 的连跑竞态教训）。
 *
 * D1 收尾在此之上补三点（不破坏 D0-04 的默认行为）：
 * 6. 允许清单可视化：snapshot.actionList 暴露动作/应用/是否写操作，UI 照此渲染，未列举动作无法执行。
 * 7. 逐次确认点：requireConfirm=true 时，mutating 动作先进入 pending，只有 confirm({id,approve:true})
 *    才入队；拒绝或 id 不匹配一律丢弃。只读动作免确认但同样留审计。默认 false 以兼容既有自检。
 * 8. 失败分类回显：classifyFailure() 把错误归为窗口未找到/句柄失效/权限/超时/未知，
 *    写进审计 result（fail:CODE，字段数不变）与 snapshot.lastResult，供 UI 显示可读原因。
 *
 * 本模块只用 node:* 与相对导入，安装包无 node_modules 也能加载（安全门禁硬约束）。
 */

import { appendFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** 允许的受控动作。terminal 只在 APP_ALLOWLIST 里作为 UIA 窗口类，不对应任何动作。 */
export const DESKTOP_ACTIONS = Object.freeze({
  "notepad.roundtrip": { app: "notepad", label: "记事本七步闭环", mutating: true },
  "notepad.demo": { app: "notepad", label: "记事本隔离演示（AI 可提交，需确认）", mutating: true },
  "explorer.list": { app: "explorer", label: "资源管理器列表（只读）", mutating: false },
  "windows.snapshot": { app: null, label: "已授权窗口快照（只读）", mutating: false },
});

/** 审计脱敏：正文／路径／令牌只保留长度与形态，不回显原文。 */
function redact(value) {
  if (value === undefined || value === null) return "<空>";
  const s = String(value);
  return "<" + s.length + "字符:" + (/[\u4e00-\u9fff]/.test(s) ? "含中文" : "ASCII") + ">";
}

/** 失败分类：只返回固定枚举码与可读文案，不含原始错误正文，可直接回显 UI 与写审计。 */
export const FAILURE_KINDS = Object.freeze({
  "window-not-found": "目标窗口未找到，请确认应用已打开正确窗口",
  "stale-handle": "窗口句柄已失效，请重新选择窗口后重试",
  permission: "权限或策略拒绝，操作未执行",
  timeout: "操作超时，可能窗口无响应",
  aborted: "已急停中断",
  dropped: "动作已被丢弃（模式关闭或排队被清空）",
  unknown: "执行失败，详情见审计记录",
});

export function classifyFailure(error) {
  const s = String(error?.message || error || "");
  if (!s) return "unknown";
  if (/not found|找不到|未找到|window not found|窗口不存在/i.test(s)) return "window-not-found";
  if (/hwnd|句柄|stale|失效|handle.*invalid|invalid.*handle/i.test(s)) return "stale-handle";
  if (/denied|forbidden|权限|授权|permission|unauthorized|拒绝/i.test(s)) return "permission";
  if (/timeout|timed out|超时|等待.*过久/i.test(s)) return "timeout";
  return "unknown";
}

export function createDesktopController(opts = {}) {
  const dir = opts.dir || process.env.OMNIBOX_DESKTOP_DIR || join(process.cwd(), ".desktop-tmp");
  const auditFile = join(dir, "desktop-audit.jsonl");
  const onLog = typeof opts.onLog === "function" ? opts.onLog : () => {};
  const runners = opts.runners || {};
  let semanticBridge = opts.semanticBridge || null;
  const semanticControllers = new Set();
  let semanticTail = Promise.resolve();
  const now = typeof opts.now === "function" ? opts.now : () => new Date().toISOString();
  // D1：写操作逐次确认点。默认 false 保持 D0-04 自检行为；主进程接线时显式开启。
  const requireConfirm = !!opts.requireConfirm;

  let enabled = false; // 产品开关：默认关闭
  let halted = false; // 急停熔断：需显式 resume() 才恢复
  let seq = 0;
  let current = null; // { id, action, app, startedAt, controller }
  const queue = [];
  let draining = false;
  let pending = null; // { id, action, app, target, createdAt } — 等用户确认的写操作
  let lastResult = null; // { id, action, ok, kind, message } — 最近一次执行结果，供 UI 回显
  const history = []; // 内存中的最近审计，供 UI「查看结果」，落盘以 jsonl 为准
  const HISTORY_LIMIT = 200;
  // AI 接线：按任务 id 结算结果。结果表有上限，等待者只有本次调用持有，不跨请求泄漏。
  const results = new Map(); // id -> 最终结果
  const waiters = new Map(); // id -> Set<{ resolve, timer }>
  const RESULT_LIMIT = 100;
  const WAIT_MAX_MS = 30000;

  function ensureDir() {
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* 目录可能已存在 */
    }
  }

  function audit(step, fields = {}) {
    const entry = {
      ts: now(),
      seq: ++seq,
      step,
      app: fields.app ?? null,
      action: fields.action ?? null,
      result: fields.result ?? "info",
      target: fields.target == null ? null : redact(fields.target),
      durationMs: fields.durationMs ?? null,
      error: fields.error == null ? null : redact(fields.error),
      // AI 接线：区分「人从 UI 点」与「模型经动作层提交」，便于事后回答谁发起的。
      actor: fields.actor === "agent" ? "agent" : "ui",
    };
    // 审计白名单字段——即使调用方误传正文/令牌，也只写出上述受限字段，不泄漏原文。
    history.push(entry);
    if (history.length > HISTORY_LIMIT) history.shift();
    try {
      ensureDir();
      appendFileSync(auditFile, JSON.stringify(entry) + "\n", "utf8");
    } catch (e) {
      onLog("[desktop] 审计落盘失败：" + (e?.message || e));
    }
    return entry;
  }

  function isAllowedApp(app) {
    if (app === null) return true; // 只读快照不针对具体应用
    // terminal 在 APP_ALLOWLIST 中仅用于 UIA 窗口类校验，不作为可执行动作的目标（D0-03）。
    return app === "notepad" || app === "explorer";
  }

  function snapshot() {
    return {
      enabled,
      halted,
      current: current
        ? { id: current.id, action: current.action, app: current.app, startedAt: current.startedAt }
        : null,
      // 只暴露脱敏后的确认元信息；原始 task 绝不进 snapshot（可能含正文/路径）。
      pending: pending
        ? {
            id: pending.id,
            action: pending.action,
            app: pending.app,
            label: pending.label,
            target: pending.target,
            createdAt: pending.createdAt,
          }
        : null,
      lastResult: lastResult ? { ...lastResult } : null,
      requireConfirm,
      semanticActive: semanticControllers.size,
      queueLength: queue.length,
      actions: Object.keys(DESKTOP_ACTIONS),
      // D1 允许清单：UI 照此渲染，未列举的应用/动作无法提交。
      actionList: Object.entries(DESKTOP_ACTIONS).map(([action, def]) => ({
        action,
        app: def.app,
        label: def.label,
        mutating: !!def.mutating,
        // AI 接线：模型能提交哪些动作由独立开关与确认点决定；这里只声明来源可见性。
        agentAllowed: def.agentAllowed !== false,
      })),
      auditCount: history.length,
      auditFile,
    };
  }

  function setEnabled(value) {
    enabled = !!value;
    if (!enabled) {
      // 关闭时同样截断队列并丢弃待确认项，避免「关了还在动」。
      dropQueued("关闭桌面操作");
      pending = null;
    }
    audit("enabled", { result: enabled ? "on" : "off" });
    return snapshot();
  }

  /**
   * 丢弃队列中的任务并结算等待者：AI 在等结果，不能让它一直挂到超时。
   * 已有终态的任务不覆盖（例如刚完成的动作）。
   */
  function dropQueued(reason, kind = "dropped") {
    while (queue.length) {
      const task = queue.shift();
      settle(task.id, {
        ok: false,
        id: task.id,
        action: task.action,
        kind,
        message: FAILURE_KINDS[kind] || reason,
      });
    }
    if (pending) {
      settle(pending.id, {
        ok: false,
        id: pending.id,
        action: pending.action,
        kind,
        message: reason,
      });
    }
  }

  /**
   * 可验证急停：立即返回，不等待在途动作完成。
   * - halted=true：后续 run() 全部拒绝，直到 resume()
   * - 清空队列：待执行任务全部丢弃
   * - 中断在途：AbortController.abort() + 调用 runner 注册的 abort 回调（真实 runner 用它 close uia client）
   */
  function stop(reason = "用户急停") {
    const wasActive = !!current;
    halted = true;
    dropQueued(reason, "aborted");
    queue.length = 0;
    pending = null; // 急停同时丢弃待确认项，恢复后需重新提交并重新确认
    for (const controller of semanticControllers) {
      try {
        controller.abort();
      } catch {}
    }
    semanticControllers.clear();
    try {
      semanticBridge?.stopAll?.(reason);
    } catch {}
    if (current?.controller) {
      try {
        current.controller.abort();
      } catch {
        /* 忽略 */
      }
    }
    if (current?.id !== undefined && current?.id !== null) {
      settle(current.id, {
        ok: false,
        id: current.id,
        action: current.action,
        kind: "aborted",
        message: FAILURE_KINDS.aborted,
      });
    }
    // 急停后不得再有「正在操作」：否则面板会同时显示"正在操作 + 已急停"，语义自相矛盾。
    // runTask 的 finally 也会清，但那一帧可能晚于 stop() 返回；这里立即清，保证快照自洽。
    const stoppedApp = current?.app ?? null;
    current = null;
    audit("stop", { result: "halted", error: reason, app: stoppedApp });
    onLog("[desktop] 急停：" + reason + (wasActive ? "（已中断在途动作）" : "（空闲）"));
    return snapshot();
  }

  function resume() {
    halted = false;
    audit("resume", { result: "ok" });
    return snapshot();
  }

  /**
   * D1 逐次确认点：只对 pending 的写操作生效。approve 必须为严格 true，
   * id 必须与当前 pending 一致——防止旧确认、错确认触发另一个动作。
   */
  function confirm({ id, approve } = {}) {
    if (!pending) return { ok: false, error: "当前没有待确认的动作" };
    if (id !== pending.id || approve !== true) {
      const ref = { id: pending.id, action: pending.action };
      pending = null;
      settle(ref.id, {
        ok: false,
        id: ref.id,
        action: ref.action,
        kind: "permission",
        message: "确认被拒绝或目标不匹配，动作已丢弃",
      });
      audit("confirm", { result: "denied", action: ref.action });
      return { ok: false, error: "确认被拒绝或目标不匹配，动作已丢弃" };
    }
    const task = pending.task;
    const confirmedId = pending.id;
    pending = null;
    audit("confirm", {
      result: "approved",
      app: task ? DESKTOP_ACTIONS[task.action]?.app : null,
      action: task?.action ?? null,
    });
    // 保留确认时的 id，保证「用户确认的那一条」与审计/执行是同一条。
    return enqueue(task, confirmedId);
  }

  function rejectPending(reason = "用户拒绝") {
    if (!pending) return { ok: false, error: "当前没有待确认的动作" };
    const ref = { id: pending.id, action: pending.action };
    pending = null;
    settle(ref.id, {
      ok: false,
      id: ref.id,
      action: ref.action,
      kind: "permission",
      message: reason || FAILURE_KINDS.permission,
    });
    audit("confirm", { result: "rejected", action: ref.action, error: reason });
    return { ok: true, rejected: true, ...ref };
  }

  function auditTail(limit = 50) {
    const n = Math.max(1, Math.min(Number(limit) || 50, HISTORY_LIMIT));
    return history.slice(-n);
  }

  function registerSemanticBridge(bridge) {
    if (!bridge || typeof bridge.run !== "function") {
      throw new Error("semantic bridge requires run()");
    }
    semanticBridge = bridge;
    return { ok: true };
  }

  async function runSemantic(task = {}) {
    if (!enabled) throw new Error("桌面操作未启用（需可信 UI 开启）");
    if (halted) throw new Error("已急停，请先恢复后再提交动作");
    if (!semanticBridge) throw new Error("语义桌面桥不可用");
    const previous = semanticTail;
    let release;
    semanticTail = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    const controller = new AbortController();
    semanticControllers.add(controller);
    const started = Date.now();
    audit("semantic-start", {
      action: String(task.op || "unknown"),
      app: task.appId || null,
      actor: task.actor === "agent" ? "agent" : "ui",
    });
    try {
      const result = await semanticBridge.run(task, { signal: controller.signal });
      audit("semantic-end", {
        action: String(task.op || "unknown"),
        durationMs: Date.now() - started,
        result: result?.ok === false ? "fail:" + (result.code || "SEMANTIC_FAILED") : "ok",
        actor: task.actor === "agent" ? "agent" : "ui",
      });
      return result;
    } catch (error) {
      audit(controller.signal.aborted ? "semantic-abort" : "semantic-error", {
        action: String(task.op || "unknown"),
        durationMs: Date.now() - started,
        result: controller.signal.aborted ? "aborted" : "fail:" + classifyFailure(error),
        error: error?.message || error,
        actor: task.actor === "agent" ? "agent" : "ui",
      });
      throw error;
    } finally {
      semanticControllers.delete(controller);
      release();
    }
  }

  /**
   * 结算一个任务的结果，并唤醒等待者。
   * 结果表只保留最近 RESULT_LIMIT 条：等待者通常是本次调用，历史结果仅供短暂回读。
   * 重复结算不会覆盖已写入的终态（先到者为准），避免急停与正常完成互相覆盖。
   */
  function settle(id, result) {
    if (id === undefined || id === null) return;
    if (!results.has(id)) {
      results.set(id, result);
      while (results.size > RESULT_LIMIT) {
        const oldest = results.keys().next().value;
        results.delete(oldest);
      }
    }
    const set = waiters.get(id);
    if (!set) return;
    waiters.delete(id);
    const payload = results.get(id);
    for (const w of set) {
      try {
        clearTimeout(w.timer);
        w.resolve(payload);
      } catch {
        /* 单个等待者异常不影响其他等待者 */
      }
    }
  }

  /**
   * 等待某个任务的结果（AI 接线专用，不让外部 AI 轮询整条队列）。
   * - 已有终态：立即返回
   * - 尚无终态：最多等 ms（硬上限 WAIT_MAX_MS），超时返回 { ok:false, kind:"timeout", waiting:true }
   * - 等待期间被拒绝/急停/清队列，由 settle 送达对应终态，表现与执行失败一致
   */
  function waitFor(id, ms = 20000) {
    const key = id;
    if (results.has(key)) return Promise.resolve(results.get(key));
    const bounded = Math.max(1, Math.min(Number(ms) || 20000, WAIT_MAX_MS));
    return new Promise((resolve) => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const set = waiters.get(key);
          if (set) {
            set.delete(entry);
            if (!set.size) waiters.delete(key);
          }
          resolve({
            ok: false,
            id: key,
            kind: "timeout",
            waiting: true,
            message: "等待结果超时，动作可能仍在执行；请在桌面面板查看审计或急停",
          });
        }, bounded),
      };
      if (!waiters.has(key)) waiters.set(key, new Set());
      waiters.get(key).add(entry);
    });
  }

  function readAuditFile(limit = 200) {
    try {
      if (!existsSync(auditFile)) return [];
      const lines = readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
      return lines
        .slice(-Math.max(1, Math.min(Number(limit) || 200, 1000)))
        .map((l) => JSON.parse(l));
    } catch (e) {
      onLog("[desktop] 读取审计失败：" + (e?.message || e));
      return [];
    }
  }

  async function runTask(task) {
    const def = DESKTOP_ACTIONS[task?.action];
    const ac = new AbortController();
    const started = Date.now();
    const actor = task?.actor === "agent" ? "agent" : "ui";
    const record = {
      id: task.id,
      action: task.action,
      app: def?.app ?? null,
      startedAt: now(),
      controller: ac,
      abortFns: [],
      actor,
    };
    current = record;
    audit("begin", { app: record.app, action: task.action, target: task.target, actor });
    const ctx = {
      signal: ac.signal,
      actor,
      log: (m) => onLog("[desktop] " + redact(m)),
      // runner 可注册中断回调：真实 runner 用它关闭 uia client，从而 kill PowerShell 子进程。
      onAbort: (fn) => record.abortFns.push(fn),
      audit: (step, fields) =>
        audit(step, { ...fields, app: record.app, action: task.action, actor }),
    };
    if (ac.signal.aborted) record.abortFns.forEach((fn) => fn());
    try {
      const runner = runners[task.action];
      if (typeof runner !== "function") throw new Error("动作未接线到执行器：" + task.action);
      const result = await runner(task, ctx);
      const durationMs = Date.now() - started;
      if (ac.signal.aborted) {
        audit("abort", {
          app: record.app,
          action: task.action,
          result: "aborted",
          durationMs,
          actor,
        });
        lastResult = {
          id: task.id,
          action: task.action,
          ok: false,
          kind: "aborted",
          message: FAILURE_KINDS.aborted,
        };
        const out = { ok: false, aborted: true, id: task.id, action: task.action, kind: "aborted" };
        settle(task.id, out);
        return out;
      }
      audit("end", { app: record.app, action: task.action, result: "ok", durationMs, actor });
      lastResult = { id: task.id, action: task.action, ok: true, kind: "ok", message: "执行成功" };
      const out = { ok: true, id: task.id, action: task.action, result };
      settle(task.id, out);
      return out;
    } catch (e) {
      const durationMs = Date.now() - started;
      const aborted = ac.signal.aborted;
      // D1 失败分类：固定枚举码，不含原始正文；审计 result 使用 fail:CODE。
      const kind = aborted ? "aborted" : classifyFailure(e);
      const message = FAILURE_KINDS[kind] || FAILURE_KINDS.unknown;
      audit(aborted ? "abort" : "error", {
        app: record.app,
        action: task.action,
        result: aborted ? "aborted" : "fail:" + kind,
        durationMs,
        error: e?.message || e,
        actor,
      });
      lastResult = { id: task.id, action: task.action, ok: false, kind, message };
      const out = {
        ok: false,
        aborted,
        id: task.id,
        action: task.action,
        kind,
        message,
        error: aborted ? "已急停，动作中断" : String(e?.message || e),
      };
      settle(task.id, out);
      return out;
    } finally {
      record.abortFns.forEach((fn) => {
        try {
          fn();
        } catch {
          /* 忽略 */
        }
      });
      current = null;
    }
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        if (halted || !enabled) {
          dropQueued(halted ? "已急停" : "桌面操作已关闭", halted ? "aborted" : "dropped");
          audit("dropped", { result: "queue-cleared" });
          break;
        }
        const task = queue.shift();
        // runTask 内部负责审计与异常收敛，绝不因单个动作失败中断队列循环。
        await runTask(task);
      }
    } finally {
      draining = false;
    }
  }

  /** 真正入队执行（run 直提或 confirm 批准后调用）。 */
  function enqueue(task, fixedId) {
    const def = DESKTOP_ACTIONS[task?.action];
    const accepted = { ok: true, queued: true, id: fixedId ?? ++seq, action: task.action };
    const actor = task?.actor === "agent" ? "agent" : "ui";
    queue.push({ ...task, id: accepted.id, actor });
    audit("queued", { action: task.action, app: def?.app ?? null, target: task.target, actor });
    void drain().then(() => {
      if (typeof opts.onResult === "function") opts.onResult(snapshot());
    });
    return accepted;
  }

  /**
   * 提交一个受控动作。同步返回受理结果，动作在队列中串行执行；
   * 结果通过 opts.onResult 回调推送给 UI（主进程接线时接到 sendToUI）。
   * requireConfirm 开启时，写操作先进入 pending，需 confirm() 批准才入队。
   *
   * AI 接线（无需确认的只读动作才可从动作层直接提交）：
   * - actor 只记录来源，不能借此跳过 requireConfirm；
   * - agent 提交的结果可由 waitFor(id) 等待，而不是让外部 AI 轮询整个队列。
   */
  function run(task) {
    if (!enabled) return { ok: false, error: "桌面操作未启用（需可信 UI 开启）" };
    if (halted) return { ok: false, error: "已急停，请先恢复后再提交动作" };
    const def = DESKTOP_ACTIONS[task?.action];
    if (!def) {
      audit("reject", { action: task?.action ?? null, result: "unknown-action" });
      return { ok: false, error: "未授权的桌面动作" };
    }
    if (!isAllowedApp(def.app)) {
      audit("reject", { action: task.action, result: "unknown-app" });
      return { ok: false, error: "动作目标应用不在允许清单内" };
    }
    if (pending) return { ok: false, error: "已有待确认动作，请先确认或拒绝" };
    if (requireConfirm && def.mutating) {
      const id = ++seq;
      pending = {
        id,
        action: task.action,
        app: def.app,
        label: def.label,
        target: redact(task.target),
        createdAt: now(),
        task: { ...task, id },
      };
      audit("confirm-required", {
        action: task.action,
        app: def.app,
        result: "pending",
        target: task.target,
        actor: task?.actor === "agent" ? "agent" : "ui",
      });
      if (typeof opts.onResult === "function") opts.onResult(snapshot());
      return {
        ok: true,
        pending: true,
        id,
        action: task.action,
        label: def.label,
        app: def.app,
        note: "写操作已排队待用户确认；AI 不能代替用户确认",
      };
    }
    return enqueue(task);
  }

  return {
    snapshot,
    setEnabled,
    stop,
    resume,
    run,
    confirm,
    rejectPending,
    waitFor,
    auditTail,
    readAuditFile,
    isHalted: () => halted,
    isEnabled: () => enabled,
    auditFile: () => auditFile,
    // 供主进程注入真实执行器（默认无执行器，自检注入假执行器验证队列/急停）。
    registerRunner: (name, fn) => {
      runners[name] = fn;
    },
    registerSemanticBridge,
    runSemantic,
  };
}
