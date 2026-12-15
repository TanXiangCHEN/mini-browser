/**
 * GS1 粒子引导动效截图 · Electron 子进程
 * 两张证据：
 *   1) guide-flight.png：点「开始浏览」后把光点动画定格在飞行中途（~55%），
 *      能看到光点脱离粒子画布、越过功能区实底、飞向搜索框；
 *   2) guide-settled.png：动效落定后（搜索框聚焦、粒子偏移回弹）的正常画面。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.GS_ROOT;
const UD = process.env.GS_UD;
const OUT = path.join(ROOT, 'release', 'search-guide-evidence');
const log = (m) => console.log('[shot-search-guide] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (e) => {
  const url = String(e?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const reg = (name, fn) => ipcMain.handle(name, (e, ...a) => assertTrustedSender(e).ok ? fn(e, ...a) : deny);

const CONV = { id: 'c1', title: 'GS1', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'GS1', workEnabled: false }, conversations: [CONV] });

async function main() {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list',
    'grabber:get-config', 'privacy:get', 'zoom:get', 'agent:state', 'suggest:status', 'crash:status',
    'flags:status', 'app:meta', 'roundtable:state', 'desktop:state', 'perf:enabled', 'aichat:workspace-info',
    'aichat:artifact-list', 'aichat:process-list', 'aichat:search', 'private-bm:state', 'bm:state',
    'vault:get', 'account:status', 'private-bm:list']) {
    if (!ipcMain.listenerCount(name)) reg(name, () => ({ ok: true, connections: [], items: [], turns: [] }));
  }
  reg('aichat:state', state);
  reg('aichat:conv-list', state);
  reg('aichat:conv-history', () => ({ ok: true, turns: [], convId: 'c1' }));
  reg('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  reg('aichat:conv-read', () => ({ ok: true }));
  reg('aichat:conv-pin', () => ({ ok: true }));
  reg('aichat:conv-group', () => ({ ok: true }));
  reg('aichat:group-list', () => []);

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript('try { localStorage.setItem("mini-browser.start-view.v1", "browse"); } catch (e) {}');
  await win.webContents.reload();
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(1000);
  const js = (code) => win.webContents.executeJavaScript(code);

  // 深色主题（截图里流光最清楚）
  await js(`(() => { try { setTheme('dark'); } catch (e) { document.documentElement.setAttribute('data-theme','dark'); } return true; })()`);
  await sleep(500);

  // GS1c 真实场景：先把搜索框滚入视口并打入文字，再 focus 输入框触发（点搜索框准备输入）。
  await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return false;
    inp.scrollIntoView({ block: 'center', behavior: 'instant' });
    inp.value = '世界级 UI';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);

  // 图1：触发后把阶段①微粒定格在飞行中途（每条按自身 delay 错峰，形成波次）
  const pinned = await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return { ok: false };
    inp.focus(); // 真实点搜索框触发 GS1c
    const sparks = [...document.querySelectorAll('.lb-guide-spark')];
    for (const s of sparks) {
      for (const a of (s.getAnimations ? s.getAnimations() : [])) {
        try { a.pause(); a.currentTime = 760; } catch (e) {}
      }
    }
    // B 组拖影定格在落后 95ms 处，呈现尾迹
    for (const t of document.querySelectorAll('.lb-guide-trail')) {
      for (const a of (t.getAnimations ? t.getAnimations() : [])) {
        try { a.pause(); a.currentTime = 665; } catch (e) {}
      }
    }
    const st = document.createElement('style');
    st.id = 'gs-freeze';
    st.textContent = '*{animation-play-state:paused!important}';
    document.head.appendChild(st);
    return { ok: true, sparks: sparks.length };
  })()`);
  log('阶段①定格：' + JSON.stringify(pinned));
  await sleep(150);
  let img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'guide-flight.png'), img.toPNG());

  // 图2：解冻让阶段①跑完 → 阶段②切 path → 定格在飞向文字中途（需真实等待 setTimeout(1830)）
  await js(`(() => { document.getElementById('gs-freeze')?.remove(); return true; })()`);
  await sleep(2060); // 1830 切换 + ~230ms 进入阶段②
  const pinned2 = await js(`(() => {
    const sparks = [...document.querySelectorAll('.lb-guide-spark')];
    for (const s of sparks) {
      for (const a of (s.getAnimations ? s.getAnimations() : [])) {
        try { a.pause(); a.currentTime = 260; } catch (e) {}
      }
    }
    for (const t of document.querySelectorAll('.lb-guide-trail')) {
      for (const a of (t.getAnimations ? t.getAnimations() : [])) {
        try { a.pause(); a.currentTime = 165; } catch (e) {}
      }
    }
    const st = document.createElement('style');
    st.id = 'gs-freeze2';
    st.textContent = '*{animation-play-state:paused!important}';
    document.head.appendChild(st);
    return { sparks: sparks.length, text: sparks[0]?.classList.contains('lb-guide-text') };
  })()`);
  log('阶段②定格：' + JSON.stringify(pinned2));
  await sleep(150);
  img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'guide-to-text.png'), img.toPNG());

  // 图3：落定图
  await js(`(() => { document.getElementById('gs-freeze2')?.remove();
    const st = document.createElement('style'); st.id='gs-settle';
    st.textContent='#lbCanvas{visibility:visible!important} *{animation:none!important;transition:none!important}';
    document.head.appendChild(st); return true; })()`);
  await sleep(1400);
  img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'guide-settled.png'), img.toPNG());
  log('截图完成：guide-flight.png / guide-to-text.png / guide-settled.png');
  app.quit();
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[shot-search-guide] 失败：' + (e?.stack || e));
  app.quit();
}));
