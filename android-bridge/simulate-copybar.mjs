/**
 * 拷贝栏注入模拟（Chrome headless + CDP）
 * 复刻内容 WebView：模拟页面图片 + 注入 content_probe.js（document-start），
 * 验证拷贝栏挂载、可见性切换、候选列表、drop 提取与 save 消息。
 * 用法：node android-bridge/simulate-copybar.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROBE = path.join(ROOT, 'android-stage0/MiniBrowser-Android/www/native/content_probe.js');
const CDP_PORT = 9241;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const probe = fs.readFileSync(PROBE, 'utf8');
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--remote-debugging-port=' + CDP_PORT,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--disable-extensions',
    '--disable-background-networking',
    '--user-data-dir=' + path.join(ROOT, '.cdp-profile-copybar'),
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
};
try {
  let version = null;
  for (let i = 0; i < 60; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
      break;
    } catch {
      await sleep(200);
    }
  }
  if (!version) throw new Error('CDP 未就绪');
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(
        m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text,
      );
    }
  };
  const cmd = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const { targetId } = await cmd('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
  const C = (method, params = {}) => cmd(method, params, sessionId);
  await C('Page.enable');
  await C('Runtime.enable');
  await C('Network.enable');
  await C('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  const evalJs = async (expression, awaitPromise = false) => {
    const r = await C('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  // 模拟内容页：注入 miniBrowserContent 桥 + 一些图片，然后执行探针
  await C('Page.navigate', {
    url:
      'data:text/html;charset=utf-8,' +
      encodeURIComponent(`<!doctype html><html><body>
    <div style="height:2000px">
      <img src="https://example.com/a.jpg">
      <img data-src="https://cdn.example.com/b.png">
      <video src="https://example.com/c.mp4"></video>
    </div></body></html>`),
  });
  await sleep(400);
  await evalJs(
    `window.miniBrowserContent = { postMessage: function(m){ (window.__posted=window.__posted||[]).push(JSON.parse(m)); } };`,
  );
  // 模拟老用户：localStorage 里留着 v1 的右下角坐标，验证升级后仍回到左上角。
  await evalJs(`Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: function(){ return JSON.stringify({minimized:false,panel:false,x:300,y:700}); },
    setItem: function(){}, removeItem: function(){}, clear: function(){}
  } }); undefined;`);
  await evalJs(probe);
  await sleep(600);
  await sleep(200);

  const mounted = await evalJs(`!!document.getElementById('__mbCopyBarRoot')`);
  check('拷贝栏根节点已挂载', mounted === true, `mounted=${mounted}`);
  // 老坐标 x=300,y=700 必须被丢弃，实际落到左上角。
  const pos = await evalJs(
    `(function(){var r=document.getElementById('__mbCopyBarRoot').getBoundingClientRect();return {left:Math.round(r.left),top:Math.round(r.top)};})()`,
  );
  check(
    '旧版右下角坐标已迁移，拷贝栏在左上角',
    pos && pos.left <= 16 && pos.top <= 24,
    JSON.stringify(pos),
  );
  const chipText = await evalJs(`document.getElementById('__mbCopyBarChip')?.textContent || ''`);
  check('悬浮 chip 可见并显示候选数', /拷贝\s*3/.test(chipText || ''), `chip="${chipText}"`);
  const panelHidden = await evalJs(
    `getComputedStyle(document.getElementById('__mbCopyBarPanel')).display`,
  );
  check('面板默认收起', panelHidden === 'none', `display=${panelHidden}`);

  // 点 chip 展开
  await evalJs(`document.getElementById('__mbCopyBarChip').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:100,clientY:700,pointerType:'touch'}));
    document.getElementById('__mbCopyBarChip').dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:100,clientY:700,pointerType:'touch'}));`);
  const panelShown = await evalJs(
    `getComputedStyle(document.getElementById('__mbCopyBarPanel')).display`,
  );
  check('点击 chip 后面板展开', panelShown === 'block', `display=${panelShown}`);
  const rows = await evalJs(`document.querySelectorAll('#__mbCopyBarRoot button').length`);
  check('候选列表渲染保存按钮', rows >= 5, `buttons=${rows}`);

  // 媒体批量上报
  const media = await evalJs(
    `(window.__posted||[]).filter(function(m){return m.type==='media';})[0] || null`,
  );
  check(
    '批量上报 media 候选',
    media && media.items && media.items.length === 3,
    JSON.stringify(media),
  );

  // 点保存 → save 消息
  await evalJs(
    `(function(){var b=[].slice.call(document.querySelectorAll('#__mbCopyBarRoot button')).find(function(x){return x.textContent==='保存';}); b.click();})()`,
  );
  const save = await evalJs(
    `(window.__posted||[]).filter(function(m){return m.type==='save';})[0] || null`,
  );
  check(
    '点保存发出 save 消息',
    save && /^https?:/.test(save.url) && (save.kind === 'image' || save.kind === 'video'),
    JSON.stringify(save),
  );

  // drop 提取 URL
  const dropOk = await evalJs(`(function(){
    var panel = document.getElementById('__mbCopyBarPanel');
    var dt = { getData: function(t){ return t==='text/html' ? '<img src="https://img.example.com/drop.jpg">' : ''; } };
    var ev = new Event('drop',{bubbles:true,cancelable:true}); ev.dataTransfer = dt;
    panel.dispatchEvent(ev);
    var s = (window.__posted||[]).filter(function(m){return m.type==='save' && /drop\\.jpg/.test(m.url);})[0];
    return !!s;
  })()`);
  check('drop 事件提取图片 URL 并发 save', dropOk === true, `dropOk=${dropOk}`);

  // 隐藏 → 小圆标 → 恢复
  await evalJs(
    `(function(){var b=[].slice.call(document.querySelectorAll('#__mbCopyBarRoot button')).find(function(x){return x.textContent==='隐藏';}); b.click();})()`,
  );
  const miniShown = await evalJs(
    `!!document.getElementById('__mbCopyBarMini') && getComputedStyle(document.getElementById('__mbCopyBarRoot')).display==='none'`,
  );
  check('点隐藏后只剩小圆标', miniShown === true, `miniShown=${miniShown}`);
  const miniPos = await evalJs(
    `(function(){var e=document.getElementById('__mbCopyBarMini');if(!e)return null;var r=e.getBoundingClientRect();return {left:Math.round(r.left),top:Math.round(r.top)};})()`,
  );
  check(
    '收起后的小圆标也在左上角',
    miniPos && miniPos.left <= 16 && miniPos.top <= 24,
    JSON.stringify(miniPos),
  );
  await evalJs(`(function(){var m=document.getElementById('__mbCopyBarMini');
    m.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:12,clientY:12,pointerType:'touch',pointerId:7}));
    m.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:12,clientY:12,pointerType:'touch',pointerId:7}));
  })()`);
  const restored = await evalJs(
    `getComputedStyle(document.getElementById('__mbCopyBarRoot')).display==='flex'`,
  );
  check('点小圆标恢复拷贝栏', restored === true, `restored=${restored}`);

  // 三处把柄都能拖动：小条、展开面板标题栏、收起圆标。
  const dragBy = (handleSel, targetSel, dx, dy) =>
    evalJs(`(function(){
    var h=document.querySelector('${handleSel}');
    var t=document.querySelector('${targetSel}');
    if(!h||!t) return null;
    var b=t.getBoundingClientRect();
    var x0=b.left+10, y0=b.top+10;
    function pe(type,x,y){ return new PointerEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,pointerType:'touch',pointerId:7}); }
    h.dispatchEvent(pe('pointerdown',x0,y0));
    h.dispatchEvent(pe('pointermove',x0+${dx},y0+${dy}));
    h.dispatchEvent(pe('pointerup',x0+${dx},y0+${dy}));
    var a=t.getBoundingClientRect();
    return {before:{left:Math.round(b.left),top:Math.round(b.top)},after:{left:Math.round(a.left),top:Math.round(a.top)}};
  })()`);
  const chipDrag = await dragBy('#__mbCopyBarChip', '#__mbCopyBarRoot', 120, 180);
  check(
    '按住小条可拖动拷贝栏',
    chipDrag && chipDrag.after.left > chipDrag.before.left + 90,
    JSON.stringify(chipDrag),
  );
  await evalJs(`(function(){var c=document.getElementById('__mbCopyBarChip');
    c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:10,clientY:10,pointerType:'touch',pointerId:7}));
    c.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:10,clientY:10,pointerType:'touch',pointerId:7}));
  })()`);
  const headDrag = await dragBy('#__mbCopyBarPanel > div:first-child', '#__mbCopyBarRoot', -80, 60);
  check(
    '展开时按住面板标题栏可拖动',
    headDrag && headDrag.after.left < headDrag.before.left - 60,
    JSON.stringify(headDrag),
  );
  await evalJs(
    `(function(){var b=[].slice.call(document.querySelectorAll('#__mbCopyBarRoot button')).find(function(x){return x.textContent==='隐藏';}); b.click();})()`,
  );
  const miniDrag = await dragBy('#__mbCopyBarMini', '#__mbCopyBarMini', 100, -120);
  check(
    '收起的小圆标也能拖动',
    miniDrag && miniDrag.after.left > miniDrag.before.left + 80,
    JSON.stringify(miniDrag),
  );

  check('无脚本异常', errors.length === 0, errors.join(' | ') || 'none');
} catch (err) {
  check('模拟执行完成', false, String(err));
} finally {
  if (ws) ws.close();
  if (chrome && !chrome.killed) chrome.kill();
}

let pass = 0;
for (const r of results) {
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : '  → ' + r.detail}`);
  if (r.ok) pass++;
}
console.log(`\n${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
