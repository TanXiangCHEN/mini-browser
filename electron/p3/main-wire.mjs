/**
 * P3 主进程接线：崩溃上报 + 灰度 flag。
 *
 * 为什么单独成模块：main.mjs 有 6,400 行的行数契约，且 P3 需要与崩溃事件
 * 共享模块级状态。把状态与 IPC 都收在这里，主进程只留两行调用。
 *
 * 所有 IPC 都走 assertTrustedSender；渲染层拿不到完整安装 ID，
 * 也不能直接读原始事件文件（只能拿已脱敏的字段）。
 */
import { join } from "node:path";
import { createCrashReporter } from "../reporting/crash.mjs";
import { createFlagManager } from "../flags/manager.mjs";

const DENY = { ok: false, error: "untrusted sender" };
let active = null;

/** 标签页崩溃事件在视图创建时就会注册，可能早于 setupP3；此时静默跳过即可。 */
export function reportRendererGone(reason, exitCode) {
  if (!active) return { ok: false, skipped: "not-ready" };
  return active.reporter.record({
    process: "renderer",
    reason,
    exitCode,
    cohorts: active.cohorts(),
  });
}

export function setupP3({ ipcMain, app, proc = process, assertTrustedSender = null } = {}) {
  if (!ipcMain || !app) throw new Error("p3: 缺少 ipcMain / app");
  const userData = app.getPath("userData");
  const flags = createFlagManager({
    dir: join(userData, "flags"),
    env: proc.env || {},
  });
  const reporter = createCrashReporter({
    dir: join(userData, "crash"),
    env: proc.env || {},
    version: app.getVersion(),
    platform: proc.platform,
    arch: proc.arch,
    installId: flags.installId,
  });
  const cohorts = () =>
    flags
      .status()
      .flags.filter((f) => f.enabled)
      .map((f) => f.key);

  active = { reporter, flags, cohorts };

  const trusted = (event) =>
    typeof assertTrustedSender === "function" ? assertTrustedSender(event) : { ok: true };
  const register = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict = trusted(event);
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: e?.message || String(e) };
      }
    });
  };

  register("crash:status", () => reporter.status());
  register("crash:configure", (patch) => reporter.configure(patch));
  register("crash:list", ({ limit }) => ({ ok: true, events: reporter.list(limit ?? 20) }));
  register("crash:flush", () => reporter.flush());
  register("crash:clear", () => reporter.clear());

  register("flags:status", () => flags.status());
  register("flags:is-enabled", ({ key }) => ({ ok: true, key, enabled: flags.isEnabled(key) }));
  register("flags:set-override", ({ key, value }) => flags.setOverride(key, value));
  register("flags:reset-overrides", () => flags.resetOverrides());

  // 只监听 Monitor：不改变未捕获异常的默认行为，避免把「本来该崩的」吞掉。
  // 错误只取类名，消息与堆栈永远不进入事件。
  proc.on?.("uncaughtExceptionMonitor", (err) => {
    reporter.record({
      process: "main",
      reason: "uncaught-exception",
      errorClass: err?.name,
      cohorts: cohorts(),
    });
  });

  console.log(
    `[p3] 已启用 · 崩溃外发 ${reporter.status().enabled ? "已授权" : "关闭（仅本地）"} · 灰度 ${flags.status().flags.length} 项`,
  );
  return { reporter, flags, cohorts, flushOnStart: () => reporter.flushOnStart() };
}
