/**
 * L7 产物预览浮层 · Electron 子进程真机回读
 * 验证（DOM / pointer 事件后的状态回读，不是真人观感）：
 *   1) 点预览 → #aiPreviewRoot 打开，#aiArtifactPreview 被搬进浮层 body，富文本渲染复用 L6
 *   2) 拖拽标题栏 → win.style.left/top 改变，松手后 localStorage 记忆
 *   3) 拖拽右下角缩放 → win.style.width/height 改变并记忆
 *   4) 重开浮层 → 沿用记忆的位置尺寸
 *   5) 关闭（Esc / 遮罩 / 按钮）→ 浮层隐藏，预览节点归位结果区
 *   6) 越界帧（负坐标 + 超大尺寸）→ 打开时钳制进视口
 *   7) 复位按钮 → 回到默认居中帧
 * 注：html 真实生成由 check-aichat 纯函数断言验证；这里 stub preview 载荷，只验浮层壳行为。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L7_ROOT;
const UD = process.env.L7_UD;
const log = (m) => console.log('[l7-ui] ' + m);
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

const CONV = { id: 'c1', title: 'L7 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L7 验收', workEnabled: false }, conversations: [CONV] });
const ART = { id: 'af-l7-1', title: '浮层预览稿.md', kind: 'report', source: 'doc_save', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save' }] };
const RICH_HTML = '<h1>浮层预览稿</h1><p>这是<strong>富文本</strong>。</p><table><thead><tr><th>项</th><th>值</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>';

const frameOf = (win) => ({
  x: parseInt(win.style.left, 10),
  y: parseInt(win.style.top, 10),
  w: parseInt(win.style.width, 10),
  h: parseInt(win.style.height, 10),
});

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
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [ART] }));
  registerUiHandler('aichat:artifact-preview', () => ({
    ok: true, title: '浮层预览稿.md', content: '正文', full: '正文', fullLength: 2,
    html: RICH_HTML, truncated: false,
  }));
  registerUiHandler('aichat:artifact-open', () => ({ ok: true, name: 'probe.md', path: 'D:\\probe.md' }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // 清空记忆，从默认帧开始
  await readJS("localStorage.removeItem('mini-browser.ai-preview-frame.v1')");
  const opened = await readJS("(() => { try { openAiChat(); return !!document.querySelector('#aiPreviewRoot'); } catch (e) { return 'ERR:' + e.message; } })()");
  evidence.checks.previewRootMounted = opened === true;
  await sleep(200);

  // ---------- L7-1：预览 → 浮层打开 + 节点搬运 + 富文本复用 ----------
  await readJS("(() => { if (typeof revealExportedDocument === 'function') void revealExportedDocument('af-l7-1'); })()");
  await sleep(900);
  const openState = await readJS(`(() => {
    const root = document.querySelector('#aiPreviewRoot');
    const pane = document.querySelector('#aiArtifactPreview');
    const body = document.querySelector('#aiPreviewBody');
    const w = document.querySelector('#aiPreviewWin');
    return {
      rootOpen: root && !root.hidden,
      paneInBody: !!(pane && body && pane.parentElement === body),
      hasRichDoc: !!pane?.querySelector('.ai-rich__doc h1'),
      title: document.querySelector('#aiPreviewTitle')?.textContent || '',
      frame: w ? { x: parseInt(w.style.left,10), y: parseInt(w.style.top,10), w: parseInt(w.style.width,10), h: parseInt(w.style.height,10) } : null,
      vw: window.innerWidth, vh: window.innerHeight,
    };
  })()`);
  evidence.openState = openState;
  evidence.checks.L7_floatOpened = openState.rootOpen === true;
  evidence.checks.L7_paneMovedIntoFloat = openState.paneInBody === true;
  evidence.checks.L7_richReused = openState.hasRichDoc === true;
  evidence.checks.L7_titleSynced = openState.title.includes('浮层预览稿');
  const f0 = openState.frame || { x: -1, y: -1, w: 0, h: 0 };
  evidence.checks.L7_defaultCentered =
    f0.x >= 0 && f0.y >= 0 && f0.w >= 360 && f0.h >= 260 &&
    Math.abs(f0.x - (openState.vw - f0.w) / 2) < 2 &&
    Math.abs(f0.y - (openState.vh - f0.h) / 2) < 2;
  log('打开态：' + JSON.stringify(openState));

  // ---------- L7-2：拖拽标题栏 → 位置改变 + 松手落盘 ----------
  const dragJS = `(() => {
    const bar = document.querySelector('#aiPreviewBar');
    const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y });
    bar.dispatchEvent(mk('pointerdown', 400, 100));
    bar.dispatchEvent(mk('pointermove', 470, 150));
    bar.dispatchEvent(mk('pointerup', 470, 150));
    const w = document.querySelector('#aiPreviewWin');
    return {
      frame: { x: parseInt(w.style.left,10), y: parseInt(w.style.top,10) },
      saved: JSON.parse(localStorage.getItem('mini-browser.ai-preview-frame.v1') || 'null'),
    };
  })()`;
  const dragged = await readJS(dragJS);
  evidence.dragged = dragged;
  // 期望值须计入钳制：窗口未最大化（1238×743）时默认帧 1120×663 活动空间有限
  const expX = Math.min(f0.x + 70, openState.vw - f0.w);
  const expY = Math.min(f0.y + 50, openState.vh - f0.h);
  evidence.checks.L7_dragMoved = dragged.frame.x === expX && dragged.frame.y === expY;
  evidence.checks.L7_dragPersisted = !!dragged.saved && dragged.saved.x === dragged.frame.x && dragged.saved.y === dragged.frame.y;
  log('拖拽：' + JSON.stringify(dragged));

  // ---------- L7-3：右下角缩放 → 尺寸改变 + 记忆 ----------
  const resized = await readJS(`(() => {
    const h = document.querySelector('#aiPreviewResize');
    const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, clientX: x, clientY: y });
    h.dispatchEvent(mk('pointerdown', 900, 700));
    h.dispatchEvent(mk('pointermove', 960, 760));
    h.dispatchEvent(mk('pointerup', 960, 760));
    const w = document.querySelector('#aiPreviewWin');
    return {
      frame: { w: parseInt(w.style.width,10), h: parseInt(w.style.height,10) },
      saved: JSON.parse(localStorage.getItem('mini-browser.ai-preview-frame.v1') || 'null'),
    };
  })()`);
  evidence.resized = resized;
  evidence.checks.L7_resizeChanged = resized.frame.w === dragged.saved.w + 60 && resized.frame.h === dragged.saved.h + 60;
  evidence.checks.L7_resizePersisted = !!resized.saved && resized.saved.w === resized.frame.w;
  log('缩放：' + JSON.stringify(resized));

  // ---------- L7-4：Esc 关闭 → 浮层隐藏 + 节点归位 ----------
  await readJS("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await sleep(200);
  const closed = await readJS(`(() => {
    const root = document.querySelector('#aiPreviewRoot');
    const pane = document.querySelector('#aiArtifactPreview');
    return {
      rootHidden: root.hidden,
      paneBackInPanel: !!(pane && pane.parentElement && pane.parentElement.id !== 'aiPreviewBody'),
      paneHidden: pane ? pane.hidden : null,
    };
  })()`);
  evidence.closed = closed;
  evidence.checks.L7_escClosed = closed.rootHidden === true;
  evidence.checks.L7_paneReturned = closed.paneBackInPanel === true && closed.paneHidden === true;
  log('关闭：' + JSON.stringify(closed));

  // ---------- L7-5：重开 → 沿用记忆帧 ----------
  await readJS("(() => { if (typeof revealExportedDocument === 'function') void revealExportedDocument('af-l7-1'); })()");
  await sleep(900);
  const reopened = await readJS(`(() => {
    const w = document.querySelector('#aiPreviewWin');
    return { x: parseInt(w.style.left,10), y: parseInt(w.style.top,10), w: parseInt(w.style.width,10), h: parseInt(w.style.height,10) };
  })()`);
  evidence.reopened = reopened;
  evidence.checks.L7_memoryRestored =
    reopened.x === resized.saved.x && reopened.y === resized.saved.y &&
    reopened.w === resized.saved.w && reopened.h === resized.saved.h;
  log('重开：' + JSON.stringify(reopened));

  // ---------- L7-6：越界帧 → 打开时钳制进视口 ----------
  await readJS("localStorage.setItem('mini-browser.ai-preview-frame.v1', JSON.stringify({ x: -999, y: -999, w: 99999, h: 99999 }))");
  await readJS("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await sleep(150);
  await readJS("(() => { if (typeof revealExportedDocument === 'function') void revealExportedDocument('af-l7-1'); })()");
  await sleep(900);
  const clamped = await readJS(`(() => {
    const w = document.querySelector('#aiPreviewWin');
    return {
      x: parseInt(w.style.left,10), y: parseInt(w.style.top,10),
      w: parseInt(w.style.width,10), h: parseInt(w.style.height,10),
      vw: window.innerWidth, vh: window.innerHeight,
    };
  })()`);
  evidence.clamped = clamped;
  evidence.checks.L7_clampInViewport =
    clamped.x >= 0 && clamped.y >= 0 &&
    clamped.x + clamped.w <= clamped.vw && clamped.y + clamped.h <= clamped.vh;
  log('钳制：' + JSON.stringify(clamped));

  // ---------- L7-7：复位按钮 → 默认居中帧 ----------
  await readJS("document.querySelector('#aiPreviewReset').click()");
  await sleep(150);
  const reset = await readJS(`(() => {
    const w = document.querySelector('#aiPreviewWin');
    return {
      x: parseInt(w.style.left,10), y: parseInt(w.style.top,10),
      w: parseInt(w.style.width,10), h: parseInt(w.style.height,10),
      vw: window.innerWidth, vh: window.innerHeight,
    };
  })()`);
  evidence.reset = reset;
  evidence.checks.L7_resetCentered =
    Math.abs(reset.x - (reset.vw - reset.w) / 2) < 2 &&
    Math.abs(reset.y - (reset.vh - reset.h) / 2) < 2 && reset.w === 1120;
  log('复位：' + JSON.stringify(reset));

  fs.writeFileSync(path.join(UD, 'l7-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[l7-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'l7-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
