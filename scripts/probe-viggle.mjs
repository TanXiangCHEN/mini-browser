#!/usr/bin/env node
/**
 * VIGGLE 端到端验证探针：node scripts/probe-viggle.mjs [--mode=chrome|electron|both]
 *
 * 为什么需要它：本地测试 sitekey（always-passes）会绕过 Cloudflare 服务端评分，
 * 只能证明「客户端链路通」，证明不了「真实站点能过」。
 * 这里直接加载 viggle.ai 的真实登录页，自动点开登录框，
 * 然后轮询 window.turnstile.getResponse()：
 *   拿到 token → 服务端评分通过（真·成功）
 *   一直是空   → 评分判负（复现用户看到的 Verification failed）
 *
 * 同时打印页面内读到的指纹，便于对照真 Chrome 与 Electron 的差异。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.tmp', 'viggle');
const CDP_PORT = 8921;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TARGET = 'https://portal.viggle.ai/';

mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 点击页面上的登录 / 注册入口 */
const CLICK_LOGIN = `(function () {
  try {
    const els = Array.from(document.querySelectorAll('button,a,[role="button"],div[class*="login" i]'));
    const hit = els.find((el) => {
      const t = ((el.innerText || el.textContent || "") + "").trim();
      return /^(log ?in|sign ?in|sign ?up|signup|login|登录|注册)$/i.test(t)
        || (/^(log|sign)/i.test(t) && t.length < 20)
        || /^(get started|start|开始创作|免费开始)$/i.test(t);
    });
    if (hit) { hit.click(); return "clicked:" + ((hit.innerText || hit.textContent || "") + "").trim(); }
    const fallback = els.find((el) => /sign ?up|注册/i.test((el.innerText || "") + ""));
    if (fallback) { fallback.click(); return "clicked-signup:" + ((fallback.innerText || "") + "").trim(); }
    var texts = [];
    try {
      Array.from(document.querySelectorAll("button,a,span,div,[role=button]")).forEach(function (el) {
        var t = ((el.innerText || "") + "").trim();
        if (t && t.length < 26 && /log|sign|登录|注册|account|开始/i.test(t)) {
          texts.push(el.tagName + ":" + t);
        }
      });
    } catch (e) {}
    return "not-found :: " + texts.slice(0, 25).join(" | ");
  } catch (e) { return "err:" + e.message; }
})()`;

/** 登录框打开后：填邮箱并点提交 —— Turnstile 组件通常在提交时才渲染 */
const FILL_SUBMIT = `(function () {
  try {
    var inputs = Array.from(document.querySelectorAll("input"));
    var email = inputs.find(function (i) {
      return /email|user|account|mail/i.test((i.type || "") + " " + (i.name || "") + " " + (i.placeholder || "") + " " + (i.id || ""));
    });
    if (email) {
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(email, "probe@example.com");
      email.dispatchEvent(new Event("input", { bubbles: true }));
      email.dispatchEvent(new Event("change", { bubbles: true }));
    }
    var pwd = inputs.find(function (i) { return (i.type || "") === "password"; });
    if (pwd) {
      var s2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      s2.call(pwd, "Probe!2345");
      pwd.dispatchEvent(new Event("input", { bubbles: true }));
      pwd.dispatchEvent(new Event("change", { bubbles: true }));
    }
    // 提交按钮是**最后一个**可见的 "Sign in"（前面那个是标签页）
    var btns = Array.from(document.querySelectorAll("button")).filter(function (b) {
      var t = ((b.innerText || "") + "").trim();
      return /^(sign ?in|log ?in|登录)$/i.test(t) && b.offsetParent !== null;
    });
    var submit = btns[btns.length - 1];
    if (submit) { submit.click(); return "submitted email=" + (email ? "yes" : "no") + " pwd=" + (pwd ? "yes" : "no"); }
    return "no-submit email=" + (email ? "yes" : "no") + " pwd=" + (pwd ? "yes" : "no");
  } catch (e) { return "err:" + e.message; }
})()`;

/** 轮询验证状态 + 指纹 */
const READ_STATE = `(function () {
  var out = { tokenLen: 0, hasApi: false, iframes: [], text: "", err: null };
  try {
    out.hasApi = !!window.turnstile;
    if (window.turnstile && window.turnstile.getResponse) {
      var t = "";
      try { t = window.turnstile.getResponse() || ""; } catch (e) { t = ""; }
      out.tokenLen = t.length;
    }
    out.allIframes = Array.from(document.querySelectorAll("iframe"))
      .map(function (f) { return (f.src || "about:blank").slice(0, 70); });
    out.tsEls = Array.from(document.querySelectorAll('[class*="turnstile" i],[id*="turnstile" i],[class*="cf-" i],[data-sitekey]'))
      .map(function (e) { return e.tagName + "#" + (e.id || "") + "." + String(e.className || "").slice(0, 40); })
      .slice(0, 8);
    out.buttons = Array.from(document.querySelectorAll("button"))
      .filter(function (b) { return b.offsetParent !== null; })
      .map(function (b) { return ((b.innerText || "") + "").trim().slice(0, 18); })
      .slice(0, 12);
    out.inputs = Array.from(document.querySelectorAll("input"))
      .map(function (i) { return (i.type || "") + ":" + (i.name || i.placeholder || i.id || ""); })
      .slice(0, 8);
    out.text = (document.body.innerText || "").slice(0, 500);
  } catch (e) { out.err = String(e && e.message || e); }
  try {
    out.fp = {
      ua: navigator.userAgent,
      brands: navigator.userAgentData ? navigator.userAgentData.brands.map(function (b) { return b.brand + "/" + b.version; }).join(",") : "none",
      langs: (navigator.languages || []).join(","),
      dnt: navigator.doNotTrack,
      chromeCsi: !!(window.chrome && window.chrome.csi),
      webdriver: navigator.webdriver,
      plugins: navigator.plugins.length,
    };
  } catch (e) {}
  return JSON.stringify(out);
})()`;

async function pollUntilSolved(readState, ms = 75000) {
  let last = null;
  for (let i = 0; i * 1000 < ms; i++) {
    await sleep(1000);
    const s = await readState();
    if (!s) continue;
    last = s;
    if (s.tokenLen > 0) return { solved: true, state: s };
    if (/验证失败|verification failed|failed to verify/i.test(s.text || '')) {
      return { solved: false, reason: '页面显示验证失败', state: s };
    }
  }
  return { solved: false, reason: '超时未拿到 token', state: last };
}

// ---------------------------------------------------------------------------
async function runChrome() {
  const proc = spawn(
    CHROME,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${join(TMP, 'chrome-profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1360,900',
      '--window-position=0,0',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const getJSON = (path) =>
    new Promise((res, rej) => {
      http
        .get({ host: '127.0.0.1', port: CDP_PORT, path }, (r) => {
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
  let ver = null;
  for (let i = 0; i < 60; i++) {
    try {
      ver = await getJSON('/json/version');
      break;
    } catch {
      await sleep(300);
    }
  }
  const list = await getJSON('/json/list');
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const console_ = [];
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
    if (m.method === 'Runtime.consoleAPICalled')
      console_.push(
        `[${m.params.type}] ` +
          (m.params.args || []).map((a) => a.value ?? a.description).join(' '),
      );
  });
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  await sleep(11000);
  const click = await send('Runtime.evaluate', { expression: CLICK_LOGIN, returnByValue: true });
  await sleep(3500);
  const submit = await send('Runtime.evaluate', { expression: FILL_SUBMIT, returnByValue: true });
  const readState = async () => {
    const r = await send('Runtime.evaluate', { expression: READ_STATE, returnByValue: true });
    const raw = r?.result?.value;
    return raw ? JSON.parse(raw) : null;
  };
  const verdict = await pollUntilSolved(readState);
  ws.close();
  proc.kill();
  return {
    mode: 'chrome',
    browser: ver.Browser,
    click: click?.result?.value,
    submit: submit?.result?.value,
    verdict,
    console: console_.slice(0, 15),
  };
}

// ---------------------------------------------------------------------------
async function runElectron() {
  const probe = join(TMP, 'probe.cjs');
  const out = join(TMP, 'electron.json');
  const code = `
const { app, BrowserWindow, WebContentsView } = require("electron");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const ROOT = ${JSON.stringify(ROOT)};
const OUT = ${JSON.stringify(out)};
const TARGET = ${JSON.stringify(TARGET)};
const CLICK_LOGIN = ${JSON.stringify(CLICK_LOGIN)};
const READ_STATE = ${JSON.stringify(READ_STATE)};
const FILL_SUBMIT = ${JSON.stringify(FILL_SUBMIT)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const { createPrivacyEngine } = await import(pathToFileURL(ROOT + "/electron/privacy/engine.mjs").href);
  const { createAdblockEngine } = await import(pathToFileURL(ROOT + "/electron/adblock/engine.mjs").href);
  const CHROME_FULL = String(process.versions.chrome || "");
  const CHROME_MAJOR = parseInt(CHROME_FULL.split(".")[0], 10) || 156;
  const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + CHROME_MAJOR + ".0.0.0 Safari/537.36";

  const win = new BrowserWindow({ width: 1360, height: 900, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const view = new WebContentsView({ webPreferences: { partition: "persist:main", sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
  win.contentView.addChildView(view);
  view.setVisible(true);
  view.setBounds({ x: 0, y: 0, width: 1360, height: 900 });
  const wc = view.webContents;
  wc.setUserAgent(CHROME_UA);
  wc.session.setUserAgent(CHROME_UA);

  const dir = ROOT + "/.tmp/viggle/privacy";
  const privacy = createPrivacyEngine({
    ses: wc.session, dir, fromId: () => null,
    chromeMajor: CHROME_MAJOR, chromeFull: CHROME_FULL,
    profileNeed: () => ({ minWidth: 1920, minHeight: 1080 }),
  });
  const adblock = createAdblockEngine(ROOT + "/.tmp/viggle/adblock");
  wc.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, cb) => {
    try { const pv = privacy.beforeRequest(details); if (pv && pv.cancel) return cb({ cancel: true }); } catch (e) {}
    try { const v = adblock.match(details.url, details.resourceType); if (v.block) return cb({ cancel: true }); } catch (e) {}
    cb({ cancel: false });
  });

  const console_ = [];
  wc.on("console-message", (...a) => {
    const p = a[0];
    console_.push("[" + ((p && (p.level || p.type)) || "info") + "] " + ((p && p.message) || a[1] || ""));
  });

  // ★ 与主进程一致：注册命令第一时间发出，脚本在渲染进程初始化阶段即生效
  await privacy.attachToWebContents(wc).catch(() => {});

  await wc.loadURL(TARGET).catch((e) => console_.push("load err " + e.message));
  await sleep(11000);
  let click = "";
  try { click = await wc.executeJavaScript(CLICK_LOGIN); } catch (e) { click = "err:" + e.message; }
  console_.push("[probe] click -> " + click);
  await sleep(3500);
  let submit = "";
  try { submit = await wc.executeJavaScript(FILL_SUBMIT); } catch (e) { submit = "err:" + e.message; }
  console_.push("[probe] submit -> " + submit);

  let last = null, solved = false, reason = "超时未拿到 token";
  for (let i = 0; i < 75; i++) {
    await sleep(1000);
    let s = null;
    try { s = JSON.parse(await wc.executeJavaScript(READ_STATE)); } catch (e) {}
    if (!s) continue;
    last = s;
    if (s.tokenLen > 0) { solved = true; reason = "拿到 token"; break; }
    if (/验证失败|verification failed|failed to verify/i.test(s.text || "")) { reason = "页面显示验证失败"; break; }
  }
  fs.writeFileSync(OUT, JSON.stringify({ mode: "electron", chromeFull: CHROME_FULL, click, submit, solved, reason, state: last, console: console_.slice(0, 25) }, null, 1), "utf8");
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
    const proc = spawn(electronBin, ['.tmp/viggle/probe.cjs'], {
      cwd: ROOT,
      env,
      stdio: 'ignore',
      shell: true,
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve();
    }, 180000);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  if (!existsSync(out)) throw new Error('Electron 探针无输出');
  return JSON.parse(readFileSync(out, 'utf8'));
}

// ---------------------------------------------------------------------------
const modeArg = process.argv.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'both';
if (modeArg === 'chrome' || modeArg === 'both') {
  const r = await runChrome();
  writeFileSync(join(TMP, 'chrome.json'), JSON.stringify(r, null, 1));
  console.log('=== Chrome（基线）===');
  console.log('browser :', r.browser);
  console.log('click   :', r.click);
  console.log(
    '结果    :',
    r.verdict.solved ? '✅ 拿到 token（验证通过）' : `❌ ${r.verdict.reason}`,
  );
  console.log('指纹    :', JSON.stringify(r.verdict.state?.fp));
  console.log('iframes :', JSON.stringify(r.verdict.state?.allIframes));
  console.log('tsEls   :', JSON.stringify(r.verdict.state?.tsEls));
  console.log('buttons :', JSON.stringify(r.verdict.state?.buttons));
  console.log('inputs  :', JSON.stringify(r.verdict.state?.inputs));
}
if (modeArg === 'electron' || modeArg === 'both') {
  const r = await runElectron();
  writeFileSync(join(TMP, 'electron.json'), JSON.stringify(r, null, 1));
  console.log('=== Electron（修复后）===');
  console.log('click   :', r.click);
  console.log('submit  :', r.submit);
  console.log('结果    :', r.solved ? '✅ 拿到 token（验证通过）' : `❌ ${r.reason}`);
  console.log('指纹    :', JSON.stringify(r.state?.fp));
  console.log('iframes :', JSON.stringify(r.state?.allIframes));
  console.log('tsEls   :', JSON.stringify(r.state?.tsEls));
  console.log('buttons :', JSON.stringify(r.state?.buttons));
  console.log('inputs  :', JSON.stringify(r.state?.inputs));
  console.log('console :', (r.console || []).slice(0, 12).join('\n          '));
  if (r.error) console.log('error   :', r.error);
}
