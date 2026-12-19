/**
 * V5a 门禁：首页本地搜索优先。
 *
 * 契约四条：
 *   1) 层 1 零 IPC（历史/书签在渲染层过滤），层 2 只复用既有两条通道
 *   2) 先出本地再补远程；任何通道异常都当空结果，不弹错
 *   3) 提交路径零改动（本地结果只是旁路展示）
 *   4) 只就地 patch 独立容器，不进骨架缓存
 *
 * 纯静态、零网络、零 Electron。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
  }
}

function fnBody(name) {
  const at = app.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`缺少函数 ${name}`);
  const candidates = [
    app.indexOf('\nfunction ', at + 10),
    app.indexOf('\nasync function ', at + 10),
  ].filter((n) => n > 0);
  const end = candidates.length ? Math.min(...candidates) : -1;
  return end > 0 ? app.slice(at, end) : app.slice(at, at + 4000);
}

check('层 1：预计算索引两源，输入查询零 IPC', () => {
  const body = fnBody('localSearchRows');
  const index = fnBody('getLocalSearchIndex');
  if (!body.includes('MB_SEARCH.searchLocalIndex(')) throw new Error('未复用统一搜索模型');
  if (/for\s*\([^)]*(state\.(bookmarks|history))/.test(body)) {
    throw new Error('输入查询仍在逐条扫描原始数组');
  }
  if (!index.includes('state.bookmarks') || !index.includes('state.history')) {
    throw new Error('索引构建未读取两源');
  }
  if (body.includes('omnibox') || body.includes('ipcRenderer')) {
    throw new Error('层 1 不该碰 IPC');
  }
  return true;
});

check('层 2：只复用既有两条通道', () => {
  const body = fnBody('localSearchRemote');
  if (!body.includes('omni.aiChatSearch(')) throw new Error('缺 aichat:search');
  if (!body.includes('omni.libraryList(')) throw new Error('缺 library:list');
  if (!body.includes("scope: 'conv'")) throw new Error('会话检索应显式限定 scope=conv');
  if (app.includes('ipcRenderer')) throw new Error('渲染层不得直连 ipcRenderer');
  return true;
});

check('先出本地，再补远程（不等待 IPC 才显示）', () => {
  const body = fnBody('scheduleLocalSearch');
  const localAt = body.indexOf('renderLocalResults(el, localSearchRows(q), q)');
  const awaitAt = body.indexOf('await localSearchRemote(q)');
  if (localAt < 0) throw new Error('缺本地首屏渲染');
  if (awaitAt < 0) throw new Error('缺远程补全');
  if (localAt > awaitAt) throw new Error('顺序反了：本地结果被 IPC 阻塞');
  return true;
});

check('防抖 180ms + 最小 2 字', () => {
  if (!/LOCAL_DEBOUNCE\s*=\s*180/.test(app)) throw new Error('防抖不是 180ms');
  if (!/LOCAL_MIN_CHARS\s*=\s*2/.test(app)) throw new Error('最小字数不是 2');
  const body = fnBody('scheduleLocalSearch');
  if (!body.includes('clearTimeout(')) throw new Error('缺防抖清理');
  if (!body.includes('q.length < LOCAL_MIN_CHARS')) throw new Error('缺长度门槛');
  return true;
});

check('过期结果丢弃（序号守卫）', () => {
  const body = fnBody('scheduleLocalSearch');
  if (!body.includes('seq !== localSearchSeq')) throw new Error('缺过期丢弃');
  return true;
});

check('通道异常一律当空，不弹错', () => {
  const body = fnBody('localSearchRemote');
  if (!body.includes('.catch(() => null)')) throw new Error('缺异常兜底');
  if (!body.includes('Array.isArray(')) throw new Error('缺返回形态守卫');
  if (/alert\(|toastError|showError/.test(body)) throw new Error('不得向用户抛错');
  return true;
});

check('硬上限 + 各源限额，不无限渲染', () => {
  if (!/LOCAL_MAX_ROWS\s*=\s*9/.test(app)) throw new Error('缺总量上限');
  const body = fnBody('localSearchRows');
  if (!/kind:\s*'bookmark'[\s\S]{0,80}?limit:\s*3/.test(body)) {
    throw new Error('缺书签单源限额');
  }
  if (!body.includes('historyCount >= 3')) throw new Error('缺历史单源限额');
  return true;
});

check('索引懒构建，历史/书签写入后显式失效', () => {
  const getter = fnBody('getLocalSearchIndex');
  if (!getter.includes('if (!localSearchIndexCache)')) throw new Error('索引未懒构建');
  const invalidations = (app.match(/invalidateLocalSearchIndex\(\);/g) || []).length;
  if (invalidations < 7) throw new Error('变更点失效覆盖不足：' + invalidations);
  if (!/function recordHistory[\s\S]{0,500}?invalidateLocalSearchIndex\(\)/.test(app)) {
    throw new Error('历史写入未失效索引');
  }
  if (!/function toggleBookmark[\s\S]{0,900}?invalidateLocalSearchIndex\(\)/.test(app)) {
    throw new Error('书签切换未失效索引');
  }
});

check('提交路径零改动', () => {
  const at = app.indexOf("page.querySelector('#startForm').addEventListener('submit'");
  if (at < 0) throw new Error('未找到提交处理');
  const block = app.slice(at, at + 700);
  if (/LocalSearch|localSearch|lbLocal/.test(block)) throw new Error('提交分支混入本地检索');
  if (!block.includes('handleScholarCommand(')) throw new Error('学术分支丢失');
  if (!block.includes('navigateActiveUrl(url)')) throw new Error('导航分支丢失');
  return true;
});

check('不进骨架缓存，只 patch 独立容器', () => {
  const at = app.indexOf('const startPageSig = JSON.stringify([');
  if (at < 0) throw new Error('未找到 startPageSig');
  const block = app.slice(at, app.indexOf(']);', at) + 3);
  for (const bad of ['lbLocal', 'localSearch', 'LOCAL_']) {
    if (block.includes(bad)) throw new Error('startPageSig 混入 ' + bad);
  }
  if (!app.includes("const localBox = page.querySelector('#lbLocal')"))
    throw new Error('未就地取容器');
  return true;
});

check('三类结果接既有入口，且不复用 data-url', () => {
  const at = app.indexOf("if (kind === 'url' && btn.dataset.locUrl)");
  if (at < 0) throw new Error('缺 url 分支');
  const block = app.slice(at, at + 420);
  if (!block.includes('openUrl(')) throw new Error('url 未接 openUrl');
  if (!block.includes('switchAiConversation(')) throw new Error('conv 未接会话切换');
  if (!block.includes('openPaperView(')) throw new Error('paper 未接论文视图');
  const render = fnBody('renderLocalResults');
  if (render.includes('data-url=')) throw new Error('不得复用 data-url（会被既有导航绑定抢走）');
  if (!render.includes('data-loc-url=')) throw new Error('应使用 data-loc-url');
  return true;
});

check('样式零硬编码，复用既有卡片', () => {
  const at = css.indexOf('.lb__local {');
  if (at < 0) throw new Error('缺 .lb__local 样式');
  const block = css.slice(at, css.indexOf('.lb__local-empty', at) + 160);
  if (/font-size:\s*\d/.test(block)) throw new Error('硬编码字号');
  if (/border-radius:\s*\d/.test(block)) throw new Error('硬编码圆角');
  if (!block.includes('var(--fs-xs)')) throw new Error('字号未走 token');
  const render = fnBody('renderLocalResults');
  if (!render.includes('lb__recent') || !render.includes('lb__rec')) {
    throw new Error('未复用既有卡片类');
  }
  return true;
});

check('笔记检索明确不在范围内', () => {
  const body = fnBody('localSearchRemote');
  if (/note|笔记/.test(body)) throw new Error('笔记检索应留到后续版本');
  return true;
});

if (failures.length) {
  console.error(`[local-first] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[local-first] ${total}/${total} 通过`);
