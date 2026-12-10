/**
 * P2-B · 本地系统通知（默认关闭，可显式开启）
 *
 * 只处理三类：任务完成（done）、执行失败（failed）、等待确认（pending）。
 * 不做企微 / 云端 / 远程推送，不做开机自启；通知正文只带任务名与状态，不带命令串、
 * 参数原文、返回值正文或文件路径。同一 jobId + lastRunAt 只通知一次（内存去重，上限 200）。
 *
 * 纯函数 shouldNotify 与文件开关都可在 Node 自检里直接验证；NotificationCtor 可注入，
 * 无系统通知能力时返回 UNSUPPORTED，不影响主链路。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const NOTIFY_KINDS = Object.freeze(["done", "failed", "pending"]);
const MAX_SEEN = 200;

/** 去重键：同一任务同一次运行只通知一次。 */
export function notifyKey(result = {}) {
  return String(result?.jobId || "").slice(0, 80) + ":" + Number(result?.at || 0);
}

/**
 * 是否应当通知。missed（漏跑跳过）不通知；done 且明确产物登记失败时不通知；
 * 未提供 artifactOk 视为 true（只读任务没有产物，开了开关就应告知跑完）。
 */
export function shouldNotify(result = {}, seen = new Set()) {
  if (!result || typeof result !== "object") return false;
  if (!NOTIFY_KINDS.includes(String(result.kind || ""))) return false;
  if (String(result.status || "") === "missed") return false;
  if (result.kind === "done" && result.artifactOk === false) return false;
  const key = notifyKey(result);
  if (!String(result.jobId || "")) return false;
  if (seen.has(key)) return false;
  return true;
}

const TITLE = {
  done: "定时任务已完成",
  failed: "定时任务执行失败",
  pending: "定时任务等待确认",
};

export function createNotifier({ file, NotificationCtor = globalThis.Notification, log = () => {} } = {}) {
  if (!file) throw new Error("notify 需要 file");
  let enabled = false;
  const seen = new Set();
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      enabled = parsed?.version === 1 && parsed.enabled === true;
    }
  } catch {
    enabled = false; // 坏清单 fail-closed：默认关闭，不猜测用户意图
  }

  function persist(on) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, enabled: !!on }), "utf8");
  }

  function state() {
    return { ok: true, enabled, supported: typeof NotificationCtor === "function" };
  }

  function set(on) {
    enabled = !!on;
    try {
      persist(enabled);
      return state();
    } catch (e) {
      enabled = false;
      return { ok: false, code: "WRITE_FAILED", error: String(e?.message || e).slice(0, 160), ...state() };
    }
  }

  function remember(key) {
    seen.add(key);
    if (seen.size > MAX_SEEN) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
  }

  function maybeNotify(result = {}) {
    if (!enabled) return { ok: false, code: "DISABLED" };
    if (!shouldNotify(result, seen)) return { ok: false, code: "SKIPPED" };
    if (typeof NotificationCtor !== "function") return { ok: false, code: "UNSUPPORTED" };
    const kind = String(result.kind);
    const body =
      String(result.name || "")
        .trim()
        .slice(0, 80) || String(result.jobId || "").slice(0, 80);
    try {
      const n = new NotificationCtor({
        title: TITLE[kind] || "定时任务",
        body,
        silent: true,
      });
      if (typeof n?.show === "function") n.show();
      remember(notifyKey(result));
      return { ok: true, kind };
    } catch (e) {
      log("[notify] 发送失败：" + String(e?.message || e).slice(0, 120));
      return { ok: false, code: "NOTIFY_FAILED" };
    }
  }

  return { state, set, maybeNotify, shouldNotify: (r) => shouldNotify(r, seen) };
}
