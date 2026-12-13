/**
 * L1/L2/L3 真机 UI 回读 · Electron 子进程
 * 验证：
 *   1) L1：语义 token 在真机解析出值（--ai-ink-* / --ai-surface-* / --ai-measure / --ai-shadow-1）
 *   2) L2：空态副标为定位语、不重复主标语；computed color 走弱文字
 *   3) L3：气泡正文 14px、行高≈23px、消息间距 12px、行宽仍封顶 680px
 * 口径：DOM / computed-style 回读，不是真人点击体验。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.L_ROOT;
const UD = process.env.L_UD;
const log = (m) => console.log('[l-ui] ' + m);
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

const CONV = { id: 'c1', title: 'L 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'L 验收', workEnabled: false }, conversations: [CONV] });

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
  await sleep(600);
  const readJS = (js) => win.webContents.executeJavaScript(js);

  const opened = await readJS("(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()");
  evidence.checks.panelOpened = opened === true;
  await sleep(250);

  // ---------- L1：token 解析 ----------
  const tokens = await readJS(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const names = ['--ai-ink','--ai-ink-2','--ai-ink-3','--ai-surface-0','--ai-surface-1','--ai-surface-2','--ai-shadow-1','--ai-measure'];
    const out = {};
    for (const n of names) out[n] = cs.getPropertyValue(n).trim();
    return out;
  })()`);
  evidence.tokens = tokens;
  evidence.checks.L1_allTokensResolve = Object.values(tokens).every((v) => v.length > 0);
  evidence.checks.L1_measureIs680 = /min\(82%,\s*680px\)/.test(tokens['--ai-measure'] || '');
  log('L1 tokens：' + JSON.stringify(tokens));

  // ---------- L2：空态副标 ----------
  const empty = await readJS(`(() => {
    const sub = document.querySelector('.ai-empty__sub');
    const hero = document.querySelector('.ai-hero__sub');
    const c = sub ? getComputedStyle(sub) : null;
    return {
      subText: sub?.textContent || '',
      subColor: c ? c.color : null,
      heroText: hero?.textContent || '',
      titleText: document.querySelector('.ai-empty__title')?.textContent || '',
    };
  })()`);
  evidence.empty = empty;
  evidence.checks.L2_subIsLocator = empty.subText === '本地优先 · 零上传';
  evidence.checks.L2_noDuplicateSlogan = !empty.subText.includes('一个问题，两种答案');
  evidence.checks.L2_heroKept = empty.heroText === '一个问题，两种答案。';
  log('L2 空态：' + JSON.stringify(empty));

  // ---------- L3：注入对话后量气泡 ----------
  await readJS(`(() => {
    if (typeof handleAiChatEvent === 'function') {
      handleAiChatEvent({ type: 'user', convId: 'c1', text: '这是一条用户消息，用来量排版节奏。' });
      handleAiChatEvent({ type: 'done', convId: 'c1', text: '这是一段用于量测气泡排版的回答文本。'.repeat(40) });
    }
  })()`);
  await sleep(400);
  const bubbles = await readJS(`(() => {
    const row = document.querySelector('.ai-log .rt-bubble-row:not(.right):not(.ai-thinking-row)');
    const b = row?.querySelector('.rt-bubble');
    const m = row?.querySelector('.rt-bubble-main');
    const logEl = document.querySelector('#aiChatLog');
    const bc = b ? getComputedStyle(b) : null;
    const lc = logEl ? getComputedStyle(logEl) : null;
    return {
      fontSize: bc?.fontSize, lineHeight: bc?.lineHeight,
      rowGap: lc ? (lc.rowGap || lc.gap) : null,
      mainMaxWidth: m ? getComputedStyle(m).maxWidth : null,
      mainWidth: m ? m.getBoundingClientRect().width : null,
    };
  })()`);
  evidence.bubbles = bubbles;
  evidence.checks.L3_font14 = bubbles.fontSize === '14px';
  evidence.checks.L3_lineHeight = Math.abs(parseFloat(bubbles.lineHeight || '0') - 23.1) < 1.5;
  evidence.checks.L3_gap12 = bubbles.rowGap === '12px';
  evidence.checks.L3_widthCapped680 = /680px/.test(bubbles.mainMaxWidth || '') && (bubbles.mainWidth || 0) <= 680;
  log('L3 气泡：' + JSON.stringify(bubbles));

  // ---------- 全屏态复核行宽 ----------
  await readJS(`(() => { try { if (typeof enterAiChatFullscreen === 'function') enterAiChatFullscreen(); else document.querySelector('#aiHeadFull')?.click(); } catch (e) {} })()`);
  await sleep(400);
  const wide = await readJS(`(() => {
    const m = document.querySelector('.ai-log .rt-bubble-row:not(.right):not(.ai-thinking-row) .rt-bubble-main');
    return { fullscreen: document.body.classList.contains('ai-chat-fullscreen'), width: m ? m.getBoundingClientRect().width : null };
  })()`);
  evidence.wide = wide;
  evidence.checks.L3_wideStillCapped = wide.fullscreen === true && (wide.width || 0) <= 680 && (wide.width || 0) >= 600;
  log('全屏宽屏：' + JSON.stringify(wide));

  fs.writeFileSync(path.join(UD, 'l-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[l-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'l-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
