/**
 * GS2 逐字字形描边截图 · Electron 子进程
 * 两张证据：
 *   1) char-glyph-flight.png：逐字输入后定格在飞入中途（~55%），能看到微粒从外框飞向文字；
 *   2) char-glyph-attached.png：飞入完成后微粒聚在字形笔画上、呼吸附着态。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.GS_ROOT;
const OUT = path.join(ROOT, 'release', 'search-guide-evidence');
const log = (m) => console.log('[shot-char-glyph] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (e) => {
  const url = String(e?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const reg = (name, fn) => ipcMain.handle(name, (e, ...a) => assertTrustedSender(e).ok ? fn(e, ...a) : deny);

const CONV = { id: 'c1', title: 'GS2', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'GS2', workEnabled: false }, conversations: [CONV] });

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
  reg('aichat:conv-group', () => []);
  reg('aichat:group-list', () => []);

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript('try { localStorage.setItem("mini-browser.start-view.v1", "browse"); } catch (e) {}');
  await win.webContents.reload();
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  win.show();
  win.focus();
  await sleep(900);
  const js = (code) => win.webContents.executeJavaScript(code);

  // 滚到搜索框入视口，聚焦，逐字输入「AI」；随即把飞入动画定格在中途
  const pinned = await js(`(() => {
    const inp = document.getElementById('startInput');
    if (!inp) return { ok: false };
    inp.scrollIntoView({ block: 'center' });
    inp.value = '';
    if (typeof window.gs2ClearAll === 'function') window.gs2ClearAll();
    inp.focus();
    const type = (ch) => { inp.value += ch; inp.dispatchEvent(new Event('input', { bubbles: true })); };
    type('A'); type('I');
    // focus 会触发 GS1 的两段引导粒子（停在外框一圈），会淹没 GS2 描边；截图前清掉 GS1 节点。
    document.querySelectorAll('.lb-guide-spark, .lb-guide-trail').forEach((n) => n.remove());
    delete document.querySelector('.lb__search')?.dataset.guideHit;
    const sparks = [...document.querySelectorAll('.lb-char-spark')];
    const trails = [...document.querySelectorAll('.lb-char-trail')];
    for (const s of sparks) for (const a of (s.getAnimations ? s.getAnimations() : [])) {
      try { if (a.animationName === 'lb-char-fly') { a.pause(); a.currentTime = 520; } } catch (e) {}
    }
    for (const t of trails) for (const a of (t.getAnimations ? t.getAnimations() : [])) {
      try { a.pause(); a.currentTime = 440; } catch (e) {}
    }
    const st = document.createElement('style'); st.id = 'gs2-freeze';
    st.textContent = '*{animation-play-state:paused!important}';
    document.head.appendChild(st);
    return { ok: true, sparks: sparks.length, trails: trails.length, value: inp.value };
  })()`);
  log('定格飞行：' + JSON.stringify(pinned));
  await sleep(150);
  let img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'char-glyph-flight.png'), img.toPNG());

  // 附着态：解冻，让动画跑完并停在字形上
  await js(`(() => { document.getElementById('gs2-freeze')?.remove();
    const inp = document.getElementById('startInput');
    if (inp) { for (const s of document.querySelectorAll('.lb-char-spark')) {
      const cs = getComputedStyle(s);
      // 保持末帧：动画 both 已停在 100%，无需额外处理
    } }
    return true; })()`);
  await sleep(1300);
  img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'char-glyph-attached.png'), img.toPNG());
  log('截图完成：char-glyph-flight.png / char-glyph-attached.png');
  app.quit();
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[shot-char-glyph] 失败：' + (e?.stack || e));
  app.quit();
}));
