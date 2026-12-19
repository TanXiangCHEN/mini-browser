#!/usr/bin/env node
/**
 * V5a 门禁：跨源搜索合流边界。
 *
 * 硬约束（Task 9 后）：
 *   - 历史/书签只在渲染层过滤，零新 IPC、零主进程改动；
 *   - 文献与笔记经只读 library:search（includeNotes 显式打开），AI 仍走 aichat:search；
 *   - 保留 library:list 兼容回退，但不再把笔记塞进旧查询条件；
 *   - 跨源保留来源标签，按可解释相关度混排，每条结果带 sourceScore / why；
 *   - 不碰 queryParser 评分，不把 eval:search:gate 拉进 fast。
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
const searchModel = read('app/search-model.cjs');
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
const renderSearch = slice(
  app,
  'function renderAiSearchResults(r)',
  'function aiSearchMove(delta)',
);
const runSearch = slice(
  app,
  'async function runAiSearch(q)',
  'async function openAiSearchResult(it)',
);
const openResult = slice(app, 'async function openAiSearchResult(it)', 'function bindAiSearch()');
const where = slice(scholar, 'function buildWhere(query, tag)', 'Task 9：本地资料全文检索');

console.log('[v5a] 跨源搜索合流静态门禁');

check('app.js：V5a 常量齐备（单源 8 / 总量 24 / 超时 450ms）', () => {
  for (const key of ['V5A_SOURCE_LIMIT = 8', 'V5A_TOTAL_LIMIT = 24', 'V5A_IPC_TIMEOUT_MS = 450']) {
    if (!app.includes(key)) throw new Error('缺 ' + key);
  }
  if (app.includes('V5A_LOCAL_SCAN')) throw new Error('仍保留逐键扫描上限常量');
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

check('层一：复用预计算索引，本地函数内零原始扫描 / 零 IPC', () => {
  if (!localWeb.includes('MB_SEARCH.searchLocalIndex(getLocalSearchIndex()')) {
    throw new Error('未复用统一搜索模型');
  }
  if (/state\.(history|bookmarks)/.test(localWeb)) throw new Error('层一仍直接扫描 state 数组');
  if (/omnibox|ipcRenderer|invoke\(/.test(localWeb)) throw new Error('层一混入 IPC');
});

check('模型脚本先于 app.js 加载，且 index.html 仍在包内', () => {
  const html = read('index.html');
  const modelAt = html.indexOf('app/search-model.cjs');
  const appAt = html.indexOf('src="app.js"');
  if (modelAt < 0) throw new Error('未加载 search-model.cjs');
  if (appAt < 0 || modelAt > appAt) throw new Error('模型脚本加载顺序错误');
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
  if (!openResult.includes('openPaperView(it.paperId)'))
    throw new Error('文献结果未接 openPaperView');
});

check('渲染：本地结果 snippet 为纯文本，不二次猜命中位置', () => {
  if (!renderSearch.includes('document.createTextNode(snippetText)')) {
    throw new Error('本地 snippet 未走纯文本');
  }
  if (!renderSearch.includes('V5a：本地结果的高亮只落在标题上')) throw new Error('缺高亮纪律注释');
});

check('合流：来源标签保留、可解释混排，且 seq 守卫丢弃迟回', () => {
  if (!runSearch.includes('...web.items, ...library.items, ...ai.items')) {
    throw new Error('跨源输入不完整');
  }
  if (!runSearch.includes('MB_SEARCH.rankCrossSource(')) {
    throw new Error('未按可解释相关度混排');
  }
  if (!searchModel.includes('sourceScore') || !searchModel.includes('why.push(')) {
    throw new Error('排序模型缺来源分或命中原因');
  }
  if (!renderSearch.includes("note: '笔记'")) throw new Error('缺笔记来源标签');
  if (!renderSearch.includes('it.why')) throw new Error('UI 未展示命中原因');
  if (!/seq !== aiSearchSeq/.test(runSearch)) throw new Error('缺 seq 守卫');
  if (!runSearch.includes('Promise.all([')) throw new Error('层二未并行');
});

check('合流：层一在等待 Promise.all 前绘制', () => {
  const firstPaint = runSearch.indexOf('paint();');
  const firstAwait = runSearch.indexOf('await Promise.all([');
  if (firstPaint < 0) throw new Error('缺独立 paint()');
  if (firstAwait < 0) throw new Error('缺 Promise.all');
  if (firstPaint > firstAwait) throw new Error('层一仍被远程 Promise 阻塞');
});

check('降级：NO_SESSION / 超时 / 异常都走空结果，不弹 toast', () => {
  if (!v5a.includes("code: 'TIMEOUT'")) throw new Error('超时未降级');
  if (!v5a.includes("code: 'ERROR'")) throw new Error('异常未降级');
  if (!v5a.includes('r.ok === false')) throw new Error('拒绝态未降级');
  if (/toast\(/.test(runSearch)) throw new Error('runAiSearch 内出现 toast');
});

check('通道：AI 走 aichat:search，本地走 library:search，旧 library:list 仅回退', () => {
  if (!preload.includes('aiChatSearch:')) throw new Error('preload 缺 aiChatSearch');
  if (!preload.includes('librarySearch:')) throw new Error('preload 缺 librarySearch');
  if (!preload.includes('libraryList:')) throw new Error('preload 缺 libraryList 回退');
  if (!wire.includes('"aichat:search"')) throw new Error('wire 缺 aichat:search');
  const scholarWire = read('electron/scholar/main-wire.mjs');
  if (!scholarWire.includes('register("library:search"')) throw new Error('wire 缺 library:search');
  if (!scholarWire.includes('register("library:list"'))
    throw new Error('wire 缺 library:list 回退');
  if (!scholarWire.includes('includeNotes: includeNotes === true')) {
    throw new Error('includeNotes 未做显式布尔校验');
  }
  for (const bad of ['history:list', 'bookmarks:list', 'notes:search', 'aichat:history-search']) {
    if (preload.includes(bad) || wire.includes(bad) || scholarWire.includes(bad)) {
      throw new Error('出现新通道 ' + bad);
    }
  }
});

check('主进程：main.mjs 零 V5a 改动', () => {
  if (/v5a|V5a|V5A/.test(main)) throw new Error('main.mjs 混入 V5a');
});

check('笔记：只在 library:search 里显式搜正文，旧 buildWhere 不混入 note', () => {
  if (/note/i.test(where)) throw new Error('buildWhere 混入 note');
  if (!v5a.includes('includeNotes: true')) throw new Error('未显式开启笔记检索');
  if (!v5a.includes('librarySearch(')) throw new Error('未复用 library:search');
  if (!scholar.includes('library_fts') || !scholar.includes('CREATE VIRTUAL TABLE')) {
    throw new Error('store 缺笔记 FTS 索引');
  }
  if (!scholar.includes('includeNotes: includeNotes === true')) {
    throw new Error('store 未做 includeNotes 显式校验');
  }
  if (/papers\.note|note-add/.test(v5a)) throw new Error('V5a 块绕开受控检索通道');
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
