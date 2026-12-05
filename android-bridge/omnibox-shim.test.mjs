import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createFacade,
  REQUIRED_CHANNELS,
  EVENT_CHANNELS,
  NATIVE_EVENT_MAP,
  installMobileFetchGuard,
  install,
  migrateDefaultEngine,
  MOBILE_BUILD,
} from './omnibox-shim.mjs';

test('REQUIRED_CHANNELS 数量与实测真相源一致（121）', () => {
  assert.equal(REQUIRED_CHANNELS.length, 121);
});

test('门面覆盖全部 121 通道，无一遗漏', () => {
  const { facade } = createFacade();
  const missing = REQUIRED_CHANNELS.filter((c) => !(c in facade));
  assert.deepEqual(missing, []);
});

test('isElectron 是布尔属性 true（app.js:160 存在性判定）', () => {
  const { facade } = createFacade();
  assert.equal(facade.isElectron, true);
  assert.equal(typeof facade.isElectron, 'boolean');
});

test('事件通道可注册订阅并被 emit 触发', () => {
  const { facade, emit } = createFacade();
  let got = null;
  facade.onTitle((p) => {
    got = p;
  });
  const n = emit('onTitle', { tabId: 't1', title: '示例' });
  assert.equal(n, 1);
  assert.deepEqual(got, { tabId: 't1', title: '示例' });
});

test('原生导航事件映射齐全（title/urlChanged/loading/fail）', () => {
  assert.equal(NATIVE_EVENT_MAP.title, 'onTitle');
  assert.equal(NATIVE_EVENT_MAP.urlChanged, 'onUrl');
  assert.equal(NATIVE_EVENT_MAP.loading, 'onLoading');
  assert.equal(NATIVE_EVENT_MAP.fail, 'onFail');
});

test('Capacitor addListener 收到的原生事件转发到 app.js 订阅通道', async () => {
  const handlers = new Map();
  const bridge = {
    addListener: (name, handler) => {
      handlers.set(name, handler);
      return Promise.resolve({ remove: () => {} });
    },
  };
  const { facade } = createFacade({ capacitorBridge: bridge });
  let got = null;
  facade.onLoading((p) => {
    got = p;
  });
  assert.ok(handlers.has('loading'));
  handlers.get('loading')({ tabId: 't1', loading: true, url: 'https://example.com' });
  assert.deepEqual(got, { tabId: 't1', loading: true, url: 'https://example.com' });
});

test('事件订阅返回退订函数，退订后不再触发', () => {
  const { facade, emit } = createFacade();
  let count = 0;
  const off = facade.onFail(() => {
    count++;
  });
  emit('onFail', {});
  off();
  emit('onFail', {});
  assert.equal(count, 1);
});

test('原生桥接映射：ensure→createTab、back→goBack、navigate→navigate', async () => {
  const calls = [];
  const bridge = {
    createTab: (a) => Promise.resolve(a),
    switchTab: (a) => Promise.resolve(a),
    navigate: (a) => Promise.resolve(a),
    goBack: (a) => Promise.resolve(a),
    goForward: (a) => Promise.resolve(a),
    reload: (a) => Promise.resolve(a),
    closeTab: (a) => Promise.resolve(a),
    getTabs: (a) => Promise.resolve(a),
  };
  const { facade } = createFacade({
    capacitorBridge: bridge,
    onNativeCall: (m, a) => calls.push({ m, a }),
  });
  await facade.ensure('t1', 'https://example.com');
  await facade.back('t1');
  await facade.navigate('t1', 'https://example.org');
  assert.deepEqual(
    calls.map((c) => c.m),
    ['createTab', 'goBack', 'navigate'],
  );
});

test('桥未就绪时原生调用返回已解析 Promise，不抛异常', async () => {
  const { facade } = createFacade();
  const r = await facade.navigate('t1', 'https://example.com');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'BRIDGE_UNAVAILABLE');
});

test('查询通道返回已解析默认值，且不是共享引用', async () => {
  const { facade } = createFacade();
  const a = await facade.roundtableState();
  const b = await facade.roundtableState();
  assert.equal(a.enabled, false);
  a.groups.push('x');
  assert.equal(b.groups.length, 0);
});

test('setLayout 是同步空实现，返回 undefined', () => {
  const { facade } = createFacade();
  assert.equal(facade.setLayout({ x: 0, y: 0 }), undefined);
});

test('手机端检索引擎请求立即失败，其他 fetch 原样透传', async () => {
  // 在 Node 里模拟 window.fetch；guard 只拦 /api/query 与 /api/visit。
  const originalWindow = globalThis.window;
  const calls = [];
  const nativeFetch = (u) => {
    calls.push(u);
    return Promise.resolve({ ok: true, url: u });
  };
  globalThis.window = { fetch: nativeFetch };
  try {
    assert.equal(installMobileFetchGuard(), true);
    assert.equal(installMobileFetchGuard(), true, '重复安装应幂等');
    await assert.rejects(() => window.fetch('/api/query'), /MOBILE_ENGINE_UNAVAILABLE/);
    await assert.rejects(
      () => window.fetch('http://localhost:4321/api/visit'),
      /MOBILE_ENGINE_UNAVAILABLE/,
    );
    const ok = await window.fetch('https://example.com/page');
    assert.equal(ok.ok, true);
    assert.deepEqual(calls, ['https://example.com/page'], '非引擎请求必须透传原生 fetch');
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test('媒体动作通道桥未就绪时返回 BRIDGE_UNAVAILABLE 而不抛异常', async () => {
  // downloadControl 已桥接到原生（媒体拷贝）；无桥时 callBridge 返回 BRIDGE_UNAVAILABLE。
  const { facade } = createFacade();
  const r = await facade.downloadControl({ action: 'pause' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'BRIDGE_UNAVAILABLE');
});

// ---- 真机"任何网页都打不开"根因回归：Capacitor 桥晚于 shim 注入 ----

test('桥延迟注入时，导航指令被排队并在桥到位后按序重放', async () => {
  const originalWindow = globalThis.window;
  const calls = [];
  const bridge = {
    createTab: (a) => {
      calls.push(['createTab', a]);
      return Promise.resolve({ ok: true });
    },
    switchTab: (a) => {
      calls.push(['switchTab', a]);
      return Promise.resolve({ ok: true });
    },
    navigate: (a) => {
      calls.push(['navigate', a]);
      return Promise.resolve({ ok: true });
    },
    addListener: () => Promise.resolve({ remove() {} }),
  };
  // 模拟真机：install 时 window 存在但 Capacitor 还没注入。
  globalThis.window = {};
  const { facade } = createFacade();

  // 此刻发出 app.js 的三连导航，全部应排队而非丢弃。
  const p1 = facade.ensure('t1', 'https://example.com');
  const p2 = facade.activate('t1');
  const p3 = facade.navigate('t1', 'https://example.com');

  // 稍后 Capacitor 桥注入到 window。
  globalThis.window.Capacitor = { Plugins: { MiniBrowser: bridge } };
  facade.__flushBridge();

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['createTab', 'switchTab', 'navigate'],
  );
  assert.equal(calls[0][1].url, 'https://example.com');

  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('看门狗阈值已提高到 25s，避免把 bilibili 等重站慢加载误判为失败', () => {
  // 真机截图「错误码 -1」是旧 12s 看门狗误报：重站首屏常需 12~20s。
  const src = readFileSync(new URL('./omnibox-shim.mjs', import.meta.url), 'utf8');
  assert.match(src, /NAV_WATCHDOG_MS\s*=\s*25000/);
  assert.match(src, /facade\.state\(navWatchTabId\)/, '超时后必须查原生真实状态再决定是否报错');
});

test('失败事件 explain 统一归一化为 {title,detail}，不再出现 undefined 文案', () => {
  // app.js showFallback 读 explain.title / explain.detail。
  // 旧版原生与看门狗都发字符串 → 界面显示「undefined（错误码 -1）」。
  const { facade, emit } = createFacade();
  let got = null;
  facade.onFail((p) => {
    got = p;
  });

  emit('onFail', {
    tabId: 't1',
    code: -1,
    desc: 'ERROR_IO',
    url: 'https://x',
    explain: '一段字符串说明',
  });
  assert.equal(got.explain.title, '页面加载失败');
  assert.match(got.explain.detail, /一段字符串说明/);
  assert.match(got.explain.detail, /网络|重试/, '字符串 explain 必须补充对应错误码的中文归因');

  emit('onFail', {
    tabId: 't1',
    code: -11,
    desc: 'SSL',
    url: 'https://x',
    explain: { title: '证书失败', detail: '证书无效' },
  });
  assert.equal(got.explain.title, '证书失败', '已是对象形状时标题不被覆盖');
  assert.match(got.explain.detail, /证书无效/);
  assert.match(
    got.explain.detail,
    new RegExp(`构建 ${MOBILE_BUILD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    '失败文案带可见构建号，便于截图确认版本',
  );
});

test('桥延迟注入时，原生事件订阅在桥到位后自动补挂并生效', async () => {
  const originalWindow = globalThis.window;
  const handlers = new Map();
  const bridge = {
    addListener: (name, handler) => {
      handlers.set(name, handler);
      return Promise.resolve({ remove() {} });
    },
  };
  globalThis.window = {};
  const { facade } = createFacade();
  let gotLoading = null;
  facade.onLoading((p) => {
    gotLoading = p;
  });

  // 桥到位 + 探测
  globalThis.window.Capacitor = { Plugins: { MiniBrowser: bridge } };
  facade.__flushBridge();
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(handlers.has('loading'), '桥到位后必须补挂 loading 事件');
  handlers.get('loading')({ tabId: 't1', loading: false, url: 'https://example.com' });
  assert.deepEqual(gotLoading, { tabId: 't1', loading: false, url: 'https://example.com' });

  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('openExternal 通道把网址下发给原生系统浏览器', async () => {
  const calls = [];
  const bridge = {
    openExternal: (p) => {
      calls.push(p);
      return Promise.resolve({ ok: true });
    },
  };
  const { facade } = createFacade({ capacitorBridge: bridge });
  const r = await facade.openExternal('https://www.bilibili.com');
  assert.deepEqual(calls, [{ url: 'https://www.bilibili.com' }]);
  assert.equal(r.ok, true);
});

test('install 拦截 window.open，失败卡片按钮转交系统浏览器而非空操作', () => {
  const originalWindow = globalThis.window;
  let nativeCalled = false;
  let externalUrl = null;
  const bridge = {
    openExternal: (p) => {
      externalUrl = p.url;
      return Promise.resolve({ ok: true });
    },
  };
  globalThis.window = {
    document: {}, // 触发 install 内的能力检测
    open: () => {
      nativeCalled = true;
      return {};
    },
    fetch: () => Promise.resolve({}),
    Capacitor: { Plugins: { MiniBrowser: bridge } },
  };
  install({ capacitorBridge: bridge });
  assert.equal(globalThis.window.__omniboxWindowOpenPatched, true);

  const ret = globalThis.window.open('https://www.bilibili.com', '_blank', 'noopener');
  assert.equal(ret, null, 'http(s) 不应返回子窗口');
  assert.equal(externalUrl, 'https://www.bilibili.com', '必须转交原生系统浏览器');
  assert.equal(nativeCalled, false);

  globalThis.window.open('about:blank');
  assert.equal(nativeCalled, true, '非 http(s) 仍走原生 window.open');

  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('移动端默认引擎从 bing 一次性迁移到 baidu（不覆盖用户自选引擎）', () => {
  const originalWindow = globalThis.window;
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  };
  // 场景1：老存档 engine=bing → 迁移为 baidu
  store.set('mini-browser.v1#w1', JSON.stringify({ settings: { engine: 'bing', theme: 'dark' } }));
  assert.equal(migrateDefaultEngine(), true);
  assert.equal(JSON.parse(store.get('mini-browser.v1#w1')).settings.engine, 'baidu');
  assert.equal(
    JSON.parse(store.get('mini-browser.v1#w1')).settings.theme,
    'dark',
    '其他设置不被破坏',
  );
  // 场景2：迁移幂等，且用户之后改回 bing 不再被强制改
  store.set('mini-browser.v1#w1', JSON.stringify({ settings: { engine: 'bing' } }));
  assert.equal(migrateDefaultEngine(), false, '已迁移过则不再执行');
  assert.equal(JSON.parse(store.get('mini-browser.v1#w1')).settings.engine, 'bing');

  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('构建号常量存在且写入失败文案', () => {
  assert.match(
    MOBILE_BUILD,
    /^\d+\.\d+\.\d+-(mobile|diag|nativebridge|pluginfix|crashfix|layoutfix|formal|layout|copybar|copyfix|corner|drag|recall-drag|readonly-mirror)$/,
  );
  const { facade, emit } = createFacade();
  let got = null;
  facade.onFail((p) => {
    got = p;
  });
  emit('onFail', { tabId: 't', code: -1, explain: 'net fail' });
  assert.match(
    got.explain.detail,
    new RegExp(`构建 ${MOBILE_BUILD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
});
