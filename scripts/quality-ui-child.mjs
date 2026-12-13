/**
 * Q1–Q2 质感真机回读 · Electron 子进程
 * 验证（computed-style，非真人观感）：
 *   1) Q1 明暗两套 elevation token 落地（--shadow-rgb/-el-1..3/--specular/-glass-*）
 *   2) 四级阴影确实生效：气泡(el-1) ≠ 确认卡(el-2) ≠ 浮层(el-3) 的 box-shadow
 *   3) 每个抬升层 box-shadow 含两层 rgba（ambient+direct）+ inset 高光（top 1px）
 *   4) 玻璃只在浮层：.ai-log 内探针 backdrop-filter=none，浮层含 blur
 *   5) 明暗同构：同名 token 均解析出值，阴影基色分流（深 0,0,0 / 浅 30,50,80）
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.Q_ROOT;
const UD = process.env.Q_UD;
const log = (m) => console.log('[quality-ui] ' + m);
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

const CONV = { id: 'c1', title: 'Q 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'Q 验收', workEnabled: false }, conversations: [CONV] });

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

  // 注入三类探针元素到真实容器（带正确 class 让 CSS 规则命中），读 computed 值
  const inject = `(() => {
    const css = document.createElement('style');
    css.id = 'q-probe-js';
    document.head.appendChild(css);
    // 气泡探针：.ai-log > .rt-bubble-row > .rt-bubble（styles 需 ai-log 祖先）
    let log = document.querySelector('.ai-log');
    if (!log) { log = document.createElement('div'); log.className = 'ai-log'; document.body.appendChild(log); }
    const row = document.createElement('div'); row.className = 'rt-bubble-row';
    const bub = document.createElement('div'); bub.className = 'rt-bubble'; bub.id = 'q-probe-bubble';
    row.appendChild(bub); log.appendChild(row);
    // 确认卡探针
    const conf = document.createElement('div'); conf.className = 'ai-confirm'; conf.id = 'q-probe-confirm'; log.appendChild(conf);
    // 浮层探针（ai-ext-panel 默认 hidden 有 display:none；临时移除 hidden 以便读到计算样式）
    let panel = document.querySelector('.ai-ext-panel');
    if (!panel) { panel = document.createElement('div'); panel.className = 'ai-ext-panel'; document.body.appendChild(panel); }
    panel.removeAttribute('hidden'); panel.id = 'q-probe-panel';
    return true;
  })()`;
  await readJS(inject);
  await sleep(200);

  const snapshot = () => readJS(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const names = ['--shadow-rgb','--el-1','--el-2','--el-3','--specular','--glass-bg','--glass-blur'];
    const out = { __theme: document.documentElement.getAttribute('data-theme') };
    for (const n of names) out[n] = cs.getPropertyValue(n).trim();
    const b = document.getElementById('q-probe-bubble');
    const c = document.getElementById('q-probe-confirm');
    const p = document.getElementById('q-probe-panel');
    out.__bubbleShadow = b ? getComputedStyle(b).boxShadow : '';
    out.__confirmShadow = c ? getComputedStyle(c).boxShadow : '';
    out.__panelShadow = p ? getComputedStyle(p).boxShadow : '';
    out.__panelBlur = p ? getComputedStyle(p).backdropFilter || getComputedStyle(p).webkitBackdropFilter : '';
    out.__bubbleBlur = b ? (getComputedStyle(b).backdropFilter || getComputedStyle(b).webkitBackdropFilter) : '';
    return out;
  })()`);

  const rgbaCount = (s) => (String(s).match(/rgba?\(/g) || []).length;
  const hasInsetTop = (s) => /inset/.test(s) && /(0px 1px|0 1px|1px 0px)/.test(s);

  // 不假定启动主题：先走真实入口切到深色举证，结束恢复原主题（setTheme 会持久化）
  const initialTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  const setThemeJS = (t) => `(() => { if (typeof setTheme === 'function') setTheme('${t}'); else document.documentElement.setAttribute('data-theme','${t}'); return true; })()`;
  await readJS(setThemeJS('dark'));
  await sleep(500);
  const dark = await snapshot();
  evidence.dark = dark;
  evidence.checks.Q_darkTheme = dark.__theme === 'dark';
  evidence.checks.Q_darkTokensResolve = ['--shadow-rgb','--el-1','--el-2','--el-3','--specular','--glass-bg','--glass-blur'].every((n) => (dark[n] || '').length > 0);
  evidence.checks.Q_darkShadowBase = /0,\s*0,\s*0/.test(dark['--shadow-rgb'] || '');
  evidence.checks.Q_darkThreeTiersDistinct = dark.__bubbleShadow && dark.__confirmShadow && dark.__panelShadow &&
    dark.__bubbleShadow !== dark.__confirmShadow && dark.__confirmShadow !== dark.__panelShadow;
  evidence.checks.Q_darkDoubleLayer = [dark.__bubbleShadow, dark.__confirmShadow, dark.__panelShadow].every((s) => rgbaCount(s) >= 2);
  evidence.checks.Q_darkInsetTop = [dark.__bubbleShadow, dark.__confirmShadow, dark.__panelShadow].every(hasInsetTop);
  evidence.checks.Q_darkPanelBlur = /blur/.test(dark.__panelBlur || '');
  evidence.checks.Q_darkBubbleNoBlur = !/blur/.test(dark.__bubbleBlur || '');
  log('深色快照：' + JSON.stringify(dark));

  // 切浅色
  await readJS(setThemeJS('light'));
  await sleep(400);
  const light = await snapshot();
  evidence.light = light;
  evidence.checks.Q_lightTheme = light.__theme === 'light';
  evidence.checks.Q_lightTokensResolve = ['--shadow-rgb','--el-1','--el-2','--el-3','--specular','--glass-bg','--glass-blur'].every((n) => (light[n] || '').length > 0);
  evidence.checks.Q_lightShadowBase = /30,\s*50,\s*80/.test(light['--shadow-rgb'] || '');
  evidence.checks.Q_lightThreeTiersDistinct = light.__bubbleShadow && light.__confirmShadow && light.__panelShadow &&
    light.__bubbleShadow !== light.__confirmShadow && light.__confirmShadow !== light.__panelShadow;
  evidence.checks.Q_lightDoubleLayer = [light.__bubbleShadow, light.__confirmShadow, light.__panelShadow].every((s) => rgbaCount(s) >= 2);
  evidence.checks.Q_lightInsetTop = [light.__bubbleShadow, light.__confirmShadow, light.__panelShadow].every(hasInsetTop);
  evidence.checks.Q_lightPanelBlur = /blur/.test(light.__panelBlur || '');
  evidence.checks.Q_lightBubbleNoBlur = !/blur/.test(light.__bubbleBlur || '');
  // 明暗同源：同结构不同明度——token 名都存在、四级关系在两套主题下都成立
  evidence.checks.Q_crossThemeIsomorphism =
    ['--el-1','--el-2','--el-3','--specular'].every((n) => dark[n] && light[n]) &&
    dark.__bubbleShadow !== light.__bubbleShadow;
  log('浅色快照：' + JSON.stringify(light));

  await readJS(setThemeJS(initialTheme));
  await sleep(200);
  evidence.restoredTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  evidence.checks.Q_themeRestored = evidence.restoredTheme === initialTheme;
  fs.writeFileSync(path.join(UD, 'quality-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[quality-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'quality-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
