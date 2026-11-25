/**
 * Native 插件注册根因回归测试（2026-11-22）。
 * 真机报告 0.1.3：bridgeReady:true（JS 代理有）但 native 报
 *   "unable to find plugin : MiniBrowser"（native plugins map 无该插件）。
 * 根因：旧版 MiniBrowserPlugin.load() 在 Capacitor Bridge 构造期（registerAllPlugins
 * 内部）同步调用 installBrowser()，而 MainActivity.bridge 此时尚未赋值 → NPE →
 * PluginHandle.load() 抛 PluginLoadException → 被 registerPlugin 静默吞掉 → 插件
 * 从未进入 native plugins map。
 * 本测试锁定修复模式，防止回退到构造期同步安装。
 *
 * 0.1.4 追加的「super 后显式 bridge.registerPlugin 兜底」在真机上导致启动闪退
 * （两个插件实例竞争 setContentView）。0.1.5 已移除该兜底。
 * 0.1.6 进一步修复白屏：安装布局的正确时机是 load()（在 loadWebView 之前），
 * 用 getBridge().getWebView() 绕开尚未赋值的 MainActivity.bridge，且不再 clearCache。
 * 见 android-crashfix-regression.test.mjs。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(
  ROOT,
  'android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0/MiniBrowserPlugin.java',
);
const ACTIVITY = path.join(
  ROOT,
  'android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0/MainActivity.java',
);
const plugin = readFileSync(PLUGIN, 'utf8');
const activity = readFileSync(ACTIVITY, 'utf8');

test('MiniBrowserPlugin.load() 用 getBridge().getWebView() 同步安装（0.1.6 白屏修复）', () => {
  const loadBody = plugin.match(/public void load\(\)\s*\{([\s\S]*?)\n {4}\}/);
  assert.ok(loadBody, '应能定位 load() 方法体');
  // 正确时机：registerAllPlugins() 在 loadWebView() 之前，此刻 getBridge().getWebView()
  // 已就绪且 WebView 尚未 loadUrl，同步搬移布局不会白屏。0.1.3 NPE 是因为绕道
  // MainActivity.bridge（未赋值），改用 getBridge() 后不再有该问题。
  assert.match(
    loadBody[1],
    /getBridge\(\)\.getWebView\(\)/,
    '必须用 Plugin 已注入的 Bridge 取 WebView，不得依赖 MainActivity.bridge',
  );
  assert.match(
    loadBody[1],
    /installBrowser\s*\(/,
    'load() 应同步安装分栏布局，不能推迟到 loadUrl 之后',
  );
  assert.doesNotMatch(
    loadBody[1],
    /getActivity\(\)\.runOnUiThread/,
    '不得用 runOnUiThread 推迟安装',
  );
});

test('插件方法经 ready() 懒加载兜底，确保 controller 就绪', () => {
  const readyBody = plugin.match(/private boolean ready\(PluginCall call\)\s*\{([\s\S]*?)\n {4}\}/);
  assert.ok(readyBody, '应能定位 ready() 方法体');
  assert.match(readyBody[1], /installBrowser\s*\(/, 'ready() 应含懒加载 installBrowser 兜底');
  assert.match(readyBody[1], /controller != null/, 'ready() 已完成时直接返回 true');
});

test('MainActivity 只保留标准注册路径，无二次 bridge.registerPlugin（0.1.5 闪退修复）', () => {
  const onCreate = activity.match(
    /public void onCreate\(Bundle savedInstanceState\)\s*\{([\s\S]*?)\n {4}\}/,
  );
  assert.ok(onCreate, '应能定位 onCreate()');
  const body = onCreate[1];
  const superPos = body.indexOf('super.onCreate');
  assert.ok(superPos >= 0, 'onCreate 应调用 super.onCreate');
  assert.doesNotMatch(
    body,
    /bridge\s*\.\s*registerPlugin\s*\(/,
    'super 后的二次显式注册会产生两个插件实例竞争 setContentView，导致启动闪退（0.1.4 教训）',
  );
  assert.match(
    body,
    /registerPlugin\s*\(\s*MiniBrowserPlugin\.class\s*\)/,
    'super 前的标准 Builder 注册必须保留',
  );
});

test('installBrowser 幂等，避免重复 setContentView 丢失标签状态', () => {
  const m = activity.match(
    /BrowserController installBrowser\(\s*WebView trustedUi\s*,\s*BrowserController\.EventListener listener\s*\)\s*\{([\s\S]*?)\n {4}\}/,
  );
  assert.ok(m, '应能定位 installBrowser(WebView, listener)');
  assert.match(m[1], /browserController != null/, 'installBrowser 应幂等复用已有 controller');
  assert.doesNotMatch(m[1], /clearCache\s*\(/, '不得在加载期 clearCache');
});
