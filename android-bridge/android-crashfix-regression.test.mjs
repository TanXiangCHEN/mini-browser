// 启动期稳定性回归：锁定三类关键不变量（0.1.4 二次注册闪退 / 0.1.5 崩溃取证 /
// 0.1.6 白屏时机）。本测试读取真实 Java 源码，防止未来改动重新引入同类问题。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const javaDir = path.join(
  root,
  'android-stage0',
  'MiniBrowser-Android',
  'android',
  'app',
  'src',
  'main',
  'java',
  'app',
  'minibrowser',
  'stage0',
);
const main = fs.readFileSync(path.join(javaDir, 'MainActivity.java'), 'utf8');
const plugin = fs.readFileSync(path.join(javaDir, 'MiniBrowserPlugin.java'), 'utf8');
const guard = fs.readFileSync(path.join(javaDir, 'CrashGuard.java'), 'utf8');

// 去掉注释后再断言，避免注释里提到旧代码造成误判。
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const mainCode = strip(main);
const pluginCode = strip(plugin);

test('MainActivity.onCreate 只有一次 registerPlugin（super 前），无二次显式注册', () => {
  const calls = mainCode.match(/registerPlugin\s*\(/g) || [];
  assert.equal(calls.length, 1, 'onCreate 路径只应调用一次 registerPlugin');
  // 确认没有 bridge.registerPlugin（0.1.4 的闪退源）
  assert.doesNotMatch(mainCode, /bridge\s*\.\s*registerPlugin\s*\(/);
});

test('onCreate 最开头安装 CrashGuard，晚于任何注册都不允许', () => {
  const installPos = mainCode.indexOf('CrashGuard.install(');
  const regPos = mainCode.indexOf('registerPlugin(');
  const superPos = mainCode.indexOf('super.onCreate(');
  assert.ok(installPos >= 0, '必须安装崩溃捕获');
  assert.ok(installPos < regPos && regPos < superPos, 'CrashGuard.install 必须最先执行');
});

test('installBrowser 接收外部传入 WebView、有空指针防护且不 clearCache', () => {
  assert.match(
    mainCode,
    /installBrowser\(\s*WebView\s+trustedUi\s*,/,
    'WebView 由 Plugin 传入，不读 MainActivity.bridge',
  );
  assert.match(mainCode, /trustedUi\s*==\s*null\s*\)\s*return\s+null/, 'WebView 为空时直接返回');
  assert.doesNotMatch(mainCode, /clearCache\s*\(/, '不得在加载期清缓存（0.1.5 白屏根因）');
});

test('CrashGuard 把堆栈写文件 + SharedPreferences 并保留原始 handler', () => {
  assert.match(guard, /getExternalFilesDir/, '写外部文件供用户取回');
  assert.match(guard, /getSharedPreferences/, '写 SharedPreferences 供诊断读取');
  assert.match(guard, /prev\.uncaughtException/, '保留系统默认崩溃行为');
  assert.match(guard, /catch\s*\(\s*Throwable/, '取证失败不掩盖原始崩溃');
});

test('诊断接口返回 lastCrash，且 load() 在 loadWebView 前用 getBridge().getWebView() 同步安装布局', () => {
  assert.match(pluginCode, /out\.put\(\s*"lastCrash"/, '诊断接口返回上次崩溃');
  const loadBody = pluginCode.match(/public void load\(\)\s*\{([\s\S]*?)\n {4}\}/);
  assert.ok(loadBody, '应能定位 load()');
  assert.match(loadBody[1], /getBridge\(\)\.getWebView\(\)/, 'load 用 Plugin 自己注入的 WebView');
  assert.match(
    loadBody[1],
    /installBrowser\s*\(/,
    'load 必须同步安装分栏布局（此时 WebView 尚未 loadUrl，搬移安全）',
  );
  assert.doesNotMatch(
    loadBody[1],
    /postBrowseInstall|main\.post|\.post\s*\(/,
    '不得异步推迟安装（0.1.4 白屏根因）',
  );
});
