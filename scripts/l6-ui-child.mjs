/**
 * L6 结果区富文本预览 · Electron 子进程真机回读
 * 验证：
 *   1) 点「预览」后结果区渲染 .ai-rich__doc 富文本（h1/table/pre/code 由主进程 html 注入）
 *   2) 有「原文/富文本」切换按钮，点击可切到 .ai-rich__raw 纯文本
 *   3) 全文不再受 4000 字截断（full 字段全文可读）
 *   4) 二进制产物显示打开入口 + 摘要提示，不渲染富文本
 * 口径：DOM / 点击后状态回读，不是真人观感。
 * 注：html 的真实生成由 check-aichat 纯函数断言验证；这里 stub preview 返回模拟的富预览载荷。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L6_ROOT;
const UD = process.env.L6_UD;
const log = (m) => console.log('[l6-ui] ' + m);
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

const CONV = { id: 'c1', title: 'L6 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L6 验收', workEnabled: false }, conversations: [CONV] });
const RICH_ART = { id: 'af-rich-1', title: '学习指南.md', kind: 'report', source: 'doc_save', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save' }] };
const BIN_ART = { id: 'af-bin-1', title: '成绩表.xlsx', kind: 'report', source: 'doc_save:xlsx', sourceLabel: 'doc_save', version: 1, versions: [{ source: 'doc_save:xlsx' }] };
const LONG_FULL = ('这是一段很长的正文，用来验证全文不再被 4000 字截断。').repeat(300); // > 4000 字
const RICH_HTML =
  '<h1>学习指南</h1>' +
  '<p>这是<strong>富文本</strong>预览。</p>' +
  '<table><thead><tr><th>项</th><th>值</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>' +
  '<pre><code>const x = 1;</code></pre>' +
  '<ul><li>一</li><li>二</li></ul>';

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
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [RICH_ART, BIN_ART] }));
  registerUiHandler('aichat:artifact-preview', (event, { id } = {}) => {
    if (id === 'af-bin-1') {
      return { ok: true, title: '名词整理.docx', content: '二进制摘要文本', full: '二进制摘要文本', fullLength: 7, html: '', truncated: false };
    }
    return {
      ok: true, title: '学习指南.md',
      content: LONG_FULL.slice(0, 4000),
      full: LONG_FULL,
      fullLength: LONG_FULL.length,
      html: RICH_HTML,
      truncated: true,
    };
  });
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

  await readJS(`(() => {
    if (typeof handleAiChatEvent === 'function') {
      handleAiChatEvent({ type: 'user', convId: 'c1', text: '给我富文本预览' });
      handleAiChatEvent({ type: 'done', convId: 'c1', text: '好的。', turnId: 't1' });
    }
  })()`);
  await sleep(500);

  // ---------- L6-1：走真实 revealExportedDocument 入口（先渲染面板再预览） ----------
  await readJS(`(() => { if (typeof revealExportedDocument === 'function') void revealExportedDocument('af-rich-1'); })()`);
  await sleep(800);
  const rich = await readJS(`(() => {
    const pane = document.querySelector('#aiArtifactPreview');
    const doc = pane?.querySelector('.ai-rich__doc');
    return {
      hasRichClass: !!pane?.classList.contains('ai-rich'),
      hasDoc: !!doc,
      h1: doc?.querySelector('h1')?.textContent || '',
      table: !!doc?.querySelector('table'),
      pre: !!doc?.querySelector('pre code'),
      ul: !!doc?.querySelector('ul li'),
      strong: !!doc?.querySelector('strong'),
      toggle: [...(pane?.querySelectorAll('.ai-rich__head button') || [])].map((b) => b.textContent),
    };
  })()`);
  evidence.rich = rich;
  evidence.checks.L6_richDocRendered = rich.hasRichClass && rich.hasDoc && rich.h1.includes('学习指南');
  evidence.checks.L6_richElements = rich.table && rich.pre && rich.ul && rich.strong;
  evidence.checks.L6_togglePresent = rich.toggle.includes('原文');
  log('富文本：' + JSON.stringify(rich));

  // ---------- L6-2：点「原文」→ 切到纯文本，且能读到 > 4000 字全文 ----------
  await readJS(`(() => {
    const btn = [...document.querySelectorAll('#aiArtifactPreview .ai-rich__head button')].find((b) => b.textContent === '原文');
    if (btn) btn.click();
  })()`);
  await sleep(600);
  const raw = await readJS(`(() => {
    const pane = document.querySelector('#aiArtifactPreview');
    const pre = pane?.querySelector('.ai-rich__raw');
    return { hasRaw: !!pre, len: (pre?.textContent || '').length };
  })()`);
  evidence.raw = raw;
  evidence.checks.L6_rawToggle = raw.hasRaw === true;
  evidence.checks.L6_fullNotTruncated = raw.len > 4000;
  log('原文：' + JSON.stringify(raw));

  // ---------- L6-3：二进制产物 → 摘要提示 + 打开原文件按钮，不渲染富文本 ----------
  await readJS(`(() => { if (typeof revealExportedDocument === 'function') void revealExportedDocument('af-bin-1'); })()`);
  await sleep(800);
  const bin = await readJS(`(() => {
    const pane = document.querySelector('#aiArtifactPreview');
    const btns = [...(pane?.querySelectorAll('.ai-rich__head button') || [])].map((b) => b.textContent);
    return {
      hasTip: !!pane?.querySelector('.ai-rich__tip'),
      hasOpen: btns.includes('打开原文件'),
      hasDoc: !!pane?.querySelector('.ai-rich__doc'),
      summary: pane?.querySelector('.ai-rich__raw')?.textContent || '',
    };
  })()`);
  evidence.bin = bin;
  evidence.checks.L6_binaryOpenEntry = bin.hasTip && bin.hasOpen && !bin.hasDoc && bin.summary.includes('二进制摘要');
  log('二进制：' + JSON.stringify(bin));

  fs.writeFileSync(path.join(UD, 'l6-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[l6-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'l6-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
