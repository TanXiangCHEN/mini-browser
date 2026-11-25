/**
 * 安卓 WebView 环境模拟器（Chrome headless + CDP）
 *
 * 目的：在无法连接真机/模拟器的机器上，忠实复刻 Capacitor 主 WebView 的运行环境，
 *       加载真实 www/index.html + app.js + omnibox-shim，注入与原生产物等价的
 *       window.Capacitor.Plugins.MiniBrowser 桥 mock，跑完整导航链路并抓：
 *         - console / 异常 / 网络失败
 *         - omnibox 是否安装、isElectron / windowId
 *         - 地址栏提交后 ensure/navigate 是否下发到桥、参数是否正确
 *         - 原生回填 loading/title/fail 事件后 UI 是否正确更新
 *         - 失败卡片文案（验证是否还显示 undefined（错误码 -1））
 *
 * 用法：node android-bridge/simulate-android.mjs
 * 产物：android-bridge/sim-screenshot.png + 终端诊断输出
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WWW = path.join(ROOT, 'android-stage0/MiniBrowser-Android/www');
const PORT = 8891;
const CDP_PORT = 9229;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---- 1) 静态服务器：服务 Capacitor 主 WebView 的本地资源（等价 http://localhost）----
const server = http.createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(req.url.split('?')[0]);
  } catch {
    p = '/';
  }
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
      res.end('NOT FOUND ' + p);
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
console.log('[sim] 静态服务已启动: http://127.0.0.1:' + PORT);

// ---- 2) 启动 Chrome headless ----
const profileDir = path.join(ROOT, '.cdp-profile-sim');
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
    '--user-data-dir=' + profileDir,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
try {
  // 等待 CDP 端口就绪
  let version = null;
  for (let i = 0; i < 60; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
      break;
    } catch {
      await sleep(200);
    }
  }
  if (!version) throw new Error('Chrome CDP 端口未就绪');
  console.log('[sim] CDP 已连接: ' + (version['Browser'] || 'chrome'));

  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const eventHandlers = [];
  ws.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result);
    } else if (m.method) {
      for (const h of eventHandlers) h(m);
    }
  };
  const cmd = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      const msg = { id: mid, method, params };
      if (sessionId) msg.sessionId = sessionId;
      ws.send(JSON.stringify(msg));
    });

  // 收集日志/异常/网络失败
  const logs = [];
  eventHandlers.push((m) => {
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push({
        t: 'console',
        level: m.params.type,
        text: (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '),
      });
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push({
        t: 'exception',
        level: 'error',
        text: (d.exception && d.exception.description) || d.text || JSON.stringify(d),
      });
    } else if (m.method === 'Log.entryAdded') {
      logs.push({ t: 'log', level: m.params.entry.level, text: m.params.entry.text });
    } else if (m.method === 'Network.loadingFailed') {
      logs.push({
        t: 'netfail',
        level: 'error',
        text: (m.params.errorText || '') + ' (' + m.params.type + ')',
      });
    } else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
      logs.push({
        t: 'http',
        level: 'warn',
        text: m.params.response.status + ' ' + m.params.response.url,
      });
    }
  });

  // 创建页面 target
  const { targetId } = await cmd('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cmd('Target.attachToTarget', { targetId, flatten: true });
  const C = (method, params = {}) => cmd(method, params, sessionId);
  await C('Page.enable');
  await C('Runtime.enable');
  await C('Log.enable');
  await C('Network.enable');

  // 移动端 UA + 视口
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

  // ---- 3) 注入忠实的 Capacitor 桥 mock（在页面所有脚本之前执行）----
  const bridgeMock = `
(function () {
  window.__bridgeCalls = [];
  window.__emitErr = [];
  var listeners = {};
  function rec(m, a) { try { window.__bridgeCalls.push({ m: m, a: a }); } catch (e) {} }
  function emit(name, data) {
    (listeners[name] || []).forEach(function (cb) {
      try { cb(data); } catch (e) { window.__emitErr.push(String(e && e.message || e)); }
    });
  }
  window.__nativeEmit = emit;

  // 模拟原生 WebView 导航：成功场景
  window.__simMode = 'success'; // success | fail | hang
  function fireNavLifecycle(url) {
    emit('loading', { tabId: 't1', loading: true, url: url });
    window.__navLoading = true;
    if (window.__simMode === 'hang') return; // 什么都不发，触发看门狗
    setTimeout(function () {
      window.__navLoading = false;
      if (window.__simMode === 'fail') {
        emit('loading', { tabId: 't1', loading: false, url: url });
        emit('fail', { tabId: 't1', code: -1, desc: 'net::ERR_CONNECTION_RESET', url: url,
          explain: 'Android WebView 主文档加载失败：net::ERR_CONNECTION_RESET' });
        return;
      }
      emit('title', { tabId: 't1', title: '模拟成功页 - baidu', url: url });
      emit('urlChanged', { tabId: 't1', url: url });
      emit('loading', { tabId: 't1', loading: false, url: url });
      window.__navDone = true;
    }, 250);
  }

  var plugin = {
    addListener: function (eventName, cb) {
      rec('addListener', { eventName: eventName });
      (listeners[eventName] = listeners[eventName] || []).push(cb);
      return Promise.resolve({});
    },
    createTab: function (a) { rec('createTab', a); return Promise.resolve({ tabs: [], activeId: a && a.id }); },
    switchTab: function (a) { rec('switchTab', a); return Promise.resolve({ ok: true }); },
    navigate: function (a) { rec('navigate', a); fireNavLifecycle(a && a.url); return Promise.resolve({ ok: true }); },
    navState: function (a) { rec('navState', a);
      return Promise.resolve({ canGoBack: false, canGoForward: false, loading: !!window.__navLoading, url: '' }); },
    goBack: function () { rec('goBack', {}); return Promise.resolve({ changed: false }); },
    goForward: function () { rec('goForward', {}); return Promise.resolve({ changed: false }); },
    reload: function () { rec('reload', {}); return Promise.resolve({}); },
    closeTab: function (a) { rec('closeTab', a); return Promise.resolve({ ok: true }); },
    openExternal: function (a) { rec('openExternal', a); return Promise.resolve({ ok: true }); },
    settings: function () { return Promise.resolve({}); },
  };

  var caps = {
    Plugins: { MiniBrowser: plugin },
    addListener: function () { return Promise.resolve({}); },
    removeListener: function () { return Promise.resolve({}); },
    isPluginAvailable: function (n) { return n === 'MiniBrowser'; },
    getPlatform: function () { return 'android'; },
    convertFileSrc: function (p) { return p; },
  };
  window.Capacitor = caps;
})();
`;
  await C('Page.addScriptToEvaluateOnNewDocument', { source: bridgeMock });

  const evalJS = async (expression) => {
    const r = await C('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails)
      return { __EXCEPTION__: r.exceptionDetails.text || JSON.stringify(r.exceptionDetails) };
    return r.result && r.result.value;
  };

  // ---- 4) 加载真实前端 ----
  console.log('[sim] 加载前端页面…');
  await C('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/' });
  await sleep(2500);

  console.log('\n===== 环境检查 =====');
  console.log('omnibox 已安装      :', await evalJS('!!window.omnibox'));
  console.log(
    'isElectron          :',
    await evalJS('!!(window.omnibox && window.omnibox.isElectron)'),
  );
  console.log(
    'windowId            :',
    JSON.stringify(await evalJS('window.omnibox && window.omnibox.windowId')),
  );
  console.log(
    'nav 通道是函数      :',
    await evalJS('typeof (window.omnibox && window.omnibox.navigate)'),
  );
  console.log(
    '已注册事件监听数    :',
    await evalJS('window.__bridgeCalls.filter(function(x){return x.m==="addListener"}).length'),
  );
  console.log('当前 URL            :', await evalJS('location.href'));

  // ---- 5) 模拟用户输入网址并回车 ----
  console.log('\n===== 模拟导航：地址栏输入 https://www.baidu.com =====');
  const submit = await evalJS(`(function () {
    var inp = document.getElementById('addrInput');
    if (!inp) return 'NO_ADDR_INPUT';
    inp.value = 'https://www.baidu.com';
    var form = document.getElementById('addrForm');
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return 'SUBMITTED';
  })()`);
  console.log('提交结果            :', submit);
  await sleep(1000);

  console.log(
    '导航调用下发到桥    :',
    JSON.stringify(
      await evalJS(
        'window.__bridgeCalls.filter(function(x){return ["createTab","switchTab","navigate"].indexOf(x.m)>=0})',
      ),
    ),
  );
  console.log('模拟加载完成标志    :', await evalJS('window.__navDone'));
  console.log(
    '标签栏 DOM 文本     :',
    JSON.stringify(
      await evalJS(
        'document.getElementById("tabStrip") ? document.getElementById("tabStrip").textContent.trim() : "NO_TABSTRIP"',
      ),
    ),
  );
  console.log(
    '地址栏当前值        :',
    JSON.stringify(
      await evalJS(
        'document.getElementById("addrInput") ? document.getElementById("addrInput").value : "N/A"',
      ),
    ),
  );

  // ---- 6) 模拟失败事件，检查失败卡片文案（核心：是否还 undefined）----
  // 关键：用真实的活动 tabId（而非硬编码 t1），否则 app.js 的 handleTabFail 会因
  // state.tabs.find(t => t.id === tabId) 找不到标签而丢弃事件。
  console.log('\n===== 模拟原生 fail 事件（验证失败文案形状）=====');
  const activeTabId = await evalJS(
    '(window.__mbActiveTabId) || (document.querySelector(".tab.active") && document.querySelector(".tab.active").dataset.id) || null',
  );
  console.log('活动标签ID(探针)    :', JSON.stringify(activeTabId));
  // 从桥的 createTab 记录里取真实 tab id（最可靠）
  const realTabId = await evalJS(`(function(){
    var c = window.__bridgeCalls.filter(function(x){return x.m==="createTab"});
    return c.length ? c[c.length-1].a.id : null;
  })()`);
  console.log('真实标签ID(桥记录)  :', JSON.stringify(realTabId));
  // 分别测三种 explain 形状：字符串 / 空 / 原生JSObject
  for (const [label, explain] of [
    [
      '字符串 explain（旧版Java会这样发）',
      'Android WebView 主文档加载失败：net::ERR_CONNECTION_RESET',
    ],
    ['对象 explain（新版Java会这样发）', { title: '页面加载失败', detail: '网络连接被重置' }],
  ]) {
    await evalJS(`window.omnibox && window.__omniboxEmit && false;`); // no-op
    await evalJS(
      `(function(){
      var p = { tabId: ` +
        JSON.stringify(realTabId) +
        `, code: -1,
        desc: 'net::ERR_CONNECTION_RESET', url: 'https://www.baidu.com', explain: ` +
        JSON.stringify(explain) +
        ` };
      // 直接走原生事件通道（等价 bridge.addListener('fail') 回调）
      var cbs = null;
      // 通过 __nativeEmit 触发 shim 注册的 fail 监听器
      window.__nativeEmit('fail', p);
    })()`,
    );
    await sleep(300);
    console.log(`[${label}]`);
    console.log(
      '  fallback显示      :',
      await evalJS('!document.getElementById("fallback").hidden'),
    );
    console.log(
      '  失败原因文案      :',
      JSON.stringify(await evalJS('document.getElementById("fbReason").textContent.trim()')),
    );
  }
  console.log('事件回填异常        :', JSON.stringify(await evalJS('window.__emitErr')));

  // ---- 7) 截图 ----
  const shot = await C('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(ROOT, 'android-bridge/sim-screenshot.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  console.log('\n[sim] 截图已保存: ' + shotPath);

  // ---- 8) 汇总日志 ----
  console.log('\n===== 控制台/异常/网络日志 =====');
  const important = logs.filter(
    (l) =>
      l.t === 'exception' ||
      l.level === 'error' ||
      /ERR_|Failed|error|undefined|MOBILE_ENGINE/i.test(l.text),
  );
  if (!important.length) console.log('(无异常/错误日志)');
  for (const l of important.slice(0, 40)) console.log(`[${l.t}/${l.level}] ${l.text}`);
  console.log(
    '\n日志总数:',
    logs.length,
    ' 异常数:',
    logs.filter((l) => l.t === 'exception').length,
  );
} catch (err) {
  console.error('[sim] 运行失败:', (err && err.stack) || err);
  process.exitCode = 1;
} finally {
  if (ws) {
    try {
      ws.close();
    } catch {}
  }
  try {
    chrome.kill('SIGTERM');
  } catch {}
  try {
    server.close();
  } catch {}
}
