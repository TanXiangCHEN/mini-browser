// 0.1.8 线程回归：Capacitor 插件方法一律主线程执行，防止 WebView 线程违规再次杀进程。
// 真机堆栈：A WebView method was called on thread 'CapacitorPlugins'
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(
  resolve(
    here,
    '../android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0/MiniBrowserPlugin.java',
  ),
  'utf8',
);

// 抓取 @PluginMethod 之后的方法名与大括号配对的方法体
function methods() {
  const out = [];
  const re = /@PluginMethod\s+public void (\w+)\s*\(PluginCall call\)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    out.push({ name: m[1], body: src.slice(re.lastIndex, i - 1) });
  }
  return out;
}

const all = methods();
const byName = Object.fromEntries(all.map((m) => [m.name, m.body]));

test('插件方法齐全（27 个 @PluginMethod）', () => {
  assert.ok(all.length >= 27, `实际 ${all.length} 个`);
  for (const name of [
    'getTabs',
    'createTab',
    'navigate',
    'goBack',
    'goForward',
    'reload',
    'getDiagnostics',
    'probeUrl',
    'getSettings',
    'setSettings',
    'getMediaCandidates',
    'saveMedia',
    'listSavedMedia',
    'downloadControl',
  ]) {
    assert.ok(byName[name], `缺少 ${name}`);
  }
});

test('除特例外，每个插件方法体都以 onMain 调度开始', () => {
  const exempt = new Set(['probeUrl', 'grabberResetDir']);
  for (const { name, body } of all) {
    if (exempt.has(name)) continue;
    const first = body
      .replace(/\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim();
    assert.match(first, /^onMain\(/, `${name} 未以 onMain 开始：${first.slice(0, 80)}`);
  }
});

test('主线程方法内不再直接调用 call.resolve/call.reject', () => {
  const exempt = new Set(['probeUrl', 'grabberResetDir']);
  for (const { name, body } of all) {
    if (exempt.has(name)) continue;
    assert.ok(!/call\.(resolve|reject)\s*\(/.test(body), `${name} 仍在非主线程直接 resolve/reject`);
  }
});

test('getDiagnostics 的 WebView 读取确实位于 onMain 内', () => {
  const body = byName.getDiagnostics.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const onMainAt = body.indexOf('onMain(');
  const webViewAt = body.indexOf('diagnosticsJson()');
  assert.ok(onMainAt >= 0 && webViewAt > onMainAt, 'diagnosticsJson 未被主线程包装');
});

test('probeUrl 仍在后台线程做网络、只在 resolve 时切回主线程', () => {
  assert.match(byName.probeUrl, /new Thread\(/);
  assert.match(byName.probeUrl, /getActivity\(\)\.runOnUiThread\(\(\) -> call\.resolve\(out\)\)/);
});

test('load() 仍在主线程构造期同步布局，且不被 onMain 包裹', () => {
  const load = src.slice(src.indexOf('public void load()'), src.indexOf('private boolean ready('));
  assert.match(load, /getBridge\(\)\.getWebView\(\)/);
  assert.ok(!load.includes('onMain('), 'load 不应再投递（Bridge 构造期即主线程）');
});
