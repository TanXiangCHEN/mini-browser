#!/usr/bin/env node
/**
 * 网站侧浏览轨迹门禁（P3）：npm run privacy:trail:check
 *
 * 起真实 Electron 实例，从 http://localhost:<A>/start 跨站导航到
 * http://127.0.0.1:<B>/target，让目标站服务端记录实际收到的 Referer 头，
 * 同时读取页内 document.referrer / performance navigation referrer / history.length。
 *
 * 为什么必须真跑： Referer 的伪造分散在两处（主进程 webRequest 改请求头、
 * CDP 注入改页内属性）。只要两边值不一致，服务端就能交叉校验出「客户端被篡改」，
 * 这比不伪装更危险。静态文本匹配证明不了这一点。
 *
 * 三档分别独立起进程，避免 webRequest listener 互相覆盖：
 *   standard → off（页内原生）、hardened → fake（假来源）、lockdown → none（无来源）。
 *
 * 默认验源码；验收装机版时传 TRAIL_APP_DIR=<安装目录>/resources/app，
 * 探针改为 import 安装产物里的隐私模块。Electron 运行时仍用源码里的同版本二进制：
 * 打包后的 exe 只会启动它自己的 main，不能当任意脚本的宿主。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = process.env.TRAIL_APP_DIR || ROOT;
const TMP = join(ROOT, '.tmp', 'privacy-trail');
const PROBE = join(TMP, 'probe.cjs');
const PORT_A = 8897;
const PORT_B = 8898;
// 真相源跟随被测目录：验装机版时常量也必须来自安装产物，不能用源码常量"自证"
const { LEVEL_PRESETS, NAVIGATION_REFERRER_SOURCES, HISTORY_LENGTH_RANGE } = await import(
  pathToFileURL(join(APP_DIR, 'electron', 'privacy', 'policy.mjs')).href
);
/** 固定随机取样点，让画像里的假来源与历史深度在门禁里可预测 */
const PICK = 0.55;
const fake = NAVIGATION_REFERRER_SOURCES[Math.floor(PICK * NAVIGATION_REFERRER_SOURCES.length)];
const expectedHistory =
  HISTORY_LENGTH_RANGE[0] +
  Math.floor(PICK * (HISTORY_LENGTH_RANGE[1] - HISTORY_LENGTH_RANGE[0] + 1));

if (!fake) {
  console.error('[privacy:trail] 取样点选中了「直达」，门禁无法验证假来源；请调整 PICK');
  process.exit(1);
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const probeCode = `
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const { pathToFileURL } = require("node:url");
const ROOT = ${JSON.stringify(ROOT)};
const APP = ${JSON.stringify(APP_DIR)};
const LEVEL = String(process.env.TRAIL_LEVEL || "hardened");
const OUT = String(process.env.TRAIL_OUT || "");
const PA = ${PORT_A};
const PB = ${PORT_B};
const PICK = ${PICK};
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

function fail(err) {
  try { fs.writeFileSync(OUT, "ERR " + String((err && err.stack) || err), "utf8"); }
  catch (e) {}
  app.exit(1);
}

app.whenReady().then(async () => {
  const { createPrivacyEngine } = await import(pathToFileURL(APP + "/electron/privacy/engine.mjs").href);
  const { LEVEL_PRESETS, NAVIGATION_REFERRER_SOURCES, HISTORY_LENGTH_RANGE } =
    await import(pathToFileURL(APP + "/electron/privacy/policy.mjs").href);
  const dir = ROOT + "/.tmp/privacy-trail/privacy-" + LEVEL;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + "/privacy.json", JSON.stringify({
    enabled: true, level: LEVEL, options: LEVEL_PRESETS[LEVEL]
  }), "utf8");

  const expectedFake = NAVIGATION_REFERRER_SOURCES[Math.floor(PICK * NAVIGATION_REFERRER_SOURCES.length)];
  const expectedHistory = HISTORY_LENGTH_RANGE[0] +
    Math.floor(PICK * (HISTORY_LENGTH_RANGE[1] - HISTORY_LENGTH_RANGE[0] + 1));

  let receivedReferer = "";
  const srvA = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><meta charset=utf-8><a id=go href=http://127.0.0.1:" + PB + "/target>go</a>");
  });
  const srvB = http.createServer((req, res) => {
    receivedReferer = req.headers.referer || "";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><meta charset=utf-8><pre id=server>" +
      JSON.stringify({ referer: receivedReferer }) + "</pre><pre id=page>x</pre>");
  });
  await new Promise((r) => srvA.listen(PA, "127.0.0.1", r));
  await new Promise((r) => srvB.listen(PB, r)); // 双栈：localhost 可能解析成 ::1

  const win = new BrowserWindow({
    width: 1200, height: 800, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const ses = win.webContents.session;
  ses.setUserAgent(UA);
  win.webContents.setUserAgent(UA);

  // 画像由 Math.random 取样：只在引擎构造期间固定，之后立刻恢复，避免影响浏览器自身。
  const origRandom = Math.random;
  Math.random = function () { return PICK; };
  let privacy;
  try {
    privacy = createPrivacyEngine({
      ses, dir, fromId: () => null,
      chromeMajor: 156, chromeFull: "156.0.8078.100",
      profileNeed: () => ({ minWidth: 1024, minHeight: 600 }),
    });
  } finally {
    Math.random = origRandom;
  }
  await privacy.attachToWebContents(win.webContents).catch(() => {});

  await win.loadURL("http://localhost:" + PA + "/start");
  await win.webContents.executeJavaScript("document.getElementById('go').click()");
  await new Promise((r) => setTimeout(r, 1200));
  const pageExpr = \`(function () {
    function getterOf(proto, key) {
      var p = proto;
      while (p) {
        var d = Object.getOwnPropertyDescriptor(p, key);
        if (d && d.get) return d.get.toString();
        p = Object.getPrototypeOf(p);
      }
      return '';
    }
    return JSON.stringify({
      server: JSON.parse(document.getElementById('server').textContent),
      referrer: document.referrer,
      historyLength: history.length,
      navReferrer: (performance.getEntriesByType('navigation')[0] || {}).referrer || '',
      docGetter: getterOf(Document.prototype, 'referrer'),
      histGetter: getterOf(History.prototype, 'length'),
      navGetter: getterOf(PerformanceNavigationTiming.prototype, 'referrer'),
      diag: (function () {
        function desc(proto, key) {
          var p = proto;
          while (p) {
            var d = Object.getOwnPropertyDescriptor(p, key);
            if (d) return {
              proto: Object.prototype.toString.call(p), configurable: d.configurable,
              hasGet: !!d.get, name: d.get ? d.get.name : '', src: d.get ? d.get.toString().slice(0, 160) : ''
            };
            p = Object.getPrototypeOf(p);
          }
          return null;
        }
        return {
          docProto: Object.prototype.toString.call(Object.getPrototypeOf(document)),
          docDesc: desc(Object.getPrototypeOf(document), 'referrer'),
          docOwn: Object.prototype.hasOwnProperty.call(document, 'referrer'),
          navOwn: Object.prototype.hasOwnProperty.call(PerformanceNavigationTiming.prototype, 'referrer'),
          navDesc: desc(PerformanceNavigationTiming.prototype, 'referrer'),
          href: location.href
        };
      })()
    });
  })()\`;
  let page;
  try {
    page = JSON.parse(await win.webContents.executeJavaScript(pageExpr));
  } catch (err) {
    throw new Error("读取页面值失败（导航是否发生？）：" + String((err && err.message) || err));
  }

  fs.writeFileSync(OUT, JSON.stringify({
    level: LEVEL,
    expectedFake,
    expectedHistory,
    sane: privacy.getState().profile.sane,
    trailMode: privacy.getState().navigationTrail,
    page
  }, null, 1), "utf8");
  srvA.close();
  srvB.close();
  app.exit(0);
}).catch(fail);
`;
writeFileSync(PROBE, probeCode, 'utf8');

console.log('[privacy:trail] 三个档位各起一次真实 Electron，核对 Referer 头与页内值 …');

const electronBin = join(
  ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron',
);
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE'),
);

let failed = 0;
function expect(label, actual, expected) {
  const ok = Object.is(actual, expected);
  if (!ok) failed += 1;
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
  if (!ok)
    console.log(
      `         实际: ${JSON.stringify(actual)}\n         期望: ${JSON.stringify(expected)}`,
    );
}

for (const level of ['hardened', 'lockdown', 'standard']) {
  const out = join(TMP, `result-${level}.json`);
  await new Promise((resolve) => {
    const proc = spawn(electronBin, [PROBE], {
      cwd: ROOT,
      env: { ...baseEnv, TRAIL_LEVEL: level, TRAIL_OUT: out },
      stdio: 'ignore',
      shell: true,
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve();
    }, 60000);
    proc.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  if (!existsSync(out)) {
    console.log(`  [FAIL] ${level} 档探针未产出结果`);
    failed += 1;
    continue;
  }
  const raw = readFileSync(out, 'utf8');
  if (raw.startsWith('ERR')) {
    console.log(`  [FAIL] ${level} 档探针异常：${raw.slice(0, 500)}`);
    failed += 1;
    continue;
  }
  const r = JSON.parse(raw);
  const p = r.page;
  if (level === 'hardened' && p.referrer !== r.expectedFake) {
    console.log('  | diag: ' + JSON.stringify(p.diag));
  }
  console.log(`[privacy:trail] ${level} 档`);
  expect('取样画像非直达、历史深度可预测', r.expectedFake, fake);
  expect('画像自洽', r.sane, true);
  expect('档位联动', r.trailMode, { hardened: 'fake', lockdown: 'none', standard: 'off' }[level]);

  if (level === 'hardened') {
    expect('服务端收到的 Referer 是假来源', p.server.referer, fake);
    expect('页内 document.referrer 与请求头一致', p.referrer, fake);
    expect('history.length 取画像值', p.historyLength, expectedHistory);
    expect('真实来源未泄漏', p.server.referer.includes('localhost:' + PORT_A), false);
    expect('referrer getter 伪装为原生', /\[native code\]/.test(p.docGetter), true);
    expect('history getter 伪装为原生', /\[native code\]/.test(p.histGetter), true);
    // Chromium 142 的 Navigation Timing 没有 referrer 属性；此时绝不硬造一个
    // （凭空多出的属性本身就是伪造证据）。若内核带该属性，则必须与假来源一致。
    const navSupported = !!p.diag.navDesc;
    expect('导航 timing 不凭空造属性', p.diag.navOwn, navSupported);
    if (navSupported) {
      expect('performance 导航 referrer 与请求头一致', p.navReferrer, fake);
      expect('导航 timing getter 伪装为原生', /\[native code\]/.test(p.navGetter), true);
    }
  } else if (level === 'lockdown') {
    expect('服务端无 Referer（no-referrer）', p.server.referer, '');
    expect('页内 referrer 为空', p.referrer, '');
    if (p.diag.navDesc) expect('导航 timing referrer 为空', p.navReferrer, '');
    expect('history.length 仍取画像值', p.historyLength, expectedHistory);
  } else {
    expect('标准档未伪造 history.length', p.historyLength === expectedHistory, false);
    expect('标准档 getter 保持原生', /\[native code\]/.test(p.docGetter), true);
  }
}

console.log(`[privacy:trail] ${failed === 0 ? 'ALL_PASS' : failed + ' 项失败'}`);
process.exit(failed === 0 ? 0 : 1);
