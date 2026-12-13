/**
 * L8 浮层态「产物与变更」面板 · Electron 子进程真机回读
 * 验证（DOM / pointer 事件后的状态回读，不是真人观感）：
 *   1) 点 ▤ → 产物面板打开（浮层态 data-dock=off），头部有 × 按钮
 *   2) 拖头部 → panel.style.left/top 改变，松手后 localStorage 记忆
 *   3) 头部 × 关闭 → 面板 hidden，toggle 复位
 *   4) 重开 → 沿用记忆位置
 *   5) 越界帧（负坐标）→ 打开时钳制进视口
 *   6) 双击头部 → 清记忆，回到 CSS 默认锚定（left/top 清空）
 *   7) 停靠态（data-dock=on）→ 拖头部不改变位置（不启用拖动）
 * 注：探针用 stub 产物载荷，只验面板壳拖动/关闭行为。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L8_ROOT;
const UD = process.env.L8_UD;
const log = (m) => console.log('[l8-ui] ' + m);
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

const CONV = { id: 'c1', title: 'L8 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L8 验收', workEnabled: false }, conversations: [CONV] });
const ART = { id: 'af-l8-1', title: '产物面板稿.md', kind: 'report', source: 'doc_save', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save' }] };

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
    ok: true, title: '产物面板稿.md', content: '正文', full: '正文', fullLength: 2,
    html: '<h1>产物面板稿</h1>', truncated: false,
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

  // 清记忆 + 强制浮层态（非全屏窗口默认 data-dock=off），打开 AI
  await readJS("localStorage.removeItem('mini-browser.ai-artifact-float.v1')");
  const opened = await readJS("(() => { try { openAiChat(); return !!document.querySelector('#aiArtifactPanel'); } catch (e) { return 'ERR:' + e.message; } })()");
  evidence.checks.panelMounted = opened === true;
  await sleep(200);

  // 记录 dock 态，确认是浮层
  const dockState = await readJS(`(() => ({ dock: document.querySelector('#aiResultDock')?.dataset.dock || '', fullscreen: document.body.classList.contains('ai-chat-fullscreen') }))()`);
  evidence.dockState = dockState;
  evidence.checks.floatMode = dockState.dock !== 'on';

  // ---------- L8-1：点 ▤ → 面板打开 + 头部 × ----------
  await readJS(`(() => {
    const t = document.querySelector('#aiArtifactToggle');
    if (t && document.querySelector('#aiArtifactPanel').hidden) t.click();
    return true;
  })()`);
  await sleep(700); // renderAiArtifactPanel 是 async，等头部建立
  const openState = await readJS(`(() => {
    const panel = document.querySelector('#aiArtifactPanel');
    const head = panel?.querySelector('.ai-ext-head');
    return {
      visible: panel && !panel.hidden,
      hasHead: !!head,
      hasClose: !!panel?.querySelector('[data-ai-artifact-float-close]'),
      badge: panel?.querySelector('.ai-ext-badge')?.textContent || '',
    };
  })()`);
  evidence.openState = openState;
  evidence.checks.L8_panelOpened = openState.visible === true;
  evidence.checks.L8_headCloseMounted = openState.hasHead === true && openState.hasClose === true;
  log('打开态：' + JSON.stringify(openState));

  // ---------- L8-2：拖头部 → 位置改变 + 松手落盘 ----------
  // 用 panel 实际位置当起点，dispatch pointer 事件到静态容器（事件委托绑在 #aiArtifactPanel）
  const beforeDrag = await readJS(`(() => {
    const p = document.querySelector('#aiArtifactPanel');
    return { left: p.offsetLeft, top: p.offsetTop };
  })()`);
  const dragJS = `(() => {
    const p = document.querySelector('#aiArtifactPanel');
    const head = p.querySelector('.ai-ext-head');
    const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y });
    head.dispatchEvent(mk('pointerdown', 500, 300));
    head.dispatchEvent(mk('pointermove', 560, 350));
    head.dispatchEvent(mk('pointerup', 560, 350));
    const shell = document.querySelector('.ai-shell');
    return {
      left: p.style.left ? parseInt(p.style.left,10) : null,
      top: p.style.top ? parseInt(p.style.top,10) : null,
      pw: p.offsetWidth, sw: shell?.clientWidth || 0, sh: shell?.clientHeight || 0,
      saved: JSON.parse(localStorage.getItem('mini-browser.ai-artifact-float.v1') || 'null'),
    };
  })()`;
  const dragged = await readJS(dragJS);
  evidence.beforeDrag = beforeDrag;
  evidence.dragged = dragged;
  // 期望值须计入钳制：窄窗口(shell 宽~399)里宽面板(~383)水平活动空间几近于零，left 被钳到 8
  const expLeft = Math.max(8, Math.min(beforeDrag.left + 60, dragged.sw - dragged.pw - 8));
  evidence.checks.L8_dragMoved =
    dragged.left !== null && dragged.top !== null &&
    Math.abs(dragged.left - expLeft) <= 2 &&
    Math.abs(dragged.top - (beforeDrag.top + 50)) <= 2;
  evidence.checks.L8_dragPersisted =
    !!dragged.saved && dragged.saved.left === dragged.left && dragged.saved.top === dragged.top;
  log('拖拽：' + JSON.stringify({ beforeDrag, dragged }));

  // ---------- L8-3：头部 × 关闭 → 面板 hidden + toggle 复位 ----------
  await readJS("document.querySelector('#aiArtifactPanel [data-ai-artifact-float-close]').click()");
  await sleep(150);
  const closed = await readJS(`(() => ({
    hidden: document.querySelector('#aiArtifactPanel').hidden,
    expanded: document.querySelector('#aiArtifactToggle')?.getAttribute('aria-expanded'),
  }))()`);
  evidence.closed = closed;
  evidence.checks.L8_headClose = closed.hidden === true && closed.expanded === 'false';
  log('关闭：' + JSON.stringify(closed));

  // ---------- L8-4：重开 → 沿用记忆位置 ----------
  await readJS("document.querySelector('#aiArtifactToggle').click()");
  await sleep(700);
  const reopened = await readJS(`(() => {
    const p = document.querySelector('#aiArtifactPanel');
    return { left: parseInt(p.style.left,10), top: parseInt(p.style.top,10) };
  })()`);
  evidence.reopened = reopened;
  evidence.checks.L8_memoryRestored =
    reopened.left === dragged.saved.left && reopened.top === dragged.saved.top;
  log('重开：' + JSON.stringify(reopened));

  // ---------- L8-5：越界帧 → 钳制进视口 ----------
  await readJS("localStorage.setItem('mini-browser.ai-artifact-float.v1', JSON.stringify({ left: -999, top: -999 }))");
  await readJS("document.querySelector('#aiArtifactPanel [data-ai-artifact-float-close]').click()");
  await sleep(120);
  await readJS("document.querySelector('#aiArtifactToggle').click()");
  await sleep(700);
  const clamped = await readJS(`(() => {
    const p = document.querySelector('#aiArtifactPanel');
    const shell = document.querySelector('.ai-shell');
    return {
      left: parseInt(p.style.left,10), top: parseInt(p.style.top,10),
      pw: p.offsetWidth, ph: p.offsetHeight,
      sw: shell?.clientWidth || 0, sh: shell?.clientHeight || 0,
    };
  })()`);
  evidence.clamped = clamped;
  evidence.checks.L8_clampInViewport =
    clamped.left >= 8 && clamped.top >= 8 &&
    clamped.left + clamped.pw <= clamped.sw && clamped.top + clamped.ph <= clamped.sh;
  log('钳制：' + JSON.stringify(clamped));

  // ---------- L8-6：双击头部 → 清记忆 + 回默认锚定 ----------
  await readJS(`(() => {
    const p = document.querySelector('#aiArtifactPanel');
    const head = p.querySelector('.ai-ext-head');
    head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(120);
  const reset = await readJS(`(() => ({
    left: document.querySelector('#aiArtifactPanel').style.left,
    top: document.querySelector('#aiArtifactPanel').style.top,
    saved: localStorage.getItem('mini-browser.ai-artifact-float.v1'),
  }))()`);
  evidence.reset = reset;
  evidence.checks.L8_doubleClickReset =
    reset.left === '' && reset.top === '' && reset.saved === null;
  log('复位：' + JSON.stringify(reset));

  // ---------- L8-7：停靠态 → 拖头部不改变位置 ----------
  const docked = await readJS(`(() => {
    const dock = document.querySelector('#aiResultDock');
    // 强制停靠态：设 data-dock=on（CSS 布局由 :has + fullscreen 驱动，这里只验 JS 守卫）
    dock.dataset.dock = 'on';
    const p = document.querySelector('#aiArtifactPanel');
    p.hidden = false;
    const before = p.style.left + '|' + p.style.top;
    const head = p.querySelector('.ai-ext-head');
    const mk = (type, x, y) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 3, clientX: x, clientY: y });
    head.dispatchEvent(mk('pointerdown', 500, 300));
    head.dispatchEvent(mk('pointermove', 620, 400));
    head.dispatchEvent(mk('pointerup', 620, 400));
    const after = p.style.left + '|' + p.style.top;
    dock.dataset.dock = 'off';
    return { before, after };
  })()`);
  evidence.docked = docked;
  evidence.checks.L8_dockedNoDrag = docked.before === docked.after;
  log('停靠态：' + JSON.stringify(docked));

  fs.writeFileSync(path.join(UD, 'l8-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[l8-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'l8-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
