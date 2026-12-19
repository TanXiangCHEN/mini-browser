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
  calls: { ai: 0, library: 0, librarySearch: 0, tabContext: 0 },
  compareReadIds: [],
  aiMode: 'success',
  checks: {},
};
let releaseDelayedAi = null;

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
  if (evidence.aiMode === 'delayed') {
    return new Promise((resolve) => {
      releaseDelayedAi = resolve;
    });
  }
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

reg('library:search', (_event, { query, includeNotes } = {}) => {
  evidence.calls.librarySearch += 1;
  evidence.lastLibrarySearch = { query, includeNotes };
  return {
    ok: true,
    query: String(query || ''),
    includeNotes: includeNotes === true,
    engine: 'fts5+like',
    total: 2,
    items: [
      {
        type: 'library',
        paperId: 'p-v5a',
        title: 'V5a 文献检索',
        snippet: '标题命中：V5a',
        why: ['标题命中：V5a'],
        sourceScore: 1,
        at: Date.now(),
      },
      {
        type: 'note',
        paperId: 'p-v5a',
        noteId: 'n-v5a',
        anchor: 'p1-b2-s3',
        title: 'V5a 文献检索',
        snippet: '笔记正文里的 V5a 锚点',
        why: ['正文/元数据命中：V5a'],
        sourceScore: 0.85,
        at: Date.now(),
      },
    ],
  };
});

reg('reader:tab-context', (_event, { tabId, expectedUrl } = {}) => {
  evidence.calls.tabContext += 1;
  evidence.compareReadIds.push(String(tabId || ''));
  if (!expectedUrl) return { ok: false, reason: 'url-mismatch' };
  return {
    ok: true,
    tabId: String(tabId || ''),
    url: String(expectedUrl),
    title: String(tabId || ''),
    text: '这是 ' + tabId + ' 的正文内容，用于逐字核对读取边界。',
    chars: 24,
    truncated: false,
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

  const tabs = await js(
    `Array.from(document.querySelectorAll('#aiSearchTabs [data-ai-search-scope]')).map(b => b.dataset.aiSearchScope)`,
  );
  evidence.tabs = tabs;
  evidence.checks.V5a_tabs = [
    'all',
    'web',
    'library',
    'conv',
    'group',
    'artifact',
    'workspace',
  ].every((s) => Array.isArray(tabs) && tabs.includes(s));

  const themes = await js(`(async () => {
    const expectedTotal =
      Object.prototype.hasOwnProperty.call(SKINS, 'shanhai') ? 30 : 29;
    const expectedInitialPanes =
      Object.prototype.hasOwnProperty.call(SKINS, 'shanhai') ? 1 : 0;
    const initialExternalPanes = document.querySelectorAll('.skin8-page').length;
    const initialSkinStyles = document.querySelectorAll('link[data-skin-style]').length;
    const keys = Object.keys(SKINS);
    const failures = [];
    for (const key of keys) {
      try {
        await applySkin(key, { save: false });
        const actual = document.documentElement.dataset.skin || 'default';
        if (actual !== key) failures.push(key + ':data-skin=' + actual);
        const group = MB_SKIN_REGISTRY.groupFor(key);
        if (group) {
          const entry = MB_SKIN_REGISTRY.GROUPS[group];
          const paneSelector =
            group === 'auroraPage' ? '#auroraStart' : '[data-ts="' + key + '"]';
          if (entry.script && !document.querySelector(paneSelector)) {
            failures.push(key + ':missing-pane');
          }
          const link = document.querySelector('link[data-skin-style="' + group + '"]');
          if (!link) failures.push(key + ':missing-style');
        }
      } catch (error) {
        failures.push(key + ':throw:' + String(error && error.message || error));
      }
    }
    await applySkin('default', { save: false });
    return {
      total: keys.length,
      expectedTotal,
      expectedInitialPanes,
      initialExternalPanes,
      initialSkinStyles,
      loadedStyles: document.querySelectorAll('link[data-skin-style]').length,
      loadedGroups: [...new Set(Array.from(document.querySelectorAll('link[data-skin-style]')).map((link) => link.dataset.skinStyle))],
      finalSkin: document.documentElement.dataset.skin || 'default',
      failures,
    };
  })()`);
  evidence.themes = themes;
  evidence.checks.Themes_29_lazy =
    themes.total === themes.expectedTotal &&
    themes.initialExternalPanes === themes.expectedInitialPanes &&
    themes.initialSkinStyles === 0 &&
    themes.loadedStyles === 5 &&
    themes.finalSkin === 'default' &&
    themes.failures.length === 0;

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
          snippet: (r.querySelector('.ai-search__snippet') || {}).textContent || '',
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
    kinds.includes('书签') &&
    kinds.includes('历史') &&
    kinds.includes('文献') &&
    kinds.includes('任务');
  evidence.checks.V5a_explainableRanking =
    kinds.includes('书签') &&
    kinds.includes('历史') &&
    kinds.includes('文献') &&
    kinds.includes('笔记') &&
    kinds.includes('任务') &&
    all.rows.some((r) => String(r.snippet).includes('来源：'));

  // 层一不等待远程：AI IPC 挂起时，历史/书签仍必须在一帧左右出现。
  evidence.aiMode = 'delayed';
  releaseDelayedAi = null;
  const partial = await js(`(() => {
    document.getElementById('aiSearchList').replaceChildren();
    const started = performance.now();
    window.__v5aDelayedSearch = runAiSearch('V5a');
    return {
      elapsed: performance.now() - started,
      rows: Array.from(document.querySelectorAll('.ai-search__item')).map((r) =>
        (r.querySelector('.ai-search__kind') || {}).textContent || '',
      ),
    };
  })()`);
  for (let i = 0; i < 10 && !releaseDelayedAi; i += 1) await sleep(10);
  evidence.localBeforeRemote = partial;
  evidence.checks.V5a_localBeforeRemote =
    partial.elapsed < 100 &&
    partial.rows.length >= 2 &&
    partial.rows.every((kind) => kind === '书签' || kind === '历史');

  if (releaseDelayedAi) {
    releaseDelayedAi({
      ok: true,
      query: 'V5a',
      scope: 'all',
      items: [{ type: 'conv', convId: CONV.id, title: 'V5a AI 任务', snippet: '延迟回包' }],
      truncated: false,
    });
  }
  const delayed = await js(`window.__v5aDelayedSearch.then(() => ({
    rows: Array.from(document.querySelectorAll('.ai-search__item')).map((r) =>
      (r.querySelector('.ai-search__kind') || {}).textContent || '',
    ),
  }))`);
  evidence.delayed = delayed;
  evidence.checks.V5a_delayedMerged =
    delayed.rows.includes('文献') && delayed.rows.includes('任务');

  const beforeWeb = { ...evidence.calls };
  evidence.aiMode = 'success';
  const web = await run('web', 'V5a');
  evidence.web = web;
  evidence.checks.V5a_webOnly =
    web.rows.length > 0 && web.rows.every((r) => r.kind === '书签' || r.kind === '历史');
  evidence.checks.V5a_webZeroIpc =
    evidence.calls.ai === beforeWeb.ai &&
    evidence.calls.library === beforeWeb.library &&
    evidence.calls.librarySearch === beforeWeb.librarySearch &&
    evidence.calls.tabContext === beforeWeb.tabContext;

  const lib = await run('library', 'V5a');
  evidence.library = lib;
  evidence.checks.V5a_libraryOnly =
    lib.rows.length > 0 && lib.rows.every((r) => r.kind === '文献' || r.kind === '笔记');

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

  // Task 9：显式勾选 2–4 页，未勾选页 / 无痕页不得进入读取 IPC；先预览再发送。
  const compareOpen = await js(`(() => {
    state.tabs = [
      { id: 't1', kind: 'page', url: 'https://a.test/', title: '对比页 A', active: true },
      { id: 't2', kind: 'page', url: 'https://b.test/', title: '对比页 B' },
      { id: 't3', kind: 'page', url: 'https://c.test/', title: '未勾选页 C' },
      { id: 'inc', kind: 'page', url: 'https://d.test/', title: '无痕页', incognito: true }
    ];
    openAiChat();
    document.getElementById('aiCompare').click();
    const boxes = Array.from(document.querySelectorAll('[data-ai-compare-id]'));
    boxes[0].click();
    boxes[1].click();
    document.querySelector('[data-ai-compare-act="read"]').click();
    return { candidates: boxes.map((b) => b.getAttribute('data-ai-compare-id')) };
  })()`);
  await sleep(300);
  const comparePreview = await js(`(() => {
    const node = document.getElementById('aiComparePreview');
    const send = document.querySelector('#aiComparePanel [data-ai-compare-act="send"]');
    return {
      text: node ? node.textContent : '',
      sendDisabled: send ? send.disabled : true,
      panelOpen: (() => {
        const panel = document.getElementById('aiComparePanel');
        return !!panel && panel.hidden === false;
      })(),
    };
  })()`);
  evidence.compare = {
    open: compareOpen,
    preview: comparePreview,
    readIds: evidence.compareReadIds,
  };
  evidence.checks.Task9_explicitSelection =
    compareOpen.candidates.join(',') === 't1,t2,t3' &&
    evidence.compareReadIds.join(',') === 't1,t2';
  evidence.checks.Task9_preview =
    comparePreview.panelOpen === true &&
    comparePreview.sendDisabled === false &&
    String(comparePreview.text).includes('2/2') &&
    String(comparePreview.text).includes('tokens') &&
    String(comparePreview.text).includes('[1]') &&
    String(comparePreview.text).includes('[2]') &&
    String(comparePreview.text).includes('未勾选页面不会被读取');

  writeFileSync(join(UD, 'v5a-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  const checks = Object.entries(evidence.checks);
  for (const [k, v] of checks) console.log('[v5a-ui] ' + (v ? 'PASS' : 'FAIL') + ' ' + k);
  const ok = checks.length > 0 && checks.every(([, v]) => v === true);
  console.log(
    '[v5a-ui] ' +
      (ok ? 'ALL PASS' : 'FAIL') +
      ` (${checks.filter(([, v]) => v).length}/${checks.length})`,
  );
  app.quit();
  if (!ok) process.exitCode = 1;
}

app
  .whenReady()
  .then(main)
  .catch((e) => {
    console.error('[v5a-ui] ERR ' + (e?.stack || e));
    app.quit();
    process.exitCode = 1;
  });
