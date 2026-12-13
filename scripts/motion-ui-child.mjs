/**
 * Q3–Q4 真机回读 · Electron 子进程
 * 验证（computed-style，非真人观感）：
 *   1) 全量重建消息行 1–6 的 animation-delay = 0/30/60/90/120/150ms，第 7 条同 150ms
 *   2) 带 [data-fresh] 的流式追加行 delay=0、duration=120ms（--dur-1）
 *   3) 事件卡 duration=180ms、delay=0；所有 duration ≤280ms
 *   4) 数字 font-variant-numeric=tabular-nums；标题 text-wrap=balance；正文=pretty
 *   5) 明暗双主题同构（排版/动效属性与主题无关）
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.M_ROOT;
const UD = process.env.M_UD;
const log = (m) => console.log('[motion-ui] ' + m);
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

const CONV = { id: 'c1', title: 'M 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'M 验收', workEnabled: false }, conversations: [CONV] });

const msOf = (s) => {
  const m = String(s || '').match(/([\d.]+)\s*(ms|s)/);
  if (!m) return NaN;
  return m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
};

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

  // 注入独立干净容器：nth-child 精确对应探针行，不受历史消息干扰
  const inject = `(() => {
    const log = document.createElement('div'); log.className = 'ai-log'; log.id = 'm-log'; document.body.appendChild(log);
    for (let i = 1; i <= 7; i++) {
      const row = document.createElement('div'); row.className = 'rt-bubble-row'; row.id = 'm-row-' + i; log.appendChild(row);
    }
    const fresh = document.createElement('div'); fresh.className = 'rt-bubble-row'; fresh.id = 'm-fresh'; fresh.setAttribute('data-fresh',''); log.appendChild(fresh);
    const act = document.createElement('div'); act.className = 'ai-action'; act.id = 'm-action'; log.appendChild(act);
    const sys = document.createElement('div'); sys.className = 'rt-bubble-sys'; sys.id = 'm-sys'; log.appendChild(sys);
    const bub = document.createElement('div'); bub.className = 'rt-bubble'; const p = document.createElement('p'); p.id = 'm-para'; p.textContent = '排版精度探针'; bub.appendChild(p); log.appendChild(bub);
    // 数字与标题探针
    const box = document.createElement('div'); box.className = 'ai-main'; box.id = 'm-box'; document.body.appendChild(box);
    for (const [cls, id] of [['find-count','m-num-count'], ['ai-file-change','m-num-file'], ['ai-token-count','m-num-token']]) {
      const n = document.createElement('span'); n.className = cls; n.id = id; n.textContent = '123'; box.appendChild(n);
    }
    const t = document.createElement('div'); t.className = 'ai-preview-win__title'; t.id = 'm-title-win'; t.textContent = '标题排版探针'; box.appendChild(t);
    const h = document.createElement('h2'); h.id = 'm-title-h2'; h.textContent = '区块标题探针'; box.appendChild(h);
    const at = document.createElement('div'); at.className = 'ag-title'; at.id = 'm-title-ag'; at.textContent = '卡片标题探针'; document.body.appendChild(at);
    return true;
  })()`;
  await readJS(inject);
  await sleep(250);

  const snapshot = () => readJS(`(() => {
    const g = (id) => document.getElementById(id);
    const cs = (id) => { const e = g(id); if (!e) return null; const s = getComputedStyle(e); return {
      name: s.animationName, dur: s.animationDuration, delay: s.animationDelay,
      numeric: s.fontVariantNumeric, wrap: s.textWrap
    }; };
    const out = { __theme: document.documentElement.getAttribute('data-theme'), rows: [], titleWin: cs('m-title-win'), titleH2: cs('m-title-h2'), titleAg: cs('m-title-ag') };
    for (let i = 1; i <= 7; i++) out.rows.push(cs('m-row-' + i));
    out.fresh = cs('m-fresh'); out.action = cs('m-action'); out.sys = cs('m-sys');
    out.numCount = cs('m-num-count'); out.numFile = cs('m-num-file'); out.numToken = cs('m-num-token');
    out.para = cs('m-para');
    return out;
  })()`);

  // 不假定启动主题（用户可能持久化了浅色）；按实际初始主题举证，结束恢复原状。
  const initialTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  const setThemeJS = (t) => `(() => { if (typeof setTheme === 'function') setTheme('${t}'); else document.documentElement.setAttribute('data-theme','${t}'); return true; })()`;
  const first = await snapshot();
  evidence.initialTheme = initialTheme;
  evidence.first = first;
  log('初始主题快照（' + initialTheme + '）：' + JSON.stringify(first));

  const delays = first.rows.map((r) => msOf(r && r.delay));
  evidence.checks.M_firstThemeValid = ['dark', 'light'].includes(first.__theme);
  evidence.checks.M_staggerSixRows = delays.slice(0, 6).join(',') === '0,30,60,90,120,150';
  evidence.checks.M_staggerCapAtSix = msOf(first.rows[6] && first.rows[6].delay) === 150;
  evidence.checks.M_rowDuration180 = first.rows.every((r) => msOf(r && r.dur) === 180);
  evidence.checks.M_rowUsesKeyframes = first.rows.every((r) => r && r.name === 'q-row-in');
  evidence.checks.M_freshNoStagger = msOf(first.fresh && first.fresh.delay) === 0;
  evidence.checks.M_freshShortLanding = msOf(first.fresh && first.fresh.dur) === 120;
  evidence.checks.M_eventCardsConverged = [first.action, first.sys].every((r) => r && r.name === 'q-row-in' && msOf(r.dur) === 180 && msOf(r.delay) === 0);
  evidence.checks.M_allDurationWithin280 = [first.fresh, first.action, first.sys, ...first.rows].every((r) => r && msOf(r.dur) <= 280);
  evidence.checks.M_numbersTabular = [first.numCount, first.numFile, first.numToken].every((r) => r && /tabular-nums/.test(r.numeric));
  evidence.checks.M_titlesBalanced = [first.titleWin, first.titleH2, first.titleAg].every((r) => r && /balance/.test(r.wrap));
  evidence.checks.M_bodyPretty = !!first.para && /pretty/.test(first.para.wrap);

  // 切到相反主题（走 setTheme 真实入口，避免起始页视觉层改回原主题）
  const opposite = initialTheme === 'dark' ? 'light' : 'dark';
  await readJS(setThemeJS(opposite));
  await sleep(500);
  const second = await snapshot();
  evidence.second = second;
  log('相反主题快照（' + opposite + '）：' + JSON.stringify(second));
  evidence.checks.M_themeSwitched = second.__theme === opposite && second.__theme !== first.__theme;
  evidence.checks.M_crossThemeIsomorphism =
    ['name', 'dur', 'delay'].every((k) => JSON.stringify(first.rows.map((r) => r && r[k])) === JSON.stringify(second.rows.map((r) => r && r[k]))) &&
    ['numeric', 'wrap'].every((k) => first.numCount[k] === second.numCount[k] && first.titleWin[k] === second.titleWin[k]);
  evidence.checks.M_secondNumbersTabular = [second.numCount, second.numFile, second.numToken].every((r) => r && /tabular-nums/.test(r.numeric));
  evidence.checks.M_secondTitlesBalanced = [second.titleWin, second.titleH2, second.titleAg].every((r) => r && /balance/.test(r.wrap));
  // 恢复用户原主题（setTheme 会持久化，探针不留状态副作用）
  await readJS(setThemeJS(initialTheme));
  await sleep(200);
  evidence.restoredTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  evidence.checks.M_themeRestored = evidence.restoredTheme === initialTheme;

  fs.writeFileSync(path.join(UD, 'motion-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[motion-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'motion-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
