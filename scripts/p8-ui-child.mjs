/**
 * P8 真机 UI 回读 · Electron 子进程
 *
 * 加载真实 index.html / app.js / app.css / preload.cjs，
 * stub aichat:process-list 返回一条完整过程记录，验证：
 *   1) 结果区「产物 / 过程」页签节点与切换
 *   2) 过程面板渲染（计划 / 轨迹 / 推理摘要 / 产物）
 *   3) AI 气泡「查看工作过程」就地展开（按 turnId 精确取记录）
 * 口径：DOM / computed-style 回读，不是真人点击体验。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.P8_ROOT;
const UD = process.env.P8_UD;
const log = (m) => console.log('[p8-ui] ' + m);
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
  id: 'c1', title: '过程验证', status: 'done', messageCount: 2,
  taskGroup: '', tags: [], workspaceName: '',
};
const state = () => ({
  ok: true, activeId: 'c1',
  active: { id: 'c1', title: '过程验证', workEnabled: true },
  conversations: [CONV],
});

/** 一条完整的过程记录（全部字段都来自主进程脱敏后的形状） */
const PROCESS_TURNS = [
  {
    turnId: 'turn-1', at: Date.now(), status: 'done',
    plan: ['核对资料', '整理结论'],
    steps: [
      { tool: 'web_search', round: 1, ms: 120, ok: true, code: 'OK', source: 'call', cached: false, chars: 900, target: 'example.com' },
      { tool: 'workspace_read', round: 2, ms: 35, ok: true, code: 'OK', source: 'cache', cached: true, chars: 240, target: '' },
    ],
    reasoning: '先检索再归纳，这是一段脱敏后的推理摘要。',
    artifactIds: ['art-1'], answerChars: 640, fileChanges: 1,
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
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:artifact-preview', () => ({ ok: true, content: '预览占位' }));
  registerUiHandler('aichat:search', () => ({ ok: true, items: [], total: 0 }));
  // P8：过程记录只读通道
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: PROCESS_TURNS }));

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

  // ---------- 1) 页签节点与切换 ----------
  const tabs = await readJS(`(() => ({
    artifact: !!document.querySelector('[data-dock-tab="artifact"]'),
    process: !!document.querySelector('[data-dock-tab="process"]'),
    panel: !!document.querySelector('#aiProcessPanel'),
    procHidden: document.querySelector('#aiProcessPanel')?.hidden,
  }))()`);
  evidence.tabs = tabs;
  evidence.checks.dockTabsExist = tabs.artifact && tabs.process && tabs.panel && tabs.procHidden === true;
  log('页签节点：' + JSON.stringify(tabs));

  await readJS(`document.querySelector('[data-dock-tab="process"]').click()`);
  await sleep(400);
  const switched = await readJS(`(() => ({
    procHidden: document.querySelector('#aiProcessPanel').hidden,
    artHidden: document.querySelector('#aiArtifactPanel').hidden,
    procOn: document.querySelector('[data-dock-tab="process"]').classList.contains('on'),
    artOn: document.querySelector('[data-dock-tab="artifact"]').classList.contains('on'),
    head: !!document.querySelector('#aiProcessPanel .ai-ext-head'),
    items: document.querySelectorAll('#aiProcessPanel .ai-proc-item').length,
    steps: document.querySelectorAll('#aiProcessPanel .ai-proc__steps li').length,
    reasoning: document.querySelector('#aiProcessPanel .ai-proc__reason')?.textContent || '',
  }))()`);
  evidence.switched = switched;
  evidence.checks.processTabSwitch =
    switched.procHidden === false && switched.artHidden === true && switched.procOn && !switched.artOn;
  evidence.checks.processTimelineRender =
    switched.head && switched.items === 1 && switched.steps === 2 && switched.reasoning.includes('推理摘要');
  log('切到过程页签：' + JSON.stringify(switched));

  // 切回产物页签
  await readJS(`document.querySelector('[data-dock-tab="artifact"]').click()`);
  await sleep(200);
  const back = await readJS(`(() => ({
    procHidden: document.querySelector('#aiProcessPanel').hidden,
    artHidden: document.querySelector('#aiArtifactPanel').hidden,
  }))()`);
  evidence.checks.switchBackToArtifact =
    back.procHidden === true && back.artHidden === false;
  log('切回产物页签：' + JSON.stringify(back));

  // ---------- 2) 气泡就地展开 ----------
  // 构造一条带 turnId 的 AI 气泡并渲染，模拟 done 落定后的消息
  const btnInfo = await readJS(`(() => {
    aiChatLog.push({ kind: 'ai', text: '这是本轮回答', turnId: 'turn-1' });
    aiChatRunning = false;
    renderAiChatLog();
    const btn = document.querySelector('.ai-proc-btn');
    return { has: !!btn, expanded: btn?.getAttribute('aria-expanded') };
  })()`);
  evidence.checks.bubbleBtnPresent = btnInfo.has && btnInfo.expanded === 'false';
  log('气泡按钮：' + JSON.stringify(btnInfo));

  await readJS(`document.querySelector('.ai-proc-btn').click()`);
  await sleep(400);
  const inline = await readJS(`(() => {
    const p = document.querySelector('.ai-proc-inline');
    return {
      has: !!p,
      expanded: document.querySelector('.ai-proc-btn')?.getAttribute('aria-expanded'),
      plan: p ? p.querySelectorAll('.ai-proc__plan li').length : 0,
      steps: p ? p.querySelectorAll('.ai-proc__steps li').length : 0,
      anim: p ? getComputedStyle(p).animationName : '',
    };
  })()`);
  evidence.inline = inline;
  evidence.checks.bubbleInlineExpand =
    inline.has && inline.expanded === 'true' && inline.plan === 2 && inline.steps === 2;
  log('气泡就地展开：' + JSON.stringify(inline));

  // 再点一次收起
  await readJS(`document.querySelector('.ai-proc-btn').click()`);
  await sleep(150);
  const collapsed = await readJS(`(() => ({
    has: !!document.querySelector('.ai-proc-inline'),
    expanded: document.querySelector('.ai-proc-btn')?.getAttribute('aria-expanded'),
  }))()`);
  evidence.checks.bubbleInlineCollapse = !collapsed.has && collapsed.expanded === 'false';
  log('气泡收起：' + JSON.stringify(collapsed));

  // ---------- 3) 降效兜底 ----------
  const rm = await readJS(`(() => {
    const s = [...document.styleSheets].flatMap((ss) => { try { return [...ss.cssRules]; } catch { return []; } });
    return s.some((r) => r.conditionText && r.conditionText.includes('prefers-reduced-motion')
      && /ai-proc-inline/.test(r.cssText || ''));
  })()`);
  evidence.checks.reducedMotionFallback = rm === true;
  log('降效兜底：' + rm);

  evidence.allPass = Object.values(evidence.checks).every(Boolean);
  fs.writeFileSync(path.join(UD, 'p8-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  app.quit();
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[p8-ui] 子进程失败：' + (e?.stack || e));
    fs.writeFileSync(
      path.join(UD, 'p8-ui-evidence.json'),
      JSON.stringify({ ...evidence, fatal: String(e?.stack || e), allPass: false }, null, 2),
    );
    app.quit();
    process.exitCode = 1;
  });
});
