/**
 * P3 UI 回读 · Electron 子进程
 *
 * 加载真实渲染层，用最小 IPC stub 注入任务包 / 产物事件，回读真实 DOM。
 * 这是 DOM 回读，不是真人点击或真实主进程链路验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P3_ROOT;
const UD = process.env.P3_UD;
const log = (m) => console.log('[p3-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), checks: {}, stubCalls: {} };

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

const CONV = { id: 'c1', title: '竞品调研', status: 'done', messageCount: 2, taskGroup: '', tags: [], workspaceName: '' };
const ARTIFACTS = [
  { id: 'art-text', title: '普通文档', kind: 'report', status: 'pending', taskId: 'c1', sourceLabel: 'doc_save', createdAt: 1, updatedAt: 1, versions: [{ version: 1, source: 'doc_save' }] },
  { id: 'art-xlsx', title: '竞品数据表.xlsx', kind: 'report', status: 'pending', taskId: 'c1', sourceLabel: 'doc_save:xlsx', createdAt: 2, updatedAt: 2, versions: [{ version: 1, source: 'doc_save:xlsx' }] },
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
    'aichat:config-get', 'aichat:usage-summary', 'aichat:list',
    'cli:state', 'memory:list', 'skills:list',
  ]) {
    registerUiHandler(name, () => ({ ok: true, connections: [], items: [] }));
  }
  registerUiHandler('aichat:state', () => ({
    ok: true, activeId: 'c1', active: { id: 'c1', title: '竞品调研', workEnabled: false },
    conversations: [CONV],
  }));
  registerUiHandler('aichat:conv-list', () => ({
    ok: true, activeId: 'c1', active: { id: 'c1', title: '竞品调研', workEnabled: false },
    conversations: [CONV],
  }));
  registerUiHandler('aichat:conv-history', () => ({
    ok: true, turns: [{ role: 'user', text: '帮我调研' }],
  }));
  registerUiHandler('aichat:pack-export', (event, arg) => {
    evidence.stubCalls.packExport = arg;
    return { ok: true, name: '竞品调研.aichatpack', skipped: { turns: 1, artifacts: 0 } };
  });
  registerUiHandler('aichat:pack-import', (event, arg) => {
    evidence.stubCalls.packImport = arg;
    return { ok: true, convId: 'c2', title: '导入的对话', kept: 2 };
  });
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: ARTIFACTS }));
  registerUiHandler('aichat:artifact-preview', (event, arg) => ({
    ok: true,
    content: arg?.id === 'art-xlsx' ? '项目\t数值\n竞品A\t12' : '普通正文',
    truncated: false,
  }));
  registerUiHandler('aichat:artifact-open-folder', (event, arg) => {
    evidence.stubCalls.openFolder = arg;
    return { ok: true, name: '竞品数据表.xlsx' };
  });
  registerUiHandler('aichat:artifact-save-file', (event, arg) => {
    evidence.stubCalls.saveFile = arg;
    return { ok: true, name: '竞品数据表-副本.xlsx' };
  });

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(700);

  const readJS = (js) => win.webContents.executeJavaScript(js);
  const opened = await readJS(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  evidence.checks.panelOpened = opened === true;
  log('AI 面板打开：' + opened);
  await sleep(350);

  // ---- P3-B：任务包按钮 + 导出 / 导入 IPC 参数 ----
  const packButtons = await readJS(`(() => {
    const exp = document.querySelector('#aiConvPackExport');
    const imp = document.querySelector('#aiConvPackImport');
    return { found: !!exp && !!imp, expTitle: exp?.title || '', impTitle: imp?.title || '' };
  })()`);
  evidence.checks.packButtons = packButtons;
  evidence.checks.packButtonsPass =
    packButtons.found && packButtons.expTitle.includes('任务包') && packButtons.impTitle.includes('任务包');
  log('任务包按钮：' + JSON.stringify(packButtons));

  await readJS("(() => { document.querySelector('#aiConvPackExport')?.click(); return true; })()");
  await sleep(350);
  const exportText = await readJS('document.body.textContent || ""');
  evidence.checks.packExportPass =
    evidence.stubCalls.packExport?.convId === 'c1' && exportText.includes('已导出');
  log('导出调用：' + JSON.stringify(evidence.stubCalls.packExport));

  await readJS("(() => { document.querySelector('#aiConvPackImport')?.click(); return true; })()");
  await sleep(500);
  const importText = await readJS('document.body.textContent || ""');
  evidence.checks.packImportPass =
    evidence.stubCalls.packImport !== undefined && importText.includes('已导入');
  log('导入调用：' + JSON.stringify(evidence.stubCalls.packImport));

  // ---- P3-A2：产物面板 + 二进制动作 ----
  await readJS("(() => { document.querySelector('#aiArtifactToggle')?.click(); return true; })()");
  await sleep(600);
  const artifact = await readJS(`(() => {
    const box = document.querySelector('#aiArtifactPanel');
    const rows = box ? [...box.querySelectorAll('.ai-artifact__row')] : [];
    const bin = rows.find((r) => r.textContent.includes('art-xlsx') || r.textContent.includes('竞品数据表'));
    const textRow = rows.find((r) => r.textContent.includes('普通文档'));
    return {
      found: !!box, opened: box ? !box.hidden : false, rows: rows.length,
      binText: bin?.textContent || '',
      binSave: bin?.querySelector('[data-artifact-save-file]')?.dataset.artifactSaveFile || '',
      binOpen: bin?.querySelector('[data-artifact-open-folder]')?.dataset.artifactOpenFolder || '',
      textExport: textRow?.querySelector('[data-artifact-export]')?.dataset.artifactExport || '',
    };
  })()`);
  evidence.checks.artifact = artifact;
  evidence.checks.artifactPanelPass = artifact.found && artifact.opened && artifact.rows === 2;
  evidence.checks.binaryActionsPass =
    artifact.binSave === 'art-xlsx' && artifact.binOpen === 'art-xlsx' &&
    artifact.textExport === 'art-text' && artifact.binText.includes('另存文件') && artifact.binText.includes('打开文件夹');
  log('产物面板：' + JSON.stringify(artifact));

  await readJS("(() => { document.querySelector('[data-artifact-preview=\"art-xlsx\"]')?.click(); return true; })()");
  await sleep(350);
  const preview = await readJS(
    "(() => { const b = document.querySelector('#aiArtifactPreview'); return b && !b.hidden ? b.textContent : ''; })()",
  );
  evidence.checks.binaryPreviewPass =
    preview.includes('二进制产物 · 以下为文本摘要') && preview.includes('竞品A');
  log('二进制预览：' + preview.slice(0, 80));

  await readJS("(() => { document.querySelector('[data-artifact-save-file=\"art-xlsx\"]')?.click(); return true; })()");
  await sleep(300);
  await readJS("(() => { document.querySelector('[data-artifact-open-folder=\"art-xlsx\"]')?.click(); return true; })()");
  await sleep(300);
  const fileArgs = [evidence.stubCalls.saveFile, evidence.stubCalls.openFolder];
  evidence.checks.fileActionsPass =
    fileArgs.every((a) => a?.convId === 'c1' && a?.id === 'art-xlsx' && !Object.values(a).some((v) => typeof v === 'string' && /[A-Za-z]:[\\/]/.test(v)));
  log('文件动作参数：' + JSON.stringify(fileArgs));

  // ---- 前后端契约一致（防漂移）----
  const { DOC_FORMATS } = await import(
    pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'docgen', 'service.mjs')).href
  );
  const { PACK_MAGIC } = await import(
    pathToFileURL(path.join(ROOT, 'electron', 'aichat', 'task-pack.mjs')).href
  );
  const src = fs.readFileSync(path.join(ROOT, 'electron/aichat/session.mjs'), 'utf8');
  evidence.checks.toolContract = { formats: Object.keys(DOC_FORMATS), magic: PACK_MAGIC };
  evidence.checks.toolContractPass =
    !!DOC_FORMATS.xlsx && !!DOC_FORMATS.pptx &&
    PACK_MAGIC === 'omnibox.ai-chat.pack' &&
    src.includes('"xlsx", "pptx"');
  log('工具契约：' + JSON.stringify(evidence.checks.toolContract));

  const shot = await win.webContents.capturePage().catch(() => null);
  if (shot) fs.writeFileSync(path.join(UD, 'p3-ui-shot.png'), shot.toPNG());

  const keys = [
    'panelOpened', 'packButtonsPass', 'packExportPass', 'packImportPass',
    'artifactPanelPass', 'binaryActionsPass', 'binaryPreviewPass',
    'fileActionsPass', 'toolContractPass',
  ];
  const allPass = keys.every((k) => evidence.checks[k] === true);
  evidence.allPass = allPass;
  fs.writeFileSync(path.join(UD, 'p3-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('验收：' + (allPass ? 'ALL PASS' : 'FAIL ' + JSON.stringify(evidence.checks)));
  app.exit(allPass ? 0 : 1);
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[p3-ui] 子进程异常：' + (e?.stack || e));
  fs.writeFileSync(
    path.join(UD || process.cwd(), 'p3-ui-evidence.json'),
    JSON.stringify({ checks: {}, allPass: false, error: String(e?.stack || e) }, null, 2),
  );
  app.exit(1);
}));
