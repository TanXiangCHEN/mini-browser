/**
 * 阅读模式引擎：把「抽取 / 还原 / 状态」包成可注入的执行层。
 *
 * 设计上与 translate/engine.mjs 同构（那套三段式已被真机验证过）：
 *   - 引擎只管「往哪个 webContents 注入哪段脚本、拿到什么结果」；
 *   - 不做 UI、不碰 IPC 注册，便于在纯 Node 里被自检直接调用。
 *
 * 为什么把 webContents 当参数传进来而不是在引擎里持有窗口：
 * 阅读模式是**每个标签页独立**的状态，引擎若持有一个"当前页"引用，
 * 切标签后再还原就会还原到错误的页面。让调用方每次显式传入，边界更清楚。
 */
import {
  buildExtractScript,
  buildTabContextScript,
  normalizeTabContext,
  PROBE_SCRIPT,
  RESTORE_SCRIPT,
  TAB_CONTEXT_CHAR_LIMIT,
} from "./extract.mjs";

/** 页面脚本卡住时不能拖住整个对比预览，超时按该页失败处理。 */
const TAB_CONTEXT_TIMEOUT_MS = 1200;

export function createReaderEngine() {
  /**
   * 进入阅读模式。
   * @param {object} wc 目标页的 webContents（不是 UI 的那个）
   * @returns {Promise<{ok:boolean, reason?:string, title?:string, chars?:number, readMinutes?:number}>}
   */
  async function enter(wc) {
    if (!wc || typeof wc.executeJavaScript !== "function") {
      return { ok: false, reason: "no-target" };
    }
    if (wc.isDestroyed && wc.isDestroyed()) return { ok: false, reason: "target-gone" };
    try {
      const r = await wc.executeJavaScript(buildExtractScript());
      if (!r || r.ok !== true) {
        return {
          ok: false,
          reason: (r && r.reason) || "unknown",
          // 把「为什么失败」翻成人话，UI 可直接展示
          message: humanize(r && r.reason),
        };
      }
      return r;
    } catch (err) {
      // 页面可能刚崩/被导航走：不抛给上层，按可诊断结果返回
      return { ok: false, reason: "exec-failed", message: String((err && err.message) || err) };
    }
  }

  /** 退出阅读模式（还原原页面） */
  async function exit(wc) {
    if (!wc || typeof wc.executeJavaScript !== "function") {
      return { ok: false, reason: "no-target" };
    }
    if (wc.isDestroyed && wc.isDestroyed()) return { ok: false, reason: "target-gone" };
    try {
      const r = await wc.executeJavaScript(RESTORE_SCRIPT);
      return r && r.ok === true ? r : { ok: false, reason: (r && r.reason) || "unknown" };
    } catch (err) {
      return { ok: false, reason: "exec-failed", message: String((err && err.message) || err) };
    }
  }

  /** 当前是否在阅读模式（切标签/刷新后 UI 用它同步按钮） */
  async function probe(wc) {
    if (!wc || typeof wc.executeJavaScript !== "function") return { on: false };
    if (wc.isDestroyed && wc.isDestroyed()) return { on: false };
    try {
      return await wc.executeJavaScript(PROBE_SCRIPT);
    } catch {
      return { on: false };
    }
  }

  /**
   * Task 9：读取「用户已显式勾选」标签的最小正文上下文。
   * 只读、不改 DOM；URL 与 incognito 由调用方二次校验，这里再对 wc.getURL() 复核。
   */
  async function extractContext(wc, { maxChars = TAB_CONTEXT_CHAR_LIMIT, expectedUrl = "" } = {}) {
    if (!wc || typeof wc.executeJavaScript !== "function") {
      return { ok: false, reason: "no-target", message: humanize("no-target") };
    }
    if (wc.isDestroyed && wc.isDestroyed()) {
      return { ok: false, reason: "target-gone", message: humanize("target-gone") };
    }
    let actualUrl = "";
    try {
      actualUrl = String(wc.getURL?.() || "");
    } catch {
      return { ok: false, reason: "target-gone", message: humanize("target-gone") };
    }
    if (!actualUrl || actualUrl === "about:blank") {
      return { ok: false, reason: "blank", message: humanize("blank") };
    }
    if (expectedUrl && actualUrl !== String(expectedUrl)) {
      return { ok: false, reason: "url-mismatch", message: humanize("url-mismatch") };
    }
    try {
      const script = buildTabContextScript(maxChars);
      let timer = null;
      const result = await Promise.race([
        wc.executeJavaScript(script),
        new Promise((resolve) => {
          timer = setTimeout(
            () => resolve({ ok: false, reason: "timeout" }),
            TAB_CONTEXT_TIMEOUT_MS,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      const normalized = normalizeTabContext(result, { maxChars });
      if (!normalized.ok) normalized.message = humanize(normalized.reason);
      return normalized;
    } catch (err) {
      return {
        ok: false,
        reason: "exec-failed",
        message: humanize("exec-failed", String((err && err.message) || err)),
      };
    }
  }

  return { enter, exit, probe, extractContext };
}

/** 失败原因 → 用户看得懂的一句话 */
export function humanize(reason, detail = "") {
  switch (reason) {
    case "already":
      return "已经在这个页面的阅读模式里";
    case "no-content":
      return "这个页面没找到可识别的正文（可能是列表页、表单页或纯图页）";
    case "no-target":
      return "当前没有可操作的页面";
    case "target-gone":
      return "页面已关闭";
    case "blank":
      return "这个标签还没有真实页面";
    case "url-mismatch":
      return "页面已跳转，未读取正文";
    case "timeout":
      return "读取正文超时，请重试该页";
    case "incognito":
      return "无痕标签默认不进入 AI 上下文";
    case "exec-failed":
      return (
        "页面脚本执行失败（可能正在加载或已崩溃）" + (detail ? "：" + detail.slice(0, 120) : "")
      );
    default:
      return "这个页面暂时无法读取正文";
  }
}
