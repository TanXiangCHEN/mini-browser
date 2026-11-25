/**
 * 诊断版安卓模拟测试（Chrome headless + CDP）
 * 复刻 Capacitor 主 WebView：移动 UA / 390×844 触摸视口 + 桥 mock（含 getDiagnostics/probeUrl），
 * 加载真实 www/index.html，验证诊断面板常驻徽标、原生数据回填、失败横幅与报告输出，并截图。
 * 用法：node android-bridge/simulate-diagnostics.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WWW = path.join(ROOT, 'android-stage0/MiniBrowser-Android/www');
const PORT = 8892;
const CDP_PORT = 9230;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.join(WWW, p);
  if (!fp.startsWith(WWW)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(fp, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('NOT FOUND');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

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
    '--user-data-dir=' + path.join(ROOT, '.cdp-profile-diag'),
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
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
  await C('Emulation.setUserAgentOverride', {
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    platform: 'Android',
  });
  await C('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });

  const bridgeMock = `
(function () {
  var listeners = {};
  window.__bridgeCalls = [];
  function emit(name, data) { (listeners[name] || []).forEach(function (cb) { try { cb(data); } catch (e) {} }); }
  window.__nativeEmit = emit;
  var plugin = {
    addListener: function (n, cb) { (listeners[n] = listeners[n] || []).push(cb); return Promise.resolve({}); },
    createTab: function (a) { window.__bridgeCalls.push(['createTab', a]); return Promise.resolve({ tabs: [], activeId: a.id }); },
    switchTab: function (a) { window.__bridgeCalls.push(['switchTab', a]); return Promise.resolve({}); },
    navigate: function (a) {
      window.__bridgeCalls.push(['navigate', a]);
      emit('loading', { tabId: a.id || 't1', loading: true, url: a.url });
      setTimeout(function () {
        emit('loading', { tabId: a.id || 't1', loading: false, url: a.url });
        emit('title', { tabId: a.id || 't1', title: '百度一下' });
      }, 200);
      return Promise.resolve({});
    },
    navState: function () { return Promise.resolve({ canGoBack: false, canGoForward: false, loading: false }); },
    goBack: function () { return Promise.resolve({}); }, goForward: function () { return Promise.resolve({}); },
    reload: function () { return Promise.resolve({}); }, closeTab: function () { return Promise.resolve({}); },
    openExternal: function () { return Promise.resolve({}); },
    getDiagnostics: function () { return Promise.resolve({
      ok: true, appVersion: '0.1.6-layoutfix', appVersionCode: 7, androidSdk: 33,
      webviewPackage: 'com.google.android.webview', webviewVersion: '120.0.6099.144',
      network: 'WIFI', online: true, ua: navigator.userAgent, injectionMode: 'document-start',
      mixedContentMode: 2, pageLoading: false, activeUrl: 'about:blank',
      events: [
        { t: '10:00:01.100', phase: 'loadUrl', url: 'https://www.baidu.com' },
        { t: '10:00:03.400', phase: 'ERROR', code: -1, desc: 'ERROR_IO', url: 'https://www.baidu.com' }
      ]
    }); },
    probeUrl: function (a) { return Promise.resolve({ ok: true, status: 200, ms: 321, url: a.url }); }
  };
  // 真机形状：Capacitor 7 只注入底层 API，Plugins.MiniBrowser 由 shim 现场构造，
  // 这里刻意不提供 Plugins.MiniBrowser，以验证 0.1.3-nativebridge 的根因修复。
  var cap = {
    nativePromise: function (p, method, args) {
      if (typeof plugin[method] === 'function') return plugin[method](args || {});
      return Promise.resolve({ ok: true });
    },
    nativeCallback: function (p, method, args, cb) {
      if (typeof cb === 'function') cb({ ok: true });
      return 1;
    },
    addListener: function (p, name, cb) { (listeners[name] = listeners[name] || []).push(cb); return { remove: function () {} }; },
    removeListener: function () {}
  };
  window.Capacitor = cap;
})();`;
  await C('Page.addScriptToEvaluateOnNewDocument', { source: bridgeMock });
  const evalJS = async (expression) => {
    const r = await C('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails)
      return { __EXCEPTION__: r.exceptionDetails.text || JSON.stringify(r.exceptionDetails) };
    return r.result?.value;
  };

  await C('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  await sleep(2500);

  console.log('===== 诊断版模拟结果 =====');
  console.log('诊断 API 已安装    :', await evalJS('!!window.__mbDiag'));
  console.log(
    '面板构建号        :',
    JSON.stringify(await evalJS('window.__mbDiag && window.__mbDiag.build')),
  );
  console.log(
    '常驻徽标文本      :',
    JSON.stringify(
      await evalJS(
        'document.getElementById("mb-diag-root") && document.getElementById("mb-diag-root").firstChild.textContent',
      ),
    ),
  );
  console.log(
    '徽标 bottom/right :',
    JSON.stringify(
      await evalJS(
        '(function(){var b=document.querySelector("#mb-diag-root > div");return [b.style.bottom,b.style.right]})()',
      ),
    ),
  );
  console.log(
    '横幅 top          :',
    JSON.stringify(await evalJS('document.querySelectorAll("#mb-diag-root > div")[1].style.top')),
  );
  await evalJS(
    `window.__nativeEmit('loading', { tabId: 't1', loading: true, url: 'https://www.baidu.com' })`,
  );
  console.log(
    '加载中徽标        :',
    JSON.stringify(await evalJS('document.querySelector("#mb-diag-root > div").textContent')),
  );
  await evalJS(
    `window.__nativeEmit('loading', { tabId: 't1', loading: false, url: 'https://www.baidu.com' })`,
  );
  console.log(
    '门面构建号        :',
    JSON.stringify(
      await evalJS('window.omnibox && window.omnibox.__diag && window.omnibox.__diag().build'),
    ),
  );
  console.log(
    '桥就绪            :',
    await evalJS('window.omnibox && window.omnibox.__diag && window.omnibox.__diag().bridgeReady'),
  );
  console.log(
    '桥来源(应为nativePromise):',
    JSON.stringify(
      await evalJS(
        'window.omnibox && window.omnibox.__diag && window.omnibox.__diag().bridgeSource',
      ),
    ),
  );
  console.log(
    '方法数            :',
    await evalJS('window.omnibox && window.omnibox.__diag && window.omnibox.__diag().methodCount'),
  );
  console.log(
    '原生数据已回填    :',
    JSON.stringify(
      await evalJS(
        'window.__mbDiag && window.__mbDiag.state.native && window.__mbDiag.state.native.webviewVersion',
      ),
    ),
  );
  console.log('JS 异常数         :', errors.length, errors.slice(0, 3));

  // 触发原生失败事件：验证失败横幅带有构建号与 WebView 版本
  await evalJS(`(function(){
    var c = window.__bridgeCalls.filter(function(x){return x[0]==='createTab'});
    var id = c.length ? c[c.length-1][1].id : 't1';
    window.__nativeEmit('fail', { tabId: id, code: -1, desc: 'ERROR_IO', url: 'https://www.baidu.com',
      explain: 'Android WebView 主文档加载失败：ERROR_IO' });
  })()`);
  await sleep(300);
  console.log(
    '失败横幅文本      :',
    JSON.stringify(await evalJS('document.querySelectorAll("#mb-diag-root > div")[1].textContent')),
  );
  console.log(
    '失败后徽标        :',
    JSON.stringify(await evalJS('document.querySelector("#mb-diag-root > div").textContent')),
  );

  // 打开面板并跑原生网络探测 + 报告
  await evalJS('window.__mbDiag.open()');
  await evalJS('window.__mbDiag.probeNative(["https://www.baidu.com"])');
  await sleep(300);
  const report = await evalJS('window.__mbDiag.report()');
  console.log('报告含构建号      :', String(report).includes('0.1.6-layoutfix'));
  console.log('报告含真实错误码  :', String(report).includes('ERROR code=-1'));
  console.log('报告含 WebView 版本:', String(report).includes('120.0.6099.144'));
  console.log('报告字数          :', String(report).length);
  fs.writeFileSync(path.join(ROOT, 'android-bridge/diag-report-sample.txt'), String(report));

  const shot = await C('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(ROOT, 'android-bridge/diag-panel-screenshot.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  console.log('截图              :', shotPath);
} finally {
  try {
    ws?.close();
  } catch {}
  chrome.kill();
  server.close();
}
