/* 由 build-shim.mjs 从 omnibox-shim.mjs 生成，请勿手改。 */
(function (global) {
'use strict';
/**
 * window.omnibox 门面 shim — Mini Browser Android 阶段1
 *
 * 目的：让原 Electron app.js 一行不改，在 Android Capacitor WebView 上
 *       走「真浏览器路径」（app.js:1954 的 IS_ELECTRON 分支）。
 *
 * 关键机制（实测 app.js:160）：
 *   IS_ELECTRON = !!(window.omnibox && window.omnibox.isElectron)
 *   isElectron 是布尔属性，不是函数；必须给 true。
 *   若给假值且协议为 http，app.js 会误判到 IS_KERNEL（服务端 Chromium）路径，
 *   而手机端没有服务端 → 白屏。故 isElectron: true 是硬性要求。
 *
 * 承载决策（2026-11-21）：内容页由原生单 WebView 承载（非 DOM iframe）。
 *   - ensure/activate/navigate → Capacitor MiniBrowser 插件的 createTab/switchTab/navigate
 *   - createTab 等标签语义桥接到原生 WebView，切走即暂停
 *   - setLayout 空实现：原生 WebView 布局由 Native 侧管理，不经过本 shim
 *
 * 使用：
 *   浏览器：<script type="module" src="omnibox-shim.mjs"></script>  // 在 app.js 之前
 *   Node 自测：import { createFacade, REQUIRED_CHANNELS } from './omnibox-shim.mjs'
 *
 * 边界：本 shim 只保证「接口形状齐全、调用不抛异常、原生能力能下发」。
 *       是否真机可用取决于 Capacitor 插件与 WebView 实现，见阶段0对账报告。
 */

/**
 * Java MiniBrowserPlugin 真实存在的 @PluginMethod 列表（2026-11-22 从源码 grep 取证）。
 * 只把这些方法挂到底层代理上，方法名写错能在测试里立刻暴露，不会静默排队。
 * 诊断面板要调用的 getDiagnostics / probeUrl 也在其中。
 */
const NATIVE_PLUGIN_METHODS = Object.freeze([
  'cancelMedia',
  'closeTab',
  'createTab',
  'downloadControl',
  'getDiagnostics',
  'getMediaCandidates',
  'getMediaCapabilities',
  'getSettings',
  'getTabs',
  'goBack',
  'goForward',
  'grabberChooseDir',
  'grabberGetConfig',
  'grabberOpenDir',
  'grabberResetDir',
  'grabberSetEnabled',
  'grabberSetPicker',
  'listSavedMedia',
  'mergeMedia',
  'navState',
  'navigate',
  'openExternal',
  'probeUrl',
  'reload',
  'saveMedia',
  'setSettings',
  'switchTab',
]);

/** 121 个唯一 omnibox 通道（实测真相源，含跨行调用）。 */
const REQUIRED_CHANNELS = Object.freeze([
  'activate',
  'adblockGet',
  'adblockHits',
  'adblockReset',
  'adblockRollback',
  'adblockSetCustom',
  'adblockSetEnabled',
  'adblockSetSite',
  'adblockSetSource',
  'adblockUpdate',
  'agentClear',
  'agentCopyConnect',
  'agentHelp',
  'agentSetEnabled',
  'agentSetPaused',
  'agentState',
  'applyUpdate',
  'appMeta',
  'back',
  'checkUpdate',
  'close',
  'diagnose',
  'downloadControl',
  'ensure',
  'find',
  'forward',
  'getProxy',
  'getUpdateSource',
  'grabberChooseDir',
  'grabberGetConfig',
  'grabberOpenDir',
  'newWindow',
  'grabberResetDir',
  'grabberSetEnabled',
  'grabberSetPicker',
  'isElectron',
  'mute',
  'navigate',
  'onAgentState',
  'onAudio',
  'onCrash',
  'onDownload',
  'onFail',
  'onGrabberItem',
  'onGrabberState',
  'onGrabberToast',
  'onHibernated',
  'onLoading',
  'onOpenTab',
  'onPermissionCancel',
  'onPermissionRequest',
  'onPrivacyAlert',
  'onPrivacyUpdate',
  'onRoundtableState',
  'onShortcut',
  'onTitle',
  'onUrl',
  'onVaultHint',
  'perfEnabled',
  'perfFrame',
  'permissionClearAll',
  'permissionList',
  'permissionRespond',
  'permissionRevoke',
  'printDialog',
  'printPdf',
  'privacyClearData',
  'privacyGet',
  'privacyResetStats',
  'privacySetEnabled',
  'privacySetLevel',
  'privacySetOption',
  'reload',
  'reputationCheck',
  'reputationGet',
  'reputationImport',
  'reputationRemoveAllow',
  'reputationRemoveCustom',
  'reputationReset',
  'reputationSetLevel',
  'roundtableAdd',
  'roundtableAnswer',
  'roundtableClear',
  'roundtableConfig',
  'roundtableCopyConnect',
  'roundtableGroupNew',
  'roundtableGroupRemove',
  'roundtableGroupRename',
  'roundtableGroupSwitch',
  'roundtableRemove',
  'roundtableSetEnabled',
  'roundtableStart',
  'roundtableState',
  'roundtableStop',
  'roundtableUserSay',
  'screenshot',
  'setChromeTheme',
  'setLayout',
  'setProxy',
  'setUpdateSource',
  'state',
  'toggleFullScreen',
  'translateGet',
  'translatePage',
  'translateRestore',
  'translateSet',
  'translateTest',
  'vaultAdd',
  'vaultCurrent',
  'vaultDestroy',
  'vaultFill',
  'vaultGenerate',
  'vaultGet',
  'vaultList',
  'vaultLock',
  'vaultMatches',
  'vaultRemove',
  'vaultSetAutoLock',
  'vaultSetup',
  'vaultUnlock',
  'windowId',
]);

/** 事件订阅类通道：app.js 传入回调，原生层后续触发。 */
const EVENT_CHANNELS = Object.freeze([
  'onAgentState',
  'onAudio',
  'onCrash',
  'onDownload',
  'onFail',
  'onGrabberItem',
  'onGrabberState',
  'onGrabberToast',
  'onHibernated',
  'onLoading',
  'onOpenTab',
  'onPermissionCancel',
  'onPermissionRequest',
  'onPrivacyAlert',
  'onPrivacyUpdate',
  'onRoundtableState',
  'onShortcut',
  'onTitle',
  'onUrl',
  'onVaultHint',
]);

/**
 * 导航通道：原生侧参数对齐契约（三方取证的真相源）。
 *
 * 三方口径差异（2026-11-21 实测）：
 *   app.js     位置参数  omnibox.ensure(tab.id, url, {incognito})   (app.js:1963)
 *   Electron   IPC key   { tabId, url, incognito }                  (preload.cjs:40)
 *   Java 原生  命名 getter call.getString("url") / call.getString("id") (MiniBrowserPlugin.java:43,51)
 *   Capacitor  调用约定  bridge[method]({ ...namedArgs })           (fixture.js:10)
 *
 * 旧实现把 app.js 的位置参数数组直接下发（bridge(method, argsArray)），
 * Java 侧按 key 取值必然落空 —— 带参导航全部错位。此表为每个通道定义
 * 「位置参数 → Java 命名对象」的适配器，toGetter 记录 Java 实际读取的 key，
 * 由 omnibox-shim.test.mjs 契约测试双向校验。
 *
 * 字段说明：
 *   native   Capacitor 插件方法名
 *   toGetter Java @PluginMethod 读取的 key 列表（空数组=无参方法）
 *   adapt    位置参数 → 传给 Java 的 JSObject
 */
const NAV_PARAM_CONTRACT = Object.freeze({
  // app.js: ensure(tab.id, url, {incognito}) → Electron tab:ensure {tabId,url,incognito}
  // Java createTab 读 "id" + "url" + "activate"（阶段0无 incognito 分区概念，丢弃该可选能力）。
  // id 必须透传：app.js 的 tab id 是 tab-N-xxxx（app.js:1096），Java TabStore 原来是 UUID；
  // 若 ensure 不透传，后续 activate/close 用 app.js 的 id 到 Java 必然 UNKNOWN_TAB。
  // 阶段1已让 Java createTab 接受外部 id 并幂等复用（对齐 Electron ensureView 语义）。
  ensure: {
    native: 'createTab',
    toGetter: ['id', 'url', 'activate'],
    adapt: (tabId, url) => ({ id: String(tabId ?? ''), url: String(url ?? ''), activate: true }),
  },

  // app.js: activate(tab.id | null, bounds) → Electron tab:activate {tabId,bounds}
  // Java switchTab 读 "id"；bounds 由原生 WebView 自己布局，不上报（setLayout 亦空实现）。
  // tabId=null 表示回起始页（app.js:1643），下发空 id 让 Java 走「隐藏内容视图」语义。
  activate: {
    native: 'switchTab',
    toGetter: ['id'],
    adapt: (tabId) => ({ id: tabId == null ? '' : String(tabId) }),
  },

  // app.js: navigate(tab.id, url, {incognito}) → Electron tab:navigate {tabId,url,incognito}
  // Java navigate 读 "url"；单 WebView 作用于活动标签，tabId 仅作身份提示，不下发。
  navigate: {
    native: 'navigate',
    toGetter: ['url'],
    adapt: (_tabId, url) => ({ url: String(url ?? '') }),
  },

  // app.js: back(tab.id)/forward(tab.id)/reload(tab.id) → Electron tab:{back,forward,reload} {tabId}
  // Java goBack/goForward/reload 为无参方法，返回 {changed} / void。
  back: { native: 'goBack', toGetter: [], adapt: () => ({}) },
  forward: { native: 'goForward', toGetter: [], adapt: () => ({}) },
  reload: { native: 'reload', toGetter: [], adapt: () => ({}) },

  // app.js: close(id) → Electron tab:close {tabId}；Java closeTab 读 "id"。
  close: {
    native: 'closeTab',
    toGetter: ['id'],
    adapt: (id) => ({ id: id == null ? '' : String(id) }),
  },

  // app.js: state(tabId).then(s => s.canGoBack/s.canGoForward)  (app.js:1721-1727)
  // Electron nav:state 返回 {canGoBack,canGoForward,loading,url}  (main.mjs:4148)
  // 阶段0 Capacitor 无 navState 方法 → 由 shim 合成等价返回（见 state() 专门实现），
  // 不映射到 getTabs：后者返回 {tabs,activeId}，缺 canGoBack 会让导航按钮永久禁用。
  state: {
    native: 'navState',
    toGetter: ['id'],
    synthesized: true,
    adapt: (tabId) => ({ id: tabId == null ? '' : String(tabId) }),
  },
});

/**
 * 媒体拷贝通道映射（阶段2：网页图片/视频保存到公共 Download/MiniBrowser）。
 * 原生 MiniBrowserPlugin 已实现同名 @PluginMethod，这里按 app.js 的位置参数
 * 适配成 Java 的命名 getter 键；toGetter 供契约测试与 Java 源码静态对齐。
 */
const MEDIA_PARAM_CONTRACT = Object.freeze({
  grabberGetConfig: { native: 'grabberGetConfig', toGetter: [], adapt: () => ({}) },
  grabberSetEnabled: {
    native: 'grabberSetEnabled',
    toGetter: ['enabled'],
    adapt: (enabled) => ({ enabled: !!enabled }),
  },
  grabberSetPicker: {
    native: 'grabberSetPicker',
    toGetter: ['enabled'],
    adapt: (enabled) => ({ enabled: !!enabled }),
  },
  grabberChooseDir: { native: 'grabberChooseDir', toGetter: [], adapt: () => ({}) },
  grabberResetDir: { native: 'grabberResetDir', toGetter: [], adapt: () => ({}) },
  grabberOpenDir: { native: 'grabberOpenDir', toGetter: [], adapt: () => ({}) },
  downloadControl: {
    native: 'downloadControl',
    toGetter: ['act', 'path'],
    adapt: (act, _id, opts) => ({ act: String(act ?? ''), path: String(opts?.path ?? '') }),
  },
  // 新增能力（app.js 未直接调用，供手机端面板/测试使用）：
  saveMedia: {
    native: 'saveMedia',
    toGetter: ['url', 'kind', 'filename'],
    adapt: (url, kind, filename) => ({
      url: String(url ?? ''),
      kind: String(kind ?? 'image'),
      filename: String(filename ?? ''),
    }),
  },
  getMediaCandidates: { native: 'getMediaCandidates', toGetter: [], adapt: () => ({}) },
  listSavedMedia: { native: 'listSavedMedia', toGetter: [], adapt: () => ({}) },
});

/** 原生事件名 → app.js 事件订阅通道（Capacitor notifyListeners 转发）。 */
const NATIVE_EVENT_MAP = Object.freeze({
  // 导航状态回填：Java 侧事件名 → app.js 订阅通道。
  // 缺失这些映射时，原生 WebView 实际已加载但 UI 仍显示空白/禁用导航按钮，
  // 用户会误判为「打不开网页」。
  title: 'onTitle',
  urlChanged: 'onUrl',
  loading: 'onLoading',
  fail: 'onFail',
  grabberItem: 'onGrabberItem',
  grabberState: 'onGrabberState',
  grabberToast: 'onGrabberToast',
  download: 'onDownload',
});

/** state() 合成返回的 Electron 等价默认值（阶段0无真实导航历史查询）。 */
const NAV_STATE_FALLBACK = Object.freeze({
  canGoBack: false,
  canGoForward: false,
  loading: false,
  url: '',
});

/**
 * 查询类通道的默认值。app.js 对这些方法用 await + .catch，
 * 返回带默认值的已解析 Promise 可避免面板卡在「读取中」。
 * 默认值保持与桌面版「空状态」一致，不伪造数据。
 */
const QUERY_DEFAULTS = Object.freeze({
  appMeta: { version: '0.1.0', build: 'android-stage1', updateSource: '' },
  checkUpdate: { available: false },
  getProxy: { mode: 'system', host: '', port: 0 },
  getUpdateSource: { source: '' },
  privacyGet: { enabled: false, level: 'basic', options: {}, stats: {} },
  reputationGet: { level: 'basic', allow: [], custom: [] },
  reputationCheck: { ok: true },
  translateGet: { mode: 'off', upstream: '' },
  translateSet: { ok: true },
  translatePage: { ok: false },
  translateRestore: { ok: false },
  translateTest: { ok: false },
  vaultGet: { exists: false, locked: false },
  vaultCurrent: { site: '', url: '' },
  vaultMatches: [],
  vaultList: [],
  agentState: { enabled: false, paused: false },
  agentHelp: { text: '' },
  roundtableState: { enabled: false, running: false, groups: [], messages: [] },
  roundtableConfig: { enabled: false },
  adblockGet: { enabled: false, source: '', custom: [], sites: [] },
  adblockHits: { hits: 0 },
  permissionList: [],
  perfEnabled: false,
  perfFrame: { ok: true },
  diagnose: { ok: true, platform: 'android' },
  screenshot: { ok: false },
  printDialog: { ok: false },
  printPdf: { ok: false },
});

/** 移动端构建号：显示在所有失败文案末尾，便于从用户截图直接确认运行的是哪一版。 */
const MOBILE_BUILD = '0.2.0-readonly-mirror';
function withBuildTag(detail) {
  const d = typeof detail === 'string' ? detail : String(detail ?? '');
  return `${d}（构建 ${MOBILE_BUILD}）`;
}

/**
 * Android WebViewClient 错误码 → 中文归因。
 * 注意：手机端是 WebViewClient.ERROR_*（负数），和桌面 Chromium 的 net::ERR_* 不同，
 * 直接把数字丢给 app.js 只会显示「错误码 -1」这种无法理解的信息。
 */
const WEBVIEW_ERROR_DETAIL = Object.freeze({
  '-1': '网络连接中断，或站点长时间无响应（I/O 错误）。请检查手机网络后重试。',
  '-2': '域名解析失败（DNS）或文件未找到，请确认网址拼写与手机网络。',
  '-3': '站点要求的安全认证方式不受支持。',
  '-4': '请求被取消。',
  '-6': '连接被拒绝，站点可能暂时不可达。',
  '-7': '代理认证失败；若使用了代理/VPN，请检查配置。',
  '-8': '连接超时，站点响应太慢或网络不可达。',
  '-9': '页面跳转次数过多（重定向循环）。',
  '-10': '不支持的网址格式或协议。',
  '-11': 'HTTPS 证书校验失败：站点证书无效，或手机系统时间不正确。',
  '-12': '网址格式错误。',
  '-13': '请求过于频繁，被站点限流。',
  '-14': '站点加载了不安全的内容，已被 Android WebView 拦截。',
});

/**
 * 把任意来源的 fail 事件归一化为 app.js 期望的形状。
 * app.js 的 showFallback 读 explain.title / explain.detail；
 * 旧版 Java 与看门狗都把 explain 发成字符串 → 显示「undefined（错误码 -1）」。
 * 所有 fail 事件统一经 emit() 过这里，无需各处分别修。
 */
function normalizeFailPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const raw = payload.explain;
  if (raw && typeof raw === 'object' && typeof raw.detail === 'string') {
    return {
      ...payload,
      explain: { title: raw.title || '页面加载失败', detail: withBuildTag(raw.detail) },
    };
  }
  const hint = WEBVIEW_ERROR_DETAIL[String(payload.code)] || '请检查手机网络后重试。';
  const detail = typeof raw === 'string' && raw ? `${raw}；${hint}` : hint;
  return { ...payload, explain: { title: '页面加载失败', detail: withBuildTag(detail) } };
}

/**
 * 创建 omnibox 门面。
 * @param {object} opts
 * @param {object} [opts.capacitorBridge] window.Capacitor.Plugins.MiniBrowser（或测试替身）
 * @param {(channel:string,args:any[])=>any} [opts.onNativeCall] 原生调用观测钩子（测试用）
 * @returns {{facade: object, listeners: Map, emit: Function}}
 */
function createFacade(opts = {}) {
  // 关键修复（真机"任何网页都打不开"根因）：
  // Capacitor 7 的 JS 桥由 native 通过 evaluateJavascript 注入，时序晚于 body 末尾
  // 的同步 <script>。旧实现在 install() 时把 window.Capacitor.Plugins.MiniBrowser
  // 一次性读进常量 bridge；那一刻 window.Capacitor 还不存在 → bridge 永久为 null，
  // 之后所有 ensure/activate/navigate 都静默返回 BRIDGE_UNAVAILABLE，页面停在
  // about:blank，UI 因收不到 onLoading(false) 永远转圈。
  // 现在改为：动态解析桥 + 未就绪时把调用排队，桥到位后自动重放。
  const injectedBridge = opts.capacitorBridge ?? null;
  const observe = opts.onNativeCall ?? (() => {});
  const listeners = new Map();
  const pending = []; // 桥未就绪时排队的原生调用
  let eventsSubscribed = false; // addListener 是否已挂上
  let flushScheduled = false;

  // ── 真机根因修复（0.1.3-nativebridge）─────────────────────────────────────────
  // Capacitor 7 只注入底层 window.Capacitor（含 nativePromise/nativeCallback/
  // addListener），而 window.Capacitor.Plugins.MiniBrowser 这个「插件代理」必须由
  // JS 端 `import { registerPlugin } from '@capacitor/core'; registerPlugin('MiniBrowser')`
  // 才会创建。我们的前端没有引入 @capacitor/core，也没有任何 registerPlugin 调用
  // （已 grep 全工程确认为 0），因此真机上 Plugins.MiniBrowser 永远不存在，
  // resolveBridge 永远返回 null → 121 通道全部卡在 pending → 内容 WebView 从未
  // 创建 → 页面全黑。本地测试全绿是因为模拟里手工塞了 Plugins.MiniBrowser 替身。
  //
  // 修复：当标准代理缺失但底层 nativePromise 存在时，用底层 API 现场构造一个等价
  // 代理。nativePromise(plugin, method, args) 会把调用路由到 Java @PluginMethod，
  // 与 Capacitor 官方 registerPlugin 生成的 Proxy 行为完全一致（见 core/dist/index.js
  // 的 createPluginMethodWrapper：最终也是 cap.nativePromise(pluginName, prop, options)）。
  let nativeBridgeProxy = null;
  const buildNativeBridgeProxy = (cap) => {
    if (nativeBridgeProxy) return nativeBridgeProxy;
    if (!cap || typeof cap.nativePromise !== 'function') return null;
    nativeBridgeProxy = {};
    // 只暴露 Java MiniBrowserPlugin 真实存在的 @PluginMethod，避免方法名拼写错误隐藏 bug。
    NATIVE_PLUGIN_METHODS.forEach((m) => {
      nativeBridgeProxy[m] = (args = {}) => cap.nativePromise('MiniBrowser', m, args || {});
    });
    // 事件订阅走底层 cap.addListener(plugin, event, cb)，这是 Capacitor 官方
    // initEvents 定义的签名（不是插件代理的 addListener(event, cb) 两参形式）。
    nativeBridgeProxy.addListener = (eventName, cb) => {
      if (cap.addListener) {
        const h = cap.addListener('MiniBrowser', eventName, cb);
        return Promise.resolve(h ?? {});
      }
      // 兜底：无 cap.addListener 时用 nativeCallback 注册 addListener 方法。
      return Promise.resolve(
        cap.nativeCallback('MiniBrowser', 'addListener', { eventName }, cb) ?? {},
      );
    };
    nativeBridgeProxy.removeListener = (eventName, cb, callbackId) => {
      try {
        if (cap.removeListener) cap.removeListener('MiniBrowser', callbackId, eventName, cb);
        else cap.nativeCallback('MiniBrowser', 'removeListener', { eventName, callbackId }, cb);
      } catch {
        /* 移除失败不影响导航 */
      }
      return Promise.resolve({});
    };
    nativeBridgeProxy.__source = 'nativePromise';
    // 关键：把代理挂载回标准位置。诊断面板 diagnostics-panel.mjs 的 bridge()
    // 与任何直接读 window.Capacitor.Plugins.MiniBrowser 的代码都将看到同一代理，
    // 不必各自重复回退逻辑。真机 Cap 对象若被 native 整体替换，下属 resolveBridge
    // 动态重解析会重新构造并挂载，故此处用 defineProperty 允许覆盖。
    try {
      if (!window.Capacitor) window.Capacitor = cap;
      if (!window.Capacitor.Plugins) {
        Object.defineProperty(window.Capacitor, 'Plugins', {
          value: {},
          writable: true,
          configurable: true,
        });
      }
      Object.defineProperty(window.Capacitor.Plugins, 'MiniBrowser', {
        value: nativeBridgeProxy,
        writable: true,
        configurable: true,
      });
    } catch {
      /* 只读 Cap 对象不影响本地代理使用 */
    }
    return nativeBridgeProxy;
  };

  const resolveBridge = () => {
    if (injectedBridge) return injectedBridge;
    if (typeof window === 'undefined') return null;
    try {
      const standard = window.Capacitor?.Plugins?.MiniBrowser;
      if (standard) return standard;
      // 真机关键回退：标准插件代理不存在时，用 Capacitor 真正注入的底层 API 构造。
      return buildNativeBridgeProxy(window.Capacitor);
    } catch {
      return null;
    }
  };

  /** app.js 订阅的 UI 通道 → 拿到原生事件后广播。 */
  const emit = (channel, payload) => {
    const set = listeners.get(channel);
    if (!set) return 0;
    // 统一归一化失败事件：无论原生发字符串 explain 还是看门狗发对象，
    // app.js 都能拿到 {title, detail}，不再出现 undefined 文案。
    const finalPayload = channel === 'onFail' ? normalizeFailPayload(payload) : payload;
    let n = 0;
    for (const cb of set) {
      try {
        cb(finalPayload);
        n++;
      } catch {
        /* 单个订阅者异常不影响其他 */
      }
    }
    return n;
  };

  /** 桥可用后，把原生 notifyListeners 事件接到 app.js 回调。幂等。 */
  const subscribeNativeEvents = () => {
    if (eventsSubscribed) return;
    const bridge = resolveBridge();
    if (!bridge || typeof bridge.addListener !== 'function') return;
    eventsSubscribed = true;
    for (const [nativeEvent, uiChannel] of Object.entries(NATIVE_EVENT_MAP)) {
      try {
        Promise.resolve(
          bridge.addListener(nativeEvent, (payload) => emit(uiChannel, payload)),
        ).catch(() => {});
      } catch {
        // 单个事件注册失败不影响其他事件。
      }
    }
  };

  /** 桥到位后重放排队调用，并补挂事件订阅。 */
  const flushPending = () => {
    const bridge = resolveBridge();
    if (!bridge) return;
    subscribeNativeEvents();
    if (!pending.length) return;
    const queued = pending.splice(0, pending.length);
    for (const task of queued) {
      try {
        Promise.resolve(bridge[task.method](task.args)).then(
          (value) => task.resolve(value ?? { ok: true }),
          (err) => task.resolve({ ok: false, reason: String(err?.message ?? err) }),
        );
      } catch (err) {
        task.resolve({ ok: false, reason: String(err?.message ?? err) });
      }
    }
  };

  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    const tick = () => {
      const bridge = resolveBridge();
      if (!bridge) {
        // 桥还没注入（真机常见）：轮询等待，最多 ~10s；期间调用安全排队。
        if ((tick.n = (tick.n || 0) + 1) < 100) {
          setTimeout(tick, 100);
          return;
        }
        flushScheduled = false;
        // 超时仍未就绪：兑现剩余排队调用为失败，避免调用方永久悬挂。
        const queued = pending.splice(0, pending.length);
        for (const task of queued) {
          task.resolve({ ok: false, reason: 'BRIDGE_UNAVAILABLE' });
        }
        return;
      }
      flushScheduled = false;
      flushPending();
    };
    // 用 microtask 先试一次：许多环境桥其实已就绪，只是晚于同步 install。
    Promise.resolve().then(tick);
  };

  // 只有在浏览器环境（window 存在）桥才可能"稍后注入"，排队才有意义。
  // 纯 Node/无桥场景立即失败，避免测试与调用方悬挂等待。
  const canBridgeAppearLater = typeof window !== 'undefined';

  const callBridge = (method, args) => {
    observe(method, args);
    const bridge = resolveBridge();
    if (!bridge || typeof bridge[method] !== 'function') {
      if (!canBridgeAppearLater) {
        return Promise.resolve({ ok: false, reason: 'BRIDGE_UNAVAILABLE' });
      }
      // 桥未就绪：把调用排队，桥到位后重放；返回 Pending Promise 不抛异常。
      return new Promise((resolve) => {
        pending.push({ method, args, resolve });
        scheduleFlush();
      });
    }
    subscribeNativeEvents();
    try {
      return Promise.resolve(bridge[method](args));
    } catch (err) {
      return Promise.resolve({ ok: false, reason: String(err?.message ?? err) });
    }
  };

  const facade = { isElectron: true };

  // 事件订阅：注册回调；原生侧可用 emit(channel, payload) 触发。
  for (const channel of EVENT_CHANNELS) {
    facade[channel] = (cb) => {
      if (typeof cb !== 'function') return () => {};
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(cb);
      return () => listeners.get(channel)?.delete(cb);
    };
  }

  // 导航通道：按参数契约把 app.js 的位置参数适配成 Java 认识的命名 JSObject。
  // 关键：不再把 args 数组直接下发（那会让 call.getString("url") 落空）。
  for (const [channel, spec] of Object.entries(NAV_PARAM_CONTRACT)) {
    if (spec.synthesized) continue; // state 由下方合成实现
    facade[channel] = (...args) => callBridge(spec.native, spec.adapt(...args));
  }

  // 导航看门狗：app.js 的 Electron 分支清掉了自身 8s 超时，只依赖原生
  // onLoading(false)/onFail 结束转圈。若原生事件因网络挂起（DNS/连接卡住，
  // WebView 可能长时间既不 onPageFinished 也不 onReceivedError）而缺失，UI 会
  // 永远转圈。这里在 navigate 后起一个兜底计时：超时仍未结束则合成 fail 事件，
  // 让 UI 退出 loading 并给出可诊断的原因。正常加载会被 onLoading(false) 清除。
  // 阈值从 12s 提到 25s：bilibili 这类重站首屏在移动网络常需 12~20s，
  // 12s 会把正常加载误判成失败（真机截图「错误码 -1」即由此而来）。
  const NAV_WATCHDOG_MS = 25000;
  let navWatchTimer = null;
  let navWatchTabId = null;
  let navWatchUrl = '';
  const clearNavWatch = () => {
    if (navWatchTimer != null) {
      clearTimeout(navWatchTimer);
      navWatchTimer = null;
    }
  };
  // 原生 loading/fail 事件到达时撤销看门狗（在 emit 之前挂一个轻量钩子）。
  const originalNavigate = facade.navigate;
  facade.navigate = (...args) => {
    clearNavWatch();
    const tabId = args[0] == null ? '' : String(args[0]);
    navWatchTabId = tabId;
    navWatchUrl = String(args[1] ?? '');
    if (canBridgeAppearLater && typeof setTimeout === 'function') {
      navWatchTimer = setTimeout(async () => {
        navWatchTimer = null;
        // 关键：不能盲目报失败。先查原生真实状态——很多站点加载慢但已完成，
        // 只是 onLoading(false) 事件丢失或延迟；此时 UI 不该弹失败卡。
        let reallyLoading = true;
        try {
          const st = await Promise.race([
            Promise.resolve(facade.state(navWatchTabId)),
            new Promise((r) => setTimeout(() => r(null), 1200)),
          ]);
          if (st && typeof st === 'object' && 'loading' in st) reallyLoading = !!st.loading;
        } catch {
          /* 查不到就按未结束处理 */
        }
        if (!reallyLoading) return; // 页面其实已完成，撤销误报
        // 仍未结束才兜底；explain 用对象形状，emit 里还会再归一化一次保底。
        emit('onFail', {
          tabId: navWatchTabId,
          code: -8, // WebViewClient.ERROR_TIMEOUT，比 -1 语义准确
          desc: '加载超时（原生未回报完成）',
          url: navWatchUrl,
          explain: {
            title: '加载时间过长',
            detail: `页面在 ${NAV_WATCHDOG_MS / 1000} 秒内未完成加载，且原生 WebView 仍在加载中。可能是站点响应慢或网络不稳定；可点「仍然显示」查看已加载内容，或稍后重试。`,
          },
        });
      }, NAV_WATCHDOG_MS);
      // Node 测试环境不要让看门狗计时器拖住进程退出（浏览器无 unref，天然忽略）。
      if (navWatchTimer && typeof navWatchTimer.unref === 'function') navWatchTimer.unref();
    }
    return originalNavigate(...args);
  };
  // loading:false 或 fail 到达即视为已结束，撤销看门狗。
  for (const doneChannel of ['onLoading', 'onFail']) {
    const base = facade[doneChannel];
    facade[doneChannel] = (cb) => {
      const wrapped = (payload) => {
        if (doneChannel === 'onFail' || (payload && payload.loading === false)) clearNavWatch();
        return cb(payload);
      };
      return base(wrapped);
    };
  }

  // 媒体拷贝通道：桥接到原生 DownloadManager 实现（图片/视频保存到手机）。
  for (const [channel, spec] of Object.entries(MEDIA_PARAM_CONTRACT)) {
    facade[channel] = (...args) => callBridge(spec.native, spec.adapt(...args));
  }

  // 系统浏览器兜底：app.js 失败卡片「在新窗口打开」走 window.open，
  // Android WebView 关闭了多窗口支持，必须转交原生 ACTION_VIEW。
  facade.openExternal = (url) => callBridge('openExternal', { url: String(url ?? '') });

  // 原生事件订阅在 subscribeNativeEvents() 中完成（桥就绪后自动挂，见上方）。

  // state：对齐 Electron nav:state 的返回形状（app.js:1721 读 canGoBack/canGoForward）。
  // 阶段0 Capacitor 无 navState 方法 → 先返回等价默认值，保证导航按钮不被错误禁用；
  // 若插件后续实现 navState，则透传并补齐缺失字段。绝不映射到 getTabs（形状不符）。
  facade.state = (tabId) => {
    const payload = NAV_PARAM_CONTRACT.state.adapt(tabId);
    observe(NAV_PARAM_CONTRACT.state.native, payload);
    const bridge = resolveBridge();
    if (!bridge || typeof bridge.navState !== 'function') {
      return Promise.resolve({ ...NAV_STATE_FALLBACK });
    }
    try {
      return Promise.resolve(bridge.navState(payload)).then(
        (r) => ({ ...NAV_STATE_FALLBACK, ...(r || {}) }),
        () => ({ ...NAV_STATE_FALLBACK }),
      );
    } catch {
      return Promise.resolve({ ...NAV_STATE_FALLBACK });
    }
  };

  // 查询类通道：返回默认 Promise。
  for (const [channel, defaultValue] of Object.entries(QUERY_DEFAULTS)) {
    facade[channel] = () => Promise.resolve(structuredCloneSafe(defaultValue));
  }

  // 其余通道：无副作用的已解析 Promise（阶段2/3 再逐项接真实能力）。
  // 先排除已定义的，避免覆盖。
  for (const channel of REQUIRED_CHANNELS) {
    if (channel in facade) continue;
    facade[channel] = () => Promise.resolve({ ok: false, reason: 'NOT_IMPLEMENTED' });
  }

  // setLayout 必须是同步空实现：app.js 在 rAF 里高频调用（app.js:331），
  // 原生 WebView 布局由 Native 管理，此处不做事。
  facade.setLayout = () => {};
  // isElectron 必须是布尔属性（app.js:160 存在性判定），确保不被覆盖。
  facade.isElectron = true;
  // windowId 必须是同步字符串属性（app.js:17 用 Number(window.omnibox.windowId) 判定存储键），
  // Electron preload.cjs:36 给的是 WINDOW_ID 字符串。手机端单窗口给 '1' → 用主键。
  facade.windowId = '1';

  // emit 已在文件前部定义（供 subscribeNativeEvents 使用）。
  // 若创建时桥已就绪（测试注入 / 部分真机时序），立即挂事件；否则等 flush 补挂。
  subscribeNativeEvents();

  /** 供 install 在桥可能延迟注入时主动探测/重放。 */
  facade.__flushBridge = scheduleFlush;

  /** 诊断版专用：暴露桥/队列/订阅内部状态，供应用内诊断面板取证。只读，不改变行为。 */
  facade.__diag = () => {
    const bridge = resolveBridge();
    const methods = bridge
      ? Object.keys(bridge).filter((k) => typeof bridge[k] === 'function')
      : [];
    const cap = typeof window !== 'undefined' ? window.Capacitor : null;
    return {
      bridgeReady: !!bridge,
      bridgeSource: bridge
        ? injectedBridge
          ? 'injected'
          : cap?.Plugins?.MiniBrowser === bridge && bridge.__source
            ? bridge.__source
            : 'standard'
        : 'none',
      capPresent: !!cap,
      capNativePromise: typeof cap?.nativePromise === 'function',
      capAddListener: typeof cap?.addListener === 'function',
      injectedBridge: !!injectedBridge,
      methods,
      methodCount: methods.length,
      eventsSubscribed,
      pending: pending.length,
      listenerCounts: Object.fromEntries([...listeners].map(([k, v]) => [k, v.size])),
      build: MOBILE_BUILD,
    };
  };

  return { facade, listeners, emit, flushPending };
}

function structuredCloneSafe(v) {
  if (v === null || typeof v !== 'object') return v;
  return JSON.parse(JSON.stringify(v));
}

/**
 * 手机端本地检索引擎护栏。
 * app.js 的 OMNI_BASE 在 Android 上会落到 capacitor://localhost 的 /api/query、/api/visit，
 * 而手机端没有 demo/server.ts 这个引擎：每次地址栏输入都要等请求失败，
 * 首次启动还会 omniSyncOnce 批量 POST。这里让这些请求立即 reject，
 * app.js 内置降级会把 omniOnline 置 false 并改走本地子串匹配，避免无谓等待。
 * 只拦这两个确切路径，不影响任何其他 fetch。
 */
function installMobileFetchGuard() {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return false;
  if (window.__omniboxFetchGuarded) return true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    let url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
    } catch {
      /* ignore */
    }
    if (/\/api\/(query|visit)(?:[?#]|$)/.test(url)) {
      return Promise.reject(new Error('MOBILE_ENGINE_UNAVAILABLE'));
    }
    return nativeFetch(input, init);
  };
  window.__omniboxFetchGuarded = true;
  return true;
}

/**
 * 一次性把默认搜索引擎从 bing 迁移到 baidu（移动端国内网络可用性）。
 * 与 app.js 的 STORAGE_KEY 保持一致：MB_WINDOW_ID=Number(windowId)=1 → 'mini-browser.v1#w1'。
 * 只在未迁移过时执行，且仅当旧值是 bing（不覆盖用户主动选的其他引擎）。
 */
function migrateDefaultEngine() {
  if (typeof window === 'undefined') return false;
  let storage;
  try {
    storage = window.localStorage;
  } catch {
    return false;
  }
  if (!storage) return false;
  const FLAG = 'mb.mobile.engine.migrated.v1';
  try {
    if (storage.getItem(FLAG)) return false;
    const KEY = 'mini-browser.v1#w1';
    let data = null;
    try {
      data = JSON.parse(storage.getItem(KEY) || 'null');
    } catch {
      data = null;
    }
    if (data && data.settings && data.settings.engine === 'bing') {
      data.settings.engine = 'baidu';
      storage.setItem(KEY, JSON.stringify(data));
    }
    storage.setItem(FLAG, '1');
    return true;
  } catch {
    return false;
  }
}

/** 在浏览器环境把门面挂到 window（在 app.js 之前调用）。 */
function install(opts = {}) {
  if (typeof window === 'undefined') throw new Error('install() 只能在浏览器环境调用');
  // 不再在此刻读取 window.Capacitor（真机上桥由 native 稍后注入，读到的会是 null
  // 并被永久锁定）。createFacade 内部改为每次调用动态解析桥 + 排队重放。
  const { facade, emit } = createFacade({
    capacitorBridge: opts.capacitorBridge ?? null,
  });
  window.omnibox = facade;
  window.__omniboxEmit = emit;
  // 失败卡片「在新窗口打开」(app.js:6505) 调用 window.open；
  // Android WebView setSupportMultipleWindows(false) 下这是空操作。
  // 转发到原生系统浏览器，保证按钮在手机上真正可用。
  if (opts.disableWindowOpenPatch !== true && typeof window.open === 'function') {
    const nativeOpen = window.open.bind(window);
    window.open = (url, target, features) => {
      const u = typeof url === 'string' ? url : '';
      if (/^https?:\/\//i.test(u)) {
        Promise.resolve(facade.openExternal(u)).catch(() => {});
        return null; // 不返回子窗口，app.js 不依赖其返回值
      }
      return nativeOpen(url, target, features);
    };
    window.__omniboxWindowOpenPatched = true;
  }
  if (opts.disableFetchGuard !== true) installMobileFetchGuard();
  // 移动端默认引擎迁移：bing.com 在国内移动网络常被 reset（ERROR_IO -1），
  // 而 app.js 默认值与老存档都是 bing。这里一次性把默认/已存的 bing 迁移为 baidu，
  // 让「输入关键词→搜索」在手机上默认走可达的百度；用户之后仍可在设置面板改回。
  if (opts.disableEngineMigration !== true) migrateDefaultEngine();
  // 主动启动一次桥探测：桥若已就绪立即挂事件；若未就绪则轮询等待。
  // 这样即使 app.js 此刻还没发导航指令，事件订阅也不会永久缺失。
  if (typeof facade.__flushBridge === 'function') facade.__flushBridge();
  return facade;
}

// 浏览器直接以 <script type="module"> 加载时自动安装。
if (typeof window !== 'undefined' && window.document) {
  install();
}


// 暴露给调试/原生层
if (global) {
  global.__omniboxShim = { createFacade, REQUIRED_CHANNELS, EVENT_CHANNELS, NAV_PARAM_CONTRACT, install, installMobileFetchGuard };
}
})(typeof window !== 'undefined' ? window : undefined);
