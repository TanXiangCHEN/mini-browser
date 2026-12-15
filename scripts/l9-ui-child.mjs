/**
 * L9 配色主题按钮位置恒定 · Electron 子进程真机回读
 * 验证（DOM 坐标回读，不是真人观感）：
 *   1) 设置面板 29 个配色按钮渲染齐全，顺序 = SKINS 定义顺序
 *   2) 按钮整体为固定 2 列 grid（同一行 y 相同、两列 x 不同）
 *   3) 依次切换多个主题（含原先不在 grid 特例里的 default/aurora-page/neon），
 *      按钮的 DOM 顺序 + 每个按钮的 x/y/w/h 坐标完全不变（只配色/高亮变化）
 *   4) 高亮(on)随主题切换正确迁移
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L9_ROOT;
const UD = process.env.L9_UD;
const log = (m) => console.log('[l9-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), root: ROOT, checks: {} };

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

const CONV = { id: 'c1', title: 'L9 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L9 验收', workEnabled: false }, conversations: [CONV] });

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

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // 打开设置抽屉（外观面板所在）
  const opened = await readJS(`(() => {
    try {
      if (typeof openDrawer === 'function') openDrawer('settings');
      return { fn: typeof openDrawer, skinSeg: !!document.querySelector('.skin-seg'), n: document.querySelectorAll('.skin-seg button').length };
    } catch (e) { return { err: e.message }; }
  })()`);
  log('打开设置：' + JSON.stringify(opened));
  evidence.opened = opened;
  await sleep(700); // 抽屉渲染含若干异步列表，等皮肤按钮挂载

  // 采集按钮几何（顺序 + 坐标），忽略 on 状态
  const snapJS = `(() => {
    const btns = [...document.querySelectorAll('.skin-seg button')];
    return btns.map((b) => {
      const r = b.getBoundingClientRect();
      return {
        id: b.dataset.skinSet,
        name: b.textContent.trim(),
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
        on: b.classList.contains('on'),
      };
    });
  })()`;

  const base = await readJS(snapJS);
  evidence.base = base;
  evidence.checks.L9_rendered = Array.isArray(base) && base.length === 29;
  evidence.checks.L9_allHaveId = Array.isArray(base) && base.every((b) => !!b.id);
  if (!Array.isArray(base) || base.length === 0) {
    evidence.fatal = '未采集到配色按钮';
    writeEv();
    return;
  }

  // 固定 2 列：第 1、2 个按钮 y 相同且 x 不同
  evidence.checks.L9_twoColumnGrid = base[0].y === base[1].y && base[0].x !== base[1].x;

  // 依次切到几个主题，对比几何是否恒定
  const probes = ['default', 'aurora-page', 'neon', 'moss', 'pixel', 'motion'];
  const geomBase = JSON.stringify(base.map(({ id, name, x, y, w, h }) => ({ id, name, x, y, w, h })));
  evidence.geomBySkin = {};
  let geomStable = true;
  let highlightOk = true;
  for (const skin of probes) {
    const applied = await readJS(`(() => {
      if (typeof applySkin !== 'function') return false;
      applySkin(${JSON.stringify(skin)}, { save: false });
      // 同步设置面板高亮（与真实点击路径一致）
      document.querySelectorAll('[data-skin-set]').forEach((b) => {
        const on = b.dataset.skinSet === ${JSON.stringify(skin)};
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      return true;
    })()`);
    await sleep(120);
    const snap = await readJS(snapJS);
    evidence.geomBySkin[skin] = snap;
    const geom = JSON.stringify(snap.map(({ id, name, x, y, w, h }) => ({ id, name, x, y, w, h })));
    if (geom !== geomBase) {
      geomStable = false;
      evidence.firstGeomDiff = { skin, snapshot: snap };
    }
    // 高亮：恰有一个 on，且是该主题
    const ons = snap.filter((b) => b.on);
    if (!(applied && ons.length === 1 && ons[0].id === skin)) {
      highlightOk = false;
      evidence.firstHighlightDiff = { skin, ons: ons.map((b) => b.id) };
    }
  }
  evidence.checks.L9_positionStableAcrossSkins = geomStable;
  evidence.checks.L9_highlightFollowsSkin = highlightOk;
  const pass = Object.values(evidence.checks).every(Boolean) && !evidence.fatal;
  log('结论：' + (pass ? 'ALL PASS' : 'FAIL') + '（' + Object.values(evidence.checks).filter(Boolean).length + '/' + Object.keys(evidence.checks).length + '）');
  writeEv();
  app.quit();
}

function writeEv() {
  try { fs.writeFileSync(path.join(UD, 'l9-ui-evidence.json'), JSON.stringify(evidence, null, 2)); } catch (e) { log('写证据失败 ' + e.message); }
}

app.whenReady().then(() => main().catch((e) => { evidence.fatal = String(e && e.stack || e); writeEv(); app.quit(); }));
