/**
 * 自绘窗口控制按钮（最小化 / 最大化还原 / 关闭）的主进程域模块。
 *
 * 为什么单独成模块：main.mjs 受行数棘轮约束（上限 6157），窗口控制的
 * IPC 与窗口状态判定全部放这里，main.mjs 只留 import + 一行 setup 调用。
 *
 * 红线：
 * - 所有 IPC 经 assertTrustedSender（白名单渲染层），不信任普通网页；
 * - 通过注入的 getWindow(event) 按 webContents 定位窗口，多窗口互不串台；
 * - close 走 BrowserWindow.close()，沿用主进程既有的 before-quit 清理链路，
 *   不绕过隐私 flush / agent.stop；
 * - 只做「发命令」，不读取页面内容，local-first 零联网。
 */

const DENY = { ok: false, error: "untrusted sender" };
const NOWIN = { ok: false, error: "window not found" };

/** 合法动作白名单：渲染层传任意字符串一律拒绝，不拼进任何 API。 */
const ACTIONS = new Set(["minimize", "maximize", "close"]);

/**
 * @param {object} deps
 * @param {import('electron').ipcMain} deps.ipcMain
 * @param {(event:any)=>{ok:boolean}} deps.assertTrustedSender
 * @param {(event:any)=>import('electron').BrowserWindow|null} deps.getWindow 由 sender 定位窗口
 * @returns {{ isMaximized:(win:any)=>boolean }}
 */
export function setupWindowControls({ ipcMain, assertTrustedSender, getWindow }) {
  const winOf = (event) => {
    try {
      const w = getWindow(event);
      return w && !w.isDestroyed() ? w : null;
    } catch {
      return null;
    }
  };

  ipcMain.handle("window:control", (event, action) => {
    if (!assertTrustedSender || !assertTrustedSender(event).ok) return DENY;
    if (!ACTIONS.has(action)) return { ok: false, error: "invalid action" };
    const win = winOf(event);
    if (!win) return NOWIN;
    try {
      if (action === "minimize") {
        if (win.isMinimized()) win.restore();
        else win.minimize();
      } else if (action === "maximize") {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
      } else if (action === "close") {
        win.close();
      }
      return { ok: true, action };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  /** 渲染层查询当前窗口是否最大化（用于最大化/还原图标切换，进入页面时同步一次）。 */
  ipcMain.handle("window:state", (event) => {
    if (!assertTrustedSender || !assertTrustedSender(event).ok) return DENY;
    const win = winOf(event);
    if (!win) return NOWIN;
    return { ok: true, maximized: win.isMaximized() };
  });

  return {
    isMaximized: (win) => !!win?.isMaximized?.(),
  };
}
