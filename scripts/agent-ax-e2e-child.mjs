/**
 * P1 · CDP AX 语义快照真机冒烟（Electron 子进程）
 *
 * 与 test/agentAx.test.ts 的假 CDP 不同，这里跑在真实 Electron 主进程：
 *   真实 BrowserWindow → 真实 WebContents.debugger → Accessibility.getFullAXTree
 *   → eN 角色 ref → click / type → executeJavaScript 回读 → 导航后 stale 校验
 *
 * 不加载项目 main.mjs、不开启 agent bridge、不触碰任何用户文件；
 * 页面是两个临时 file:// 页，userData 隔离。证据写到 AX_E2E_UD/ax-e2e-evidence.json。
 */
import { app, BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.AX_E2E_ROOT;
const UD = process.env.AX_E2E_UD;
const log = (m) => console.log('[ax-e2e] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pageHtml(buttonLabel) {
  return (
    '<!doctype html><meta charset="utf-8"><title>AX E2E · ' +
    buttonLabel +
    '</title>' +
    '<button id="btn" onclick="document.getElementById(\'out\').textContent=\'clicked:\'+this.textContent">' +
    buttonLabel +
    '</button>' +
    '<input id="q" type="text" aria-label="搜索">' +
    '<input id="pw" type="password" aria-label="密码框">' +
    '<div id="out">init</div>'
  );
}

async function main() {
  const { createAxFromWc } = await import(pathToFileURL(join(ROOT, 'electron/agent/ax.mjs')).href);

  const page1 = join(UD, 'page1.html');
  const page2 = join(UD, 'page2.html');
  writeFileSync(page1, pageHtml('登录'), 'utf8');
  writeFileSync(page2, pageHtml('第二页按钮'), 'utf8');

  const win = new BrowserWindow({
    width: 900,
    height: 620,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  const ev = {
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    checks: {},
  };

  try {
    await wc.loadURL(pathToFileURL(page1).href);
    await Promise.race([
      wc.executeJavaScript(
        'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), { once: true }); })',
      ),
      sleep(5000),
    ]);
    log('页面 1 就绪：' + wc.getURL());

    const attachedBefore = !!(wc.debugger.isAttached && wc.debugger.isAttached());
    const ax = createAxFromWc(wc);

    // ① 真机 AX 快照（createAxFromWc 是懒 attach，必须取快照后再读 attached）
    const snap = await ax.snapshot(60);
    const attachedAfter = !!(wc.debugger.isAttached && wc.debugger.isAttached());
    ev.debugger = { attachedBefore, attachedAfter };

    // 诊断：真机 password 输入框的 AX 节点到底带哪些字段（不记录 value 原文）
    const rawTree = await wc.debugger.sendCommand('Accessibility.getFullAXTree', {});
    ev.axDebug = (rawTree.nodes || [])
      .filter((n) => String(n.role?.value || '').toLowerCase() === 'textbox')
      .map((n) => ({
        name: n.name?.value,
        props: (n.properties || []).map((p) => p.name),
        ignored: n.ignored,
        backendNodeId: n.backendNodeId,
      }));
    log('AX textbox 原始节点：' + JSON.stringify(ev.axDebug));
    ev.snapshot = {
      mode: snap.mode,
      n: snap.n,
      i: snap.i,
      items: (snap.items || []).map((x) => ({
        ref: x.ref,
        role: x.role,
        name: x.name,
        sensitive: x.sensitive,
      })),
    };
    log('AX 紧凑快照：' + snap.i + '（共 ' + snap.n + ' 项）');

    const btn = (snap.items || []).find((x) => x.role === 'button' && x.name === '登录');
    const box = (snap.items || []).find((x) => x.role === 'textbox' && x.name === '搜索');
    if (!btn || !box) throw new Error('真机 AX 树缺少预期按钮/输入框，无法继续闭环');

    // ② 角色 ref 点击 + 真实回读
    const clicked = await ax.click(btn.ref);
    const outText = await wc.executeJavaScript("document.getElementById('out').textContent");
    ev.click = { ref: btn.ref, result: clicked, readback: outText };
    log('click(' + btn.ref + ') → 回读 out=' + outText);

    // ③ 角色 ref 输入 + 真实回读
    const typed = await ax.type(box.ref, '关键词');
    const inputValue = await wc.executeJavaScript("document.getElementById('q').value");
    ev.type = { ref: box.ref, result: typed, readback: inputValue };
    log('type(' + box.ref + ') → 回读 value=' + inputValue);

    // ④ 导航后旧 ref 必须报 AX_STALE，不能静默点到新页面的同名元素
    const oldRef = btn.ref;
    await wc.loadURL(pathToFileURL(page2).href);
    await sleep(300);
    let staleCode = null;
    let staleText = '';
    try {
      ax.resolve(oldRef);
    } catch (e) {
      staleCode = e?.code || null;
      staleText = String(e?.message || e);
    }
    ev.stale = { ref: oldRef, code: staleCode, message: staleText };
    log('导航后 resolve(' + oldRef + ') → ' + staleCode);

    // ⑤ 新页重新快照，确认会话能恢复
    const snap2 = await ax.snapshot(60);
    ev.secondSnapshot = { mode: snap2.mode, n: snap2.n, i: snap2.i };
    log('页面 2 AX 快照：' + snap2.i);

    ev.checks = {
      axTreeReadable: snap.mode === 'ax' && snap.n >= 3,
      roleRefGenerated: !!btn && !!box,
      compactHasRoleName: String(snap.i).includes('button 登录'),
      passwordMasked: String(snap.i).includes('密码框 !'),
      clickRoundTrip: outText === 'clicked:登录',
      typeRoundTrip: inputValue === '关键词',
      staleAfterNavigation: staleCode === 'AX_STALE',
      sessionRecovered: snap2.mode === 'ax' && String(snap2.i).includes('button 第二页按钮'),
      debuggerReused: attachedAfter === true,
    };
  } catch (e) {
    ev.error = String(e?.stack || e?.message || e);
    log('FAIL ' + ev.error);
    ev.checks = { ...ev.checks, noException: false };
  }

  writeFileSync(join(UD, 'ax-e2e-evidence.json'), JSON.stringify(ev, null, 2), 'utf8');
  log('EVIDENCE ' + JSON.stringify(ev.checks));
  win.destroy();
  app.exit(Object.values(ev.checks).every((v) => v === true) ? 0 : 1);
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[ax-e2e] FAIL ' + (e && (e.stack || e)));
    app.exit(1);
  }),
);
