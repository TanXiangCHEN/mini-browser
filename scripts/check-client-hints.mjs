#!/usr/bin/env node
/**
 * 「请求头 vs 页内」一致性门禁：npm run clienthints:check
 *
 * 为什么需要这个门禁（2026-11-17 定位 Cloudflare Turnstile 验证失败时发现）：
 *   伪装客户端最致命的不是单项指纹差异，而是**自相矛盾**——
 *   「HTTP 请求头说的」与「页内 JS 报的」对不上。服务端只要交叉校验两者就能判定伪装。
 *
 *   已实测踩过的三个坑：
 *     ① Electron 的 Chromium 根本不发 Sec-CH-UA，请求头层连品牌都没有，
 *        页内却伪装成 Google Chrome 品牌；
 *     ② 注入脚本在**首个文档创建之前**没注册成功（CDP 命令在没有文档时会挂起），
 *        于是首次导航页内仍是原生 Not:A-Brand/8 + Chromium/156，
 *        而请求头已经是 Google Chrome + Not-A.Brand 99；
 *     ③ 温和模式（验证友好宿主）下页内 languages / doNotTrack /
 *        globalPrivacyControl 没打补丁，请求头却强制写了 Accept-Language / DNT / Sec-GPC。
 *
 * 本脚本起一个**真实 Electron 实例**（带完整隐私引擎 + 与主进程一致的注入时序），
 * 用本地 HTTP 服务端接收它**实际发出**的请求头，同时读出页内 JS 的对应值，
 * 逐项交叉校验。
 *
 * 注意：不能用 session.webRequest 抓请求头 —— 那会覆盖隐私引擎自己的 listener
 *       （Electron 每个 webRequest 事件只允许一个 listener），抓到的是处理前的值。
 *       必须让本地服务端收头。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP = join(ROOT, '.tmp', 'clienthints');
const PROBE = join(TMP, 'probe.cjs');
const RESULT = join(TMP, 'headers.json');
const PORT = 8893;

/** 真 Chrome 157 实测值（见 .tmp/hdr-chrome-real.json / .tmp/fplab/chrome.json） */
const REAL_CHROME_UA_HINT = '"Not-A.Brand";v="99", "Google Chrome";v="157", "Chromium";v="157"';

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const probeCode = `
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const { pathToFileURL } = require("node:url");
const ROOT = ${JSON.stringify(ROOT)};
const OUT = ${JSON.stringify(RESULT)};
const PORT = ${PORT};
app.whenReady().then(async () => {
  const { createPrivacyEngine } = await import(pathToFileURL(ROOT + "/electron/privacy/engine.mjs").href);
  const CHROME_FULL = String(process.versions.chrome || "156");
  const CHROME_MAJOR = parseInt(CHROME_FULL.split(".")[0], 10) || 156;
  // 与主进程一致：UA 用 Chrome 的**缩减版本号**（真 Chrome 157 → Chrome/157.0.0.0）
  const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + CHROME_MAJOR + ".0.0.0 Safari/537.36";
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.headers, null, 1));
  });
  await new Promise((r) => srv.listen(PORT, "127.0.0.1", r));
  const win = new BrowserWindow({ width: 1200, height: 800, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const ses = win.webContents.session;
  ses.setUserAgent(CHROME_UA);
  win.webContents.setUserAgent(CHROME_UA);
  const privacy = createPrivacyEngine({
    ses, dir: ROOT + "/.tmp/clienthints/privacy", fromId: () => null,
    chromeMajor: CHROME_MAJOR, chromeFull: CHROME_FULL,
    profileNeed: () => ({ minWidth: 1920, minHeight: 1080 }),
  });
  // 与主进程 ensureView 一致：注册命令第一时间发出，脚本在渲染进程初始化阶段即生效，
  // 页面第一个内联脚本就能读到补丁后的指纹（不需要任何额外导航）。
  await privacy.attachToWebContents(win.webContents).catch(() => {});
  await win.loadURL("http://127.0.0.1:" + PORT + "/");
  await new Promise((r) => setTimeout(r, 1500));
  const headers = await win.webContents.executeJavaScript("document.body.innerText");
  const page = await win.webContents.executeJavaScript(\`JSON.stringify({
    ua: navigator.userAgent,
    brands: navigator.userAgentData ? navigator.userAgentData.brands.map(function (b) { return b.brand + "/" + b.version; }) : [],
    languages: Array.from(navigator.languages || []),
    doNotTrack: navigator.doNotTrack,
    globalPrivacyControl: navigator.globalPrivacyControl,
    webdriver: navigator.webdriver
  })\`);
  fs.writeFileSync(OUT, JSON.stringify({ chromeMajor: CHROME_MAJOR, chromeFull: CHROME_FULL, headers: JSON.parse(headers), page: JSON.parse(page) }, null, 1), "utf8");
  srv.close();
  app.exit(0);
}).catch((e) => { fs.writeFileSync(OUT, "ERR " + String((e && e.stack) || e), "utf8"); app.exit(1); });
`;
writeFileSync(PROBE, probeCode, 'utf8');

console.log('[clienthints] 起 Electron 实例并监听本地端口 …');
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
  const proc = spawn(electronBin, ['.tmp/clienthints/probe.cjs'], {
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
  }, 90000);
  proc.on('exit', () => {
    clearTimeout(timer);
    resolve();
  });
});

if (!existsSync(RESULT)) {
  console.error('[clienthints] FAIL · 探针未产出结果');
  process.exit(1);
}
const raw = readFileSync(RESULT, 'utf8');
if (raw.startsWith('ERR')) {
  console.error(`[clienthints] FAIL · ${raw}`);
  process.exit(1);
}
const { headers, page } = JSON.parse(raw);
// 真相源：探针所在 Electron 实例的运行时内核版本（与主进程用的是同一个）
const ELECTRON_CHROME_MAJOR = Number(JSON.parse(raw).chromeMajor) || 156;

let failed = 0;
function expect(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) failed += 1;
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
  if (!ok) console.log(`         实际: ${String(actual)}\n         期望: ${String(expected)}`);
}

const h = (name) => {
  const k = Object.keys(headers).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? headers[k] : undefined;
};

console.log('[clienthints] 一、请求头层（真 Chrome 逐字节对齐）');
expect(
  'Sec-CH-UA 存在且为 Chrome 品牌格式',
  h('sec-ch-ua'),
  REAL_CHROME_UA_HINT.replaceAll('157', String(ELECTRON_CHROME_MAJOR)),
);
expect('Sec-CH-UA-Mobile 存在', h('sec-ch-ua-mobile'), '?0');
expect('Sec-CH-UA-Platform 存在', h('sec-ch-ua-platform'), '"Windows"');
expect(
  'UA 头用 Chrome 缩减版本号（真 Chrome 157 的 UA 构建号与补丁号均为 0）',
  /Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/.test(String(h('user-agent')) || ''),
  true,
);

console.log('[clienthints] 二、页内层（注入必须赶在首个文档之前生效）');
expect('页内 UA 无 Electron 标识', /Electron/.test(page.ua), false);
expect(
  '页内 UA-CH 品牌为 Chrome 品牌（非原生 Not:A-Brand/Chromium）',
  page.brands.includes('Google Chrome/' + ELECTRON_CHROME_MAJOR),
  true,
);
expect('页内 navigator.webdriver 为 false', page.webdriver, false);

console.log('[clienthints] 三、请求头 vs 页内（自相矛盾 = 伪装铁证）');
// Accept-Language 的 q 值列表必须与 navigator.languages 一一对应
const acceptLang = String(h('accept-language') || '');
const langList = acceptLang
  .split(',')
  .map((s) => s.split(';')[0].trim())
  .filter(Boolean);
expect(
  'Accept-Language 列表与 navigator.languages 一致',
  JSON.stringify(langList),
  JSON.stringify(page.languages),
);
// DNT 头存在 ⇔ 页内 doNotTrack === "1"
expect('DNT 头与 navigator.doNotTrack 一致', h('dnt') !== undefined, page.doNotTrack === '1');
// Sec-GPC 头存在 ⇔ 页内 globalPrivacyControl === true
expect(
  'Sec-GPC 头与 navigator.globalPrivacyControl 一致',
  h('sec-gpc') !== undefined,
  page.globalPrivacyControl === true,
);
// Sec-CH-UA 头的主版本必须与页内 UA-CH 品牌的主版本一致
const hintMajor = (String(h('sec-ch-ua') || '').match(/"Google Chrome";v="(\d+)"/) || [])[1];
const pageMajor = (page.brands.find((b) => b.startsWith('Google Chrome/')) || '').split('/')[1];
expect('Sec-CH-UA 头主版本与页内 UA-CH 品牌主版本一致', hintMajor, pageMajor);

console.log(`[clienthints] ${failed === 0 ? 'ALL_PASS' : failed + ' 项失败'}`);
process.exit(failed === 0 ? 0 : 1);
