/**
 * L10 自绘窗口控制三键 · Electron 子进程真机回读
 * 验证（DOM / computed-style / IPC 回读，不是真人观感）：
 *   1) 三键 DOM 齐全：最小化 / 最大化 / 关闭，关闭键为 X 图标
 *   2) 关闭键 hover 规则走 --danger 危险色；三键 no-drag
 *   3) 点击三键各自发出正确的 window:control action（IPC stub 记录）
 *   4) 键盘可达：三个都是原生 button 且可聚焦
 *   5) 最大化图标切换：windowState=maximized 时加 is-max，还原图标显示
 *   6) 关闭动作走 window.close，不绕过主进程清理（stub 只记录，不真关）
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L10_ROOT;
const UD = process.env.L10_UD;
const log = (m) => console.log('[l10-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), root: ROOT, checks: {}, actions: [] };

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

const CONV = { id: 'c1', title: 'L10 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L10 验收', workEnabled: false }, conversations: [CONV] });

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
  // L10 stub：记录窗口控制动作，不执行真实最小化/关闭（避免探针窗口被关掉）
  registerUiHandler('window:control', (_event, action) => {
    evidence.actions.push(action);
    return { ok: true, action };
  });
  let maximized = true; // 初始设为最大化，验证图标同步
  registerUiHandler('window:state', () => ({ ok: true, maximized }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(700);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // ---- 1) 三键 DOM 齐全 + 关闭键 X 图标 ----
  const dom = await readJS(`(() => {
    const ids = ['winMin','winMax','winClose'];
    const btns = ids.map((id) => document.getElementById(id));
    const closePaths = btns[2] ? Array.from(btns[2].querySelectorAll('path')).map((p) => p.getAttribute('d')||'') : [];
    return {
      all: btns.every(Boolean),
      tags: btns.map((b) => b && b.tagName),
      closeIsX: closePaths.some((d) => d.includes('M3.5 3.5')) && closePaths.some((d) => d.includes('M12.5 3.5')),
      minSvg: !!(btns[0] && btns[0].querySelector('svg path')),
      maxSvg: !!(btns[1] && btns[1].querySelector('svg rect')),
      noDrag: btns.map((b) => b ? getComputedStyle(b).webkitAppRegion : ''),
    };
  })()`);
  evidence.dom = dom;
  evidence.checks.L10_threeButtons = dom.all === true;
  evidence.checks.L10_nativeButtons = Array.isArray(dom.tags) && dom.tags.every((t) => t === 'BUTTON');
  evidence.checks.L10_closeIsX = dom.closeIsX === true;
  evidence.checks.L10_minMaxIcons = dom.minSvg === true && dom.maxSvg === true;
  evidence.checks.L10_noDrag = Array.isArray(dom.noDrag) && dom.noDrag.every((v) => v === 'no-drag');

  // ---- 2) 关闭键 hover 规则走 --danger（读 CSSOM 规则，非真人观感）----
  const hover = await readJS(`(() => {
    let bg = '';
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch (e) { continue; }
      for (const r of rules) {
        if (r.selectorText && r.selectorText.includes('.win-ctl--close:hover')) {
          bg = r.style.background || r.style.backgroundColor || '';
        }
      }
    }
    return { bg };
  })()`);
  evidence.hover = hover;
  evidence.checks.L10_closeHoverDanger = String(hover.bg || '').includes('var(--danger)');

  // ---- 3) 点击三键各自发正确 action ----
  for (const id of ['winMin', 'winMax', 'winClose']) {
    await readJS(`document.getElementById('${id}').click()`);
    await sleep(60);
  }
  evidence.actions = evidence.actions.slice(-3);
  evidence.checks.L10_ipcActions = JSON.stringify(evidence.actions) === JSON.stringify(['minimize', 'maximize', 'close']);

  // ---- 4) 键盘可达：原生 button 可聚焦 ----
  const focus = await readJS(`(() => {
    const b = document.getElementById('winClose');
    if (!b) return { ok:false };
    b.focus();
    return { ok: document.activeElement === b, tabIndex: b.tabIndex };
  })()`);
  evidence.focus = focus;
  evidence.checks.L10_keyboardFocus = focus.ok === true && focus.tabIndex >= 0;

  // ---- 5) 最大化图标切换：windowState=maximized → is-max + 还原图标显示 ----
  await sleep(200);
  const icon = await readJS(`(() => {
    const b = document.getElementById('winMax');
    const restore = b && b.querySelector('.wc-restore');
    const rect = b && b.querySelector('.wc-rect-max');
    return {
      isMax: !!(b && b.classList.contains('is-max')),
      title: b ? b.title : '',
      restoreDisplay: restore ? getComputedStyle(restore).display : '',
      rectDisplay: rect ? getComputedStyle(rect).display : '',
      // 还原图标须为完整双框（两段闭合子路径），不能是残缺折角。
      // 旧 path 'M5 6V4.5h6.5V11H10' 只有一段且无闭合 → 画成「⌐」，真机显示缺失。
      restorePath: restore ? (restore.getAttribute('d') || '') : '',
      restoreClosedBoxes: (() => {
        const d = restore ? (restore.getAttribute('d') || '') : '';
        return (d.match(/z/gi) || []).length >= 2 &&
          (d.match(/M/g) || []).length >= 2 &&
          !/M5 6V4\.5h6\.5V11H10/.test(d);
      })(),
    };
  })()`);
  evidence.icon = icon;
  evidence.checks.L10_maxIconSync = icon.isMax === true && icon.title === '还原' && icon.restoreDisplay === 'block' && icon.rectDisplay === 'none';
  evidence.checks.L10_restoreIconGeometry = icon.restoreClosedBoxes === true;

  // 截图佐证（可选）
  try {
    fs.mkdirSync(UD, { recursive: true });
    const shot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(UD, 'l10-window.png'), shot.toPNG());
  } catch (e) { log('截图跳过：' + e.message); }

  fs.writeFileSync(path.join(UD, 'l10-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('证据已写：' + path.join(UD, 'l10-ui-evidence.json'));
  await win.close();
  app.quit();
}

app.whenReady().then(() => main().catch((e) => {
  evidence.fatal = String(e && e.stack || e);
  try { fs.writeFileSync(path.join(UD, 'l10-ui-evidence.json'), JSON.stringify(evidence, null, 2)); } catch (_) {}
  log('FATAL ' + e.message);
  setTimeout(() => app.quit(), 200);
}));
