/**
 * 安装版配色观感截图 · Electron 子进程
 * 复用 check-k-ui 的 IPC mock，加载真实安装版 index.html + app.css，
 * 分别截深色 / 浅色首屏。show:true 让 capturePage 取到完整合成帧。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.K_ROOT;
const OUT = process.env.K_OUT;
const log = (m) => console.log('[k-shot] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (event) => {
  const url = String(event?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const registerUiHandler = (name, fn) => {
  ipcMain.handle(name, (event, ...args) =>
    assertTrustedSender(event).ok ? fn(event, ...args) : deny,
  );
};

const CONV = { id: 'c1', title: 'K 观感', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'K 观感', workEnabled: false }, conversations: [CONV] });

async function main() {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list']) {
    registerUiHandler(name, () => ({ ok: true, connections: [], items: [] }));
  }
  registerUiHandler('aichat:state', state);
  registerUiHandler('aichat:conv-list', state);
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:conv-group', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  registerUiHandler('aichat:group-create', () => ({ ok: true }));
  registerUiHandler('aichat:group-action', () => ({ ok: true }));
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(1200);

  const theme = () => win.webContents.executeJavaScript('document.documentElement.getAttribute("data-theme")');
  const snap = async (name) => {
    const t = await theme();
    // Electron 无头/无沙箱下 capturePage 偶发 UnknownVizError（见 electron/README.md 已知限制），重试
    let img = null;
    for (let i = 0; i < 6; i++) {
      try { img = await win.webContents.capturePage(); break; }
      catch (e) { log('capturePage 第 ' + (i + 1) + ' 次失败：' + e.message + '，重试'); await sleep(500); }
    }
    if (!img) throw new Error('capturePage 连续 6 次失败（UnknownVizError）');
    const p = path.join(OUT, name + '.png');
    fs.writeFileSync(p, img.toPNG());
    const thumb = img.resize({ width: 1100 });
    fs.writeFileSync(path.join(OUT, name + '-thumb.png'), thumb.toPNG());
    log('截图 ' + p + ' 主题=' + t + ' 尺寸=' + img.getSize().width + 'x' + img.getSize().height);
  };

  await snap('colors-dark');
  // 必须走 setTheme() 而非直接设 data-theme：起始页视觉层（liquid-start）从内部状态读主题重绘，
  // 只改属性会被它改回深色。setTheme 同步 state.settings.theme + 通知主进程。
  await win.webContents.executeJavaScript('(() => { try { setTheme("light"); } catch (e) { document.documentElement.setAttribute("data-theme","light"); } return true; })()');
  await sleep(900);
  await snap('colors-light');

  log('完成');
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => { console.error('[k-shot] 失败：' + (e?.stack || e)); app.quit(); process.exitCode = 1; });
});
