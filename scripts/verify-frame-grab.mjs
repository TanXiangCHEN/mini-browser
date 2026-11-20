#!/usr/bin/env node
/**
 * 跨域 iframe 资源拷贝 · 真实 Electron 端到端验证（npm run frame:e2e）
 *
 * 起两个不同端口的本地服务模拟「主页面 + 跨域播放器 iframe」，在真实
 * sandbox:true / contextIsolation:true 的窗口里：
 *   1. 不注入时拖动 iframe 里的 video → 主页面收不到任何消息（复现故障）；
 *   2. 主进程按产品代码的方式遍历 frame 树注入 FRAME_BRIDGE_SOURCE；
 *   3. 再拖动一次 → 主页面收到 __mbGrab，校验来源、直链与 frameUrl。
 *
 * 不访问外网、不写用户下载目录，产物只在 .tmp/。
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });
const requireCjs = createRequire(import.meta.url);
const pure = requireCjs('../electron/grabber/content-preload.cjs');
const BRIDGE_FILE = join(TMP, 'frame-bridge-injected.js');
writeFileSync(BRIDGE_FILE, pure.FRAME_BRIDGE_SOURCE, 'utf8');

const RUNNER = join(TMP, 'frame-grab-runner.cjs');
writeFileSync(
  RUNNER,
  `
const { app, BrowserWindow } = require("electron");
const { readFileSync } = require("fs");
console.log("[BOOT]argv=" + JSON.stringify(process.argv));
let SRC = "";
try { SRC = readFileSync(${JSON.stringify(BRIDGE_FILE)}, "utf8"); }
catch (e) { console.log("[BOOT]readerr=" + String(e)); }
const TARGET = process.argv[2];
const DRAG = \`(function(){
  var v=document.querySelector('video');
  function ev(t,x,y){return new PointerEvent(t,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:1,pointerId:1,isPrimary:true,pointerType:'mouse'});}
  v.dispatchEvent(ev('pointerdown',50,30));
  document.dispatchEvent(ev('pointermove',80,45));
  document.dispatchEvent(ev('pointerup',80,45));
})()\`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  // 渲染进程日志统一转发：不同 Electron 版本给 msg 加的前缀不一致，不做 ^ 过滤
  win.webContents.on("console-message", (_e, _level, msg) => {
    console.log("[CONSOLE]" + String(msg));
  });
  await win.loadURL(TARGET);
  await new Promise((r) => setTimeout(r, 900));

  const wc = win.webContents;
  const frames = [];
  const walk = (frame, depth) => {
    if (!frame || depth > 6) return;
    frames.push(frame);
    for (const child of frame.frames || []) walk(child, depth + 1);
  };
  try { walk(wc.mainFrame, 0); } catch (e) { console.log("[INJECT]walkerr=" + String(e)); }
  console.log("[INJECT]frames=" + frames.length);

  for (const f of frames) {
    if (f === wc.mainFrame) continue;
    try {
      await f.executeJavaScript(DRAG); // 对照组：尚未注入，不应产生任何回传
      console.log("[PHASE]pre-done");
    } catch (e) { console.log("[INJECT]predragerr=" + String(e)); }
    try {
      await f.executeJavaScript(SRC);
      const state = await f.executeJavaScript(
        "JSON.stringify({bridge:!!window.__mbFrameBridge,draggable:document.querySelector('video').getAttribute('draggable')})",
      );
      console.log("[INJECT]state=" + state);
      await f.executeJavaScript(DRAG);
    } catch (e) { console.log("[INJECT]err=" + String(e)); }
  }
  setTimeout(() => app.exit(0), 1600);
}).catch((e) => console.log("[BOOT]fatal=" + String((e && e.stack) || e)));
`,
);

const frameHtml = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0}video{display:block;width:200px;height:100px;background:#888}</style>
</head><body>
<video id="v" src="clip.mp4" controls></video>
</body></html>`;
const mainHtmlFor = (port) => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
window.addEventListener('message', function (e) {
  var d = e.data;
  if (!d || d.__mbGrab !== 1) return;
  var ok = false;
  try { for (var i = 0; i < window.frames.length; i++) if (window.frames[i] === e.source) ok = true; } catch (err) {}
  console.log('[MBRECV]' + JSON.stringify({
    ok: ok, type: d.type, phase: d.phase,
    url: d.items && d.items[0] && d.items[0].url,
    frameUrl: d.frameUrl
  }));
});
<\/script>
<iframe src="http://127.0.0.1:${port}/frame.html" style="width:420px;height:220px;border:0"></iframe>
</body></html>`;

const servers = [];
const listen = (handler) =>
  new Promise((resolve) => {
    const s = createServer(handler);
    s.listen(0, '127.0.0.1', () => {
      servers.push(s);
      resolve(s.address().port);
    });
  });
const framePort = await listen((req, res) => {
  const isHtml = req.url.startsWith('/frame');
  res.writeHead(200, {
    'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'video/mp4',
    'Cache-Control': 'no-store',
  });
  res.end(isHtml ? frameHtml : 'VIDEO-BYTES');
});
const mainPort = await listen((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(mainHtmlFor(framePort));
});

let electronBin;
try {
  const mod = await import('electron');
  electronBin = mod.default ?? mod;
} catch {
  electronBin = null;
}
if (!electronBin || !existsSync(electronBin)) {
  console.error('[frame-e2e] 找不到 Electron 可执行文件');
  servers.forEach((s) => s.close());
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronBin, [RUNNER, `http://127.0.0.1:${mainPort}/`], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => {
  out += d.toString();
});
child.stderr.on('data', (d) => {
  out += d.toString();
});
const timer = setTimeout(() => child.kill(), 30000);
child.on('exit', (code) => {
  clearTimeout(timer);
  const lines = out.split(/\r?\n/).filter((l) => /\[(MBRECV|INJECT|BOOT|CONSOLE|PHASE)\]/.test(l));
  console.log(`[frame-e2e] Electron exit ${code}`);
  for (const l of lines) console.log('  ' + l.trim());

  const phaseAt = lines.findIndex((l) => l.includes('[PHASE]pre-done'));
  const preRecv = lines.slice(0, phaseAt < 0 ? 0 : phaseAt).filter((l) => l.includes('[MBRECV]'));
  const recv = lines.slice(phaseAt < 0 ? 0 : phaseAt + 1).filter((l) => l.includes('[MBRECV]'));
  const stateLine = lines.find((l) => l.includes('[INJECT]state='));
  const framesLine = lines.find((l) => l.includes('[INJECT]frames='));
  const checks = [];
  const add = (name, ok) => {
    checks.push({ name, ok });
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  };

  add('frame 树包含主 frame 与跨域 iframe', framesLine && Number(framesLine.split('=').pop()) >= 2);
  let state = null;
  try {
    state = JSON.parse(stateLine.slice(stateLine.indexOf('{')));
  } catch {}
  add('桥脚本确实注入到子 frame', !!state && state.bridge === true);
  add('子 frame video 被补上 draggable', !!state && state.draggable === 'true');
  add('未注入时拖动不产生回传（故障复现）', phaseAt >= 0 && preRecv.length === 0);
  add('注入后回传 pending + commit 两条', recv.length === 2);
  let pending = null;
  try {
    pending = JSON.parse(recv[0].slice(recv[0].indexOf('{')));
  } catch {}
  let payload = null;
  try {
    payload = JSON.parse(recv.at(-1).slice(recv.at(-1).indexOf('{')));
  } catch {}
  add('起手阶段只回传 pending，不提前下载', !!pending && pending.phase === 'pending');
  add('松手阶段回传 commit', !!payload && payload.phase === 'commit');
  add('回传来源被识别为直接子 frame', !!payload && payload.ok === true);
  add(
    '回传的是 http(s) 视频直链',
    !!payload &&
      payload.type === 'items' &&
      typeof payload.url === 'string' &&
      payload.url.endsWith(`127.0.0.1:${framePort}/clip.mp4`),
  );
  add(
    '回传带上 iframe 地址作 Referer',
    !!payload && payload.frameUrl === `http://127.0.0.1:${framePort}/frame.html`,
  );

  const failed = checks.filter((c) => !c.ok);
  console.log('');
  if (failed.length) {
    console.log(`[frame-e2e] 结论：FAIL（${failed.length} 项）`);
    if (!lines.length) console.log('原始输出：\n' + out.slice(-1500));
    process.exitCode = 1;
  } else {
    console.log(`[frame-e2e] 结论：PASS（${checks.length} 项）`);
  }
  servers.forEach((s) => s.close());
});
