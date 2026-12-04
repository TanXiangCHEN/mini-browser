/**
 * 阶段1 failover · 真机 UI 闭环（Electron 子进程）
 *
 * 与 d06-gui-real-child 同范式：加载真实的 index.html / app.js / app.css / preload.cjs，
 * 注册真实的 registerAiChat（wire → session → client 全链路），两个模型端点指向
 * 本进程内起的 mock SSE 服务（主档 503 → 备用成功）。
 *
 * mock 服务刻意放在 Electron 进程内：本会话沙箱对 spawned 子进程做了网络隔离，
 * driver 进程的 server 连不上；同进程回环不经隔离，而 client 的 fetch / 配置 / 事件
 * 全部走真实代码，验证价值不打折。
 *
 * 安全：隔离 userData（经 FAILOVER_UD 传入），不碰用户真实配置；驱动完即退出。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import http from 'node:http';

const ROOT = process.env.FAILOVER_ROOT;
const UD = process.env.FAILOVER_UD;
const log = (m) => console.log('[failover-ui] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hits = { primary: 0, backup: 0 };
const keys = { primary: '', backup: '' };

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: 'http://127.0.0.1:' + server.address().port + '/v1' };
}

/** 主档：永远 503（可切故障），立即响应不等请求体 */
function primaryHandler(req, res) {
  hits.primary += 1;
  keys.primary = String(req.headers.authorization || '');
  log('mock 主档命中 #' + hits.primary + ' auth=' + (keys.primary || '(无)'));
  req.resume();
  res.writeHead(503, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'mock primary down', type: 'server_error' } }));
}

/** 备用：流式返回「来自备用」，记录 authorization */
function backupHandler(req, res) {
  hits.backup += 1;
  keys.backup = String(req.headers.authorization || '');
  log('mock 备用命中 #' + hits.backup + ' auth=' + (keys.backup || '(无)'));
  req.resume();
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '来自备用' } }] }) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}

async function main() {
  const primary = await listen(primaryHandler);
  const backup = await listen(backupHandler);
  log('进程内 mock：主档 ' + primary.url + '（503）/ 备用 ' + backup.url + '（SSE 成功）');

  const [{ createAiChatWindows }, { registerAiChat }] = await Promise.all([
    import(pathToFileURL(path.join(ROOT, 'electron/aichat/windows.mjs')).href),
    import(pathToFileURL(path.join(ROOT, 'electron/aichat/wire.mjs')).href),
  ]);

  // 可信来源守卫：只认本进程自己加载的 index.html（真实 UI 即从此发出）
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

  const win = new BrowserWindow({
    width: 1440,
    height: 980,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
    },
  });
  const windowContexts = new Map([[1, { windowNo: 1, win, lastFocus: Date.now() }]]);
  const windows = createAiChatWindows({ windowContexts, activeWindowId: () => 1 });

  // 真实 wire：设备级 config / session / client 全链路，隔离 userData
  const chat = registerAiChat({
    ipcMain,
    registerUiHandler,
    assertTrustedSender,
    windows,
    userDataDir: () => UD,
    activeWc: () => null,
    runAction: null,
  });
  log('真实 registerAiChat 已注册（隔离 userData）');

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  win.show();
  win.focus();
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(5000),
  ]);
  await sleep(800);
  log('真实 UI 已加载：' + win.webContents.getTitle());

  // 在渲染层挂事件订阅（真实 omnibox:aichat-event），把事件存到 window 上供回读
  await win.webContents.executeJavaScript(`
    window.__foEvents = [];
    (window.omnibox.onAiChatEvent || (()=>{}))((ev) => {
      window.__foEvents.push({ type: ev.type, text: String(ev.text || ''), reason: ev.reason || '' });
    });
    true;
  `);

  const opened = await win.webContents.executeJavaScript(
    "(() => { try { openAiChat(); return !!document.querySelector('#aiChatInput'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  log('AI 面板打开：' + opened);
  await sleep(500);

  // 通过真实 IPC 配置两个连接（主档坏 / 备用好），设 activeId=primary
  const cfg = (patch) =>
    win.webContents.executeJavaScript(
      'window.omnibox.aiChatConfigSet(' + JSON.stringify(patch) + ')',
    );
  const r1 = await cfg({
    connection: {
      id: 'primary',
      label: '主档（故障）',
      endpoint: primary.url,
      model: 'mock-main',
      models: [{ id: 'mock-main', label: '主档' }],
      modelMode: 'manual',
      apiKey: 'sk-primary-secret',
    },
  });
  const r2 = await cfg({
    connection: {
      id: 'backup',
      label: '备用（正常）',
      endpoint: backup.url,
      model: 'mock-backup',
      models: [{ id: 'mock-backup', label: '备用' }],
      modelMode: 'manual',
      apiKey: 'sk-backup-secret',
    },
  });
  await cfg({ activeId: 'primary' });
  log('双连接配置：' + JSON.stringify({ primary: r1?.ok, backup: r2?.ok }));
  if (!r1?.ok || !r2?.ok) throw new Error('双连接配置失败');

  const cfgState = await win.webContents.executeJavaScript('window.omnibox.aiChatConfigGet()');
  const connCount = cfgState?.connections?.length || 0;
  log('publicState 连接数=' + connCount + '（不应含明文 key）');
  if (connCount !== 2) throw new Error('配置应有两个连接');
  const publicJson = JSON.stringify(cfgState);
  if (/sk-primary-secret|sk-backup-secret/.test(publicJson))
    throw new Error('publicState 泄漏了明文 key');

  // 真实 UI 输入 + 点发送按钮
  await win.webContents.executeJavaScript(`
    (() => {
      const input = document.querySelector('#aiChatInput');
      if (!input) return false;
      input.value = '阶段1 failover 真机验证：请回答一句确认';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await sleep(200);
  const sent = await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('#aiChatSend'); if (!b) return false; b.click(); return true; })()",
  );
  log('点击真实发送按钮：' + sent);
  // 等主档 503 → 切备用 → SSE 回复落地
  for (let i = 0; i < 12 && hits.backup === 0; i++) await sleep(500);

  // 回读 UI 事件流与对话正文
  const events = await win.webContents.executeJavaScript('window.__foEvents.slice()');
  const logText = await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('#aiChatLog'); return el ? el.innerText : ''; })()",
  );
  const switched = events.find((e) => e.type === 'notice' && /切换/.test(e.text));
  const eventsJson = JSON.stringify(events);
  const gotReply = /来自备用/.test(logText);

  log('事件流：' + eventsJson.slice(0, 600));
  log('UI 正文含「来自备用」：' + gotReply);

  const screenshot = await win.webContents.capturePage().catch(() => null);
  if (screenshot) {
    const png = screenshot.toPNG();
    if (png && png.length > 1000) {
      fs.writeFileSync(path.join(UD, 'failover-ui.png'), png);
      log('证据截图已保存（' + png.length + ' 字节）');
    }
  }

  const checks = {
    twoConnectionsConfigured: connCount === 2,
    publicStateNoKey: !/sk-primary-secret|sk-backup-secret/.test(publicJson),
    sendClicked: sent === true,
    switchNoticeShown: !!switched,
    switchReasonServerError:
      !!switched && /SERVER_ERROR|5\d\d|故障|服务/.test(switched.text + switched.reason),
    backupReplyInUI: gotReply,
    eventsNoKey: !/sk-primary-secret|sk-backup-secret/.test(eventsJson),
    primaryHitOnce: hits.primary === 1,
    backupHitOnce: hits.backup === 1,
    backupUsedOwnKey: /sk-backup-secret/.test(keys.backup),
    primaryUsedOwnKey: /sk-primary-secret/.test(keys.primary),
  };
  const evidence = {
    checks,
    events,
    switchNotice: switched || null,
    uiTextTail: logText.slice(-300),
    cfgConnections: connCount,
    hits,
    keys: { primary: keys.primary, backup: keys.backup },
    screenshot: fs.existsSync(path.join(UD, 'failover-ui.png')) ? 'failover-ui.png' : '',
  };
  fs.writeFileSync(path.join(UD, 'failover-ui-evidence.json'), JSON.stringify(evidence, null, 2));
  log('EVIDENCE ' + JSON.stringify(checks));

  primary.server.closeAllConnections?.();
  backup.server.closeAllConnections?.();
  primary.server.close();
  backup.server.close();
  chat.disposeWindow?.(1);
  win.destroy();
  app.quit();
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[failover-ui] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
