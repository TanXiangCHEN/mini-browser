/**
 * 主世界防护脚本生成器（CDP Page.addScriptToEvaluateOnNewDocument 注入）。
 *
 * 为什么不用 preload：内容视图开了 contextIsolation，preload 在隔离世界；
 * 页面脚本读到的 navigator / canvas / screen 属于主世界，隔离世界改不动。
 * 反指纹、外发通道守卫必须在主世界生效，所以走 CDP 的 document_start 注入。
 *
 * 本文件只负责「生成一段自包含 JS 源码」，不 import 任何东西，也不依赖闭包外的变量 ——
 * 生成结果会被 Chromium 当作页面脚本解析，源码内不允许出现未转义的模板字面量。
 *
 * 原则：
 *   1. 每段 patch 独立 try/catch，一个 API 变动不影响其余防护；
 *   2. 所有 patch 都 configurable，页面仍可自行改写，不做不可恢复的破坏；
 *   3. 噪声种子按「每次文档加载」固定，同一页多次读取结果一致（否则对比即暴露）；
 *   4. 大尺寸 canvas / 音频不处理，避免拖慢用户真正导出图片、音频的操作；
 *   5. 不读取任何输入框的值，不改写页面业务数据。
 */

/** 生成脚本源码。cfg 来自 privacy/engine.mjs，全部为可序列化的原始值。 */
function buildMainWorldSource(cfg) {
  const conf = {
    fp: !!cfg.antiFingerprint,
    outbound: !!(cfg.blockTrackers || cfg.blockCrossSitePosts || cfg.blockThirdPartySubresources),
    strict: !!cfg.blockCrossSitePosts || !!cfg.blockThirdPartySubresources,
    webrtc: !!cfg.blockWebrtcLocalIp,
    denyPermissions: !!cfg.denySensitivePermissions,
    hosts: Array.isArray(cfg.trackerHosts) ? cfg.trackerHosts : [],
    pathSources: Array.isArray(cfg.trackerPathSources) ? cfg.trackerPathSources : [],
    verificationHosts: Array.isArray(cfg.verificationHosts) ? cfg.verificationHosts : [],
    verificationFriendlyHosts: Array.isArray(cfg.verificationFriendlyHosts)
      ? cfg.verificationFriendlyHosts
      : [],
    /**
     * Chrome 主版本：与 main.mjs 的 CHROME_MAJOR、请求头层的 Sec-CH-UA 同源。
     * UA 头 / UA-CH 请求头 / 页内 navigator.userAgentData 三处必须永远说同一个版本，
     * 任何一处不一致都是「伪装客户端」的铁证。
     */
    chromeMajor: parseInt(cfg.chromeMajor, 10) || 156,
    /**
     * Chrome 完整版本（如 156.0.8078.100）：与 UA 头、UA-CH 请求头同源。
     * 高熵 UA-CH 的 uaFullVersion / fullVersionList 必须用**真实完整版本**——
     * 写成 156.0.0.0 会被一眼识破：真实 Chrome 的构建号/补丁号恒非零
     * （实测 Chrome 157 → 157.0.8103.51），全 0 的版本号是自动化框架的典型特征。
     */
    chromeFull: (function () {
      var raw = String(cfg.chromeFull || '');
      if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return raw;
      return String(cfg.chromeMajor || 156) + '.0.0.0';
    })(),
    /**
     * 会话级指纹画像（由 engine 每次启动/每次开保护时生成一次，整个会话内固定）。
     *
     * 为什么必须随机化：把所有用户都写死成 cores=8 / memory=8 / dnt="1"，
     * 等于给全网发了一个**共同的稳定特征**——平台一眼就能认出「这批人用的是同一个工具」，
     * 反而比不伪装更容易被归并。真正有效的做法是「像正常用户那样各不相同」。
     *
     * 为什么必须在会话内固定：同一页面多次读取必须一致，否则「页内自比对」立刻暴露
     * （读两次 cores 一个 8 一个 12，比暴露真实值更可疑）。
     */
    profile: cfg.profile || null,
    /** 导航轨迹档位：off / fake / none，由 engine 按隐私等级决定 */
    trailMode: cfg.trailMode === 'none' || cfg.trailMode === 'fake' ? cfg.trailMode : 'off',
  };

  const head =
    '/* MiniBrowser Privacy Guard */(function(){\n' +
    '"use strict";\n' +
    'var CFG = ' +
    JSON.stringify(conf) +
    ';\n';

  const body = String(rawBody);

  return head + body + '\n})();';
}

/**
 * 脚本本体。写成函数体字符串，取 .toString() 的刀法太脆弱，这里直接是完整源码文本。
 * 注意：内部一律用字符串拼接，不出现反引号模板字面量。
 */
const rawBody = `
/** 验证服务自身的文档（含嵌在业务页里的 challenges.cloudflare.com iframe）不注入
 *  任何补丁：反指纹噪声 + 外发拦截会让 Turnstile / reCAPTCHA 必然 Verification failed。 */
var VERIFY_HOSTS = Array.isArray(CFG.verificationHosts) ? CFG.verificationHosts : [];
/**
 * 「验证友好宿主站点」：Turnstile / reCAPTCHA 读的是顶层业务页的指纹与行为信号，
 * 而不是 challenges.cloudflare.com 这个 iframe 的。因此验证域名必须放行。
 *
 * 但「整体跳过注入」是错的（2026-11 实测修正）：跳过之后页面读到的是**裸 Electron**，
 * 而裸 Electron 相对真 Chrome 缺 window.chrome.csi/loadTimes/app、UA 带 Electron 标识，
 * 这些恰恰是最致命的信号（对照实验：裸 Electron 12 项差异）。
 *
 * 正确做法是「温和模式」：仍注入脚本，但
 *   - 不做 canvas/audio/readPixels 加噪（噪声本身就是「被篡改过」的证据）
 *   - 不改写硬件画像（cores/memory/screen 全部用真实值）
 *   - 只补齐缺失的原生 API（window.chrome.*、UA-CH 品牌、webdriver getter 原生化）
 *   - 放行所有外发请求（验证流程必须能把 token 发出去）
 * 这样页面呈现的指纹与真实 Chrome 高度一致，且各字段之间自洽。
 */
var FRIENDLY_HOSTS = Array.isArray(CFG.verificationFriendlyHosts) ? CFG.verificationFriendlyHosts : [];
function hostMatches(h, list) {
  for (var i = 0; i < list.length; i++) {
    var v = list[i];
    if (h === v || h.slice(-(v.length + 1)) === "." + v) return true;
  }
  return false;
}
/**
 * 验证服务自己的文档（Turnstile / reCAPTCHA 的 iframe）不再「完全跳过注入」。
 *
 * 为什么改（2026-11 实测）：跳过之后 iframe 内读到的是**裸 Electron** ——
 * navigator.userAgentData.brands 只有 Chromium、window.chrome 缺 csi/loadTimes/app，
 * 而同一个文档发出的请求头 Sec-CH-UA 里却有 "Google Chrome"（主进程已对齐）。
 * 请求头说 Chrome、页内 brands 说 Chromium，这种自相矛盾正是最硬的自动化证据。
 *
 * 正确做法：验证 iframe 与友好宿主一样走温和模式 —— 只补齐缺失的原生 API，
 * 不加 canvas / audio 噪声、不改硬件画像、不拦外发请求，因此不影响校验本身。
 */
function isVerifyPage() {
  var h = String((location && location.hostname) || "").toLowerCase();
  if (hostMatches(h, VERIFY_HOSTS)) {
    if (h === "www.google.com" || h === "www.gstatic.com") {
      return String((location && location.pathname) || "").toLowerCase().indexOf("/recaptcha/") !== -1;
    }
    return true;
  }
  return false;
}
/** 顶层业务页：温和模式（补齐原生 API，但不加噪、不改硬件画像） */
function isFriendlyPage() {
  var h = String((location && location.hostname) || "").toLowerCase();
  return hostMatches(h, FRIENDLY_HOSTS);
}
/** 温和模式：验证页面与验证友好宿主都只做最小补齐 */
var GENTLE = isFriendlyPage() || isVerifyPage();

var PATH_RES = [];
try {
  for (var pi = 0; pi < CFG.pathSources.length; pi++) {
    PATH_RES.push(new RegExp(CFG.pathSources[pi], "i"));
  }
} catch (e) {}

/** 只在主世界内部统计，用 postMessage 送到隔离世界的 preload（结构化克隆，跨世界可读） */
function report(kind) {
  try { window.postMessage({ __mbPrivacy: 1, kind: String(kind) }, "*"); } catch (e) {}
}

/** 顶层地址（跨域 iframe 读不到时退回自身） */
function topHref() {
  try { return window.top.location.href; } catch (e) { return location.href; }
}

function hostOf(raw) {
  try { return new URL(String(raw), location.href).hostname.toLowerCase(); } catch (e) { return ""; }
}
function domainOf(raw) {
  var h = hostOf(raw);
  if (!h) return "";
  var parts = h.split(".");
  if (parts.length <= 2) return h;
  var last2 = parts.slice(-2).join(".");
  var multi = { "com.cn":1,"net.cn":1,"org.cn":1,"gov.cn":1,"edu.cn":1,"co.uk":1,"com.hk":1,"co.jp":1,"co.kr":1,"com.au":1 };
  return multi[last2] ? parts.slice(-3).join(".") : last2;
}
function isThird(raw) {
  var u;
  try { u = new URL(String(raw), location.href); } catch (e) { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  return domainOf(u.href) !== domainOf(topHref());
}
function isTracker(raw) {
  var h = hostOf(raw);
  if (!h) return false;
  for (var i = 0; i < CFG.hosts.length; i++) {
    if (h === CFG.hosts[i] || h.slice(-(CFG.hosts[i].length + 1)) === "." + CFG.hosts[i]) return true;
  }
  var tail;
  try { var u = new URL(String(raw), location.href); tail = (u.pathname + u.search).toLowerCase(); }
  catch (e) { tail = String(raw).toLowerCase(); }
  for (var j = 0; j < PATH_RES.length; j++) if (PATH_RES[j].test(tail)) return true;
  return false;
}
function blockedOutbound(raw, withBody) {
  // 温和模式（验证友好站点）：放行一切外发请求。
  // Turnstile 的验证结果就是靠一次跨域 POST 提交给 challenges.cloudflare.com 的，
  // 任何拦截都会让它拿不到 token。
  if (GENTLE) return "";
  if (isTracker(raw)) return "tracker";
  if (CFG.strict && withBody && isThird(raw)) return "cross-site-post";
  return "";
}
function absUrl(raw) {
  try { return new URL(String(raw), location.href).href; } catch (e) { return String(raw); }
}

/** 固定种子噪声：同一文档内结果稳定，跨文档不同，站点无法靠重复读取取平均还原 */
var SEED = 1;
try {
  var buf = new Uint32Array(1);
  (window.crypto || {}).getRandomValues(buf);
  SEED = buf[0] || 0x9e3779b9;
} catch (e) { SEED = (Date.now() ^ 0x5f3759df) >>> 0; }
function rnd() {
  SEED ^= SEED << 13; SEED ^= SEED >>> 17; SEED ^= SEED << 5;
  return (SEED >>> 0) / 4294967296;
}
function jitterBytes(data, limit) {
  var n = Math.min(data.length, limit || 64);
  // Float32Array（音频频谱）不能按位异或，否则 -100dB 会变成巨大整数
  var isFloat = (typeof Float32Array !== "undefined" && data instanceof Float32Array);
  for (var i = 0; i < n; i += 7) {
    var v = data[i];
    if (typeof v !== "number") continue;
    data[i] = isFloat ? v + (rnd() - 0.5) * 0.01 : (v === 0 ? 1 : (v ^ 1));
  }
}

/**
 * 覆盖原型/实例属性。accessor 与 data 描述符不能混用，必须二选一。
 *
 * 关键：所有 getter 都包一层「原生伪装」，让 Function.prototype.toString
 * 返回 "function get webdriver() { [native code] }"。
 *
 * 为什么必须这样（2026-11 实测）：检测方判断一个属性是否被伪造，看的不是值，
 * 而是**属性描述符**。原生 navigator.webdriver 的 getter 是 [native code]，
 * 而 Object.defineProperty 造出来的是普通 JS 函数 —— 一看就露馅，
 * 比不伪装更糟。对照实验中 Chrome 的 webdriverNativeGetter === true，
 * 而旧版注入为 false，正是这条暴露了自动化。
 *
 * 实现方式：用一个共享的 Function.prototype.toString 替身，
 * 对「标记过的 getter」返回 [native code] 文本，其余函数保持原样。
 */
var NATIVE_TAGS = [];
function nativeGetter(fn) {
  if (typeof fn !== "function") return fn;
  try { NATIVE_TAGS.push(fn); } catch (e) {}
  return fn;
}
try {
  var origToString = Function.prototype.toString;
  var patchedToString = function toString() {
    try {
      for (var i = 0; i < NATIVE_TAGS.length; i++) {
        if (this === NATIVE_TAGS[i]) return "function " + (this.name || "getter") + "() { [native code] }";
      }
    } catch (e) {}
    return origToString.apply(this, arguments);
  };
  patchedToString.toString = function () { return origToString.apply(this, arguments); };
  Function.prototype.toString = patchedToString;
} catch (e) {}

function def(target, key, getter, value) {
  if (!target) return;
  try {
    var desc = getter
      ? { configurable: true, enumerable: false, get: nativeGetter(getter) }
      : { configurable: true, enumerable: false, value: value, writable: true };
    Object.defineProperty(target, key, desc);
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// 一、Canvas / WebGL / Audio 指纹
// ---------------------------------------------------------------------------
/**
 * 温和模式（验证友好站点）：**完全不加噪**。
 *
 * 理由（2026-11 实测）：canvas / audio 加噪是「防跨站追踪」的手段，
 * 但人机校验会**反复读取**同一个指纹并做前后比对。噪声让同一页面两次读取
 * 结果不一致 —— 这在检测方眼里是「这个环境被篡改过」的直接证据，
 * 比不加噪糟得多。对照实验里 canvasHash 正是在注入后与 Chrome 不一致。
 *
 * 所以：普通站点加噪（防追踪），验证友好站点不加噪（保真实）。
 */
if (CFG.fp && !GENTLE) {
  // 1) getImageData：指纹脚本最常用的读取口，只改少量像素的最低位，肉眼看不出
  try {
    var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function () {
      var img = origGetImageData.apply(this, arguments);
      if (img && img.data && img.width * img.height <= 65536) {
        jitterBytes(img.data, 64);
        report("fingerprint");
      }
      return img;
    };
  } catch (e) {}

  // 2) toDataURL / toBlob：在离屏副本上加噪，绝不动用户看到的原 canvas
  try {
    var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    var noisedCopy = function (src) {
      if (src.width * src.height > 65536 || !src.width || !src.height) return null;
      var c = document.createElement("canvas");
      c.width = src.width; c.height = src.height;
      var ctx = c.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0);
      // 用未被补丁包裹的原生 getImageData 取干净像素，再手动加噪一次；
      // 若直接走已打补丁的版本会二次异或、噪声互相抵消。
      var d = typeof origGetImageData === "function"
        ? origGetImageData.call(ctx, 0, 0, c.width, c.height)
        : ctx.getImageData(0, 0, c.width, c.height);
      jitterBytes(d.data, 64);
      ctx.putImageData(d, 0, 0);
      return c;
    };
    HTMLCanvasElement.prototype.toDataURL = function () {
      var copy = null;
      try { copy = noisedCopy(this); } catch (e) {}
      if (!copy) return origToDataURL.apply(this, arguments);
      report("fingerprint");
      return origToDataURL.apply(copy, arguments);
    };
    var origToBlob = HTMLCanvasElement.prototype.toBlob;
    if (origToBlob) {
      HTMLCanvasElement.prototype.toBlob = function () {
        var copy = null;
        try { copy = noisedCopy(this); } catch (e) {}
        if (!copy) return origToBlob.apply(this, arguments);
        report("fingerprint");
        return origToBlob.apply(copy, arguments);
      };
    }
  } catch (e) {}

  // 3) 字体度量指纹：给 width 加极小扰动，不影响排版
  try {
    var origMeasure = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = function () {
      var m = origMeasure.apply(this, arguments);
      try { def(m, "width", null, (Number(m.width) || 0) + (rnd() - 0.5) * 0.002); } catch (e) {}
      return m;
    };
  } catch (e) {}

  // 4) WebGL：隐藏 webgl_debug_renderer_info 扩展，但**不伪造** GPU 型号
  //
  // 关键教训（2026-11 实测）：原先把 renderer/vendor 伪装成
  // "Generic Renderer" / "Google Inc. (Generic)"，结果这恰恰成了**最强的机器人信号**。
  // 对照实验（真实 Chrome 157 vs 迷你浏览器，58 项指纹逐项比对）：
  //   真实 Chrome → "ANGLE (Intel, Intel(R) Arc(TM) B390 GPU ..., D3D11)"
  //   旧版伪装   → "Generic Renderer"
  // "Generic Renderer" 是无头浏览器 / SwiftShader 的典型特征，真机永远不会出现。
  // 正确做法：**保留真实 GPU 名称**（真实值本身就是最好的伪装），只挡掉
  // webgl_debug_renderer_info 这个「专供指纹采集」的扩展入口。
  try {
    [WebGLRenderingContext, (typeof WebGL2RenderingContext !== "undefined" ? WebGL2RenderingContext : null)].forEach(function (Ctor) {
      if (!Ctor || !Ctor.prototype) return;
      var origParam = Ctor.prototype.getParameter;
      Ctor.prototype.getParameter = function (p) {
        // 0x9245=UNMASKED_VENDOR_WEBGL, 0x9246=UNMASKED_RENDERER_WEBGL
        // 0x1F00=VENDOR, 0x1F01=RENDERER —— 一律透传真实值，不再返回 "Generic"
        return origParam.apply(this, arguments);
      };
      var origExt = Ctor.prototype.getExtension;
      Ctor.prototype.getExtension = function (name) {
        if (String(name).toLowerCase() === "webgl_debug_renderer_info") { report("fingerprint"); return null; }
        return origExt.apply(this, arguments);
      };
      var origRead = Ctor.prototype.readPixels;
      Ctor.prototype.readPixels = function () {
        var r = origRead.apply(this, arguments);
        try { if (arguments[5] && arguments[5].length <= 65536) jitterBytes(arguments[5], 64); } catch (e) {}
        return r;
      };
    });
  } catch (e) {}

  // 5) Audio：频谱指纹与 OfflineAudioContext 渲染结果加噪
  try {
    if (typeof AnalyserNode !== "undefined") {
      ["getFloatFrequencyData", "getByteFrequencyData"].forEach(function (fn) {
        var orig = AnalyserNode.prototype[fn];
        if (!orig) return;
        AnalyserNode.prototype[fn] = function (arr) {
          var r = orig.apply(this, arguments);
          if (arr && arr.length <= 8192) { jitterBytes(arr, 32); report("fingerprint"); }
          return r;
        };
      });
    }
    if (typeof OfflineAudioContext !== "undefined") {
      var origRender = OfflineAudioContext.prototype.startRendering;
      OfflineAudioContext.prototype.startRendering = function () {
        var p = origRender.apply(this, arguments);
        if (p && typeof p.then === "function") {
          return p.then(function (buffer) {
            try {
              for (var c = 0; c < buffer.numberOfChannels; c++) {
                var d = buffer.getChannelData(c);
                if (d.length <= 8192) {
                  for (var i = 0; i < d.length; i += 97) d[i] += (rnd() - 0.5) * 1e-7;
                }
              }
              report("fingerprint");
            } catch (e) {}
            return buffer;
          });
        }
        return p;
      };
    }
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// 二、硬件 / 系统 / 环境指纹（统一成常见桌面 Chrome 画像）
// ---------------------------------------------------------------------------
if (CFG.fp) {
  var NProto = typeof Navigator !== "undefined" ? Navigator.prototype : null;
  var nav = typeof navigator !== "undefined" ? navigator : null;
  var navDef = function (key, value) {
    def(NProto, key, function () { return value; });
    if (nav) def(nav, key, function () { return value; });
  };
  /**
   * 会话画像：整场会话固定（随机值由 engine 生成）。
   * 缺字段时回落到「常见桌面值」——注意这仍是兜底，正常路径一定带 profile。
   */
  var P = CFG.profile || {};
  var pickNum = function (v, dft) { return (typeof v === "number" && isFinite(v) && v > 0) ? v : dft; };
  var cores = pickNum(P.cores, 8);
  var memory = pickNum(P.memory, 8);
  var scrW = pickNum(P.screenWidth, 1920);
  var scrH = pickNum(P.screenHeight, 1080);
  // availHeight 必须小于 screenHeight（任务栏占位），且差值合理（24..80）
  var availH = pickNum(P.availHeight, scrH - 40);
  if (availH >= scrH) availH = scrH - 40;
  if (scrH - availH > 120) availH = scrH - 40;
  var dpr = pickNum(P.devicePixelRatio, 1);
  if (dpr !== 1 && dpr !== 1.25 && dpr !== 1.5 && dpr !== 2) dpr = 1;
  var dnt = P.doNotTrack === "0" ? "0" : (P.doNotTrack === null ? null : "1");
  var gpc = P.gpc === false ? false : true;

  /**
   * 温和模式（GENTLE）：保留**真实**硬件值，不套用随机画像。
   *
   * 理由（2026-11 实测）：随机画像是跨用户归并的防护，但人机校验看的是
   * 「这台设备自不自洽」。真实 Chrome 报 16 核 / 32GB / 1248x832 / dpr 2.5，
   * 而随机画像会报 8 核 / 8GB / 1920x1080 / dpr 1 —— 这组搭配在真实机器上
   * 几乎不存在，交叉比对（cores ↔ memory ↔ screen ↔ dpr ↔ GPU）即可判定伪造。
   * 真实值本身就是最自然的「像真浏览器」。
   *
   * 所以：普通站点用随机画像（防归并），验证友好站点用真实值（过校验）。
   */
  /**
   * 温和模式（验证友好站点）**不再改写任何原生属性**。
   *
   * 2026-11 逐项对照（同一台机器、同一个 viggle.ai 页面，真实 Chrome 157 vs 本应用）
   * 抓到的伪造证据，全部来自下面这些「两种模式都打」的补丁：
   *   Object.getOwnPropertyNames(navigator)
   *     真实 Chrome → []（全部在 Navigator.prototype 上）
   *     本应用旧版 → ["doNotTrack","getBattery","globalPrivacyControl","language",
   *                   "languages","sendBeacon","userAgentData","webdriver"]
   *   Intl.DateTimeFormat.prototype.resolvedOptions.toString()
   *     真实 Chrome → "function resolvedOptions() { [native code] }"
   *     本应用旧版 → 完整 JS 源码
   *   Date.prototype.getTimezoneOffset / navigator.connection / navigator.storage.estimate
   *     同样残留可读源码或固定假值（quota 恒为 2GiB）
   *
   * 「在实例上多挂 8 个自有属性」比不改更糟：任何一份检测脚本只要打印
   * Object.getOwnPropertyNames(navigator) 就能确认环境被篡改。
   * 验证友好站点需要的是**真实环境**，不是更像真的假环境，所以这里整体跳过。
   */
  if (!GENTLE) {
    navDef("hardwareConcurrency", cores);
    navDef("deviceMemory", memory);
    navDef("maxTouchPoints", 0);
    navDef("platform", "Win32");

    /**
     * 语言 / DNT / GPC：只对普通站点打补丁（防跨站归并）。
     * 请求头层由 engine.mjs 按同一份会话画像对齐，两侧永远一致。
     */
    navDef("language", "zh-CN");
    navDef("languages", Object.freeze(["zh-CN", "zh", "en-US", "en"]));
    def(NProto, "doNotTrack", function () { return dnt; });
    if (nav) def(nav, "doNotTrack", function () { return dnt; });
    def(NProto, "globalPrivacyControl", function () { return gpc; });
    if (nav) def(nav, "globalPrivacyControl", function () { return gpc; });

    /**
     * plugins / mimeTypes：**任何模式都不要改写**。
     *
     * 2026-11 实测：Electron 45（Chromium 156）的原生值与真实 Chrome 157 完全一致 ——
     *   navigator.plugins    → PluginArray，5 项 PDF 查看器
     *   navigator.mimeTypes  → MimeTypeArray，2 项（application/pdf、text/pdf）
     * 旧实现把它们换成「普通 Array + 普通对象」，结果：
     *   Array.isArray(navigator.plugins) === true、constructor 变成 Array、
     *   navigator.plugins.item() 直接缺失 —— 这是比不伪装更明显的伪造证据，
     *   而且 Cloudflare Turnstile 的 widgets 初始化会因此中断（实测挑战 iframe 根本加载不出来）。
     */

    // 本地硬件接口：普通站点抹掉（减少设备枚举面）；验证友好站点保留原生对象，
    // 因为真实 Chrome 里 usb/serial/bluetooth/hid/xr 都存在，删掉反而是「缺接口」的特征。
    ["usb", "serial", "bluetooth", "hid", "xr"].forEach(function (k) { navDef(k, undefined); });
  }

  /**
   * webdriver 一律不改：Electron 没有 --enable-automation 时原生就是 false，
   * 且 getter 位于 Navigator.prototype、toString 为 [native code]。
   * 旧实现在 navigator 实例上重定义，Object.getOwnPropertyNames(navigator)
   * 会多出 "webdriver"，getter 名也变成 "function getter()"——两处都是伪造证据。
   */

  /**
   * window.chrome：Electron 相对 Chrome 最刺眼的结构差异。
   *
   * 实测对照（真实 Chrome 157 vs 迷你浏览器）：
   *   真实 Chrome → Object.keys(window.chrome) = ["app", "csi", "loadTimes"]
   *   Electron    → []（完全没有这个对象）
   *
   * 任何「是不是真浏览器」的启发式都会先看 window.chrome 存不存在、
   * 里面有没有 csi / loadTimes。缺失比多出更可疑：真 Chrome 从来不会没有。
   * 这里补上这三个标准成员（全部为只读桩，不泄漏任何真实信息）。
   */
  try {
    if (!window.chrome) {
      Object.defineProperty(window, "chrome", {
        configurable: true, enumerable: true, writable: false,
        value: {},
      });
    }
    var chromeObj = window.chrome;
    if (!chromeObj.csi) {
      /**
       * 真 Chrome 的 chrome.csi / chrome.loadTimes 都是**函数**（typeof === "function"）。
       * 旧实现把 csi 做成 getter 返回对象，typeof 变成 "object"，一行就能识破。
       */
      Object.defineProperty(chromeObj, "csi", {
        configurable: true, enumerable: true, writable: true,
        value: nativeGetter(function csi() {
          return {
            onloadT: Math.round(Date.now() - (performance.now() || 0)),
            startE: Math.round(performance.now() || 0),
            pageT: Math.round(performance.now() || 0),
            tran: 15,
          };
        }),
      });
    }
    if (!chromeObj.loadTimes) {
      Object.defineProperty(chromeObj, "loadTimes", {
        configurable: true, enumerable: true, writable: true,
        value: nativeGetter(function loadTimes() {
          return {
            commitLoadTime: Date.now() / 1000,
            finishDocumentLoadTime: Date.now() / 1000,
            finishLoadTime: Date.now() / 1000,
            navigationType: "Other",
            npnNegotiatedProtocol: "h2",
            wasAlternateProtocolAvailable: false,
            wasFetchedViaSpdy: true,
            wasNpnNegotiated: true,
            requestTime: Date.now() / 1000,
            startLoadTime: Date.now() / 1000,
            connectionInfo: "h2",
          };
        }),
      });
    }
    if (!chromeObj.app) {
      Object.defineProperty(chromeObj, "app", {
        configurable: true, enumerable: true,
        value: {
          isInstalled: false,
          InstallState: { DISABLED: "disabled", INSTALLED: "installed", NOT_INSTALLED: "not_installed" },
          RunningState: { CANNOT_RUN: "cannot_run", READY_TO_RUN: "ready_to_run", RUNNING: "running" },
          getDetails: function () { return null; },
          getIsInstalled: function () { return false; },
          installState: function () { return "not_installed"; },
          runningState: function () { return "cannot_run"; },
        },
      });
    }
  } catch (e) {}

  /**
   * UA-CH：Electron 原生 brands 里只有 Chromium，缺 "Google Chrome"。
   *
   * 真实 Chrome 的 UA 头永远与 brands 里的 Google Chrome 同源；缺这一条，
   * 或者把它做成「navigator 实例上的自有 getter + 普通 Object」，
   * 都是可一眼确认的伪造证据（实测对照：
   *   Chrome  → ctor=NavigatorUAData, toJSON=function, navigator 自有属性 []
   *   旧版本  → ctor=Object, toJSON=undefined, navigator 自有属性含 userAgentData）。
   *
   * 所以这里只补品牌，且补在**真实属性所在的原型**上：
   *   - 返回的仍是原生 NavigatorUAData 实例（构造器名、toJSON 天然正确）
   *   - brands / getHighEntropyValues 定义在 NavigatorUAData.prototype
   *   - 高熵值与 UA 头、Sec-CH-UA 请求头同源
   */
  var chromeMajor = CFG.chromeMajor || 156;
  var chromeFull = CFG.chromeFull || (String(chromeMajor) + ".0.0.0");
  function chromeBrands() {
    return Object.freeze([
      Object.freeze({ brand: "Not-A.Brand", version: "99" }),
      Object.freeze({ brand: "Google Chrome", version: String(chromeMajor) }),
      Object.freeze({ brand: "Chromium", version: String(chromeMajor) })
    ]);
  }
  function chromeFullList() {
    return Object.freeze([
      Object.freeze({ brand: "Not-A.Brand", version: "99.0.0.0" }),
      Object.freeze({ brand: "Google Chrome", version: chromeFull }),
      Object.freeze({ brand: "Chromium", version: chromeFull })
    ]);
  }
  var nativeUAD = null;
  try { nativeUAD = nav.userAgentData || null; } catch (e) {}
  var UADProto = null;
  try { UADProto = nativeUAD ? Object.getPrototypeOf(nativeUAD) : null; } catch (e) {}
  if (UADProto && UADProto !== Object.prototype) {
    try {
      // 用对象字面量的 getter 取函数，name 天然是 "get brands"
      var brandsGetter = Object.getOwnPropertyDescriptor({ get brands() { return chromeBrands(); } }, "brands").get;
      Object.defineProperty(UADProto, "brands", {
        configurable: true, enumerable: true, get: nativeGetter(brandsGetter)
      });
    } catch (e) {}
    try {
      var origHEV = UADProto.getHighEntropyValues;
      if (typeof origHEV === "function") {
        Object.defineProperty(UADProto, "getHighEntropyValues", {
          configurable: true, writable: true,
          value: nativeGetter(function getHighEntropyValues(hints) {
            return origHEV.call(this, hints).then(function (v) {
              var out = v && typeof v === "object" ? v : {};
              // 真 Chrome 的高熵响应里恒含 brands / mobile / platform，缺了就不像原生
              out.brands = chromeBrands();
              out.mobile = false;
              out.platform = "Windows";
              out.uaFullVersion = chromeFull;
              out.fullVersionList = chromeFullList();
              return out;
            });
          })
        });
      }
    } catch (e) {}
  } else if (NProto) {
    // 极老内核没有 UA-CH：在原型上补一个形状完整的 NavigatorUAData 替身
    try {
      var uadGetter = Object.getOwnPropertyDescriptor({
        get userAgentData() {
          return {
            brands: chromeBrands(),
            mobile: false,
            platform: "Windows",
            getHighEntropyValues: function getHighEntropyValues(hints) {
              var want = (hints && hints.length) ? hints : [];
              var full = {
                architecture: "x86",
                bitness: "64",
                model: "",
                platform: "Windows",
                platformVersion: "19.0.0",
                uaFullVersion: chromeFull,
                fullVersionList: chromeFullList(),
                wow64: false
              };
              var out = {};
              for (var i = 0; i < want.length; i++) {
                if (Object.prototype.hasOwnProperty.call(full, want[i])) out[want[i]] = full[want[i]];
              }
              out.brands = chromeBrands();
              out.mobile = false;
              out.platform = "Windows";
              return Promise.resolve(out);
            },
            toJSON: function toJSON() {
              return { brands: chromeBrands(), mobile: false, platform: "Windows" };
            }
          };
        }
      }, "userAgentData").get;
      Object.defineProperty(NProto, "userAgentData", {
        configurable: true, enumerable: true, get: nativeGetter(uadGetter)
      });
    } catch (e) {}
  }

  /**
   * 以下三项只在普通站点改写：
   *   - getBattery：真实 Chrome 支持，改成 reject 属于「缺接口」
   *   - connection：固定 4g/50/10 与真实网络不符，且描述符挂在实例上
   *   - storage.estimate：quota 恒为 2GiB 是所有用户共享的固定特征
   * 验证友好站点保留原生值。
   */
  if (nav && !GENTLE) {
    try {
      Object.defineProperty(nav, "getBattery", {
        configurable: true, value: function () { report("fingerprint"); return Promise.reject(new DOMException("disabled", "NotSupportedError")); }
      });
    } catch (e) {}
    try {
      Object.defineProperty(nav.connection, "effectiveType", { configurable: true, get: function () { return "4g"; } });
      Object.defineProperty(nav.connection, "rtt", { configurable: true, get: function () { return 50; } });
      Object.defineProperty(nav.connection, "downlink", { configurable: true, get: function () { return 10; } });
      Object.defineProperty(nav.connection, "saveData", { configurable: true, get: function () { return false; } });
    } catch (e) {}
    try {
      if (nav.storage && nav.storage.estimate) {
        var origEstimate = nav.storage.estimate.bind(nav.storage);
        nav.storage.estimate = function () { return origEstimate().then(function (r) { return { quota: 2147483648, usage: r.usage || 0, usageDetails: {} }; }); };
      }
    } catch (e) {}
  }

  // 屏幕与语言：跟随会话画像，并保持内部自洽
  //
  // 自洽的真正约束不是「dpr 和分辨率配对好看」，而是 **screen 不能小于实际窗口**：
  // 若上报 1366x768 而窗口 innerWidth 是 1440，就是一台物理上不存在的设备——
  // 这是比不伪装更强的识别信号。因此画像由 engine 侧读取真实显示器后生成，
  // 保证 scrW/scrH >= 当前窗口尺寸（见 engine.mjs 的 buildSessionProfile）。
  /**
   * 屏幕色深 / 时区 / 计时精度 / 语音列表：只对普通站点改写。
   *
   * 验证友好站点跳过，理由同上一节：这些改写都会在页面上留下
   *   Intl.DateTimeFormat.prototype.resolvedOptions.toString() → 完整 JS 源码
   *   Date.prototype.getTimezoneOffset.toString()                → 完整 JS 源码
   * 之类的可直接读取的篡改痕迹，而本机真实时区本来就是 Asia/Shanghai，
   * 改写没有任何收益，只有「被看见」的风险。
   */
  try {
    if (!GENTLE) {
      def(Screen.prototype, "colorDepth", function () { return 24; });
      def(Screen.prototype, "pixelDepth", function () { return 24; });
      def(Screen.prototype, "width", function () { return scrW; });
      def(Screen.prototype, "height", function () { return scrH; });
      def(Screen.prototype, "availWidth", function () { return scrW; });
      def(Screen.prototype, "availHeight", function () { return availH; });
      def(screen, "width", function () { return scrW; });
      def(screen, "height", function () { return scrH; });
      def(screen, "availWidth", function () { return scrW; });
      def(screen, "availHeight", function () { return availH; });
    }
  } catch (e) {}
  /**
   * 刻意**不**改写 devicePixelRatio：
   * 站点会按它选图（srcset）和设置 canvas backing store，报一个与真实设备不符的值
   * 会让每张图都变模糊/变重，代价是每天可见的，收益却很小——dpr 与分辨率的组合
   * 已在 buildSessionProfile 里被选成真实存在的搭配。这条取舍写在这里防止后人"补全"。
   */
  void dpr;
  if (!GENTLE) {
    try {
      var origResolved = Intl.DateTimeFormat.prototype.resolvedOptions;
      Intl.DateTimeFormat.prototype.resolvedOptions = function () {
        var r = origResolved.apply(this, arguments);
        try { r.timeZone = "Asia/Shanghai"; } catch (e) {}
        return r;
      };
      Date.prototype.getTimezoneOffset = function () { return -480; };
    } catch (e) {}
  }

  // 计时精度 / 语音列表 / window.name：只对普通站点改写（验证友好站点保持原生）
  if (!GENTLE) {
    try {
      var origNow = performance.now.bind(performance);
      performance.now = function () { return Math.floor(origNow()); };
    } catch (e) {}

    try {
      if (window.speechSynthesis) speechSynthesis.getVoices = function () { return []; };
    } catch (e) {}

    try { window.name = ""; } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// 二·补、导航轨迹：document.referrer / history.length（P3）
// ---------------------------------------------------------------------------
/**
 * 对外展示假浏览轨迹，但**页内与 HTTP 请求头必须说同一件事**——
 * 服务端拿到的 Referer 与页面 JS 读到的 document.referrer 一旦对不上，
 * 就是「被篡改过」的铁证，比不改更糟。两处共用同一份会话画像（engine 生成）。
 *
 * 三个边界缺一不可：
 *   1. 只改顶层窗口：iframe 的 document.referrer 是父页面地址，而 iframe 的
 *      subFrame 请求头仍是父页面地址；改了 iframe 就会两边不一致。
 *   2. 站内来源保留真实值：子域之间的来源不暴露外部浏览轨迹，站点也依赖它。
 *   3. 验证友好站点 / 验证 iframe（GENTLE）整段跳过：那里需要真实环境。
 *
 * 原生 getter 一律用 nativeGetter 包一层，否则 Function.prototype.toString
 * 会把 "get referrer()" 打印成 JS 源码，一眼可判伪造。
 */
if (CFG.trailMode && CFG.trailMode !== "off" && !GENTLE && window.top === window) {
  var TRAIL = CFG.profile && typeof CFG.profile === "object" ? CFG.profile : {};
  /** 隔离档对外一律无来源；强化档用画像随机来源（可能是空串＝直达） */
  var FAKE_REFERRER = CFG.trailMode === "none" ? "" : String(TRAIL.referrer || "");
  var TRAIL_DEPTH =
    typeof TRAIL.historyLength === "number" && TRAIL.historyLength >= 1
      ? Math.floor(TRAIL.historyLength)
      : 4;

  function trailReferrerOf(raw) {
    var orig = String(raw || "");
    if (!orig) return "";
    try {
      var a = new URL(orig, location.href);
      var b = new URL(location.href);
      // 同注册域（含子域）保留真实来源；跨站才换成画像值
      if (domainOf(a.href) && domainOf(a.href) === domainOf(b.href)) return orig;
    } catch (e) {}
    return FAKE_REFERRER;
  }

  try {
    /**
     * document 的直接原型是 HTMLDocument.prototype，而 referrer 的原生 getter
     * 实际挂在更上层的 Document.prototype。必须先沿原型链找到真正的拥有者，
     * 否则 defineProperty 会静默建一个影子属性、原生的仍然优先，补丁等于没打。
     */
    var docOwner = null;
    var origDocRef = null;
    var docChain = Object.getPrototypeOf(document);
    while (docChain) {
      origDocRef = Object.getOwnPropertyDescriptor(docChain, "referrer");
      if (origDocRef) { docOwner = docChain; break; }
      docChain = Object.getPrototypeOf(docChain);
    }
    if (docOwner && origDocRef.configurable && origDocRef.get) {
      var docRefGetter = Object.getOwnPropertyDescriptor({
        get referrer() {
          try { return trailReferrerOf(origDocRef.get.call(document)); }
          catch (e) { return FAKE_REFERRER; }
        },
      }, "referrer").get;
      Object.defineProperty(docOwner, "referrer", {
        configurable: true, enumerable: false, get: nativeGetter(docRefGetter),
      });
    }
  } catch (e) {}

  try {
    if (typeof PerformanceNavigationTiming !== "undefined" && PerformanceNavigationTiming.prototype) {
      var navProto = PerformanceNavigationTiming.prototype;
      /**
       * referrer 原生描述符在 PerformanceResourceTiming.prototype 上（继承而来），
       * 直接对 PerformanceNavigationTiming.prototype 取 own descriptor 会得到 undefined。
       * 这里沿原型链找到原生 getter，然后只在**导航原型**上定义影子属性，
       * 不去改资源 timing —— 资源的 referrer 是文档地址，不该被伪装。
       */
      var origNavRef = Object.getOwnPropertyDescriptor(navProto, "referrer");
      var chain = Object.getPrototypeOf(navProto);
      while (!origNavRef && chain) {
        origNavRef = Object.getOwnPropertyDescriptor(chain, "referrer");
        chain = Object.getPrototypeOf(chain);
      }
      if (origNavRef && origNavRef.get) {
        var navRefGetter = Object.getOwnPropertyDescriptor({
          get referrer() {
            try { return trailReferrerOf(origNavRef.get.call(this)); }
            catch (e) { return FAKE_REFERRER; }
          },
        }, "referrer").get;
        Object.defineProperty(navProto, "referrer", {
          configurable: true, enumerable: false, get: nativeGetter(navRefGetter),
        });
      }
    }
  } catch (e) {}

  try {
    var histProto = typeof History !== "undefined" ? History.prototype : null;
    var origDepth = histProto ? Object.getOwnPropertyDescriptor(histProto, "length") : null;
    if (origDepth && origDepth.configurable && origDepth.get) {
      var depthGetter = Object.getOwnPropertyDescriptor({
        get length() { return TRAIL_DEPTH; },
      }, "length").get;
      Object.defineProperty(histProto, "length", {
        configurable: true, enumerable: false, get: nativeGetter(depthGetter),
      });
    }
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// 三、权限面：只抹掉「不提供运行时询问」的能力
//
// 摄像头 / 麦克风 / 定位 / 通知 / 剪贴板读取 / MIDI / 屏幕共享 现在由主进程的
// 站点权限层询问并按站点记忆。这里若继续在 JS 层一律拒绝，用户点了「允许」
// 页面仍然拿不到能力（询问层形同虚设），所以这些能力不再从页面侧硬拦。
// ---------------------------------------------------------------------------
if ((CFG.denyPermissions || CFG.fp) && !GENTLE) {
  // 设备枚举是指纹源：不暴露设备清单，但 getUserMedia 仍可正常请求
  try {
    if (navigator.mediaDevices) {
      navigator.mediaDevices.enumerateDevices = function () { return Promise.resolve([]); };
    }
  } catch (e) {}
  // 本地文件选择器：诱导用户「选个文件」是常见社工入口，直接抹掉
  ["showOpenFilePicker", "showDirectoryPicker", "showSaveFilePicker"].forEach(function (k) {
    try { Object.defineProperty(window, k, { configurable: true, value: undefined }); } catch (e) {}
  });
  // 第三方 iframe 不许读写自己的 document.cookie（主进程侧已同时剥离请求/响应头）
  try {
    if (window.top !== window) {
      var cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
      if (cookieDesc && cookieDesc.configurable) {
        Object.defineProperty(document, "cookie", {
          configurable: true,
          get: function () { report("third-party-cookie"); return ""; },
          set: function () { report("third-party-cookie"); }
        });
      }
    }
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// 四、外发通道：记录到输入也传不出去（主进程 webRequest 之外的第二道闸）
// ---------------------------------------------------------------------------
if (CFG.outbound && !GENTLE) {
  try {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var raw = (input && typeof input === "object" && input.url) ? input.url : String(input);
      var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      var why = blockedOutbound(raw, method !== "GET" && method !== "HEAD");
      if (why) { report(why === "tracker" ? "tracker" : "outbound"); return Promise.reject(new TypeError("Mini Browser blocked this request")); }
      return origFetch.apply(this, arguments);
    };
  } catch (e) {}
  try {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var why = blockedOutbound(String(url), String(method).toUpperCase() !== "GET" && String(method).toUpperCase() !== "HEAD");
      if (why) { report(why === "tracker" ? "tracker" : "outbound"); throw new DOMException("Mini Browser blocked this request", "SecurityError"); }
      return origXhrOpen.apply(this, arguments);
    };
  } catch (e) {}
  try {
    var nativeBeacon = navigator.sendBeacon || (Navigator.prototype && Navigator.prototype.sendBeacon) || null;
    if (nativeBeacon) {
      navigator.sendBeacon = function (url, data) {
        // sendBeacon 恒带 body，是卸载时外发记录数据的首选通道
        var why = blockedOutbound(String(url), true);
        if (why) { report(why === "tracker" ? "tracker" : "outbound"); return false; }
        return nativeBeacon.call(navigator, absUrl(String(url)), data);
      };
    }
  } catch (e) {}
  try {
    var OrigWS = window.WebSocket;
    window.WebSocket = function (url, protocols) {
      var why = CFG.strict && isThird(String(url)) ? "cross-site-post" : (isTracker(String(url)) ? "tracker" : "");
      if (why) { report("outbound"); throw new DOMException("Mini Browser blocked this socket", "SecurityError"); }
      return protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
    };
    window.WebSocket.prototype = OrigWS.prototype;
    window.WebSocket.CONNECTING = OrigWS.CONNECTING;
    window.WebSocket.OPEN = OrigWS.OPEN;
    window.WebSocket.CLOSING = OrigWS.CLOSING;
    window.WebSocket.CLOSED = OrigWS.CLOSED;
  } catch (e) {}
  try {
    var OrigES = window.EventSource;
    if (OrigES) {
      window.EventSource = function (url, opts) {
        if (CFG.strict && isThird(String(url))) { report("outbound"); throw new DOMException("Mini Browser blocked this stream", "SecurityError"); }
        return opts === undefined ? new OrigES(url) : new OrigES(url, opts);
      };
      window.EventSource.prototype = OrigES.prototype;
    }
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// 五、WebRTC：本地 IP 泄露由主进程 setWebRTCIPHandlingPolicy 在浏览器网络层解决。
//     JS 层刻意不包装 RTCPeerConnection —— 那既挡不住原生 ICE candidate，
//     又会破坏视频会议 / 屏幕共享，收益远小于风险。
// ---------------------------------------------------------------------------
void CFG.webrtc;
`;

module.exports = { buildMainWorldSource };
