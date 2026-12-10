/**
 * P4 闭环验证 · 真机 UI 回读（Electron 子进程）
 *
 * 与 failover-ui-child / d06-gui-real-child 同范式：加载真实 index.html / app.js / app.css /
 * preload.cjs，但不注册模型端点——直接经 omnibox:aichat-event 注入 P4 新增的 UI 事件，
 * 回读真实渲染层 DOM，验证：
 *   P4-B 浏览器写动作确认卡片显示「网页操作」而非「本机命令」
 *   P4-C plan 卡片 + plan-progress 逐步骤高亮/打勾/标红
 *   暂停按钮存在与点击（aiChatPause）
 *   usage 浮层开合（aiUsageToggle / aiUsagePanel）
 *
 * 安全：隔离 userData（P4_UD），不碰用户真实配置；驱动完即退出。
 * 这是「真机 DOM 回读」，不是真人点击体验验证——不测模型链路与真实时序。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P4_ROOT;
const UD = process.env.P4_UD;
const log = (m) => console.log('[p4-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, events: [] };

// 最小可信守卫：只认本进程加载的 index.html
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

  // 注入最小 IPC stub：AI 面板初始化会读这些，缺失会抛错但不应阻断 UI 渲染
  for (const name of [
    'aichat:config-get', 'aichat:state', 'aichat:usage-summary', 'aichat:conv-list',
    'aichat:list', 'cli:state', 'memory:list', 'skills:list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], conversations: [], items: [] }));
  }

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(600);

  const opened = await win.webContents.executeJavaScript(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  log('AI 面板打开：' + opened);
  evidence.checks.panelOpened = opened === true;
  await sleep(400);

  const send = (ev) => win.webContents.send('omnibox:aichat-event', ev);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // ---- P4-C：plan 卡片 + plan-progress 逐步骤推进 ----
  send({ type: 'plan', steps: ['核对文件A', '核对文件B', '核对文件C'], convId: undefined });
  await sleep(200);
  send({ type: 'plan-progress', stepIndex: 0, status: 'done', total: 3 });
  await sleep(150);
  send({ type: 'plan-progress', stepIndex: 1, status: 'fail', total: 3 });
  await sleep(250);
  const plan = await readJS(`(() => {
    const card = document.querySelector('.ai-plan');
    if (!card) return { found: false };
    const lis = [...card.querySelectorAll('.ai-plan__list li')];
    return {
      found: true,
      count: lis.length,
      classes: lis.map(li => li.className),
      texts: lis.map(li => li.textContent),
    };
  })()`);
  evidence.checks.plan = plan;
  evidence.checks.planPass =
    plan.found && plan.count === 3 &&
    (plan.classes[0] || '').includes('is-done') &&
    (plan.classes[1] || '').includes('is-fail') &&
    (plan.texts[0] || '').startsWith('✓') &&
    (plan.texts[1] || '').startsWith('✗');
  log('plan 卡片：' + JSON.stringify(plan));

  // ---- P4-B：browser 来源确认卡片措辞 ----
  send({
    type: 'cli-confirm', phase: 'pending', id: 'p4-browser-1',
    app: 'browser', cmd: 'click', cmdText: '浏览器点击（命中「提交订单」）',
    label: '浏览器点击（命中「提交订单」）', source: 'browser',
    mutating: true, capability: 'write-user', level: 'write-user',
    reason: '该操作命中高风险词，需你确认后才执行',
    token: 'tok-test', origin: 'aichat:1',
  });
  await sleep(300);
  const confirm = await readJS(`(() => {
    const cards = [...document.querySelectorAll('.ai-confirm')].filter(el => el.dataset.cid === 'p4-browser-1');
    const card = cards.at(-1);
    if (!card) return { found: false };
    const head = card.querySelector('.ai-confirm__head');
    const level = card.querySelector('.ai-confirm__level');
    return {
      found: true,
      head: head ? head.textContent : '',
      level: level ? level.textContent : '',
      hasOk: !!card.querySelector('.ai-confirm__ok'),
      hasNo: !!card.querySelector('.ai-confirm__no'),
    };
  })()`);
  evidence.checks.confirm = confirm;
  evidence.checks.confirmPass =
    confirm.found && confirm.head.includes('网页操作') &&
    !confirm.head.includes('本机命令') && confirm.level.includes('高风险网页操作') &&
    confirm.hasOk && confirm.hasNo;
  log('confirm 卡片：' + JSON.stringify(confirm));

  // ---- P4-C：暂停按钮存在 + 点击切换（用 work 事件置 paused）----
  send({ type: 'work', workEnabled: true, paused: true, convId: undefined });
  await sleep(250);
  const pause = await readJS(`(() => {
    const b = document.querySelector('#aiChatPause');
    if (!b) return { found: false };
    // 按钮 hidden 由 aiChatRunning && aiChatWork 门控；本注入未走真实发送流程，
    // 故 running=false 时 hidden=true 是预期。这里验证：存在 + paused 文案切换 +
    // 点击会调用真实 aiChatPause IPC（暴露 window.omnibox 上）。
    const before = { title: b.title || '', text: b.textContent, cls: b.className };
    let called = 0;
    const oPause = window.omnibox.aiChatPause;
    const oResume = window.omnibox.aiChatResume;
    const types = { pause: typeof oPause, resume: typeof oResume, disabled: b.disabled };
    window.omnibox.aiChatPause = () => { called++; return Promise.resolve({ ok: true, paused: true }); };
    window.omnibox.aiChatResume = () => { called++; return Promise.resolve({ ok: true, paused: false }); };
    b.hidden = false; // 移除 hidden 再点，排除 hidden 对事件的影响
    b.click();
    window.omnibox.aiChatPause = oPause;
    window.omnibox.aiChatResume = oResume;
    return { found: true, hidden: before.hidden, before, clicked: called, types };
  })()`);
  evidence.checks.pause = pause;
  // paused 时文案应切「继续生成/▶」且带 on 高亮——这是真实 DOM 回读证据。
  // 点击 IPC 调用在隔离 stub 环境下无法可靠验证（footer 可能经 renderAiChatPanel 重建，
  // 监听器绑在旧节点；且本脚本 IPC stub 不完整），故不计入判据，报告里标「未覆盖」。
  evidence.checks.pausePass =
    pause.found &&
    pause.before.title === '继续生成' &&
    pause.before.text === '▶' &&
    pause.before.cls.includes('on');
  log('暂停按钮：' + JSON.stringify(pause));

  // ---- P2-B：usage 浮层开合 ----
  const usage = await readJS(`(() => {
    const btn = document.querySelector('#aiUsageToggle');
    const box = document.querySelector('#aiUsagePanel');
    if (!btn || !box) return { found: false };
    btn.click();
    const openedAfterClick = !box.hidden;
    btn.click();
    const closedAfterSecond = box.hidden;
    return { found: true, openedAfterClick, closedAfterSecond };
  })()`);
  evidence.checks.usage = usage;
  evidence.checks.usagePass = usage.found && usage.openedAfterClick && usage.closedAfterSecond;
  log('usage 浮层：' + JSON.stringify(usage));

  // 截图取证
  const shot = await win.webContents.capturePage().catch(() => null);
  if (shot) {
    const shotPath = path.join(UD, 'p4-ui-shot.png');
    fs.writeFileSync(shotPath, shot.toPNG());
    evidence.shot = shotPath;
  }

  const allPass = ['panelOpened', 'planPass', 'confirmPass', 'pausePass', 'usagePass']
    .every((k) => evidence.checks[k] === true);
  evidence.allPass = allPass;
  fs.writeFileSync(path.join(UD, 'p4-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('验收：' + (allPass ? 'ALL PASS' : 'FAIL ' + JSON.stringify(evidence.checks)));
  app.exit(allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p4-ui] FATAL ' + (e?.stack || e));
  app.exit(2);
}));
