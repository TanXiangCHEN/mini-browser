/**
 * 回答渲染 P0–P1 真机回读 · Electron 子进程
 * 在真实 Electron 里加载 index.html，注入两轮消息验证：
 *   1) 流式 delta 期间气泡是纯文本（** 裸露、无 strong、无 .ai-md）
 *   2) done 落定后切成安全 Markdown（strong / table / 标题 / .ai-md / white-space:normal）
 *   3) [n] 角标保留为 .ai-cite；恶意 <script> 不生成 DOM
 *   4) 操作栏低频按钮收进「⋯」菜单；追问有「接着问」小标题
 *   5) 追问取词绑定当前轮问题（两轮后不取到早期的「你好」）
 * 口径：DOM / computed-style 回读，不是真人观感体验。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.ANS_ROOT;
const UD = process.env.ANS_UD;
const log = (m) => console.log('[answer-ui] ' + m);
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

const CONV = { id: 'c1', title: '回答渲染验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: '回答渲染验收', workEnabled: false }, conversations: [CONV] });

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
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript('new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })'),
    sleep(5000),
  ]);
  await sleep(800);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  // 打开 AI 面板（沿用 L 系列探针入口）
  await readJS(`(() => { try { if (typeof enterAiChatFullscreen === 'function') enterAiChatFullscreen(); else document.querySelector('#aiHeadFull')?.click(); } catch (e) {} })()`);
  await sleep(400);

  const MD = [
    '## 训练安排',
    '**明早**做间歇跑。',
    '| 时间 | 内容 |',
    '| --- | --- |',
    '| 22:10 | 复习 |',
    '见资料 [1]。',
  ].join('\n');

  // 第一轮：早期问题「你好」，用于验证追问不会错位取词
  await readJS(`handleAiChatEvent({ type: 'user', convId: 'c1', text: '你好' })`);
  await readJS(`handleAiChatEvent({ type: 'done', convId: 'c1', text: '你好，我在。', turnId: 't1' })`);
  await sleep(250);

  // 第二轮：先 delta（流式纯文本），再 sources + done（落定渲染）
  await readJS(`handleAiChatEvent({ type: 'user', convId: 'c1', text: '四级冲刺训练如何安排' })`);
  await readJS(`handleAiChatEvent({ type: 'sources', convId: 'c1', sources: [{ ref: 1, url: 'https://example.com/a', title: '资料 A' }] })`);
  await readJS(`handleAiChatEvent({ type: 'delta', convId: 'c1', text: ${JSON.stringify(MD)} })`);
  await sleep(200);

  const snap = () => readJS(`(() => {
    const log = document.querySelector('#aiChatLog');
    const rows = log ? [...log.querySelectorAll('.rt-bubble-row:not(.right)')] : [];
    const last = rows.length ? rows[rows.length - 1] : null;
    const bubble = last?.querySelector('.ai-bubble');
    const acts = last?.querySelector('.ai-msg-actions');
    const actsList = acts ? [...acts.querySelectorAll(':scope > .ai-msg-act')] : [];
    const wrap = bubble?.querySelector('.ai-md-table-wrap');
    return {
      text: bubble?.textContent || '',
      rawMarkdown: (bubble?.textContent || '').includes('**明早**') && (bubble?.textContent || '').includes('| 时间 |'),
      isMd: !!bubble?.classList.contains('ai-md'),
      whiteSpace: bubble ? getComputedStyle(bubble).whiteSpace : null,
      hasStrong: !!bubble?.querySelector('strong.ai-md-b'),
      hasH4: !!bubble?.querySelector('h4.ai-md-h'),
      tableRows: bubble ? bubble.querySelectorAll('tbody tr').length : 0,
      tableOverflow: wrap ? getComputedStyle(wrap).overflowX : null,
      citeCount: bubble ? bubble.querySelectorAll('a.ai-cite').length : 0,
      scriptCount: bubble ? bubble.querySelectorAll('script').length : 0,
      actCount: actsList.length,
      hasMore: actsList.some((b) => b.textContent === '⋯'),
      followHd: last?.querySelector('.ai-followups-hd')?.textContent || '',
      followTexts: last ? [...last.querySelectorAll('.ai-followups button')].map((b) => b.textContent) : [],
    };
  })()`);

  const streaming = await snap();
  evidence.streaming = streaming;
  log('流式快照：' + JSON.stringify({ rawMarkdown: streaming.rawMarkdown, hasStrong: streaming.hasStrong, isMd: streaming.isMd }));
  evidence.checks.P0_streamKeepsRawText = streaming.rawMarkdown && !streaming.hasStrong && !streaming.isMd;

  await readJS(`handleAiChatEvent({ type: 'done', convId: 'c1', text: ${JSON.stringify(MD)}, turnId: 't2' })`);
  await sleep(400);
  const settled = await snap();
  evidence.settled = settled;
  log('落定快照：' + JSON.stringify({ isMd: settled.isMd, hasStrong: settled.hasStrong, tableRows: settled.tableRows, citeCount: settled.citeCount }));
  evidence.checks.P0_settledMdClass = settled.isMd;
  evidence.checks.P0_whiteSpaceOverridden = settled.whiteSpace === 'normal';
  evidence.checks.P0_boldRendered = settled.hasStrong && !settled.rawMarkdown;
  evidence.checks.P0_headingRendered = settled.hasH4;
  evidence.checks.P0_tableRendered = settled.tableRows === 1 && settled.tableOverflow === 'auto';
  evidence.checks.P0_citePreserved = settled.citeCount === 1;
  evidence.checks.P1_moreButtonInjected = settled.hasMore && settled.actCount === 5;
  evidence.checks.P1_followHeader = settled.followHd === '接着问';
  evidence.checks.P1_followSubjectCurrentTurn =
    settled.followTexts.length === 3 &&
    settled.followTexts.some((t) => t.includes('四级冲刺')) &&
    !settled.followTexts.some((t) => t.includes('你好'));

  // 「⋯」菜单点击：低频两项确实在菜单里
  const menu = await readJS(`(() => {
    const log = document.querySelector('#aiChatLog');
    const rows = log ? [...log.querySelectorAll('.rt-bubble-row:not(.right)')] : [];
    const last = rows.length ? rows[rows.length - 1] : null;
    const more = [...(last?.querySelectorAll('.ai-msg-act') || [])].find((b) => b.textContent === '⋯');
    if (!more) return { ok: false, items: [] };
    more.click();
    const m = last.querySelector('.ai-more-menu');
    return { ok: !!m, items: m ? [...m.querySelectorAll('button')].map((b) => b.textContent) : [] };
  })()`);
  evidence.menu = menu;
  evidence.checks.P1_moreMenuHasLowFrequency =
    menu.ok && menu.items.some((t) => t.includes('查看工作过程')) && menu.items.some((t) => t.includes('朗读回答'));

  // 真实渲染层喂恶意样本：不得生成 script/img DOM，原文作为文本保留
  const evil = await readJS(`(() => {
    if (typeof renderAnswerMarkdown !== 'function') return { ok: false };
    const d = document.createElement('div');
    renderAnswerMarkdown(d, '<script>alert(1)</script> **<img src=x onerror=alert(2)>**', []);
    document.body.appendChild(d);
    return { ok: true, scripts: d.querySelectorAll('script').length, imgs: d.querySelectorAll('img').length,
      kept: d.textContent.includes('<script>alert(1)</script>') };
  })()`);
  evidence.evil = evil;
  evidence.checks.P0_maliciousTagsAreText =
    evil.ok && evil.scripts === 0 && evil.imgs === 0 && evil.kept;

  fs.writeFileSync(path.join(UD, 'answer-evidence.json'), JSON.stringify(evidence, null, 2));
  const pass = Object.values(evidence.checks).filter(Boolean).length;
  log('结论：' + (Object.values(evidence.checks).every(Boolean) ? 'ALL PASS' : 'FAIL') +
    '（' + pass + '/' + Object.keys(evidence.checks).length + '）');
  app.quit();
}

app.whenReady().then(() => main().catch((e) => {
  console.error('[answer-ui] 子进程异常：' + (e && e.stack || e));
  fs.writeFileSync(path.join(UD, 'answer-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
  process.exit(1);
}));
