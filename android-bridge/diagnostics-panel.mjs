/**
 * Mini Browser 安卓诊断版 —— 应用内取证面板
 *
 * 目标：一次安装即可回答四个决定性 questions：
 *   1. 手机里跑的到底是哪一版？（常驻徽标 + 构建号 + 应用 versionCode）
 *   2. Capacitor 桥和 omnibox 门面是否就绪？（__diag 内部状态）
 *   3. 真机 Android System WebView 的版本、网络、注入模式是什么？（原生 getDiagnostics）
 *   4. 内容 WebView 打开网页失败的真正错误码是什么？（原生错误环形缓冲 + 导航测试）
 *
 * 原则：只读观测，不改 app.js、不改导航逻辑；所有事件订阅并行于 app.js。
 * CSP：index.html 的 script-src 'self' 禁止 inline script，故本文件独立成 js，
 *      样式用 element.style.cssText（style-src 允许 'unsafe-inline'）。
 */

/** 必须与 omnibox-shim.mjs 的 MOBILE_BUILD、build.gradle 的 versionName 一致。 */
export const DIAG_BUILD = '0.1.17-recall-drag';

export const MAX_LOG = 60;
export const log = [];
export const state = {
  installedAt: new Date().toISOString(),
  native: null,
  nativeError: '',
  imageProbes: [],
  nativeProbes: [],
  navTest: null,
};
let root = null;
let panel = null;
let badge = null;
let banner = null;
let bannerTimer = null;
let refreshing = false;
// 导航状态跟踪：用户截图时页面空白但未出红横幅，说明 onFail 尚未到达。
// 这里主动显示「加载中 / 15 秒无回报」，让用户在任何时刻都能看到诊断在工作。
let navPending = false;
let navTimer = null;
let navWatchUrl = '';

let badgeMode = 'normal';
function setBadge(text, bg, mode = 'normal') {
  badgeMode = mode;
  if (!badge) return;
  badge.textContent = text;
  badge.style.background = bg;
}

function clearNavWatch() {
  navPending = false;
  if (navTimer != null) {
    clearTimeout(navTimer);
    navTimer = null;
  }
}

/** 15 秒仍未收到原生完成/失败事件：主动给黄色警告横幅，避免用户误以为 App 死机。 */
function showNoResponseBanner(url) {
  installDiagnostics();
  if (!banner) return;
  banner.style.background = '#b45309';
  banner.textContent =
    '原生 15 秒未回报加载完成' + (url ? '（' + url + '）' : '') + ' · 点右下角「MB 诊断」查看证据';
  banner.style.display = 'block';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    if (banner) banner.style.display = 'none';
  }, 20000);
  setBadge('MB 诊断 · 15s 无回报', '#b45309', 'warn');
  push('WARN', '15 秒内未收到 loading:false / fail：' + (url || ''));
}

function markLoading(loading, url) {
  if (loading) {
    navPending = true;
    navWatchUrl = String(url || '');
    setBadge('MB 诊断 · 加载中…', '#1d4ed8', 'loading');
    if (navTimer != null) clearTimeout(navTimer);
    navTimer = setTimeout(() => {
      if (navPending) showNoResponseBanner(navWatchUrl);
    }, 15000);
  } else {
    clearNavWatch();
    setBadge('MB 诊断版 ' + DIAG_BUILD, '#0f172a');
  }
}

function stamp() {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

export function push(kind, text) {
  log.push({ t: stamp(), kind, text: String(text ?? '') });
  if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  renderTimeline();
}

function bridge() {
  try {
    return window.Capacitor?.Plugins?.MiniBrowser ?? null;
  } catch {
    return null;
  }
}

/** Capacitor 自己注入的插件元数据，反映 native plugins map 的真实内容（权威自证源）。 */
function nativePluginHeaders() {
  try {
    const hs = window.Capacitor?.PluginHeaders;
    if (!Array.isArray(hs)) return null;
    return hs.map((h) => ({
      name: h.name,
      methods: Array.isArray(h.methods) ? h.methods.length : 0,
    }));
  } catch {
    return null;
  }
}

async function callNative(method, args = {}) {
  const b = bridge();
  if (!b || typeof b[method] !== 'function') {
    return { ok: false, error: 'BRIDGE_UNAVAILABLE', method };
  }
  try {
    const r = await b[method](args);
    return r && typeof r === 'object' ? r : { ok: false, error: 'BAD_SHAPE', raw: String(r) };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

function el(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.style.cssText = css;
  if (text != null) node.textContent = String(text);
  return node;
}

const BTN =
  'border:1px solid #94a3b8;border-radius:7px;background:#fff;color:#0f172a;padding:5px 9px;font:12px/1.2 system-ui,sans-serif;cursor:pointer';
const PRE =
  'margin:4px 0 0;white-space:pre-wrap;word-break:break-all;font:11px/1.5 ui-monospace,Consolas,monospace;color:#e2e8f0;background:#0b1220;border-radius:8px;padding:8px;max-height:170px;overflow:auto';
const SEC = 'margin-bottom:10px';

function section(title, id) {
  const wrap = el('section', SEC);
  wrap.appendChild(
    el('div', 'font:600 12px/1.4 system-ui,sans-serif;color:#0f172a;margin-bottom:2px', title),
  );
  const pre = el('pre', PRE, '读取中…');
  pre.id = 'mb-diag-' + id;
  wrap.appendChild(pre);
  return wrap;
}

function lines(o) {
  if (!o || typeof o !== 'object') return String(o ?? '(空)');
  return Object.entries(o)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('\n');
}

export function buildReport() {
  const facade = typeof window !== 'undefined' ? window.omnibox : null;
  const diag = typeof facade?.__diag === 'function' ? facade.__diag() : null;
  const n = state.native || {};
  const out = [
    '=== Mini Browser 真机诊断报告 ===',
    '生成时间: ' + new Date().toISOString(),
    '面板构建: ' + DIAG_BUILD,
    '门面构建: ' + (diag?.build || '(旧门面，无 __diag)'),
    '',
    '--- 1. 应用 / WebView 环境（原生） ---',
    state.nativeError ||
      lines({
        appVersion: n.appVersion,
        appVersionCode: n.appVersionCode,
        webviewPackage: n.webviewPackage,
        webviewVersion: n.webviewVersion,
        webviewVersionCode: n.webviewVersionCode,
        androidSdk: n.androidSdk,
        network: n.network,
        online: n.online,
        ua: n.ua,
        injectionMode: n.injectionMode,
        mixedContentMode: n.mixedContentMode,
        pageLoading: n.pageLoading,
        activeUrl: n.activeUrl,
        copyBarVersion: n.copyBarVersion,
        copyBarMounted: n.copyBarMounted,
        saveOk: n.saveOk,
        saveFail: n.saveFail,
        saveLastCode: n.saveLastCode,
        saveLastError: n.saveLastError,
        mediaCandidates: n.mediaCandidates,
        lastCrash: n.lastCrash ? String(n.lastCrash).split('\n')[0] : '(无)',
      }),
    '',
    '--- 2. JS 门面 / 桥（主 WebView） ---',
    lines({
      isElectron: facade?.isElectron,
      windowId: facade?.windowId,
      bridgeReady: diag?.bridgeReady,
      bridgeSource: diag?.bridgeSource,
      capPresent: diag?.capPresent,
      capNativePromise: diag?.capNativePromise,
      capAddListener: diag?.capAddListener,
      nativePluginHeaders: nativePluginHeaders(),
      methodCount: diag?.methodCount,
      eventsSubscribed: diag?.eventsSubscribed,
      pending: diag?.pending,
      listenerCounts: diag?.listenerCounts,
      href: typeof location !== 'undefined' ? location.href : '',
    }),
    '',
    '--- 3. 原生导航事件缓冲（内容 WebView 真相） ---',
    (n.events || [])
      .map(
        (e) =>
          e.t +
          ' ' +
          e.phase +
          ' ' +
          (e.code != null ? 'code=' + e.code + ' ' : '') +
          (e.desc ? e.desc + ' ' : '') +
          (e.url || ''),
      )
      .join('\n') || '(无事件)',
    '',
    '--- 4. 网络探测 A：主 WebView Image（img-src https:） ---',
    state.imageProbes.map((p) => `${p.url}: ${p.result} ${p.ms}ms`).join('\n') || '(未执行)',
    '',
    '--- 5. 网络探测 B：原生 HttpURLConnection ---',
    state.nativeProbes.map((p) => `${p.url}: ${p.result} ${p.ms}ms ${p.error || ''}`).join('\n') ||
      '(未执行)',
    '',
    '--- 6. 内容 WebView 导航测试 ---',
    state.navTest ? lines(state.navTest) : '(未执行)',
    '',
    '--- 7. JS 事件时间线 ---',
    log.map((e) => e.t + ' [' + e.kind + '] ' + e.text).join('\n') || '(无事件)',
    '',
    '说明：若失败文案没有本报告的构建号，说明手机运行的不是本诊断版。',
  ];
  return out.join('\n');
}

export function report() {
  return buildReport();
}

/** 主 WebView 侧网络探测：CSP 的 connect-src 不含外部域，但 img-src 允许 https:。 */
export async function probeImages() {
  const targets = [
    'https://www.baidu.com/favicon.ico',
    'https://www.bing.com/favicon.ico',
    'https://example.com/favicon.ico',
  ];
  state.imageProbes = [];
  render();
  for (const url of targets) {
    const result = await new Promise((resolve) => {
      const img = new Image();
      let done = false;
      const finish = (v) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(v);
        }
      };
      const timer = setTimeout(() => finish('TIMEOUT_8000MS'), 8000);
      img.onload = () => finish('OK');
      img.onerror = () => finish('ERROR');
      img.src = url + '?diag=' + Date.now();
    });
    const entry = { url, result, ms: 0 };
    state.imageProbes.push(entry);
    push('probe-img', url + ' -> ' + result);
    render();
  }
  return state.imageProbes;
}

/** 原生网络探测：与内容 WebView 共享手机的 DNS / 网络栈，但绕开 WebView 内核差异。 */
export async function probeNative(urls = ['https://www.baidu.com', 'https://www.bing.com']) {
  state.nativeProbes = [];
  render();
  for (const url of urls) {
    const r = await callNative('probeUrl', { url });
    const entry = {
      url,
      result: r.ok ? 'HTTP_' + r.status : 'FAIL',
      ms: r.ms ?? 0,
      error: r.error || r.detail || '',
    };
    state.nativeProbes.push(entry);
    push('probe-native', url + ' -> ' + entry.result + ' ' + entry.ms + 'ms ' + entry.error);
    render();
  }
  return state.nativeProbes;
}

/**
 * 原生事件回填导航测试状态。必须在 onLoading/onTitle/onFail 中调用，
 * 否则 phase 永远停在 dispatched，12 秒看门狗必然误报。
 */
export function settleNavTest(phase, extra) {
  const nt = state.navTest;
  if (!nt || nt.phase !== 'dispatched') return;
  nt.phase = phase;
  if (extra) Object.assign(nt, extra);
  render();
}

/** 真实内容 WebView 导航测试：走 app.js 相同的 ensure→activate→navigate 链路。 */
export async function runNavTest(url = 'https://www.baidu.com') {
  const facade = window.omnibox;
  if (!facade) return { ok: false, error: 'NO_OMNIBOX' };
  const id = 'diag-' + Date.now();
  const t0 = Date.now();
  state.navTest = { url, tabId: id, phase: 'started', ms: 0, code: '', desc: '' };
  push('navtest', '开始内容 WebView 导航测试: ' + url);
  try {
    await facade.ensure(id, url);
    await facade.activate(id);
    await facade.navigate(id, url);
    state.navTest.phase = 'dispatched';
    render();
  } catch (e) {
    state.navTest.phase = 'dispatch-error';
    state.navTest.error = String(e?.message ?? e);
  }
  // 原生事件由 onLoading/onTitle/onFail 订阅回填（见 installDiagnostics）。
  setTimeout(() => {
    if (state.navTest && state.navTest.phase === 'dispatched') {
      state.navTest.phase = 'no-native-event-in-12s';
      push('navtest', '12 秒内没有收到原生完成/失败事件');
      render();
    }
  }, 12000);
  state.navTest.ms = Date.now() - t0;
  return state.navTest;
}

export async function refreshNative() {
  if (refreshing) return state.native;
  refreshing = true;
  push('refresh', '读取原生诊断…');
  const r = await callNative('getDiagnostics', {});
  if (r.ok === false) {
    state.nativeError = '原生诊断不可用: ' + (r.error || JSON.stringify(r));
    push('error', state.nativeError);
  } else {
    state.native = r;
    state.nativeError = '';
    const evs = r.events || [];
    push(
      'native',
      `WebView=${r.webviewVersion || '?'} 网络=${r.network || '?'} 缓冲事件=${evs.length}`,
    );
  }
  refreshing = false;
  render();
  return state.native;
}

function renderTimeline() {
  const pre = root?.querySelector('#mb-diag-timeline');
  if (pre) {
    pre.textContent = log.map((e) => e.t + ' [' + e.kind + '] ' + e.text).join('\n') || '(无事件)';
    pre.scrollTop = pre.scrollHeight;
  }
}

function render() {
  if (!panel) return;
  const facade = window.omnibox;
  const diag = typeof facade?.__diag === 'function' ? facade.__diag() : null;
  const n = state.native || {};
  const set = (id, text) => {
    const pre = panel.querySelector('#mb-diag-' + id);
    if (pre) pre.textContent = text;
  };
  set(
    'identity',
    lines({
      面板构建: DIAG_BUILD,
      门面构建: diag?.build || '旧门面（无 __diag）',
      应用版本: (n.appVersion || '?') + ' (code ' + (n.appVersionCode ?? '?') + ')',
      WebView: (n.webviewPackage || '?') + ' ' + (n.webviewVersion || '?'),
      AndroidSDK: n.androidSdk ?? '?',
    }),
  );
  set(
    'bridge',
    lines({
      isElectron: facade?.isElectron,
      windowId: facade?.windowId,
      bridgeReady: diag?.bridgeReady,
      原生方法数: diag?.methodCount,
      事件已订阅: diag?.eventsSubscribed,
      排队中: diag?.pending,
      事件监听: diag?.listenerCounts,
    }),
  );
  set(
    'native',
    state.nativeError ||
      lines({
        网络: n.network,
        在线: n.online,
        UA: n.ua,
        注入模式: n.injectionMode,
        混合内容: n.mixedContentMode,
        页面加载中: n.pageLoading,
        当前URL: n.activeUrl,
      }),
  );
  set(
    'events',
    (n.events || [])
      .map(
        (e) =>
          e.t +
          ' ' +
          e.phase +
          (e.code != null ? ' code=' + e.code : '') +
          (e.desc ? ' ' + e.desc : '') +
          (e.url ? '\n  ' + e.url : ''),
      )
      .join('\n') || '(未读取)',
  );
  set('imgprobe', state.imageProbes.map((p) => p.url + ': ' + p.result).join('\n') || '(未执行)');
  set(
    'nativeprobe',
    state.nativeProbes
      .map((p) => p.url + ': ' + p.result + ' ' + p.ms + 'ms' + (p.error ? ' ' + p.error : ''))
      .join('\n') || '(未执行)',
  );
  set('navtest', state.navTest ? lines(state.navTest) : '(未执行)');
  renderTimeline();
  // 加载中/失败/超时状态由徽标持续显示，render 不得覆盖。
  if (badge && badgeMode === 'normal') {
    setBadge(
      'MB 诊断版 ' + DIAG_BUILD + (diag?.bridgeReady === false ? ' · 桥未就绪' : ''),
      diag?.bridgeReady === false ? '#7f1d1d' : '#0f172a',
    );
  }
}

export function open() {
  installDiagnostics();
  // 横幅层级低于面板，且打开面板时主动收起，避免挡住「刷新/网络探测」按钮。
  if (banner) banner.style.display = 'none';
  if (panel) panel.style.display = 'block';
  refreshNative();
}

export function close() {
  if (panel) panel.style.display = 'none';
}

/** 原生失败事件到达时，在页面顶部显示一条不可忽略的诊断横幅（截图即可取证据）。 */
function showFailBanner(payload) {
  installDiagnostics();
  if (!banner) return;
  const p = payload || {};
  const n = state.native || {};
  banner.style.background = '#7f1d1d';
  banner.textContent =
    `加载失败：code=${p.code ?? '?'} ${p.desc || ''} · 构建 ${DIAG_BUILD}` +
    (n.webviewVersion ? ` · WebView ${n.webviewVersion}` : '') +
    ' · 点此看诊断';
  banner.style.display = 'block';
  clearTimeout(bannerTimer);
  // 失败横幅保留 30 秒，且徽标持续显示失败码，避免用户截图时横幅刚好消失。
  bannerTimer = setTimeout(() => {
    if (banner) banner.style.display = 'none';
  }, 30000);
  clearNavWatch();
  setBadge('MB 诊断 · 失败 code=' + (p.code ?? '?'), '#7f1d1d', 'fail');
  push('FAIL', `code=${p.code} desc=${p.desc || ''} url=${p.url || ''}`);
}

/** 安装面板。幂等；在 app.js 之前调用，事件订阅与 app.js 并行互不干扰。 */
export function installDiagnostics() {
  if (root && document.documentElement.contains(root)) return root;
  if (typeof document === 'undefined' || !document.documentElement) return null;

  root = el('div', 'all:initial');
  root.id = 'mb-diag-root';

  // 常驻徽标：无需触发失败即可确认手机里运行的是哪一版。
  // 关键布局修复：真机系统状态栏（时间/电量）覆盖 WebView 顶部，
  // 原先 top:6px 的徽标被压在状态栏下无法点击。改放右下内容区，
  // 距底部系统导航键留出 76px，保证可点且不被遮挡。
  badge = el(
    'div',
    'position:fixed;bottom:76px;right:10px;z-index:2147483647;padding:10px 14px;border-radius:22px;' +
      'background:#0f172a;color:#e2e8f0;font:12px/1.3 ui-monospace,Consolas,monospace;' +
      'box-shadow:0 3px 12px rgba(0,0,0,.45);cursor:pointer;opacity:.95;' +
      'max-width:74vw;text-align:center;touch-action:manipulation',
    'MB 诊断版 ' + DIAG_BUILD,
  );
  badge.addEventListener('click', () => {
    if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  });
  root.appendChild(badge);

  banner = el(
    'div',
    'position:fixed;top:76px;left:8px;right:8px;z-index:2147483645;display:none;' +
      'padding:10px 12px;border-radius:10px;background:#7f1d1d;color:#fff;' +
      'font:12px/1.45 system-ui,sans-serif;box-shadow:0 3px 12px rgba(0,0,0,.35);' +
      'touch-action:manipulation',
  );
  banner.addEventListener('click', open);
  root.appendChild(banner);

  panel = el(
    'div',
    'position:fixed;left:4px;right:4px;top:76px;bottom:8px;z-index:2147483646;display:none;' +
      'flex-direction:column;background:#f8fafc;border:1px solid #94a3b8;border-radius:12px;' +
      'box-shadow:0 8px 30px rgba(0,0,0,.35);padding:10px;font:12px/1.4 system-ui,sans-serif;color:#0f172a',
  );

  const header = el(
    'div',
    'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px',
  );
  header.appendChild(el('b', 'font-size:13px', '真机诊断面板'));
  const mkBtn = (label, fn) => {
    const b = el('button', BTN, label);
    b.addEventListener('click', () => {
      Promise.resolve(fn()).catch((e) => push('btn-error', label + ': ' + e));
    });
    header.appendChild(b);
    return b;
  };
  mkBtn('刷新', refreshNative);
  mkBtn('网络探测', async () => {
    await probeImages();
    await probeNative();
  });
  mkBtn('导航测试', async () => {
    const inp = panel.querySelector('#mb-diag-url');
    await runNavTest(inp?.value || 'https://www.baidu.com');
  });
  mkBtn('复制报告', async () => {
    const text = buildReport();
    try {
      await navigator.clipboard.writeText(text);
      push('copy', '已复制 ' + text.length + ' 字');
    } catch {
      const ta = el('textarea', 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0', text);
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        push('copy', '已复制（execCommand）');
      } catch {
        push('copy', '复制失败，请展开报告手动选择');
      }
      ta.remove();
    }
  });
  mkBtn('关闭', close);
  panel.appendChild(header);

  const urlRow = el('div', 'display:flex;gap:6px;align-items:center;margin-bottom:8px');
  urlRow.appendChild(el('label', 'font-size:11px;color:#475569', '测试网址'));
  const input = el(
    'input',
    'flex:1;min-width:0;border:1px solid #cbd5e1;border-radius:7px;padding:6px 8px;font:12px ui-monospace,monospace;background:#fff;color:#0f172a',
  );
  input.value = 'https://www.baidu.com';
  input.id = 'mb-diag-url';
  urlRow.appendChild(input);
  panel.appendChild(urlRow);

  const body = el('div', 'overflow:auto;flex:1');
  body.appendChild(section('1 · 构建身份', 'identity'));
  body.appendChild(section('2 · 门面 / 桥', 'bridge'));
  body.appendChild(section('3 · 原生环境', 'native'));
  body.appendChild(section('4 · 原生导航事件缓冲（真实错误码）', 'events'));
  body.appendChild(section('5 · 网络探测：主 WebView 图片', 'imgprobe'));
  body.appendChild(section('6 · 网络探测：原生 HTTP', 'nativeprobe'));
  body.appendChild(section('7 · 内容 WebView 导航测试', 'navtest'));
  body.appendChild(section('8 · JS 事件时间线', 'timeline'));
  panel.appendChild(body);

  const foot = el(
    'div',
    'font-size:10px;color:#64748b;margin-top:6px',
    '把「复制报告」的内容发回即可定位；报告含构建号，缺构建号的截图一律视为旧包。',
  );
  panel.appendChild(foot);
  root.appendChild(panel);
  document.documentElement.appendChild(root);

  const facade = window.omnibox;
  if (facade) {
    facade.onFail?.((p) => {
      showFailBanner(p);
      settleNavTest('native-fail', {
        code: p?.code ?? '',
        desc: String(p?.desc || p?.explain || ''),
      });
    });
    facade.onLoading?.((p) => {
      push('loading', 'loading=' + p?.loading + ' url=' + (p?.url || ''));
      markLoading(!!p?.loading, p?.url);
      // 0.1.10：原生事件回填。此前只有 push 时间线、从不改 navTest.phase，
      // 导致 12 秒看门狗必然误报「没有收到原生完成/失败事件」。
      if (p && (p.loading === false || p.loading === 'false')) settleNavTest('native-loaded');
    });
    facade.onTitle?.((p) => {
      push('title', String(p?.title || ''));
      if (p?.title) settleNavTest('native-title');
    });
    facade.onUrl?.((p) => push('urlChanged', String(p?.url || '')));
  }
  push('diag', '诊断面板已安装 ' + DIAG_BUILD);
  // 启动即刷新：用户不操作也能在徽标/面板里看到 WebView 版本。
  Promise.resolve(refreshNative()).catch(() => {});
  return root;
}

if (typeof window !== 'undefined' && window.document) {
  // 在 app.js 之前安装；app.js 之后 DOM 结构变化不影响 fixed 层。
  installDiagnostics();
  window.__mbDiag = {
    build: DIAG_BUILD,
    install: installDiagnostics,
    open,
    close,
    refreshNative,
    probeImages,
    probeNative,
    runNavTest,
    report: buildReport,
    state,
    log,
    push,
  };
}
