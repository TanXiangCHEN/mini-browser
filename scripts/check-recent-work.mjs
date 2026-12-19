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
const workspaceModel = read('app/workspace-model.cjs');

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

// ---- V5b：顶栏「研究 / 任务」一级入口 -----------------------------------------
check('顶栏有研究/任务两条入口，且只开抽屉', () => {
  if (!/data-start-jump="scholar"[\s\S]{0,120}data-start-jump="manager"/.test(app)) {
    throw new Error('顶栏缺研究/任务入口');
  }
  if (
    !/page\.querySelectorAll\('\[data-start-jump\]'\)[\s\S]{0,160}openDrawer\(btn\.dataset\.startJump\)/.test(
      app,
    )
  ) {
    throw new Error('入口未接 openDrawer');
  }
  return true;
});

check('未新增 data-start-view 第四态（守 applyStartView 门禁）', () => {
  const values = [...app.matchAll(/data-start-view="([a-z]+)"/g)].map((m) => m[1]);
  const uniq = [...new Set(values)].sort().join(',');
  if (uniq !== 'ai,browse,workbench') throw new Error('三态取值漂移：' + uniq);
  return true;
});

check('入口样式只用 token，且窄屏隐藏', () => {
  const at = css.indexOf('.start__jump {');
  if (at < 0) throw new Error('缺 .start__jump 样式');
  const block = css.slice(at, css.indexOf('.start__mode {', at));
  if (/font-size:\s*\d/.test(block)) throw new Error('硬编码字号');
  if (/border-radius:\s*\d/.test(block)) throw new Error('硬编码圆角');
  if (!block.includes('var(--r-pill)') || !block.includes('var(--fs-xs)')) {
    throw new Error('未走既有 token');
  }
  if (!/@media \(max-width: 900px\)[\s\S]{0,200}\.start__jump \{\s*display: none;/.test(css)) {
    throw new Error('窄屏未隐藏入口');
  }
  return true;
});

// ---- V5b 后半：最近工作卡的归属标签 -------------------------------------------
check('会话行带任务分组与工作区名，任务行带来源插件', () => {
  const body = fnBody('recentWorkRows');
  if (!body.includes('c.taskGroup')) throw new Error('会话行缺 taskGroup');
  if (!body.includes('c.workspaceName')) throw new Error('会话行缺 workspaceName');
  if (!body.includes('j.plugin')) throw new Error('任务行缺 plugin');
  if (!body.includes('metaLine(')) throw new Error('未走统一拼接');
  return true;
});

check('归属标签走 textContent 位，不新增 DOM / 样式', () => {
  const body = fnBody('recentWorkRows');
  if (/<span|class=/.test(body)) throw new Error('数据层不该拼 HTML');
  const render = fnBody('renderRecentWork');
  const classes = [...render.matchAll(/class="([a-z_][a-z0-9_ -]*)"/g)].map((m) => m[1].trim());
  for (const c of classes) {
    if (
      !/^(lb__recent|lb__rec|lb__empty|lb__empty-mark|lb__empty-copy|lb__empty-hint|rr-main|rr-t|rr-u|rr-time|rr-status|rr-fav)$/.test(
        c,
      )
    ) {
      throw new Error('出现未登记的新类 ' + c);
    }
  }
  if (css.includes('.rr-work') || css.includes('.lb__work')) throw new Error('不得新增样式');
  return true;
});

check('归属标签有截断，防单行溢出', () => {
  const at = workspaceModel.indexOf('function metaLine(');
  if (at < 0) throw new Error('缺 metaLine');
  const block = workspaceModel.slice(at, at + 420);
  if (!block.includes('slice(0, limit)') || !block.includes("'…'")) throw new Error('缺截断');
  if (!block.includes('.filter(Boolean)')) throw new Error('缺去空');
  return true;
});

if (failures.length) {
  console.error(`[recent-work] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[recent-work] ${total}/${total} 通过`);
