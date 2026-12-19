/**
 * V5c + Task 9 门禁：AI 侧栏三态 + 显式多页对比。
 *
 * 契约九条：
 *   1) 三态取值只有 collapsed / preview / work，单一真相源
 *   2) 三态落在 .ai-main 的 data-ai-side；不得占用 data-ai-state（运行动效用）
 *   3) preview 态只隐藏消息流与上下文行，切回不重建 DOM
 *   4) 对比按钮只打开勾选面板，不足两页只 toast，不发消息
 *   5) 只读取勾选页：无痕/隐藏/起始页不在候选，未勾选页不调用读取 IPC
 *   6) 发送前预览页面、字符数、估算 token、引文与隐私提示
 *   7) 对比复用既有 aiChatSendCurrent，不发裸 IPC
 *   8) 新增样式零硬编码字号 / 圆角
 *   9) 新增 reader:tab-context 经 registerUiHandler，内容视图白名单未扩张
 *
 * 纯静态、零网络、零 Electron。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');
const sideModel = read('app/ai-side-model.cjs');
const controller = read('app/ai-ui-controller.cjs');
const main = read('electron/main.mjs');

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

check('三态取值唯一，单一真相源', () => {
  if (!/const MODES = Object\.freeze\(\['collapsed', 'preview', 'work'\]\)/.test(sideModel)) {
    throw new Error('三态常量不是 collapsed/preview/work');
  }
  if (!/const MODES = Object\.freeze\(\['collapsed', 'preview', 'work'\]\)/.test(sideModel)) {
    throw new Error('模型三态不完整');
  }
  if (app.includes('AI_SIDE_MODES')) throw new Error('app 仍复制三态枚举');
  if (!/let aiSideMode = 'work'/.test(app)) throw new Error('默认态应为 work');
  if (app.includes('function currentAiSideMode')) throw new Error('当前侧栏态仍复制在 app.js');
  if (
    !controller.includes(
      'deps.sideModel.effectiveSideMode(deps.getStoredSideMode(), deps.isOpen())',
    )
  )
    throw new Error('collapsed 未由模型按侧栏开合推导');
});

check('三态落在 data-ai-side，不占用运行动效的 data-ai-state', () => {
  const apply = fnBody('applyAiSideMode');
  if (!apply.includes('aiUiController.applySideMode()')) throw new Error('未复用侧栏控制器');
  if (!controller.includes('main.dataset.aiSide = current'))
    throw new Error('缺 data-ai-side 写入');
  if (apply.includes('aiState')) throw new Error('不得改写 data-ai-state（运行动效态）');
  // 运行动效态仍在：模板 idle 兜底 + 状态机三值
  if (!app.includes('data-ai-state="idle"')) throw new Error('丢失 ai-main 的 idle 兜底');
  const motion = fnBody('syncAiChatMotionState');
  if (!motion.includes("'streaming' : 'thinking'")) throw new Error('运行动效状态机被改');
  const cssSide = /\.ai-main\[data-ai-side='preview'\]/.test(css);
  if (!cssSide) throw new Error('缺少 preview 态样式');
});

check('preview 只收起消息流与上下文行', () => {
  const at = css.indexOf(".ai-main[data-ai-side='preview']");
  if (at < 0) throw new Error('缺 preview 规则');
  // 只取这一条规则的文本：at 之后第一个右括号就是规则结束
  const block = css.slice(at, css.indexOf('}', at) + 1);
  if (!block.includes('.ai-log')) throw new Error('preview 未收起消息流');
  if (!block.includes('.ai-context-line')) throw new Error('preview 未收起上下文行');
  if (/ai-quick|ai-inputbar|ai-composer/.test(block)) throw new Error('preview 不得隐藏输入区');
  if (!block.includes('display: none')) throw new Error('缺隐藏声明');
});

check('开合与切换都经 applyAiSideMode，不重建面板', () => {
  const open = fnBody('openAiChat');
  if (!open.includes('applyAiSideMode()')) throw new Error('openAiChat 未同步侧栏态');
  if (!open.includes('ensureAiSideControls()')) throw new Error('openAiChat 未挂事件委托');
  const close = fnBody('closeAiChat');
  if (!close.includes('applyAiSideMode()')) throw new Error('closeAiChat 未同步侧栏态');
  if (app.includes('function setAiSideMode')) throw new Error('三态切换仍复制在 app.js');
  if (controller.includes('renderAiChatPanel')) throw new Error('切换三态不应重建面板');
  if (!/function setSideMode\([\s\S]{0,900}?return applySideMode\(\)/.test(controller)) {
    throw new Error('控制器切换未落属性');
  }
});

check('头部三态按钮与对比 chip 存在', () => {
  const panel = app.slice(
    app.indexOf('function renderAiChatPanel'),
    app.indexOf('async function aiChatSendCurrent'),
  );
  if (!panel.includes('id="aiSideMode"')) throw new Error('缺侧栏三态按钮');
  if (!panel.includes('data-ai-side-act="toggle"')) throw new Error('缺 toggle 动作标记');
  if (!panel.includes('id="aiCompare"')) throw new Error('缺对比 chip');
  if (!panel.includes('data-ai-side-act="compare"')) throw new Error('缺 compare 动作标记');
  if (!panel.includes('data-ai-state="idle"')) throw new Error('模板 idle 兜底被顶掉');
});

check('事件委托幂等（static #chatSide 上只绑一次）', () => {
  const body = fnBody('ensureAiSideControls');
  if (!body.includes('aiUiController.bindSideControls()')) throw new Error('未复用控制器');
  if (!controller.includes("side.dataset.sideCtl === '1'")) throw new Error('缺幂等守卫');
  if (!controller.includes("side.dataset.sideCtl = '1'")) throw new Error('缺幂等标记');
  if (!controller.includes('addEventListener')) throw new Error('缺委托绑定');
});

function controllerFn(name) {
  const at = controller.indexOf(`function ${name}(`);
  const asyncAt = controller.indexOf(`async function ${name}(`);
  const start = at >= 0 ? at : asyncAt;
  if (start < 0) throw new Error(`缺控制器函数 ${name}`);
  const rest = controller.slice(start + 10);
  const next = /\n\s*(?:async\s+)?function\s+/.exec(rest);
  return next ? controller.slice(start, start + 10 + next.index) : controller.slice(start);
}

check('对比按钮只打开勾选面板，不足两页只 toast 不发消息', () => {
  const body = controllerFn('runCompare');
  if (!body.includes('candidates.length < 2')) throw new Error('缺候选页门槛');
  if (!body.includes('toast(') || !body.includes('return')) throw new Error('不足两页未提前提示');
  if (body.includes('deps.sendCurrent()')) throw new Error('点对比不应直接发送');
  if (!controller.includes('function ensureComparePanel()')) throw new Error('缺显式勾选面板');
  if (!app.includes('data-ai-side-act="compare"')) throw new Error('对比入口被移除');
});

check('只读取勾选页，未勾选页不调用读取 IPC', () => {
  const body = controllerFn('readCompareContexts');
  if (!body.includes('Array.from(compareSelected)')) throw new Error('未把勾选集合投影给模型');
  if (!body.includes('deps.sideModel.selectComparisonPages(')) throw new Error('未复用勾选投影');
  if (!body.includes('omni.extractTabContext(')) throw new Error('未走受信 UI 读取通道');
  if (!body.includes('expectedUrl: page.url')) throw new Error('缺 URL 二次校验');
  if (!sideModel.includes('tab.incognito === true')) throw new Error('无痕标签未被排除');
  if (!sideModel.includes('tab.hidden === true')) throw new Error('隐藏标签未被排除');
  if (!sideModel.includes('MAX_COMPARE_PAGES = 4')) throw new Error('四页上限缺失');
  if (controller.includes('selectComparisonPages(deps.getState().tabs, 3)')) {
    throw new Error('仍按旧逻辑自动取前三页');
  }
});

check('发送前展示字符数、估算 token、引文与隐私提示', () => {
  if (!controller.includes('preview.estimatedTokens')) throw new Error('缺 token 预览');
  if (!controller.includes('page.chars')) throw new Error('缺逐页字符数');
  if (!controller.includes('preview.citations')) throw new Error('缺引文编号');
  if (!controller.includes('preview.privacy')) throw new Error('缺隐私提示');
  if (!controller.includes('preview.failed')) throw new Error('失败页未点名');
  if (!sideModel.includes('buildComparisonPreview(')) throw new Error('缺预览模型');
  if (!sideModel.includes('未勾选页面不会被读取')) throw new Error('隐私口径不完整');
  if (!sideModel.includes('引用规则：用 [1] / [2]')) throw new Error('提示词缺引用边界');
});

check('对比复用既有发送，不发裸 IPC 也不拼 HTML', () => {
  const body = controllerFn('sendCompare');
  if (!body.includes('deps.sendCurrent()')) throw new Error('未注入既有发送函数');
  if (app.includes('function runAiCompare')) throw new Error('对比逻辑仍复制在 app.js');
  if (/ipcRenderer|sendSync|innerHTML|outerHTML/.test(body))
    throw new Error('对比不得直连通道或拼 HTML');
  if (app.includes('ipcRenderer')) throw new Error('渲染层不得直连 ipcRenderer');
});

check('样式零硬编码字号 / 圆角', () => {
  const at = css.indexOf(".ai-main[data-ai-side='preview']");
  const block = css.slice(at, css.indexOf('}', at) + 1);
  if (/font-size:\s*\d/.test(block)) throw new Error('硬编码字号');
  if (/border-radius:\s*\d/.test(block)) throw new Error('硬编码圆角');
  if (!css.includes('.ai-compare-panel')) throw new Error('缺显式勾选面板样式');
});

check('新增读取通道走 registerUiHandler，内容视图白名单未扩张', () => {
  if (!main.includes('"reader:tab-context"')) throw new Error('main.mjs 缺读取通道');
  if (!/registerUiHandler\(\s*\n\s*"reader:tab-context"/.test(main)) {
    throw new Error('读取通道未走 registerUiHandler');
  }
  const preload = read('electron/preload.cjs');
  if (!preload.includes('extractTabContext:')) throw new Error('preload 未暴露 extractTabContext');
  const guard = read('test/ipcSenderGuard.test.ts');
  if (guard.includes("'reader:tab-context'")) throw new Error('内容视图白名单不应扩张');
});

if (failures.length) {
  console.error(`[ai-side] ${total - failures.length}/${total} 通过`);
  for (const f of failures) console.error('  FAIL  ' + f);
  process.exit(1);
}
console.log(`[ai-side] ${total}/${total} 通过`);
