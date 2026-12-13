/**
 * P6/P7 真机 UI 回读 · Electron 子进程
 *
 * 加载真实 index.html / app.js / app.css / preload.cjs，
 * 用真实 registerLocalFiles 处理全文本读写，其余 IPC 用最小 stub。
 * 口径：DOM / computed-style / 落盘回读，不是真人点击体验。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P6P7_ROOT;
const UD = process.env.P6P7_UD;
const FILE = process.env.P6P7_FILE;
const log = (m) => console.log('[p6p7-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, root: ROOT };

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

const CONV = {
  id: 'c1',
  title: '本地文件编辑验证',
  status: 'done',
  messageCount: 2,
  taskGroup: '',
  tags: [],
  workspaceName: '',
};
const state = () => ({
  ok: true,
  activeId: 'c1',
  active: { id: 'c1', title: '本地文件编辑验证', workEnabled: false },
  conversations: [CONV],
});

async function main() {
  // 被测根目录指向打包产物时，主进程模块也一并从产物加载（口径与页面一致）
  const { registerLocalFiles } = await import(
    pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'local-files.mjs')).href
  );
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  for (const name of [
    'aichat:config-get', 'aichat:usage-summary', 'aichat:list',
    'cli:state', 'memory:list', 'skills:list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], items: [] }));
  }
  registerUiHandler('aichat:state', state);
  registerUiHandler('aichat:conv-list', state);
  registerUiHandler('aichat:conv-history', () => ({
    ok: true,
    turns: [{ role: 'user', text: '请帮我看本地文件' }],
  }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:conv-group', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  registerUiHandler('aichat:group-create', () => ({ ok: true }));
  registerUiHandler('aichat:group-action', () => ({ ok: true }));
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '预览占位' }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));

  // 真实本地文件模块：全文本读取、白名单、备份、原子写都走生产实现
  registerLocalFiles({
    registerUiHandler,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    getWin: () => null,
    userDataDir: () => UD,
    log: () => {},
  });

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  const opened = await readJS(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  evidence.checks.panelOpened = opened === true;
  log('面板打开：' + opened);
  await sleep(250);

  // ---------- P6：全屏会话栏浮层抽屉 ----------
  await readJS('(() => { setAiChatFullscreen(true); return true; })()');
  await sleep(200);
  const p6 = await readJS(`(() => {
    const shell = document.querySelector('.ai-shell').getBoundingClientRect();
    const main = document.querySelector('.ai-main').getBoundingClientRect();
    const side = document.querySelector('#aiHistory');
    const scrim = document.querySelector('#aiHistoryScrim');
    return {
      full: document.body.classList.contains('ai-chat-fullscreen'),
      collapsed: side.classList.contains('collapsed'),
      drawer: side.classList.contains('drawer'),
      display: getComputedStyle(side).display,
      shellW: Math.round(shell.width),
      mainW: Math.round(main.width),
      scrim: scrim ? getComputedStyle(scrim).display : 'NO_NODE',
    };
  })()`);
  evidence.p6Enter = p6;
  evidence.checks.p6DefaultCollapsed =
    p6.full && p6.collapsed && !p6.drawer && p6.display === 'none';
  evidence.checks.p6MainFullWidth = Math.abs(p6.shellW - p6.mainW) <= 2;
  log('P6 进全屏：' + JSON.stringify(p6));

  await readJS("(() => { document.querySelector('#aiSideToggle').click(); return true; })()");
  await sleep(150);
  const p6Open = await readJS(`(() => {
    const side = document.querySelector('#aiHistory');
    const main = document.querySelector('.ai-main').getBoundingClientRect();
    return {
      collapsed: side.classList.contains('collapsed'),
      drawer: side.classList.contains('drawer'),
      position: getComputedStyle(side).position,
      mainW: Math.round(main.width),
      scrim: getComputedStyle(document.querySelector('#aiHistoryScrim')).display,
      fold: getComputedStyle(document.querySelector('#aiSideFold')).display,
    };
  })()`);
  evidence.p6Open = p6Open;
  evidence.checks.p6DrawerFloat =
    !p6Open.collapsed && p6Open.drawer && p6Open.position === 'absolute'
      && p6Open.scrim === 'block' && p6Open.fold !== 'none';
  evidence.checks.p6DrawerNoSqueeze = Math.abs(p6Open.mainW - p6.shellW) <= 2;
  log('P6 展开抽屉：' + JSON.stringify(p6Open));

  // 选中会话后自动收起
  const hadItem = await readJS(`(() => {
    const item = document.querySelector('.ai-history__item');
    if (!item) return false;
    item.click();
    return true;
  })()`);
  await sleep(200);
  const p6Picked = await readJS(`(() => ({
    collapsed: document.querySelector('#aiHistory').classList.contains('collapsed'),
    drawer: document.querySelector('#aiHistory').classList.contains('drawer'),
  }))()`);
  evidence.checks.p6AutoClose = hadItem && p6Picked.collapsed && !p6Picked.drawer;
  log('P6 选中会话自动收起：' + hadItem + ' ' + JSON.stringify(p6Picked));

  // 遮罩点击收起（再展开一次）
  await readJS("(() => { document.querySelector('#aiSideToggle').click(); return true; })()");
  await sleep(120);
  await readJS("(() => { document.querySelector('#aiHistoryScrim').click(); return true; })()");
  await sleep(120);
  evidence.checks.p6ScrimClose = await readJS(
    "(() => document.querySelector('#aiHistory').classList.contains('collapsed'))()",
  );

  // ---------- P7：引用文件预览 / 编辑 / 写回 ----------
  const added = await win.webContents.executeJavaScript(
    `window.omnibox.aiChatLocalAdd(${JSON.stringify(FILE)})`,
  );
  evidence.checks.p7Whitelisted = added?.ok === true;
  log('P7 白名单登记：' + JSON.stringify(added));

  await readJS(`(() => {
    window.confirm = () => true;
    aiChatRefs.push({ kind: 'file', name: 'draft.txt', path: ${JSON.stringify(FILE)} });
    renderAiChatRefs();
    const btn = document.querySelector('.ai-ref__view');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(900);
  const p7View = await readJS(`(() => {
    const host = document.querySelector('#aiFileView');
    const read = host?.querySelector('.ai-file-view__read');
    return {
      exists: !!host,
      visible: !!host && !host.hidden,
      len: read ? read.textContent.length : 0,
      saveHidden: host?.querySelector('[data-file-action="save"]')?.hidden,
      name: host?.querySelector('.ai-file-view__name')?.textContent,
    };
  })()`);
  evidence.p7View = p7View;
  const sourceLen = fs.readFileSync(FILE, 'utf8').length;
  evidence.checks.p7PreviewFullText =
    p7View.exists && p7View.visible && p7View.len === sourceLen && p7View.saveHidden === true;
  log('P7 预览：' + JSON.stringify(p7View) + ' 源文件长度=' + sourceLen);

  await readJS(`(() => {
    document.querySelector('[data-file-action="edit"]').click();
    const t = document.querySelector('#aiFileEdit');
    t.value += '\\n写回验证行';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  const p7Edit = await readJS(`(() => {
    const host = document.querySelector('#aiFileView');
    return {
      editing: !document.querySelector('#aiFileEdit').hidden,
      meta: host.querySelector('.ai-file-view__meta').textContent,
      saveVisible: !host.querySelector('[data-file-action="save"]').hidden,
    };
  })()`);
  evidence.p7Edit = p7Edit;
  evidence.checks.p7EditState =
    p7Edit.editing && p7Edit.saveVisible && p7Edit.meta.includes('未保存');
  log('P7 编辑态：' + JSON.stringify(p7Edit));

  await readJS("(() => { document.querySelector('[data-file-action=\"save\"]').click(); return true; })()");
  await sleep(1000);
  const after = fs.readFileSync(FILE, 'utf8');
  const backups = fs.existsSync(path.join(UD, 'aichat', 'backups'))
    ? fs.readdirSync(path.join(UD, 'aichat', 'backups')).filter((n) => n.endsWith('.bak'))
    : [];
  const p7Saved = await readJS(`(() => ({
    editing: !document.querySelector('#aiFileEdit').hidden,
    meta: document.querySelector('#aiFileView .ai-file-view__meta').textContent,
  }))()`);
  evidence.p7Saved = { ...p7Saved, tail: after.slice(-12), backups: backups.length };
  evidence.checks.p7WriteBack =
    after.includes('写回验证行') && backups.length >= 1
      && p7Saved.editing === false && !p7Saved.meta.includes('未保存');
  log('P7 写回：' + JSON.stringify(evidence.p7Saved));

  evidence.allPass = Object.values(evidence.checks).every(Boolean);
  fs.writeFileSync(path.join(UD, 'p6p7-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  app.quit();
}

app.whenReady().then(() => main()).catch((e) => {
  console.error('[p6p7-ui] 子进程失败：' + (e?.stack || e));
  fs.writeFileSync(
    path.join(UD, 'p6p7-ui-evidence.json'),
    JSON.stringify({ ...evidence, fatal: String(e?.stack || e), allPass: false }, null, 2),
  );
  app.quit();
  process.exitCode = 1;
});
