/**
 * K1–K3 配色真机回读 · Electron 子进程
 * 验证：
 *   1) K 级联生效：computed 的 --brand/--accent/--text/--ng-* 解析为新值（不是旧蓝旧橙）
 *   2) K2 浅色背景拍板项 #f4f7fb（换算 rgb(244,247,251)）
 *   3) 明暗双主题切换：两套同名 token 均解析出值，表面三档明度单调
 *   4) --accent 与 --brand 计算值相同（消除两种蓝）
 *   5) 正文链接用 --brand-text，浅色对比足够（脚本侧再算 WCAG）
 * 口径：DOM / computed-style 回读，不是真人点击体验或观感验证。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.K_ROOT;
const UD = process.env.K_UD;
const log = (m) => console.log('[k-ui] ' + m);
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

const CONV = { id: 'c1', title: 'K 验收', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: 'K 验收', workEnabled: false }, conversations: [CONV] });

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

  // 采集当前主题下所有关键 token 的计算值与根元素背景
  const snapshot = () => readJS(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const names = ['--ng-1','--ng-2','--ng-3','--ng-4','--ng-5','--ng-6','--ng-7','--ng-8','--ng-9','--ng-10','--ng-11','--ng-12',
      '--ok-success','--ok-warning','--ok-danger','--ok-info','--brand','--brand-text','--brand-strong','--accent','--warm',
      '--bg','--chrome','--chrome-2','--elev','--text','--muted'];
    const out = {};
    for (const n of names) out[n] = cs.getPropertyValue(n).trim();
    out.__theme = document.documentElement.getAttribute('data-theme');
    out.__bodyBg = getComputedStyle(document.body).backgroundColor;
    return out;
  })()`);

  const toRgb = (s) => {
    const m = String(s).match(/#([0-9a-f]{6})/i);
    if (m) { const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    const r = String(s).match(/rgba?\(([^)]+)\)/);
    if (r) return r[1].split(',').slice(0, 3).map((x) => parseInt(x.trim(), 10));
    return null;
  };
  const lum = (rgb) => {
    if (!rgb) return null;
    const f = (x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    const [r, g, b] = rgb.map(f);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  // ---------- 默认深色 ----------
  // 不假定启动主题：先走真实入口切到深色举证，结束恢复原主题（setTheme 会持久化）
  const initialTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  const setThemeJS = (t) => `(() => { if (typeof setTheme === 'function') setTheme('${t}'); else document.documentElement.setAttribute('data-theme','${t}'); return true; })()`;
  await readJS(setThemeJS('dark'));
  await sleep(500);
  const dark = await snapshot();
  evidence.dark = dark;
  evidence.checks.K_darkTheme = dark.__theme === 'dark';
  evidence.checks.K_darkBrandMigrated = /#3b9cf6/i.test(dark['--brand'] || '');
  evidence.checks.K_darkWarmDesaturated = /#f2943c/i.test(dark['--warm'] || '');
  evidence.checks.K_darkAccentEqualsBrand = (dark['--accent'] || '').toLowerCase() === (dark['--brand'] || '').toLowerCase();
  evidence.checks.K_darkAllTokensResolve = Object.entries(dark)
    .filter(([k]) => k.startsWith('--')).every(([, v]) => v.length > 0);
  evidence.checks.K_darkInkBright = (lum(toRgb(dark['--ng-12'])) || 0) > 0.7;
  log('深色快照：' + JSON.stringify(dark));

  // ---------- 切到浅色 ----------
  await readJS(setThemeJS('light'));
  await sleep(300);
  const light = await snapshot();
  evidence.light = light;
  evidence.checks.K_lightTheme = light.__theme === 'light';
  evidence.checks.K_lightBgIsF4F7FB = (light['--bg'] || '').toLowerCase() === '#f4f7fb';
  evidence.checks.K_lightBodyBgMatches = /244,\s*247,\s*251/.test(light.__bodyBg || '');
  evidence.checks.K_lightBrandMigrated = /#007cdf/i.test(light['--brand'] || '');
  evidence.checks.K_lightWarmDesaturated = /#cc6600/i.test(light['--warm'] || '');
  evidence.checks.K_lightAccentEqualsBrand = (light['--accent'] || '').toLowerCase() === (light['--brand'] || '').toLowerCase();
  evidence.checks.K_lightAllTokensResolve = Object.entries(light)
    .filter(([k]) => k.startsWith('--')).every(([, v]) => v.length > 0);

  // 浅色表面三档明度单调：chrome(ng-3) < bg(ng-2) < chrome-2(ng-1) < elev(#fff)
  const lChrome = lum(toRgb(light['--chrome']));
  const lBg = lum(toRgb(light['--bg']));
  const lCard = lum(toRgb(light['--chrome-2']));
  const lElev = lum(toRgb(light['--elev']));
  evidence.surfaceLums = { chrome: lChrome, bg: lBg, card: lCard, elev: lElev };
  evidence.checks.K_lightSurfaceMonotonic =
    lChrome != null && lBg != null && lCard != null && lElev != null &&
    lChrome < lBg && lBg < lCard && lCard < lElev;
  evidence.checks.K_lightTextDark = (lum(toRgb(light['--ng-12'])) || 1) < 0.1;
  log('浅色快照：' + JSON.stringify(light));
  log('表面明度：' + JSON.stringify(evidence.surfaceLums));

  // 语义状态色四色齐全（明暗均非空且四色互不相同）
  for (const [name, snap] of [['dark', dark], ['light', light]]) {
    const s = ['--ok-success', '--ok-warning', '--ok-danger', '--ok-info'].map((k) => snap[k]);
    evidence.checks['K_' + name + 'SemanticColorsDistinct'] = s.every((x) => x) && new Set(s).size === 4;
  }

  await readJS(setThemeJS(initialTheme));
  await sleep(200);
  evidence.restoredTheme = await readJS('document.documentElement.getAttribute("data-theme")');
  evidence.checks.K_themeRestored = evidence.restoredTheme === initialTheme;
  fs.writeFileSync(path.join(UD, 'k-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[k-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(path.join(UD, 'k-ui-evidence.json'), JSON.stringify({ ...evidence, fatal: String(e?.stack || e) }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
