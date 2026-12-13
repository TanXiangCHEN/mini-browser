/**
 * L5 交付文档卡片 · Electron 子进程真机回读
 * 验证：
 *   1) doc_save 登记成功后，最后一条 AI 回答下方出现 .ai-deliverables 卡片
 *   2) 每条产物有「打开」「预览」按钮，点击预览会把结果区切到产物页并展开
 *   3) doc_save 类型的 artifact 事件也触发自动预览（此前只认 doc_export）
 * 口径：DOM / computed-style 回读 + 按钮点击后的状态，不是真人观感。
 * 注：产物登记链路另由 Node 装配探针验证；这里 stub artifact-list 返回模拟的已登记产物。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L5_ROOT;
const UD = process.env.L5_UD;
const log = (m) => console.log('[l5-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), root: ROOT, checks: {} };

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

const CONV = { id: 'c1', title: 'L5 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L5 验收', workEnabled: false }, conversations: [CONV] });
// 模拟修复后产物登记成功的两条产物（source=doc_save，与真实链路一致）
const ARTIFACTS = [
  { id: 'af-test-1', title: 'CET4翻译重点名词整理.docx', kind: 'report', source: 'doc_save', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save' }] },
  { id: 'af-test-2', title: 'CET4翻译重点动词整理.docx', kind: 'report', source: 'doc_save', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save' }] },
];

async function main() {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list']) {
    registerUiHandler(name, () => ({ ok: true, connections: [], items: [] }));
  }
  registerUiHandler('aichat:state', state);
  registerUiHandler('aichat:conv-list', state);
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:conv-group', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  registerUiHandler('aichat:group-create', () => ({ ok: true }));
  registerUiHandler('aichat:group-action', () => ({ ok: true }));
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: ARTIFACTS }));
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '# 探针产物预览内容' }));
  registerUiHandler('aichat:artifact-open', () => ({ ok: true, name: 'probe.docx', path: 'D:\\probe.docx' }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  const opened = await readJS("(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()");
  evidence.checks.panelOpened = opened === true;
  await sleep(200);

  // 注入两轮对话：最后一条 AI 回答下方应挂交付卡片
  await readJS(`(() => {
    if (typeof handleAiChatEvent === 'function') {
      handleAiChatEvent({ type: 'user', convId: 'c1', text: '请生成名词整理文档' });
      handleAiChatEvent({ type: 'done', convId: 'c1', text: '已整理好名词文档。', turnId: 't1' });
      handleAiChatEvent({ type: 'user', convId: 'c1', text: '还有哪些坑' });
      handleAiChatEvent({ type: 'done', convId: 'c1', text: '至此四份文档已成体系，需要的话我可以再做一页总卡。', turnId: 't2' });
    }
  })()`);
  await sleep(600);

  // ---------- L5-1：卡片挂在最后一条 AI 回答，且只有一份 ----------
  const card = await readJS(`(() => {
    const hosts = document.querySelectorAll('.ai-deliverables[data-deliverables="1"]');
    const allRows = [...document.querySelectorAll('.ai-log .rt-bubble-row:not(.right):not(.ai-thinking-row)')];
    const lastRow = allRows[allRows.length - 1];
    const inLast = !!(lastRow && lastRow.querySelector('.ai-deliverables[data-deliverables="1"]'));
    const cards = hosts[0] ? hosts[0].querySelectorAll('.ai-deliverable') : [];
    const names = [...cards].map((c) => c.querySelector('.ai-deliverable__name')?.textContent || '');
    return { hostCount: hosts.length, inLast, cardCount: cards.length, names, hidden: hosts[0]?.hidden };
  })()`);
  evidence.card = card;
  evidence.checks.L5_cardOnLastAnswer = card.hostCount === 1 && card.inLast === true;
  evidence.checks.L5_twoDeliverables = card.cardCount === 2 && card.hidden === false;
  evidence.checks.L5_namesShown = card.names.some((n) => n.includes('名词')) && card.names.some((n) => n.includes('动词'));
  log('交付卡片：' + JSON.stringify(card));

  // ---------- L5-2：每条产物带打开/预览按钮 ----------
  const btns = await readJS(`(() => {
    const acts = document.querySelectorAll('.ai-deliverables .ai-deliverable__act');
    const texts = [...acts].map((b) => b.textContent);
    return { total: acts.length, hasOpen: texts.includes('打开'), hasPreview: texts.includes('预览') };
  })()`);
  evidence.btns = btns;
  evidence.checks.L5_openAndPreviewButtons = btns.total >= 4 && btns.hasOpen && btns.hasPreview;
  log('按钮：' + JSON.stringify(btns));

  // ---------- L5-3：点击「预览」→ 结果区切产物页并展开 ----------
  const previewClicked = await readJS(`(() => {
    const btn = [...document.querySelectorAll('.ai-deliverables .ai-deliverable__act')].find((b) => b.textContent === '预览');
    if (!btn) return 'NO_BTN';
    try { btn.click(); return 'CLICKED'; } catch (e) { return 'ERR:' + e.message; }
  })()`);
  await sleep(500);
  const previewState = await readJS(`(() => {
    const tabOn = !!document.querySelector('[data-dock-tab="artifact"].on');
    const pane = document.querySelector('#aiArtifactPreview');
    return { tabOn, previewShown: !!(pane && !pane.hidden), previewText: pane?.textContent?.slice(0, 60) || '' };
  })()`);
  evidence.preview = { previewClicked, ...previewState };
  evidence.checks.L5_previewOpensDock = previewClicked === 'CLICKED' && previewState.tabOn && previewState.previewShown;
  log('预览：' + JSON.stringify(evidence.preview));

  // ---------- L5-4：doc_save 类型 artifact 事件触发自动预览 ----------
  // 先把预览收起，再发 doc_save 事件，看是否自动重新展开
  await readJS(`(() => { const pane = document.querySelector('#aiArtifactPreview'); if (pane) pane.hidden = true; })()`);
  await readJS(`(() => {
    if (typeof handleAiChatEvent === 'function')
      handleAiChatEvent({ type: 'artifact', convId: 'c1', artifactId: 'af-test-1', title: '自动预览验证', kind: 'report', source: 'doc_save', turnId: 't2' });
  })()`);
  await sleep(600);
  const autoPreview = await readJS(`(() => {
    const pane = document.querySelector('#aiArtifactPreview');
    return { shown: !!(pane && !pane.hidden), text: pane?.textContent?.slice(0, 60) || '' };
  })()`);
  evidence.autoPreview = autoPreview;
  evidence.checks.L5_docSaveAutoPreview = autoPreview.shown === true;
  log('doc_save 自动预览：' + JSON.stringify(autoPreview));

  fs.writeFileSync(path.join(UD, 'l5-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[l5-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'l5-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
