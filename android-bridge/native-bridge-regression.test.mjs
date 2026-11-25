/**
 * 真机根因回归测试（2026-11-22）：
 * 真机诊断报告显示 bridgeReady:false / methodCount:0 / pending:6 / BRIDGE_UNAVAILABLE。
 * 根因：Capacitor 7 只注入底层 window.Capacitor（nativePromise/addListener），
 * 插件代理 window.Capacitor.Plugins.MiniBrowser 必须由 JS 端 registerPlugin() 创建，
 * 而我们的前端从未引入 @capacitor/core、从未调用 registerPlugin。
 *
 * 本测试锁定：只有底层 API、没有标准代理时，shim 仍可自动构造等价代理完成导航、
 * 事件订阅与诊断调用；且代理挂载回 Plugins.MiniBrowser 供诊断面板复用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFacade, NATIVE_PLUGIN_METHODS } from './omnibox-shim.mjs';

/** 模拟 Capacitor 7 native-bridge.js 真正注入的底层 Cap 对象（没有 Plugins.MiniBrowser）。 */
function makeRealCapacitorShape() {
  const calls = [];
  const listeners = new Map();
  const cap = {
    nativePromise: (plugin, method, args) => {
      calls.push([plugin, method, args]);
      return Promise.resolve({ ok: true, plugin, method });
    },
    nativeCallback: (plugin, method, args, cb) => {
      calls.push([plugin, method, args]);
      if (typeof cb === 'function') cb({ ok: true });
      return 42;
    },
    addListener: (plugin, event, cb) => {
      calls.push([plugin, 'addListener', { eventName: event }]);
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(cb);
      return { remove() {} };
    },
    removeListener: () => {},
  };
  return {
    cap,
    calls,
    listeners,
    emit: (event, data) => (listeners.get(event) || []).forEach((cb) => cb(data)),
  };
}

test('真机形状：无 Plugins.MiniBrowser 时，底层 nativePromise 自动构造代理，126 方法齐全', async () => {
  const original = globalThis.window;
  const { cap, calls } = makeRealCapacitorShape();
  globalThis.window = { Capacitor: cap };
  // 前置条件：真机初始状态没有任何标准代理。
  assert.equal(cap.Plugins?.MiniBrowser, undefined, '前置条件：标准插件代理确实不存在');

  const { facade } = createFacade();
  const r = await facade.ensure('t1', 'https://www.baidu.com');
  assert.equal(r.ok, true);
  const createTabCall = calls.find((c) => c[1] === 'createTab');
  assert.deepEqual(createTabCall, [
    'MiniBrowser',
    'createTab',
    { id: 't1', url: 'https://www.baidu.com', activate: true },
  ]);

  const diag = facade.__diag();
  assert.equal(diag.bridgeReady, true, '底层代理必须让 bridgeReady 变 true');
  assert.equal(diag.bridgeSource, 'nativePromise');
  assert.equal(diag.capNativePromise, true);
  assert.ok(
    diag.methodCount >= NATIVE_PLUGIN_METHODS.length,
    '所有原生方法都应挂到代理上（另含 addListener/removeListener）',
  );
  for (const m of NATIVE_PLUGIN_METHODS) {
    assert.equal(typeof cap.Plugins.MiniBrowser[m], 'function', `代理应包含原生方法 ${m}`);
  }
  assert.equal(diag.pending, 0, '调用不应卡在 pending 队列');

  if (original === undefined) delete globalThis.window;
  else globalThis.window = original;
});

test('真机形状：代理挂载回 Plugins.MiniBrowser，诊断面板可直接读取', async () => {
  const original = globalThis.window;
  const { cap } = makeRealCapacitorShape();
  globalThis.window = { Capacitor: cap };

  const { facade } = createFacade();
  await facade.navigate('t1', 'https://www.baidu.com');
  assert.ok(cap.Plugins?.MiniBrowser, '标准位置应被挂载上代理');
  assert.equal(typeof cap.Plugins.MiniBrowser.getDiagnostics, 'function');
  assert.equal(typeof cap.Plugins.MiniBrowser.probeUrl, 'function');
  // 诊断面板 bridge() 读的就是这个位置，且调用走底层 nativePromise。
  const d = await cap.Plugins.MiniBrowser.getDiagnostics({});
  assert.equal(d.plugin, 'MiniBrowser');

  if (original === undefined) delete globalThis.window;
  else globalThis.window = original;
});

test('真机形状：事件订阅走 cap.addListener(plugin,event,cb) 三参签名并转发到 app.js', async () => {
  const original = globalThis.window;
  const { cap, listeners, emit } = makeRealCapacitorShape();
  globalThis.window = { Capacitor: cap };

  const { facade } = createFacade();
  let got = null;
  facade.onFail((p) => {
    got = p;
  });
  await facade.ensure('t1', 'https://www.baidu.com');
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(listeners.has('fail'), 'fail 事件应通过底层 addListener 订阅');
  emit('fail', {
    tabId: 't1',
    code: -1,
    desc: 'ERROR_IO',
    url: 'https://www.baidu.com',
    explain: '底层真实错误',
  });
  assert.ok(got, 'app.js 回调必须收到事件');
  assert.equal(got.explain.title, '页面加载失败');
  assert.match(got.explain.detail, /底层真实错误/);

  if (original === undefined) delete globalThis.window;
  else globalThis.window = original;
});

test('真机形状：Cap 晚于 install 注入时，排队调用在底层代理出现后重放', async () => {
  const original = globalThis.window;
  const { cap, calls } = makeRealCapacitorShape();
  globalThis.window = {}; // install 时 Cap 还不存在

  const { facade } = createFacade();
  const p1 = facade.ensure('t2', 'https://example.com');
  const p2 = facade.navigate('t2', 'https://example.com');

  globalThis.window.Capacitor = cap;
  facade.__flushBridge();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  // 事件订阅也会走 cap.addListener，只筛出真实方法调用校验顺序。
  const methodCalls = calls
    .filter((c) => c[1] === 'createTab' || c[1] === 'navigate')
    .map((c) => c[1]);
  assert.deepEqual(methodCalls, ['createTab', 'navigate']);
  assert.equal(facade.__diag().pending, 0);

  if (original === undefined) delete globalThis.window;
  else globalThis.window = original;
});
