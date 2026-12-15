/**
 * V2a 门禁：最近工作卡的只读聚合契约。
 *
 * 这个卡片的价值全在「不加东西」：复用三条既有通道、只就地 patch、不进骨架缓存。
 * 任何一条走偏都会变成新 IPC、新样式体系或每次数据到达整页重建，所以逐条钉住。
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

/** 按函数名截取一段源码（到下一个顶层 function 声明为止） */
function fnBody(name) {
  const at = app.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`缺少函数 ${name}`);
  const end = app.indexOf('\nfunction ', at + 10);
  return end > 0 ? app.slice(at, end) : app.slice(at, at + 4000);
}

check('三段函数齐备：recentWorkRows / renderRecentWork / scheduleRecentWork', () => {
  for (const name of ['recentWorkRows', 'renderRecentWork', 'scheduleRecentWork']) fnBody(name);
  return true;
});

check('三源合流：本地历史 + 会话 + 定时任务', () => {
  const body = fnBody('recentWorkRows');
  for (const token of ['state.history', 'recentWorkCache.convs', 'recentWorkCache.jobs']) {
    if (!body.includes(token)) throw new Error('缺数据源 ' + token);
  }
  return true;
});

check('复用既有通道，不新增 IPC', () => {
  if (!app.includes('omni.aiChatConvList(')) throw new Error('未复用 aichat:conv-list');
  if (!app.includes('omni.automationList(')) throw new Error('未复用 automation:list');
  if (app.includes('ipcRenderer')) throw new Error('渲染层不得直连 ipcRenderer');
  return true;
});

check('首屏不 await：空闲后拉取', () => {
  const body = fnBody('scheduleRecentWork');
  if (!body.includes('requestIdleCallback')) throw new Error('缺 requestIdleCallback 空闲调度');
  if (!/function scheduleRecentWork\(el\)/.test(app)) throw new Error('签名不符');
  return true;
});

check('渲染路径同步调用，不阻塞首屏', () => {
  const at = app.indexOf('scheduleRecentWork(workBody)');
  if (at < 0) throw new Error('renderStartPage 未调用 scheduleRecentWork');
  const before = app.slice(Math.max(0, at - 400), at);
  if (/await\s+scheduleRecentWork/.test(before)) throw new Error('不得 await 该调度');
  return true;
});

check('不进骨架缓存：startPageSig 不含最近工作字段', () => {
  const at = app.indexOf('const startPageSig = JSON.stringify([');
  if (at < 0) throw new Error('未找到 startPageSig');
  const block = app.slice(at, app.indexOf(']);', at) + 3);
  for (const bad of ['lbWork', 'recentWork', 'convs', 'jobs']) {
    if (block.includes(bad)) throw new Error('startPageSig 混入 ' + bad + '（会整页重建）');
  }
  return true;
});

check('就地 patch：只写 el.innerHTML，不碰整页', () => {
  const body = fnBody('renderRecentWork');
  if (!body.includes('el.innerHTML')) throw new Error('未就地写容器');
  if (body.includes('page.innerHTML') || body.includes('renderStartPage(')) {
    throw new Error('不得触发整页重建');
  }
  return true;
});

check('60s 内复用缓存，避免每次切回都打 IPC', () => {
  if (!/RECENT_WORK_TTL\s*=\s*60\s*\*\s*1000/.test(app)) throw new Error('TTL 不是 60s');
  const body = fnBody('scheduleRecentWork');
  if (!body.includes('Date.now() - recentWorkCache.at < RECENT_WORK_TTL')) {
    throw new Error('缺缓存命中分支');
  }
  return true;
});

check('不与既有最近访问绑定冲突（用 data-work-url 而非 data-url）', () => {
  const body = fnBody('renderRecentWork');
  if (!body.includes('data-work-url=')) throw new Error('工作卡未使用 data-work-url');
  if (/class="lb__rec"[^>]*data-url=/.test(body)) {
    throw new Error('工作卡不得复用 data-url：会被 .lb__rec[data-url] 重复绑导航');
  }
  return true;
});

check('零新样式：复用 lb__recent / lb__rec / lb__empty', () => {
  const body = fnBody('renderRecentWork');
  for (const cls of ['lb__recent', 'lb__rec', 'lb__empty']) {
    if (!body.includes(cls)) throw new Error('缺既有类 ' + cls);
  }
  if (css.includes('.lb__work')) throw new Error('app.css 出现新增样式 .lb__work');
  return true;
});

check('三类条目的动作各自接既有入口', () => {
  const at = app.indexOf("if (kind === 'url' && btn.dataset.workUrl)");
  if (at < 0) throw new Error('缺 url 分支');
  const block = app.slice(at, at + 420);
  if (!block.includes('openUrl(')) throw new Error('url 未接 openUrl');
  if (!block.includes('switchAiConversation(')) throw new Error('conv 未接会话切换');
  if (!block.includes("openDrawer('manager')")) throw new Error('job 未接任务面板');
  if (/automationRun\(/.test(block)) throw new Error('不得在首页一键直跑高危任务');
  return true;
});

if (failures.length) {
  console.error(`[recent-work] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[recent-work] ${total}/${total} 通过`);
