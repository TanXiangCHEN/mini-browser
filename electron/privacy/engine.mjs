/**
 * 主进程隐私防护引擎。
 *
 * 职责：会话级请求/响应头净化、追踪请求拦截、权限裁决、危险下载拦截、
 * WebRTC IP 策略、主世界脚本注入、统计与配置持久化。
 *
 * 刻意不 import electron：ses / fromId / broadcast 全部由 main.mjs 注入，
 * 这样策略与判定逻辑能脱离 Chromium 单独验证，也避免循环依赖。
 *
 * 与去广告共存的关键约束：Electron 的 webRequest 每个事件只允许一个 listener，
 * 再次注册会「替换」前一个。onBeforeRequest 已被 adblock 占用，所以本引擎
 * 只暴露 beforeRequest(details) 供 main.mjs 在既有 listener 内调用；
 * onBeforeSendHeaders / onHeadersReceived 目前无人注册，由本引擎独占。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { isMainProcessRequest } from "../grabber/netguard.mjs";
import {
  normalizePolicy,
  policyWithPreset,
  OPTION_KEYS,
  LEVEL_PRESETS,
  LEVEL_LABELS,
  OPTION_LABELS,
  DEFAULT_LEVEL,
  TRACKER_HOSTS,
  TRACKER_PATH_RES,
  VERIFICATION_HOSTS,
  isVerificationHost,
  DEFAULT_VERIFICATION_FRIENDLY_HOSTS,
  isVerificationFriendlyHost,
  isThirdParty,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
  evaluateRequest,
  permissionsFor,
  evaluateDownload,
  emptyStats,
  STAT_KEYS,
  STAT_LABELS,
  NEVER_ALLOWED,
  buildClientHintHeaders,
  NAVIGATION_REFERRER_SOURCES,
  HISTORY_LENGTH_RANGE,
  navigationTrailMode,
} from "./policy.mjs";

const require = createRequire(import.meta.url);
const { buildMainWorldSource } = require("./inject.cjs");

const POLICY_FILE = "privacy.json";
const STATS_FILE = "privacy-stats.json";
const BROADCAST_MIN_GAP = 400;

/**
 * 真实设备上常见的 CPU 线程数。刻意排除 2 与 6 这类少见值，
 * 也排除 32 以上（桌面浏览器里极少），避免随机到一个"太特别"的数反而好认。
 */
const CORE_CHOICES = [4, 8, 12, 16];
/** deviceMemory 规范只允许这几个档位，不能随便给数字 */
const MEMORY_CHOICES = [4, 8, 16];
/** 常见桌面分辨率（宽, 高, dpr）。成对给出，避免拼出不存在的组合 */
const SCREEN_CHOICES = [
  [1920, 1080, 1],
  [2560, 1440, 1],
  [1366, 768, 1],
  [1536, 864, 1.25],
  [2560, 1600, 1],
  [3840, 2160, 1.5],
];

function pickOne(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * 生成一份「本次会话固定」的指纹画像。
 *
 * 三条内部自洽约束（缺一条就会让伪装比不伪装更可疑）：
 *  1. screen 不得小于**当前真实窗口**——否则就是台物理上不存在的设备；
 *  2. availHeight 必须小于 screenHeight，差值落在任务栏合理区间（24..80）；
 *  3. cores / memory 成对出现且落在规范允许的档位（deviceMemory 只有 0.25/0.5/1/2/4/8）。
 *
 * @param {{ minWidth?: number, minHeight?: number }} need 当前窗口至少要占多大
 */
function buildSessionProfile(need = {}) {
  const minW = Math.max(1024, Number(need.minWidth) || 0);
  const minH = Math.max(600, Number(need.minHeight) || 0);

  // 先筛掉"装不下当前窗口"的分辨率，再从剩下的里随机
  const usable = SCREEN_CHOICES.filter(([w, h]) => w >= minW && h >= minH);
  const [scrW, scrH, dpr] = pickOne(usable.length ? usable : [[1920, 1080, 1]]);

  const cores = pickOne(CORE_CHOICES);
  // 内存与核数稍微联动：低核配大内存不常见。仅做温和约束，不追求强相关。
  const memPool = cores <= 4 ? [4, 8] : cores <= 8 ? [8, 16] : [16];
  const memory = pickOne(memPool);

  // 任务栏占位：24..80 之间随机，且保证不到 screenHeight 的一半
  const taskbar = 24 + Math.floor(Math.random() * 57);
  const availH = scrH - taskbar;

  // DNT：真实浏览器里「开启 / 未设置」各有大量用户，固定成一种反而是特征。
  // GPC 与 DNT 独立随机（现实中两者并不同步）。
  const dnt = Math.random() < 0.5 ? "1" : null;
  const gpc = Math.random() < 0.35;

  /**
   * 导航轨迹画像（P3）：来源与历史深度同属一份画像，必须一起随机、一起固定。
   *
   * 直达（来源为空）时 history.length 必须浅——真实浏览器里新标签直达深度就是 1~3，
   * 配一个 12 就成了「没有来源却浏览过 12 页」的矛盾体。
   */
  const referrer = pickOne(NAVIGATION_REFERRER_SOURCES);
  const [minDepth, maxDepth] = HISTORY_LENGTH_RANGE;
  const historyLength = referrer
    ? minDepth + Math.floor(Math.random() * (maxDepth - minDepth + 1))
    : 1 + Math.floor(Math.random() * 3);

  return {
    cores,
    memory,
    screenWidth: scrW,
    screenHeight: scrH,
    availHeight: availH,
    devicePixelRatio: dpr,
    doNotTrack: dnt,
    gpc,
    referrer,
    historyLength,
    /** 供自检与 UI 展示：这份画像是本次会话固定的 */
    generatedAt: Date.now(),
  };
}

/**
 * 打开 CDP 的 Page 域。
 *
 * ★ 为什么必须加超时上限：webContents 还没有任何文档（渲染进程尚未创建）时，
 *   `Page.enable` 会**无限期挂起**。若在这里死等，后面的
 *   `Page.addScriptToEvaluateOnNewDocument` 就被拖到真实导航之后 ——
 *   首次导航就拿不到指纹补丁，导致「请求头说 Google Chrome、页内却说 Chromium」
 *   的自相矛盾（Cloudflare Turnstile 判定伪装客户端的主要手段）。
 *   CDP 命令本身会留在队列里，超时后继续发后续命令即可，不影响最终生效。
 */
function enablePageDomain(dbg, timeoutMs = 1200) {
  return Promise.race([
    Promise.resolve(dbg.sendCommand("Page.enable")).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/** 给 CDP 命令加超时上限：渲染进程未创建时某些命令会无限挂起，不能死等 */
function withTimeout(promise, timeoutMs = 2000, fallback = undefined) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
  ]);
}

export function createPrivacyEngine({
  ses,
  dir,
  fromId,
  broadcast = () => {},
  getViews = () => [],
  profileNeed = () => ({}),
  permissionGate = null,
  chromeMajor = 156,
  chromeFull = "",
}) {
  /**
   * 当前绑定的会话。可以换（rebindSession）：无痕分区必须与主分区享受同一套防护，
   * 否则"隐私模式"会变成"无防护模式"——那比不给无痕窗口更糟。
   */
  let boundSes = ses;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const policyPath = join(dir, POLICY_FILE);
  const statsPath = join(dir, STATS_FILE);

  function readJson(path, fallback) {
    try {
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
    } catch {
      return fallback;
    }
  }
  function writeJson(path, value) {
    try {
      writeFileSync(path, JSON.stringify(value, null, 2), "utf8");
      return true;
    } catch (err) {
      console.warn(`[privacy] 写入失败：${err?.message ?? err}`);
      return false;
    }
  }

  let policy = normalizePolicy(readJson(policyPath, null));
  const savedStats = readJson(statsPath, null);
  let stats = emptyStats();
  if (savedStats && typeof savedStats === "object") {
    for (const k of STAT_KEYS) if (Number.isFinite(savedStats[k])) stats[k] = savedStats[k];
  }
  /** 最近一次选择的预设，setOption 后据此判断「是否还是某个预设」 */
  let baseLevel = LEVEL_PRESETS[policy.level] ? policy.level : DEFAULT_LEVEL;
  /** wcId -> CDP script identifier，切换策略时要先移除旧脚本 */
  const injectedScripts = new Map();
  let injectionOk = true;
  let lastBroadcast = 0;
  let broadcastTimer = null;

  // -------------------------------------------------------------------------
  // 状态与持久化
  // -------------------------------------------------------------------------

  function total() {
    return STAT_KEYS.reduce((sum, k) => sum + (stats[k] || 0), 0);
  }

  function getState() {
    return {
      enabled: policy.enabled,
      level: policy.level,
      levelLabel: LEVEL_LABELS[policy.level] || policy.level,
      options: { ...policy.options },
      optionKeys: [...OPTION_KEYS],
      optionLabels: { ...OPTION_LABELS },
      levels: Object.keys(LEVEL_PRESETS).map((key) => ({ key, label: LEVEL_LABELS[key] })),
      stats: { ...stats },
      statLabels: { ...STAT_LABELS },
      total: total(),
      injected: injectionOk,
      injectedViews: injectedScripts.size,
      trackerHostCount: TRACKER_HOSTS.length,
      // 指纹画像摘要（不含具体数值，避免把"我伪装成什么"也变成可枚举信息）
      profile: {
        // 供 UI 说明「本次会话是一份随机身份，重启后会变」
        fixed: true,
        // 自检用：确认画像已生成且自洽
        sane: isProfileSane(sessionProfile),
      },
      // 导航轨迹策略摘要：只报模式，不报假来源 URL 和 history.length 的具体数值
      navigationTrail: navigationTrailMode(policy.level, policy.options),
    };
  }

  /** 自洽性检查：不满足任意一条就说明伪装有破绽 */
  function isProfileSane(p) {
    if (!p || typeof p !== "object") return false;
    if (!(p.cores > 0) || CORE_CHOICES.indexOf(p.cores) < 0) return false;
    if (MEMORY_CHOICES.indexOf(p.memory) < 0) return false;
    if (!(p.screenWidth > 0) || !(p.screenHeight > 0)) return false;
    if (!(p.availHeight > 0) || p.availHeight >= p.screenHeight) return false;
    if (p.screenHeight - p.availHeight > 80) return false;
    if (p.doNotTrack !== null && p.doNotTrack !== "1") return false;
    if (typeof p.gpc !== "boolean") return false;
    if (NAVIGATION_REFERRER_SOURCES.indexOf(p.referrer) < 0) return false;
    const [minDepth, maxDepth] = HISTORY_LENGTH_RANGE;
    if (!(p.historyLength >= 1) || p.historyLength > maxDepth) return false;
    // 直达却历史很深（或反之）都是可被页面自比对出来的矛盾
    if (!p.referrer && p.historyLength > 3) return false;
    if (p.referrer && p.historyLength < minDepth) return false;
    return true;
  }

  function savePolicy() {
    writeJson(policyPath, policy);
  }

  // 统计落在内存里累加；高频拦截若每次同步写盘会拖慢网络请求，故 1.5s 合并一次，
  // 退出时由 main.mjs 调 flushStats 兜底。
  let statsSaveTimer = null;
  function saveStats() {
    if (statsSaveTimer) return;
    statsSaveTimer = setTimeout(() => {
      statsSaveTimer = null;
      writeJson(statsPath, stats);
    }, 1500);
  }
  function flushStats() {
    if (statsSaveTimer) {
      clearTimeout(statsSaveTimer);
      statsSaveTimer = null;
    }
    writeJson(statsPath, stats);
  }

  function scheduleBroadcast() {
    const now = Date.now();
    const emit = () => {
      lastBroadcast = Date.now();
      broadcast(getState());
    };
    if (now - lastBroadcast >= BROADCAST_MIN_GAP) {
      if (broadcastTimer) {
        clearTimeout(broadcastTimer);
        broadcastTimer = null;
      }
      emit();
    } else if (!broadcastTimer) {
      broadcastTimer = setTimeout(() => {
        broadcastTimer = null;
        emit();
      }, BROADCAST_MIN_GAP);
    }
  }

  /** 统计只记类别与次数，绝不记录 URL / Cookie / 表单内容 */
  function note(kind, count = 1) {
    if (!STAT_KEYS.includes(kind)) kind = "outbound";
    stats[kind] = (stats[kind] || 0) + count;
    saveStats();
    scheduleBroadcast();
  }

  function resetStats() {
    stats = emptyStats();
    flushStats();
    broadcast(getState());
    return getState();
  }

  /** 顶层 URL：webRequest 的 details 不带 tab URL，用 webContentsId 反查当前导航地址 */
  function contextFor(details) {
    if (isMainProcessRequest(details.webContentsId)) {
      return { mainProcess: true, topUrl: "", thirdParty: false, requestUrl: details.url || "" };
    }
    let topUrl = "";
    try {
      const wc = typeof fromId === "function" ? fromId(details.webContentsId) : null;
      if (wc && !wc.isDestroyed?.()) topUrl = wc.getURL() || "";
    } catch {
      /* 视图刚销毁时忽略 */
    }
    return {
      mainProcess: false,
      topUrl,
      thirdParty: topUrl ? isThirdParty(details.url, topUrl) : false,
      requestUrl: details.url || "",
    };
  }

  // -------------------------------------------------------------------------
  // 网络层：由 main.mjs 的 onBeforeRequest 调用 + 本引擎独占的两个监听器
  // -------------------------------------------------------------------------

  function beforeRequest(details) {
    if (!policy.enabled) return null;
    const ctx = contextFor(details);
    if (ctx.mainProcess) return null; // 主进程抓片 / 规则更新不受影响
    const verdict = evaluateRequest(details, ctx, policy.options);
    if (!verdict) return null;
    if (verdict.cancel) note(verdict.reason === "third-party" ? "third-party" : verdict.reason);
    else if (verdict.redirectURL) note("tracking-params");
    return verdict;
  }

  function installWebRequest() {
    boundSes.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
      try {
        if (!policy.enabled || isMainProcessRequest(details.webContentsId)) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }
        const ctx = contextFor(details);
        const o = policy.options;
        /**
         * 验证服务请求：Cookie / Referer / DNT 一律不动
         * （剥第三方 Cookie、改 Referer、加 DNT 都会干扰验证会话判定），
         * 但 **UA-CH 头必须照样对齐** —— 见下面 clientHints 的说明：
         * Turnstile 会对比「请求头 vs 页内 navigator.userAgentData」，
         * 若头里没有 Chrome 品牌而页内伪装成 Chrome，验证必然判为伪装客户端。
         */
        if (isVerificationHost(ctx.requestUrl)) {
          const hints = buildClientHintHeaders(chromeMajorVersion());
          const hdrs = { ...(details.requestHeaders || {}) };
          for (const [name, value] of Object.entries(hints)) {
            const k = Object.keys(hdrs).find((x) => x.toLowerCase() === name.toLowerCase());
            if (k) hdrs[k] = value;
            else hdrs[name] = value;
          }
          callback({ requestHeaders: hdrs });
          return;
        }
        const friendly = isVerificationFriendlyHost(ctx.requestUrl);
        const r = sanitizeRequestHeaders(details.requestHeaders || {}, {
          thirdParty: ctx.thirdParty,
          requestUrl: ctx.requestUrl,
          stripThirdPartyCookies: o.stripThirdPartyCookies,
          trimReferer: o.trimReferer,
          // 伪造导航来源只在顶层文档生效；验证友好站点走既有裁剪，不打假来源。
          // profileReferrer 是页内 document.referrer 的同一个真相源，两侧永不矛盾。
          trailMode: friendly ? "off" : navigationTrailMode(policy.level, policy.options),
          profileReferrer: sessionProfile.referrer,
          navigation: details.resourceType === "mainFrame",
          /**
           * 验证友好宿主站点：页内注入已不再改写 navigator.doNotTrack /
           * globalPrivacyControl / navigator.languages（见 inject.cjs 的 GENTLE 分支），
           * 请求头必须同步「不动」——否则会出现「头发了 DNT:1 / Sec-GPC:1，
           * 页内却报 null / undefined」的自相矛盾，比不加头更可疑。
           */
          sendDnt: o.sendDnt && !isVerificationFriendlyHost(ctx.requestUrl),
          // 与注入脚本报出的 navigator.languages 对齐；验证友好站点保留 Chromium 原生值
          alignLanguage:
            o.antiFingerprint && !isVerificationFriendlyHost(ctx.requestUrl)
              ? "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
              : null,
          // DNT / GPC 与页内 navigator.doNotTrack / globalPrivacyControl 同源：
          // 真相源是会话画像，两侧永远一致（画像决定发不发，页内就报不报）
          dntValue: sessionProfile.doNotTrack,
          gpcValue: sessionProfile.gpc,
          // 请求头层的 UA-CH 与页内 UA-CH 对齐（Electron 默认根本不发这些头）
          clientHints: o.antiFingerprint ? buildClientHintHeaders(chromeMajorVersion()) : null,
        });
        for (const a of new Set(r.actions)) note(a);
        callback({ requestHeaders: r.headers });
      } catch (err) {
        callback({ requestHeaders: details.requestHeaders });
        console.warn(`[privacy] 请求头处理异常，已原样放行：${err?.message ?? err}`);
      }
    });

    boundSes.webRequest.onHeadersReceived({ urls: ["<all_urls>"] }, (details, callback) => {
      try {
        if (!policy.enabled || isMainProcessRequest(details.webContentsId)) {
          callback({ responseHeaders: details.responseHeaders });
          return;
        }
        const ctx = contextFor(details);
        // 验证服务响应原样放行：注入 Permissions-Policy / 改 Referrer-Policy 可能干扰验证。
        if (isVerificationHost(ctx.requestUrl)) {
          callback({ responseHeaders: details.responseHeaders });
          return;
        }
        const o = policy.options;
        const r = sanitizeResponseHeaders(details.responseHeaders || {}, {
          thirdParty: ctx.thirdParty,
          stripThirdPartyCookies: o.stripThirdPartyCookies,
          denySensitivePermissions: o.denySensitivePermissions,
        });
        for (const a of new Set(r.actions)) note(a);
        callback({ responseHeaders: r.headers });
      } catch (err) {
        callback({ responseHeaders: details.responseHeaders });
        console.warn(`[privacy] 响应头处理异常，已原样放行：${err?.message ?? err}`);
      }
    });
  }

  // -------------------------------------------------------------------------
  // 权限 / 下载 / 站点数据
  // -------------------------------------------------------------------------

  function permissionAllowed(permission) {
    if (!policy.enabled) return true; // 总开关关掉后交回「原浏览器行为」的放宽集合
    if (NEVER_ALLOWED.has(permission)) return false;
    return permissionsFor(policy.options).has(permission);
  }

  function installPermissions() {
    // 有运行时询问层时，静态策略只负责「确定放行 / 确定拒绝」，
    // 敏感权限转交 gate 弹提示并按站点记忆；没有 gate 时保持旧行为。
    if (permissionGate) {
      boundSes.setPermissionRequestHandler((wc, permission, callback, details) => {
        permissionGate.handle({ wc, permission, callback, details });
      });
      boundSes.setPermissionCheckHandler((wc, permission, origin, details) =>
        permissionGate.check({ wc, permission, origin, details }),
      );
      return;
    }
    boundSes.setPermissionRequestHandler((_wc, permission, callback) => {
      const ok = permissionAllowed(permission);
      if (!ok) note("permission");
      callback(ok);
    });
    boundSes.setPermissionCheckHandler((_wc, permission) => permissionAllowed(permission));
  }

  function downloadVerdict(filename, mime) {
    if (!policy.enabled) return { block: false, reason: "" };
    const v = evaluateDownload(filename, mime, policy.options);
    if (v.block) note("download");
    return v;
  }

  /** 清空所有站点数据（Cookie / localStorage / IndexedDB / 缓存 / ServiceWorker） */
  async function clearSiteData() {
    await ses.clearStorageData({
      storages: [
        "cookies",
        "localstorage",
        "indexdb",
        "websql",
        "filesystem",
        "shadercache",
        "serviceworkers",
        "cachestorage",
      ],
      quotas: ["temporary", "persistent", "syncable"],
    });
    return { ok: true };
  }

  /**
   * 「退出后清空」用启动标记实现：Electron 退出阶段来不及 await 异步清理，
   * 改为在下次启动、会话尚未加载任何页面时执行，数据仍不会跨会话留存。
   */
  function consumeClearOnStart() {
    const raw = readJson(policyPath, null);
    if (!raw || raw.clearPending !== true || !policy.options.clearOnQuit) return;
    raw.clearPending = false;
    writeJson(policyPath, raw);
    return clearSiteData().catch(() => ({ ok: false }));
  }
  function markClearOnQuit() {
    if (!policy.enabled || !policy.options.clearOnQuit) return;
    const raw = readJson(policyPath, { ...policy });
    raw.clearPending = true;
    writeJson(policyPath, raw);
  }

  // -------------------------------------------------------------------------
  // 主世界注入（CDP）与 WebRTC 策略
  // -------------------------------------------------------------------------

  /**
   * Chrome 主版本：由 main.mjs 传入（与 UA 头、页内 UA-CH 同一个真相源）。
   * 三处必须永远一致：UA 头 / UA-CH 请求头 / 页内 navigator.userAgentData。
   */
  function chromeMajorVersion() {
    return parseInt(chromeMajor, 10) || 156;
  }

  /**
   * Chrome 完整版本（156.0.8078.100）：页内高熵 UA-CH 用。
   * 必须与 UA 头里的版本逐字节一致；真实 Chrome 的构建号/补丁号恒非零，
   * 写成 156.0.0.0 属于一眼可识破的伪造特征。
   */
  function chromeFullVersion() {
    const raw = String(chromeFull || "").trim();
    if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return raw;
    return `${chromeMajorVersion()}.0.0.0`;
  }

  /**
   * 会话指纹画像：创建引擎时生成一次，整个进程生命周期内固定。
   * 所有标签、所有页面读到的都是同一份——页内多次读取一致，才不会自相矛盾。
   * 只有在「关闭再重新开启反指纹」时才重新生成（相当于换了一次身份）。
   */
  let sessionProfile = buildSessionProfile(profileNeed());
  function regenerateProfile(need) {
    sessionProfile = buildSessionProfile(need || profileNeed());
    return sessionProfile;
  }

  function sourceText() {
    return buildMainWorldSource({
      ...policy.options,
      trackerHosts: TRACKER_HOSTS,
      trackerPathSources: TRACKER_PATH_RES.map((r) => r.source),
      verificationHosts: VERIFICATION_HOSTS,
      verificationFriendlyHosts: DEFAULT_VERIFICATION_FRIENDLY_HOSTS,
      profile: sessionProfile,
      // 导航轨迹档位：页内 document.referrer / history.length 与请求头共用同一份画像
      trailMode: navigationTrailMode(policy.level, policy.options),
      // Chrome 主版本：与 UA 头、UA-CH 请求头同源，三处永远说同一个版本
      chromeMajor: chromeMajorVersion(),
      // Chrome 完整版本：页内高熵 UA-CH 的 uaFullVersion / fullVersionList 用
      chromeFull: chromeFullVersion(),
    });
  }

  function applyWebrtc(wc) {
    try {
      wc.setWebRTCIPHandlingPolicy(
        policy.enabled && policy.options.blockWebrtcLocalIp ? "disable_non_proxied_udp" : "default",
      );
    } catch {
      /* 老内核没有该方法时忽略，网络层判定仍然生效 */
    }
  }

  // 多个标签几乎同时创建时会有并发的 refresh；串行化，避免 A 把 B 刚注册的脚本移除
  let injectionChain = Promise.resolve();
  function refreshInjection() {
    injectionChain = injectionChain
      .then(() => doRefreshInjection())
      .catch((err) => {
        console.warn(`[privacy] 注入刷新异常：${err?.message ?? err}`);
      });
    return injectionChain;
  }

  async function doRefreshInjection() {
    const source = sourceText();
    const wantInject = policy.enabled && policy.options.antiFingerprint;
    for (const wc of getViews()) {
      if (!wc || wc.isDestroyed?.()) continue;
      applyWebrtc(wc);
      const id = wc.id;
      const dbg = wc.debugger;
      if (!dbg) continue;
      const old = injectedScripts.get(id);
      if (old) {
        try {
          if (dbg.isAttached())
            await withTimeout(
              dbg.sendCommand("Page.removeScriptToEvaluateOnNewDocument", { identifier: old }),
              1500,
            );
        } catch {
          /* 视图已卸载 */
        }
        injectedScripts.delete(id);
      }
      if (!wantInject) continue;
      try {
        if (!dbg.isAttached()) dbg.attach("1.3");
        // ★ 关键顺序：先发「注册脚本」命令，再开 Page 域（见 injectInto 的说明）
        const res = await withTimeout(
          dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
            source,
            runImmediately: false,
          }),
          5000,
        );
        if (res?.identifier) injectedScripts.set(id, res.identifier);
        await enablePageDomain(dbg);
        injectionOk = !!res?.identifier;
      } catch (err) {
        injectionOk = false;
        console.warn(`[privacy] 主世界注入失败（视图 ${id}）：${err?.message ?? err}`);
      }
    }
    scheduleBroadcast();
  }

  /**
   * 新建标签时调用：立刻应用 WebRTC 策略并注入主世界脚本，返回可等待的 Promise。
   *
   * 这里必须**只针对本视图**注入，不能走 refreshInjection()：
   * 后者是全局遍历 + 串行链，多个标签同时创建时会互相排队；而 `tab:navigate`
   * 只等 800ms 兜底，排队一长就可能在注入完成前 loadURL，表现为「反指纹偶发不生效」
   * （实测 5 次里有 1 次 dnt 为空、cores=16）。改成直接注入本视图后，等待语义是确定的。
   */
  function attachToWebContents(wc) {
    applyWebrtc(wc);
    return injectInto(wc).then(() => {
      scheduleBroadcast();
    });
  }

  /** 只对一个 webContents 做注入；幂等（先移除旧脚本再添加） */
  async function injectInto(wc) {
    if (!wc || wc.isDestroyed?.()) return false;
    const dbg = wc.debugger;
    if (!dbg) return false;
    const wantInject = policy.enabled && policy.options.antiFingerprint;
    const id = wc.id;
    const old = injectedScripts.get(id);
    if (old) {
      try {
        if (dbg.isAttached())
          await withTimeout(
            dbg.sendCommand("Page.removeScriptToEvaluateOnNewDocument", { identifier: old }),
            1500,
          );
      } catch {
        /* 视图已卸载 */
      }
      injectedScripts.delete(id);
    }
    if (!wantInject) return false;
    try {
      if (!dbg.isAttached()) dbg.attach("1.3");
      /**
       * ★ 关键顺序：必须**先发注册命令**，再开 Page 域。
       *
       * Page.enable 在渲染进程还没创建（webContents 还没有任何文档）时会挂起，
       * 早先的写法先 await Page.enable，导致注册命令被拖到真实导航之后 ——
       * 首屏就完全拿不到指纹补丁，页面仍是原生 Chromium 指纹
       * （实测：Not:A-Brand/8 + Chromium/156），而请求头层却已经伪装成
       * Google Chrome + Not-A.Brand 99 —— 「头 vs 页内」自相矛盾，
       * Cloudflare Turnstile 正是靠交叉校验这一点判定伪装客户端。
       *
       * 先发注册命令时，它会在渲染进程初始化阶段被处理，
       * 页面**第一个内联脚本**就已经读到补丁后的指纹（实测通过）。
       * 整个过程不需要任何额外导航，因此也不会与页面的 loadURL 抢导航。
       */
      const res = await withTimeout(
        dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
          source: sourceText(),
          // 关键：新建标签时文档可能已经开始加载，runImmediately=true 才能保证
          // 脚本在「当前这个文档」里也执行一次，而不是只等下一次导航。
          runImmediately: true,
        }),
        5000,
      );
      if (res?.identifier) injectedScripts.set(id, res.identifier);
      // Page 域只是后续 removeScript 等命令需要，开不开都不影响本次注入
      await enablePageDomain(dbg);
      injectionOk = !!res?.identifier;
      return !!res?.identifier;
    } catch (err) {
      injectionOk = false;
      console.warn(`[privacy] 主世界注入失败（视图 ${id}）：${err?.message ?? err}`);
      return false;
    }
  }

  function detachWebContents(wcId) {
    injectedScripts.delete(wcId);
  }

  // -------------------------------------------------------------------------
  // 配置变更
  // -------------------------------------------------------------------------

  function applyChanges(next, { reinject = true } = {}) {
    policy = normalizePolicy({ enabled: next.enabled, level: baseLevel, options: next.options });
    savePolicy();
    installPermissions();
    if (reinject) void refreshInjection();
    broadcast(getState());
    return getState();
  }

  function setEnabled(enabled) {
    // 重新开启时换一份身份：相当于"关掉浏览器再打开"。
    // 不换的话，同一份随机画像会跨会话复用，反而又变成可追踪的稳定标识。
    if (enabled && !policy.enabled) regenerateProfile();
    return applyChanges({ enabled: !!enabled, options: policy.options });
  }

  function setLevel(level) {
    if (!Object.prototype.hasOwnProperty.call(LEVEL_PRESETS, level)) return getState();
    baseLevel = level;
    const next = policyWithPreset(policy, level);
    return applyChanges({ enabled: policy.enabled, options: next.options });
  }

  function setOption(key, value) {
    if (!OPTION_KEYS.includes(key) || typeof value !== "boolean") return getState();
    const options = { ...policy.options, [key]: value };
    // 与某个预设完全一致时自动回到该预设标签，否则显示「自定义」
    const matched = Object.keys(LEVEL_PRESETS).find((lv) =>
      OPTION_KEYS.every((k) => options[k] === LEVEL_PRESETS[lv][k]),
    );
    if (matched) baseLevel = matched;
    return applyChanges({ enabled: policy.enabled, options });
  }

  // -------------------------------------------------------------------------
  // 初始化
  // -------------------------------------------------------------------------

  installWebRequest();
  installPermissions();
  savePolicy();
  const pendingClear = consumeClearOnStart();

  return {
    getState,
    note,
    resetStats,
    flushStats,
    setEnabled,
    setLevel,
    setOption,
    beforeRequest,
    downloadVerdict,
    permissionAllowed,
    clearSiteData,
    markClearOnQuit,
    attachToWebContents,
    detachWebContents,
    refreshInjection,
    /** 把一个新会话纳入同一套防护（无痕分区用）。重复调用安全：会覆盖同名监听器。 */
    rebindSession(nextSes) {
      if (!nextSes || nextSes === boundSes) return false;
      boundSes = nextSes;
      installWebRequest();
      installPermissions();
      return true;
    },
    boundSession: () => boundSes,
    policyOptions: () => ({ ...policy.options }),
    isEnabled: () => policy.enabled,
    /** 供启动流程等待（清空站点数据必须在首个页面加载前完成） */
    ready: Promise.resolve(pendingClear),
  };
}
