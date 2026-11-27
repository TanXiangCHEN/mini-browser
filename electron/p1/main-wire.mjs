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
  console.log(
    `[p1] 已启用 · 保险库 ${p1.vault.getState().exists ? "已建立" : "待建立"} · 翻译 ${p1.translate.getConfig().offlineOnly ? "完全离线" : "含自建端点"}`,
  );
  const p3 = setupP3({ ipcMain, app, proc, assertTrustedSender });
  return { ...p1, p3 };
}
