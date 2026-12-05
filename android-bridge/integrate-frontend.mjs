#!/usr/bin/env node
/**
 * 阶段1：把原 Electron 前端（index.html/app.css/app.js + 依赖）接入阶段0 Capacitor 工程的 www/。
 *
 * 原则：
 *   - app.js / app.css / liquid-start.js / engine.js 原样复制，零改动。
 *   - index.html 仅做一处必要改动：在 <script src="app.js"> 之前插入 omnibox-shim.global.js，
 *     保证 window.omnibox 在 app.js 顶层判定 IS_ELECTRON 之前就绪。
 *   - 保留阶段0夹具文件到 www/_fixture_stage0/，便于回退对照（不删除 Tabbit 的交付）。
 *   - 保留 www/native/content_probe.js（BrowserController.attach 需要）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildSnapshot } from './readonly-snapshot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const www = path.join(root, 'android-stage0', 'MiniBrowser-Android', 'www');
const shimSrc = path.join(root, 'android-bridge', 'omnibox-shim.global.js');
const diagSrc = path.join(root, 'android-bridge', 'diagnostics-panel.global.js');

function fail(msg) {
  console.error('[integrate] 失败：' + msg);
  process.exit(1);
}

// 前置：shim / 诊断面板浏览器版必须已生成
if (!fs.existsSync(shimSrc)) fail('缺少 omnibox-shim.global.js，请先 npm run android:shim:build');
if (!fs.existsSync(diagSrc))
  fail('缺少 diagnostics-panel.global.js，请先 node android-bridge/build-diagnostics.mjs');
const appJs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
if (!appJs.includes('const IS_ELECTRON = !!(window.omnibox && window.omnibox.isElectron)')) {
  fail('app.js 的 IS_ELECTRON 判定式与预期不符，请在接入前复核');
}

fs.mkdirSync(www, { recursive: true });

// 1) 备份阶段0夹具文件（幂等：已备份则跳过）
const fixtureDir = path.join(www, '_fixture_stage0');
fs.mkdirSync(fixtureDir, { recursive: true });
for (const f of ['index.html', 'fixture.js', 'styles.css']) {
  const src = path.join(www, f);
  if (fs.existsSync(src) && !fs.existsSync(path.join(fixtureDir, f))) {
    fs.copyFileSync(src, path.join(fixtureDir, f));
  }
}

// 2) 复制原前端资源（零改动）
const copyList = [
  ['app.js', 'app.js'],
  ['app.css', 'app.css'],
  ['liquid-start.js', 'liquid-start.js'],
  [path.join('electron', 'omni', 'engine.js'), path.join('electron', 'omni', 'engine.js')],
];
for (const [from, to] of copyList) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) fail('缺少源文件 ' + from);
  const dst = path.join(www, to);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  console.log('[integrate] 复制 ' + from + ' -> www/' + to);
}

// 3) 复制 shim 与诊断面板到 www
fs.copyFileSync(shimSrc, path.join(www, 'omnibox-shim.global.js'));
fs.copyFileSync(diagSrc, path.join(www, 'diagnostics-panel.global.js'));
console.log('[integrate] 复制 omnibox-shim.global.js + diagnostics-panel.global.js -> www/');

// 3b) S4 只读镜像：校验模块 + 面板 + 样式。若尚无桌面导出的快照，
//     生成一个 source=empty 的合法空快照，保证构建永远可跑（不伪造任何数据）。
for (const f of ['readonly-snapshot.global.js', 'readonly-panel.global.js', 'readonly-panel.css']) {
  const src = path.join(root, 'android-bridge', f);
  if (!fs.existsSync(src)) fail('缺少 ' + f + '，请先运行 build-readonly.mjs');
  fs.copyFileSync(src, path.join(www, f));
}
const snapshotFile = path.join(www, 'readonly-snapshot.json');
if (!fs.existsSync(snapshotFile)) {
  const empty = buildSnapshot({ source: 'empty', generatedAt: Date.now() });
  fs.writeFileSync(snapshotFile, JSON.stringify(empty.snapshot, null, 2) + '\n', 'utf8');
  console.log('[integrate] 未找到桌面快照，已写入 source=empty 空镜像');
}

// 4) 生成阶段1 index.html：原 index.html + shim 注入（仅此一处结构改动）
//    关键：给所有本地脚本引用加内容哈希查询串（?v=xxx）。
//    Capacitor 主 WebView 即使残留 HTTP 缓存，URL 变化也会强制重新读取新 APK 的 assets，
//    彻底根治「装了新包却仍跑旧版 app.js / 旧门面」导致 undefined 反复出现的问题。
const contentHash = (p) =>
  crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 12);
const shimHash = contentHash(path.join(www, 'omnibox-shim.global.js'));
const diagHash = contentHash(path.join(www, 'diagnostics-panel.global.js'));
const appHash = contentHash(path.join(www, 'app.js'));
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const anchor = '    <!-- 不带 defer：保持原内联脚本的同步执行语义';
if (!html.includes(anchor)) fail('index.html 未找到 app.js 前的注释锚点，拒绝盲目注入');
// 注入顺序：shim → 诊断面板 → app.js。诊断面板依赖 window.omnibox 已安装。
const inject = (file, hash) => {
  const re = new RegExp(file.replace(/\./g, '\\.') + '(?:\\?v=[0-9a-f]+)?', 'g');
  if (re.test(html)) html = html.replace(re, `${file}?v=${hash}`);
  else html = html.replace(anchor, `    <script src="${file}?v=${hash}"></script>\n` + anchor);
};
inject('omnibox-shim.global.js', shimHash);
inject('diagnostics-panel.global.js', diagHash);
// app.js / 其他本地脚本统一加哈希（liquid-start.js / engine.js 一并处理）
html = html.replace(/src="app\.js(?:\?v=[0-9a-f]+)?"/g, `src="app.js?v=${appHash}"`);
for (const f of ['liquid-start.js', 'electron/omni/engine.js']) {
  const h = contentHash(path.join(www, f));
  html = html.replace(
    new RegExp(`src="${f.replace('/', '\\/')}(?:\\?v=[0-9a-f]+)?"`, 'g'),
    `src="${f}?v=${h}"`,
  );
}
// S4：只读镜像资源在 app.js 之后加载；校验模块必须先于面板脚本。
const tailInject = (file, hash) => {
  const re = new RegExp(file.replace(/\./g, '\\.') + '(?:\\?v=[0-9a-f]+)?', 'g');
  if (re.test(html)) html = html.replace(re, `${file}?v=${hash}`);
  else html = html.replace('</body>', `  <script src="${file}?v=${hash}"></script>\n</body>`);
};
tailInject('readonly-snapshot.global.js', contentHash(path.join(www, 'readonly-snapshot.global.js')));
tailInject('readonly-panel.global.js', contentHash(path.join(www, 'readonly-panel.global.js')));
const roCssHash = contentHash(path.join(www, 'readonly-panel.css'));
if (!html.includes('readonly-panel.css')) {
  html = html.replace(
    '</head>',
    `  <link rel="stylesheet" href="readonly-panel.css?v=${roCssHash}">\n</head>`,
  );
} else {
  html = html.replace(
    /readonly-panel\.css(?:\?v=[0-9a-f]+)?/g,
    `readonly-panel.css?v=${roCssHash}`,
  );
}
const snapHash = contentHash(snapshotFile);
html = html.replace(
  /readonly-snapshot\.json(?:\?v=[0-9a-f]+)?/g,
  `readonly-snapshot.json?v=${snapHash}`,
);

// 标注诊断版（title 附加，不影响逻辑）
if (!html.includes('· Android 诊断版')) {
  html = html.replace('· Android 阶段1', '· Android 诊断版');
  html = html.replace(
    '<title>迷你浏览器 · Mini Browser</title>',
    '<title>迷你浏览器 · Mini Browser · Android 诊断版</title>',
  );
}
fs.writeFileSync(path.join(www, 'index.html'), html, 'utf8');
console.log('[integrate] 生成 www/index.html（注入 shim，app.js 零改动）');

// 5) 校验：shim 必须在 app.js 之前，且两者都要存在
const out = fs.readFileSync(path.join(www, 'index.html'), 'utf8');
const pShim = out.indexOf('omnibox-shim.global.js');
const pDiag = out.indexOf('diagnostics-panel.global.js');
const pApp = out.indexOf('src="app.js');
const pRoCore = out.indexOf('readonly-snapshot.global.js');
const pRoPanel = out.indexOf('readonly-panel.global.js');
if (
  pShim < 0 || pDiag < 0 || pApp < 0 || pRoCore < 0 || pRoPanel < 0 ||
  pShim > pDiag || pDiag > pApp || pApp > pRoCore || pRoCore > pRoPanel
) {
  fail('脚本顺序错误：必须是 shim < 诊断面板 < app.js < 只读校验 < 只读面板');
}
if (
  !/omnibox-shim\.global\.js\?v=[0-9a-f]{12}/.test(out) ||
  !/diagnostics-panel\.global\.js\?v=[0-9a-f]{12}/.test(out) ||
  !/app\.js\?v=[0-9a-f]{12}/.test(out)
) {
  fail('脚本缓存失效哈希未注入');
}
for (const f of [
  'app.js',
  'app.css',
  'liquid-start.js',
  path.join('electron', 'omni', 'engine.js'),
  'omnibox-shim.global.js',
  'diagnostics-panel.global.js',
  'readonly-snapshot.global.js',
  'readonly-panel.global.js',
  'readonly-panel.css',
  'readonly-snapshot.json',
  path.join('native', 'content_probe.js'),
]) {
  if (!fs.existsSync(path.join(www, f))) fail('接入后缺少 ' + f);
}
console.log(
  '[integrate] 接入完成，脚本顺序校验通过（shim@' +
    pShim +
    ' < diag@' +
    pDiag +
    ' < app.js@' +
    pApp +
    '）',
);
