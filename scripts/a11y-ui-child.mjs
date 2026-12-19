/**
 * Task 8 可访问性 · Electron 子进程真机 UI 回读。
 * 真实 index.html / app.js / preload.cjs，IPC 用记录型 stub；用 CDP 发真实按键。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.A11Y_ROOT;
const UD = process.env.A11Y_UD;
app.setPath('userData', UD);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENY = { ok: false, error: 'untrusted sender' };
const trusted = (event) => {
  const url = String(event?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html');
};
const reg = (name, fn) =>
  ipcMain.handle(name, (event, ...args) => (trusted(event) ? fn(event, ...args) : DENY));

const evidence = { at: new Date().toISOString(), root: ROOT, userData: UD, checks: {} };
const CONV = {
  id: 'a11y-c1',
  title: '可访问性验收任务',
  status: 'done',
  messageCount: 0,
  taskGroup: '',
  tags: [],
  workspaceName: '',
};
const convState = () => ({
  ok: true,
  activeId: CONV.id,
  active: { id: CONV.id, title: CONV.title, workEnabled: false },
  conversations: [CONV],
});
const empty = () => ({ ok: true, items: [], connections: [] });

for (const name of [
  'aichat:config-get',
  'aichat:usage-summary',
  'cli:state',
  'memory:list',
  'skills:list',
  'aichat:conv-history',
  'aichat:group-list',
  'automation:list',
  'grabber:get-config',
  'private-bm:state',
  'zoom:get',
  'agent:state',
  'suggest:status',
  'crash:status',
  'flags:status',
  'roundtable:state',
  'desktop:state',
  'perf:enabled',
  'private-bm:list',
  'vault:get',
  'account:status',
  'aichat:workspace-info',
  'aichat:asset-list',
  'nav:state',
  'stats:hit',
]) {
  reg(name, empty);
}
reg('tab:ensure', () => ({ ok: true }));
reg('aichat:state', convState);
reg('aichat:conv-list', convState);
reg('aichat:conv-switch', () => ({ ok: true, activeId: CONV.id }));
reg('aichat:conv-read', () => ({ ok: true }));
reg('aichat:workspace-list', empty);
reg('library:list', empty);
reg('window:control', () => ({ ok: true }));
reg('window:state', () => ({ ok: true, state: 'normal', maximized: false }));
reg('app:meta', () => ({ ok: true, storeBuild: false }));
reg('privacy:get', () => ({ enabled: true, level: 'hardened', levels: [], stats: {}, total: 0 }));

async function main() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  await win.loadURL(pathToFileURL(join(ROOT, 'index.html')).href);
  await win.webContents.executeJavaScript(
    'new Promise((r) => { if (document.readyState === "complete") r(true); else addEventListener("load", () => r(true), { once: true }); })',
  );
  await sleep(600);
  const js = (code) => win.webContents.executeJavaScript(code);
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  const press = async (key, code, vk, text) => {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown',
      ...base,
      ...(text ? { text } : {}),
    });
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };

  // 1) 焦点顺序：三态 tablist 只占一个 Tab 位
  evidence.focusOrder = await js(`(() => {
    const modes = [...document.querySelectorAll('[data-start-view]')];
    return {
      views: modes.map((b) => b.dataset.startView),
      tabindex: modes.map((b) => b.tabIndex),
      roles: modes.map((b) => b.getAttribute('role')),
      hit: modes.map((b) => {
        const s = getComputedStyle(b);
        return { w: parseFloat(s.minWidth), h: parseFloat(s.minHeight) };
      })
    };
  })()`);
  evidence.checks.FocusOrder =
    evidence.focusOrder.views.join(',') === 'ai,browse,workbench' &&
    evidence.focusOrder.tabindex.join(',') === '0,-1,-1' &&
    evidence.focusOrder.roles.every((r) => r === 'tab') &&
    evidence.focusOrder.hit.every((h) => h.w >= 40 && h.h >= 40);

  // 2) 方向键切模式 + 焦点跟随
  await js(`document.querySelector('[data-start-view="ai"]').focus()`);
  await press('ArrowRight', 'ArrowRight', 39);
  await sleep(250);
  evidence.keyboardMode = await js(`({
    view: document.getElementById('startPage').dataset.view,
    focused: document.activeElement && document.activeElement.dataset.startView,
    tabindex: [...document.querySelectorAll('[data-start-view]')].map((b) => b.tabIndex)
  })`);
  evidence.checks.KeyboardMode =
    evidence.keyboardMode.view === 'browse' &&
    evidence.keyboardMode.focused === 'browse' &&
    evidence.keyboardMode.tabindex.join(',') === '-1,0,-1';

  // 3) 纯键盘搜索：地址栏 Enter 必须走 submitAddress
  const beforeUrl = await js(`String((activeTab() || {}).url || '')`);
  await js(`(() => {
    const a = document.getElementById('addrInput');
    a.focus();
    a.value = 'a11y keyboard search';
    a.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await press('Enter', 'Enter', 13, '\r');
  await sleep(300);
  evidence.keyboardSearch = await js(`({
    url: String((activeTab() || {}).url || ''),
    focused: document.activeElement && document.activeElement.id
  })`);
  evidence.checks.KeyboardSearch =
    evidence.keyboardSearch.url !== beforeUrl && /a11y|keyboard/i.test(evidence.keyboardSearch.url);

  // 4) 打开 AI 侧栏
  evidence.openAi = await js(`(() => {
    openAiChat();
    const side = document.getElementById('chatSide');
    return { open: side && side.hidden === false, hasPanel: !!document.querySelector('.ai-main') };
  })()`);
  evidence.checks.OpenAi = evidence.openAi.open && evidence.openAi.hasPanel;

  // 5) 切工作区聚合视图
  evidence.workspace = await js(`(() => {
    setAiWorkspaceView('workspace');
    const btn = document.querySelector('.ai-workspace-tab[data-ai-workspace="workspace"]');
    const host = document.getElementById('aiWsHost');
    return {
      view: document.querySelector('.ai-shell')?.dataset.aiWorkspace,
      on: !!(btn && btn.classList.contains('on')),
      hostShown: !!(host && host.hidden === false)
    };
  })()`);
  evidence.checks.Workspace =
    evidence.workspace.view === 'workspace' &&
    evidence.workspace.on &&
    evidence.workspace.hostShown;

  // 6) 批准确认卡：aria-live 必须存在
  evidence.confirmCard = await js(`(() => {
    aiChatLog.push({
      kind: 'confirm', id: 'a11y-confirm', phase: 'pending', app: 'demo',
      cmd: 'demo', cmdText: 'demo --write', label: '写一份本地报告',
      mutating: true, level: 'write-user', reason: '需人工批准', token: 'a11y-token'
    });
    renderAiChatLog();
    const card = document.querySelector('.ai-confirm[data-cid="a11y-confirm"]');
    return {
      rendered: !!card,
      live: card && card.getAttribute('aria-live'),
      buttons: card ? card.querySelectorAll('button').length : 0
    };
  })()`);
  evidence.checks.ConfirmCard =
    evidence.confirmCard.rendered &&
    evidence.confirmCard.live === 'polite' &&
    evidence.confirmCard.buttons >= 2;

  // 7) 深浅主题切换
  evidence.theme = await js(`(() => {
    setTheme('dark');
    const dark = document.documentElement.dataset.theme;
    setTheme('light');
    return { dark, light: document.documentElement.dataset.theme };
  })()`);
  evidence.checks.Theme = evidence.theme.dark === 'dark' && evidence.theme.light === 'light';

  // 8) Esc 关闭抽屉
  evidence.drawer = await js(`(() => {
    openDrawer('bookmarks');
    return { opened: document.getElementById('drawer').hidden === false };
  })()`);
  await press('Escape', 'Escape', 27);
  await sleep(200);
  evidence.drawer.closed = await js(`document.getElementById('drawer').hidden === true`);
  evidence.checks.CloseDrawer = evidence.drawer.opened && evidence.drawer.closed;

  writeFileSync(join(UD, 'a11y-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks);
  for (const [name, ok] of checks) console.log('[a11y-ui] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name);
  const pass = checks.length > 0 && checks.every(([, ok]) => ok);
  console.log(
    '[a11y-ui] ' +
      (pass ? 'ALL PASS' : 'FAIL') +
      ` (${checks.filter(([, ok]) => ok).length}/${checks.length})`,
  );
  dbg.detach();
  app.quit();
  if (!pass) process.exitCode = 1;
}

app
  .whenReady()
  .then(main)
  .catch((err) => {
    console.error('[a11y-ui] ERR ' + (err?.stack || err));
    app.quit();
    process.exitCode = 1;
  });
