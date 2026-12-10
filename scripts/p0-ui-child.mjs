/**
 * P0 UI 回读 · Electron 子进程
 *
 * 加载真实渲染层，但不注册真实 aichat 后端；用最小 IPC stub 注入 3 条不同状态对话与
 * 2 条产物（doc_save / apply_patch），回读真实 DOM 状态。
 * 这是 DOM 回读，不是真人点击或模型链路验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P0_ROOT;
const UD = process.env.P0_UD;
const log = (m) => console.log('[p0-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, events: [] };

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

const CONVS = {
  activeId: 'c2',
  conversations: [
    { id: 'c2', title: '待确认任务', status: 'waiting', stopped: false, running: false, workEnabled: true, messageCount: 3, taskGroup: '调研', tags: [], usage: { prompt: 10, completion: 5, calls: 1 }, linkedTabs: [] },
    { id: 'c1', title: '进行中任务', status: 'running', stopped: false, running: true, workEnabled: true, messageCount: 2, taskGroup: '', tags: [], usage: { prompt: 8, completion: 4, calls: 1 }, linkedTabs: [] },
    { id: 'c3', title: '已完成任务', status: 'done', stopped: false, running: false, workEnabled: false, messageCount: 6, taskGroup: '', tags: [], usage: { prompt: 0, completion: 0, calls: 0 }, linkedTabs: [] },
  ],
  active: { id: 'c2', title: '待确认任务', running: false, workEnabled: true, messageCount: 3 },
};

const ARTIFACTS = [
  { id: 'art-doc', title: '调研报告', kind: 'report', status: 'pending', taskId: 'c2', sourceLabel: 'doc_save', createdAt: 3, updatedAt: 3, versions: [{ version: 1, source: 'doc_save' }] },
  { id: 'art-patch', title: '补丁：demo.txt', kind: 'text', status: 'pending', taskId: 'c2', sourceLabel: '轮次 t1', createdAt: 2, updatedAt: 2, versions: [{ version: 1, source: 'apply_patch' }] },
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
    'cli:state', 'memory:list', 'skills:list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], conversations: [], items: [] }));
  }
  registerUiHandler('aichat:conv-list', () => CONVS);
  registerUiHandler('aichat:conv-patch', () => ({ ok: true }));
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: ARTIFACTS }));
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '预览正文', truncated: false }));
  registerUiHandler('aichat:artifact-review', () => ({ ok: true, status: 'accepted' }));
  registerUiHandler('aichat:doc-pick-save', () => ({ ok: true, canceled: true }));
  registerUiHandler('aichat:doc-export', () => ({ ok: true }));
  registerUiHandler('workbench:artifact-export', () => ({ ok: true, content: 'x' }));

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
  await sleep(400);

  const readJS = (js) => win.webContents.executeJavaScript(js);
  await readJS('refreshAiChatConvs()');
  await sleep(200);

  // ---- P0-A：历史状态筛选 + 状态标签 + 归档按钮 ----
  const status = await readJS(`(() => {
    const sel = document.querySelector('#aiHistoryStatus');
    const rows = () => [...document.querySelectorAll('.ai-history__row')];
    const before = rows().length;
    const runningRow = rows().find(r => (r.textContent || '').includes('进行中任务'));
    const archive = runningRow ? runningRow.querySelector('[data-archive]') : null;
    const archiveDisabled = archive ? archive.disabled : null;
    if (!sel) return { found: false };
    sel.value = 'waiting';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const after = rows();
    return {
      found: true,
      before,
      after: after.length,
      label: after[0] ? after[0].textContent : '',
      archiveDisabled,
      options: [...sel.options].map(o => o.value),
    };
  })()`);
  evidence.checks.status = status;
  evidence.checks.statusFilterPass =
    status.found && status.before === 3 && status.after === 1 &&
    status.label.includes('待确认') && status.options.includes('archived');
  log('状态筛选：' + JSON.stringify(status));

  evidence.checks.archivePass = status.archiveDisabled === true;
  log('归档按钮（running 禁用）：' + evidence.checks.archivePass);

  // 恢复全部状态，供后续产物面板回读使用
  await readJS(`(() => {
    const sel = document.querySelector('#aiHistoryStatus');
    if (sel) { sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    return true;
  })()`);

  // ---- P0-B：产物事件卡片 ----
  win.webContents.send('omnibox:aichat-event', {
    type: 'artifact', convId: 'c2', artifactId: 'art-doc',
    title: '调研报告', kind: 'report', source: 'doc_save',
  });
  await sleep(250);
  const eventCard = await readJS(`(() => {
    const log = document.querySelector('#aiChatLog');
    return { found: !!log, text: log ? log.textContent : '' };
  })()`);
  evidence.checks.eventCard = eventCard;
  evidence.checks.artifactEventPass = eventCard.found && eventCard.text.includes('已生成产物：调研报告');
  log('产物事件卡片：' + JSON.stringify(eventCard));

  // ---- P0-B：产物 / 变更面板 ----
  await readJS(`(() => {
    const btn = document.querySelector('#aiArtifactToggle');
    if (btn) btn.click();
    return true;
  })()`);
  await sleep(400); // 等异步 aichat:artifact-list 回填
  const artifact = await readJS(`(() => {
    const box = document.querySelector('#aiArtifactPanel');
    if (!box) return { found: false };
    return {
      found: true,
      opened: !box.hidden,
      rows: box.querySelectorAll('.ai-artifact__row').length,
      tabs: [...box.querySelectorAll('[data-artifact-tab]')].map(b => b.textContent),
    };
  })()`);
  evidence.checks.artifact = artifact;
  evidence.checks.artifactTogglePass = artifact.found && artifact.opened === true;
  evidence.checks.artifactRowsPass = artifact.found && artifact.rows === 2 && artifact.tabs.join() === '产物,变更';
  log('产物面板：' + JSON.stringify(artifact));

  const changes = await readJS(`(() => {
    const box = document.querySelector('#aiArtifactPanel');
    const tab = box && box.querySelector('[data-artifact-tab="changes"]');
    if (!tab) return { found: false };
    tab.click();
    return { found: true, clicked: true };
  })()`);
  await sleep(300);
  const changesRead = await readJS(`(() => {
    const box = document.querySelector('#aiArtifactPanel');
    if (!box) return { rows: -1 };
    const rows = [...box.querySelectorAll('.ai-artifact__row')];
    const first = rows[0] || null;
    const acts = first ? [...first.querySelectorAll('[data-artifact-review], [data-artifact-rollback]')].map(b => b.textContent) : [];
    return { rows: rows.length, acts };
  })()`);
  evidence.checks.changes = { ...changes, ...changesRead };
  evidence.checks.changesPass =
    changes.found && changesRead.rows === 1 &&
    ['接受', '拒绝', '去回退'].every((t) => changesRead.acts.includes(t));
  log('变更页签：' + JSON.stringify(evidence.checks.changes));

  // ---- 互斥：打开 usage 面板时产物面板自动关闭 ----
  const mutual = await readJS(`(() => {
    const usage = document.querySelector('#aiUsageToggle');
    const art = document.querySelector('#aiArtifactPanel');
    if (!usage || !art) return { found: false };
    const before = !art.hidden;
    usage.click();
    return { found: true, before, after: art.hidden };
  })()`);
  evidence.checks.mutual = mutual;
  evidence.checks.mutualExclusionPass = mutual.found && mutual.before === true && mutual.after === true;
  log('浮层互斥：' + JSON.stringify(mutual));

  const shot = await win.webContents.capturePage().catch(() => null);
  if (shot) fs.writeFileSync(path.join(UD, 'p0-ui-shot.png'), shot.toPNG());

  const keys = [
    'panelOpened', 'statusFilterPass', 'archivePass', 'artifactTogglePass',
    'artifactRowsPass', 'changesPass', 'artifactEventPass', 'mutualExclusionPass',
  ];
  const allPass = keys.every((k) => evidence.checks[k] === true);
  evidence.allPass = allPass;
  fs.writeFileSync(path.join(UD, 'p0-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('验收：' + (allPass ? 'ALL PASS' : 'FAIL ' + JSON.stringify(evidence.checks)));
  app.exit(allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p0-ui] FATAL ' + (e?.stack || e));
  app.exit(2);
}));
