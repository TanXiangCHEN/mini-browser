#!/usr/bin/env node
/**
 * Turnstile 差分探针：node scripts/probe-turnstile.mjs [--mode chrome|electron|both]
 *
 * 目的：把「验证失败」拆成两层，避免继续盲改指纹：
 *   客户端层 —— Turnstile 的挑战代码能不能在本浏览器里正常加载并跑完；
 *   服务端层 —— Cloudflare 的评分会不会判负。
 *
 * 方法：用 Cloudflare 官方**测试 sitekey**（always-passes / always-blocks）。
 *   测试 sitekey 直接绕过服务端评分，只要客户端代码链路是通的就必然回调成功。
 *   于是：
 *     - 本浏览器连 always-passes 都跑不通 → 客户端被我们搞坏了（可修）；
 *     - 本浏览器 always-passes 能跑通、真实 sitekey 跑不通 → 服务端评分判负
 *       （指纹 / 行为 / 信誉层问题，不是资源加载问题）。
 *
 * 输出：.tmp/turnstile/<mode>.json
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.tmp', 'turnstile');
const PORT = 8901;
const CDP_PORT = 8902;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>turnstile probe</title></head>
<body style="font:14px monospace;padding:20px">
<h3>Turnstile probe</h3>
<div id="a"></div><div id="b"></div>
<pre id="log"></pre>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>
<script>
window.RESULT = { a: "pending", b: "pending", errors: [], apiLoaded: false };
window.addEventListener("error", (e) => window.RESULT.errors.push("error: " + e.message));
function render() {
  if (!window.turnstile) { window.RESULT.errors.push("turnstile api 未加载"); return; }
  window.RESULT.apiLoaded = true;
  window.turnstile.render("#a", {
    sitekey: "1x00000000000000000000AA",
    callback: (t) => { window.RESULT.a = "PASS"; document.getElementById("log").textContent += "A pass\\n"; },
    "error-callback": (e) => { window.RESULT.a = "ERR:" + e; document.getElementById("log").textContent += "A err " + e + "\\n"; },
    "expired-callback": () => { window.RESULT.a = "EXPIRED"; },
    "timeout-callback": () => { window.RESULT.a = "TIMEOUT"; },
  });
  window.turnstile.render("#b", {
    sitekey: "3x00000000000000000000FF",
    callback: () => { window.RESULT.b = "PASS(不应出现)"; },
    "error-callback": (e) => { window.RESULT.b = "ERR:" + e; document.getElementById("log").textContent += "B err " + e + "\\n"; },
    "timeout-callback": () => { window.RESULT.b = "TIMEOUT"; },
  });
}
if (window.turnstile) window.turnstile.ready(render);
window.addEventListener("load", () => setTimeout(() => { if (!window.turnstile) window.RESULT.errors.push("api.js 一直没到"); else render(); }, 1500));
</script>
</body></html>`;

function startServer() {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  return new Promise((r) => srv.listen(PORT, '127.0.0.1', () => r(srv)));
}

const getJSON = (port, path) =>
  new Promise((res, rej) => {
    http
      .get({ host: '127.0.0.1', port, path }, (r) => {
        let b = '';
        r.on('data', (c) => (b += c));
        r.on('end', () => {
          try {
            res(JSON.parse(b));
          } catch (e) {
            rej(e);
          }
        });
      })
      .on('error', rej);
  });

// ---------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------
async function runChrome() {
  const profile = join(TMP, 'chrome-profile');
  const proc = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      '--window-position=0,0',
      '--disable-blink-features=Translate',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let ver = null;
  for (let i = 0; i < 60; i++) {
    try {
      ver = await getJSON(CDP_PORT, '/json/version');
      break;
    } catch {
      await sleep(300);
    }
  }
  if (!ver) {
    proc.kill();
    throw new Error('Chrome 未就绪');
  }
  const list = await getJSON(CDP_PORT, '/json/list');
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const console_ = [];
  const net = [];
  const send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m.result);
      pending.delete(m.id);
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      console_.push(
        `[${m.params.type}] ` +
          (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '),
      );
    }
    if (m.method === 'Runtime.exceptionThrown') {
      console_.push(
        '[exception] ' +
          (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text),
      );
    }
    if (m.method === 'Network.responseReceived') {
      const u = m.params.response.url;
      if (/cloudflare|turnstile/i.test(u)) {
        net.push({ url: u, status: m.params.response.status, type: m.params.type });
      }
    }
  });
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });

  let result = null;
  for (let i = 0; i < 80; i++) {
    await sleep(700);
    try {
      const r = await send('Runtime.evaluate', {
        expression: 'JSON.stringify(window.RESULT||null)',
        returnByValue: true,
      });
      const raw = r?.result?.value;
      if (raw) {
        const o = JSON.parse(raw);
        if (o.a !== 'pending' && o.b !== 'pending') {
          result = o;
          break;
        }
        result = o;
      }
    } catch {
      /* ignore */
    }
  }
  const env = await send('Runtime.evaluate', {
    expression: `JSON.stringify({
      ua: navigator.userAgent,
      webdriver: navigator.webdriver,
      uaData: navigator.userAgentData ? {
        brands: navigator.userAgentData.brands,
        platform: navigator.userAgentData.platform
      } : null,
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      chromeObj: typeof window.chrome,
      plugins: navigator.plugins.length,
      languages: navigator.languages,
      webgl: (()=>{try{const c=document.createElement('canvas');const g=c.getContext('webgl');const e=g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'no-ext';}catch(e){return 'err';}})(),
      voiceCount: (window.speechSynthesis && speechSynthesis.getVoices) ? speechSynthesis.getVoices().length : 'n/a'
    })`,
    returnByValue: true,
  });
  let high = null;
  try {
    const hr = await send('Runtime.evaluate', {
      expression: `navigator.userAgentData.getHighEntropyValues(["architecture","bitness","model","platform","platformVersion","uaFullVersion","fullVersionList","wow64"]).then(v=>JSON.stringify(v))`,
      awaitPromise: true,
      returnByValue: true,
    });
    high = JSON.parse(hr?.result?.value || 'null');
  } catch {
    /* ignore */
  }
  ws.close();
  proc.kill();
  await sleep(600);
  return {
    mode: 'chrome',
    browser: ver.Browser,
    result,
    env: JSON.parse(env?.result?.value || '{}'),
    highEntropy: high,
    console: console_,
    net,
  };
}

// ---------------------------------------------------------------------------
// Electron（复现真实运行环境：UA 覆盖 + 隐私引擎 + 广告引擎 + 请求阻断）
// ---------------------------------------------------------------------------
async function runElectron({ inject = true } = {}) {
  const probe = join(TMP, 'probe.cjs');
  const out = join(TMP, 'electron.json');
  const code = `
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const { pathToFileURL } = require("node:url");
const ROOT = ${JSON.stringify(ROOT)};
const OUT = ${JSON.stringify(out)};
const PAGE_PORT = ${PORT};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const { createPrivacyEngine } = await import(pathToFileURL(ROOT + "/electron/privacy/engine.mjs").href);
  const { createAdblockEngine } = await import(pathToFileURL(ROOT + "/electron/adblock/engine.mjs").href);
  const CHROME_FULL = String(process.versions.chrome || "");
  const CHROME_MAJOR = parseInt(CHROME_FULL.split(".")[0], 10) || 156;
  const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + CHROME_FULL + " Safari/537.36";

  const win = new BrowserWindow({ width: 1280, height: 900, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const wc = win.webContents;
  const ses = wc.session;
  ses.setUserAgent(CHROME_UA);
  wc.setUserAgent(CHROME_UA);

  const dir = ROOT + "/.tmp/turnstile/privacy";
  const privacy = createPrivacyEngine({
    ses, dir, fromId: () => null,
    chromeMajor: CHROME_MAJOR, chromeFull: CHROME_FULL,
    profileNeed: () => ({ minWidth: 1920, minHeight: 1080 }),
  });
  // 与主进程 ensureView 一致：新建视图后必须 attachToWebContents，
  // 反指纹脚本才会通过 CDP 注入主世界。漏掉这一步探针就测不到真实行为。
  if (${inject ? 'true' : 'false'}) {
    try { await privacy.attachToWebContents(wc); } catch (e) { console.error("attach 失败", e); }
  }
  const adblock = createAdblockEngine(ROOT + "/.tmp/turnstile/adblock");
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, cb) => {
    try {
      const pv = privacy.beforeRequest(details);
      if (pv && pv.cancel) return cb({ cancel: true });
      if (pv && pv.redirectURL) return cb({ redirectURL: pv.redirectURL });
    } catch (e) {}
    try {
      const v = adblock.match(details.url, details.resourceType);
      if (v.block) return cb({ cancel: true });
    } catch (e) {}
    cb({ cancel: false });
  });

  const console_ = [];
  wc.on("console-message", (...args) => {
    const p = args[0];
    if (p && typeof p === "object") console_.push("[" + (p.level || p.type || "info") + "] " + p.message);
    else console_.push("[info] " + String(args[1] || args[0] || ""));
  });

  await wc.loadURL("http://127.0.0.1:" + PAGE_PORT + "/").catch(() => {});
  let result = null;
  for (let i = 0; i < 80; i++) {
    await sleep(700);
    try {
      const raw = await wc.executeJavaScript("JSON.stringify(window.RESULT||null)");
      if (raw) {
        const o = JSON.parse(raw);
        result = o;
        if (o.a !== "pending" && o.b !== "pending") break;
      }
    } catch (e) {}
  }
  let env = {};
  try {
    const raw = await wc.executeJavaScript(\`JSON.stringify({
      ua: navigator.userAgent,
      webdriver: navigator.webdriver,
      uaData: navigator.userAgentData ? {
        brands: navigator.userAgentData.brands,
        platform: navigator.userAgentData.platform
      } : null,
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      chromeObj: typeof window.chrome,
      plugins: navigator.plugins.length,
      languages: navigator.languages,
      webgl: (function(){try{var c=document.createElement('canvas');var g=c.getContext('webgl');var e=g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'no-ext';}catch(e){return 'err';}})(),
      voiceCount: (window.speechSynthesis && speechSynthesis.getVoices) ? speechSynthesis.getVoices().length : 'n/a'
    })\`);
    env = JSON.parse(raw);
  } catch (e) { env = { err: String(e && e.message || e) }; }
  fs.writeFileSync(OUT, JSON.stringify({ mode: "electron", chromeFull: CHROME_FULL, result, env, console: console_ }, null, 1), "utf8");
  app.exit(0);
}).catch((e) => {
  fs.writeFileSync(OUT, JSON.stringify({ mode: "electron", error: String((e && e.stack) || e) }, null, 1), "utf8");
  app.exit(1);
});
`;
  writeFileSync(probe, code, 'utf8');
  const electronBin = join(
    ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron',
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE'),
  );
  await new Promise((resolve) => {
    const logFile = join(TMP, 'electron-stdio.log');
    const proc = spawn(electronBin, ['.tmp/turnstile/probe.cjs'], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
    });
    let log = '';
    proc.stdout?.on('data', (d) => {
      log += d.toString();
    });
    proc.stderr?.on('data', (d) => {
      log += d.toString();
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve();
    }, 120000);
    proc.on('exit', () => {
      clearTimeout(timer);
      try {
        writeFileSync(logFile, log, 'utf8');
      } catch {
        /* ignore */
      }
      resolve();
    });
  });
  if (!existsSync(out)) throw new Error('Electron 探针无输出');
  return JSON.parse(readFileSync(out, 'utf8'));
}

// ---------------------------------------------------------------------------
const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'both';
const injectArg = process.argv.find((a) => a.startsWith('--inject='))?.split('=')[1];
const inject = injectArg === undefined ? true : injectArg !== '0';
const srv = await startServer();
try {
  if (modeArg === 'chrome' || modeArg === 'both') {
    const r = await runChrome();
    writeFileSync(join(TMP, 'chrome.json'), JSON.stringify(r, null, 1));
    console.log('=== Chrome ===');
    console.log('browser :', r.browser);
    console.log('result  :', JSON.stringify(r.result));
    console.log('env     :', JSON.stringify(r.env));
    console.log('highEnt :', JSON.stringify(r.highEntropy));
    console.log(
      'net     :',
      r.net.map((n) => `${n.status} ${n.url.slice(0, 90)}`).join('\n           '),
    );
    console.log('console :', r.console.slice(0, 12).join('\n           '));
  }
  if (modeArg === 'electron' || modeArg === 'both') {
    const r = await runElectron({ inject });
    writeFileSync(join(TMP, 'electron.json'), JSON.stringify(r, null, 1));
    console.log('=== Electron（inject=' + inject + '）===');
    console.log('chromeFull :', r.chromeFull);
    console.log('result     :', JSON.stringify(r.result));
    console.log('env        :', JSON.stringify(r.env));
    console.log('console    :', (r.console || []).slice(0, 12).join('\n              '));
    if (r.error) console.log('error      :', r.error);
  }
} finally {
  srv.close();
}
