/**
 * 安装版回答渲染观感截图 · Electron 子进程
 * 复用现有回读探针的 IPC mock，加载真实 index.html + app.js + app.css，
 * 注入「用户提问 → sources → done」事件，capturePage 截图（暗/浅各一张）。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.DEMO_ROOT;
const OUT = process.env.DEMO_OUT;
const log = (m) => console.log('[answer-shot] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const CONV = { id: 'c1', title: '真实模型输出', status: 'done', messageCount: 0, taskGroup: '', tags: [], workspaceName: '' };
const state = () => ({ ok: true, activeId: 'c1', active: { id: 'c1', title: '真实模型输出', workEnabled: false }, conversations: [CONV] });

// 真实输出 + 脱敏配置视图来自 real-answer-probe.mjs（API Key 绝不落盘）
const REAL_FILE = path.join(OUT, 'real-answer.json');
const real = JSON.parse(fs.readFileSync(REAL_FILE, 'utf8'));
const ANSWER = String(real.answer || '');
const CONFIG_STATE = real.configState || null;
if (!ANSWER || !CONFIG_STATE) throw new Error('real-answer.json 缺少 answer/configState');
log('真实输出来源：' + real.provider + ' / ' + real.model + '，' + ANSWER.length + ' 字');

async function main() {
  const win = new BrowserWindow({
    width: 1440, height: 960, show: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  // config-get 回真实脱敏配置（只含 maskedKey，无明文），底栏显示真实连接/模型
  registerUiHandler('aichat:config-get', () => CONFIG_STATE);
  for (const name of ['aichat:usage-summary', 'cli:state', 'memory:list', 'skills:list']) {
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
  const js = (code) => win.webContents.executeJavaScript(code);
  const setTheme = (t) => js(`(() => { try { setTheme(${JSON.stringify(t)}); } catch (e) { document.documentElement.setAttribute('data-theme',${JSON.stringify(t)}); } return document.documentElement.getAttribute('data-theme'); })()`);

  // 打开 AI 面板，注入一轮真实事件序列（mock 的是 IPC 数据，不是渲染逻辑）
  await setTheme('dark');
  await js(`(() => { try { if (typeof enterAiChatFullscreen === 'function') enterAiChatFullscreen(); else document.querySelector('#aiHeadFull')?.click(); } catch (e) {} })()`);
  await sleep(400);
  await js(`handleAiChatEvent({ type: 'user', convId: 'c1', text: '给我一份简短的晨练建议，要带加粗和表格' })`);
  await js(`handleAiChatEvent({ type: 'done', convId: 'c1', text: ${JSON.stringify(ANSWER)}, turnId: 't1' })`);
  await sleep(900);

  const snap = async (name) => {
    let img = null;
    for (let i = 0; i < 6; i++) {
      try { img = await win.webContents.capturePage(); break; }
      catch (e) { log('capturePage 第 ' + (i + 1) + ' 次失败：' + e.message + '，重试'); await sleep(500); }
    }
    if (!img) throw new Error('capturePage 连续 6 次失败');
    const p = path.join(OUT, name + '.png');
    fs.writeFileSync(p, img.toPNG());
    const thumb = img.resize({ width: 1100 });
    fs.writeFileSync(path.join(OUT, name + '-thumb.png'), thumb.toPNG());
    log('截图 ' + p + ' 尺寸=' + img.getSize().width + 'x' + img.getSize().height);
  };

  await snap('answer-real-dark');
  await setTheme('light');
  await sleep(900);
  await snap('answer-real-light');

  const check = await js(`(() => {
    const log = document.querySelector('#aiChatLog');
    const bubbles = log ? [...log.querySelectorAll('.rt-bubble-row:not(.right) .ai-bubble')] : [];
    const b = bubbles[bubbles.length - 1];
    return { md: !!b?.classList.contains('ai-md'), strong: b?.querySelectorAll('strong').length || 0,
      tableRows: b?.querySelectorAll('tbody tr').length || 0, cite: b?.querySelectorAll('.ai-cite').length || 0 };
  })()`);
  log('渲染回读：' + JSON.stringify(check));
  if (!check.md || check.strong < 1 || check.tableRows < 2) throw new Error('渲染回读未通过');
  log('完成');
  app.quit();
}
app.whenReady().then(() => {
  main().catch((e) => { console.error('[answer-shot] 失败：' + (e?.stack || e)); app.quit(); process.exitCode = 1; });
});
