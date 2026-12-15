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
  await sleep(1000);
  const read = (js) => win.webContents.executeJavaScript(js);

  const rMin = await read(`window.omnibox.windowControl('minimize')`);
  await sleep(300);
  evidence.checks.L10_realMinimize = rMin?.ok === true && win.isMinimized() === true;

  const rMax = await read(`window.omnibox.windowControl('maximize')`);
  await sleep(300);
  evidence.checks.L10_realMaximize = rMax?.ok === true && win.isMaximized() === true;

  const rState = await read(`window.omnibox.windowState()`);
  evidence.checks.L10_realState = rState?.ok === true && rState?.maximized === true;

  const rClose = await read(`window.omnibox.windowControl('close')`);
  evidence.checks.L10_realCloseCommand = rClose?.ok === true;

  try {
    fs.mkdirSync(UD, { recursive: true });
    fs.writeFileSync(path.join(UD, 'real-evidence.json'), JSON.stringify(evidence, null, 2));
  } catch (_) {}
  for (const [k, v] of Object.entries(evidence.checks)) console.log('[diag] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
