/**
 * V5a 跨源搜索 · Electron 子进程真机 UI 回读
 * 口径：真实 app.js / preload，IPC 用记录型 stub；验证 DOM 合流、页签隔离、
 *       NO_SESSION 与超时降级，不验证主进程存储（由静态门禁与既有门禁覆盖）。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.V5A_ROOT;
const UD = process.env.V5A_UD;
app.setPath('userData', UD);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DENY = { ok: false, error: 'untrusted sender' };
const trusted = (event) => {
  const u = String(event?.senderFrame?.url || '');
  return u.startsWith('file://') && u.endsWith('index.html');
};
const reg = (name, fn) =>
  ipcMain.handle(name, (event, ...args) => (trusted(event) ? fn(event, ...args) : DENY));

const evidence = {
  at: new Date().toISOString(),
  root: ROOT,
  userData: UD,
  calls: { ai: 0, library: 0 },
  aiMode: 'success',
  checks: {},
};

const CONV = {
  id: 'v5a-c1',
  title: 'V5a 验收任务',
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
]) {
  reg(name, empty);
}
reg('aichat:state', convState);
reg('aichat:conv-list', convState);
reg('aichat:conv-switch', () => ({ ok: true, activeId: CONV.id }));
reg('aichat:conv-read', () => ({ ok: true }));
reg('aichat:conv-pin', () => ({ ok: true }));
reg('aichat:group-create', () => ({ ok: true }));
reg('aichat:group-action', () => ({ ok: true }));
reg('window:control', () => ({ ok: true }));
reg('window:state', () => ({ ok: true, state: 'normal', maximized: false }));
reg('app:meta', () => ({ ok: true, storeBuild: false }));
reg('privacy:get', () => ({
  enabled: true,
  level: 'hardened',
  levels: [],
  optionKeys: [],
  optionLabels: {},
  options: {},
  statLabels: {},
  stats: {},
  total: 0,
}));

reg('aichat:search', (_event, { q } = {}) => {
  evidence.calls.ai += 1;
  if (evidence.aiMode === 'no-session') return { ok: false, code: 'NO_SESSION' };
  if (evidence.aiMode === 'hang') return new Promise(() => {});
  return {
    ok: true,
    query: String(q || ''),
    scope: 'all',
    items: [{ type: 'conv', convId: CONV.id, title: 'V5a AI 任务', snippet: '来自会话正文' }],
    truncated: false,
  };
});

reg('library:list', () => {
  evidence.calls.library += 1;
  return {
    ok: true,
    items: [
      {
        id: 'p-v5a',
        title: 'V5a 文献检索',
        doi: '10.1000/v5a',
        identifier: '10.1000/v5a',
        authors: ['张三'],
        year: 2026,
        venue: '本地测试会议',
        added_at: Date.now(),
      },
    ],
    total: 1,
    stats: {},
  };
});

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

  await js(`(() => {
    state.history = [
      { url: 'https://example.com/v5a-guide', title: 'V5a 历史指南', time: Date.now() },
      { url: 'https://other.test/', title: '无关页面', time: Date.now() - 1000 }
    ];
    state.bookmarks = [
      { url: 'https://bookmark.test/v5a', title: 'V5a 书签条目', time: Date.now() }
    ];
    openAiChat();
    openAiSearch();
    return true;
  })()`);
  await sleep(250);

  const tabs = await js(`Array.from(document.querySelectorAll('#aiSearchTabs [data-ai-search-scope]')).map(b => b.dataset.aiSearchScope)`);
  evidence.tabs = tabs;
  evidence.checks.V5a_tabs = ['all', 'web', 'library', 'conv', 'group', 'artifact', 'workspace'].every(
    (s) => Array.isArray(tabs) && tabs.includes(s),
  );

  const run = (scope, q) =>
    js(`(async () => {
      aiSearchScope = ${JSON.stringify(scope)};
      await runAiSearch(${JSON.stringify(q)});
      const list = document.getElementById('aiSearchList');
      const toast = document.getElementById('toast');
      return {
        rows: Array.from(document.querySelectorAll('.ai-search__item')).map((r) => ({
          kind: (r.querySelector('.ai-search__kind') || {}).textContent || '',
          title: (r.querySelector('.ai-search__title') || {}).textContent || '',
        })),
        empty: list ? list.textContent : '',
        toast: toast ? toast.textContent : '',
        toastShown: !!(toast && toast.classList.contains('show')),
      };
    })()`);

  const all = await run('all', 'V5a');
  evidence.all = all;
  const kinds = all.rows.map((r) => r.kind);
  evidence.checks.V5a_allSources =
    kinds.includes('书签') && kinds.includes('历史') && kinds.includes('文献') && kinds.includes('任务');
  evidence.checks.V5a_fixedOrder =
    kinds.indexOf('文献') > kinds.findIndex((k) => k === '书签' || k === '历史') &&
    kinds.indexOf('任务') > kinds.indexOf('文献');

  const beforeWeb = { ...evidence.calls };
  evidence.aiMode = 'success';
  const web = await run('web', 'V5a');
  evidence.web = web;
  evidence.checks.V5a_webOnly =
    web.rows.length > 0 && web.rows.every((r) => r.kind === '书签' || r.kind === '历史');
  evidence.checks.V5a_webZeroIpc =
    evidence.calls.ai === beforeWeb.ai && evidence.calls.library === beforeWeb.library;

  const lib = await run('library', 'V5a');
  evidence.library = lib;
  evidence.checks.V5a_libraryOnly = lib.rows.length > 0 && lib.rows.every((r) => r.kind === '文献');

  evidence.aiMode = 'no-session';
  const denied = await run('conv', 'V5a');
  evidence.denied = denied;
  evidence.checks.V5a_noSessionEmpty =
    denied.rows.length === 0 && String(denied.empty).includes('没有找到相关结果');
  evidence.checks.V5a_noSessionNoToast =
    denied.toastShown === false && !String(denied.toast).includes('搜索失败');

  evidence.aiMode = 'hang';
  const timedOut = await run('conv', 'V5a');
  evidence.timedOut = timedOut;
  evidence.checks.V5a_timeoutEmpty =
    timedOut.rows.length === 0 && String(timedOut.empty).includes('没有找到相关结果');
  evidence.checks.V5a_timeoutNoToast =
    timedOut.toastShown === false && !String(timedOut.toast).includes('搜索失败');

  writeFileSync(join(UD, 'v5a-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks);
  for (const [k, v] of checks) console.log('[v5a-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const ok = checks.length > 0 && checks.every(([, v]) => v === true);
  console.log('[v5a-ui] ' + (ok ? 'ALL PASS' : 'FAIL') + ` (${checks.filter(([, v]) => v).length}/${checks.length})`);
  app.quit();
  if (!ok) process.exitCode = 1;
}

app.whenReady().then(main).catch((e) => {
  console.error('[v5a-ui] ERR ' + (e?.stack || e));
  app.quit();
  process.exitCode = 1;
});
