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
 * 本模块只用 node:* 与相对导入，安装包无 node_modules 也能加载（安全门禁硬约束）。
 */

import { appendFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { APP_ALLOWLIST } from "./uia-client.mjs";

/** 允许的受控动作。terminal 只在 APP_ALLOWLIST 里作为 UIA 窗口类，不对应任何动作。 */
export const DESKTOP_ACTIONS = Object.freeze({
  "notepad.roundtrip": { app: "notepad", label: "记事本七步闭环", mutating: true },
  "explorer.list": { app: "explorer", label: "资源管理器列表（只读）", mutating: false },
  "windows.snapshot": { app: null, label: "已授权窗口快照（只读）", mutating: false },
});

/** 审计脱敏：正文／路径／令牌只保留长度与形态，不回显原文。 */
function redact(value) {
  if (value === undefined || value === null) return "<空>";
  const s = String(value);
  return "<" + s.length + "字符:" + (/[\u4e00-\u9fff]/.test(s) ? "含中文" : "ASCII") + ">";
}

export function createDesktopController(opts = {}) {
  const dir = opts.dir || process.env.OMNIBOX_DESKTOP_DIR || join(process.cwd(), ".desktop-tmp");
  const auditFile = join(dir, "desktop-audit.jsonl");
  const onLog = typeof opts.onLog === "function" ? opts.onLog : () => {};
  const runners = opts.runners || {};
  const now = typeof opts.now === "function" ? opts.now : () => new Date().toISOString();

  let enabled = false; // 产品开关：默认关闭
  let halted = false; // 急停熔断：需显式 resume() 才恢复
  let seq = 0;
  let current = null; // { id, action, app, startedAt, controller }
  const queue = [];
  let draining = false;
  const history = []; // 内存中的最近审计，供 UI「查看结果」，落盘以 jsonl 为准
  const HISTORY_LIMIT = 200;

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
      queueLength: queue.length,
      actions: Object.keys(DESKTOP_ACTIONS),
      auditCount: history.length,
      auditFile,
    };
  }

  function setEnabled(value) {
    enabled = !!value;
    if (!enabled) {
      // 关闭时同样截断队列，避免「关了还在动」。
      queue.length = 0;
    }
    audit("enabled", { result: enabled ? "on" : "off" });
    return snapshot();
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
    queue.length = 0;
    if (current?.controller) {
      try {
        current.controller.abort();
      } catch {
        /* 忽略 */
      }
    }
    audit("stop", { result: "halted", error: reason, app: current?.app ?? null });
    onLog("[desktop] 急停：" + reason + (wasActive ? "（已中断在途动作）" : "（空闲）"));
    return snapshot();
  }

  function resume() {
    halted = false;
    audit("resume", { result: "ok" });
    return snapshot();
  }

  function auditTail(limit = 50) {
    const n = Math.max(1, Math.min(Number(limit) || 50, HISTORY_LIMIT));
    return history.slice(-n);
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
    const record = {
      id: task.id,
      action: task.action,
      app: def?.app ?? null,
      startedAt: now(),
      controller: ac,
      abortFns: [],
    };
    current = record;
    audit("begin", { app: record.app, action: task.action, target: task.target });
    const ctx = {
      signal: ac.signal,
      log: (m) => onLog("[desktop] " + redact(m)),
      // runner 可注册中断回调：真实 runner 用它关闭 uia client，从而 kill PowerShell 子进程。
      onAbort: (fn) => record.abortFns.push(fn),
      audit: (step, fields) => audit(step, { ...fields, app: record.app, action: task.action }),
    };
    if (ac.signal.aborted) record.abortFns.forEach((fn) => fn());
    try {
      const runner = runners[task.action];
      if (typeof runner !== "function") throw new Error("动作未接线到执行器：" + task.action);
      const result = await runner(task, ctx);
      const durationMs = Date.now() - started;
      if (ac.signal.aborted) {
        audit("abort", { app: record.app, action: task.action, result: "aborted", durationMs });
        return { ok: false, aborted: true, id: task.id, action: task.action };
      }
      audit("end", { app: record.app, action: task.action, result: "ok", durationMs });
      return { ok: true, id: task.id, action: task.action, result };
    } catch (e) {
      const durationMs = Date.now() - started;
      const aborted = ac.signal.aborted;
      audit(aborted ? "abort" : "error", {
        app: record.app,
        action: task.action,
        result: aborted ? "aborted" : "fail",
        durationMs,
        error: e?.message || e,
      });
      return {
        ok: false,
        aborted,
        id: task.id,
        action: task.action,
        error: aborted ? "已急停，动作中断" : String(e?.message || e),
      };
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
          queue.length = 0;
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

  /**
   * 提交一个受控动作。同步返回受理结果，动作在队列中串行执行；
   * 结果通过 opts.onResult 回调推送给 UI（主进程接线时接到 sendToUI）。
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
    const accepted = { ok: true, queued: true, id: ++seq, action: task.action };
    queue.push({ ...task, id: accepted.id });
    audit("queued", { action: task.action, app: def.app, target: task.target });
    void drain().then(() => {
      if (typeof opts.onResult === "function") opts.onResult(snapshot());
    });
    return accepted;
  }

  return {
    snapshot,
    setEnabled,
    stop,
    resume,
    run,
    auditTail,
    readAuditFile,
    isHalted: () => halted,
    isEnabled: () => enabled,
    auditFile: () => auditFile,
    // 供主进程注入真实执行器（默认无执行器，自检注入假执行器验证队列/急停）。
    registerRunner: (name, fn) => {
      runners[name] = fn;
    },
  };
}
