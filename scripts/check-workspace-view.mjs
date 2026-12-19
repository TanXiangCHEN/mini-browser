/**
 * V5d 门禁：工作区聚合视图（只读五桶）。
 *
 * 契约八条：
 *   1) 第三视图 workspace 与 chat / groups 平级，三个挂载点互斥
 *   2) 五桶齐全：标签组 / 资料 / 笔记 / 任务 / 输出
 *   3) 只用既有只读通道（library:list / aichat:conv-list / aichat:asset-list），零新 IPC
 *   4) 标签组完全来自渲染层，零 IPC
 *   5) 单路失败只影响自己那一桶（每路独立 catch + 按桶记失败）
 *   6) 笔记不读正文：只出归属与条数
 *   7) 行点击复用既有入口，不新写导航
 *   8) 每桶有上限、样式零硬编码字号/圆角、未动 main.mjs / preload
 *
 * 纯静态、零网络、零 Electron。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');
const workspaceModel = read('app/workspace-model.cjs');
const aiSideModel = read('app/ai-side-model.cjs');
const controller = read('app/ai-ui-controller.cjs');
const main = read('electron/main.mjs');
const preload = read('electron/preload.cjs');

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

function fnBodyIn(source, name) {
  const at = source.indexOf(`function ${name}(`);
  const alt = source.indexOf(`async function ${name}(`);
  const start = at >= 0 ? at : alt;
  if (start < 0) throw new Error(`缺少函数 ${name}`);
  const after = start + 10;
  const next = /\n\s*(?:async\s+)?function\s+/.exec(source.slice(after));
  const end = next ? after + next.index : -1;
  return end > 0 ? source.slice(start, end) : source.slice(start, start + 6000);
}
const fnBody = (name) => fnBodyIn(app, name);

check('第三视图与三个挂载点齐全', () => {
  if (!app.includes('data-ai-workspace="workspace"')) throw new Error('缺工作区视图按钮');
  for (const id of ['aiWsHost', 'aiWsBody', 'aiWsRefresh', 'aiWsBack']) {
    if (!app.includes(`id="${id}"`)) throw new Error('缺节点 ' + id);
  }
  // 原有两视图不得被顶掉
  for (const keep of [
    'data-ai-workspace="chat"',
    'data-ai-workspace="groups"',
    'id="aiGroupsHost"',
  ])
    if (!app.includes(keep)) throw new Error('原有视图被破坏：' + keep);
});

check('视图取值只有 chat / groups / workspace', () => {
  const body = fnBody('setAiWorkspaceView');
  if (!body.includes('aiUiController.setWorkspaceView(view)')) throw new Error('未复用视图控制器');
  if (!controller.includes('deps.sideModel.normalizeWorkspaceView(view)'))
    throw new Error('未复用视图归一模型');
  if (!aiSideModel.includes("value === 'groups' ? 'groups'")) throw new Error('模型三值归一不完整');
  if (/view === 'research'|view === 'task'/.test(app)) throw new Error('不得偷加第四视图');
});

check('三个挂载点互斥：非当前视图必须隐藏', () => {
  const body = fnBody('setAiWorkspaceView');
  if (!body.includes('aiUiController.setWorkspaceView(view)')) throw new Error('未复用视图控制器');
  if (!controller.includes('groupsHost.hidden = !showGroups'))
    throw new Error('项目群区未按视图隐藏');
  if (!controller.includes('workspaceHost.hidden = !showWorkspace'))
    throw new Error('聚合区未按视图隐藏');
  if (!controller.includes('element.hidden = !showChat')) throw new Error('会话左栏未按视图隐藏');
  if (!css.includes(".ai-shell[data-ai-workspace='workspace'] .ai-main")) {
    throw new Error('聚合视图未让位对话主区');
  }
});

check('面板重建后仍恢复上次视图（不各写一套显隐）', () => {
  const panel = app.slice(
    app.indexOf('function renderAiChatPanel'),
    app.indexOf('async function aiChatSendCurrent'),
  );
  if (!panel.includes("if (aiWorkspaceView !== 'chat') setAiWorkspaceView(aiWorkspaceView);")) {
    throw new Error('重建后未统一走 setAiWorkspaceView');
  }
});

check('五桶齐全，顺序固定', () => {
  const order = ['groups', 'library', 'notes', 'tasks', 'outputs'];
  const at = workspaceModel.indexOf('const SECTIONS = Object.freeze([');
  if (at < 0) throw new Error('缺 workspace-model SECTIONS');
  const block = workspaceModel.slice(at, workspaceModel.indexOf(']);', at));
  let cursor = -1;
  for (const key of order) {
    const i = block.indexOf(`key: '${key}'`);
    if (i < 0) throw new Error('缺桶 ' + key);
    if (i < cursor) throw new Error('桶顺序漂移：' + key);
    cursor = i;
  }
});

check('只复用三条既有权通道，零新 IPC', () => {
  const body = fnBody('renderWorkspaceAgg');
  const loader = fnBodyIn(workspaceModel, 'loadSources');
  for (const api of ['libraryList', 'aiChatConvList', 'aiChatAssetList']) {
    if (!loader.includes(`omni.${api}`)) throw new Error('缺通道 ' + api);
  }
  const calls = loader.match(/omni\.[A-Za-z]+/g) || [];
  const allowed = new Set(['omni.libraryList', 'omni.aiChatConvList', 'omni.aiChatAssetList']);
  for (const c of calls) if (!allowed.has(c)) throw new Error('超出既有通道：' + c);
  if (!body.includes('aiUiController.renderWorkspace()')) throw new Error('渲染层未复用控制器');
  if (!controller.includes('deps.workspaceModel.loadSources('))
    throw new Error('控制器未复用统一加载器');
  if (app.includes('ipcRenderer')) throw new Error('渲染层不得直连 ipcRenderer');
});

check('标签组完全来自渲染层', () => {
  const body = fnBodyIn(workspaceModel, 'groupRows');
  if (!body.includes('tabs') || !body.includes('groups')) throw new Error('缺渲染层输入投影');
  if (/omnibox|ipcRenderer|invoke/.test(body)) throw new Error('标签组不该走 IPC');
});

check('单路失败不拖垮其他桶', () => {
  const body = fnBody('renderWorkspaceAgg');
  const loader = fnBodyIn(workspaceModel, 'loadSources');
  const catches = loader.match(/\.catch\(\(\) => null\)/g) || [];
  if (catches.length < 3) throw new Error('三路应各自兜底，实测 ' + catches.length);
  if (!body.includes('aiUiController.renderWorkspace()')) throw new Error('渲染层未复用控制器');
  if (!workspaceModel.includes('const failed = {')) throw new Error('缺按桶失败投影');
  if (!workspaceModel.includes('groups: false')) throw new Error('标签组不该标失败');
  if (!workspaceModel.includes('读取失败')) throw new Error('失败态缺少提示');
  if (!workspaceModel.includes('其他分区不受影响')) throw new Error('失败态应说明范围');
});

check('笔记只出归属与条数，不读正文', () => {
  const body = fnBodyIn(workspaceModel, 'noteRows');
  if (!body.includes('noteCount')) throw new Error('缺笔记条数');
  if (/\.text\b|note\.text|libraryNoteAdd|library:note/.test(body))
    throw new Error('不得读笔记正文');
  if (body.includes('stats')) throw new Error('正文与统计应分开取');
});

check('每桶有上限，不做全量渲染', () => {
  if (!/const LIMIT = 3/.test(workspaceModel)) throw new Error('缺每桶上限');
  if (!/\.slice\(0, LIMIT\)/.test(workspaceModel)) throw new Error('未按上限截断');
});

check('行点击复用既有入口', () => {
  if (app.includes('function bindWorkspaceAgg')) throw new Error('工作区动作仍复制在 app.js');
  for (const call of [
    'deps.openGroup(',
    'deps.openPaper(',
    'deps.openConversation(',
    'deps.openAssets(',
  ]) {
    if (!controller.includes(call)) throw new Error('缺既有入口 ' + call);
  }
  if (/location\.|window\.open|navigateActiveUrl/.test(controller)) throw new Error('不得另写导航');
  if (!controller.includes("host.dataset.wsCtl === '1'")) throw new Error('委托缺幂等守卫');
});

check('零写入：聚合视图不落盘', () => {
  const bodies = fnBody('renderWorkspaceAgg') + '\n' + workspaceModel + '\n' + controller;
  if (/saveState\(|localStorage\.setItem|\.push\(/.test(bodies)) throw new Error('聚合视图应只读');
  if (/state\.[\w.]+\s*=[^=]/.test(bodies)) throw new Error('不得改写 state');
});

check('样式零硬编码字号 / 圆角', () => {
  const at = css.indexOf('.ai-ws-host {');
  if (at < 0) throw new Error('缺 .ai-ws-host 样式');
  const block = css.slice(at, css.indexOf('/* S4 论文阅读', at));
  if (/font-size:\s*\d/.test(block)) throw new Error('硬编码字号');
  if (/border-radius:\s*\d/.test(block)) throw new Error('硬编码圆角');
  if (!block.includes('var(--fs-')) throw new Error('字号未走 token');
  if (!block.includes('var(--r-')) throw new Error('圆角未走 token');
});

check('视图切换只认按钮，不把 shell 自身算进去', () => {
  // .ai-shell 也有 data-ai-workspace（供 CSS 让位）：按属性选择会连 shell 一起命中，
  // 点主区任意位置都会重跑视图甚至重复拉数据，因此两处都必须显式限定按钮类名。
  if (/querySelectorAll\('\[data-ai-workspace\]'\)/.test(app)) {
    throw new Error('仍存在未限定按钮的选择器（会命中 .ai-shell）');
  }
  const set = fnBody('setAiWorkspaceView');
  if (!set.includes('aiUiController.setWorkspaceView(view)')) {
    throw new Error('切换函数未复用控制器');
  }
  if (!controller.includes("querySelectorAll('.ai-workspace-tab[data-ai-workspace]')")) {
    throw new Error('切换函数未限定按钮');
  }
  const panel = app.slice(
    app.indexOf('function renderAiChatPanel'),
    app.indexOf('async function aiChatSendCurrent'),
  );
  if (!panel.includes("body.querySelectorAll('.ai-workspace-tab[data-ai-workspace]')")) {
    throw new Error('绑定未限定按钮');
  }
});

check('未动主进程与 preload', () => {
  for (const bad of ['aiWsHost', 'aiWsBody', 'renderWorkspaceAgg', 'ws-agg']) {
    if (main.includes(bad)) throw new Error('main.mjs 混入 ' + bad);
    if (preload.includes(bad)) throw new Error('preload 混入 ' + bad);
  }
});

if (failures.length) {
  console.error(`[ws-view] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[ws-view] ${total}/${total} 通过`);
