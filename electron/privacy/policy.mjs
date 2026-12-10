/**
 * 隐私防护策略层：等级预设 + 纯函数判定。
 *
 * 这里刻意不 import electron，也不碰任何全局状态 —— 主进程引擎与自检脚本共用同一份
 * 判定逻辑，所有规则都能脱离 Chromium 单测。想加规则只改这个文件。
 *
 * 设计边界（务必如实传达给用户）：
 *   浏览器能阻断的是「非用户主动的信息外泄」——追踪器、第三方 Cookie、指纹采集、
 *   剪贴板/摄像头/位置等权限、WebRTC 内网 IP、跨站表单与后台外发通道、危险下载。
 *   用户在页面上亲手输入并提交给该站点的内容无法被浏览器判定为「被盗」：
 *   同一页面里的 JS 本就有权读取自己 DOM 的输入框。要防的是「记录后偷传出去」，
 *   所以本模块把外发通道（sendBeacon / WebSocket / 跨站 POST）也一并收口。
 */

// ---------------------------------------------------------------------------
// 一、等级与配置
// ---------------------------------------------------------------------------

export const OPTION_KEYS = [
  "blockTrackers", // 拦截已知追踪 / 统计 / 广告像素端点
  "stripThirdPartyCookies", // 第三方请求不带 Cookie、第三方响应不写 Cookie
  "trimReferer", // 跨站删 Referer，第一方只留 origin
  "stripTrackingParams", // 去掉 utm_* / fbclid / gclid / spm 等归因参数
  "sendDnt", // DNT + Sec-GPC + 移除 X-Client-Data
  "antiFingerprint", // 主世界注入反指纹脚本
  "blockWebrtcLocalIp", // WebRTC 不走非代理 UDP，防内网 IP 泄露
  "denySensitivePermissions", // 收紧权限 + 注入 Permissions-Policy
  "blockDangerousDownloads", // 拦截可执行 / 脚本 / 宏类下载
  "blockCrossSitePasswordForms", // 含密码框的表单不得提交到其它域名
  "blockThirdPartySubresources", // 隔离档：连第三方图片/脚本都不加载
  "blockCrossSitePosts", // 隔离档：禁止向第三方域发送带 body 的请求
  "clearOnQuit", // 隔离档：退出时清空站点数据
];

/** 三档预设：standard 保兼容、hardened 为默认、lockdown 牺牲可用性换隔离 */
export const LEVEL_PRESETS = {
  standard: {
    blockTrackers: true,
    stripThirdPartyCookies: false,
    trimReferer: true,
    stripTrackingParams: true,
    sendDnt: true,
    antiFingerprint: false,
    blockWebrtcLocalIp: false,
    denySensitivePermissions: true,
    blockDangerousDownloads: true,
    blockCrossSitePasswordForms: true,
    blockThirdPartySubresources: false,
    blockCrossSitePosts: false,
    clearOnQuit: false,
  },
  hardened: {
    blockTrackers: true,
    stripThirdPartyCookies: true,
    trimReferer: true,
    stripTrackingParams: true,
    sendDnt: true,
    antiFingerprint: true,
    blockWebrtcLocalIp: true,
    denySensitivePermissions: true,
    blockDangerousDownloads: true,
    blockCrossSitePasswordForms: true,
    blockThirdPartySubresources: false,
    blockCrossSitePosts: false,
    clearOnQuit: false,
  },
  lockdown: {
    blockTrackers: true,
    stripThirdPartyCookies: true,
    trimReferer: true,
    stripTrackingParams: true,
    sendDnt: true,
    antiFingerprint: true,
    blockWebrtcLocalIp: true,
    denySensitivePermissions: true,
    blockDangerousDownloads: true,
    blockCrossSitePasswordForms: true,
    blockThirdPartySubresources: true,
    blockCrossSitePosts: true,
    clearOnQuit: true,
  },
};

export const LEVEL_LABELS = {
  standard: "标准",
  hardened: "强化",
  lockdown: "隔离",
  custom: "自定义",
};

export const OPTION_LABELS = {
  blockTrackers: "拦截追踪器与统计像素",
  stripThirdPartyCookies: "阻断第三方 Cookie",
  trimReferer: "裁剪跨站 Referer",
  stripTrackingParams: "清除网址追踪参数",
  sendDnt: "发送「请勿追踪」信号",
  antiFingerprint: "干扰浏览器指纹采集",
  blockWebrtcLocalIp: "防 WebRTC 泄露内网 IP",
  denySensitivePermissions: "拒绝敏感权限",
  blockDangerousDownloads: "拦截危险文件下载",
  blockCrossSitePasswordForms: "阻止密码跨站提交",
  blockThirdPartySubresources: "阻断全部第三方资源",
  blockCrossSitePosts: "阻断跨站数据外发",
  clearOnQuit: "退出时清空站点数据",
};

export const DEFAULT_LEVEL = "hardened";

// ---------------------------------------------------------------------------
// 一·补：导航轨迹画像（P3）
// ---------------------------------------------------------------------------

/**
 * 跨站顶层导航对外展示的「来源」池。真实用户里直达与搜索引擎来源都常见，
 * 所以第一项是空串（直达，无 Referer），其余是常见入口。
 *
 * 为什么按会话随机、而不是统一写死 google.com：
 *   全网所有本浏览器用户都从同一个来源进来，本身就是一个稳定特征，
 *   反而比真实 Referer 更容易被归并（与反指纹「固定值即新指纹」是同一个教训）。
 * 为什么只选知名入口：来源必须是现实中合理的 URL，冷门域名一眼就假。
 */
export const NAVIGATION_REFERRER_SOURCES = Object.freeze([
  "", // 直达：真实浏览器中最常见的来源
  "https://www.google.com/",
  "https://www.bing.com/",
  "https://cn.bing.com/",
  "https://www.baidu.com/",
  "https://www.sogou.com/",
  "https://www.zhihu.com/",
  "https://github.com/",
  "https://www.mozilla.org/",
  "https://news.ycombinator.com/",
]);

/** history.length 的画像范围：随机值必须落在真实用户常见的导航深度区间 */
export const HISTORY_LENGTH_RANGE = Object.freeze([2, 12]);

/**
 * 档位 → 导航轨迹策略。
 *
 *   off  —— 标准档（未开启反指纹）：页内保持原生，请求头仍按 trimReferer 裁剪；
 *   fake —— 强化档：跨站顶层导航对外展示画像里的假来源，页内与请求头同源；
 *   none —— 隔离档：对外一律 no-referrer（无 Referer 头，页内 referrer 为空）。
 *
 * 自定义档按实际开关判定：关掉反指纹就退回 off；同时开了「阻断全部第三方资源」
 * 与「阻断跨站外发」视同隔离意图，走 none。这样档位按钮与分项开关都能驱动它。
 */
export function navigationTrailMode(level, options) {
  if (!options || options.antiFingerprint !== true) return "off";
  if (level === "lockdown") return "none";
  if (level === "custom") {
    if (options.blockThirdPartySubresources && options.blockCrossSitePosts) return "none";
  }
  return level === "hardened" || level === "custom" ? "fake" : "off";
}

/**
 * 默认对反指纹豁免的「验证友好宿主站点」。
 *
 * 为什么需要它：Turnstile / reCAPTCHA 读的是**顶层业务页**的指纹与行为信号，
 * 而不是 challenges.cloudflare.com 这个 iframe 的。因此只放行验证域名还不够——
 * 宿主站点若仍被注入反指纹脚本，验证依然会 Verification failed。
 * 这些站点需要提交真实设备信号才能通过验证，故整体豁免。
 *
 * ★ 名单必须覆盖真实站点域名（viggle.ai，而不是 viggle.com）：
 *   名单里只有 viggle.com 时，viggle.ai 会落到「完整注入」分支 ——
 *   canvas / audio / readPixels 加噪 + 随机硬件画像，正是「被篡改过」的证据，
 *   Turnstile 必然判负。可通过隐私配置 verificationFriendlyHosts 增删。
 *
 * ★ 登录类站点（github.com，2026-12-10 实测）：
 *   GitHub 对 POST /session 做严格风控，任何「被篡改」的指纹 / 请求头都会以
 *   422 拒绝并渲染 "What? Your browser did something unexpected" 页。
 *   任何反指纹注入（canvas 加噪、随机硬件画像、伪造 Referer、强改 DNT/
 *   Accept-Language/Sec-CH-UA）都会触发它。GitHub 登录必须提交真实一致的
 *   设备信号，故纳入本名单走温和模式（补齐原生 API，不加噪、不改画像）。
 *   子域自动匹配：github.com 覆盖 www./gist./raw. 等所有 *.github.com。
 */
export const DEFAULT_VERIFICATION_FRIENDLY_HOSTS = [
  "viggle.com",
  "viggle.ai",
  "github.com",
];

/** 从磁盘读出的配置一律过这里：坏数据退回落盘前的默认，不让异常配置把浏览器搞坏 */
export function normalizePolicy(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const level = Object.prototype.hasOwnProperty.call(LEVEL_PRESETS, src.level)
    ? src.level
    : DEFAULT_LEVEL;
  const preset = LEVEL_PRESETS[level];
  const options = { ...preset };
  if (src.options && typeof src.options === "object") {
    for (const key of OPTION_KEYS) {
      if (typeof src.options[key] === "boolean") options[key] = src.options[key];
    }
  }
  const isPreset = OPTION_KEYS.every((k) => options[k] === preset[k]);
  return {
    version: 1,
    enabled: src.enabled !== false,
    level: isPreset ? level : "custom",
    options,
  };
}

/** UI 里点等级按钮：把 options 整体换成预设，但保留 enabled 与自定义状态 */
export function policyWithPreset(policy, level) {
  if (!Object.prototype.hasOwnProperty.call(LEVEL_PRESETS, level)) return policy;
  return normalizePolicy({ enabled: policy.enabled, level, options: { ...LEVEL_PRESETS[level] } });
}

// ---------------------------------------------------------------------------
// 二、追踪端点识别
// ---------------------------------------------------------------------------

/** 明确的第三方统计 / 广告 / 会话回放 / 错误外报域名。用「域名等于或子域」匹配，不用宽泛关键字。 */
export const TRACKER_HOSTS = [
  // 统计 / 分析
  "google-analytics.com",
  "analytics.google.com",
  "googletagmanager.com",
  "hm.baidu.com",
  "cnzz.com",
  "umeng.com",
  "umengcloud.com",
  "talkingdata.net",
  "mixpanel.com",
  "api.mixpanel.com",
  "cdn.mxpnl.com",
  "segment.com",
  "api.segment.io",
  "cdn.segment.com",
  "amplitude.com",
  "api.amplitude.com",
  "heap.io",
  "heapanalytics.com",
  "hotjar.com",
  "fullstory.com",
  "mouseflow.com",
  "crazyegg.com",
  "clicktale.net",
  "chartbeat.net",
  "chartbeat.com",
  "parsely.com",
  "nielsen.com",
  "comscore.com",
  "imrworldwide.com",
  "scorecardresearch.com",
  "quantserve.com",
  "newrelic.com",
  "nr-data.net",
  "sentry.io",
  "sentry-cdn.com",
  "bugsnag.com",
  "rollbar.com",
  "mc.yandex.ru",
  "metrika.yandex.ru",
  "matomo.cloud",
  "plausible.io",
  // 广告 / 归因
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "adnxs.com",
  "rubiconproject.com",
  "pubmatic.com",
  "criteo.com",
  "taboola.com",
  "outbrain.com",
  "amazon-adsystem.com",
  "adsrvr.org",
  "casalemedia.com",
  "openx.net",
  "smartadserver.com",
  "yieldmo.com",
  "indexww.com",
  "bluekai.com",
  "demdex.net",
  "everesttech.net",
  "omtrdc.net",
  "2o7.net",
  "bat.bing.com",
  "bat.rspcdn.com",
  "connect.facebook.net",
  "pixel.facebook.com",
  "analytics.tiktok.com",
  "static.ads-twitter.com",
  "analytics.twitter.com",
  "ads-twitter.com",
];

/** 路径特征：即便站点自建域名，/collect、/beacon、/hm.gif 这类端点也按追踪处理 */
export const TRACKER_PATH_RES = [
  /\/hm\.gif(?:\?|$)/i,
  /\/matomo\.php(?:\?|$)/i,
  /\/piwik\.php(?:\?|$)/i,
  /\/gtag\/js(?:\?|$)/i,
  /\/analytics\.js(?:\?|$)/i,
  /\/collect\?(?:.*&)?(?:v|tid|cid|en|eid|t)=/i,
  /\/beacon(?:\?|\/|$)/i,
  /\/telemetry(?:\?|\/|$)/i,
  /\/pixel(?:\?|\.gif|\/|$)/i,
  /\/track(?:ing)?(?:\?|\.gif|\/|$)/i,
  /\/api\/v\d+\/(?:track|events|identify|page|batch)(?:\?|\/|$)/i,
  /\/[a-z0-9_-]*(?:log|report)\/(?:r|pv|event)\?/i,
];

/** 返回 { hit, rule }；只认 http(s)，其它协议不受理 */
export function matchTracker(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    return { hit: false, rule: "" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { hit: false, rule: "" };
  const host = u.hostname.toLowerCase();
  for (const h of TRACKER_HOSTS) {
    if (host === h || host.endsWith("." + h)) return { hit: true, rule: "host:" + h };
  }
  const tail = (u.pathname + u.search).toLowerCase();
  for (const re of TRACKER_PATH_RES) {
    if (re.test(tail)) return { hit: true, rule: "path:" + re.source };
  }
  return { hit: false, rule: "" };
}

// ---------------------------------------------------------------------------
// 三、网址归因参数 / 同源判定
// ---------------------------------------------------------------------------

const TRACK_PARAM_RE =
  /^(?:utm_[\w-]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|igshid|ttclid|twclid|yclid|mc_cid|mc_eid|spm|scm|from_source|ref_src|mkt_tok|trk|trkCampaign|vero_id|oly_anon_id|oly_enc_id|hsa_[\w-]+|pk_campaign|pk_kwd|mtm_[\w-]+|piwik_[\w-]+|_ga|_gid|_gl|_hsenc|_hsmi|__s|hsCtaTracking)$/i;

/** 带签名的地址不能改 query，改了会 403。这类请求跳过参数清理。 */
const SIGNED_QUERY_RE =
  /[?&](?:sign|signature|sig|token|access_token|auth|key|expires|policy|oss|q-sign|credential)=/i;

/**
 * 清掉 URL 里的归因参数，保留其它全部查询参数、hash 与路径。
 * 返回 { url, removed }；非 http(s) / 带签名 / 无可清参数时 removed = 0。
 */
export function stripTrackingParams(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    return { url: String(rawUrl), removed: 0 };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { url: u.href, removed: 0 };
  if (SIGNED_QUERY_RE.test(u.search)) return { url: u.href, removed: 0 };
  let removed = 0;
  const kept = [];
  for (const [k, v] of u.searchParams) {
    if (TRACK_PARAM_RE.test(k)) removed += 1;
    else kept.push([k, v]);
  }
  if (!removed) return { url: u.href, removed: 0 };
  const next = new URL(u.href);
  next.search = "";
  for (const [k, v] of kept) next.searchParams.append(k, v);
  return { url: next.href, removed };
}

/** 常见的两段式公共后缀，用于求「可注册域名」（eTLD+1 的够用近似） */
const MULTI_TLDS = new Set([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "com.hk",
  "com.tw",
  "co.uk",
  "org.uk",
  "ac.uk",
  "co.jp",
  "ne.jp",
  "co.kr",
  "com.au",
  "co.nz",
  "com.br",
  "com.sg",
  "com.mx",
  "co.in",
  "com.tr",
]);

export function registrableDomain(rawHost) {
  const h = String(rawHost || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .split(":")[0];
  if (!h) return "";
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return h; // IP 直连：整体作为身份
  if (h === "localhost" || h.endsWith(".localhost")) return h;
  const parts = h.split(".").filter(Boolean);
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join(".");
  return MULTI_TLDS.has(last2) ? parts.slice(-3).join(".") : last2;
}

/** 第三方 = 与顶层页面不是同一个可注册域名。data:/blob:/about: 一律不判第三方（避免误拦内联资源）。 */
export function isThirdParty(resourceUrl, topUrl) {
  let a;
  try {
    a = new URL(String(resourceUrl));
  } catch {
    return false;
  }
  if (a.protocol !== "http:" && a.protocol !== "https:") return false;
  if (!topUrl) return false;
  let b;
  try {
    b = new URL(String(topUrl));
  } catch {
    return false;
  }
  if (b.protocol !== "http:" && b.protocol !== "https:") return false;
  return registrableDomain(a.hostname) !== registrableDomain(b.hostname);
}

// ---------------------------------------------------------------------------
// 四、请求 / 响应头净化
// ---------------------------------------------------------------------------

/** 大小写不敏感地找 header 名（Chromium 给的是原始大小写） */
function headerKey(headers, name) {
  const lower = name.toLowerCase();
  return Object.keys(headers).find((k) => k.toLowerCase() === lower) || "";
}

/** 跨站直接删 Referer；第一方只保留 origin，去掉用户正在看的具体页面路径 */
export function trimRefererValue(refValue, requestUrl, thirdParty) {
  if (!refValue) return "";
  let r;
  try {
    r = new URL(String(refValue));
  } catch {
    return "";
  }
  if (r.protocol !== "http:" && r.protocol !== "https:") return "";
  if (thirdParty) return "";
  // 同源完整保留（站点防盗链 / 站内跳转依赖它），跨子域只留 origin
  let req;
  try {
    req = new URL(String(requestUrl));
  } catch {
    return r.origin + "/";
  }
  if (
    registrableDomain(r.hostname) === registrableDomain(req.hostname) &&
    r.hostname === req.hostname
  )
    return r.href;
  return r.origin + "/";
}

/**
 * 生成与页内 `navigator.userAgentData` 逐字节一致的 UA-CH 请求头。
 *
 * 为什么要补这一层（2026-11-17 实测抓包定位）：
 *   Electron 的 Chromium 内核**根本不发** Sec-CH-UA 系列请求头（实测抓包：无该头），
 *   而真实 Chrome 157 每个请求都带：
 *     sec-ch-ua: "Not-A.Brand";v="99", "Google Chrome";v="157", "Chromium";v="157"
 *     sec-ch-ua-mobile: ?0
 *     sec-ch-ua-platform: "Windows"
 *   于是同一个客户端出现「请求头没有品牌信息 / 页内却报着 Chrome 品牌」的自相矛盾。
 *   这类交叉校验（HTTP 头 vs 页内 JS）正是 Cloudflare Turnstile 常用的判定手段，
 *   比任何单点差异都致命——所以把请求头补齐到与页内完全一致。
 *
 * 注意：
 *   1. 品牌串格式必须与真实 Chrome 逐字节一致（GREASE 品牌在前、逗号后带空格）；
 *      旧 Chromium 的 "Not:A-Brand|8" 是 Chromium 专属格式，出现在 Chrome 上就是硬伤。
 *   2. 版本号由调用方传入（与 main.mjs 的 CHROME_MAJOR 同源），
 *      保证 UA 头、UA-CH 头、页内 UA-CH 三者永远说同一个版本。
 *   3. 补齐 Sec-CH-UA 等于向服务端声明「客户端支持 Client Hints」，
 *      因此相关条目要一起给全，不能只补一半。
 */
export function buildClientHintHeaders(chromeMajor) {
  const major = String(parseInt(chromeMajor, 10) || 156);
  return {
    "Sec-CH-UA": `"Not-A.Brand";v="99", "Google Chrome";v="${major}", "Chromium";v="${major}"`,
    "Sec-CH-UA-Mobile": "?0",
    "Sec-CH-UA-Platform": `"Windows"`,
  };
}

/**
 * 请求头：剥离第三方 Cookie、裁剪 Referer、加 DNT/GPC、去掉 X-Client-Data。
 * 返回 { headers, actions }，actions 用于统计，不落任何原始 URL / Cookie 内容。
 */
export function sanitizeRequestHeaders(headers = {}, ctx = {}) {
  const out = { ...headers };
  const actions = [];
  const third = ctx.thirdParty === true;

  if (ctx.stripThirdPartyCookies && third) {
    const k = headerKey(out, "cookie");
    if (k) {
      delete out[k];
      actions.push("third-party-cookie");
    }
  }
  /**
   * 导航轨迹（P3）：只改**顶层文档导航**的 Referer。
   *
   * 子资源请求的 Referer 是当前文档地址，站点加载图片/脚本/CDN 时依赖它做防盗链；
   * 动它会破坏正常站点，而且那本来也不算「浏览轨迹」。所以这里严格限定 mainFrame。
   *
   * 跨站判定用 Referer 头自身与目标 URL 比较，不用 ctx.thirdParty —— 导航发生时
   * webContents.getURL() 可能已经是新地址，用它判定会把跨站导航误判成第一方。
   */
  const refererKey = headerKey(out, "referer");
  if (ctx.trailMode === "none" && refererKey) {
    // 隔离档：对外一律 no-referrer。页内 document.referrer 同步为空（见 inject.cjs）
    delete out[refererKey];
    actions.push("referer");
  } else if (ctx.trailMode === "fake" && ctx.navigation && refererKey) {
    const original = String(out[refererKey]);
    if (isThirdParty(original, ctx.requestUrl || "")) {
      const fake = String(ctx.profileReferrer || "");
      if (fake) out[refererKey] = fake;
      else delete out[refererKey];
      actions.push("referer");
    }
  } else if (ctx.trimReferer && refererKey) {
    const next = trimRefererValue(String(out[refererKey]), ctx.requestUrl || "", third);
    if (next === "") {
      delete out[refererKey];
      actions.push("referer");
    } else if (next !== out[refererKey]) {
      out[refererKey] = next;
      actions.push("referer");
    }
  }
  if (ctx.sendDnt) {
    // DNT / GPC 必须与页内 navigator.doNotTrack / navigator.globalPrivacyControl 一致。
    // 真相源是会话画像（ctx.dntValue / ctx.gpcValue），两侧同源，
    // 避免出现「请求头发了 DNT:1、页内却报 null」这种自相矛盾。
    const dntValue = ctx.dntValue === undefined ? "1" : ctx.dntValue;
    const gpcValue = ctx.gpcValue === undefined ? true : !!ctx.gpcValue;
    if (dntValue) {
      if (!headerKey(out, "dnt")) out.DNT = String(dntValue);
    }
    if (gpcValue) {
      if (!headerKey(out, "sec-gpc")) out["Sec-GPC"] = "1";
    }
    const xcd = headerKey(out, "x-client-data");
    if (xcd) {
      delete out[xcd];
      actions.push("client-data");
    }
  }
  /**
   * Accept-Language 必须与 JS 层 `navigator.languages` 一致。
   *
   * 这是一个真实的自相矛盾点：注入脚本把 navigator.language 报成 zh-CN，
   * 而请求头由 Chromium 按系统语言自动生成（可能是 en-US）。服务端只要对比
   * 「请求头 vs 页内 navigator.language」就能确认"这个客户端在伪装"——
   * 伪装不一致比不伪装更醒目，所以这里统一改成与内联值一致。
   */
  if (ctx.alignLanguage) {
    const k = headerKey(out, "accept-language");
    const want = String(ctx.alignLanguage);
    if (k) {
      if (String(out[k]) !== want) {
        out[k] = want;
        actions.push("language");
      }
    } else {
      out["Accept-Language"] = want;
      actions.push("language");
    }
  }
  /**
   * UA-CH 请求头与页内 UA-CH 对齐（见 buildClientHintHeaders 的说明）。
   *
   * Electron 不发 Sec-CH-UA，页内却伪装成 Chrome 品牌 —— 这是最致命的自相矛盾，
   * Cloudflare 只要对比「请求头 vs navigator.userAgentData」就能判定为伪装客户端。
   * 这里统一补齐：请求头说什么版本，UA 头与页内也说什么版本，三者永远自洽。
   */
  if (ctx.clientHints) {
    for (const [name, value] of Object.entries(ctx.clientHints)) {
      const k = headerKey(out, name);
      if (k) {
        if (String(out[k]) !== value) {
          out[k] = value;
          actions.push("client-hints");
        }
      } else {
        out[name] = value;
        actions.push("client-hints");
      }
    }
  }
  return { headers: out, actions };
}

/**
 * 站点自己下发的 Permissions-Policy 不覆盖（站点显式允许的能力交回权限层裁决），只在缺失时补。
 *
 * 这里**不能**把 camera/microphone/geolocation/display-capture 写成 `()`：
 * 那是浏览器策略层的硬封禁，Chromium 会在进入 Electron 权限 handler 之前就拒绝，
 * 表现为「弹了提示、点了允许、getUserMedia 仍然 NotAllowedError」。
 * 这些能力改由运行时权限层（站点询问 + 按站点记忆）裁决，所以只放行给自身源；
 * 其余硬件/系统接口仍然在这里直接封死。
 */
export const PERMISSIONS_POLICY =
  "camera=(self), microphone=(self), geolocation=(self), display-capture=(self), " +
  "idle-detection=(), local-fonts=(), window-management=(), " +
  "screen-wake-lock=(), storage-access=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()";

/**
 * 响应头：第三方不许写 Cookie；补 nosniff 与 Permissions-Policy；强制保守的 Referrer-Policy。
 */
export function sanitizeResponseHeaders(headers = {}, ctx = {}) {
  const out = { ...headers };
  const actions = [];
  const third = ctx.thirdParty === true;

  if (ctx.stripThirdPartyCookies && third) {
    const k = headerKey(out, "set-cookie");
    if (k) {
      delete out[k];
      actions.push("third-party-set-cookie");
    }
  }
  if (!headerKey(out, "x-content-type-options")) out["X-Content-Type-Options"] = "nosniff";
  if (ctx.denySensitivePermissions && !headerKey(out, "permissions-policy")) {
    out["Permissions-Policy"] = PERMISSIONS_POLICY;
  }
  const rp = headerKey(out, "referrer-policy");
  if (!rp) out["Referrer-Policy"] = "strict-origin-when-cross-origin";
  return { headers: out, actions };
}

// ---------------------------------------------------------------------------
// 四·补：人机验证服务域名豁免
// ---------------------------------------------------------------------------

/**
 * 人机验证（Cloudflare Turnstile / reCAPTCHA / hCaptcha / 极验）赖以工作的跨域请求
 * 与第三方 Cookie。若把它们当作「追踪器 / 跨站外发」拦截，或给验证 iframe 注入
 * 反指纹补丁，验证会必然失败（页面显示 Verification failed）。这些域名不是广告
 * 追踪器，且只在用户主动触发验证时被访问，因此整体豁免：不拦截、不净化请求头、
 * 不注入主世界脚本。集中成一份列表，inject.cjs 通过 CFG 注入同一份，避免不一致。
 */
export const VERIFICATION_HOSTS = [
  // Cloudflare Turnstile / Challenge
  "challenges.cloudflare.com",
  "cloudflarechallenge.com",
  "cf-challenge.com",
  // Google reCAPTCHA（下面两个域仅在路径含 /recaptcha/ 时豁免，避免放行整个 google）
  "recaptcha.net",
  "grecaptcha.net",
  "www.google.com",
  "www.gstatic.com",
  // hCaptcha / 极验
  "hcaptcha.com",
  "js.hcaptcha.com",
  "geetest.com",
  "www.geetest.com",
];

/** 判断 URL 是否属于验证服务（域名等于或子域；google 两域需路径含 /recaptcha/） */
export function isVerificationHost(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  for (const h of VERIFICATION_HOSTS) {
    if (h === "www.google.com" || h === "www.gstatic.com") continue;
    if (host === h || host.endsWith("." + h)) return true;
  }
  if (
    (host === "www.google.com" || host === "www.gstatic.com") &&
    /\/recaptcha\//i.test(u.pathname)
  )
    return true;
  return false;
}

/** 判断是否「验证友好宿主站点」（顶层业务页，需要保留真实指纹与原生请求头） */
export function isVerificationFriendlyHost(rawUrl, extraHosts = []) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  const list = [
    ...DEFAULT_VERIFICATION_FRIENDLY_HOSTS,
    ...(Array.isArray(extraHosts) ? extraHosts : []),
  ];
  for (const h of list) {
    const v = String(h || "").toLowerCase();
    if (!v) continue;
    if (host === v || host.endsWith("." + v)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 五、请求阻断判定（由 onBeforeRequest 调用；主进程负责给出 ctx）
// ---------------------------------------------------------------------------

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * 返回 null 或 { cancel, redirectURL, reason }。
 * 注意：主文档永远不因「第三方/追踪」被取消，否则用户手动敲地址都打不开。
 */
export function evaluateRequest(details = {}, ctx = {}, options = {}) {
  const url = String(details.url || "");
  // 人机验证服务整体豁免：最严档也不拦，否则 Turnstile / reCAPTCHA 必然 Verification failed。
  if (isVerificationHost(url)) return null;
  const mainFrame = details.resourceType === "mainFrame";
  const method = String(details.method || "GET").toUpperCase();

  if (options.stripTrackingParams && !SIGNED_QUERY_RE.test(url) && !BODY_METHODS.has(method)) {
    const r = stripTrackingParams(url);
    if (r.removed > 0) return { redirectURL: r.url, reason: "tracking-params" };
  }
  if (mainFrame) return null;

  if (options.blockTrackers && matchTracker(url).hit) return { cancel: true, reason: "tracker" };
  // 先判「带 body 的跨站外发」再判「全部第三方资源」：隔离档两项都开时，
  // 否则 POST 会被笼统计成 third-party，看不到更有价值的凭证外送分类。
  if (options.blockCrossSitePosts && ctx.thirdParty && BODY_METHODS.has(method)) {
    return { cancel: true, reason: "cross-site-post" };
  }
  if (options.blockThirdPartySubresources && ctx.thirdParty)
    return { cancel: true, reason: "third-party" };
  return null;
}

// ---------------------------------------------------------------------------
// 六、权限
// ---------------------------------------------------------------------------

/** 永远不放行：串口 / USB / HID / 蓝牙 / 文件系统等本地硬件接口 */
export const NEVER_ALLOWED = new Set([
  "serial",
  "usb",
  "hid",
  "bluetooth",
  "fileSystem",
  "midi",
  "midiSysex",
  "nfc",
  "smart-card",
  "vr",
  "ar",
  "hand-tracking",
  "local-network",
  "loopback-network",
  "top-level-storage-access",
  "web-app-installation",
  "keyboardLock",
  "sensors",
]);

/** 基础能力：全屏、写剪贴板（写入不读用户数据）、DRM（否则大量视频站点直接黑屏） */
const BASE_PERMISSIONS = ["fullscreen", "clipboard-sanitized-write", "mediaKeySystem"];

/** 关闭「拒绝敏感权限」后放行的宽松集合（仍然不含本地硬件接口） */
const RELAXED_PERMISSIONS = [
  "clipboard-read",
  "deprecated-sync-clipboard-read",
  "geolocation",
  "geolocation-approximate",
  "media",
  "notifications",
  "display-capture",
  "idle-detection",
  "background-sync",
  "background-fetch",
  "periodic-background-sync",
  "pointerLock",
  "openExternal",
  "storage-access",
  "local-fonts",
  "window-management",
  "screen-wake-lock",
  "persistent-storage",
  "speaker-selection",
  "captured-surface-control",
  "web-printing",
  "automatic-fullscreen",
  "system-wake-lock",
  "payment-handler",
];

export function permissionsFor(options = {}) {
  return new Set(
    options.denySensitivePermissions
      ? BASE_PERMISSIONS
      : [...BASE_PERMISSIONS, ...RELAXED_PERMISSIONS],
  );
}

// ---------------------------------------------------------------------------
// 七、下载
// ---------------------------------------------------------------------------

/** 可执行 / 脚本 / 宏 / 安装包类扩展名。文本源码与网页不在拦截范围内，避免误伤。 */
const DANGEROUS_EXT_RE =
  /\.(?:exe|msi|msp|msu|bat|cmd|com|pif|scr|vbs|vbe|jse|wsf|wsh|ps1|psm1|psd1|hta|jar|jnlp|reg|lnk|dll|sys|drv|cpl|scf|gadget|library-ms|dmg|pkg|app|deb|rpm|apk|ipa|docm|xlsm|pptm|dotm|xlam|xlsb|xltm|potm|ppam|iso|img|vhd|vhdx)$/i;

const DANGEROUS_MIME_RE =
  /^(?:application\/(?:x-msdownload|x-msdos-program|x-msi|x-winexe|x-java-archive|java-archive|vnd\.microsoft\.portable-executable|x-sh|x-bat|x-vbscript)|text\/(?:vbscript|jscript))$/i;

/** 明确安全的内容类型，即便 MIME 是 octet-stream 也不拦 */
const SAFE_EXT_RE =
  /\.(?:mp4|m4v|webm|mov|mkv|avi|flv|mp3|m4a|aac|flac|ogg|wav|jpe?g|png|gif|webp|avif|bmp|svg|pdf|txt|csv|json|xml|zip|rar|7z|gz|tar|m3u8|mpd|ts|srt|ass|vtt|html?|css|js|ts|md|docx|xlsx|pptx|epub)$/i;

export function evaluateDownload(filename = "", mime = "", options = {}) {
  if (!options.blockDangerousDownloads) return { block: false, reason: "" };
  const name = String(filename || "")
    .split(/[\\/]/)
    .pop()
    .split(/[?#]/)[0];
  if (DANGEROUS_EXT_RE.test(name)) return { block: true, reason: "可执行文件 / 脚本 / 安装包" };
  if (!SAFE_EXT_RE.test(name) && DANGEROUS_MIME_RE.test(String(mime || ""))) {
    return { block: true, reason: "可执行 MIME 类型" };
  }
  return { block: false, reason: "" };
}

// ---------------------------------------------------------------------------
// 八、统计口径
// ---------------------------------------------------------------------------

export const STAT_KEYS = [
  "tracker",
  "tracking-params",
  "third-party-cookie",
  "referer",
  "permission",
  "download",
  "cross-site-form",
  "cross-site-post",
  "third-party",
  "fingerprint",
  "outbound",
  "client-data",
];

export function emptyStats() {
  return Object.fromEntries(STAT_KEYS.map((k) => [k, 0]));
}

export const STAT_LABELS = {
  tracker: "追踪请求",
  "tracking-params": "追踪参数",
  "third-party-cookie": "第三方 Cookie",
  referer: "Referer 裁剪",
  permission: "权限拒绝",
  download: "危险下载",
  "cross-site-form": "跨站密码表单",
  "cross-site-post": "跨站外发",
  "third-party": "第三方资源",
  fingerprint: "指纹读取",
  outbound: "外发通道",
  "client-data": "客户端标识",
};
