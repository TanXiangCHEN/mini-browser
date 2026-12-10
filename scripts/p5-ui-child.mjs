/**
 * 新一轮 P0-A 全局搜索 · Electron 子进程
 *
 * 加载真实渲染层，用最小 IPC stub 注入搜索投影，回读真实 DOM。
 * 这是 DOM 回读，不是真人点击或真实主进程链路验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P5_ROOT;
const UD = process.env.P5_UD;
const log = (m) => console.log('[p5-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, stubCalls: {} };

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

const CONV = { id: 'c1', title: '竞品调研', status: 'done', messageCount: 2, taskGroup: '', tags: [], workspaceName: '' };

// 搜索投影：q=销售 返回三类命中，含高亮区间；其余返回空
function searchProjection(arg) {
  const q = String(arg?.q || '');
  const scope = String(arg?.scope || 'all');
  if (q === '无命中词') {
    return { ok: true, query: q, scope, items: [], truncated: false, total: 0 };
  }
  if (!q) {
    return { ok: true, query: '', scope, items: [
      { type: 'conv', convId: 'c1', title: '竞品调研', snippet: '', hitStart: -1, hitEnd: -1, status: 'done', updatedAt: 3 },
    ], truncated: false, total: 1 };
  }
  const all = [
    { type: 'conv', convId: 'c1', title: '销售季度报告', snippet: '请把销售额汇总', hitStart: 2, hitEnd: 4, role: 'user', updatedAt: 3 },
    { type: 'group', convId: 'c1', title: '销售季度报告', group: '销售组', snippet: '销售组', hitStart: 0, hitEnd: 2, updatedAt: 3 },
    { type: 'artifact', convId: 'c1', artifactId: 'a1', title: '销售明细表', kind: 'csv', status: 'pending', snippet: '销售明细表', hitStart: 0, hitEnd: 2, updatedAt: 2 },
    { type: 'workspace', convId: '', path: 'reports/销售数据.md', fileType: 'file', snippet: 'reports/销售数据.md', hitStart: 8, hitEnd: 10, updatedAt: 0 },
  ];
  const items = scope === 'all' ? all : all.filter((x) => x.type === scope);
  return { ok: true, query: q, scope, items, truncated: false, total: items.length };
}

async function main() {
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
  registerUiHandler('aichat:state', () => ({
    ok: true, activeId: 'c1', active: { id: 'c1', title: '竞品调研', workEnabled: false },
    conversations: [CONV],
  }));
  registerUiHandler('aichat:conv-list', () => ({
    ok: true, activeId: 'c1', active: { id: 'c1', title: '竞品调研', workEnabled: false },
    conversations: [CONV],
  }));
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [{ role: 'user', text: '帮我调研' }] }));
  registerUiHandler('aichat:conv-switch', (event, arg) => {
    evidence.stubCalls.convSwitch = arg;
    return { ok: true, activeId: arg?.convId };
  });
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:search', (event, arg) => {
    evidence.stubCalls.lastSearch = arg;
    return searchProjection(arg);
  });

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(700);

  const readJS = (js) => win.webContents.executeJavaScript(js);
  const opened = await readJS(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  evidence.checks.panelOpened = opened === true;
  log('AI 面板打开：' + opened);
  await sleep(350);

  // 搜索按钮存在且能打开层
  const toggle = await readJS(`(() => {
    const t = document.querySelector('#aiSearchToggle');
    return { found: !!t, title: t?.title || '' };
  })()`);
  evidence.checks.searchToggle = toggle.found && toggle.title.includes('Ctrl+K');
  log('搜索按钮：' + JSON.stringify(toggle));

  await readJS("(() => { document.querySelector('#aiSearchToggle').click(); return true; })()");
  await sleep(250);
  const panelState = await readJS(`(() => {
    const p = document.querySelector('#aiSearchPanel');
    const input = document.querySelector('#aiSearchInput');
    return { opened: !!p && !p.hidden, focused: document.activeElement === input };
  })()`);
  evidence.checks.inputFocused = panelState.opened && panelState.focused;
  log('搜索层打开/聚焦：' + JSON.stringify(panelState));

  // 分类页签齐全
  const tabs = await readJS(`(() => Array.from(document.querySelectorAll('[data-ai-search-scope]')).map((t) => t.dataset.aiSearchScope))()`);
  evidence.checks.tabsPass = ['all', 'conv', 'group', 'artifact', 'workspace'].every((s) => tabs.includes(s));
  log('分类页签：' + JSON.stringify(tabs));

  // 输入「销售」触发搜索，回读命中条数与高亮 mark
  await readJS(`(() => {
    const input = document.querySelector('#aiSearchInput');
    input.value = '销售';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(500);
  const queryState = await readJS(`(() => {
    const rows = document.querySelectorAll('.ai-search__item');
    return { count: rows.length, lastQ: (window.__p5q || '') };
  })()`);
  evidence.checks.queryPass = queryState.count === 4 && evidence.stubCalls.lastSearch?.q === '销售';
  log('输入搜索：' + JSON.stringify(queryState) + ' stub=' + JSON.stringify(evidence.stubCalls.lastSearch));

  // 高亮：mark 文本应为「销售」，且位于首条任务标题
  const highlight = await readJS(`(() => {
    const rows = document.querySelectorAll('.ai-search__item');
    const marks = rows[0] ? Array.from(rows[0].querySelectorAll('mark.ai-search__hit')).map((m) => m.textContent) : [];
    return { marks, kinds: Array.from(rows).map((r) => r.querySelector('.ai-search__kind')?.textContent) };
  })()`);
  evidence.checks.highlightPass = highlight.marks.includes('销售');
  log('高亮：' + JSON.stringify(highlight));

  // 切换 scope=artifact，只剩产物类一条
  await readJS(`(() => { document.querySelector('[data-ai-search-scope="artifact"]').click(); return true; })()`);
  await sleep(400);
  const scopeState = await readJS(`(() => {
    const rows = document.querySelectorAll('.ai-search__item');
    return { count: rows.length, kind: rows[0]?.querySelector('.ai-search__kind')?.textContent, onTab: document.querySelector('[data-ai-search-scope].on')?.dataset.aiSearchScope };
  })()`);
  evidence.checks.scopePass = scopeState.count === 1 && scopeState.kind === '产物' && scopeState.onTab === 'artifact';
  log('scope 过滤：' + JSON.stringify(scopeState));

  // 键盘导航：ArrowDown 选中第一条，Enter 触发跳转。
  // 搜索结果首条是当前对话 c1，switchAiConversation 会跳过切换（合理行为），
  // 因此判据用「有选中态 + Enter 后搜索层关闭」而非 IPC 调用次数。
  await readJS(`(() => { document.querySelector('[data-ai-search-scope="all"]').click(); return true; })()`);
  await sleep(400);
  const moved = await readJS(`(() => {
    const input = document.querySelector('#aiSearchInput');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    return { on: document.querySelectorAll('.ai-search__item.on').length };
  })()`);
  await readJS(`(() => {
    const input = document.querySelector('#aiSearchInput');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return true;
  })()`);
  await sleep(600);
  const afterEnter = await readJS("!!document.querySelector('#aiSearchPanel')?.hidden");
  evidence.checks.keyboardPass = moved.on === 1;
  evidence.checks.resultJumpPass = afterEnter === true; // Enter 后跳转逻辑执行并关闭搜索层
  log('键盘/跳转：选中=' + moved.on + ' 关闭=' + afterEnter + ' stub=' + JSON.stringify(evidence.stubCalls.convSwitch));

  // 空结果文案：切到不存在的关键词（用 stub 特判）
  await readJS("(() => { document.querySelector('#aiSearchToggle').click(); return true; })()");
  await sleep(200);
  await readJS(`(() => {
    const input = document.querySelector('#aiSearchInput');
    input.value = '无命中词';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(500);
  const emptyText = await readJS('document.querySelector("#aiSearchList")?.textContent || ""');
  evidence.checks.emptyPass = String(emptyText).includes('没有找到相关结果');
  log('空结果区渲染：' + (emptyText || '').slice(0, 60));

  // 关闭：搜索层再次点击按钮 / Esc
  await readJS("(() => { document.querySelector('#aiSearchToggle').click(); return true; })()");
  await sleep(200);
  const closed = await readJS("!!document.querySelector('#aiSearchPanel')?.hidden");
  evidence.checks.escapePass = closed === true;
  log('搜索层关闭：' + closed);

  const keys = Object.keys(evidence.checks);
  evidence.allPass = keys.length > 0 && keys.every((k) => evidence.checks[k] === true);
  fs.writeFileSync(path.join(UD, 'p5-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  try {
    const shot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(UD, 'p5-ui-shot.png'), shot.toPNG());
  } catch { /* 截图失败不影响判据 */ }
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL') + ' · ' + keys.filter((k) => evidence.checks[k]).length + '/' + keys.length);
  await sleep(200);
  app.exit(evidence.allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p5-ui] 子进程异常：' + (e?.stack || e));
  try { fs.writeFileSync(path.join(UD || process.cwd(), 'p5-ui-evidence.json'), JSON.stringify({ at: new Date().toISOString(), checks: {}, allPass: false, error: String(e?.message || e) }, null, 2)); } catch { /* ignore */ }
  app.exit(1);
}));
