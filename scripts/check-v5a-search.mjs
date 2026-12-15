#!/usr/bin/env node
/**
 * V5a 门禁：跨源搜索合流边界。
 *
 * 硬约束：
 *   - 历史/书签只在渲染层过滤，零新 IPC、零主进程改动；
 *   - 文献与 AI 内部只复用 library:list / aichat:search，超时/NO_SESSION 降级为空；
 *   - 笔记不进查询条件，不碰 queryParser 评分，不把 eval:search:gate 拉进 fast；
 *   - 新增网页/文献页签，但跨源只固定分组，不做跨源分数比较。
 *
 * 纯静态，零网络 / 零 Electron / 零浏览器。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');

const app = read('app.js');
const preload = read('electron/preload.cjs');
const wire = read('electron/aichat/wire.mjs');
const main = read('electron/main.mjs');
const scholar = read('electron/scholar/store.mjs');
const pkg = read('package.json');
const verify = read('scripts/verify-all.mjs');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
    console.log('  PASS ' + name);
  } catch (e) {
    failures.push(name + '：' + e.message);
    console.error('  FAIL ' + name + ' — ' + e.message);
  }
}
function slice(text, from, to) {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a + 1);
  if (a < 0 || b < 0) return '';
  return text.slice(a, b);
}

const v5a = slice(app, '/* V5a：跨源搜索合流', 'function openAiSearch()');
const localWeb = slice(v5a, 'function v5aLocalWebItems(', 'async function v5aLibraryItems(');
const renderSearch = slice(app, 'function renderAiSearchResults(r)', 'function aiSearchMove(delta)');
const runSearch = slice(app, 'async function runAiSearch(q)', 'async function openAiSearchResult(it)');
const openResult = slice(app, 'async function openAiSearchResult(it)', 'function bindAiSearch()');
const where = slice(scholar, 'function buildWhere(query, tag)', '/** C3：总数用于分页');

console.log('[v5a] 跨源搜索合流静态门禁');

check('app.js：V5a 常量齐备（单源 8 / 总量 24 / 超时 450ms / 扫描上限）', () => {
  for (const key of [
    'V5A_SOURCE_LIMIT = 8',
    'V5A_TOTAL_LIMIT = 24',
    'V5A_IPC_TIMEOUT_MS = 450',
    'V5A_LOCAL_SCAN',
  ]) {
    if (!app.includes(key)) throw new Error('缺 ' + key);
  }
});

check('app.js：四个合流函数齐备', () => {
  for (const fn of [
    'function v5aWithTimeout(',
    'function v5aTerms(',
    'function v5aLocalWebItems(',
    'async function v5aLibraryItems(',
    'async function v5aAiItems(',
  ]) {
    if (!app.includes(fn)) throw new Error('缺 ' + fn);
  }
});

check('层一：历史/书签在渲染层直筛，本地函数内零 omnibox / 零 IPC', () => {
  if (!localWeb.includes('state.history')) throw new Error('未读 state.history');
  if (!localWeb.includes('state.bookmarks')) throw new Error('未读 state.bookmarks');
  if (/omnibox|ipcRenderer|invoke\(/.test(localWeb)) throw new Error('层一混入 IPC');
});

check('UI：网页/文献页签与占位文案已扩展', () => {
  if (!app.includes('data-ai-search-scope="web"')) throw new Error('缺网页页签');
  if (!app.includes('data-ai-search-scope="library"')) throw new Error('缺文献页签');
  if (!app.includes('搜索历史 / 书签 / 文献')) throw new Error('placeholder 未更新');
});

check('渲染：历史/书签/文献三类来源标签与打开动作齐备', () => {
  for (const key of ["history: '历史'", "bookmark: '书签'", "library: '文献'"]) {
    if (!app.includes(key)) throw new Error('缺标签 ' + key);
  }
  if (!openResult.includes('openUrl(it.url)')) throw new Error('网页结果未接 openUrl');
  if (!openResult.includes('openPaperView(it.paperId)')) throw new Error('文献结果未接 openPaperView');
});

check('渲染：本地结果 snippet 为纯文本，不二次猜命中位置', () => {
  if (!renderSearch.includes('document.createTextNode(snippetText)')) {
    throw new Error('本地 snippet 未走纯文本');
  }
  if (!renderSearch.includes('V5a：本地结果的高亮只落在标题上')) throw new Error('缺高亮纪律注释');
});

check('合流：固定顺序 web → library → AI，且 seq 守卫丢弃迟回', () => {
  if (!runSearch.includes('...web.items, ...library.items, ...ai.items')) {
    throw new Error('跨源顺序不对');
  }
  if (!/seq !== aiSearchSeq/.test(runSearch)) throw new Error('缺 seq 守卫');
  if (!runSearch.includes('Promise.all([')) throw new Error('层二未并行');
});

check('降级：NO_SESSION / 超时 / 异常都走空结果，不弹 toast', () => {
  if (!v5a.includes("code: 'TIMEOUT'")) throw new Error('超时未降级');
  if (!v5a.includes("code: 'ERROR'")) throw new Error('异常未降级');
  if (!v5a.includes('r.ok === false')) throw new Error('拒绝态未降级');
  if (/toast\(/.test(runSearch)) throw new Error('runAiSearch 内出现 toast');
});

check('通道：只复用既有 aiChatSearch / libraryList，不新增历史/书签/笔记 IPC', () => {
  if (!preload.includes('aiChatSearch:')) throw new Error('preload 缺 aiChatSearch');
  if (!preload.includes('libraryList:')) throw new Error('preload 缺 libraryList');
  if (!wire.includes('"aichat:search"')) throw new Error('wire 缺 aichat:search');
  if (!read('electron/scholar/main-wire.mjs').includes('register("library:list"')) {
    throw new Error('wire 缺 library:list');
  }
  for (const bad of ['history:list', 'bookmarks:list', 'notes:search', 'aichat:history-search']) {
    if (preload.includes(bad) || wire.includes(bad)) throw new Error('出现新通道 ' + bad);
  }
});

check('主进程：main.mjs 零 V5a 改动', () => {
  if (/v5a|V5a|V5A/.test(main)) throw new Error('main.mjs 混入 V5a');
});

check('笔记：library:list 查询条件不含 note，渲染层也不读 papers.note', () => {
  if (/note/i.test(where)) throw new Error('buildWhere 混入 note');
  if (!v5a.includes('笔记不进条件')) throw new Error('缺笔记排除声明');
  if (/papers\.note|libraryNote|note-add/.test(v5a)) throw new Error('V5a 块触碰笔记');
});

check('评分：V5a 不碰 queryParser 评分排序', () => {
  if (/queryParser|parseQuery|scoreQuery/.test(v5a)) throw new Error('V5a 混入 queryParser');
});

check('门禁：静态 + UI 双门禁已接入 fast 档，eval:search:gate 仍不在 fast', () => {
  if (!pkg.includes('"v5a:search:check"')) throw new Error('package.json 缺静态脚本');
  if (!pkg.includes('"v5a:ui:check"')) throw new Error('package.json 缺 UI 脚本');
  if (!verify.includes("name: 'v5a:search:check'")) throw new Error('verify-all 缺静态门禁');
  if (!verify.includes("name: 'v5a:ui:check'")) throw new Error('verify-all 缺 UI 门禁');
  if (verify.includes("name: 'eval:search:gate'")) throw new Error('夜测门禁被拉进 fast');
});

if (failures.length) {
  console.error(`[v5a] ${failures.length}/${total} 项失败：`);
  for (const f of failures) console.error('  · ' + f);
  process.exit(1);
}
console.log(`[v5a] ${total}/${total} 通过 · 跨源搜索边界自洽`);
