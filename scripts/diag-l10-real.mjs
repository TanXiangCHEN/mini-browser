/**
 * L10 真实链路诊断：加载真实 controls.mjs + 真实 BrowserWindow，
 * 直接验证 window:control / window:state 真能控制窗口（非 stub）。
 * 由 check-l10-ui.mjs 驱动，证据写到 $L10_UD/real-evidence.json。
 * 拦截 close 事件避免探针进程退出，只验证 close 命令返回 ok。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setupWindowControls } from '../electron/window/controls.mjs';

const ROOT = process.env.L10_ROOT || process.cwd();
const UD = process.env.L10_UD;
const evidence = { checks: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let done = false;
function writeEvidence() {
  try {
    fs.mkdirSync(UD, { recursive: true });
    fs.writeFileSync(path.join(UD, 'real-evidence.json'), JSON.stringify(evidence, null, 2));
  } catch (e) {
    console.error('[diag] writeEvidence failed: ' + (e && e.message));
  }
}
// 兜底：任何卡点都在 20s 内写证据并强制退出，绝不让驱动方干等到 120s 超时
const watchdog = setTimeout(() => {
  if (done) return;
  evidence.fatal = 'watchdog timeout';
  writeEvidence();
  console.error('[diag] FATAL watchdog timeout, forcing exit');
  app.exit(2);
}, 20000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200, height: 800, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  const assertTrustedSender = (event) => {
    const url = String(event?.senderFrame?.url || '');
    return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : { ok: false };
  };
  setupWindowControls({ ipcMain, assertTrustedSender, getWindow: (e) => BrowserWindow.fromWebContents(e.sender) });
  win.on('close', (e) => e.preventDefault()); // 拦截真关闭，探针进程不退出
  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await sleep(800);

  // preload Task 10 起 windowControl 在 tabs 域（legacy 为稳定别名层）。
  // 必须整体加括号再取属性，否则三元优先级会把 .windowControl 绑到 else 分支。
  const apiExpr = '(window.omnibox.tabs && window.omnibox.tabs.windowControl ? window.omnibox.tabs : (window.omnibox.legacy || window.omnibox))';
  const read = (js) => win.webContents.executeJavaScript(js);
  const invoke = (method, arg) => read(
    `(async () => { const r = await ${apiExpr}.${method}(${arg ?? ''}); return { ok: r && r.ok === true, action: r && String(r.action || ''), maximized: r && r.maximized === true, error: r && String(r.error || '') }; })()`
  );

  try {
    const rMax = await invoke('windowControl', "'maximize'");
    await sleep(250);
    evidence.checks.L10_realMaximize = rMax?.ok === true && win.isMaximized() === true;

    const rState = await invoke('windowState');
    evidence.checks.L10_realState = rState?.ok === true && rState?.maximized === true;

    const rMin = await invoke('windowControl', "'minimize'");
    await sleep(250);
    evidence.checks.L10_realMinimize = rMin?.ok === true && win.isMinimized() === true;

    const rClose = await invoke('windowControl', "'close'");
    evidence.checks.L10_realCloseCommand = rClose?.ok === true;
  } catch (err) {
    evidence.fatal = String(err?.message || err);
  }

  clearTimeout(watchdog);
  done = true;
  writeEvidence();
  for (const [k, v] of Object.entries(evidence.checks)) console.log('[diag] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  if (evidence.fatal) console.error('[diag] FATAL ' + evidence.fatal);
  // close 被拦截，app.quit() 不会真正退出；用 exit 强制结束探针进程
  app.exit(0);
}).catch((err) => {
  evidence.fatal = 'bootstrap: ' + String(err?.message || err);
  clearTimeout(watchdog);
  done = true;
  writeEvidence();
  console.error('[diag] FATAL ' + evidence.fatal);
  app.exit(3);
});
