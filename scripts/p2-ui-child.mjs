/**
 * P2 UI 回读 · Electron 子进程
 *
 * 加载真实渲染层，用最小 IPC stub 注入定时任务 / 委派事件，回读真实 DOM。
 * 同时把前端可见的工具名与后端纯模块对照，防两处漂移。
 * 这是 DOM 回读，不是真人点击或模型链路验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P2_ROOT;
const UD = process.env.P2_UD;
const log = (m) => console.log('[p2-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, events: [], stubCalls: {} };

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

const JOBS = [
  {
    id: 'j1', name: '工作日系统检查', plugin: 'sys-check', cmd: 'system',
    enabled: true, nextAt: Date.now() + 3600000, lastStatus: 'done',
    schedule: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'Asia/Shanghai' },
  },
  {
    id: 'j2', name: '周报汇总', plugin: 'doc-tools', cmd: 'pdf',
    enabled: false, nextAt: 0, lastStatus: 'pending',
    schedule: { kind: 'every', everyMs: 604800000 },
  },
];
const ARTIFACTS = [
  { id: 'art-1', title: '委派报告', kind: 'report', status: 'pending', taskId: 'c1', sourceLabel: 'delegate', createdAt: 1, updatedAt: 1, versions: [{ version: 1 }] },
];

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

  for (const name of [
    'aichat:config-get', 'aichat:state', 'aichat:usage-summary', 'aichat:list',
    'cli:state', 'memory:list', 'skills:list', 'aichat:conv-list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], conversations: [], items: [] }));
  }
  registerUiHandler('automation:list', () => JOBS);
  registerUiHandler('automation:stats', () => ({ ok: true, total: 2, max: 50 }));
  registerUiHandler('automation:history', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:notify-state', () => ({ ok: true, enabled: false, supported: true }));
  registerUiHandler('aichat:notify-set', (event, arg) => {
    evidence.stubCalls.notifySet = arg;
    return { ok: true, enabled: !!arg?.enabled };
  });
  registerUiHandler('aichat:delegate-stop', (event, arg) => {
    evidence.stubCalls.delegateStop = arg;
    return { ok: true, runId: arg?.runId };
  });
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: ARTIFACTS }));
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '预览正文', truncated: false }));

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
  evidence.checks.panelOpened = opened === true;
  log('AI 面板打开：' + opened);
  await sleep(300);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // ---- P2-B：自动化面板 + 任务列表 + 通知开关 ----
  await readJS("(() => { document.querySelector('#aiAutoToggle')?.click(); return true; })()");
  await sleep(600);
  const auto = await readJS(`(() => {
    const box = document.querySelector('#aiAutoPanel');
    const sw = document.querySelector('#aiAutoNotify');
    if (!box) return { found: false };
    return {
      found: true, opened: !box.hidden,
      rows: box.querySelectorAll('.ai-auto-item').length,
      text: box.textContent || '',
      switchFound: !!sw, checked: sw ? sw.checked : null,
    };
  })()`);
  evidence.checks.auto = auto;
  evidence.checks.autoPanelOpened = auto.found && auto.opened === true;
  evidence.checks.autoRowsPass =
    auto.found && auto.rows === 2 && auto.text.includes('工作日系统检查') && auto.text.includes('周报汇总');
  evidence.checks.notifySwitchPass =
    auto.switchFound === true && auto.checked === false && auto.text.includes('默认关闭');
  log('自动化面板：' + JSON.stringify(auto));

  // 通知开关显式打开 → stub 收到 enabled=true + 面板文案更新
  await readJS(`(() => {
    const sw = document.querySelector('#aiAutoNotify');
    if (!sw) return false;
    sw.checked = true;
    sw.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(600);
  const notifyText = await readJS(
    "(() => { const b = document.querySelector('#aiAutoPanel'); return b ? b.textContent : ''; })()",
  );
  evidence.checks.notifyTogglePass =
    evidence.stubCalls.notifySet?.enabled === true && notifyText.includes('本机通知已开启');
  log('通知开关：' + JSON.stringify(evidence.stubCalls.notifySet));

  // ---- P2-A：委派卡片（running → done → failed）----
  win.webContents.send('omnibox:aichat-event', {
    type: 'delegate', runId: 'run-abc123456', status: 'running',
    summary: '正在拆解竞品分析任务', artifactIds: ['art-1'],
  });
  await sleep(300);
  const running = await readJS(`(() => {
    const el = document.querySelector('.ai-delegate');
    if (!el) return { found: false };
    return {
      found: true, text: el.textContent || '',
      state: el.querySelector('.ai-delegate__state')?.textContent || '',
      stop: !!el.querySelector('.ai-delegate__stop'),
      arts: el.querySelectorAll('.ai-delegate__arts button').length,
    };
  })()`);
  evidence.checks.delegateRunning = running;
  evidence.checks.delegateCardPass =
    running.found && running.text.includes('run-abc12345') &&
    running.text.includes('正在拆解竞品分析') && running.state === '进行中' &&
    running.stop === true && running.arts === 1;
  log('委派卡片（进行中）：' + JSON.stringify(running));

  // 产物按钮 → 复用 P0-B 产物面板
  await readJS("(() => { document.querySelector('.ai-delegate__arts button')?.click(); return true; })()");
  await sleep(500);
  const artifact = await readJS(`(() => {
    const box = document.querySelector('#aiArtifactPanel');
    return { found: !!box, opened: box ? !box.hidden : false, rows: box ? box.querySelectorAll('.ai-artifact__row').length : 0 };
  })()`);
  evidence.checks.artifact = artifact;
  evidence.checks.artifactJumpPass = artifact.found && artifact.opened === true && artifact.rows >= 1;
  log('产物跳转：' + JSON.stringify(artifact));

  // done → 完成、停止按钮消失
  win.webContents.send('omnibox:aichat-event', {
    type: 'delegate', runId: 'run-abc123456', status: 'done',
    summary: '竞品分析已完成，3 项产物', artifactIds: ['art-1'],
  });
  await sleep(300);
  const done = await readJS(`(() => {
    const el = document.querySelector('.ai-delegate');
    if (!el) return { found: false };
    return { found: true, state: el.querySelector('.ai-delegate__state')?.textContent || '', stop: !!el.querySelector('.ai-delegate__stop') };
  })()`);
  evidence.checks.delegateDone = done;
  evidence.checks.delegateDonePass = done.found && done.state === '完成' && done.stop === false;
  log('委派卡片（完成）：' + JSON.stringify(done));

  // failed → 明确「未成功」，不给假完成
  win.webContents.send('omnibox:aichat-event', {
    type: 'delegate', runId: 'run-abc123456', status: 'failed',
    summary: '子任务超时：TIMEOUT', artifactIds: [],
  });
  await sleep(300);
  const failed = await readJS(`(() => {
    const el = document.querySelector('.ai-delegate');
    if (!el) return { found: false };
    return { found: true, state: el.querySelector('.ai-delegate__state')?.textContent || '', text: el.textContent || '' };
  })()`);
  evidence.checks.delegateFailed = failed;
  evidence.checks.delegateFailPass =
    failed.found && failed.state === '未成功' && failed.text.includes('TIMEOUT');
  log('委派卡片（失败）：' + JSON.stringify(failed));

  // 停止按钮：用新的 runId 造一张 running 卡片再点停止
  win.webContents.send('omnibox:aichat-event', {
    type: 'delegate', runId: 'run-stop9999', status: 'running', summary: '正在执行', artifactIds: [],
  });
  await sleep(250);
  await readJS("(() => { const cards = [...document.querySelectorAll('.ai-delegate')]; const card = cards[cards.length - 1]; card?.querySelector('.ai-delegate__stop')?.click(); return true; })()");
  await sleep(300);
  evidence.checks.delegateStopPass = evidence.stubCalls.delegateStop?.runId === 'run-stop9999';
  log('停止委派：' + JSON.stringify(evidence.stubCalls.delegateStop));

  // ---- P2-B：创建定时任务的动作气泡 + 跳转 ----
  win.webContents.send('omnibox:aichat-event', {
    type: 'action', phase: 'run', title: '创建定时任务 · 工作日检查',
  });
  await sleep(200);
  win.webContents.send('omnibox:aichat-event', {
    type: 'action', phase: 'ok', title: '创建定时任务 · 工作日检查',
  });
  await sleep(300);
  const action = await readJS(`(() => {
    const acts = [...document.querySelectorAll('.ai-action')];
    const el = acts[acts.length - 1];
    if (!el) return { found: false };
    return { found: true, jump: !!el.querySelector('.ai-action-jump'), text: el.textContent || '' };
  })()`);
  evidence.checks.action = action;
  evidence.checks.actionJumpPass = action.found && action.jump && action.text.includes('创建定时任务');
  log('动作气泡：' + JSON.stringify(action));

  await readJS("(() => { const acts = [...document.querySelectorAll('.ai-action')]; acts[acts.length - 1]?.querySelector('.ai-action-jump')?.click(); return true; })()");
  await sleep(350);
  const reopened = await readJS(
    "(() => { const b = document.querySelector('#aiAutoPanel'); return b ? !b.hidden : false; })()",
  );
  evidence.checks.actionJumpPass = evidence.checks.actionJumpPass && reopened === true;

  // ---- 前后端工具契约一致（防漂移）----
  const { AUTOMATION_TOOL_NAMES } = await import(
    pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'automation-tools.mjs')).href
  );
  const { MAX_DELEGATE_GOAL } = await import(
    pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'delegate.mjs')).href
  );
  const backend = [...AUTOMATION_TOOL_NAMES].join(',');
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'aichat', 'session.mjs'), 'utf8');
  evidence.checks.toolContract = { backend, goalLimit: MAX_DELEGATE_GOAL };
  evidence.checks.toolContractPass =
    backend === 'automation_list,automation_create,automation_pause,automation_run,automation_history' &&
    MAX_DELEGATE_GOAL === 300 &&
    src.includes('name: "delegate"') && src.includes('AUTOMATION_TOOL_DEFS');
  log('工具契约：' + JSON.stringify(evidence.checks.toolContract));

  const shot = await win.webContents.capturePage().catch(() => null);
  if (shot) fs.writeFileSync(path.join(UD, 'p2-ui-shot.png'), shot.toPNG());

  const keys = [
    'panelOpened', 'autoPanelOpened', 'autoRowsPass', 'notifySwitchPass',
    'notifyTogglePass', 'delegateCardPass', 'delegateDonePass', 'delegateFailPass',
    'delegateStopPass', 'artifactJumpPass', 'actionJumpPass', 'toolContractPass',
  ];
  const allPass = keys.every((k) => evidence.checks[k] === true);
  evidence.allPass = allPass;
  fs.writeFileSync(path.join(UD, 'p2-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('验收：' + (allPass ? 'ALL PASS' : 'FAIL ' + JSON.stringify(evidence.checks)));
  app.exit(allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p2-ui] 子进程异常：' + (e?.stack || e));
  fs.writeFileSync(
    path.join(UD || process.cwd(), 'p2-ui-evidence.json'),
    JSON.stringify({ checks: {}, allPass: false, error: String(e?.stack || e) }, null, 2),
  );
  app.exit(1);
}));
