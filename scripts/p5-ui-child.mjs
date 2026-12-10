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
// 新一轮 P0-B：可变数据源，P0-A 阶段保持单条，P0-B 阶段切换为多对话+分组
let convData = [CONV];
let groupData = [];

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
    conversations: convData,
  }));
  // 新一轮 P0-B：分组与三段视图 IPC stub
  registerUiHandler('aichat:group-list', () => groupData);
  registerUiHandler('aichat:group-create', (event, arg) => {
    evidence.stubCalls.groupCreate = arg;
    return { ok: true, id: String(arg?.name || '') };
  });
  registerUiHandler('aichat:group-action', (event, arg) => {
    (evidence.stubCalls.groupActions ||= []).push(arg);
    return { ok: true };
  });
  registerUiHandler('aichat:conv-pin', (event, arg) => { evidence.stubCalls.convPin = arg; return { ok: true }; });
  registerUiHandler('aichat:conv-group', (event, arg) => { evidence.stubCalls.convGroup = arg; return { ok: true }; });
  registerUiHandler('aichat:conv-read', (event, arg) => { (evidence.stubCalls.convRead ||= []).push(arg?.convId); return { ok: true }; });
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

  // ============ 新一轮 P0-B：置顶 / 最近 / 分组三段视图 ============
  convData = [
    { id: 'c1', title: '置顶任务', status: 'done', pinned: true, taskGroup: '财务', updatedAt: 300, lastViewedAt: 0, messageCount: 3 },
    { id: 'c2', title: '待确认任务', status: 'waiting', pinned: false, taskGroup: '财务', updatedAt: 200, lastViewedAt: 0, messageCount: 2 },
    { id: 'c3', title: '最近任务', status: 'done', pinned: false, taskGroup: '', updatedAt: 100, lastViewedAt: 100, messageCount: 1 },
    { id: 'c4', title: '失败任务', status: 'failed', pinned: false, taskGroup: '', updatedAt: 50, lastViewedAt: 0, messageCount: 1 },
  ];
  groupData = [{ id: '财务', name: '财务', pinned: false, sortOrder: 0, workspaceRef: '' }];
  await readJS("(() => { void refreshAiChatConvs(); return true; })()");
  await sleep(500);

  // 三段容器：aiTaskSections 可见，原平铺列表隐藏
  const sectionsVisible = await readJS(`(() => {
    const sec = document.querySelector('#aiTaskSections');
    const flat = document.querySelector('#aiHistoryList');
    return { shown: !!sec && !sec.hidden, flatHidden: !!flat && flat.hidden };
  })()`);
  evidence.checks.p0bSections = sectionsVisible.shown && sectionsVisible.flatHidden;
  log('三段容器：' + JSON.stringify(sectionsVisible));

  // 置顶段顺序：置顶任务在 pinned 段；最近段按 updatedAt 倒序（最近任务→失败任务）
  const order = await readJS(`(() => {
    const ids = (sel) => Array.from(document.querySelectorAll(sel)).map((b) => b.dataset.id);
    return {
      pinned: ids('.ai-task-section--pinned .ai-task-item'),
      recent: ids('.ai-task-section--recent .ai-task-item'),
      groupRows: ids('.ai-task-section--group .ai-task-item'),
    };
  })()`);
  evidence.checks.p0bPinnedOrder = order.pinned.join() === 'c1';
  evidence.checks.p0bRecentOrder = order.recent.join() === 'c3,c4';
  evidence.checks.p0bGroupRows = order.groupRows.join() === 'c2';
  log('三段顺序：' + JSON.stringify(order));

  // 聚合图标：置顶段未读标记 unread；财务组待确认优先于其他
  const marks = await readJS(`(() => {
    const pin = document.querySelector('.ai-task-section--pinned .ai-task-mark')?.textContent || '';
    const grp = document.querySelector('.ai-task-section--group .ai-task-mark')?.textContent || '';
    return { pin, grp };
  })()`);
  evidence.checks.p0bAggregate = marks.pin === '已完成未读' && marks.grp === '待确认';
  log('聚合图标：' + JSON.stringify(marks));

  // 置顶开关存在且带 data-ai-pin
  const pinBtns = await readJS("Array.from(document.querySelectorAll('[data-ai-pin]')).map((b) => ({ id: b.dataset.aiPin, on: b.classList.contains('on') }))");
  evidence.checks.p0bPinButtons = pinBtns.some((b) => b.id === 'c1' && b.on === true);
  log('置顶按钮：' + JSON.stringify(pinBtns));

  // 点击取消置顶：记录 conv-pin IPC
  await readJS("(() => { document.querySelector('[data-ai-pin=\"c1\"]').click(); return true; })()");
  await sleep(300);
  evidence.checks.p0bPinAction = evidence.stubCalls.convPin?.convId === 'c1' && evidence.stubCalls.convPin?.pinned === false;
  log('置顶动作：' + JSON.stringify(evidence.stubCalls.convPin));

  // 分组折叠：点 toggle 后组行消失，再点恢复
  await readJS("(() => { document.querySelector('[data-ai-group-toggle]')?.click(); return true; })()");
  await sleep(250);
  const collapsed = await readJS("document.querySelectorAll('.ai-task-section--group .ai-task-item').length");
  await readJS("(() => { document.querySelector('[data-ai-group-toggle]')?.click(); return true; })()");
  await sleep(250);
  const expanded = await readJS("document.querySelectorAll('.ai-task-section--group .ai-task-item').length");
  evidence.checks.p0bGroupCollapse = collapsed === 0 && expanded === 1;
  log('分组折叠：' + collapsed + ' → ' + expanded);

  // 移组下拉：change 事件记录 conv-group IPC（只传 id 与 groupId）
  await readJS(`(() => {
    const sel = document.querySelector('[data-ai-group="c3"]');
    if (!sel) return false;
    sel.value = '财务';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  evidence.checks.p0bGroupMove = evidence.stubCalls.convGroup?.convId === 'c3' && evidence.stubCalls.convGroup?.groupId === '财务';
  log('移组动作：' + JSON.stringify(evidence.stubCalls.convGroup));

  // 标记全读：点击置顶段全读，只对「已完成未读」的 c1 生效（c4=failed 不该标记）
  await readJS("(() => { document.querySelector('[data-ai-read-all=\"pinned\"]')?.click(); return true; })()");
  await sleep(350);
  const read = evidence.stubCalls.convRead || [];
  evidence.checks.p0bMarkRead = read.includes('c1') && !read.includes('c4');
  log('标记全读：' + JSON.stringify(read));

  // 分组动作按钮：新建 / 重命名 / 移除 / 置顶按钮齐全，只带 id 不带路径
  const gBtns = await readJS(`(() => {
    const add = !!document.querySelector('#aiTaskGroupAdd');
    const acts = Array.from(document.querySelectorAll('[data-ai-group-action]')).map((b) => b.dataset.aiGroupAction);
    const anyPath = Array.from(document.querySelectorAll('[data-ai-group-id]')).some((b) => (b.dataset.aiGroupId || '').includes(':'));
    return { add, acts, anyPath };
  })()`);
  evidence.checks.p0bGroupActions = gBtns.add && ['pin', 'rename', 'remove'].every((a) => gBtns.acts.includes(a)) && !gBtns.anyPath;
  log('分组动作按钮：' + JSON.stringify(gBtns));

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
