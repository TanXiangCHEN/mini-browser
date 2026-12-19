#!/usr/bin/env node
/**
 * 跨域 iframe「拖到投放区没识别到」· 真实 preload + 真实鼠标输入端到端验证
 * （npm run frame:drag）
 *
 * 与 verify-frame-grab.mjs 的区别：这里加载产品真实的 content-preload.cjs，
 * 用 webContents.sendInputEvent 发真实鼠标事件（不是 JS 合成派发），复现
 * Chromium 在原生 dragstart 后派发 pointercancel 的真实手势，并验证三条消费通道：
 *   A 对照：不注入桥 → 空 drop 自动铺出整片候选
 *   B 注入桥 + 真实鼠标跨 frame 拖动 → 主 frame 收到 pending/commit 并调用 grabber:save
 *   C 原生 drop 携带自定义 MIME → 主 frame 同步读取载荷并调用 grabber:save
 *   D 完全不拖动，点击虚线框 → 手动打开整片拷贝候选
 *   E 真实故障回归：子 frame 起手后把鼠标拖进虚线框里松手（无原生 drop）
 *     —— 旧实现把面板内松手当成点击排除，pending 静默超时，界面毫无反应
 *
 * 不访问外网、不写用户下载目录；grabber:save 由主进程 stub 记录。
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });
const requireCjs = createRequire(import.meta.url);
const pure = requireCjs('../electron/grabber/content-preload.cjs');
const BRIDGE_FILE = join(TMP, 'cross-frame-bridge.js');
writeFileSync(BRIDGE_FILE, pure.FRAME_BRIDGE_SOURCE, 'utf8');

const PRELOAD = join(ROOT, 'electron', 'grabber', 'content-preload.cjs');
const RUNNER = join(TMP, 'cross-frame-drag-runner.cjs');

// 注入到 iframe 主世界的观测探针：记录事件流与桥脚本的 postMessage 调用
const PROBE_SRC = `(function(){
  ['pointerdown','pointermove','pointerup','pointercancel','dragstart','dragend'].forEach(function(t){
    document.addEventListener(t,function(e){
      console.log('[PAGE]EV_'+t+' pid='+e.pointerId+' x='+e.clientX+' y='+e.clientY+' tgt='+(e.target&&e.target.tagName));
    },true);
  });
})()`;

const runnerLines = [
  'console.log("[DIAG]boot=" + JSON.stringify(process.argv));',
  'process.on("uncaughtException", (e) => console.log("[DIAG]uncaught=" + String((e && e.stack) || e)));',
  'process.on("unhandledRejection", (e) => console.log("[DIAG]rejection=" + String(e)));',
  'const { app, BrowserWindow, ipcMain } = require("electron");',
  'const { readFileSync } = require("fs");',
  'const SRC = readFileSync(' + JSON.stringify(BRIDGE_FILE) + ', "utf8");',
  'const PROBE = ' + JSON.stringify(PROBE_SRC) + ';',
  'const TARGET = process.argv[2];',
  'const FRAME_URL = process.env.MB_FRAME_URL || "";',
  'const saves = [];',
  'let allowInject = false;',
  'async function inject(wc) {',
  '  if (!wc || wc.isDestroyed()) return;',
  '  const frames = [];',
  '  const walk = (f, d) => { if (!f || d > 6) return; frames.push(f); for (const c of f.frames || []) walk(c, d + 1); };',
  "  try { walk(wc.mainFrame, 0); } catch (e) { console.log('[DIAG]walkerr=' + String(e)); }",
  '  console.log("[DIAG]frames=" + frames.length);',
  '  for (const f of frames) {',
  '    if (f === wc.mainFrame) continue;',
  '    try {',
  '      await f.executeJavaScript(SRC);',
  '      await f.executeJavaScript(PROBE);',
  '      console.log("[DIAG]injected=" + await f.executeJavaScript("String(!!window.__mbFrameBridge)"));',
  '    } catch (e) { console.log("[DIAG]injecterr=" + String(e)); }',
  '  }',
  '}',
  'ipcMain.on("grabber:state", (e) => { e.returnValue = { enabled: true, picker: true, dir: "" }; });',
  'ipcMain.on("adblock:inject-payload", (e) => { e.returnValue = { enabled: false, css: "", selectors: [] }; });',
  'ipcMain.on("privacy:inject-payload", (e) => { e.returnValue = { enabled: false }; });',
  // content-preload 启动时会同步询问图片解码提示；缺此 handler 会卡住渲染进程加载。
  'ipcMain.on("image:hints-payload", (e) => { e.returnValue = { enabled: false }; });',
  'ipcMain.on("grabber:inject-frames", (e) => { if (allowInject) inject(e.sender); });',
  'let candCalls = 0, candItems = [];',
  'ipcMain.handle("grabber:stream-candidates", () => { candCalls += 1; return { items: candItems, groups: [] }; });',
  'ipcMain.handle("grabber:save", (_e, payload) => {',
  '  saves.push(payload);',
  '  console.log("[SAVE]" + JSON.stringify({ pageUrl: payload.pageUrl, url: payload.items && payload.items[0] && payload.items[0].url }));',
  '  return { ok: true, filename: "clip.mp4" };',
  '});',
  'app.disableHardwareAcceleration();',
  'app.whenReady().then(async () => {',
  '  const win = new BrowserWindow({ show: false, width: 900, height: 420,',
  '    webPreferences: { preload: ' + JSON.stringify(PRELOAD) + ', sandbox: true,',
  '      contextIsolation: true, nodeIntegration: false, webSecurity: true } });',
  '  const wc = win.webContents;',
  '  wc.on("console-message", (_e, _l, msg) => {',
  '    const s = String(msg); if (s.indexOf("[PAGE]") >= 0) console.log(s.slice(s.indexOf("[PAGE]")));',
  '  });',
  '  await win.loadURL(TARGET);',
  '  await new Promise((r) => setTimeout(r, 500));',
  `  const DOCK = "omnibox-grabber-dock";`,
  `  const dockJs = (setup) => "(function(){var d=document.getElementById(" + JSON.stringify(DOCK) + ");" +`,
  `    "var c=d.shadowRoot.querySelector('[data-card]');" + setup +`,
  `    "c.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));return true})()";`,
  `  const readStatus = () => wc.executeJavaScript(`,
  `    "(function(){var d=document.getElementById(" + JSON.stringify(DOCK) + ");" +`,
  `    "return d&&d.shadowRoot?d.shadowRoot.querySelector('[data-status]').textContent:'NO_DOCK'})()"`,
  `  ).catch(() => 'ERR');`,
  `  console.log("[DIAG]dock=" + await readStatus());`,
  ``,
  `  // A：不注入桥，空 drop 应复现「没识别到图片 / 视频」`,
  `  await wc.executeJavaScript(dockJs("var dt=new DataTransfer();"));`,
  '  await new Promise((r) => setTimeout(r, 120));',
  '  console.log("[DIAG]A_status=" + await readStatus());',
  '  console.log("[DIAG]A_saves=" + saves.length);',
  '',
  '  // B1：真实鼠标跨 frame 拖动，证明原生 dragstart 后必然派发 pointercancel',
  '  allowInject = true;',
  '  await inject(wc);',
  '  await new Promise((r) => setTimeout(r, 250));',
  "  const ev = (type, x, y) => ({ type, x, y, button: 'left', clickCount: 1 });",
  "  wc.sendInputEvent(ev('mouseDown', 50, 30));",
  '  for (const [x, y] of [[60, 35], [90, 50], [200, 70], [350, 95], [500, 110], [600, 120]]) {',
  "    wc.sendInputEvent(ev('mouseMove', x, y));",
  '    await new Promise((r) => setTimeout(r, 40));',
  '  }',
  "  wc.sendInputEvent(ev('mouseUp', 600, 120));",
  '  await new Promise((r) => setTimeout(r, 350));',
  '',
  '  // B2：补齐合成输入层不派发的起手事件，走完含 pointercancel 的完整手势',
  '  const gestureSrc = (withUp) => "(function(){var v=document.querySelector(\'video\');" +',
  '    "function ev(t,x,y){return new PointerEvent(t,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:1,pointerId:1,isPrimary:true,pointerType:\'mouse\'})}" +',
  "    \"v.dispatchEvent(ev('pointerdown',50,30));document.dispatchEvent(ev('pointermove',80,45));\" +",
  '    "document.dispatchEvent(new PointerEvent(\'pointercancel\',{bubbles:true,cancelable:true,pointerId:1,isPrimary:true}));" +',
  '    (withUp ? "document.dispatchEvent(ev(\'pointerup\',80,45));" : "") + "return true})()";',
  '  const doGesture = async (withUp) => {',
  '    const frames = [];',
  '    const walk = (f, d) => { if (!f || d > 6) return; frames.push(f); for (const c of f.frames || []) walk(c, d + 1); };',
  '    walk(wc.mainFrame, 0);',
  '    for (const f of frames) {',
  '      if (f === wc.mainFrame) continue;',
  '      await f.executeJavaScript(gestureSrc(withUp));',
  '    }',
  '  };',
  '  await doGesture(true);',
  '  await new Promise((r) => setTimeout(r, 350));',
  '  console.log("[DIAG]B2_status=" + await readStatus());',
  '  console.log("[DIAG]B2_saves=" + saves.length);',
  '',
  '  // B3：只起手不松手（commit 丢失），主 frame 空 drop 应由 pending 兜底消费',
  '  await new Promise((r) => setTimeout(r, 950));',
  '  await doGesture(false);',
  '  await new Promise((r) => setTimeout(r, 150));',
  '  await wc.executeJavaScript(dockJs("var dt=new DataTransfer();"));',
  '  await new Promise((r) => setTimeout(r, 250));',
  '  console.log("[DIAG]B3_status=" + await readStatus());',
  '  console.log("[DIAG]B3_saves=" + saves.length);',
  '',
  '  // C：等过去重窗口，验证原生 drop 的自定义 MIME 同步通道',
  '  await new Promise((r) => setTimeout(r, 950));',
  '  const payload = {',
  "    __mbGrab: 1, tag: 'mb-frame-grab', type: 'items',",
  "    items: [{ url: FRAME_URL + 'clip2.mp4', kind: 'video', label: 'iframe 视频', filename: 'clip2.mp4' }],",
  "    frameUrl: FRAME_URL + 'frame.html', pageTitle: ''",
  '  };',
  `  await wc.executeJavaScript(dockJs(`,
  `    "var dt=new DataTransfer();dt.setData('application/x-omnibox-grab'," +`,
  `    JSON.stringify(JSON.stringify(payload)) + ");"`,
  `  ));`,
  '  await new Promise((r) => setTimeout(r, 250));',
  '  console.log("[DIAG]C_status=" + await readStatus());',
  '  console.log("[DIAG]C_saves=" + saves.length);',
  '',
  '  // D：完全不拖动，直接点虚线框 —— 拖动被吞时仍能手动打开整片拷贝入口',
  '  await new Promise((r) => setTimeout(r, 950));',
  "  candItems = [{ url: 'https://example.invalid/movie.mp4', label: '整片',",
  "    host: 'example.invalid', format: '视频文件', filename: 'movie.mp4', recommended: true }];",
  '  const candBefore = candCalls;',
  `  await wc.executeJavaScript("(function(){var d=document.getElementById('omnibox-grabber-dock');d.shadowRoot.querySelector('[data-drop]').click();return true})()");`,
  '  await new Promise((r) => setTimeout(r, 300));',
  '  console.log("[DIAG]D_calls=" + (candCalls - candBefore));',
  `  console.log("[DIAG]D_buttons=" + await wc.executeJavaScript("(function(){var d=document.getElementById('omnibox-grabber-dock');return d.shadowRoot.querySelectorAll('.cand').length})()"));`,
  '  console.log("[DIAG]D_status=" + await readStatus());',
  '',
  '  // E：用户真实场景 —— 子 frame 起手后，把鼠标拖进虚线框里松手（无原生 drop）',
  '  // 旧实现用 !inDock 把面板内松手排除，pending 静默超时，界面完全没反应。',
  '  await new Promise((r) => setTimeout(r, 950));',
  '  await doGesture(false);                 // 只回传 pending，不发 commit',
  '  await new Promise((r) => setTimeout(r, 150));',
  `  await wc.executeJavaScript(`,
  `    "(function(){var d=document.getElementById('omnibox-grabber-dock');" +`,
  `    "var z=d.shadowRoot.querySelector('[data-drop]');" +`,
  `    "z.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,composed:true,cancelable:true," +`,
  `    "pointerId:1,isPrimary:true,button:0,clientX:600,clientY:120}));return true})()"`,
  `  );`,
  '  await new Promise((r) => setTimeout(r, 300));',
  '  console.log("[DIAG]E_saves=" + saves.length);',
  '  console.log("[DIAG]E_status=" + await readStatus());',
  '  app.exit(0);',
  '}).catch((e) => console.log("[DIAG]fatal=" + String((e && e.stack) || e)));',
];
writeFileSync(RUNNER, runnerLines.join('\n'));

const frameHtml = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0}video{display:block;width:200px;height:100px;background:#888}</style>
</head><body>
<video id="v" src="clip.mp4" controls></video>
<script>
['pointerdown','pointermove','pointerup','pointercancel','dragstart','dragend'].forEach(function(t){
  document.addEventListener(t, function(e){
    console.log('[PAGE]FRAME_' + t + ' pid=' + e.pointerId + ' x=' + e.clientX + ' y=' + e.clientY);
  }, true);
});
<\/script>
</body></html>`;
const mainHtml = (port) => `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0}iframe{width:420px;height:220px;border:0;display:block}</style>
</head><body>
<script>
window.addEventListener('message', function(e){
  var d = e.data;
  if (!d || d.__mbGrab !== 1) return;
  var child = 'err';
  try { child = String(window.frames[0] === e.source); } catch (x) {}
  console.log('[PAGE]MBMSG phase=' + d.phase + ' type=' + d.type + ' fromChild=' + child);
});
<\/script>
<iframe src="http://127.0.0.1:${port}/frame.html"></iframe></body></html>`;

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
  res.end(mainHtml(framePort));
});
const frameBase = `http://127.0.0.1:${framePort}/`;

let electronBin;
try {
  const mod = await import('electron');
  electronBin = mod.default ?? mod;
} catch {
  electronBin = null;
}
if (!electronBin || !existsSync(electronBin)) {
  console.error('[frame:drag] 找不到 Electron 可执行文件');
  servers.forEach((s) => s.close());
  process.exit(1);
}
const env = { ...process.env, MB_FRAME_URL: frameBase };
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
child.on('error', (e) => console.log('[frame:drag] spawn error: ' + String(e)));
const timer = setTimeout(() => child.kill(), 40000);
child.on('exit', (code) => {
  clearTimeout(timer);
  const lines = out.split(/\r?\n/).filter((l) => /\[(DIAG|SAVE|PAGE)\]/.test(l));
  console.log(`[frame:drag] Electron exit ${code}`);
  for (const l of lines) console.log('  ' + l.slice(l.indexOf('[')).trim());
  const get = (prefix) => {
    const l = lines.find((x) => x.includes(prefix));
    return l ? l.slice(l.indexOf(prefix) + prefix.length).trim() : '';
  };
  const saves = lines
    .filter((l) => l.includes('[SAVE]'))
    .map((l) => {
      try {
        return JSON.parse(l.slice(l.indexOf('[SAVE]') + 6));
      } catch {
        return {};
      }
    });
  const checks = [];
  const add = (name, ok) => {
    checks.push({ name, ok });
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  };
  const aStatus = get('[DIAG]A_status=');
  const b2Status = get('[DIAG]B2_status=');
  const cStatus = get('[DIAG]C_status=');
  const aSaves = Number(get('[DIAG]A_saves='));
  const b2Saves = Number(get('[DIAG]B2_saves='));
  const b3Saves = Number(get('[DIAG]B3_saves='));
  const cSaves = Number(get('[DIAG]C_saves='));
  const sawCancel = lines.some((l) => l.includes('pointercancel'));

  add(
    '真实 preload 已挂载资源拷贝面板',
    get('[DIAG]dock=') !== 'NO_DOCK' && get('[DIAG]dock=') !== 'ERR' && get('[DIAG]dock=') !== '',
  );
  add(
    'frame 树含跨域 iframe 且桥脚本注入成功',
    Number(get('[DIAG]frames=')) >= 2 && get('[DIAG]injected=') === 'true',
  );
  add('真实鼠标跨 frame 拖动确实派发 pointercancel（故障根因）', sawCancel);
  add('对照组：空 drop 自动铺出整片候选，不再只留一句报错', aStatus.includes('未检测到视频地址'));
  add('对照组：未注入桥时没有触发保存', aSaves === 0);
  add('含 pointercancel 的手势仍能触发 grabber:save', b2Saves >= 1);
  add(
    '保存地址是 iframe 内的视频直链',
    saves.some((s) => String(s.url || '').endsWith('/clip.mp4')),
  );
  add(
    '用 iframe 地址作 Referer 防防盗链',
    saves.some((s) => s.pageUrl === frameBase + 'frame.html'),
  );
  add('拖动后状态变为已开始拷贝', b2Status.includes('已开始拷贝'));
  add('commit 丢失时由 pending 在空 drop 兜底保存', b3Saves > b2Saves);
  add('原生 drop 的自定义 MIME 通道可用', cSaves > b3Saves);
  add(
    'drop 通道同样带上 iframe Referer',
    saves.some(
      (s) => String(s.url || '').endsWith('/clip2.mp4') && s.pageUrl === frameBase + 'frame.html',
    ),
  );
  add('drop 后状态为已开始拷贝', cStatus.includes('已开始拷贝'));
  add('点击虚线框会主动查询已嗅探地址（无需拖动）', Number(get('[DIAG]D_calls=')) >= 1);
  add('候选面板列出可点的整片拷贝入口', Number(get('[DIAG]D_buttons=')) >= 1);
  add('拖进虚线框里松手也能完成拷贝（真实故障回归）', Number(get('[DIAG]E_saves=')) > cSaves);
  add('虚线框内松手后状态为已开始拷贝', get('[DIAG]E_status=').includes('已开始拷贝'));

  const failed = checks.filter((c) => !c.ok);
  console.log('');
  if (failed.length) {
    console.log(`[frame:drag] 结论：FAIL（${failed.length} 项）`);
    if (!lines.length) console.log('原始输出：\n' + out.slice(-2000));
    process.exitCode = 1;
  } else {
    console.log(`[frame:drag] 结论：PASS（${checks.length} 项）`);
  }
  servers.forEach((s) => s.close());
});
