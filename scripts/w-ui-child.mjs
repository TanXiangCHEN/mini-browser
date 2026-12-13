/**
 * W1/W2/W3 真机 UI 回读 · Electron 子进程
 *
 * 加载真实 index.html / app.js / app.css / preload.cjs，
 * stub 过程记录（带正文 + 长推理）与产物列表（二进制文档），验证：
 *   1) W2：每步「展开详情」显示参数 / 返回正文；长推理「展开全部思考」
 *   2) W3：二进制产物出现「打开」按钮；doc_export artifact 事件自动切产物页签并预览
 * 口径：DOM / computed-style 回读，不是真人点击体验。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.W_ROOT;
const UD = process.env.W_UD;
const log = (m) => console.log('[w-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, root: ROOT };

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

const CONV = {
  id: 'c1', title: 'W 验证', status: 'done', messageCount: 2,
  taskGroup: '', tags: [], workspaceName: '',
};
const state = () => ({
  ok: true, activeId: 'c1',
  active: { id: 'c1', title: 'W 验证', workEnabled: true },
  conversations: [CONV],
});

/** 带正文 + 长推理的过程记录（形状与主进程脱敏后一致） */
const LONG_REASON = '这是一段很长的思考过程。'.repeat(40); // > 240 字
const PROCESS_TURNS = [
  {
    turnId: 'turn-1', at: Date.now(), status: 'done',
    plan: ['核对资料', '整理结论'],
    steps: [
      {
        tool: 'web_search', round: 1, ms: 120, ok: true, code: 'OK', source: 'call',
        cached: false, chars: 900, target: 'example.com',
        argText: '{"q":"迷你浏览器 工作过程"}',
        resultText: '结果一：迷你浏览器支持看全工作过程。\n结果二：文档可直接打开。',
      },
      {
        tool: 'workspace_read', round: 2, ms: 35, ok: true, code: 'OK', source: 'cache',
        cached: true, chars: 240, target: '',
        argText: '{"path":"doc.md"}', resultText: '[已脱敏]',
      },
    ],
    reasoning: LONG_REASON,
    artifactIds: ['art-1'], answerChars: 640, fileChanges: 1,
  },
];

/** 二进制产物（模拟刚导出的 docx） */
const ARTIFACTS = [
  {
    id: 'art-doc-1', title: '工作过程说明.docx', kind: 'report', status: 'done',
    source: 'doc_export:docx', name: '工作过程说明.docx',
  },
];

async function main() {
  const win = new BrowserWindow({
    width: 1360, height: 900, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });

  for (const name of [
    'aichat:config-get', 'aichat:usage-summary', 'aichat:list',
    'cli:state', 'memory:list', 'skills:list',
  ]) {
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
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '文档预览正文占位' }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: PROCESS_TURNS }));
  // W3：打开原文件（记录是否被真实调用）
  let openCalled = false;
  registerUiHandler('aichat:artifact-open', () => {
    openCalled = true;
    return { ok: true, name: '工作过程说明.docx' };
  });

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  const opened = await readJS(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  evidence.checks.panelOpened = opened === true;
  log('面板打开：' + opened);
  await sleep(250);

  // ---------- 1) W2：过程页签渲染带正文的步骤 ----------
  await readJS(`document.querySelector('[data-dock-tab="process"]')?.click()`);
  await sleep(400);
  const procRender = await readJS(`(() => ({
    items: document.querySelectorAll('#aiProcessPanel .ai-proc-item').length,
    stepToggles: document.querySelectorAll('#aiProcessPanel .ai-proc__step-toggle').length,
    reasonToggle: !!document.querySelector('#aiProcessPanel .ai-proc__reason-toggle'),
    reasonPreview: document.querySelector('#aiProcessPanel .ai-proc__reason')?.textContent || '',
  }))()`);
  evidence.procRender = procRender;
  evidence.checks.W2_processRenderWithDetail =
    procRender.items === 1 && procRender.stepToggles === 2 && procRender.reasonToggle === true
      && procRender.reasonPreview.length > 0;
  log('过程渲染：' + JSON.stringify({ ...procRender, reasonPreview: procRender.reasonPreview.slice(0, 20) + '…' }));

  // 展开第一步详情，验证参数/返回正文出现
  await readJS(`document.querySelector('#aiProcessPanel .ai-proc__step-toggle')?.click()`);
  await sleep(150);
  const detail = await readJS(`(() => {
    const d = document.querySelector('#aiProcessPanel .ai-proc__step-detail');
    return {
      hidden: d?.hidden,
      kvs: d ? d.querySelectorAll('.ai-proc__kv').length : 0,
      text: d?.textContent || '',
      toggleText: document.querySelector('#aiProcessPanel .ai-proc__step-toggle')?.textContent,
    };
  })()`);
  evidence.detail = detail;
  evidence.checks.W2_stepDetailExpand =
    detail.hidden === false && detail.kvs === 2
      && detail.text.includes('迷你浏览器 工作过程') && detail.text.includes('结果一')
      && detail.toggleText === '收起详情';
  log('步骤详情展开：' + JSON.stringify({ hidden: detail.hidden, kvs: detail.kvs, toggleText: detail.toggleText }));

  // 展开全部思考
  await readJS(`document.querySelector('#aiProcessPanel .ai-proc__reason-toggle')?.click()`);
  await sleep(150);
  const reason = await readJS(`(() => {
    const b = document.querySelector('#aiProcessPanel .ai-proc__reason');
    return { len: b?.textContent.length || 0, toggle: document.querySelector('#aiProcessPanel .ai-proc__reason-toggle')?.textContent };
  })()`);
  evidence.reason = reason;
  evidence.checks.W2_reasonFullExpand = reason.len > 240 && reason.toggle === '收起思考';
  log('思考全文展开：' + JSON.stringify(reason));

  // ---------- 2) W3：产物面板的「打开」按钮 ----------
  await readJS(`document.querySelector('[data-dock-tab="artifact"]')?.click()`);
  await sleep(300);
  await renderArtifacts();
  async function renderArtifacts() {
    await readJS(`renderAiArtifactPanel()`);
    await sleep(300);
  }
  const artBtns = await readJS(`(() => ({
    open: document.querySelectorAll('#aiArtifactPanel [data-artifact-open]').length,
    folder: document.querySelectorAll('#aiArtifactPanel [data-artifact-open-folder]').length,
    openText: document.querySelector('#aiArtifactPanel [data-artifact-open]')?.textContent,
  }))()`);
  evidence.artBtns = artBtns;
  evidence.checks.W3_openButtonPresent =
    artBtns.open === 1 && artBtns.folder === 1 && artBtns.openText === '打开';
  log('产物按钮：' + JSON.stringify(artBtns));

  // 点击「打开」，验证真实调用打开通道
  await readJS(`document.querySelector('#aiArtifactPanel [data-artifact-open]')?.click()`);
  await sleep(300);
  evidence.checks.W3_openInvoked = openCalled === true;
  log('打开通道调用：' + openCalled);

  // ---------- 3) W3：doc_export artifact 事件自动切产物页签并预览 ----------
  await readJS(`document.querySelector('[data-dock-tab="process"]')?.click()`);
  await sleep(150);
  await readJS(`handleAiChatEvent({ type: 'artifact', convId: 'c1', artifactId: 'art-doc-1', title: '工作过程说明.docx', kind: 'report', source: 'doc_export' })`);
  await sleep(500);
  const autoPreview = await readJS(`(() => ({
    artOn: document.querySelector('[data-dock-tab="artifact"]')?.classList.contains('on'),
    artHidden: document.querySelector('#aiArtifactPanel')?.hidden,
    previewHidden: document.querySelector('#aiArtifactPreview')?.hidden,
    previewText: document.querySelector('#aiArtifactPreview')?.textContent || '',
  }))()`);
  evidence.autoPreview = autoPreview;
  evidence.checks.W3_autoPreviewOnExport =
    autoPreview.artOn === true && autoPreview.artHidden === false
      && autoPreview.previewHidden === false && autoPreview.previewText.includes('文档预览');
  log('导出自动预览：' + JSON.stringify(autoPreview));

  evidence.allPass = Object.values(evidence.checks).every(Boolean);
  fs.writeFileSync(path.join(UD, 'w-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  app.quit();
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[w-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(
      path.join(UD, 'w-ui-evidence.json'),
      JSON.stringify({ ...evidence, fatal: String(e?.stack || e), allPass: false }, null, 2),
    );
    app.quit();
    process.exitCode = 1;
  });
});
