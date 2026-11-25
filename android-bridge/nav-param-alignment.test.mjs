import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFacade, NAV_PARAM_CONTRACT } from './omnibox-shim.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));

/**
 * 模拟 Capacitor PluginCall 的 getter 语义：只认「对象」的命名 key，
 * 传数组时按 key 取值一律落空 —— 这正是旧 shim 下发数组的失败现场。
 */
function javaGetString(obj, key, fallback = '') {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && key in obj
    ? String(obj[key])
    : fallback;
}
function javaGetBoolean(obj, key, fallback = false) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && key in obj
    ? Boolean(obj[key])
    : fallback;
}

/** 建一个记录所有原生调用的桥替身。 */
function bridgeRecorder(extra = {}) {
  const calls = [];
  const bridge = {};
  for (const spec of Object.values(NAV_PARAM_CONTRACT)) {
    if (spec.synthesized) continue;
    bridge[spec.native] = (payload) => {
      calls.push({ method: spec.native, payload });
      return Promise.resolve({ ok: true });
    };
  }
  Object.assign(bridge, extra);
  return { bridge, calls };
}

test('契约表覆盖 8 个导航通道，且每个都有 native 方法与适配器', () => {
  const keys = Object.keys(NAV_PARAM_CONTRACT);
  assert.deepEqual(keys.sort(), [
    'activate',
    'back',
    'close',
    'ensure',
    'forward',
    'navigate',
    'reload',
    'state',
  ]);
  for (const [channel, spec] of Object.entries(NAV_PARAM_CONTRACT)) {
    assert.equal(typeof spec.native, 'string', `${channel}.native 缺失`);
    assert.equal(typeof spec.adapt, 'function', `${channel}.adapt 缺失`);
    assert.ok(Array.isArray(spec.toGetter), `${channel}.toGetter 缺失`);
  }
});

test('所有导航通道下发的都是命名对象，不是数组（防旧 bug 回归）', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.ensure('tab-1-a3f2', 'https://example.com', { incognito: true });
  await facade.activate('tab-1-a3f2', { x: 0, y: 0 });
  await facade.navigate('tab-1-a3f2', 'https://example.org');
  await facade.back('tab-1-a3f2');
  await facade.forward('tab-1-a3f2');
  await facade.reload('tab-1-a3f2');
  await facade.close('tab-1-a3f2');
  assert.equal(calls.length, 7);
  for (const c of calls) {
    assert.equal(Array.isArray(c.payload), false, `${c.method} 下发了数组`);
    assert.equal(typeof c.payload, 'object', `${c.method} 下发了非对象`);
  }
});

test('ensure → createTab：Java 能按 url/activate 读到正确值', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.ensure('tab-1-a3f2', 'https://example.com', { incognito: true });
  const p = calls[0].payload;
  assert.equal(javaGetString(p, 'url'), 'https://example.com');
  assert.equal(javaGetBoolean(p, 'activate', false), true);
  // id 必须透传：否则后续 activate/close 用 app.js 的 id 到 Java 必然 UNKNOWN_TAB
  assert.equal(javaGetString(p, 'id'), 'tab-1-a3f2');
  // incognito 阶段0不支持：不得下发，避免 Java 误判
  assert.equal('incognito' in p, false);
  assert.deepEqual(Object.keys(p).sort(), ['activate', 'id', 'url']);
});

test('activate → switchTab：读 id；null（回起始页）下发空 id', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.activate('tab-1-a3f2', { x: 0, y: 0, width: 800, height: 600 });
  assert.equal(javaGetString(calls[0].payload, 'id'), 'tab-1-a3f2');
  assert.equal('bounds' in calls[0].payload, false, 'bounds 不应下发（原生自管布局）');
  await facade.activate(null, { x: 0, y: 0 });
  assert.equal(javaGetString(calls[1].payload, 'id'), '', '回起始页应下发空 id');
});

test('navigate → navigate：只下发 url，tab.id 不透传（单 WebView 作用于活动标签）', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.navigate('tab-1-a3f2', 'https://example.org', { incognito: false });
  assert.equal(javaGetString(calls[0].payload, 'url'), 'https://example.org');
  assert.equal('tabId' in calls[0].payload, false);
  assert.deepEqual(Object.keys(calls[0].payload), ['url']);
});

test('back/forward/reload → 无参方法，下发空对象', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.back('tab-1-a3f2');
  await facade.forward('tab-1-a3f2');
  await facade.reload('tab-1-a3f2');
  assert.deepEqual(
    calls.map((c) => c.method),
    ['goBack', 'goForward', 'reload'],
  );
  for (const c of calls) assert.deepEqual(c.payload, {});
});

test('close → closeTab：Java 按 id 读取', async () => {
  const { bridge, calls } = bridgeRecorder();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.close('tab-1-a3f2');
  assert.equal(javaGetString(calls[0].payload, 'id'), 'tab-1-a3f2');
});

test('state → Electron nav:state 形状：桥未就绪也返回 canGoBack/canGoForward', async () => {
  const { facade } = createFacade(); // 无桥
  const r = await facade.state('tab-1-a3f2');
  assert.deepEqual(r, { canGoBack: false, canGoForward: false, loading: false, url: '' });
  assert.equal('canGoBack' in r, true, '缺 canGoBack 会让 app.js:1725 把后退按钮永久禁用');
  assert.equal('ok' in r, false, '不得返回 {ok:false} 形状');
});

test('state：插件实现 navState 时透传结果并补齐缺失字段', async () => {
  const { bridge, calls } = bridgeRecorder({
    navState: (payload) => {
      calls.push({ method: 'navState', payload });
      return Promise.resolve({ canGoBack: true, url: 'https://x.test' });
    },
  });
  const { facade } = createFacade({ capacitorBridge: bridge });
  const r = await facade.state('tab-1-a3f2');
  assert.equal(r.canGoBack, true);
  assert.equal(r.canGoForward, false, '缺失字段由 fallback 补齐');
  assert.equal(r.loading, false);
  assert.equal(r.url, 'https://x.test');
  assert.equal(javaGetString(calls[0].payload, 'id'), 'tab-1-a3f2');
});

test('契约表 toGetter 与 Java 源码 getter 一一对应（静态对齐验证）', () => {
  const javaPath = path.join(
    dir,
    '..',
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
    'MiniBrowserPlugin.java',
  );
  if (!fs.existsSync(javaPath)) return; // 源码未就位时跳过，不误报
  const src = fs.readFileSync(javaPath, 'utf8');
  for (const [channel, spec] of Object.entries(NAV_PARAM_CONTRACT)) {
    // 定位 Java 方法体（含阶段1新增的 navState）
    const m = new RegExp(
      `void\\s+${spec.native}\\s*\\(PluginCall call\\)\\s*\\{([\\s\\S]*?)\\n    \\}`,
    ).exec(src);
    assert.ok(m, `${channel}: Java 方法 ${spec.native} 未找到`);
    const body = m[1];
    for (const key of spec.toGetter) {
      const read =
        body.includes(`getString("${key}"`) || new RegExp(`bool\\(\\w+,\\s*"${key}"`).test(body);
      assert.ok(read, `${channel}: Java ${spec.native} 未读取 key "${key}"`);
    }
  }
  // 幂等外部 id：Java createTab 必须调用三参重载（TabStore 幂等复用）
  assert.ok(
    /controller\.createTab\([\s\S]*?\w+\.getString\("id"/.test(src),
    'Java createTab 未透传 id 给 TabStore（会导致 activate/close UNKNOWN_TAB）',
  );
});
