/**
 * P1 + P3 主进程接线：把重复的可变状态 getter 收在模块内，
 * main.mjs 只保留一次调用（同时守住 6,400 行的拆分契约）。
 */
import { registerP1 } from "./register.mjs";
import { setupP3 } from "../p3/main-wire.mjs";

export function registerProductivity({
  ipcMain,
  dialog,
  app,
  proc = process,
  getWin,
  getActiveWc,
  sendToUI,
  userData = app?.getPath("userData"),
  getReputation = () => null,
  openPdfPreview = null,
  writeFile = null,
  assertTrustedSender = null,
} = {}) {
  const p1 = registerP1({
    ipcMain,
    dialog,
    getWin,
    getActiveWc,
    sendToUI,
    userData,
    getReputation,
    openPdfPreview,
    writeFile,
    assertTrustedSender,
  });
  /**
   * P2 图片属性提示开关：内容视图 document_start 用 sendSync 同步取，纯内存读、无 IO。
   * 默认开（纯本地 DOM 属性注入、不外发数据）；OMNIBOX_IMAGE_HINTS=0 一键回退。
   */
  ipcMain?.on?.("image:hints-payload", (event) => {
    event.returnValue = { enabled: proc.env?.OMNIBOX_IMAGE_HINTS !== "0" };
  });
  /**
   * 自动填充只绑网页内容视图：UI 窗口、devtools、file:// 页一律不注入。
   * 用 app 事件接线，main.mjs 零改动，不消耗主进程行数预算。
   */
  app?.on?.("web-contents-created", (_event, wc) => {
    try {
      if (wc === getWin?.()?.webContents || wc.isDevToolsWebContents?.()) return;
    } catch {
      return;
    }
    const tryFill = () => {
      try {
        if (wc.isDestroyed?.()) return;
        const url = String(wc.getURL?.() || "");
        if (!/^https?:\/\//i.test(url)) return;
        void p1.autofill.autoFill({ wc, url });
      } catch {
        /* 页面已关闭或脚本被 CSP 拒绝时静默跳过 */
      }
    };
    wc.on("did-finish-load", tryFill);
    wc.on("did-navigate", () => {
      try {
        p1.autofill.forgetTab(wc.id);
      } catch {
        /* 忽略 */
      }
    });
    wc.on("did-navigate-in-page", (_e, _url, isMainFrame) => {
      if (isMainFrame) tryFill();
    });
  });
  console.log(
    `[p1] 已启用 · 保险库 ${p1.vault.getState().exists ? "已建立" : "待建立"} · 翻译 ${p1.translate.getConfig().offlineOnly ? "完全离线" : "含自建端点"}`,
  );
  const p3 = setupP3({ ipcMain, app, proc, assertTrustedSender });
  return { ...p1, p3 };
}
