/**
 * 粘贴地址整片拷贝 UI 验证 · 子进程
 * 加载真实 index.html / app.js / preload.cjs，注册假 IPC，模拟用户填表点击。
 */
import { BrowserWindow, app, ipcMain, session } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.env.PASTE_UI_ROOT;
const UD = process.env.PASTE_UI_UD;
const EVIDENCE = process.env.PASTE_UI_EVIDENCE;
const log = (m) => console.log('[paste-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 模拟当前标签页：一条 http 地址，供「来源页留空 → 回退当前标签页」断言
const FAKE_TAB_URL = 'https://site.test/watch/123';
const FAKE_TAB_ID = 'tab-paste-test';

app.setPath('userData', UD);

async function main() {
  // 记录 grabber:stream-save 的调用参数
  let called = null;
  ipcMain.handle('grabber:stream-save', (_e, payload) => {
    called = payload || {};
    return { ok: true, id: 999, filename: 'paste-test.mp4' };
  });

  // app.js 初始化与面板渲染会调用一批 IPC，给安全的默认返回
  const defaults = {
    'grabber:get-config': { enabled: true, picker: true, dir: UD },
    'grabber:set-enabled': { ok: true },
    'grabber:set-picker': { ok: true },
    'grabber:choose-dir': { ok: true, dir: UD },
    'grabber:reset-dir': { ok: true, dir: UD },
    'grabber:open-dir': { ok: true },
    'grabber:state': { enabled: true, picker: true, dir: UD },
    'get-state': { settings: {}, tabs: [], activeId: '' },
  };
  for (const [ch, val] of Object.entries(defaults)) {
    ipcMain.handle(ch, () => val);
  }
  // 其余通道一律回退，避免未注册 invoke 抛错打断初始化
  ipcMain.on('omnibox:ready', () => {});

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  // 让主窗口被视为 UI 自身（assertTrustedSender 语义在此子进程由假 handler 取代，
  // 这里只需保证 preload 的 omnibox API 可用）
  await win.loadFile(join(ROOT, 'index.html'));
  await sleep(1200); // 等 app.js init 完成

  // 点击工具栏 🧲 打开资源拷贝面板（若按钮不存在则直接调 openDrawer 不可行，报错）
  await win.webContents.executeJavaScript(`
    (() => {
      const b = document.getElementById('btnGrabber');
      if (b) { b.click(); return true; }
      return false;
    })()
  `);
  await sleep(600);

  // 读取面板 DOM 状态
  const dom = await win.webContents.executeJavaScript(`
    (() => {
      const media = document.getElementById('gbMediaUrl');
      const page = document.getElementById('gbPageUrl');
      const btn = document.getElementById('gbPasteCopy');
      return {
        hasMediaInput: !!media,
        hasPageInput: !!page,
        hasCopyButton: !!btn,
        pagePlaceholder: page ? (page.getAttribute('placeholder') || '') : '',
      };
    })()
  `);

  // 模拟用户：填媒体地址 + 来源页地址、点按钮
  await win.webContents.executeJavaScript(`
    (() => {
      const media = document.getElementById('gbMediaUrl');
      const page = document.getElementById('gbPageUrl');
      if (media) media.value = 'https://cdn.test/hls/pl.m3u8';
      if (page) page.value = '${FAKE_TAB_URL}';
      const btn = document.getElementById('gbPasteCopy');
      if (btn) btn.click();
    })()
  `);
  await sleep(500);

  const toastText = await win.webContents
    .executeJavaScript(
      `
    (() => {
      const t = document.getElementById('toast');
      return t ? (t.textContent || '') : '';
    })()
  `,
    )
    .catch(() => '');

  const evidence = {
    ...dom,
    called: !!called,
    url: called ? called.url : '',
    pageUrl: called ? called.pageUrl : '',
    fromPaste: called ? called.fromPaste === true : false,
    toast: String(toastText || ''),
  };
  writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2), 'utf8');
  log('证据已写入：' + EVIDENCE);
  log('DOM=' + JSON.stringify(dom));
  log('IPC=' + JSON.stringify(called));

  win.destroy();
  app.exit(0);
}

app
  .whenReady()
  .then(main)
  .catch((e) => {
    log('FATAL ' + (e && e.stack ? e.stack : String(e)));
    app.exit(1);
  });
