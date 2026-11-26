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
import { buildExtractScript, PROBE_SCRIPT, RESTORE_SCRIPT } from "./extract.mjs";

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

  return { enter, exit, probe };
}

/** 失败原因 → 用户看得懂的一句话 */
export function humanize(reason) {
  switch (reason) {
    case "already":
      return "已经在这个页面的阅读模式里";
    case "no-content":
      return "这个页面没找到可识别的正文（可能是列表页、表单页或纯图页）";
    case "no-target":
      return "当前没有可操作的页面";
    case "target-gone":
      return "页面已关闭";
    case "exec-failed":
      return "页面脚本执行失败（可能正在加载或已崩溃）";
    default:
      return "这个页面暂时无法进入阅读模式";
  }
}
