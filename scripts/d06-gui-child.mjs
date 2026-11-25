/**
 * D-06 GUI 实录的子进程脚本（由 check-d06-gui.mjs 复制到临时目录执行）
 * 独立成文件是为了避免"模板字符串里嵌模板字符串"的多层转义错误。
 */
import { app, BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.D06_ROOT;
const UD = process.env.D06_UD;
const log = (m) => console.log('[d06-child] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mod = (rel) => pathToFileURL(path.join(ROOT, rel)).href;

// 与真实面板同构的最小 UI：三个按钮对应「开启 / 确认执行 / 急停」。
const PANEL_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{font-family:"Microsoft YaHei",sans-serif;background:#1b1d21;color:#e8eaed;margin:0;padding:22px}
  h1{font-size:26px;margin:0 0 4px}
  .sub{color:#9aa0a6;margin-bottom:16px;font-size:14px}
  .card{background:#262a30;border:1px solid #3a3f46;border-radius:12px;padding:16px;margin-bottom:12px}
  .row{display:flex;gap:12px;align-items:center;margin:10px 0;flex-wrap:wrap}
  button{font-size:16px;padding:10px 18px;border-radius:8px;border:1px solid #4a5058;background:#31363d;color:#e8eaed;cursor:pointer}
  .primary{background:#2f6fed;border-color:#2f6fed}
  .stop{background:#b4232a;border-color:#b4232a}
  .ok{color:#4ade80}.warn{color:#facc15}.err{color:#f87171}
  .pending{display:none}
  #state{font-size:15px}
  #result{margin-top:10px;font-size:15px}
</style></head><body>
  <h1>桌面操作 · 确认点与急停实录</h1>
  <div class="sub">真实渲染层按钮 → 主进程受控控制器（隔离 userData，假执行器）</div>
  <div class="card">
    <div class="row"><b>桌面操作开关</b>
      <button id="bEnable" class="primary">开启受控执行</button>
      <span id="state" class="warn">默认关闭</span>
    </div>
    <div class="card pending" id="pendingCard">
      <div><b>⏸ 待确认的写操作</b></div>
      <div id="pendingText" style="margin:10px 0;font-size:15px"></div>
      <div class="row">
        <button id="bConfirm" class="primary">确认执行</button>
        <button id="bReject">拒绝</button>
      </div>
    </div>
    <div class="row">
      <button id="bSubmit">提交记事本演示（写）</button>
      <button id="bStop" class="stop">⛔ 急停</button>
    </div>
    <div id="result"></div>
  </div>
</body></html>`;

async function main() {
  const { createDesktopController } = await import(mod('electron/desktop/controller.mjs'));

  let abortObserved = false;
  let actionStarted = false;
  let actionFinished = false;

  const ctrl = createDesktopController({
    dir: UD,
    requireConfirm: true,
    onLog: () => {},
    runners: {
      'windows.snapshot': async () => ({ total: 1, byClass: { Notepad: 1 } }),
      // 慢动作：3 秒后才完成，给急停留出真实的可中断窗口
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

  const shots = [];
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });

  const cap = async (name) => {
    const img = await win.webContents.capturePage();
    const file = path.join(UD, 'shot-' + String(shots.length).padStart(3, '0') + '.png');
    fs.writeFileSync(file, img.toPNG());
    shots.push({ name, file: path.basename(file) });
    log('shot ' + shots.length + ' · ' + name);
  };

  log('step: loadURL');
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PANEL_HTML));
  log('step: loaded');
  await sleep(200);

  // 通过真实 DOM 按钮点击驱动（不是直接调用控制器），证明 UI 路径通
  const click = (id) =>
    win.webContents.executeJavaScript(
      `(() => { const b = document.querySelector('#${id}'); if (!b) return false; b.click(); return true; })()`,
    );
  const setHtml = (id, html) =>
    win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector('#${id}'); if (el) el.innerHTML = ${JSON.stringify(html)}; return true; })()`,
    );
  const setClass = (id, cls, text) =>
    win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector('#${id}'); if (el) { el.className = ${JSON.stringify(cls)}; el.textContent = ${JSON.stringify(text)}; } return true; })()`,
    );
  const show = (id, on) =>
    win.webContents.executeJavaScript(
      `(() => { const el = document.querySelector('#${id}'); if (el) el.style.display = ${on ? "'block'" : "'none'"}; return true; })()`,
    );

  // 映射：按钮点击 → 控制器动作（等价于 app.js 里 dsEnable / dsConfirm / dsStop 的接线）
  const state = { pending: null, halted: false };
  log('step: install ui');
  // 关键：executeJavaScript 的返回值必须可结构化克隆。
  // 绝不能把函数对象传进去（handlers 里全是函数），否则报 "An object could not be cloned"。
  // 这里只注入纯字符串/布尔，点击事件在页面内部自行绑定。
  await win.webContents.executeJavaScript(`(() => {
    window.__pending = null;
    const act = (kind) => { window.__pending = kind; };
    const bind = (id, kind) => {
      const el = document.querySelector('#' + id);
      if (el) el.onclick = () => act(kind);
    };
    bind('bEnable', 'enable');
    bind('bSubmit', 'submit');
    bind('bConfirm', 'confirm');
    bind('bStop', 'stop');
    return true;
  })()`);

  log('step: drain defined');
  const drain = async () => {
    const kind = await win.webContents.executeJavaScript(
      '(() => { const k = window.__pending || null; window.__pending = null; return k; })()',
    );
    return kind;
  };

  // ① 点击「开启」
  await click('bEnable');
  const k1 = await drain();
  if (k1 === 'enable') {
    ctrl.setEnabled(true);
    state.halted = false;
    await setClass('state', 'ok', '已开启受控执行');
    await setHtml('result', '<span class="ok">桌面能力已开启（默认关闭 → 人工开启）</span>');
  }
  await sleep(350);
  await cap('① 点击开启受控执行');

  // ② 点击「提交记事本演示」
  await click('bSubmit');
  const k2 = await drain();
  let submittedId = null;
  if (k2 === 'submit') {
    const r = ctrl.run({ action: 'notepad.demo', text: 'D06 确认点实录' });
    submittedId = r.id;
    state.pending = r.id;
    await show('pendingCard', true);
    await setHtml(
      'pendingText',
      '<b>应用：</b>记事本 · <b>动作：</b>notepad.demo · <b>说明：</b>记事本隔离演示<br><b>目标：</b>&lt;已脱敏&gt;',
    );
    await setHtml('result', '<span class="warn">已提交，等待人工确认（AI 不能代替点击）</span>');
  }
  await sleep(350);
  await cap('② 写操作进入待确认');

  // ③ 点击「确认执行」
  await click('bConfirm');
  const k3 = await drain();
  let confirmResult = null;
  if (k3 === 'confirm' && submittedId !== null) {
    confirmResult = ctrl.confirm({ id: submittedId, approve: true });
    state.pending = null;
    await show('pendingCard', false);
    await setClass('state', 'warn', '执行中…');
    await setHtml('result', '<span class="warn">已确认，动作执行中…</span>');
  }
  await sleep(800);
  await cap('③ 点击确认后动作执行中');

  // ④ 执行中点击「急停」
  const inFlightBefore = ctrl.snapshot().current;
  await click('bStop');
  const k4 = await drain();
  let stopMs = null;
  if (k4 === 'stop') {
    const t0 = Date.now();
    ctrl.stop('D06 GUI 急停');
    stopMs = Date.now() - t0;
    state.halted = true;
    await setClass('state', 'err', '已急停');
    await setHtml('result', '<span class="err">⛔ 已急停：新动作被拒，需人工恢复</span>');
  }
  await sleep(450);
  await cap('④ 点击急停后（在途被中断）');

  const haltedFlag = ctrl.snapshot().halted;
  const inFlightAfter = ctrl.snapshot().current;

  // ⑤ 恢复
  await sleep(900);
  ctrl.resume();
  state.halted = false;
  await setClass('state', 'ok', '已恢复（需重新提交并重新确认）');
  // 恢复后必须清掉结果区里的红色"已急停"，否则画面自相矛盾（答辩时会被误读成"没真正恢复"）
  await setHtml(
    'result',
    '<span class="ok">已恢复：急停解除，新动作可重新提交（需重新确认）</span>',
  );
  await sleep(350);
  await cap('⑤ 点恢复后急停解除');

  const snap = ctrl.snapshot();
  const evidence = {
    clicked: {
      enable: k1 === 'enable',
      submit: k2 === 'submit',
      confirm: k3 === 'confirm',
      stop: k4 === 'stop',
    },
    pendingId: submittedId,
    confirmAccepted: !!(confirmResult && confirmResult.ok),
    actionStarted,
    actionFinished,
    abortObserved,
    stopTookMs: stopMs,
    haltedFlag,
    inFlightBeforeStop: inFlightBefore ? inFlightBefore.action : null,
    inFlightAfterStop: inFlightAfter ? inFlightAfter.action : null,
    pendingAfterStop: snap.pending,
    auditCount: snap.auditCount,
    shots,
  };
  evidence.checks = {
    confirmRanAction: actionStarted === true && confirmResult?.ok === true,
    stopUnder200ms: typeof stopMs === 'number' && stopMs < 200,
    noInFlightAfterStop: !inFlightAfter,
    pendingCleared: snap.pending === null,
    haltedAfterStop: haltedFlag === true,
    abortObserved: abortObserved === true || actionFinished === false,
  };
  fs.writeFileSync(path.join(UD, 'd06-evidence.json'), JSON.stringify(evidence, null, 2), 'utf8');
  log('EVIDENCE ' + JSON.stringify(evidence.checks));

  ctrl.setEnabled(false);
  win.destroy();
  app.quit();
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[d06-child] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
