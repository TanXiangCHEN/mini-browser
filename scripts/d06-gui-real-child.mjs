/**
 * D-06 · 真实 UI 的确认点与急停实录（子进程）
 *
 * 与 check-d06-gui.mjs 的复刻面板不同：这里加载**真实的 index.html / app.js / app.css
 * 与真实的 preload.cjs**，通过真实 IPC（desktop:enable / desktop:run / desktop:confirm /
 * desktop:stop）驱动真实桌面面板，并点击面板里真实的按钮。
 *
 * 为什么值得多花这一步：答辩现场打开的就是这个面板。
 * 复刻面板只能证明"控制器逻辑对"，不能证明"真实面板的按钮接线对"。
 *
 * 安全：隔离 userData、假执行器（不开关真实应用、不改用户文件）。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.D06_ROOT;
const UD = process.env.D06_UD;
const log = (m) => console.log('[d06-real] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { createDesktopController } = await import(
    pathToFileURL(path.join(ROOT, 'electron/desktop/controller.mjs')).href
  );

  // 假执行器：慢动作，给急停留出真实可中断窗口
  let actionStarted = false;
  let abortObserved = false;
  let actionFinished = false;
  const ctrl = createDesktopController({
    dir: UD,
    requireConfirm: true,
    onLog: () => {},
    // 与真实主进程一致：任务结算后推一次状态，避免面板残留"正在操作"
    onResult: () => pushState(),
    runners: {
      'windows.snapshot': async () => ({ total: 1, byClass: { Notepad: 1 } }),
      'notepad.demo': async (task, ctx) => {
        actionStarted = true;
        const ended = await new Promise((resolve) => {
          if (ctx.signal.aborted) return resolve('aborted');
          ctx.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
          setTimeout(() => resolve('done'), 3000);
        });
        if (ended === 'aborted') abortObserved = true;
        else actionFinished = true;
        return { ok: true, steps: [{ name: 'write', ok: true }], kept: false };
      },
    },
  });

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

  const pushState = () => {
    if (!win.isDestroyed()) win.webContents.send('omnibox:desktop-state', ctrl.snapshot());
  };

  // 真实面板用到的 IPC 通道，全部走与主进程一致的守卫语义（此处只校验调用方是本窗口）
  const trusted = (e) => e.sender.id === win.webContents.id;
  const deny = { ok: false, error: 'untrusted sender' };

  ipcMain.handle('desktop:state', (e) => (trusted(e) ? ctrl.snapshot() : deny));
  ipcMain.handle('desktop:enable', (e, { enabled } = {}) => {
    if (!trusted(e)) return deny;
    const s = ctrl.setEnabled(enabled);
    pushState();
    return s;
  });
  // 契约：凡被 UI 用 setDesktopState 渲染的通道，一律回状态快照。
  // （返回"操作结果"会让面板被没有 enabled/actionList 的对象覆盖 —— D-06 抓到的真实缺陷。）
  ipcMain.handle('desktop:run', (e, task) => {
    if (!trusted(e)) return deny;
    ctrl.run(task || {});
    pushState();
    return ctrl.snapshot();
  });
  ipcMain.handle('desktop:confirm', (e, { id, approve } = {}) => {
    if (!trusted(e)) return deny;
    const r = ctrl.confirm({ id, approve });
    lastConfirmOk = !!(r && r.ok);
    pushState();
    return ctrl.snapshot();
  });
  ipcMain.handle('desktop:reject', (e, { reason } = {}) => {
    if (!trusted(e)) return deny;
    ctrl.rejectPending(reason || '用户拒绝');
    pushState();
    return ctrl.snapshot();
  });
  let lastStopMs = null;
  let lastConfirmOk = false;
  ipcMain.handle('desktop:stop', (e, { reason } = {}) => {
    if (!trusted(e)) return deny;
    // 真实测量：从进入 handler 到 stop() 返回（含 abort 派发）
    const t0 = process.hrtime.bigint();
    const s = ctrl.stop(reason || 'UI 急停');
    lastStopMs = Number((process.hrtime.bigint() - t0) / 1000000n);
    pushState();
    return s;
  });
  ipcMain.handle('desktop:resume', (e) => {
    if (!trusted(e)) return deny;
    const s = ctrl.resume();
    pushState();
    return s;
  });
  ipcMain.handle('desktop:audit', (e, { limit } = {}) =>
    trusted(e) ? { ok: true, entries: ctrl.readAuditFile(limit) } : deny,
  );

  const shots = [];
  /**
   * capturePage 在窗口/合成器尚未就绪时会抛 UnknownVizError（Chromium 图形侧错误）。
   * 这不是我们的逻辑错，而是调用时机问题。这里做两件事：
   *   1. 截图前等一帧渲染完成（保证窗口已有内容）；
   *   2. 失败做有限重试（最多 6 次，指数退避），仍失败才抛真实错误。
   * 不做无限重试，也不把失败静默当成功。
   */
  const cap = async (name) => {
    await win.webContents.executeJavaScript(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
    );
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const img = await win.webContents.capturePage();
        const png = img.toPNG();
        if (!png || png.length < 1000)
          throw new Error('截图内容为空（' + (png ? png.length : 0) + ' 字节）');
        const file = path.join(UD, 'shot-' + String(shots.length).padStart(3, '0') + '.png');
        fs.writeFileSync(file, png);
        shots.push({ name, file: path.basename(file) });
        log('shot ' + shots.length + ' · ' + name);
        return;
      } catch (e) {
        lastErr = e;
        log('capturePage 第 ' + (attempt + 1) + ' 次失败：' + (e?.message || e));
        await sleep(150 + attempt * 200);
      }
    }
    throw lastErr || new Error('截图失败');
  };

  // 加载真实 UI（不依赖网络：index.html 是本地文件）
  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  // 等真实 UI 渲染完成（带超时兜底：绝不再用无超时的等待，否则整条自检会挂死）
  win.show();
  win.focus();
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(4000),
  ]);
  log('渲染就绪（readyState complete）');
  await sleep(600);
  log('真实 UI 已加载：' + win.webContents.getTitle());

  // 打开真实桌面面板（app.js 的 openDrawer('desktop')）
  const opened = await win.webContents.executeJavaScript(
    "(() => { try { openDrawer('desktop'); return !!document.querySelector('.ds-allow-row, .ds-notice'); } catch (e) { return 'ERR:' + e.message; } })()",
  );
  log('面板打开：' + opened);
  await sleep(500);
  await cap('① 真实面板：默认关闭');

  // ① 点真实开关（#dsEnable 是真实面板里的 checkbox）
  await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('#dsEnable'); if (!el) return false; el.checked = true; el.dispatchEvent(new Event('change', {bubbles:true})); return true; })()",
  );
  await sleep(500);
  const enabledNow = ctrl.isEnabled();
  log('点击开关后 enabled=' + enabledNow);
  await cap('② 真实面板：开启受控执行');

  // ② 通过真实 IPC 提交写操作（等价外部 AI/面板发起），再点真实的「确认执行」按钮
  // desktop:run 现在返回状态快照；pending 在快照里，不在"操作结果"里。
  const submitted = await win.webContents.executeJavaScript(
    "window.omnibox.desktopRun({ action: 'notepad.demo', text: 'D06 真实面板实录' })",
  );
  const pendingIdFromState = submitted?.pending?.id ?? null;
  log(
    'desktop:run 返回结构 keys=' +
      Object.keys(submitted || {}).join(',') +
      ' | enabled=' +
      submitted?.enabled +
      ' | pending=' +
      JSON.stringify(submitted?.pending),
  );
  await sleep(500);
  await packPending();
  await cap('③ 真实面板：待确认 + 确认执行按钮');

  const clickedConfirm = await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('#dsConfirm'); if (!b) return false; b.click(); return true; })()",
  );
  log('点击真实「确认执行」：' + clickedConfirm);
  await sleep(800);
  await cap('④ 真实面板：确认后执行中');

  // ④ 执行中点真实「急停」按钮
  const inFlightBefore = ctrl.snapshot().current;
  const clickedStop = await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('#dsStop'); if (!b) return false; b.click(); return true; })()",
  );
  await sleep(200);
  const stopMs = lastStopMs;
  await sleep(500);
  await cap('⑤ 真实面板：急停后');

  const halted = ctrl.snapshot().halted;
  const inFlightAfter = ctrl.snapshot().current;

  // ⑤ 点真实「恢复」
  const clickedResume = await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('#dsResume'); if (!b) return false; b.click(); return true; })()",
  );
  await sleep(400);
  await cap('⑥ 真实面板：恢复后');
  const pendingAfter = ctrl.snapshot().pending;

  const evidence = {
    panelOpened: opened === true,
    enabledByRealToggle: enabledNow === true,
    submittedId: pendingIdFromState,
    submittedPending: (submitted?.pending?.id ?? null) !== null,
    clickedConfirm,
    confirmAccepted: lastConfirmOk,
    clickedStop,
    stopTookMs: stopMs,
    haltedFlag: halted,
    inFlightBeforeStop: inFlightBefore ? inFlightBefore.action : null,
    inFlightAfterStop: inFlightAfter ? inFlightAfter.action : null,
    clickedResume,
    pendingAfterStop: pendingAfter,
    actionStarted,
    actionFinished,
    abortObserved,
    shots,
  };
  evidence.checks = {
    panelOpened: opened === true,
    realToggleEnabled: enabledNow === true,
    writeEnteredPending: pendingIdFromState !== null,
    confirmButtonWorked: clickedConfirm === true && actionStarted === true,
    stopButtonWorked: clickedStop === true && halted === true,
    stopUnder200ms: typeof stopMs === 'number' && stopMs < 200,
    inFlightCleared: !inFlightAfter,
    pendingCleared: pendingAfter === null,
    abortObserved: abortObserved === true,
    resumeButtonWorked: clickedResume === true,
  };
  fs.writeFileSync(
    path.join(UD, 'd06-real-evidence.json'),
    JSON.stringify(evidence, null, 2),
    'utf8',
  );
  log('EVIDENCE ' + JSON.stringify(evidence.checks));

  ctrl.setEnabled(false);
  win.destroy();
  app.quit();

  async function packPending() {
    return win.webContents.executeJavaScript(
      "(() => { const el = document.querySelector('.ds-pending'); return !!el; })()",
    );
  }
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[d06-real] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
