/**
 * Electron 主进程：真浏览器外壳（纯 ESM JS，零构建步骤）。
 *
 * 与 Web 模式的唯一区别是「渲染载体」：iframe → WebContentsView（真 Chromium 视图）。
 * UI（index.html 的标签栏 / 地址栏 / omnibox 下拉）完全复用，通过 preload 暴露的
 * window.omnibox API 切换行为。
 *
 * 为什么检索引擎不在本进程内直接 import：
 *   src/recall 依赖 better-sqlite3（原生模块），Electron 的 ABI 与 Node 不同，
 *   需要 electron-rebuild 才能用。这里改为拉起本地引擎子进程（demo/server.ts），
 *   UI 继续走 HTTP —— 与 Web 模式同一条通道，且 UI 本身已有引擎离线的降级路径。
 *
 * 关键约束：WebContentsView 是原生层，永远盖在 UI 之上，所以必须按内容区
 * (#stage) 的实际矩形设置 bounds，并在窗口 resize / UI 布局变化时同步。
 */
import {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  shell,
  Menu,
  MenuItem,
  session,
  screen,
  dialog,
  webContents,
  clipboard,
  desktopCapturer,
} from "electron";
import * as nodeFs from "node:fs";
import { join, dirname, basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import https from "node:https";
import http from "node:http";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  statSync,
  unlinkSync,
  readdirSync,
  rmdirSync,
} from "node:fs";
import { createAdblockEngine } from "./adblock/engine.mjs";
import { backupOnVersionChange } from "./adblock/backup.mjs";
import {
  parseHls,
  parseDash,
  pickVariant,
  isPlaylistUrl,
  isSegmentUrl,
  isMediaFile,
  isMediaSegmentUrl,
  isDisguisedSegmentCandidate,
  isVideoContentType,
  hasUsableMediaSegment,
  classifyMediaBuffer,
  isSafeMediaBuffer,
  mediaBodyLabel,
  groupSegmentUrls,
  detectSegmentKind,
  orderSegments,
  concatListText,
  ffmpegConcatArgs,
  ffmpegMuxArgs,
  ffmpegRemuxArgs,
  safeStreamName,
} from "./grabber/stream.mjs";
import {
  extractBiliRef,
  isBiliVideoPage,
  fetchWbiKeys,
  buildBiliManifest,
  parseDashFromPlayurl,
  pickQuality,
} from "./grabber/bilibili.mjs";
import {
  isMainProcessRequest,
  shouldFallbackToNode,
  progressNote,
  nodeHttpsBuffer,
  nodeHttpsBufferWithRetry,
  isEdgeBlackhole,
  refererForChromium,
  raceWithHedge,
  noteChromiumFailure,
  noteChromiumSuccess,
  noteChromiumLatency,
  chromiumHedgeMs,
  chromiumLooksUnreliable,
  chromiumCircuitOpen,
  createHostGate,
  withHardTimeout,
} from "./grabber/netguard.mjs";
import {
  classifyStreamFailure,
  describeFreshness,
  httpStatusOf,
  STREAM_STALE_MS,
} from "./grabber/stream-diagnosis.mjs";
import { aesSegmentPlan, assertAes128Key, decryptAes128Segment } from "./grabber/aes128.mjs";
import {
  refreshSignedUrl,
  refreshUrlList,
  findFreshPlaylist,
  refreshLabel,
} from "./grabber/freshness.mjs";
import {
  createPlaybackCache,
  segmentCacheKey,
  cacheBodyAllowed,
  MAX_SEGMENT_CACHE_BYTES,
} from "./grabber/playback-cache.mjs";
import { createMediaRelay, shouldRelayRequest } from "./grabber/media-relay.mjs";
import {
  mergeHosts,
  normalizeHosts,
  hostMatches,
  buildPac,
  toPacUrl,
  toProxyRules,
  parseProxyUrl,
} from "./proxy/pac.mjs";
import { CAPTURE_PROTOCOL, parseCaptureUrl, makeCaptureUrl } from "./grabber/protocol.mjs";
import { createPrivacyEngine } from "./privacy/engine.mjs";
import {
  createSitePermissionStore,
  createPermissionGate,
  classifyPermission,
} from "./permissions.mjs";
import { createReputationEngine } from "./reputation/engine.mjs";
import { registerUpdateIpc, isStoreBuild } from "./update-center.mjs";
import { sourceCandidates } from "./update-channel.mjs";
import { registerProductivity } from "./p1/main-wire.mjs";
import { reportRendererGone } from "./p3/main-wire.mjs";
import { markSessionCrash, consumeSessionCrash, cleanupStalePdfPreviews } from "./session/restore.mjs";
import { createPdfPreview } from "./print/preview.mjs";
import { registerAccount } from "./account/register.mjs";
import { createTranslator } from "./translate/translator.mjs";
import { createTranslateServer, newEndpointToken } from "./translate/server.mjs";
import { createAgentBridge } from "./agent/bridge.mjs";
import { createRoundtableGroups } from "./roundtable/groups.mjs";
import { createRoundtableHub } from "./roundtable/hub.mjs";
// D0-04 桌面操作受控控制面：审计 + 可验证急停 + 动作白名单；默认关闭，仅可信 UI 可开启。
import { createDesktopController } from "./desktop/controller.mjs";
import { registerRealRunners } from "./desktop/runners.mjs";
import { createDesktopAgent } from "./desktop/agent-adapter.mjs";
import { isWithinDir } from "./download-cleanup.mjs";
import { createPerfCollector } from "./perf/collector.mjs";
import { createStartupMeter } from "./perf/startup.mjs";
import { createReaderEngine, humanize as humanizeReader } from "./reader/engine.mjs";
// 自检 / 端到端验证（约占主进程 31%，只在特定环境变量下执行）
import { downloadCleanupE2E } from "./selftest/download-cleanup-e2e.mjs";
import { perfSampleRun, perfStandaloneE2E } from "./selftest/perf-e2e.mjs";
import { translateStandaloneE2E } from "./selftest/translate-e2e.mjs";
import { adblockSelfTest } from "./selftest/adblock-e2e.mjs";
import { agentStandaloneE2E } from "./selftest/agent-e2e.mjs";
import { grabberE2E } from "./selftest/grabber-e2e.mjs";
import { selfTest } from "./selftest/self-test.mjs";
import { waitUiReady } from "./selftest/common.mjs";
import { createAgentActions } from "./agent/actions.mjs";
import { HUD_SOURCE, hudCall } from "./agent/hud.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const APP_HTML = join(ROOT, "index.html");
const OMNIBOX_BASE = "http://localhost:4321";
/**
 * 内容视图专用 preload（document_start 注入）：去广告 + 资源拷贝。
 * 沙箱化 preload 不支持相对 require，两个职责必须合并在同一文件里。
 */
const CONTENT_PRELOAD = join(HERE, "grabber", "content-preload.cjs");

/**
 * 纯 Chrome UA（去掉 Electron/版本标识）。
 *
 * 为什么必须是「纯 Chrome」：Chromium 默认 UA 里带 "Electron/<版本>"，
 * Cloudflare Turnstile / reCAPTCHA / 各类风控都会据此判定「非浏览器」直接拦，
 * 表现为挑战框一直转圈或直接报 Verification failed。
 *
 * 为什么版本号必须与内核对齐：UA 里的 Chrome 主版本与 UA-CH（navigator.userAgentData）
 * 必须同源。Electron 45.3.2 内置 Chromium 156，所以 UA 与 UA-CH 都必须是 156。
 * 升级 Electron 换 Chromium 大版本后必须同步这里与 inject.cjs 里的 UA-CH 兜底值，
 * 否则会出现「UA 说 156、UA-CH 说 157」这种自相矛盾（比不改更可疑）。
 * security:check 对这条有硬断言。
 */
const CHROME_MAJOR =
  parseInt(String(process.versions.chrome || "").split(".")[0] || "156", 10) || 156;
/**
 * 完整内核版本（如 156.0.8078.100）。
 *
 * 用途仅限 **UA-CH 高熵值**（navigator.userAgentData 的 uaFullVersion /
 * fullVersionList）。实测真 Chrome 157 → 157.0.8103.51，是真实完整版本。
 * 这些值必须是真实完整版本：写成 156.0.0.0 属于一眼可识破的伪造特征。
 */
const CHROME_FULL = (() => {
  const raw = String(process.versions.chrome || "").trim();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return raw;
  const p = raw.split(".");
  return `${CHROME_MAJOR}.${Number(p[1] || 8078)}.${Number(p[2] || 100)}.${Number(p[3] || 0)}`;
})();
/**
 * UA 头与页面 navigator.userAgent 用的是**缩减版本号** `Chrome/156.0.0.0`。
 *
 * 这里必须注意与 UA-CH 的区别：Chrome 自 v110 起对 UA 做了版本缩减
 * （UA Reduction Spec），真实 Chrome 的 UA 字符串里构建号与补丁号就是 0 ——
 * 实测 Chrome 157 的 navigator.userAgent = "… Chrome/157.0.0.0 Safari/537.36"，
 * 而同一浏览器的 UA-CH uaFullVersion 却是真实的 "157.0.8103.51"。
 * 所以：UA 用 .0.0.0（与真 Chrome 一致），UA-CH 高熵值用完整版本。
 * 两者写反了都是「与真 Chrome 不一致」。
 */
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  `(KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;

/**
 * 全局 UA 兜底必须一起改。
 *
 * 实测（Electron 45.3.2，2026-11）：只调 webContents.setUserAgent 时，顶层页面是干净 UA，
 * 但 **OOPIF 子框架（例如 Turnstile 的 challenges.cloudflare.com iframe）读到的
 * navigator.userAgent 仍是默认值**：
 *   "… omnibox-queryparser/0.0.1 Chrome/156.0.8078.100 Electron/45.3.2 Safari/537.36"
 * 校验 SDK 正好在这个 iframe 里跑，带 Electron 标识的 UA 会被直接判为自动化环境
 * （Turnstile 返回 300010 / challenge failed）。app.userAgentFallback 作用于所有
 * 框架与 Web Worker，是让子框架 UA 保持一致的正确入口。
 */
app.userAgentFallback = CHROME_UA;

/** 复用内容脚本里的纯函数（URL / srcset / 文件名），避免主进程再实现一遍 */
const requireCjs = createRequire(import.meta.url);
const grabberPure = requireCjs("./grabber/content-preload.cjs");
/** 规则中心：configureSession 时创建，所有标签共用一份编译产物 */
let adblock = null;
/** 隐私防护引擎：会话级策略 + 主世界注入，configureSession 时创建 */
let privacy = null;
/** 本地信誉引擎（P0-4）：离线拦截钓鱼 / 恶意软件站点，configureSession 时创建 */
let reputation = null;
/** 站点权限：按站点记住的选择 + 运行时询问闸门（首次 configureSession 时创建） */
let permissionStore = null;
let permissionGate = null;
/**
 * 阅读模式引擎。无状态：每次调用都显式传入目标 webContents，
 * 因为「是否在阅读模式」是每个标签页各自的状态，引擎不该持有"当前页"引用。
 */
const reader = createReaderEngine();

/**
 * 多窗口：每个窗口有自己的一份标签表 / 活动标签 / 内容区矩形 / 遮罩状态。
 *
 * 为什么不直接保留全局 tabViews：一旦开第二个窗口，两个窗口的 tabId 会互相
 * 覆盖、`win` 关掉一个就置空导致另一个窗口的 IPC 全失灵。
 *
 * 这里的做法是「窗口上下文对象」+ 保持 `win` / `tabViews` / `activeTabId` /
 * `stageBounds` / `overlayVisible` 这几个名字**始终指向当前活动窗口的那一份**。
 * 这样既实现了隔离，又不必改动现有 99 处 `win.*` / 30 处 `tabViews` 引用
 * （它们天然就是「操作当前窗口」的语义）。
 */
const windowContexts = new Map(); // webContentsId -> ctx
let activeCtx = null;

function makeContext(win) {
  return {
    win,
    tabViews: new Map(), // tabId -> { id, view, incognito, createdAt, lastActiveAt }
    activeTabId: null,
    stageBounds: { x: 0, y: 88, width: 1280, height: 720 },
    overlayVisible: false,
  };
}

/** 把某个窗口设为「当前窗口」：全局代理量随之切换 */
function focusContext(ctx) {
  if (!ctx) return;
  activeCtx = ctx;
}

/**
 * 找到承载某个内容视图（WebContents）的窗口。
 * 权限提示必须弹在发起请求的标签所属窗口里，而不是「当前活动窗口」——
 * 后台窗口的网页也会请求通知 / 定位，提示跑到另一个窗口上就是错的。
 */
function ctxForWebContents(target) {
  if (!target) return null;
  for (const ctx of windowContexts.values()) {
    for (const entry of ctx.tabViews.values()) {
      if (entry.view?.webContents === target) return ctx;
    }
  }
  return null;
}

/* ---- 以下四个是「当前活动窗口」的代理量，读写都转发到 activeCtx ---- */
let win = null;
let tabViews = new Map();
let activeTabId = null;
let stageBounds = { x: 0, y: 88, width: 1280, height: 720 };
let overlayVisible = false;

/** 从 activeCtx 同步代理量（切换窗口 / 打开新窗口后调用） */
function syncActiveProxy() {
  if (!activeCtx) return;
  win = activeCtx.win;
  tabViews = activeCtx.tabViews;
  activeTabId = activeCtx.activeTabId;
  stageBounds = activeCtx.stageBounds;
  overlayVisible = activeCtx.overlayVisible;
}

/** 把代理量的最新值写回 activeCtx（切走窗口前 / 关键状态变更后调用） */
function flushActiveProxy() {
  if (!activeCtx) return;
  activeCtx.tabViews = tabViews;
  activeCtx.activeTabId = activeTabId;
  activeCtx.stageBounds = stageBounds;
  activeCtx.overlayVisible = overlayVisible;
}

/**
 * 性能采集：仅 OMNIBOX_PERF=1 时启用，普通启动不建目录、不绑事件、不写文件。
 * 用 OMNIBOX_PERF_LABEL 给样本分组（baseline / after），配合 scripts/perf-baseline.mjs
 * 做「大样本 + 噪声带」对照，不对单次耗时下结论。
 */
const perf = createPerfCollector({
  userDataDir: () => app.getPath("userData"),
  env: process.env,
  label: process.env.OMNIBOX_PERF_LABEL || "run",
});
/**
 * 启动三段埋点（同 perf 开关，默认零开销）。
 * 只记录「进程起点 → app ready → 窗口创建 → UI 首帧」，不参与功能逻辑。
 * 注意：第一段 ready 的打点在 app.whenReady() 回调里，不在模块顶层——
 * 顶层此时 app 还没 ready，打出来的时间是错的。
 */
const startupMeter = createStartupMeter({
  userDataDir: () => app.getPath("userData"),
  env: process.env,
});
/**
 * 首帧探针的抗节流开关（只在埋点开启时加，正常启动不受影响）。
 *
 * 为什么需要：Chromium 在窗口「不可见」时会把 `requestAnimationFrame` 完全停掉。
 * 而"不可见"在生产机器上很常见——锁屏、显示器休眠、远程桌面断开/最小化。
 * 实测：同一台机器上，桌面正常合成时首帧 350ms；显示器休眠后 rAF 一次都不回调，
 * 探针只能等到 30s 超时，门禁报出来的却是「启动变慢」——这是**测不出来**被误读成**变差了**。
 *
 * 关掉后台/遮挡节流后，窗口即使没被真正显示也会按前台帧率出帧，测量口径才稳定。
 *
 * 只在 `OMNIBOX_STARTUP_PROBE=1`（连测启动的探针进程）里开：普通浏览必须保留
 * 「后台标签按标签节流」的行为（P0-C 的设计），否则多开标签的功耗与 CPU 全变。
 */
if (process.env.OMNIBOX_STARTUP_PROBE === "1") {
  app.commandLine.appendSwitch("disable-background-timer-throttling");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
}
/** 后台保活开关：OMNIBOX_KEEP_BACKGROUND=1 恢复「所有标签永不节流」的旧行为 */
const KEEP_ALL_BACKGROUND = process.env.OMNIBOX_KEEP_BACKGROUND === "1";
/**
 * 自检 / 采样模式一律保持全速：不少既有 e2e 依赖 MutationObserver 在固定等待
 * 窗口内完成（例如去广告的动态插入广告清理），后台节流会让它们假失败。
 */
const SELFTEST_MODE = Object.entries(process.env).some(
  ([k, v]) => /^OMNIBOX_/.test(k) && /(TEST|E2E|SELFTEST|SAMPLE)/.test(k) && v === "1",
);
/** 下载进度广播的最小间隔（与整片拷贝的 400ms 节流保持一致） */
const DOWNLOAD_PROGRESS_MS = 400;

/** 下载追踪：id -> { item, filename, path, url, received, total, startTime, lastTime, lastReceived, state } */
let downloadSeq = 0;
const downloads = new Map();

// --- 资源拷贝工具 -----------------------------------------------------------
/** 配置落在 userData/grabber.json，与 adblock 规则一样跨升级保留 */
let grabberConfig = null;
let grabSeq = 0;
/** 候选面板里的分片组 id -> { urls, kind, ts }（只在内存，不落盘） */
const streamGroups = new Map();
/** 已发起、等待 will-download 配对的拷贝记录 */
const pendingGrabs = [];
/**
 * 页面加载过程中观察到的媒体请求（纯内存，最多 240 条）。
 * 现代视频站基本用 blob:/MSE，页面里拿不到直链；拖视频时靠这份清单反查真实地址。
 */
const mediaSightings = [];

// --- 播放期字节缓存（「长期有效」第 2 期）--------------------------------------
/**
 * 缓存落在 userData/playback-cache，跨会话保留，7 天 / 2 GiB 上限自动淘汰。
 * 存的是「解密前的原始网络字节」，AES-128 密文分片也能复用；密钥仍只在内存。
 * E2E 用 OMNIBOX_CACHE_DIR 指到临时目录，不污染用户缓存。
 */
let playbackCache = null;
function getPlaybackCache() {
  if (playbackCache) return playbackCache;
  const dir = process.env.OMNIBOX_CACHE_DIR || join(app.getPath("userData"), "playback-cache");
  playbackCache = createPlaybackCache(dir, {
    maxBytes: Number(process.env.OMNIBOX_CACHE_MAX_BYTES) || 0,
    ttlMs: Number(process.env.OMNIBOX_CACHE_TTL_MS) || 0,
  });
  return playbackCache;
}
/** 完成提示里标出有多少片没走网络，让用户能确认确实命中了缓存 */
function cacheLabel(stats) {
  const hits = Number(stats?.hits) || 0;
  return hits ? ` · 缓存复用 ${hits} 片` : "";
}

/**
 * onCompleted 之后把播放器刚取到的分片镜像一份到本机。
 * Electron 的 webRequest 不提供响应体，且 onBeforeRequest 已被 adblock 独占；
 * 这里用同一会话即时 GET 一次（此刻签名必然有效），并发限制 2，失败只静默跳过，
 * 绝不阻塞或改变页面请求。主进程自己的抓片请求不带 webContentsId，必须跳过，
 * 否则镜像请求完成又会触发 onCompleted，形成自激循环。
 */
const MIRROR_CONCURRENCY = 2;
const PLAYBACK_MIRROR_TIMEOUT_MS = 15000;
const mirrorQueued = new Set();
const mirrorFailures = new Map();
const mirrorQueue = [];
let mirrorActive = 0;
let mirrorSuccesses = 0; // 只统计 onCompleted 镜像成功，不含整片拷贝的回写
const mirrorEnabled = process.env.OMNIBOX_CACHE_MIRROR !== "0";

/** 镜像单片；供 onCompleted 队列与 selfTest 直接调用，返回是否写入了缓存 */
function mirrorMediaSegment(url, wcId = -1) {
  const u = String(url || "");
  if (!mirrorEnabled || !isHttpUrl(u)) return Promise.resolve(false);
  if (isPlaylistUrl(u) || !isMediaSegmentUrl(u)) return Promise.resolve(false);
  if (!(isSegmentUrl(u) || isMediaFile(u))) return Promise.resolve(false);
  const key = segmentCacheKey(u);
  const cache = getPlaybackCache();
  if (!key || cache.has(key) || mirrorQueued.has(key)) return Promise.resolve(false);
  if ((mirrorFailures.get(key) || 0) >= 2) return Promise.resolve(false);
  mirrorQueued.add(key);
  return (async () => {
    try {
      const { buffer } = await fetchSessionBuffer(
        u,
        { wcId },
        {
          timeoutMs: PLAYBACK_MIRROR_TIMEOUT_MS,
          stage: "边播边缓存",
          // 镜像不参与双通道竞速：它只是后台锦上添花，跟播放器的请求叠加会
          // 加倍打到 CDN 上（实测被限流的 CDN 会因此更慢）。
          noRace: true,
        },
      );
      // 只缓存原始网络字节：加密流留给 forEachSegment 的 decrypt 处理。
      // 清单 / 错误页 / 图片不进缓存，避免把脏字节固化下来。
      if (
        !buffer.length ||
        buffer.length > MAX_SEGMENT_CACHE_BYTES ||
        !cacheBodyAllowed(classifyMediaBuffer(buffer))
      )
        return false;
      const ok = cache.put(key, buffer, { host: hostOf(u) });
      if (ok) mirrorSuccesses += 1;
      return ok;
    } catch (err) {
      mirrorFailures.set(key, (mirrorFailures.get(key) || 0) + 1);
      console.warn(
        `[grabber] 播放期镜像跳过：${shortUrl(u)} · ${String(err?.message || err).slice(0, 80)}`,
      );
      return false;
    } finally {
      mirrorQueued.delete(key);
    }
  })();
}

function pumpMirrorQueue() {
  while (mirrorActive < MIRROR_CONCURRENCY && mirrorQueue.length) {
    const item = mirrorQueue.shift();
    mirrorActive += 1;
    void mirrorMediaSegment(item.url, item.wcId)
      .catch(() => false)
      .finally(() => {
        mirrorActive -= 1;
        pumpMirrorQueue();
      });
  }
}

function queuePlaybackMirror(details) {
  if (isMainProcessRequest(details?.webContentsId)) return; // 防止镜像请求自激
  const status = Number(details?.statusCode) || 0;
  if (status < 200 || status >= 300) return; // 403 / 404 不镜像
  const url = String(details?.url || "");
  const key = segmentCacheKey(url);
  if (!key || mirrorQueued.has(key) || (mirrorFailures.get(key) || 0) >= 2) return;
  mirrorQueue.push({ url, wcId: details.webContentsId ?? -1 });
  if (mirrorQueue.length > 120) mirrorQueue.splice(0, mirrorQueue.length - 120);
  pumpMirrorQueue();
}

/**
 * 外部浏览器经 minibrowser:// 投回的抓取意图。
 * pendingAutoOpen 存「目标 URL / 同 host」→ 页面加载完自动弹出候选面板。
 * pendingLaunchUrl 存「窗口尚未就绪时排队的目标」，createWindow 后再开标签。
 */
const pendingAutoOpen = new Set();
let pendingLaunchUrl = null;

/**
 * 能力开关（默认安全，显式开启才放宽）。
 * - OMNIBOX_ALLOW_INSECURE_TLS=1：放行自签名/企业 MITM 证书站点；
 * - OMNIBOX_ALLOW_FILE=1        ：允许地址栏打开本地 file:// 页面。
 * 二者只应在本机可信环境使用；放行证书等于关闭 TLS 身份验证。
 */
const ALLOW_INSECURE_TLS = process.env.OMNIBOX_ALLOW_INSECURE_TLS === "1";
const ALLOW_LOCAL_FILE = process.env.OMNIBOX_ALLOW_FILE === "1";

function isHttpUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

/** 顶层导航单一真相源：UI 与主进程共用同一套协议判定，避免规则漂移 */
function canNavigate(u) {
  if (typeof u !== "string" || !u) return false;
  if (isHttpUrl(u)) return true; // 任意站点（含内网 / 本地 IP）
  if (/^view-source:https?:\/\//i.test(u)) return true; // 右键「查看页面源码」
  if (/^about:blank$/i.test(u)) return true; // OAuth 空白弹窗
  if (ALLOW_LOCAL_FILE && /^file:\/\//i.test(u)) return true; // dev 开关
  return false; // javascript: / data: / 自定义协议一律拒绝
}

/** 允许交给系统处理的外部协议白名单；其余静默拒绝（自定义协议有 RCE 风险） */
function isSafeExternal(u) {
  return typeof u === "string" && /^(mailto:|tel:|https?:\/\/)/i.test(u);
}

/**
 * UI 窗口自身的可信地址判定（单一真相源）。
 *
 * 为什么必须有这一层：preload 挂在 BrowserWindow 上，对该 webContents 的**每一次导航**都生效。
 * 若 UI 被导航到任意页面（拖入本地 html、页面里被植入的 location 跳转等），那个页面就会
 * 继承 preload.cjs 暴露的全部 IPC 能力（agent 令牌、更新源、保险库、下载打开……）。
 * 因此 UI 窗口只允许停留在自己的 index.html，其余导航一律拦截并转成新标签。
 */
function isUiOwnUrl(u) {
  if (typeof u !== "string" || !u) return false;
  try {
    const target = new URL(u);
    if (target.protocol !== "file:") return false;
    // 同一文件（含 hash / query）才算自己；路径比较统一小写以适配 Windows
    const norm = (p) =>
      decodeURIComponent(p || "")
        .replace(/\\/g, "/")
        .toLowerCase();
    return (
      norm(target.pathname) === norm(new URL("file://" + APP_HTML.replace(/\\/g, "/")).pathname)
    );
  } catch {
    return false;
  }
}

/**
 * IPC 调用方来源校验：只接受 UI 自己的 webContents + index.html 帧。
 *
 * 88 个 handler 在改造前全部不校验 event.senderFrame；一旦 UI 被导航到不可信页面，
 * 那些 handler 就成了该页面的「浏览器控制 API」。这里给出统一入口，
 * 供敏感域（agent / update / vault / 下载打开）复用。
 * 返回值：{ ok: true } 或 { ok: false, error }。
 *
 * allowContent=true 时额外允许「本项目自己创建的内容视图」——用在划词翻译这类
 * 必须由网页侧 preload 发起、且只返回公开词典释义的接口上。
 */
function assertTrustedSender(event, { allowContent = false } = {}) {
  try {
    const frame = event?.senderFrame;
    if (!frame || frame.isDestroyed?.()) return { ok: false, error: "untrusted sender" };
    const senderWcId = event?.sender?.id;
    if (senderWcId === undefined || senderWcId === null)
      return { ok: false, error: "untrusted sender" };

    const uiWcId = win && !win.isDestroyed() ? win.webContents.id : null;
    if (uiWcId !== null && senderWcId === uiWcId) {
      // UI 自己的帧还必须停在 index.html（防止 UI 被导航走）
      if (isUiOwnUrl(frame.url || "")) return { ok: true };
      return { ok: false, error: "untrusted sender" };
    }
    if (allowContent) {
      const isOurs = [...tabViews.values()].some((e) => {
        try {
          return e.view.webContents.id === senderWcId;
        } catch {
          return false;
        }
      });
      if (isOurs) return { ok: true };
    }
    return { ok: false, error: "untrusted sender" };
  } catch (err) {
    return { ok: false, error: "untrusted sender: " + String(err?.message ?? err) };
  }
}

/** 被拒调用的统一返回：不同类型让 UI 能区分「拒绝」与「空结果」 */
const DENY_OBJ = { ok: false, error: "untrusted sender" };
const DENY_NULL = null;
const DENY_FALSE = false;
const DENY_TRUE = true;
const DENY_ZERO = 0;
const DENY_ARR = [];

/** 已登记为「本进程产生」的下载文件路径，用于 download:open / reveal 的路径收敛 */
const trustedFilePaths = new Set();

function normalizeBounds(b) {
  const x = Math.max(0, Math.round(Number(b?.x) || 0));
  const y = Math.max(0, Math.round(Number(b?.y) || 0));
  const width = Math.max(0, Math.round(Number(b?.width) || 0));
  const height = Math.max(0, Math.round(Number(b?.height) || 0));
  return { x, y, width, height };
}

/**
 * 后台标签是否要保持全速。
 * AI 驾驶模式开启时外部 AI 可能切换并操作后台标签，此时全部保速；
 * OMNIBOX_KEEP_BACKGROUND=1 可一键恢复「永不节流」的旧行为。
 */
function shouldKeepAlive() {
  if (KEEP_ALL_BACKGROUND || SELFTEST_MODE) return true;
  try {
    return !!agent?.isEnabled?.();
  } catch {
    return false;
  } // agent 尚未初始化时按不保活
}

/**
 * 安全取 webContents：标签可能已被 destroyView 解引用（entry.view = null）。
 * 所有「异步 / 事件回调里读标签」的地方都必须走这里，否则关闭标签后会抛
 * `Cannot read properties of undefined (reading 'isDestroyed')`。
 */
function wcOf(entry) {
  const wc = entry && entry.view ? entry.view.webContents : null;
  if (!wc || wc.isDestroyed?.()) return null;
  return wc;
}

/** 按内容区矩形摆放当前活动视图，其余隐藏并允许 Chromium 对后台页降速 */
function layoutActiveView() {
  if (!win) return;
  const keep = shouldKeepAlive();
  for (const [tabId, entry] of tabViews) {
    const active = tabId === activeTabId && !overlayVisible;
    if (active) {
      entry.view.setBounds(stageBounds);
      entry.view.setVisible(true);
      // 被激活即刷新"最后访问时间"，休眠计时从这里重新算
      entry.lastActiveAt = Date.now();
    } else {
      entry.view.setVisible(false);
    }
    const wc = wcOf(entry);
    if (wc && !wc.isDestroyed?.() && typeof wc.setBackgroundThrottling === "function") {
      try {
        wc.setBackgroundThrottling(!(active || keep));
      } catch {
        /* 视图正在销毁 */
      }
    }
  }
}

/**
 * 后台标签休眠：长时间未访问的后台标签释放 WebContents，只留 UI 侧的 URL，
 * 再次激活时由 syncStage 的 needsLoad 路径重建视图。
 *
 * 为什么需要：每个标签都是一整个 Chromium 渲染进程（几十到几百 MB）。
 * 开十几个标签后内存会持续上涨，而其中大部分是"看了就不再动"的页面。
 *
 * 三条硬性豁免（休眠它们会造成用户可感知的功能中断）：
 *  1. 正在出声的（音乐/视频在播）；
 *  2. 正在加载中的（还没加载完就回收等于白加载）；
 *  3. 全局保活开关打开时（OMNIBOX_KEEP_BACKGROUND=1 或 AI 驾驶模式）整个休眠停用。
 */
const HIBERNATE_AFTER_MS = Math.max(
  60_000,
  Number(process.env.OMNIBOX_HIBERNATE_MS) || 30 * 60_000,
);
let hibernateTimer = null;

function hibernateIdleTabs() {
  if (!win || shouldKeepAlive()) return { hibernated: 0, skipped: "keep-alive" };
  const now = Date.now();
  let count = 0;
  for (const [tabId, entry] of [...tabViews.entries()]) {
    if (tabId === activeTabId) continue;
    const wc = wcOf(entry);
    if (!wc || wc.isDestroyed?.()) continue;
    // 豁免：出声中 / 加载中 / 有未完成的下载式活动
    let audible = false;
    try {
      audible = wc.isCurrentlyAudible();
    } catch {
      /* 忽略 */
    }
    if (audible) continue;
    try {
      if (wc.isLoading()) continue;
    } catch {
      /* 忽略 */
    }
    const last = entry.lastActiveAt || entry.createdAt || now;
    if (now - last < HIBERNATE_AFTER_MS) continue;
    // 记录 URL 后销毁；UI 侧 tab 对象保留，激活时会重新加载
    entry.hibernatedUrl = (() => {
      try {
        return wc.getURL();
      } catch {
        return "";
      }
    })();
    try {
      win.contentView.removeChildView(entry.view);
    } catch {
      /* 已移除 */
    }
    try {
      wc.close();
    } catch {
      /* 已销毁 */
    }
    tabViews.delete(tabId);
    count += 1;
    sendToUI("omnibox:tab-hibernated", { tabId, url: entry.hibernatedUrl });
  }
  return { hibernated: count };
}

function startHibernateLoop() {
  if (hibernateTimer) clearInterval(hibernateTimer);
  // 每分钟检查一次；休眠阈值本身是分钟级，检查频率无需更高
  hibernateTimer = setInterval(() => {
    try {
      hibernateIdleTabs();
    } catch (err) {
      console.warn(`[hibernate] 检查异常：${err?.message ?? err}`);
    }
  }, 60_000);
  if (hibernateTimer.unref) hibernateTimer.unref();
}

function sendToUI(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// 资源拷贝：配置 / 媒体请求嗅探 / 原文件下载
// ---------------------------------------------------------------------------

const MIME_EXT = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-m4v": ".m4v",
  "application/octet-stream": ".bin",
};

function defaultGrabberDir() {
  return join(app.getPath("downloads"), "MiniBrowser-Copies");
}

/**
 * 拷贝栏停靠位置（视口左上角像素），null 表示用默认右下角。
 * 只接受有限数字，防止脏配置把悬浮栏定位到 NaN / 屏外。
 */
function cleanDockPos(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

function getGrabberConfig() {
  if (grabberConfig) return grabberConfig;
  try {
    const raw = JSON.parse(readFileSync(join(app.getPath("userData"), "grabber.json"), "utf8"));
    grabberConfig = {
      enabled: !!raw.enabled,
      dir: typeof raw.dir === "string" ? raw.dir : "",
      // 拾取模式：自有 pointer 拖放，B 站 / 抖音式自定义播放器必须靠它
      picker: typeof raw.picker === "boolean" ? raw.picker : true,
      // 拷贝栏拖动后的停靠位置（全局共享，不写第三方网页的 localStorage）
      dockPos: cleanDockPos(raw.dockPos),
    };
  } catch {
    grabberConfig = { enabled: false, dir: "", picker: true, dockPos: null };
  }
  return grabberConfig;
}

function saveGrabberConfig(patch) {
  grabberConfig = { ...getGrabberConfig(), ...patch };
  try {
    const file = join(app.getPath("userData"), "grabber.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(grabberConfig, null, 2), "utf8");
  } catch (err) {
    console.warn(`[grabber] 配置写入失败（本次仍生效）：${err?.message ?? err}`);
  }
  return grabberConfig;
}

/** 保存目录：不存在时按需创建，返回绝对路径 */
function grabberDir() {
  const target = getGrabberConfig().dir || defaultGrabberDir();
  try {
    mkdirSync(target, { recursive: true });
  } catch {
    /* 下载时会再报错 */
  }
  return target;
}

function safeFilename(name) {
  return (
    basename(String(name || "download"))
      .replace(/[\\/:*?"<>|]/g, "_")
      .slice(0, 160) || "download"
  );
}

/** CDN 常返回无扩展名的文件名，用响应 MIME 补齐 */
function withExtension(name, mime, kind) {
  if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
  const main = String(mime || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return name + (MIME_EXT[main] || (kind === "video" ? ".mp4" : ".jpg"));
}

function broadcastToViews(channel, payload) {
  for (const { view } of tabViews.values()) {
    try {
      const wc = view.webContents;
      if (!wc.isDestroyed()) wc.send(channel, payload);
    } catch {
      /* 视图销毁中 */
    }
  }
}

/**
 * 遍历 WebContents 的 frame 树（含 iframe / 嵌套 iframe）。
 * WebFrameMain.frames 只含直接子 frame，必须自己递归。
 */
function eachContentFrame(wc, cb) {
  const walk = (frame, depth) => {
    if (!frame || depth > 6) return;
    cb(frame);
    for (const child of frame.frames || []) walk(child, depth + 1);
  };
  try {
    walk(wc.mainFrame, 0);
  } catch {
    /* 视图销毁 / frame 树重建 */
  }
}

/**
 * 给每个子 frame 注入资源拷贝桥脚本。
 *
 * 实测（Electron 45.3.2）：sandbox:true + nodeIntegrationInSubFrames:false 下，
 * preload 只在主 frame 运行，跨域 iframe 里没有任何注入；强行开启
 * nodeIntegrationInSubFrames 会直接让渲染进程崩溃。所以只能用主进程的
 * WebFrameMain.executeJavaScript 把自包含桥脚本送进子 frame 主世界，
 * 由它 postMessage 回主 frame 的 preload 统一保存。
 *
 * 幂等：桥脚本首行检查 window.__mbFrameBridge，重复注入无副作用。
 */
function injectFrameBridges(wc) {
  if (!wc || wc.isDestroyed() || !getGrabberConfig().enabled) return;
  const src = grabberPure.FRAME_BRIDGE_SOURCE;
  if (!src) return;
  eachContentFrame(wc, (frame) => {
    if (frame === wc.mainFrame) return;
    try {
      const p = frame.executeJavaScript(src);
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      /* frame 尚未就绪：dom-ready / did-frame-navigate / 动态插入时会再补 */
    }
  });
}

/** 在去广告判定之前记录媒体请求；只存内存，不落盘、不上报 */
function maybeRecordMedia(details) {
  const url = String(details?.url || "");
  if (!isHttpUrl(url)) return;
  const type = String(details?.resourceType || "");
  // 只认「路径里」带媒体扩展名或明确分片序号模式的地址。B 站 / 抖音的埋点上报
  // 端点（data.bilibili.com/log/web?...）会在 query 里内嵌一个 .m4s 链接作为上报
  // 参数，若用整条 URL 做扩展名匹配就会误判成真实分片，导致「整片拷贝」去下载一个
  // 根本不是媒体的地址并失败。isMediaFile / isSegmentUrl 已把判定锚定到路径。
  if (!(isMediaFile(url) || isSegmentUrl(url))) return;
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    /* 忽略 */
  }
  pushMediaSighting({ url, host, type, wcId: details.webContentsId ?? -1 });
}

/**
 * 写入一条媒体观察：同一 webContents 内对同一 URL 去重并刷新时间戳。
 * 去重很关键——抖音分片会重复请求、签名刷新会产生多条同 URL 记录，
 * 不去重会让候选列表出现十几条一模一样的项。
 */
function pushMediaSighting({ url, host, type, wcId, contentType = "" }) {
  const now = Date.now();
  const hit = mediaSightings.find((s) => s.url === url && s.wcId === wcId);
  if (hit) {
    hit.ts = now;
    if (contentType) hit.contentType = contentType;
    return;
  }
  mediaSightings.push({ url, host, ts: now, wcId, type, contentType });
  if (mediaSightings.length > 240) mediaSightings.splice(0, 60);
}

/**
 * 响应到达后按 Content-Type 补记「无扩展名」的视频地址（抖音 / YouTube / 通用 CDN）。
 *
 * 为什么需要它：maybeRecordMedia 只认 URL 路径里的扩展名或分片序号。抖音视频地址
 * 形如 https://v26-web.douyinvod.com/xxxx/video/tos/...?a=xxx，路径里没有 .mp4，
 * 于是被整批漏掉，候选面板只剩一句「未检测到视频地址」。而这些响应的
 * Content-Type 是 video/mp4 或 application/vnd.apple.mpegurl，是可靠得多的信号。
 *
 * 挂在既有的 onCompleted 监听里（Electron 每事件只允许一个 listener；
 * onHeadersReceived / onBeforeSendHeaders 已被隐私引擎独占，不能另起监听）。
 * onCompleted 的 details 含 responseHeaders / statusCode / resourceType
 * （已对照 electron.d.ts 确认）。只记 2xx，跳过主进程自发请求防止自激。
 */
function recordMediaByResponse(details) {
  if (isMainProcessRequest(details?.webContentsId)) return;
  const status = Number(details?.statusCode) || 0;
  if (status < 200 || status >= 300) return;
  const url = String(details?.url || "");
  if (!isHttpUrl(url)) return;
  const headers = details?.responseHeaders || {};
  let contentType = "";
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === "content-type") {
      contentType = String(Array.isArray(v) ? v[0] : v || "");
      break;
    }
  }
  if (!isVideoContentType(contentType)) return;
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    return;
  }
  pushMediaSighting({
    url,
    host,
    type: String(details?.resourceType || "media"),
    wcId: details.webContentsId ?? -1,
    contentType,
  });
}

/**
 * 把视频地址提炼成人能看懂的短标签。
 * 旧版按钮直接截断整条 URL，B 站 / 抖音 URL 的前半段几乎完全相同，
 * 于是十几行候选看起来一模一样，用户根本分不出哪个是想要的视频。
 */
function streamLabel(url, host) {
  let pathname = String(url || "");
  try {
    pathname = new URL(url).pathname;
  } catch {
    /* 忽略 */
  }
  const parts = pathname.split("/").filter(Boolean);
  let file = parts[parts.length - 1] || host || "视频";
  try {
    file = decodeURIComponent(file);
  } catch {
    /* 保留原样 */
  }
  const short = file.length > 30 ? file.slice(0, 29) + "…" : file;
  const ext = (/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(pathname) || [, ""])[1].toLowerCase();
  const format =
    ext === "m3u8"
      ? "HLS 清单"
      : ext === "mpd"
        ? "DASH 清单"
        : ext === "ts"
          ? "TS 分片"
          : /^m4[sf]$/.test(ext)
            ? "fMP4 分片"
            : ext
              ? ext.toUpperCase() + " 文件"
              : "视频地址";
  // B 站 DASH 的轨道 / 清晰度常是 5~6 位数字（30280.m4s、/30080/seg-1.m4s），
  // 用它当「轨道编号」比截断 URL 更容易区分视频轨与音频轨。
  const nums =
    parts
      .slice(-3)
      .join("/")
      .match(/\d{4,6}/g) || [];
  const track = nums.length ? `#${nums[nums.length - 1]}` : "";
  return { short, format, track };
}

/** 拖到 blob 视频时给页面列出可选的真实地址：本视图优先、直链优先、近 15 分钟 */
function streamCandidatesFor(wcId) {
  const now = Date.now();
  const seen = new Set();
  const recent = [...mediaSightings].reverse().filter((s) => now - s.ts < 15 * 60 * 1000);
  const ordered = [
    ...recent.filter((s) => s.wcId === wcId),
    ...recent.filter((s) => s.wcId !== wcId),
  ];
  const observed = new Set(ordered.map((s) => s.url)).size;
  // 带签名的分片地址通常只活几分钟；候选窗口却放宽到 15 分钟，用户「先播放、
  // 过一会儿再点虚线框」拿到的很可能已是一串 403 / 404。把每个地址的年龄回给 UI，
  // 让面板明确提示「先重新播放几秒」，而不是让用户对着 0 B 猜原因。
  const tsByUrl = new Map();
  for (const s of ordered) if (!tsByUrl.has(s.url)) tsByUrl.set(s.url, s.ts);
  const latestTs = recent.length ? recent.reduce((m, s) => Math.max(m, s.ts), 0) : 0;
  const freshness = describeFreshness(latestTs, now);
  const out = [];
  for (const s of ordered) {
    if (seen.has(s.url)) continue;
    seen.add(s.url);
    const ct = String(s.contentType || "").toLowerCase();
    // 无扩展名视频（抖音 /video/tos/...、YouTube /videoplayback）：URL 路径判定不了，
    // 但响应 Content-Type 是可靠的视频/清单信号。ctPlaylist 覆盖不带 .m3u8 后缀的清单。
    const ctPlaylist = /mpegurl|dash\+xml/.test(ct);
    const playlist = isPlaylistUrl(s.url) || ctPlaylist;
    const extDirect = /\.(?:mp4|webm|mov|m4v|mkv|avi|flv|ogv)(?:[?#]|$)/i.test(s.url);
    // 只有「确认是视频体、且不是分片」才算无扩展名直链：分片仍交给下面的分组统一表达，
    // 否则抖音一串 fMP4 分片会被逐条列出来，刷屏且单个分片不是完整视频。
    const ctVideo = isVideoContentType(ct) && !ctPlaylist && !isSegmentUrl(s.url);
    const direct = extDirect || ctVideo;
    // 裸分片（*.ts / *.m4s / init.mp4）由下面的「分片组」统一表达：
    // 逐条列出来只会让用户面对十几行名字几乎相同的选项，且单个分片不是完整视频。
    // 以前把 .m4s/.ts 也算「清单」，点它还会走进清单解析并失败。
    if (!playlist && !direct) continue;
    if (!playlist && /\b(?:init|seg|segment|chunk|part)[-_/]?\d*\b/i.test(s.url)) continue;
    const meta = streamLabel(s.url, s.host);
    out.push({
      url: s.url,
      filename: grabberPure.filenameFromUrl(s.url, "video"),
      playlist,
      host: s.host,
      label: meta.short,
      format: meta.format,
      track: meta.track,
      ageSec: Math.max(0, Math.round((now - (tsByUrl.get(s.url) || now)) / 1000)),
      observedTs: tsByUrl.get(s.url) || 0,
    });
    if (out.length >= 12) break;
  }

  // 没有清单时的兜底：把观察到的 m4s / ts 请求按 URL 模板聚成「同一轨」，
  // B 站 DASH 与抖音 MSE 都属于这一类（init + 一串 media 分片）。
  const rawGroups = groupSegmentUrls(ordered.filter((s) => isSegmentUrl(s.url)).map((s) => s.url))
    .filter((g) => g.urls.length >= 2)
    .filter((g) => !g.urls.some((u) => isPlaylistUrl(u))); // 清单组不伪装成分片组候选
  // 图片序列 / 字幕 / 网页地址也可能带 seg-1 之类的序号而被聚成组，但它们不是视频分片。
  // 这种假组以前会顶着「★ 完整视频（推荐）」出现在候选里，点整片拷贝才在
  // onlyMediaSegments 里被剔空报错；这里提前过滤，并把剔除数量回给 UI 作为提示。
  const usableGroups = rawGroups.filter((g) => hasUsableMediaSegment(g.urls));
  const skippedGroups = rawGroups.length - usableGroups.length;
  const groups = usableGroups.slice(0, 6).map((g, i) => {
    const id = `sg-${wcId}-${i}`;
    // observedTs = 这一组最早被观察到的时间。点击时只接受「比它更新」的观察来重放，
    // 否则页面里一条更旧的带签名地址可能反过来覆盖掉刚拿到的新地址。
    const observed = g.urls.map((u) => tsByUrl.get(u) || 0).filter(Boolean);
    const observedTs = observed.length ? Math.min(...observed) : 0;
    streamGroups.set(id, {
      urls: g.urls,
      kind: g.kind,
      ts: now,
      key: g.key,
      wcId,
      observedTs,
    });
    const meta = streamLabel(g.urls.find((u) => !/init/i.test(u)) || g.urls[0], g.host);
    const groupLatest = g.urls.reduce((m, u) => Math.max(m, tsByUrl.get(u) || 0), 0);
    const age = describeFreshness(groupLatest, now);
    // 缓存键忽略签名 query：即使观察早于签名有效期，本地字节仍是可用的。
    // 把「已缓存多少片」回传给面板，用户不必靠重播赌运气。
    const cachePlan = getPlaybackCache().plan(g.urls);
    return {
      id,
      key: g.key,
      kind: g.kind,
      host: g.host,
      count: g.urls.length,
      sample: g.urls[0],
      label: meta.short,
      format: g.kind === "ts" ? "TS 分片" : "fMP4 分片",
      track: meta.track,
      recommended: i === 0,
      ageSec: age.seconds,
      stale: age.stale,
      cached: cachePlan.cached.length,
      cacheTotal: cachePlan.total,
      cacheComplete: cachePlan.complete,
    };
  });
  if (streamGroups.size > 40) {
    for (const [k, v] of streamGroups) {
      if (now - v.ts > 15 * 60 * 1000) streamGroups.delete(k);
      if (streamGroups.size <= 40) break;
    }
  }
  // 只有一个推荐项：分片最多的视频轨 > 清单 > 整片直链，用户不必再猜。
  const best = out.find((c) => c.playlist) || out.find((c) => !c.playlist);
  for (const c of out) c.recommended = !groups.length && c === best;
  return {
    items: out.sort((a, b) => Number(a.playlist) - Number(b.playlist)),
    groups,
    observed,
    skippedGroups,
    freshness,
    staleMs: STREAM_STALE_MS,
    cache: getPlaybackCache().stats(),
  };
}

/** 主进程二次校验：只放行 http(s)、去协议危险的 URL，限制候选数量 */
function normalizeGrabItems(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of items.slice(0, 10)) {
    const url = String(raw?.url || "");
    if (!isHttpUrl(url) || seen.has(url)) continue;
    seen.add(url);
    const kind = raw?.kind === "video" ? "video" : "image";
    out.push({
      url,
      kind,
      label: String(raw?.label || "媒体").slice(0, 40),
      filename: safeFilename(raw?.filename || grabberPure.filenameFromUrl(url, kind)),
    });
  }
  return out.slice(0, 8);
}

function publicGrab(rec) {
  return {
    id: rec.id,
    filename: rec.filename,
    url: rec.url,
    kind: rec.kind,
    pageUrl: rec.pageUrl,
    pageTitle: rec.pageTitle,
    host: rec.host,
    state: rec.state,
    path: rec.path || "",
    size: rec.size || 0,
    time: rec.time,
    attempt: rec.attempt,
  };
}

/**
 * 把主进程内的「整片拷贝」任务镜像到下载面板。
 * 这类任务不经过 will-download（没有 DownloadItem），不镜像的话下载面板永远看不到进度。
 * id 加 `grab-` 前缀避免与真实下载 id 撞车；这类记录标记 synthetic，
 * UI 据此隐藏「暂停 / 取消 / 重试」（对 buffer 下载没有意义）。
 */
function mirrorGrabTask(phase, rec, extra = {}) {
  const id = `grab-${rec.id}`;
  if (phase === "start") {
    sendToUI("omnibox:download", {
      phase: "start",
      id,
      filename: rec.filename,
      path: "",
      url: rec.pageUrl || "",
      synthetic: true,
    });
    return;
  }
  sendToUI("omnibox:download", { phase, id, filename: rec.filename, synthetic: true, ...extra });
}

function consumePendingGrab(url, chain = []) {
  const keys = new Set([url, ...chain].filter(Boolean));
  const idx = pendingGrabs.findIndex((r) => keys.has(r.url));
  return idx < 0 ? null : pendingGrabs.splice(idx, 1)[0];
}

/**
 * 用「页面自己的 WebContents」发起下载：Cookie / UA / 代理与页面一致，
 * 并补 Referer 绕过防盗链。下载仍由 will-download 统一接管，进度进现有下载面板。
 */
function startGrab(wc, payload = {}) {
  const items = normalizeGrabItems(payload.items);
  if (!items.length)
    return { ok: false, error: "没有可用的 http(s) 媒体地址（blob / data 地址不能直接下载）" };
  if (!wc || wc.isDestroyed()) return { ok: false, error: "页面视图已关闭" };

  const pageUrl = isHttpUrl(payload.pageUrl) ? String(payload.pageUrl) : "";
  const first = items.shift();
  let host = "";
  try {
    host = new URL(first.url).host;
  } catch {
    /* 忽略 */
  }

  const rec = {
    id: ++grabSeq,
    url: first.url,
    filename: first.filename,
    kind: first.kind,
    label: first.label,
    pageUrl,
    pageTitle: String(payload.pageTitle || "").slice(0, 120),
    host,
    candidates: items,
    attempt: 1,
    wcId: wc.id,
    state: "starting",
    path: "",
    size: 0,
    time: Date.now(),
  };
  pendingGrabs.push(rec);
  try {
    wc.downloadURL(first.url, pageUrl ? { headers: { Referer: pageUrl } } : undefined);
  } catch (err) {
    const idx = pendingGrabs.indexOf(rec);
    if (idx >= 0) pendingGrabs.splice(idx, 1);
    return { ok: false, error: "发起下载失败：" + (err?.message ?? err) };
  }
  sendToUI("omnibox:grabber-item", { phase: "start", ...publicGrab(rec) });

  // 站点 / 扩展可能直接掐断请求，导致 will-download 永远不触发：超时回收，不留下悬挂记录
  setTimeout(() => {
    const idx = pendingGrabs.indexOf(rec);
    if (idx < 0) return;
    pendingGrabs.splice(idx, 1);
    sendToUI("omnibox:grabber-item", {
      phase: "finish",
      id: rec.id,
      state: "failed",
      note: "下载未开始：地址可能被站点拦截，或需要登录后才能访问",
    });
  }, 12000).unref?.();
  return { ok: true, id: rec.id, filename: rec.filename };
}

/** 首选地址 404 / 返回 HTML 时，自动换下一个候选（原图属性、srcset、大图链接…） */
function retryGrab(rec) {
  const next = rec.candidates.shift();
  if (!next || rec.attempt >= 8) return false;
  const wc = webContents.fromId(rec.wcId);
  if (!wc || wc.isDestroyed()) return false;
  rec.url = next.url;
  rec.filename = next.filename;
  rec.kind = next.kind;
  rec.label = next.label;
  rec.attempt += 1;
  rec.state = "starting";
  pendingGrabs.push(rec);
  try {
    wc.downloadURL(rec.url, rec.pageUrl ? { headers: { Referer: rec.pageUrl } } : undefined);
  } catch {
    const idx = pendingGrabs.indexOf(rec);
    if (idx >= 0) pendingGrabs.splice(idx, 1);
    return false;
  }
  sendToUI("omnibox:grabber-item", {
    phase: "retry",
    ...publicGrab(rec),
    note: `第 ${rec.attempt} 个候选地址`,
  });
  return true;
}

/** 右键菜单：不经过拖放，直接把当前图片 / 视频（或其链接）存成原文件 */
function grabFromContext(wc, params) {
  const src = String(params?.srcURL || "");
  const kind = params?.mediaType === "video" ? "video" : "image";
  const base = { pageUrl: wc.getURL(), pageTitle: wc.getTitle() };
  let items = [];
  if (/^blob:/i.test(src)) {
    const found = streamCandidatesFor(wc.id);
    const direct = found.items
      .filter((c) => !c.playlist)
      .slice(0, 3)
      .map((c) => ({
        url: c.url,
        kind: "video",
        label: "检测到的视频直链",
        filename: c.filename,
      }));
    if (direct.length) return startGrab(wc, { ...base, items: direct });
    // 自定义播放器：没有直链就整片拷贝清单 / 分片组，不再只回「请用外部工具」
    const playlist = found.items.find((c) => c.playlist);
    if (playlist)
      return startStreamGrab(wc, { ...base, url: playlist.url, pageTitle: wc.getTitle() });
    const videoGroup = found.groups[0];
    if (videoGroup) {
      return startStreamGrab(wc, {
        ...base,
        groupId: videoGroup.id,
        audioGroupId: found.groups[1]?.id,
        pageTitle: wc.getTitle(),
      });
    }
    return { ok: false, error: "该视频是分片流媒体，未检测到可保存的原视频地址" };
  } else {
    items.push({
      url: src,
      kind,
      label: "右键菜单",
      filename: grabberPure.filenameFromUrl(src, kind),
    });
    if (isHttpUrl(params?.linkURL)) {
      items.push({
        url: params.linkURL,
        kind,
        label: "链接地址",
        filename: grabberPure.filenameFromUrl(params.linkURL, kind),
      });
    }
  }
  return startGrab(wc, { ...base, items });
}

// --- 流媒体整片拷贝（HLS / DASH / MSE 分片） ---------------------------------

/** 单分片请求超时：60s 太长，签名失效时一个分片就能让整条任务看起来「卡死」 */
const STREAM_SEGMENT_TIMEOUT_MS = 20000;
/** 整片拷贝总上限：分片再多也不能无限等，超时后明确失败并允许重试 */
const STREAM_GRAB_TIMEOUT_MS = 4 * 60 * 1000;
/**
 * 停滞看门狗：任何一路都没有字节返回超过此时间，立即中止并给出明确失败。
 * 与「总预算超时」（4~30 分钟）互补：长视频（分片多）的总预算会被放宽到 30 分钟，
 * 但「首字节前就卡死」或「下到一半突然断流」不该傻等那么久——120 秒足够覆盖
 * 正常分片间隔，又能在 CDN 挂起时快速失败，避免界面一直停在「0 B 已下载」。
 */
const STREAM_STALL_MS =
  Number(process.env.OMNIBOX_STREAM_STALL_MS) > 0
    ? Math.max(1000, Math.floor(Number(process.env.OMNIBOX_STREAM_STALL_MS)))
    : 120 * 1000;
/**
 * 双通道竞速的「并行启动」延迟：Chromium 通道超过这个时间还没结果，
 * 就并行拉起 Node https（CDN 边缘节点不稳时 Chromium 偶尔会挂住）。
 *
 * 实测（2026-11-22，hhls.jfly.xyz / cdnawsgoogle.456311.xyz）：
 *   Chromium 命中时单片 4-48ms；Node https 要 0.9-42s。
 *   串行「等 Chromium 超时(20s) → 再走 Node」单片最坏 35s，
 *   竞速后 ≈ Node 的时间（1-10s）。1.2s 足够区分「Chromium 挂了」和「Chromium 慢但正常」。
 */
const STREAM_HEDGE_MS =
  Number(process.env.OMNIBOX_STREAM_HEDGE_MS) > 0
    ? Math.max(0, Math.floor(Number(process.env.OMNIBOX_STREAM_HEDGE_MS)))
    : 1200;
/**
 * 「Chromium 明显更快」时的 hedge 延迟（毫秒）。
 *
 * 实测（2026-11-22 晚，hhls.jfly.xyz）：Chromium 通道在这个 CDN 上 5-23ms 返回，
 * Node 通道要 2-7 秒甚至挂死。此时用 1200ms 的默认延迟，每个分片都会拉起
 * 一个 Node 请求 —— CDN 请求量直接翻倍，这正是把站点打进限流的元凶。
 * 所以按「速度画像」放大延迟，让 Chromium 独自完成。
 */
const STREAM_HEDGE_SLOW_MS =
  Number(process.env.OMNIBOX_STREAM_HEDGE_SLOW_MS) > 0
    ? Math.max(0, Math.floor(Number(process.env.OMNIBOX_STREAM_HEDGE_SLOW_MS)))
    : 8000;
/**
 * 内存拼接阈值：旧实现把全部分片 Buffer 存进数组再 concat，1000+ 分片会把主进程撑爆，
 * 所以以前直接拒绝「分片过多」。超过此值改走磁盘分段流式拼接（每片落盘即释放）。
 * 环境变量只用于端到端验证把阈值调小，让 3 片 fixture 也覆盖大分片路径。
 */
const STREAM_INLINE_MAX_SEGMENTS =
  Number(process.env.OMNIBOX_STREAM_INLINE_MAX) > 0
    ? Math.floor(Number(process.env.OMNIBOX_STREAM_INLINE_MAX))
    : 800;
/** 硬上限约 3 小时视频（2s 分片），以及磁盘写入保护 */
const STREAM_MAX_SEGMENTS = 6000;
const STREAM_MAX_TOTAL_BYTES = 4 * 1024 ** 3;
/** 运行中的整片任务：id -> { controller, timer, reason }，供「取消」与总超时使用 */
const streamTasks = new Map();

/** ffmpeg 可选：找到就转封装 / 合并音视频；找不到就纯字节拼接（TS / fMP4 仍可播放） */
let ffmpegPath;
function findFfmpeg() {
  if (ffmpegPath !== undefined) return ffmpegPath;
  if (process.env.OMNIBOX_GRABBER_NO_FFMPEG === "1") return (ffmpegPath = "");
  const custom = process.env.OMNIBOX_GRABBER_FFMPEG;
  if (custom && existsSync(custom)) return (ffmpegPath = custom);
  // 不用 `where ffmpeg`：中文 Windows 上它输出 GBK，Node 按 UTF-8 解码会得到乱码路径，
  // existsSync 永远为 false。直接扫 PATH 目录（环境变量本身是正确 Unicode）。
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const raw of String(process.env.PATH || "").split(sep)) {
    const dir = raw.replace(/^"|"$/g, "").trim();
    if (!dir) continue;
    try {
      const full = join(dir, exe);
      if (existsSync(full)) return (ffmpegPath = full);
    } catch {
      /* 忽略非法 PATH 段 */
    }
  }
  return (ffmpegPath = "");
}

function runFfmpeg(bin, args, timeoutMs = 120000, signal) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr?.on("data", (d) => {
      err = (err + String(d)).slice(-4000);
    });
    if (signal) {
      if (signal.aborted) {
        try {
          p.kill();
        } catch {
          /* 忽略 */
        }
      } else
        signal.addEventListener(
          "abort",
          () => {
            try {
              p.kill();
            } catch {
              /* 忽略 */
            }
          },
          { once: true },
        );
    }
    const timer = setTimeout(() => {
      try {
        p.kill();
      } catch {
        /* 忽略 */
      }
      reject(new Error("ffmpeg 超时"));
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}：${err.slice(-300)}`));
    });
  });
}

/**
 * 带页面会话凭据的 GET。
 * 优先 session.fetch：它走 Electron 会话的代理 / PAC / 连接池与 TLS 指纹，
 * 登录态与防盗链都靠它（Node 原生 fetch 走 undici 会绕过这些，实测 B 站部分
 * CDN 节点会挂起直到超时）。但 Chromium 网络栈对个别媒体 CDN 会直接返回
 * ERR_BLOCKED_BY_CLIENT（见 nodeHttpsBuffer 注释），此时自动换 Node https
 * 重试一次，并把字节进度回传给调用方。
 *
 * Referer 有两套（关键，详见 netguard.mjs 的 refererForChromium 注释）：
 *   发给 Chromium 的必须与 Chromium 自己按 referrer policy 重算的值一致，
 *   否则请求在发出前就被取消（"Cancelling request to ... with invalid referrer ..."）；
 *   发给 Node https 的用完整页面 URL，防盗链严格按整页校验时只有它能过。
 */
/**
 * 手动合并多个 AbortSignal：任一触发即整体 abort。
 * 不依赖 AbortSignal.any（旧运行环境可能没有），也不因外部 signal 存在就丢掉内部超时信号——
 * 否则分段请求挂起时永远不会触发超时，整片拷贝会永久卡在「开始下载 / 2%」。
 */
function combineSignals(...sigs) {
  const ctrl = new AbortController();
  for (const s of sigs) {
    if (!s) continue;
    if (s.aborted) {
      ctrl.abort();
      break;
    }
    s.addEventListener("abort", () => ctrl.abort(), { once: true });
  }
  return ctrl.signal;
}

/**
 * Referer / Origin 每次请求都从当前 WebContents 现取。
 * ctx.pageUrl 是「整片拷贝启动时」的一次性快照，用户中途跳页、站点做一次
 * 内部跳转后就会变旧，带来源校验的 CDN 会直接 403。这里只做读取，不改页面。
 */
function livePageUrl(ctx = {}) {
  try {
    const wc = Number.isFinite(Number(ctx.wcId)) ? webContents.fromId(Number(ctx.wcId)) : null;
    const url = wc && !wc.isDestroyed() ? wc.getURL() : "";
    if (isHttpUrl(url)) return url;
  } catch {
    /* 视图已销毁 */
  }
  return isHttpUrl(ctx.pageUrl) ? String(ctx.pageUrl) : "";
}

async function fetchSessionBuffer(url, ctx = {}, opts = {}) {
  if (!isHttpUrl(url)) throw new Error("只允许 http(s) 地址");
  const ses = session.fromPartition("persist:main");
  const livePage = livePageUrl(ctx);
  // 两套 Referer 各司其职：
  //   headers     —— 发给 Chromium。必须与 Chromium 自己按 referrer policy 重算的值一致，
  //                  否则请求在发出之前就被取消（ERR_BLOCKED_BY_CLIENT / "invalid referrer"）。
  //   nodeHeaders —— 发给 Node https。Node 不做 policy 校验，继续用完整页面 URL：
  //                  防盗链严格按整页 URL 校验时，只有完整 URL 能过。
  const headers = { "User-Agent": ses.getUserAgent(), Accept: "*/*" };
  const nodeHeaders = { ...headers };
  if (livePage) {
    const chromiumReferer = refererForChromium(livePage, url);
    if (chromiumReferer) headers.Referer = chromiumReferer;
    nodeHeaders.Referer = livePage;
    try {
      // Origin 只给 Node 通道：Chromium 的 ses.fetch 手动带 Origin 头会直接
      // net::ERR_FAILED（实测 cdnawsgoogle.456311.xyz：带 Origin → 失败，
      // 去掉 → HTTP 200）。CDN 本来也不校验 Origin，没必要为它牺牲整条快通道。
      nodeHeaders.Origin = new URL(livePage).origin;
    } catch {
      /* 忽略 */
    }
  }
  try {
    const cookies = await ses.cookies.get({ url });
    const jar = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    if (jar) {
      headers.Cookie = jar;
      nodeHeaders.Cookie = jar;
    }
  } catch {
    /* 忽略 */
  }
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 60000;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  // onProgress 统一上报「增量字节」：session.fetch 只在完成后给一次总长，
  // Node https 通道会按 200ms 给累计值，不换算成增量会重复计数。
  // 双通道竞速时两个通道可能同时在途：只发布「当前生效通道」的字节，
  // 通道切换时先把上一个通道发布出去的字节退回来，避免进度虚高。
  let activeChannel = "";
  let reported = 0;
  const publish = (channel, received) => {
    const n = Number(received) || 0;
    if (activeChannel && activeChannel !== channel) {
      if (reported > 0 && onProgress) onProgress(-reported); // 换通道：退回上一通道已发布的字节
      reported = 0;
    }
    activeChannel = channel;
    const delta = n - reported;
    reported = n;
    if (delta > 0 && onProgress) onProgress(delta);
  };
  // 内部超时控制器：无论外部 signal 是否存在，单分片请求都必须在 timeoutMs 内结束。
  // 用 combineSignals 把「内部超时」和「整体取消」合并，挂起的请求一定会被 abort，
  // 不会再无限期卡住。
  const local = new AbortController();
  const localTimer = setTimeout(() => local.abort(), timeoutMs);
  const combined = combineSignals(opts.signal, local.signal);
  // Node 通道单独一个取消器：Chromium 赢了就把 Node 那条路掐掉，别白耗带宽。
  const nodeAbort = new AbortController();
  const nodeSignal = combineSignals(opts.signal, nodeAbort.signal);
  const nodeTimeout = Math.min(timeoutMs, 15000);

  // Chromium 通道：优先走它（命中时只要几毫秒）。
  const hostKey = hostOf(url);
  // 熔断：这个 host 的 Chromium 通道连续失败过（实测：Chromium 网络服务
  // 在高并发跨洋连接下直接崩溃，崩溃瞬间所有在途请求一起 ERR_FAILED）。
  // 熔断期内根本不发起 Chromium 请求 —— 只走 Node https，慢但稳，
  // 不再拿已经崩过一次的网络服务去撞同一堵墙。
  const circuitOpen = chromiumCircuitOpen(hostKey);
  // 惰性启动：熔断期不会被调用，因此熔断时一条 Chromium 请求都不会发出。
  // 注意：Chromium 的失败在这里就地记账，不依赖外层 catch —— 竞速时 Node 抢先
  // 赢了的话外层根本看不到 Chromium 的错误，可靠度统计就会漏记。
  // 硬超时：不依赖 abort。实测 Chromium 网络服务卡死时，abort 收到后 251 秒
  // 才生效（ERR_FAILED），界面会一直停在「0 B 已下载 · 等待响应 Ns」。
  //
  // 快速失败重试（实测 2026-11-22 深夜，纯 Chromium 单通道跑 hhls.jfly.xyz 103 片）：
  //   分片 21/22/23 报 net::ERR_CONNECTION_RESET —— 连接被 CDN 主动掐断。
  //   这是**快速失败**（不是超时），重发一次通常就好了：
  //   CDN 掐你一条连接，换条新的再连一次通常就正常了。
  //   没有重试的话，这几片会直接被判失败，整片拷贝就缺了这几段。
  const chromiumRetries = Math.max(0, Number(opts.chromiumRetries ?? 2)) | 0;
  const startChromium = () =>
    withHardTimeout(
      (async () => {
        const startedAt = Date.now();
        let lastErr = null;
        for (let attempt = 0; attempt <= chromiumRetries; attempt++) {
          try {
            const res = await ses.fetch(url, { headers, redirect: "follow", signal: combined });
            if (!res.ok) {
              // 带上结构化状态码：上层 classifyStreamFailure 才能区分「403 防盗链」
              // 与「404 签名过期」，而不是只丢一句干巴巴的 HTTP 403 给用户。
              const err = new Error(`HTTP ${res.status}`);
              err.status = res.status;
              err.stage = String(opts.stage || "媒体请求");
              err.contentType = res.headers.get("content-type") || "";
              // 403 防盗链：Chromium 通道带的是 policy 归一化后的 Referer（跨源只剩 origin），
              // 站点若按整页 URL 校验防盗链就会 403 —— 换 Node 通道用完整 Referer 再试一次。
              if (res.status === 403 && livePage) {
                const retried = await nodeHttpsBufferWithRetry(url, nodeHeaders, {
                  timeoutMs: nodeTimeout,
                  signal: nodeSignal,
                  retries: 1,
                  onProgress: (received) => publish("node", received),
                }).catch(() => null);
                if (retried) {
                  publish("node", retried.buffer.length);
                  return retried;
                }
              }
              throw err;
            }
            const buffer = Buffer.from(await res.arrayBuffer());
            if (!buffer.length) throw new Error("空响应");
            publish("chromium", buffer.length);
            noteChromiumSuccess(hostKey);
            // 记下这条 host 上 Chromium 通道的速度画像：
            //   实测 hhls.jfly.xyz：Chromium 只要 5-23ms，Node 要 2-7 秒甚至挂死。
            //   知道它快，就能把 hedge 延迟放大、让 Chromium 独自完成，
            //   不再白白拉起 Node 把 CDN 请求量翻倍（那正是打进限流的元凶）。
            noteChromiumLatency(hostKey, Date.now() - startedAt);
            return { buffer, contentType: res.headers.get("content-type") || "" };
          } catch (err) {
            lastErr = err;
            // 只有「快速失败」才重试：连接被重置 / socket 半死 / DNS 抖动。
            // 满超时是限流信号，重试只会加倍请求量、更限流 —— 交给上层退避。
            const worthRetry = attempt < chromiumRetries && isEdgeBlackhole(err);
            if (!worthRetry) {
              // 通道级故障（被拦 / 连接重置 / 挂起超时）记一笔：这个 host 之后开启
              // Node 竞速兜底；连续 3 次还会触发熔断，暂时只走 Node 通道。
              if (shouldFallbackToNode(err)) noteChromiumFailure(hostKey);
              throw err;
            }
            console.warn(
              `[grabber] Chromium 通道快速失败，重试第 ${attempt + 1} 次 · ${shortUrl(url)} · ${String(err?.message || err).slice(0, 60)}`,
            );
          }
        }
        throw lastErr;
      })(),
      timeoutMs,
      "Chromium 通道",
    );

  // Node 通道：Chromium 挂起时并行拉起（竞速），谁先成功用谁。
  // 带一次「换连接重试」：实测 hhls.jfly.xyz 这类 CDN 有边缘节点黑洞 ——
  // 请求被路由到坏节点就纯挂死（拿不到任何响应头），换个连接（重新走 DNS/路由）
  // 常常就命中好节点了。不重试等于把一半成功率的请求直接判死刑。
  const nodeTask = () =>
    nodeHttpsBufferWithRetry(url, nodeHeaders, {
      timeoutMs: nodeTimeout,
      signal: nodeSignal,
      retries: 1,
      onRetry: (n, err) => {
        console.warn(
          `[grabber] Node 通道挂死，换连接重试（第 ${n} 次）· ${shortUrl(url)} · ${String(err?.message || err).slice(0, 60)}`,
        );
      },
      onProgress: (received) => publish("node", received),
    });

  try {
    if (opts.signal?.aborted) throw new Error("下载已取消");
    // 竞速延迟按 host 的通道可信度决定：
    //   健康 host → 用默认延迟（基本不触发，健康站点不额外增加一倍请求量）；
    //   被坑过的 host → 缩短延迟，尽快让 Node 兜底顶上。
    // 再叠加「速度画像」：实测 hhls.jfly.xyz 上 Chromium 只要 5-23ms，
    //   而 Node 要 2-7 秒甚至挂死 —— 这时把延迟放大到 8s，让 Chromium 独自完成，
    //   别每个请求都拉一个 Node 帮手把 CDN 请求量翻倍（那正是打进限流的元凶）。
    const unreliable = chromiumLooksUnreliable(hostKey);
    const hedgeMs = unreliable
      ? Math.min(STREAM_HEDGE_MS, 300)
      : chromiumHedgeMs(hostKey, STREAM_HEDGE_MS, STREAM_HEDGE_SLOW_MS, 300);
    // 三种走法：
    //   circuitOpen → 只走 Node（Chromium 通道已知会崩，不再浪费一次崩溃尝试）
    //   opts.noRace → 只走 Chromium、不并行拉 Node。后台镜像任务用它：
    //     镜像本来就是「有就存、没有也无所谓」的锦上添花，跟播放器的请求叠在
    //     一起只会加倍 CDN 流量（被限流时更糟），不该再翻一倍。
    //   其它        → 双通道竞速，谁先成功用谁
    let winner;
    if (circuitOpen) {
      winner = { ok: true, v: await nodeTask(), from: "node" };
    } else if (opts.noRace) {
      winner = { ok: true, v: await startChromium(), from: "chromium" };
    } else {
      winner = await raceWithHedge({
        chromium: startChromium,
        node: nodeTask,
        hedgeMs,
        // HTTP 4xx/5xx 是确定性答案，换通道也是同样结果，别白发请求；
        // 只有拦截 / 连接重置 / 超时这类「通道问题」才值得换一条路再试。
        retryOnChromiumError: (e) => shouldFallbackToNode(e),
      });
    }
    // Node 赢了：Chromium 那条路还挂着，立刻掐掉，别让它继续耗连接。
    if (winner.from === "node") {
      if (!circuitOpen) {
        console.warn(
          `[grabber] Chromium 通道偏慢，Node https 抢先返回（≤${nodeTimeout}ms）· ${shortUrl(url)}`,
        );
      }
      local.abort();
    } else {
      nodeAbort.abort();
    }
    return winner.v;
  } catch (err) {
    if (opts.signal?.aborted) throw new Error("下载已取消");
    // 通道级故障（被拦 / 连接重置 / 挂起）记一笔：这个 host 之后开启 Node 竞速兜底，
    // 连续失败还会触发熔断（暂时只走 Node，别再拿崩掉的网络服务去撞）。
    if (shouldFallbackToNode(err)) noteChromiumFailure(hostKey);
    if (err?.stage === undefined) err.stage = String(opts.stage || "媒体请求");
    throw err;
  } finally {
    clearTimeout(localTimer);
  }
}

/** 失败地址压缩成 host/文件名，别让一整条签名 URL 淹没错误信息 */
function shortUrl(url) {
  try {
    const u = new URL(String(url));
    const tail = u.pathname.split("/").filter(Boolean).pop() || "";
    return `${u.host}/${tail.slice(0, 40)}`;
  } catch {
    return String(url).slice(0, 64);
  }
}

/** 取 URL 的 host，用于错误提示（不暴露签名查询串） */
function hostOf(url) {
  try {
    return new URL(String(url)).host;
  } catch {
    return String(url).slice(0, 48);
  }
}

/** 两个 URL 是否同 host（用于协议投回后重定向仍能匹配到自动开面板） */
function sameHost(a, b) {
  try {
    return new URL(String(a)).host === new URL(String(b)).host;
  } catch {
    return false;
  }
}

/**
 * 分片并发下载（全局默认 6 路；同一 host 用自适应额度），失败按退避重试 3 次，保持顺序。
 *
 * 并发度为什么是「自适应」而不是固定值（实测 2026-11-22，hhls.jfly.xyz / Cloudflare LAX）：
 *   并发 1 → 每片中位 1935ms，12 片总耗时 26.5s（跨太平洋单连接被 CDN 限速）
 *   并发 2 → 每片中位 9ms，12 片总耗时 58ms（多连接把 RTT 摊平，快 456 倍）
 *   并发 6 → 每片中位 22ms，但跑全量 103 片时把 Chromium 网络服务打崩
 *   → 固定值两头不讨好：低了慢得离谱，高了直接崩服务。
 *   所以：每个 host 一条独立额度，起点 2（实测最优点），连续成功加一档、
 *   传输层失败折半。健康 host 自动爬到满速，出问题的 host 立刻退回安全档。
 */
async function forEachSegment(urls, ctx, onBuffer, onStep, opts = {}) {
  const limit = Math.max(1, Math.min(Number(opts.concurrency) || 6, urls.length));
  const attempts = Math.max(1, Number(opts.attempts) || 3);
  const timeoutMs = Number(opts.timeoutMs) || STREAM_SEGMENT_TIMEOUT_MS;
  const signal = opts.signal;
  const onBytes = typeof opts.onBytes === "function" ? opts.onBytes : null;
  // 标准 HLS AES-128：密文先解密，再过下面的内容防线，避免把密文当视频拼进成品。
  const decrypt = typeof opts.decrypt === "function" ? opts.decrypt : null;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : Infinity;
  // 播放期缓存：命中即跳过网络；下载的原始字节回写，供断点续传 / 下次拷贝复用。
  const cache = opts.cache || null;
  const cacheStats = opts.cacheStats || null;
  // 退避提示：CDN 限流时如实告诉用户「在等什么」，别让界面干停在「0 B 已下载」
  const onWait = typeof opts.onWait === "function" ? opts.onWait : null;
  let next = 0;
  let done = 0;
  let totalBytes = 0; // 全局已成功累计字节：只在分片成功后提交，绝不回滚，避免并发 worker 互相覆盖
  // 同 host 自适应并发闸门（AIMD）：每 host 一条独立额度，互不影响。
  // 另外自带速率节流与退避熔断 —— CDN 边缘限流是 host 级 phenomenon，
  // 换通道照样被限，唯一正解是「少发请求 + 退避」。
  const gate = createHostGate({
    min: 2, // 起点不能是 1：跨太平洋单连接会被 CDN 限速到 400 倍慢
    max: Math.max(2, Number(opts.perHostConcurrency) || 4),
    initial: 2,
    growAfter: 4, // 连续成功 4 片加一档，别一上来就冲到顶把网络服务打崩
    // 保底请求间隔：CDN 的限流常常是**累积型**的（前 20 片飞快、之后配额打满），
    // 「连续成功」不代表可以加速 —— 真正的变量是请求速率。
    // 所以即使一切正常也保持一个小间隔，别把速率顶满。
    baseIntervalMs: Math.max(0, Number(opts.baseIntervalMs) || 0),
    minIntervalMs: 0, // 健康时不限速；失败后由 noteFailure 自动加间隔
    tripCount: 3, // 连续失败 3 片 → 整体熔断该 host
    cooldownMs: 20000, // 熔断冷却基数；连续熔断会指数增长（20s → 40s → 80s …）
  });
  const worker = async () => {
    while (next < urls.length) {
      if (signal?.aborted) throw new Error("下载已取消");
      const i = next++;
      const hostKey = hostOf(urls[i]) || "";
      await gate.acquire(hostKey);
      try {
        const ckey = cache ? segmentCacheKey(urls[i]) : "";
        let lastErr = null;
        let segBytes = 0; // 当前分片自己的累计字节（重试时清 0，不污染全局）
        for (let attempt = 0; attempt < attempts; attempt++) {
          if (signal?.aborted) throw new Error("下载已取消");
          segBytes = 0; // 重试要回滚本片已上报的字节，避免进度虚高
          try {
            let buf;
            const hit = ckey ? cache.get(ckey) : null;
            if (hit) {
              // 命中本地缓存：完全不发网络请求，签名过期 / 站点下线也能继续。
              // 仍要走 decrypt 与下面的内容防线，绝不因为「是缓存」就跳过校验。
              buf = hit;
              segBytes = buf.length;
              onBytes?.(totalBytes + segBytes);
              if (cacheStats) cacheStats.hits += 1;
            } else {
              buf = (
                await fetchSessionBuffer(urls[i], ctx, {
                  timeoutMs,
                  signal,
                  stage: "分片下载",
                  onProgress: (delta) => {
                    segBytes += delta;
                    onBytes?.(totalBytes + segBytes);
                  },
                })
              ).buffer;
              // 回写解密前的原始网络字节：AES 密文分片同样可复用；中途失败后
              // 重试只下缺失片，不必从头再来。缓存写失败不影响本次下载。
              if (
                ckey &&
                buf.length &&
                buf.length <= MAX_SEGMENT_CACHE_BYTES &&
                cacheBodyAllowed(classifyMediaBuffer(buf))
              ) {
                try {
                  cache.put(ckey, buf, { host: hostOf(urls[i]) });
                } catch {
                  /* 忽略 */
                }
              }
            }
            if (decrypt) {
              try {
                buf = decrypt(buf, urls[i]);
              } catch (e) {
                // 密钥错 / 长度不对：重试同一个 URL 也只会拿到同样的密文，直接判失败。
                const err = new Error(
                  `第 ${i + 1}/${urls.length} 个分片解密失败：${String(e?.message || e)}`,
                );
                err.nonRetryable = true;
                err.stage = "AES-128 解密";
                throw err;
              }
            }
            // 内容防线：CDN 返回清单 / 错误页 / 图片时，绝不能把它当分片拼进成品。
            // 真实故障样本：11 个 m3u8 清单被拼成一个 269 KB 的「.mp4」，播放器报 0xC00D36C4。
            const bodyKind = classifyMediaBuffer(buf);
            if (!isSafeMediaBuffer(buf)) {
              const err = new Error(
                `第 ${i + 1}/${urls.length} 个分片返回的是${mediaBodyLabel(bodyKind)}（${bodyKind}），` +
                  "不是视频分片；已停止，请重新播放视频后选择真实的视频分片候选",
              );
              err.nonRetryable = true;
              throw err;
            }
            if (totalBytes + segBytes > maxBytes) {
              const err = new Error(
                `分片累计超过 ${Math.round(maxBytes / 1024 ** 3)} GiB 上限，已停止；请用外部工具下载超大视频`,
              );
              err.nonRetryable = true;
              throw err;
            }
            try {
              onBuffer?.(i, buf, totalBytes + segBytes);
            } catch (e) {
              const err = new Error(`第 ${i + 1} 个分片写入磁盘失败：${e?.message ?? e}`);
              err.nonRetryable = true;
              throw err;
            }
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (signal?.aborted) throw err;
            if (err?.nonRetryable) break; // 同一 URL 重试也只会拿到同样的非媒体响应
            // 传输层失败 → 该 host 的并发额度折半（内容问题不算，不惩罚并发）。
            if (shouldFallbackToNode(err)) gate.noteFailure(hostKey);
            if (attempt + 1 < attempts) {
              // 退避时长跟着闸门的节流间隔走：CDN 限流时固定 200/800ms 的退避
              // 远远不够，等于继续往限流上撞。gate 会随失败次数自动拉长间隔。
              const g = gate.stats().find((x) => x.host === (hostOf(urls[i]) || "").toLowerCase());
              const backoff = Math.max(200 * (attempt + 1) ** 2, g?.intervalMs || 0);
              // 熔断期要等冷却：如实告诉用户在等什么，别让界面停在「0 B 已下载」
              if (g?.tripped) {
                onWait?.(
                  `该 CDN 触发了限流，已暂停请求 ${Math.round(g.trippedInMs / 1000)}s 后自动重试`,
                );
              }
              await new Promise((r) => setTimeout(r, backoff));
            }
          }
        }
        if (lastErr) {
          if (lastErr.nonRetryable) throw lastErr;
          // 失败地址只留 host/文件名：整条带 token 的签名 URL 既刷屏又会泄漏到日志。
          console.warn(
            `[grabber] 分片 ${i + 1}/${urls.length} 下载失败：${lastErr.message} · ${shortUrl(urls[i])}`,
          );
          const err = new Error(
            `第 ${i + 1}/${urls.length} 个分片下载失败：${lastErr.message} · 失败地址：${shortUrl(urls[i])}` +
              ` · 重试 ${attempts} 次后放弃（签名地址可能已过期，请重新播放视频后再试）`,
          );
          err.status = Number(lastErr.status) || 0;
          err.contentType = String(lastErr.contentType || "");
          err.stage = "分片下载";
          throw err;
        }
        totalBytes += segBytes; // 提交本片字节（只增不减，并发 worker 互不干扰）
        done += 1;
        // 本片成功 → 该 host 的并发额度加一档（连续成功够多才加）。
        gate.noteSuccess(hostKey);
        onStep?.(done, urls.length, totalBytes);
      } finally {
        gate.release(hostKey);
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

/** 小片数：分片留在内存里一次 concat（沿用原有落盘 / ffmpeg 链路） */
async function downloadSegments(urls, ctx, onStep, opts = {}) {
  const out = new Array(urls.length);
  await forEachSegment(
    urls,
    ctx,
    (i, buf) => {
      out[i] = buf;
    },
    onStep,
    opts,
  );
  return out;
}

/** 只读文件头部若干字节：大文件不能整块 readFileSync 进内存做安全校验 */
function readHead(path, n = 4096) {
  const fd = nodeFs.openSync(path, "r");
  try {
    const b = Buffer.alloc(n);
    return b.subarray(0, nodeFs.readSync(fd, b, 0, n, 0));
  } finally {
    nodeFs.closeSync(fd);
  }
}

/**
 * 长视频：分片逐片落盘，再顺序拼接 / ffmpeg 转封装。
 *
 * 旧实现把全部分片 Buffer 存进数组再 concat，1098 片会占掉上 GiB 主进程内存，
 * 因此以前直接抛「分片过多」。这里每片写完即释放，内存里同时最多只有并发数个分片；
 * 输出直接写进保存目录的最终文件名（同盘，不需要跨卷复制），失败时清理残留。
 */
async function assembleLargeStream({
  urls,
  audioUrls,
  ctx,
  id,
  workDir,
  nameFor,
  progress,
  signal,
  sourceUrl,
  host,
  onBytes,
  decrypt,
  aesLabel,
  cache,
  cacheStats,
}) {
  const dir = join(workDir, `.omnibox-stream-${id}`);
  mkdirSync(dir, { recursive: true });
  // 扩展名按分片 URL 推断，先定好最终文件名，避免完成后再跨文件改名
  const ext = urls.some((u) => /\.ts(?:[?#]|$)/i.test(u)) ? "ts" : "mp4";
  const outPath = uniquePath(join(workDir, nameFor(ext)));
  const cleanupDir = () => {
    try {
      for (const f of readdirSync(dir)) unlinkSync(join(dir, f));
    } catch {
      /* 忽略 */
    }
    try {
      rmdirSync(dir);
    } catch {
      /* 忽略 */
    }
  };
  const dropOutput = () => {
    try {
      unlinkSync(outPath);
    } catch {
      /* 忽略 */
    }
  };
  try {
    const n = urls.length;
    const an = audioUrls.length;
    let videoDone = 0;
    let videoBytes = 0;
    const videoPaths = new Array(n);
    const videoProgress = (done, bytes, force = false) => {
      if (done) videoDone = done;
      videoBytes = bytes;
      const total = done > 0 ? Math.round((bytes / done) * n) : 0;
      progress(
        2 + 60 * (done / Math.max(1, n)),
        `长视频 · 视频轨 ${done}/${n} 片 · ${progressNote(bytes, total)}`,
        bytes,
        total,
        total > 0,
        force,
      );
    };
    progress(2, `长视频共 ${n} 个分片，改用磁盘分段拷贝（不会占用大量内存）`, 0, 0, false, true);
    await forEachSegment(
      urls,
      ctx,
      (i, buf) => {
        const p = join(dir, `v-${String(i).padStart(6, "0")}.seg`);
        writeFileSync(p, buf);
        videoPaths[i] = p;
      },
      (done, _total, bytes) => videoProgress(done, bytes, true),
      {
        signal,
        maxBytes: STREAM_MAX_TOTAL_BYTES,
        decrypt,
        cache,
        cacheStats,
        // 限流退避时如实告诉用户「在等什么」，别让界面干停在「0 B 已下载」
        onWait: (note) =>
          progress(2 + 60 * (videoDone / Math.max(1, n)), note, videoBytes, 0, false, true),
        onBytes: (b) => {
          if (typeof onBytes === "function") onBytes(b);
          videoProgress(videoDone, b);
        },
      },
    );

    const audioPaths = new Array(an);
    if (an) {
      let audioDone = 0;
      await forEachSegment(
        audioUrls,
        ctx,
        (i, buf) => {
          const p = join(dir, `a-${String(i).padStart(6, "0")}.seg`);
          writeFileSync(p, buf);
          audioPaths[i] = p;
        },
        (done, _total, bytes) => {
          audioDone = done;
          progress(
            62 + 30 * (done / an),
            `长视频 · 音频轨 ${done}/${an} 片 · ${progressNote(videoBytes + bytes, 0)}`,
            videoBytes + bytes,
            0,
            false,
            true,
          );
        },
        {
          signal,
          maxBytes: STREAM_MAX_TOTAL_BYTES,
          decrypt,
          cache,
          cacheStats,
          // 音频轨同样可能撞上 CDN 限流，退避时也如实提示
          onWait: (note) =>
            progress(62 + 30 * (audioDone / Math.max(1, an)), note, videoBytes, 0, false, true),
          onBytes: (b) => {
            if (typeof onBytes === "function") onBytes(b);
          },
        },
      );
    }

    if (!videoPaths[0] || !isSafeMediaBuffer(readFileSync(videoPaths[0]))) {
      throw new Error("首片不是视频数据，已停止长视频拷贝");
    }

    const ffmpeg = findFfmpeg();
    let built = false;
    let note = `${n} 个分片 · 磁盘分段拼接（未装 ffmpeg）`;
    if (ffmpeg) {
      progress(95, "正在用 ffmpeg 合并长视频分片…", videoBytes, 0, false, true);
      try {
        const vList = join(dir, "video.concat");
        writeFileSync(vList, concatListText(videoPaths));
        const vOut = an ? join(dir, "video.mp4") : outPath;
        await runFfmpeg(ffmpeg, ffmpegConcatArgs(vList, vOut), 300000, signal);
        if (an) {
          const aList = join(dir, "audio.concat");
          writeFileSync(aList, concatListText(audioPaths));
          const aOut = join(dir, "audio.m4a");
          await runFfmpeg(ffmpeg, ffmpegConcatArgs(aList, aOut), 300000, signal);
          await runFfmpeg(ffmpeg, ffmpegMuxArgs(vOut, aOut, outPath), 300000, signal);
        }
        built = true;
        note = `${n} 个分片 · 磁盘分段 + ffmpeg 合并`;
      } catch (err) {
        if (signal?.aborted) throw new Error("下载已取消");
        console.warn(`[grabber] 长视频 ffmpeg 合并失败，改用字节拼接：${err?.message ?? err}`);
        dropOutput();
      }
    }
    if (!built) {
      // TS / fMP4 的字节拼接本身可播放；逐片 append，峰值内存只有一片
      for (const p of videoPaths) appendFileSync(outPath, readFileSync(p));
      if (an) note += "（音频轨未合并）";
    }
    note += cacheLabel(cacheStats);
    const size = statSync(outPath).size;
    if (!size || !isSafeMediaBuffer(readHead(outPath))) {
      throw new Error("长视频拼接结果不是可播放的视频数据，已放弃保存");
    }
    progress(100, `已完成 · ${progressNote(size, size)}`, size, size, false, true);
    cleanupDir();
    return { filePath: outPath, ext, note: note + (aesLabel || ""), size, host, sourceUrl };
  } catch (err) {
    cleanupDir();
    dropOutput();
    throw err;
  }
}

/** 解析清单 / 分片组 → 按序下载 → 可选 ffmpeg 处理 → 返回整文件字节或落盘文件 */
async function assembleStream(payload, ctx, id, onEvent, opts = {}) {
  const signal = opts.signal;
  // 外部（startStreamGrab）传进来的「每收到字节就重置停滞看门狗」回调；
  // 下面所有下载分支都要带上它，保证任何一路停流都能快速失败而非傻等总预算超时。
  const onBytesOuter = typeof opts.onBytes === "function" ? opts.onBytes : null;
  const emit = (phase, extra) => {
    sendToUI("omnibox:grabber-item", { phase, id, ...extra });
    try {
      onEvent?.(phase, extra);
    } catch {
      /* 忽略 */
    }
  };
  let lastEmitAt = 0;
  /**
   * 进度统一带上「真实已下载字节」与「估算总字节」。
   * HLS / DASH 清单没有 Content-Length，总量只能按已完成分片的平均大小推算，
   * 用 totalEstimated 标出来让 UI 显示「约 xx MB」，不再出现 0 B / 0 B。
   */
  const progress = (percent, note, received, total, estimated, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 400) return; // 字节级回调节流
    lastEmitAt = now;
    emit("progress", {
      state: "progressing",
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      note,
      received,
      total,
      totalEstimated: !!estimated,
    });
  };
  const estimate = (bytes, done, count) => (done > 0 ? Math.round((bytes / done) * count) : 0);
  let segments = [];
  let sourceUrl = "";
  let host = "";
  // 标准 AES-128 HLS：密钥信息来自清单，密钥本体用播放页会话正常请求。
  let aesPlan = { byUrl: new Map(), keyUris: [], size: 0 };
  let decrypt = null;
  let refreshedCount = 0;
  // 播放期缓存：两条下载路径共用同一个命中计数，完成提示里标出复用了几片。
  const cache = getPlaybackCache();
  const cacheStats = { hits: 0, total: 0 };
  const aesLabel = () =>
    (aesPlan.size ? " · AES-128 已解密" : "") +
    refreshLabel(refreshedCount) +
    cacheLabel(cacheStats);

  // 统一抛「只有图片 / 清单 / 字幕」这类非视频地址的错，附上可操作的下一步。
  const throwOnlyNonMedia = (what, count, hint = "") => {
    throw new Error(
      `该${what}只有图片 / 清单 / 字幕等非视频地址（共 ${count} 条）${hint}，` +
        "本工具只支持 TS / fMP4 视频分片；请重新播放视频、等画面开始缓冲几秒后再点虚线框，" +
        "并选带 TS / fMP4 标注的分片组（DRM / 未知加密内容不解密）",
    );
  };

  // 清单 / 嗅探分组里常混有图片序列、字幕、子清单：它们不是可拼接的视频分片，
  // 一律在下载前剔除；剔完为空就明确报错，而不是把文本拼成「.mp4」。
  //
  // 但「扩展名」不能当唯一依据：真实故障（2026-11-22 · rerege.tattoo 商品视频）
  // 里，站点把 **MPEG-TS 分片伪装成 `.jpg`**——清单 240 条全是 i0.jpg…i239.jpg，
  // 但每个文件都是标准 TS（188 字节包、0x47 同步字节、含 H.264 + AAC）。
  // 只看扩展名会把它们整批当成图片剔掉，用户只看到「只有图片 / 清单 / 字幕」。
  //
  // 所以这里改成两层：
  //   1) URL 层先剔掉字幕 / 清单 / 网页 / 样式（没有伪装动机）；
  //   2) 剔完为空时，**下载第一片用字节说话**——是 TS / fMP4 就放行整组，
  //      确认是图片才报错。字节是唯一可靠真相，扩展名只是表象。
  const onlyMediaSegments = async (list, what) => {
    const usable = list.filter((s) => isMediaSegmentUrl(s.url || s));
    if (!usable.length && !list.length) return usable;

    // 这一组里如果有「扩展名是图片、但内容可能是视频分片」的条目（伪装成 .jpg 的 TS），
    // 就必须下载首片用字节定性：真图片序列要拦住（否则拼出打不开的文件），
    // 伪装成图片的 TS 要放行（否则误杀真实视频）。
    // 注意：判定「需要复核」不能只看 usable 是否为空——放宽扩展名后 usable 永远非空。
    const needsProbe = list.some((s) => isDisguisedSegmentCandidate(String(s.url || s)));
    if (!needsProbe) {
      if (!usable.length && list.length) throwOnlyNonMedia(what, list.length, "");
      return usable;
    }

    const probeUrl = String(list[0]?.url || list[0] || "");
    if (isHttpUrl(probeUrl)) {
      let bodyKind = "";
      let probeCt = "";
      try {
        const { buffer, contentType } = await fetchSessionBuffer(probeUrl, ctx, {
          signal,
          stage: "清单解析",
          timeoutMs: STREAM_SEGMENT_TIMEOUT_MS,
        });
        bodyKind = classifyMediaBuffer(buffer);
        probeCt = String(contentType || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        // 判据优先级：**字节 > 响应头**。
        // 真实样本（rerege.tattoo 商品视频）：站点把 TS 分片伪装成 .jpg，
        // Content-Type 同样写 image/jpeg —— 所以响应头不能单独用来否定，
        // 必须看字节（TS 的 188 字节包 + 0x47 同步字节）。
        // 反过来，真图片序列字节是 JPEG 魔数（FF D8 FF）→ classifyMediaBuffer 判 image → 拦下。
        // 只有「字节认不出来（unknown）」时才轮到响应头：image/* 视为图片，其余视为可能是私有封装。
        const ctSaysImage = probeCt.startsWith("image/");
        const looksVideo =
          bodyKind === "ts" ||
          bodyKind === "fmp4" ||
          bodyKind === "webm" ||
          (bodyKind === "unknown" && !ctSaysImage);
        if (looksVideo) {
          // 首片确认是视频：整组放行（后续每片还会各自过一次字节校验）。
          return list;
        }
      } catch (e) {
        // 探测失败不改变结论：仍然按「非视频地址」报错，把原始原因带给用户。
        const hint = e?.message ? `（探测首片失败：${String(e.message).slice(0, 120)}）` : "";
        throwOnlyNonMedia(what, list.length, hint);
      }
    }

    throwOnlyNonMedia(what, list.length, "");
  };

  /**
   * 点击时把「播放那一刻记下的旧签名 URL」换成页面后来真实发起过的新地址。
   * 只复用观察过的地址，不伪造 token。替换后去重：页面重新缓冲时同一路径常被
   * 观察两次（旧 token + 新 token），不去重会把同一分片下载两遍。
   */
  const refreshGroup = (g) => {
    if (!g || !Array.isArray(g.urls)) return 0;
    const r = refreshUrlList(g.urls, mediaSightings, {
      wcId: ctx.wcId,
      sinceTs: g.observedTs || g.ts || 0,
      now: Date.now(),
    });
    if (r.refreshed) {
      const seen = new Set();
      g.urls = r.urls.filter((u) => {
        if (seen.has(u)) return false;
        seen.add(u);
        return true;
      });
      g.ts = Date.now();
      refreshedCount += r.refreshed;
    }
    return r.refreshed;
  };

  const group = payload.groupId ? streamGroups.get(String(payload.groupId)) : null;
  if (payload.groupId && !group) throw new Error("分片组已过期，请重新拖动视频刷新候选");
  refreshGroup(group);
  if (group) {
    // 无清单站点（B 站 DASH / MSE）：直接用页面实际请求过的分片序列
    sourceUrl = group.urls[0];
    segments = await onlyMediaSegments(
      group.urls.map((url) => ({ url, init: "" })),
      "分片组",
    );
  } else {
    const observedTs = Number(payload.observedTs) || 0;
    // 清单自身也可能带时效签名：先用页面后来重新请求过的最新同路径地址重放一次。
    const listed = refreshSignedUrl(String(payload.url || ""), mediaSightings, {
      wcId: ctx.wcId,
      sinceTs: observedTs,
      now: Date.now(),
    });
    if (listed.refreshed) refreshedCount++;
    sourceUrl = listed.url;
    if (!isHttpUrl(sourceUrl)) throw new Error("没有可用的清单地址");

    // 仍拿到 401/403/404/410：签名已过期。再试一次页面刚请求过的同源清单；
    // 都不行就给出可操作提示，而不是把旧地址一路重试到超时。
    const fetchPlaylistText = async (u) => {
      try {
        return (await fetchSessionBuffer(u, ctx, { signal, stage: "清单解析" })).buffer.toString(
          "utf8",
        );
      } catch (e) {
        const status = Number(e?.status) || httpStatusOf(e);
        if (![401, 403, 404, 410].includes(status)) throw e;
        const alt = findFreshPlaylist(u, mediaSightings, {
          wcId: ctx.wcId,
          sinceTs: observedTs,
          now: Date.now(),
        });
        if (!alt) {
          const hint = new Error(
            `清单地址已过期（HTTP ${status} · ${shortUrl(u)}）：请重新播放视频几秒后立刻点虚线框，工具会用页面最新地址重放`,
          );
          hint.status = status;
          hint.stage = "清单解析";
          throw hint;
        }
        refreshedCount++;
        sourceUrl = alt;
        return (await fetchSessionBuffer(alt, ctx, { signal, stage: "清单解析" })).buffer.toString(
          "utf8",
        );
      }
    };
    const text = await fetchPlaylistText(sourceUrl);
    if (/\.mpd(?:[?#]|$)/i.test(sourceUrl) || /^\s*(?:<\?xml|<MPD)/i.test(text)) {
      const parsed = parseDash(text, sourceUrl);
      const rep = [...parsed.representations].sort((a, b) => b.bandwidth - a.bandwidth)[0];
      if (!rep || !rep.segments.length)
        throw new Error("该 MPD 没有可展开的分片，请选嗅探到的分片组");
      segments = await onlyMediaSegments(rep.segments, "MPD");
    } else {
      let parsed = parseHls(text, sourceUrl);
      if (parsed.kind === "master") {
        const variant = pickVariant(parsed);
        if (!variant) throw new Error("master 清单里没有可用变体");
        parsed = parseHls(await fetchPlaylistText(variant), variant);
      }
      if (parsed.drm) {
        throw new Error(
          "该清单使用 SAMPLE-AES / DRM 加密，需要许可证与 CDM，本工具不解密，请用 yt-dlp / ffmpeg",
        );
      }
      if (parsed.encrypted && !parsed.aes128) {
        throw new Error("该 HLS 使用了未知的加密方式，本工具不解密，请用 yt-dlp / ffmpeg");
      }
      segments = await onlyMediaSegments(parsed.segments, "HLS 清单");
      aesPlan = aesSegmentPlan(segments);
      // 加密的 fMP4 初始化段（EXT-X-MAP）也需单独解密；本轮只支持标准 TS 分片，
      // 直接说明边界，避免把「明文 init + 密文分片」拼成打不开的文件。
      if (aesPlan.size && (parsed.init || segments[0]?.init)) {
        throw new Error(
          "该 HLS 带加密的 fMP4 初始化段（EXT-X-MAP），本工具暂只支持标准 AES-128 加密的 TS 分片，请用 yt-dlp / ffmpeg",
        );
      }
    }
  }
  if (!segments.length) throw new Error("没有解析到分片地址");
  try {
    host = new URL(sourceUrl).host;
  } catch {
    /* 忽略 */
  }

  const urls = orderSegments(
    segments.map((s) => s.url),
    segments[0]?.init || "",
  );
  // 本地已缓存的分片完全不需要网络：先告诉用户「签名过期也能继续」，
  // 避免他因为看到旧地址提示又去反复重播。
  const cachePlan = cache.plan(urls);
  cacheStats.total = cachePlan.total;
  if (cachePlan.cached) {
    progress(
      1,
      `本地已缓存 ${cachePlan.cached}/${urls.length} 片，签名过期也能继续…`,
      0,
      0,
      false,
      true,
    );
  }
  // 密钥随清单下发、服务器本来就会发给播放器：这里用同一会话正常请求，
  // 不伪造签名、不绕过鉴权。取不到就明确报「密钥接口 403 / 404」，
  // 而不是让用户对着一串密文或 0 B 猜原因。
  if (aesPlan.size) {
    const keys = new Map();
    for (const uri of aesPlan.keyUris) {
      try {
        const { buffer } = await fetchSessionBuffer(uri, ctx, {
          signal,
          stage: "密钥获取",
          timeoutMs: STREAM_SEGMENT_TIMEOUT_MS,
        });
        keys.set(uri, assertAes128Key(buffer));
      } catch (e) {
        const err = new Error(
          `无法获取 HLS 解密密钥（${shortUrl(uri)}）：${String(e?.message || e)}`,
        );
        err.status = Number(e?.status) || 0;
        err.stage = "密钥获取";
        throw err;
      }
    }
    decrypt = (buf, url) => {
      const info = aesPlan.byUrl.get(String(url));
      if (!info) return buf; // init 段 / 未加密段保持原样
      return decryptAes128Segment(buf, keys.get(info.keyUri), info.iv, info.sequence);
    };
    progress(
      1,
      `清单含 AES-128 加密 · 已取得 ${keys.size} 个密钥，准备解密分片…`,
      0,
      0,
      false,
      true,
    );
  }
  if (urls.length > STREAM_MAX_SEGMENTS) {
    throw new Error(`分片过多（${urls.length} 个，上限 ${STREAM_MAX_SEGMENTS}），请用外部工具下载`);
  }
  if (signal?.aborted) throw new Error("下载已取消");

  // B 站 DASH 音视频是两条独立轨；两条轨加起来的片数决定是否走大分片路径
  const audioGroup = payload.audioGroupId ? streamGroups.get(String(payload.audioGroupId)) : null;
  refreshGroup(audioGroup);
  const audioUrls = audioGroup ? orderSegments(audioGroup.urls) : [];
  opts.onSegmentCount?.(urls.length + audioUrls.length);
  if (urls.length + audioUrls.length > STREAM_INLINE_MAX_SEGMENTS && opts.workDir && opts.nameFor) {
    // 长视频：不再以「分片过多」拒绝，改走磁盘分段流式拼接，直接产出最终文件
    return assembleLargeStream({
      urls,
      audioUrls,
      ctx,
      id,
      workDir: opts.workDir,
      nameFor: opts.nameFor,
      progress,
      signal,
      sourceUrl,
      host,
      onBytes: onBytesOuter,
      decrypt,
      aesLabel: aesLabel(),
      cache,
      cacheStats,
    });
  }

  const n = urls.length;
  let videoBytes = 0;
  let videoTotal = 0;
  let videoDone = 0;
  const videoProgress = (done, bytes, force = false) => {
    videoDone = done;
    videoBytes = bytes;
    videoTotal = estimate(bytes, Math.max(1, done), n);
    progress(
      2 + 68 * (done / Math.max(1, n)),
      `已下载 ${done}/${n} 个分片 · ${progressNote(bytes, videoTotal)}`,
      bytes,
      videoTotal,
      videoTotal > 0,
      force,
    );
  };
  progress(2, `共 ${n} 个分片，开始下载…`, 0, 0, false, true);
  const videoBuffers = await downloadSegments(
    urls,
    ctx,
    (done, total, bytes) => {
      videoProgress(done, bytes, true);
    },
    {
      signal,
      decrypt,
      cache,
      cacheStats,
      onBytes: (bytes) => {
        onBytesOuter?.(bytes);
        videoProgress(videoDone, bytes);
      },
    },
  );
  const videoRaw = Buffer.concat(videoBuffers);
  // 第二道内容防线：即便每片都没被拦下，拼出来的整体也不能是清单 / 网页 / 图片。
  const bodyKind = classifyMediaBuffer(videoRaw);
  if (!isSafeMediaBuffer(videoRaw)) {
    throw new Error(
      `拼接结果是${mediaBodyLabel(bodyKind)}（${bodyKind}），不是视频；已放弃保存以免生成打不开的 .mp4。` +
        "请重新播放视频后选择真实的视频分片候选",
    );
  }
  const kind = detectSegmentKind(videoBuffers[0], urls[0]);
  const ext = kind === "ts" ? "ts" : "mp4";

  // B 站 DASH 的音视频是两条独立轨：第二组作为音频轨参与 ffmpeg mux
  let audioRaw = null;
  let audioBytes = 0;
  let audioTotal = 0;
  let audioDone = 0;
  if (audioGroup && audioGroup.urls.length) {
    const an = orderSegments(audioGroup.urls);
    const audioProgress = (done, bytes, force = false) => {
      audioDone = done;
      audioBytes = bytes;
      audioTotal = estimate(bytes, Math.max(1, done), an.length);
      const received = videoBytes + bytes;
      const total = videoTotal + audioTotal;
      progress(
        70 + 25 * (done / Math.max(1, an.length)),
        `音频轨 ${done}/${an.length} 片 · ${progressNote(received, total)}`,
        received,
        total,
        total > 0,
        force,
      );
    };
    progress(70, `下载音频轨 ${an.length} 个分片…`, videoBytes, videoTotal, videoTotal > 0, true);
    const ab = await downloadSegments(
      an,
      ctx,
      (done, total, bytes) => {
        audioProgress(done, bytes, true);
      },
      {
        signal,
        decrypt,
        cache,
        cacheStats,
        onBytes: (bytes) => {
          onBytesOuter?.(bytes);
          audioProgress(audioDone, bytes);
        },
      },
    );
    audioRaw = Buffer.concat(ab);
  }

  const tmpDir = join(app.getPath("temp"), `omnibox-stream-${id}`);
  mkdirSync(tmpDir, { recursive: true });
  const cleanupTmp = () => {
    try {
      for (const f of readdirSync(tmpDir)) unlinkSync(join(tmpDir, f));
    } catch {
      /* 忽略 */
    }
    try {
      rmdirSync(tmpDir);
    } catch {
      /* 忽略 */
    }
  };
  let outBuf = videoRaw;
  let outExt = ext;
  let note =
    `${urls.length} 个分片 · 字节拼接` +
    (bodyKind === "unknown" ? "（未识别标准视频封装，可能无法播放）" : "");
  const ffmpeg = findFfmpeg();
  try {
    if (ffmpeg) {
      const received = videoBytes + audioBytes;
      const total = videoTotal + audioTotal || received;
      progress(
        96,
        audioRaw ? "正在用 ffmpeg 合并音视频…" : "正在用 ffmpeg 转封装…",
        received,
        total,
        videoTotal + audioTotal > 0,
        true,
      );
      const vPath = join(tmpDir, `video.${ext}`);
      writeFileSync(vPath, videoRaw);
      if (audioRaw) {
        const aPath = join(tmpDir, "audio.m4a");
        const outPath = join(tmpDir, "merged.mp4");
        writeFileSync(aPath, audioRaw);
        await runFfmpeg(ffmpeg, ffmpegMuxArgs(vPath, aPath, outPath), 120000, signal);
        outBuf = readFileSync(outPath);
        outExt = "mp4";
        note = `${urls.length} 个分片 · ffmpeg 合并音视频`;
      } else {
        // 转封装统一产出 mp4：TS 容器虽然也能播，但绝大多数播放器 / 编辑器对 mp4 更友好，
        // 而且 mp4 能把音视频轨对齐（TS 分片边界处的 AAC 帧在 mp4 里才被正确重建）。
        const outPath = join(tmpDir, "remux.mp4");
        try {
          await runFfmpeg(ffmpeg, ffmpegRemuxArgs(vPath, outPath, false), 120000, signal);
          outBuf = readFileSync(outPath);
          outExt = "mp4";
          note = `${urls.length} 个分片 · ffmpeg 转封装`;
        } catch (remuxErr) {
          // ADTS 边界错位：分片切点落在 AAC 帧中间时，直接 copy 会失败。
          // 真实故障（2026-11-22 · rerege.tattoo）：站点把 TS 分片伪装成 .jpg，
          // 每个分片都从音频帧中间开始，copy 必然报「Error parsing ADTS frame header」。
          // 退一步重编音频（视频仍 copy，画质无损），通常就能拿到完整成品。
          const detail = String(remuxErr?.message || remuxErr);
          if (!/ADTS|bitstream filters|Invalid data found/i.test(detail)) throw remuxErr;
          console.warn(`[grabber] 转封装 copy 失败，改用音频重编码：${detail.slice(-200)}`);
          const retryPath = join(tmpDir, "remux2.mp4");
          await runFfmpeg(ffmpeg, ffmpegRemuxArgs(vPath, retryPath, true), 300000, signal);
          outBuf = readFileSync(retryPath);
          outExt = "mp4";
          note = `${urls.length} 个分片 · ffmpeg 转封装（音频重编码，修正分片边界）`;
        }
      }
    } else if (audioRaw) {
      note = `${urls.length} 个分片 · 字节拼接（未装 ffmpeg，音频轨未合并）`;
    }
  } catch (err) {
    if (signal?.aborted) throw new Error("下载已取消");
    // 拼接结果本身对 TS / fMP4 已可播放，ffmpeg 失败不该让整次拷贝失败；
    // 但输入若本来就不是媒体字节，绝不能借「降级」把坏文件写出去。
    if (!isSafeMediaBuffer(videoRaw)) throw err;
    console.warn(`[grabber] ffmpeg 处理失败，保留拼接结果：${err?.message ?? err}`);
    outBuf = videoRaw;
    outExt = ext;
    note = `${urls.length} 个分片 · 字节拼接（ffmpeg 失败，已降级）`;
  } finally {
    cleanupTmp();
  }
  if (!isSafeMediaBuffer(outBuf)) {
    throw new Error("处理后的数据不是视频字节，已放弃保存；请重新播放视频后换一个候选");
  }
  return { buffer: outBuf, ext: outExt, note: note + aesLabel(), host, sourceUrl };
}

// --- B 站 playurl 清单：整片下载（绕过「边播边嗅探分片」只能拿到部分片段的局限） ---
// 实测：dash.video[].baseUrl 是「单个完整文件」（SegmentBase mp4，整段媒体就在里面），
// 直接下载每个画质的 baseUrl（失败再用 backupUrl 回退）+ ffmpeg 合成音视频即可拿整片。

/** 用持久化会话发起 B 站 API / 媒体请求（自动带 cookie / UA / Referer） */
function biliHttp() {
  const ses = session.fromPartition("persist:main");
  return {
    async json(url, headers = {}) {
      const res = await ses.fetch(url, {
        headers: { "User-Agent": ses.getUserAgent(), Accept: "application/json", ...headers },
        redirect: "follow",
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} @ ${hostOf(url)}`);
      return res.json();
    },
    async buffer(url, headers = {}, opts = {}) {
      try {
        const res = await ses.fetch(url, {
          headers: { "User-Agent": ses.getUserAgent(), Accept: "*/*", ...headers },
          redirect: "follow",
          signal: AbortSignal.timeout(180000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} @ ${hostOf(url)}`);
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        // 媒体 CDN 可能被 Chromium 层直接拦掉，换 Node https 兜底
        if (!shouldFallbackToNode(err)) throw err;
        const { buffer } = await nodeHttpsBufferWithRetry(
          url,
          { "User-Agent": ses.getUserAgent(), Accept: "*/*", ...headers },
          { timeoutMs: 180000, retries: 1, onProgress: opts.onProgress },
        );
        return buffer;
      }
    },
  };
}

let biliWbiCache = null;
async function getBiliWbi() {
  if (biliWbiCache && Date.now() - biliWbiCache.ts < 10 * 60 * 1000) return biliWbiCache.keys;
  const keys = await fetchWbiKeys(biliHttp());
  biliWbiCache = { keys, ts: Date.now() };
  return keys;
}

/** 下载一条 B 站轨道：主地址失败依次尝试 backupUrl，全部失败才报错（带字节进度） */
async function downloadBiliTrack(track, ctx, onProgress) {
  const candidates = [
    track.baseUrl,
    ...(Array.isArray(track.backupUrl) ? track.backupUrl : []),
  ].filter(Boolean);
  let lastErr = null;
  for (const url of candidates) {
    try {
      const { buffer } = await fetchSessionBuffer(url, ctx, {
        timeoutMs: 180000,
        onProgress,
        stage: "完整视频下载",
      });
      if (buffer && buffer.length) return buffer;
      lastErr = new Error("空响应");
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `下载 B 站媒体失败：${lastErr?.message || "全部地址均不可用"}` +
      (candidates[0] ? ` · ${shortUrl(candidates[0])}` : ""),
  );
}

/** 拉 playurl 清单（view 补 cid → playurl → 解析），供 UI 选择画质 */
async function biliManifestFor(ref) {
  const wbi = await getBiliWbi();
  const manifest = await buildBiliManifest(biliHttp(), wbi, ref);
  const common = {
    ok: true,
    type: manifest.type,
    duration: manifest.duration,
    clipDuration: manifest.clipDuration || 0,
    title: manifest.title || "",
    ref,
    episode: manifest.episode || null,
    mainAlt: manifest.mainAlt || null,
    seasonTitle: manifest.seasonTitle || "",
    notice: manifest.notice || "",
    preview: !!manifest.preview,
  };
  if (manifest.type === "dash") {
    return {
      ...common,
      video: manifest.video.map((v) => ({
        id: v.id,
        desc: v.desc,
        bandwidth: v.bandwidth,
        width: v.width,
        height: v.height,
      })),
      audio: manifest.audio.map((a) => ({ id: a.id, desc: a.desc, bandwidth: a.bandwidth })),
    };
  }
  // flv / mp4（durl 直链）：大会员未登录时接口只给这一段试看
  return { ...common, streams: manifest.streams?.length || 0 };
}

/** B 站整片下载入口：取清单 → 选画质 → 下载 video(+audio) → ffmpeg 合成 → 落盘 */
function startBiliSave(wc, ref, payload = {}) {
  if (!wc || wc.isDestroyed()) return { ok: false, error: "页面视图已关闭" };
  const id = ++grabSeq;
  const pageUrl = isHttpUrl(wc.getURL()) ? wc.getURL() : "https://www.bilibili.com";
  const ctx = { wcId: wc.id, pageUrl };
  const title = String(payload.pageTitle || wc.getTitle() || "bilibili").slice(0, 120);
  const rec = {
    id,
    filename: safeStreamName(title, "mp4"),
    url: "",
    kind: "video",
    pageUrl,
    pageTitle: title,
    host: "api.bilibili.com",
    state: "starting",
    path: "",
    size: 0,
    time: Date.now(),
    attempt: 1,
  };
  sendToUI("omnibox:grabber-item", { phase: "start", ...publicGrab(rec) });
  mirrorGrabTask("start", rec);

  // 进度双写：拷贝记录（grabber-item）+ 下载面板（download）。
  // 整片拷贝走主进程 buffer、没有 DownloadItem，不镜像的话「下载」面板永远是空的。
  let lastPct = -1;
  let lastAt = 0;
  const pushProgress = (percent, note, received = 0, total = 0) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const now = Date.now();
    if (pct === lastPct && now - lastAt < 300) return;
    lastPct = pct;
    lastAt = now;
    sendToUI("omnibox:grabber-item", {
      phase: "progress",
      id,
      state: "progressing",
      percent: pct,
      note,
      received,
      total,
      size: received,
    });
    mirrorGrabTask("progress", rec, { percent: pct, received, total });
  };

  void (async () => {
    try {
      pushProgress(1, "正在获取画质清单…");
      const wbi = await getBiliWbi();
      // 番剧：允许指定「同名正片」的 ep_id（当前页可能停在 30 秒预告上）
      const effRef = payload.epId ? { ...ref, epId: String(payload.epId) } : ref;
      const manifest = await buildBiliManifest(biliHttp(), wbi, effRef);
      let buffer;
      let ext = "mp4";
      let note = "";
      if (manifest.type === "flv") {
        const buffers = [];
        for (const s of manifest.streams || []) {
          buffers.push(await downloadBiliTrack({ baseUrl: s.url, backupUrl: s.backupUrl }, ctx));
        }
        buffer = Buffer.concat(buffers);
        ext = "flv";
        note = `${manifest.streams?.length || 0} 段 FLV 拼接`;
      } else if (manifest.type === "mp4") {
        // durl 直链（单文件 mp4）：大会员内容未登录时接口只给这一段试看片段
        const s = (manifest.streams || [])[0];
        if (!s) throw new Error("接口未返回可下载的媒体地址");
        buffer = await downloadBiliTrack(
          { baseUrl: s.url, backupUrl: s.backupUrl },
          ctx,
          (received, len) => {
            const ratio = len > 0 ? Math.min(1, received / len) : 0;
            pushProgress(
              Math.round(2 + 90 * ratio),
              `下载媒体${len > 0 ? " · " + progressNote(received, len) : ""}`,
              received,
              len,
            );
          },
        );
        ext = "mp4";
        const clipSec = Math.round(Number(manifest.clipDuration) || Number(manifest.duration) || 0);
        const fullSec = manifest.episode ? Math.round(Number(manifest.episode.duration) || 0) : 0;
        note = manifest.preview
          ? `试看片段 ${clipSec} 秒${fullSec ? `（完整 ${fullSec} 秒）` : ""}`
          : `单文件 mp4 · ${clipSec} 秒`;
      } else {
        const video = pickQuality(manifest.video, payload.qn);
        if (!video) throw new Error("没有可用的视频画质");
        const wantAudio = payload.withAudio !== false;
        const audio = wantAudio ? pickQuality(manifest.audio, 0) : null;
        const vBuf = await downloadBiliTrack(video, ctx, (received, len) => {
          const ratio = len > 0 ? Math.min(1, received / len) : 0;
          pushProgress(
            Math.round(2 + 68 * ratio),
            `下载视频轨${len > 0 ? " · " + progressNote(received, len) : ""}`,
            received,
            len,
          );
        });
        const ffmpeg = findFfmpeg();
        if (audio && ffmpeg) {
          const aBuf = await downloadBiliTrack(audio, ctx, (received, len) => {
            const ratio = len > 0 ? Math.min(1, received / len) : 0;
            pushProgress(
              Math.round(70 + 25 * ratio),
              `下载音轨${len > 0 ? " · " + progressNote(received, len) : ""}`,
              received,
              len,
            );
          });
          pushProgress(96, "正在用 ffmpeg 合成音视频…");
          const tmpDir = join(app.getPath("temp"), `omnibox-bili-${id}`);
          mkdirSync(tmpDir, { recursive: true });
          try {
            const vPath = join(tmpDir, "video.mp4");
            const aPath = join(tmpDir, "audio.m4a");
            const outPath = join(tmpDir, "merged.mp4");
            writeFileSync(vPath, vBuf);
            writeFileSync(aPath, aBuf);
            await runFfmpeg(ffmpeg, ffmpegMuxArgs(vPath, aPath, outPath));
            buffer = readFileSync(outPath);
            ext = "mp4";
            note = `${video.desc} · ffmpeg 合并音视频`;
          } finally {
            try {
              for (const f of readdirSync(tmpDir)) unlinkSync(join(tmpDir, f));
            } catch {
              /* 忽略 */
            }
            try {
              rmdirSync(tmpDir);
            } catch {
              /* 忽略 */
            }
          }
        } else {
          buffer = vBuf;
          ext = "mp4";
          note = audio ? `${video.desc} · 未装 ffmpeg，仅视频无音轨` : `${video.desc} · 仅视频轨`;
        }
      }
      // 文件名：番剧用「剧名-集号」，普通视频沿用页面标题
      const filename = safeStreamName(
        manifest.episode
          ? `${manifest.seasonTitle || "bilibili"}-${manifest.episode.title || ""}`.trim()
          : title,
        ext,
      );
      const outPath = uniquePath(join(grabberDir(), filename));
      writeFileSync(outPath, buffer);
      sendToUI("omnibox:grabber-item", {
        phase: "finish",
        id,
        filename,
        path: outPath,
        size: buffer.length,
        state: "completed",
        note,
        url: "",
        kind: "video",
        host: "api.bilibili.com",
        percent: 100,
      });
      mirrorGrabTask("done", rec, {
        path: outPath,
        url: rec.pageUrl,
        total: buffer.length,
        received: buffer.length,
      });
    } catch (err) {
      const note = String(err?.message || err).slice(0, 400);
      sendToUI("omnibox:grabber-item", {
        phase: "finish",
        id,
        state: "failed",
        note,
      });
      mirrorGrabTask("failed", rec, { note });
    }
  })();
  return { ok: true, id, filename: rec.filename };
}

/** 投放区「整片拷贝」入口：异步执行，进度与结果走 grabber-item 事件 */
function startStreamGrab(wc, payload = {}) {
  if (!wc || wc.isDestroyed()) return { ok: false, error: "页面视图已关闭" };
  const id = ++grabSeq;
  const title = String(payload.pageTitle || "video").slice(0, 120);
  const pageUrl = isHttpUrl(payload.pageUrl) ? String(payload.pageUrl) : "";
  const ctx = { wcId: wc.id, pageUrl };
  const rec = {
    id,
    filename: safeStreamName(title, "mp4"),
    url: String(payload.url || ""),
    kind: "video",
    pageUrl,
    pageTitle: title,
    host: "",
    state: "starting",
    path: "",
    size: 0,
    time: Date.now(),
    attempt: 1,
  };
  // 整片拷贝是主进程内拉 buffer，不经过 DownloadItem：没有可取消按钮时会永远
  // 停在某个百分比。这里给每个任务挂 AbortController + 总超时，用户可随时中止。
  const controller = new AbortController();
  const task = { controller, timer: 0, stallTimer: 0, reason: "" };
  streamTasks.set(id, task);
  // 长视频分片多，4 分钟不够；解析出片数后按片数放宽（上限 30 分钟），
  // 短任务仍保持 4 分钟快速失败。
  const armTimer = (ms) => {
    clearTimeout(task.timer);
    task.timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      task.reason = "timeout";
      controller.abort();
    }, ms);
  };
  // 停滞看门狗：每次收到字节就重置；超过 STREAM_STALL_MS 没有任何字节返回，
  // 说明 CDN 挂起或首字节前就卡死，立即中止而非傻等总预算超时。
  const resetStall = () => {
    clearTimeout(task.stallTimer);
    task.stallTimer = setTimeout(() => {
      if (controller.signal.aborted) return;
      task.reason = "stalled";
      controller.abort();
    }, STREAM_STALL_MS);
  };
  armTimer(STREAM_GRAB_TIMEOUT_MS);
  resetStall();

  sendToUI("omnibox:grabber-item", { phase: "start", ...publicGrab(rec) });
  mirrorGrabTask("start", rec);
  void (async () => {
    try {
      const startedAt = rec.time;
      const result = await assembleStream(
        payload,
        ctx,
        id,
        (phase, extra) => {
          if (phase !== "progress") return;
          mirrorGrabTask("progress", rec, {
            percent: extra?.percent,
            received: extra?.received || 0,
            total: extra?.total || 0,
            totalEstimated: !!extra?.totalEstimated,
            note: extra?.note || "",
          });
        },
        {
          signal: controller.signal,
          workDir: grabberDir(),
          nameFor: (ext) => safeStreamName(title, ext, startedAt),
          onBytes: resetStall,
          onSegmentCount: (n) =>
            armTimer(Math.max(STREAM_GRAB_TIMEOUT_MS, Math.min(30 * 60 * 1000, n * 1500))),
        },
      );
      let outPath, filename, size;
      if (result.filePath) {
        // 长视频已直接写入最终文件；只读头部做安全校验，不把整文件读进内存
        if (!isSafeMediaBuffer(readHead(result.filePath))) {
          try {
            unlinkSync(result.filePath);
          } catch {
            /* 忽略 */
          }
          throw new Error("拷贝结果不是视频数据，已取消保存；请重新播放视频后换一个候选");
        }
        outPath = result.filePath;
        filename = basename(outPath);
        size = Number(result.size) || statSync(outPath).size;
      } else {
        // 小片数走内存路径，写盘前最后一道闸
        if (!isSafeMediaBuffer(result.buffer)) {
          throw new Error("拷贝结果不是视频数据，已取消保存；请重新播放视频后换一个候选");
        }
        filename = safeStreamName(title, result.ext, startedAt);
        outPath = uniquePath(join(grabberDir(), filename));
        writeFileSync(outPath, result.buffer);
        size = result.buffer.length;
      }
      sendToUI("omnibox:grabber-item", {
        phase: "finish",
        id,
        filename,
        path: outPath,
        size,
        state: "completed",
        note: result.note,
        url: result.sourceUrl,
        kind: "video",
        host: result.host,
        percent: 100,
      });
      mirrorGrabTask("done", rec, {
        path: outPath,
        url: result.sourceUrl,
        total: size,
        received: size,
      });
    } catch (err) {
      const cancelled = task.reason === "user";
      const timedOut = task.reason === "timeout";
      const stalled = task.reason === "stalled";
      // 把 HTTP 状态 / 内容类型 / 阶段翻译成具体原因，随失败事件一起下发。
      // 以前只有一句 err.message（如 "HTTP 403"）或干脆没有 note，UI 只能靠
      // 「多为防盗链 / 签名过期 / 站点拦截」这段兜底猜测糊过去。
      const diag = classifyStreamFailure(err, {
        host: rec.host || hostOf(rec.url || rec.pageUrl || ""),
        stage: String(err?.stage || "整片拷贝"),
      });
      let note = stalled
        ? "下载停滞：服务器长时间没有返回任何数据，已自动停止。请重新播放视频后再试。"
        : timedOut
          ? "下载超时：服务器长时间没有响应，已自动停止。请重新播放视频后再试。"
          : cancelled
            ? "已取消本次整片拷贝"
            : diag.note;
      // 粘贴地址拷贝没有「播放页面 / 虚线框」这个上下文：失败时把指引换成
      // 「重新粘贴有效地址」，否则用户会去找一个根本不存在的虚线框。
      if (payload.fromPaste && !cancelled) {
        note = String(note).replace(
          /请重新播放视频[^。；]*[。；]?/g,
          "请重新粘贴一个有效的视频地址。",
        );
        note = String(note).replace(/重新播放视频后选择真实的视频分片候选/g, "重新粘贴清单地址");
      }
      const state = cancelled ? "cancelled" : "failed";
      const diagnosis = cancelled ? null : diag;
      sendToUI("omnibox:grabber-item", { phase: "finish", id, state, note, diagnosis });
      mirrorGrabTask("failed", rec, { note, state, diagnosis });
    } finally {
      clearTimeout(task.timer);
      clearTimeout(task.stallTimer);
      streamTasks.delete(id);
    }
  })();
  return { ok: true, id, filename: rec.filename };
}

// ---------------------------------------------------------------------------
// 页面缩放：Chromium 的 setZoomLevel 按 origin 记忆（刷新后保持），
// 这里只负责把「当前页面的档位」变成 UI 可读的百分比，并在变化时回推。
// 历史行为：Ctrl +/=、-、0 已在 before-input-event 里直接调 zoomBy / setZoomLevel。
// ---------------------------------------------------------------------------

/** zoom level → 百分比。Chromium 每级是 1.2 倍，level 0 = 100%。 */
function zoomPercent(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return 100;
  return Math.round(Math.pow(1.2, n) * 100);
}

/** 百分比 → 最近的 zoom level（UI 档位菜单用） */
function zoomLevelFromPercent(percent) {
  const n = Number(percent);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.log(n / 100) / Math.log(1.2);
}

/** 缩放档位的合法边界：50% ~ 250%，与既有 -3~5 基本一致 */
const ZOOM_MIN = -3;
const ZOOM_MAX = 5;

/** 当前活动页的 WebContents（起始页 / 无标签时为 null） */
function zoomCurrentWc() {
  const entry = tabViews.get(String(activeTabId));
  const wc = entry?.view?.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

/** 缩放状态快照：UI 用它渲染百分比按钮，切标签/导航后主动拉一次 */
function zoomStateForUI() {
  const wc = zoomCurrentWc();
  const level = wc ? wc.getZoomLevel() : 0;
  return { ok: true, level, percent: zoomPercent(level), min: ZOOM_MIN, max: ZOOM_MAX };
}

/** 把最新档位推给 UI：快捷键在网页视图里触发，UI 自己收不到 keydown */
function publishZoom() {
  sendToUI("omnibox:zoom-changed", zoomStateForUI());
}

/** 每站点缩放（保留原函数名与 ±0.1 步进，快捷键/滚轮共用） */
function zoomBy(wc, delta) {
  if (!wc || wc.isDestroyed()) return zoomStateForUI();
  const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, wc.getZoomLevel() + delta));
  wc.setZoomLevel(next);
  publishZoom();
  return zoomStateForUI();
}

/** 按绝对 level / 百分比设置缩放，供 UI 档位菜单调用 */
function zoomSet(level, percent) {
  const wc = zoomCurrentWc();
  if (!wc) return zoomStateForUI();
  const raw = level === undefined || level === null ? zoomLevelFromPercent(percent) : Number(level);
  const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number.isFinite(raw) ? raw : 0));
  wc.setZoomLevel(next);
  publishZoom();
  return zoomStateForUI();
}

/** 重置为 100%（档位 0） */
function zoomReset() {
  const wc = zoomCurrentWc();
  if (!wc) return zoomStateForUI();
  wc.setZoomLevel(0);
  publishZoom();
  return zoomStateForUI();
}

/** 无痕会话的分区名：非 persist 前缀 → 纯内存，进程退出即消失 */
const INCOGNITO_PARTITION = "minibrowser-incognito";

/**
 * 创建（或复用）某个标签的真实视图。
 *
 * incognito=true 时使用非持久化 partition（纯内存会话）：cookie / localStorage /
 * IndexedDB 全部不落盘，窗口关闭即销毁。
 * 为什么不用「退出时清理」：清理方案存在「已写盘但尚未清理」的窗口期，
 * 而从一开始就不写盘没有这个窗口。
 */
function ensureView(tabId, url, opts = {}) {
  const existing = tabViews.get(tabId);
  if (existing) return existing;

  const incognito = !!opts.incognito;
  const view = new WebContentsView({
    webPreferences: {
      // 持久化分区：登录态 / cookie 跨会话保留 —— 这是「真浏览器」的核心
      // 无痕标签改用非 persist 分区：Chromium 对非 persist 分区不做磁盘持久化
      partition: incognito ? INCOGNITO_PARTITION : "persist:main",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false, // 多数浏览场景无需拼写检查：每个 WebContents 省去字典加载与输入时的逐词校验开销
      // document_start 注入：去广告 CSS + 资源拷贝投放区（单文件，沙箱 preload 不能拆分）
      preload: CONTENT_PRELOAD,
    },
  });
  // createdAt / lastActiveAt 供后台标签休眠计时（见 hibernateIdleTabs）
  const entry = {
    id: view.webContents.id,
    view,
    incognito,
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
  };
  tabViews.set(tabId, entry);
  win?.contentView.addChildView(view);
  view.setVisible(false);
  view.setBounds(stageBounds);

  const wc = view.webContents;
  // 每个 webContents 单独覆盖 UA：session.setUserAgent 只改请求头，
  // 页面里的 navigator.userAgent 仍会带 "Electron/<版本>"（实测 Electron 45.3.2）。
  // Turnstile 等人机校验读的是 navigator.userAgent，所以必须落到 webContents 层。
  try {
    wc.setUserAgent(CHROME_UA);
  } catch (err) {
    console.warn(`[ua] 视图 ${wc.id} 覆盖 UA 失败：${err?.message ?? err}`);
  }
  // 主世界反指纹脚本必须在首个页面加载前注入；tab:navigate 会等这个 Promise。
  // WebRTC 策略是同步生效的，网络层防护则与注入无关、始终有效。
  //
  // ★ 时序要点（2026-11 实测定位）：
  //   反指纹脚本通过 CDP 的 Page.addScriptToEvaluateOnNewDocument 注册。
  //   这条命令**必须第一时间发出**（不能先 await Page.enable）——
  //   Page.enable 在渲染进程未创建时会挂起，先等它会把注册命令拖到真实导航之后，
  //   首屏就完全拿不到指纹补丁，页面仍是原生 Chromium 指纹
  //   （实测 Not:A-Brand/8 + Chromium/156），而请求头层已伪装成
  //   Google Chrome + Not-A.Brand 99 —— 「请求头说 Chrome、页内说 Chromium」
  //   的自相矛盾正是 Cloudflare Turnstile 判定伪装客户端的主要手段。
  //   现在注册命令先发，它在渲染进程初始化阶段即被处理，
  //   页面**第一个内联脚本**就已经读到补丁后的指纹，且全程无需任何额外导航，
  //   因此不会与页面自身的 loadURL 抢导航。
  entry.privacyReady = (async () => {
    try {
      await privacy?.attachToWebContents(wc);
    } catch (err) {
      console.warn(`[privacy] 视图 ${wc.id} 注入失败：${err?.message ?? err}`);
    }
  })();

  wc.on("page-title-updated", (_e, title) => {
    sendToUI("omnibox:tab-title", { tabId, title });
  });
  /**
   * 音频状态：哪个标签在出声 / 是否被静音。
   *
   * 这是「多标签浏览器」最基础的一层反馈——十几个标签同时开着时，
   * 用户需要一眼看出声音从哪来、并能就地静音，否则只能一个个关。
   * Chromium 在页面开始/停止发声时会触发这两个事件，不需要轮询。
   */
  const pushAudio = () => {
    if (wc.isDestroyed?.()) return;
    let audible = false;
    let muted = false;
    try {
      audible = wc.isCurrentlyAudible();
    } catch {
      /* 视图已销毁 */
    }
    try {
      muted = wc.isAudioMuted();
    } catch {
      /* 老内核无此方法 */
    }
    sendToUI("omnibox:tab-audio", { tabId, audible, muted });
  };
  wc.on("audio-state-changed", pushAudio);
  // 视图建成即推一次，UI 恢复会话后能拿到初始状态
  pushAudio();
  wc.on("did-navigate", (_e, finalUrl) => {
    sendToUI("omnibox:tab-url", { tabId, url: finalUrl });
    // 缩放按 origin 记忆：导航到新站点后回推一次，百分比按钮才不会显示上一个站的值
    if (String(tabId) === String(activeTabId)) publishZoom();
    void recordVisit(finalUrl, wc.getTitle());
  });
  wc.on("did-navigate-in-page", (_e, finalUrl, isMainFrame) => {
    if (isMainFrame) sendToUI("omnibox:tab-url", { tabId, url: finalUrl });
  });
  wc.on("did-start-loading", () => sendToUI("omnibox:tab-loading", { tabId, loading: true }));
  perf.attach(wc, tabId); // 仅在 OMNIBOX_PERF=1 时绑定导航计时，普通启动零开销
  wc.on("did-stop-loading", () => {
    sendToUI("omnibox:tab-loading", { tabId, loading: false });
    // 外部浏览器经 minibrowser:// 投回的页面：加载完自动弹出候选面板
    const finalUrl = wc.getURL();
    let matched = null;
    for (const t of pendingAutoOpen) {
      if (t === finalUrl || sameHost(t, finalUrl)) {
        matched = t;
        break;
      }
    }
    if (matched) {
      pendingAutoOpen.delete(matched);
      wc.send("grabber:auto-open");
    }
    injectFrameBridges(wc); // 页面与 iframe 资源都加载完，补一次注入
    if (agent?.isEnabled()) void injectAgentHud(wc, agent.hudState()); // 导航后 HUD 被冲掉，补回来
  });
  // 兜底：个别页面 CSP / 沙箱差异可能让 preload 注入失效，dom-ready 时补一次 CSS
  wc.on("dom-ready", () => {
    injectFrameBridges(wc);
    if (agent?.isEnabled()) void injectAgentHud(wc, agent.hudState());
    if (!adblock) return;
    const payload = adblock.getInjectPayload(wc.getURL());
    if (payload.enabled && payload.css) wc.insertCSS(payload.css).catch(() => {});
  });
  // iframe 首次导航 / 播放器换集：preload 不进子 frame，只能靠主进程补注入
  wc.on("did-frame-navigate", () => injectFrameBridges(wc));
  wc.on("did-fail-load", (_e, code, desc, validatedUrl, isMainFrame) => {
    // -3 = ERR_ABORTED：用户主动中断（点链接/停止），不是真失败
    if (!isMainFrame || code === -3) return;
    sendToUI("omnibox:tab-fail", {
      tabId,
      code,
      desc,
      url: validatedUrl,
      explain: explainNetError(code, desc),
    });
  });
  wc.on("render-process-gone", (_e, details) => {
    // 崩溃与「被站点拒绝嵌入」是两件事，必须给不同 UI：原来复用同一张卡，
    // 用户会看到「这个页面可能不允许被嵌入」这种与事实不符的解释。
    const reason = String(details?.reason || "crashed");
    const url = wc.getURL(), crashy = ["crashed", "oom", "abnormal-exit"].includes(reason);
    sendToUI("omnibox:tab-crash", {
      tabId,
      reason,
      url,
      // 只有 crash / oom 这类偶发原因才值得自动重试一次；killed 等属于主动行为
      retryable: crashy,
    });
    // 只记偶发崩溃；killed（主动/系统回收）不算，写入失败绝不影响页面
    if (crashy) markSessionCrash(app.getPath("userData"), url, reason);
    reportRendererGone(reason, details?.exitCode);
  });

  // 页面内 window.open / target=_blank → 新标签页（真浏览器行为）
  wc.setWindowOpenHandler(({ url: target }) => {
    // about:blank / view-source: 也在内部开标签，OAuth 弹窗不会被甩到系统浏览器
    if (canNavigate(target)) sendToUI("omnibox:open-tab", target);
    else if (isSafeExternal(target)) void shell.openExternal(target);
    return { action: "deny" };
  });

  // 页面内快捷键：视图有焦点时 UI 收不到 keydown，必须在这里拦。
  // 只处理「浏览器级」按键，其余（Ctrl+C/V/A 等）交给页面，不干扰输入。
  wc.on("before-input-event", (event, input) => {
    // Ctrl/⌘ + 滚轮缩放：浏览器标准行为。滚轮事件不是 keyDown，须在早退前拦。
    // 只拦「按下控制键的滚轮」，普通滚动原样交给页面，避免影响正常浏览。
    if (input.type === "mouseWheel" && (input.control || input.meta)) {
      event.preventDefault();
      zoomBy(wc, input.deltaY > 0 ? -0.1 : +0.1);
      return;
    }
    if (input.type !== "keyDown") return;
    const ctrl = input.control || input.meta;
    const key = (input.key || "").toLowerCase();

    // --- 阶段 1 补全：与 UI 侧同一套语义（两处焦点路径必须一致） ---
    // Ctrl+Shift+T 恢复关闭标签 / Ctrl+Shift+Delete 清数据
    if (ctrl && input.shift && !input.alt) {
      if (key === "t") {
        event.preventDefault();
        sendToUI("omnibox:shortcut", "reopen-tab");
        return;
      }
      if (key === "n") {
        event.preventDefault();
        sendToUI("omnibox:shortcut", "incognito-tab");
        return;
      }
      if (key === "delete" || key === "backspace") {
        event.preventDefault();
        sendToUI("omnibox:shortcut", "clear-data");
        return;
      }
      if (input.key === "Tab") {
        event.preventDefault();
        sendToUI("omnibox:shortcut", "switch-tab-prev");
        return;
      }
      if (key === "i") {
        event.preventDefault();
        wc.toggleDevTools();
        return;
      }
    }
    // Alt+V 直填 / Alt+Home 主页 / F5 刷新 / Ctrl+1..9 跳标签（与 UI 焦点同语义）
    if (input.alt && !ctrl && !input.shift && (key === "v" || input.key === "Home")) {
      event.preventDefault();
      sendToUI("omnibox:shortcut", key === "v" ? "vault-quick-fill" : "home");
      return;
    }
    if (input.key === "F5") {
      event.preventDefault();
      wc.reload();
      return;
    }
    if (ctrl && !input.alt && !input.shift && /^[1-9]$/.test(key)) {
      event.preventDefault();
      sendToUI("omnibox:shortcut", "switch-tab:" + (Number(key) - 1));
      return;
    }
    // F11 全屏
    if (input.key === "F11") {
      event.preventDefault();
      sendToUI("omnibox:shortcut", "fullscreen");
      return;
    }
    // Ctrl+Tab 相邻切换
    if (ctrl && !input.shift && !input.alt && input.key === "Tab") {
      event.preventDefault();
      sendToUI("omnibox:shortcut", "switch-tab-next");
      return;
    }

    if (ctrl && !input.alt && !input.shift) {
      switch (key) {
        case "t":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "new-tab");
          return;
        case "n":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "new-window");
          return;
        case "d":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "bookmark");
          return;
        case "h":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "history");
          return;
        case "j":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "downloads");
          return;
        case "w":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "close-tab");
          return;
        case "l":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "focus-address");
          return;
        case "r":
          event.preventDefault();
          wc.reload();
          return;
        case "f":
          event.preventDefault();
          // 键盘焦点必须从原生网页视图交回 UI：否则查找框虽然显示、DOM 也 focus 了，
          // 真实按键仍然进网页，用户打不了字。
          try {
            win?.webContents?.focus?.();
          } catch {
            /* 窗口正在销毁 */
          }
          sendToUI("omnibox:shortcut", "find");
          return;
        case "p":
          event.preventDefault();
          sendToUI("omnibox:shortcut", "print");
          return;
        case "=":
        case "+":
          event.preventDefault();
          zoomBy(wc, +0.5);
          return;
        case "-":
          event.preventDefault();
          zoomBy(wc, -0.5);
          return;
        case "0":
          event.preventDefault();
          zoomReset();
          return;
        default:
          break;
      }
      // Ctrl+数字：切到第 N 个标签
      if (/^[1-9]$/.test(key)) {
        event.preventDefault();
        sendToUI("omnibox:shortcut", "switch-tab:" + (Number(key) - 1));
        return;
      }
    }
    if (input.alt && input.key === "ArrowLeft") {
      event.preventDefault();
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      return;
    }
    if (input.alt && input.key === "ArrowRight") {
      event.preventDefault();
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      return;
    }
    if (key === "f5" || (ctrl && key === "f5")) {
      event.preventDefault();
      wc.reload();
      return;
    }
    if (key === "f12") {
      event.preventDefault();
      wc.toggleDevTools();
      return;
    }
    if (key === "escape" && wc.isLoading()) {
      wc.stop();
      return;
    }
  });

  // 右键菜单：真浏览器必备（复制/粘贴/链接/图片/返回）
  wc.on("context-menu", (_e, params) => {
    const menu = new Menu();
    const add = (opts) => menu.append(new MenuItem(opts));

    if (params.linkURL) {
      add({
        label: "在新标签页中打开链接",
        click: () => sendToUI("omnibox:open-tab", params.linkURL),
      });
      add({ label: "复制链接地址", click: () => clipboard.writeText(params.linkURL) });
      menu.append(new MenuItem({ type: "separator" }));
    }
    if (params.mediaType === "image" && params.srcURL) {
      add({
        label: "在新标签页中打开图片",
        click: () => sendToUI("omnibox:open-tab", params.srcURL),
      });
      add({ label: "复制图片地址", click: () => clipboard.writeText(params.srcURL) });
      menu.append(new MenuItem({ type: "separator" }));
    }
    // 资源拷贝：拖动之外的快捷入口，图片 / 视频都走同一条原文件下载链路
    if ((params.mediaType === "image" || params.mediaType === "video") && params.srcURL) {
      const isVideo = params.mediaType === "video";
      add({
        label: `拷贝原${isVideo ? "视频" : "图片"}（保存原文件）`,
        click: () => {
          const res = grabFromContext(wc, params);
          sendToUI("omnibox:grabber-toast", {
            message: res.ok ? `开始拷贝：${res.filename}` : `拷贝失败：${res.error}`,
            tone: res.ok ? "ok" : "warn",
          });
        },
      });
      menu.append(new MenuItem({ type: "separator" }));
    }
    if (params.isEditable) {
      add({ role: "cut", label: "剪切" });
      add({ role: "copy", label: "复制" });
      add({ role: "paste", label: "粘贴" });
      add({ role: "selectAll", label: "全选" });
      menu.append(new MenuItem({ type: "separator" }));
    } else if (params.selectionText && params.selectionText.trim()) {
      add({ role: "copy", label: "复制" });
      menu.append(new MenuItem({ type: "separator" }));
    }
    add({
      label: "返回",
      enabled: wc.navigationHistory.canGoBack(),
      click: () => wc.navigationHistory.goBack(),
    });
    add({
      label: "前进",
      enabled: wc.navigationHistory.canGoForward(),
      click: () => wc.navigationHistory.goForward(),
    });
    add({ label: "刷新", click: () => wc.reload() });
    menu.append(new MenuItem({ type: "separator" }));
    add({ label: "检查元素", click: () => wc.inspectElement(params.x, params.y) });
    add({
      label: "查看页面源码",
      click: () => sendToUI("omnibox:open-tab", "view-source:" + wc.getURL()),
    });

    menu.popup({ window: win });
  });

  if (url && url !== "about:blank" && canNavigate(url)) {
    wc.loadURL(url).catch(() => {});
  }
  return entry;
}

function destroyView(tabId) {
  const entry = tabViews.get(tabId);
  if (!entry) return;
  tabViews.delete(tabId);
  privacy?.detachWebContents(entry.id);
  try {
    win?.contentView.removeChildView(entry.view);
    entry.view.webContents.close();
  } catch {
    // 窗口已销毁时忽略
  }
  // 解引用：其他异步路径（如 tab:navigate 的注入等待）可能仍持有 entry，
  // 保留已销毁的 view 会让它们读到 isDestroyed 为 undefined 的对象并抛 TypeError。
  entry.view = null;
  entry.id = -1;
}

// ---------------------------------------------------------------------------
// 本地检索引擎（子进程）：best-effort，失败不影响浏览
// ---------------------------------------------------------------------------

let engineProc = null;

/**
 * 引擎生命周期日志。
 *
 * 装机版是 GUI 进程，stdout/stderr 没有控制台可看 —— 引擎起不来时用户只会看到
 * 「地址栏联想变少」，等于静默降级。这里把启动/退出码/最后一段 stderr 追加到
 * userData/engine.log，出问题时有据可查；日志失败绝不影响浏览。
 */
const ENGINE_LOG_MAX_BYTES = 512 * 1024;
const ENGINE_STDERR_TAIL = 8 * 1024;

function engineLog(line) {
  try {
    const file = join(app.getPath("userData"), "engine.log");
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, "utf8");
    if (statSync(file).size > ENGINE_LOG_MAX_BYTES) {
      const kept = readFileSync(file, "utf8").slice(-128 * 1024);
      writeFileSync(file, kept, "utf8");
    }
  } catch {
    /* 日志写入失败不能影响启动 */
  }
}

/** 引擎数据目录：装机版写 userData（程序目录只读），源码模式沿用 demo/.data */
function engineDataDir() {
  return app.isPackaged || process.env.OMNIBOX_FORCE_ENGINE === "1"
    ? join(app.getPath("userData"), "engine-data")
    : join(ROOT, "demo", ".data");
}

function startEngine() {
  if (process.env.OMNIBOX_NO_ENGINE === "1") {
    engineLog(`[skip] OMNIBOX_NO_ENGINE=1 version=${app.getVersion()}`);
    return;
  }
  try {
    // Electron 里 process.execPath 是 electron.exe，用 ELECTRON_RUN_AS_NODE=1 以纯 Node 身份跑引擎。
    // 源码模式用 tsx 直接跑 TS；装机版用 build-engine.mjs 预编译的纯 JS 产物（含精简依赖与模型）。
    const packagedEngine = join(ROOT, "engine", "server.mjs");
    const usePackaged = app.isPackaged || process.env.OMNIBOX_FORCE_ENGINE === "1";
    const entry =
      usePackaged && existsSync(packagedEngine) ? packagedEngine : join(ROOT, "demo", "server.ts");
    const args = entry.endsWith(".mjs") ? [entry] : ["--import", "tsx", entry];
    const env = {
      ...process.env,
      PORT: "4321",
      ELECTRON_RUN_AS_NODE: "1",
    };
    if (entry.endsWith(".mjs")) {
      // 预编译入口：指向随包携带的 worker 与模型，不需要 tsx loader
      env.OMNIBOX_WORKER_FILE = join(ROOT, "engine", "storeWorker.mjs");
      env.OMNIBOX_WORKER_PRECOMPILED = "1";
      env.OMNIBOX_MODEL_DIR = join(ROOT, "engine", "models", "bge-small-zh-v1.5");
    }
    env.OMNIBOX_DATA_DIR = engineDataDir();
    engineProc = spawn(process.execPath, args, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stderrTail = [];
    const pushTail = (text) => {
      stderrTail.push(text);
      while (stderrTail.join("").length > ENGINE_STDERR_TAIL) stderrTail.shift();
    };
    engineLog(
      `[start] version=${app.getVersion()} mode=${entry.endsWith(".mjs") ? "packaged" : "source"} ` +
        `pid=${engineProc.pid} entry=${entry} data=${env.OMNIBOX_DATA_DIR}`,
    );
    engineProc.stdout?.on("data", (b) => process.stdout.write(`[engine] ${b}`));
    engineProc.stderr?.on("data", (b) => {
      process.stderr.write(`[engine] ${b}`);
      pushTail(String(b));
    });
    engineProc.on("error", (err) => engineLog(`[error] ${err.message}`));
    engineProc.on("exit", (code, signal) => {
      const tail = stderrTail.join("").trim();
      engineLog(
        `[exit] code=${code ?? "-"} signal=${signal || "-"}` + (tail ? `\n--- stderr tail ---\n${tail}` : ""),
      );
    });
  } catch (err) {
    engineLog(`[error] 启动异常：${err.message}`);
    console.warn("[engine] 启动异常：", err.message);
  }
}

/** 历史回写：走引擎 HTTP（UI 同一条通道），失败静默 */
function recordVisit(url, title) {
  if (!url || !isHttpUrl(url)) return;
  if (process.env.OMNIBOX_NO_ENGINE === "1") return;
  // 隐私防护：引擎要求本机请求带 token 才写真实库；token 只有本机进程可读（0600）
  const headers = { "content-type": "application/json" };
  try {
    const token = readFileSync(join(engineDataDir(), "omni-token"), "utf8").trim();
    if (token) headers["x-omni-token"] = token;
  } catch {
    /* token 不可读时请求会被服务端导向诱饵库，真实库不受影响 */
  }
  fetch(`${OMNIBOX_BASE}/api/visit`, {
    method: "POST",
    headers,
    body: JSON.stringify({ url, title: title || "" }),
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// 窗口状态持久化（尺寸 / 位置 / 最大化）
// ---------------------------------------------------------------------------

const STATE_FILE = join(app.getPath("userData"), "window-state.json");
const PROXY_FILE = join(app.getPath("userData"), "proxy.json");
/** 使用者自行维护的分流域名（相对内置清单「追加」，不覆盖） */
const HOSTS_FILE = join(app.getPath("userData"), "proxy-hosts.json");
/** 异常退出留痕：实现拆在 electron/session/restore.mjs，避免主进程回涨 */
let pendingSessionRestore = null;

function readProxySetting() {
  try {
    const fs = nodeFs;
    const raw = fs.readFileSync(PROXY_FILE, "utf8");
    const obj = JSON.parse(raw);
    return typeof obj.proxyUrl === "string" ? obj.proxyUrl : "";
  } catch {
    return "";
  }
}

function writeProxySetting(proxyUrl) {
  try {
    const fs = nodeFs;
    fs.writeFileSync(PROXY_FILE, JSON.stringify({ proxyUrl: proxyUrl || "" }), "utf8");
  } catch {
    // 写失败不影响当前会话
  }
}

/** 读取自定义分流域名；文件缺失 / 损坏时视为空，绝不让坏配置阻断启动 */
function readExtraHosts() {
  try {
    const fs = nodeFs;
    const obj = JSON.parse(fs.readFileSync(HOSTS_FILE, "utf8"));
    return normalizeHosts(Array.isArray(obj?.extraHosts) ? obj.extraHosts : []);
  } catch {
    return [];
  }
}

function writeExtraHosts(hosts) {
  try {
    const fs = nodeFs;
    fs.writeFileSync(
      HOSTS_FILE,
      JSON.stringify({ extraHosts: normalizeHosts(hosts) }, null, 2),
      "utf8",
    );
  } catch {
    // 写失败不影响当前会话
  }
}

/**
 * 本次会话实际生效的分流清单。
 * 来源：内置清单（或 OMNIBOX_SLOW_HOSTS 整体替换）+ 设置面板持久化 + OMNIBOX_EXTRA_HOSTS。
 * 三处都只是「域名清单」，不含任何代理服务地址。
 */
function effectiveHosts() {
  const envExtra = (process.env.OMNIBOX_EXTRA_HOSTS || "").trim();
  return mergeHosts({
    customBase: (process.env.OMNIBOX_SLOW_HOSTS || "").trim(),
    extras: [...readExtraHosts(), ...(envExtra ? envExtra.split(/[,;\s]+/) : [])],
  });
}

/** 当前是否启用智能分流（供 net:diagnose 判断某域名会不会走代理） */
let proxySplitState = process.env.OMNIBOX_PROXY_SPLIT !== "0";

function readWindowState() {
  try {
    const fs = nodeFs;
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const st = JSON.parse(raw);
    if (typeof st.width === "number" && typeof st.height === "number") return st;
  } catch {
    // 首次启动或文件损坏：用默认值
  }
  return null;
}

let saveStateTimer = null;
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    try {
      const fs = nodeFs;
      const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
      fs.writeFileSync(STATE_FILE, JSON.stringify({ ...b, maximized: win.isMaximized() }), "utf8");
    } catch {
      // 写失败不影响使用
    }
  }, 400);
}

/** 校验保存的位置仍在某块显示器内，避免拔掉外接屏后窗口跑到屏幕外 */
function clampToDisplay(bounds) {
  try {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const a = d.workArea;
      return (
        bounds.x < a.x + a.width &&
        bounds.x + bounds.width > a.x &&
        bounds.y < a.y + a.height &&
        bounds.y + bounds.height > a.y
      );
    });
    if (visible) return bounds;
  } catch {
    // screen 不可用时忽略
  }
  return { width: bounds.width, height: bounds.height };
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

/**
 * 单层 chrome：隐藏标题文字区，只把系统 caption buttons 叠回右上角。
 *
 * 为什么不用 frame:false 全自绘：自绘要自己补拖拽区 / 双击最大化 / 贴边吸附，
 * 任何一处漏掉都是原生行为缺失。titleBarOverlay 走 Chromium 的 Window Controls
 * Overlay，拖拽、双击、贴边仍由 Windows 自己处理。
 *
 * 高度必须与 app.css 里 .tabbar 的计算高度一致（46px = 7 + 34 + 4 + 1 边框），
 * 否则系统按钮和标签栏会错位。
 */
const TITLEBAR_H = 46;
/** 与 app.css 的 --chrome / --text 对齐；主题切换由 UI 通过 IPC 回写 */
const CHROME_COLORS = {
  dark: { color: "#12161d", symbolColor: "#e8edf5" },
  light: { color: "#f5f7fa", symbolColor: "#1b2430" },
};

function createWindow(opts = {}) {
  // 多窗口：新窗口不继承旧窗口的位置记录（否则两个窗口完全重叠）
  const saved = opts.isNew ? null : readWindowState();
  const base = saved ? clampToDisplay(saved) : { width: 1440, height: 900 };

  // 先赋给全局 win（createWindow 内部大量使用 win.*），
  // 随后由 makeContext 把它登记为独立上下文并切换 activeCtx。
  win = new BrowserWindow({
    width: base.width,
    height: base.height,
    ...(typeof base.x === "number" ? { x: base.x, y: base.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: "Mini Browser",
    backgroundColor: "#0b0e13",
    show: process.env.OMNIBOX_HEADLESS === "1" ? false : true,
    // 单层 chrome：内容从窗口左上角 (0,0) 开始，系统按钮以 overlay 形式叠在页面右上角
    titleBarStyle: "hidden",
    titleBarOverlay: { ...CHROME_COLORS.dark, height: TITLEBAR_H },
    webPreferences: {
      preload: join(HERE, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      /**
       * 把「本窗口序号」传给 preload，进而让页面在**脚本执行前**拿到它。
       * 必须在 additionalArguments 里给：app.js 顶部的 STORAGE_KEY 依赖这个值，
       * 而那时 DOM 脚本还没机会向主进程异步询问。
       */
      additionalArguments: [
        "--mb-window-id=" + String(windowContexts.size + 1),
        // 自检 / E2E 下告知渲染层：不要弹「启动自检更新」模态框，避免打断自动化流程
        ...(SELFTEST_MODE ? ["--mb-selftest=1"] : []),
      ],
      // UI 层也开沙箱：preload.cjs 只 require("electron")，用到的 process.platform
      // 由 Electron 的沙箱 polyfill 提供；不暴露任何 Node 能力给 index.html。
      // 由 scripts/check-security.mjs 断言所有 webPreferences 均为 sandbox:true。
      sandbox: true,
    },
  });

  // 建立该窗口的独立上下文，并设为当前窗口（后续所有 proxy 量都指向它）
  {
    const ctx = makeContext(win);
    // 提前捕获 webContents id：窗口 destroy 后 win.webContents 会抛
    // "Object has been destroyed"，closed 回调里不能再读它
    var selfWcId = win.webContents.id;
    ctx.wcId = selfWcId;
    windowContexts.set(selfWcId, ctx);
    flushActiveProxy(); // 先把旧窗口的状态存回去
    focusContext(ctx);
    syncActiveProxy();
    // UI 一加载完就把「本窗口的标签表」交出去，避免两个窗口共用同一份 UI 状态
    win.webContents.on("did-finish-load", () => {
      try {
        win.webContents.send("omnibox:window-ctx", { windowId: ctx.win.webContents.id });
        if (pendingSessionRestore) {
          win.webContents.send("omnibox:session-restored", pendingSessionRestore);
          pendingSessionRestore = null;
        }
      } catch {
        /* 忽略 */
      }
    });
    /**
     * 第三段：UI 首帧。
     *
     * 为什么不能只看 did-finish-load：那只表示「HTML 解析完」，此时首帧可能还没画。
     * 用 requestAnimationFrame 在页面里回调，才代表浏览器已经准备好绘制这一帧。
     * 只埋一次（首次窗口），新开窗口不重复记录，否则同一次启动会有多条样本。
     */
    win.webContents.on("did-finish-load", () => {
      // 埋点没开就一次 JS 都不执行：这段探针此前无条件跑在每次启动上
      if (!startupMeter.enabled) return;
      if (startupMeter.marks().firstPaint !== undefined) return;
      /**
       * 两帧 rAF 代表"已经能画了"，但必须**有界**：
       * 桌面不合成时 rAF 永远不回调，无界等待会让探针挂到 30s 超时，
       * 于是「测不到」被报成「启动慢」。超过 1.5s 就记 timeout，并标 degraded，
       * 由 startup-budget 丢弃这类样本（而不是拿它去比基线）。
       */
      const rafPaint = win.webContents
        .executeJavaScript(
          "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r('raf'))))",
        )
        .catch(() => "error");
      const bounded = new Promise((r) => setTimeout(() => r("timeout"), 1500));
      Promise.race([rafPaint, bounded]).then((paintSource) => {
        startupMeter.mark("firstPaint");
        const row = startupMeter.finish({
          windowCount: windowContexts.size,
          paintSource,
          degraded: paintSource !== "raf",
        });
        // 启动探针：量完首帧就退出，供连测 N 次建立基线（不影响正常启动）
        if (process.env.OMNIBOX_STARTUP_PROBE === "1") {
          console.log("[startup] " + JSON.stringify(row));
          setTimeout(() => app.exit(0), 120);
        }
      });
    });
    // 窗口被点击/聚焦时切换当前上下文
    win.on("focus", () => {
      if (activeCtx === ctx) return;
      flushActiveProxy();
      focusContext(ctx);
      syncActiveProxy();
    });
  }

  if (saved && saved.maximized) win.maximize();
  win.loadFile(APP_HTML);

  const relayout = () => {
    layoutActiveView();
    saveWindowState();
  };
  win.on("resize", relayout);
  win.on("move", saveWindowState);
  win.on("maximize", relayout);
  win.on("unmaximize", relayout);
  win.on("enter-full-screen", relayout);
  win.on("leave-full-screen", relayout);
  win.on("close", saveWindowState);
  win.on("closed", () => {
    /**
     * 此时 win.webContents 已不可访问（读它会抛 "Object has been destroyed"），
     * 所以用创建时捕获的 selfWcId 定位上下文，用 selfWin 比较身份。
     */
    const selfCtx = windowContexts.get(selfWcId);
    windowContexts.delete(selfWcId);
    if (activeCtx && selfCtx && activeCtx === selfCtx) {
      // 当前窗口关掉了：把焦点交给剩下的任意一个窗口，避免所有 IPC 失去目标
      const rest = [...windowContexts.values()];
      if (rest.length) {
        activeCtx = rest[rest.length - 1];
        syncActiveProxy();
        try {
          activeCtx.win.focus();
        } catch {
          /* 忽略 */
        }
      } else {
        activeCtx = null;
        win = null;
        tabViews = new Map();
        activeTabId = null;
      }
    }
  });

  // UI 自身（chrome 层）的 window.open 也转成新标签
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (canNavigate(url)) sendToUI("omnibox:open-tab", url);
    else if (isSafeExternal(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // ---- UI 窗口导航锁（P0 安全底线）-------------------------------------------
  // preload 会跟随该 webContents 的每一次导航生效，所以 UI 一旦离开自己的 index.html，
  // 那个页面就继承了全部 IPC 能力（agent 令牌 / 更新源 / 保险库 / 打开任意文件）。
  // 这里把「离开自身页面」的导航全部拦下：网页类地址转成内部新标签（保留正常语义），
  // 其余（file: / data: / javascript: / 自定义协议）直接丢弃并只记一条日志。
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (isUiOwnUrl(targetUrl)) return; // 自身页面（含 hash 跳转）放行
    event.preventDefault();
    if (canNavigate(targetUrl)) {
      sendToUI("omnibox:open-tab", targetUrl);
      return;
    }
    console.warn(`[ui] 已拦截 UI 窗口导航（非自身页面）：${String(targetUrl).slice(0, 200)}`);
  });
  // 请求级兜底：**已放弃**，原因记录在此以免后人重走。
  // 思路是「UI 窗口用默认 session，在 onBeforeRequest 里只放行 index.html 一个主文档」，
  // 这确实能覆盖 loadURL。实测代价是 UI 自身首次加载也会被这套规则牵连（自检直接超时），
  // 且该 session 上若将来出现其它 webRequest 消费者，会与 Electron「每事件仅一个 listener」
  // 的约束冲突（去广告 / 隐私已经踩过这个坑）。
  // 结论：loadURL 只对主进程代码开放，不构成外部攻击面，靠 IPC 来源校验兜底即可。
  // 新窗口 / window.open 落到 UI 层时同样只允许转标签，不允许真的开窗
  win.webContents.on("will-redirect", (event, targetUrl) => {
    if (isUiOwnUrl(targetUrl)) return;
    event.preventDefault();
    console.warn(`[ui] 已拦截 UI 窗口重定向：${String(targetUrl).slice(0, 200)}`);
  });
  /**
   * 关于「主进程 loadURL 能否把 UI 导航走」：
   * 实测它**不触发** will-navigate（Electron 语义），因此无法在导航前拦下。
   * 但这条路只对主进程自己的代码开放——页面脚本、拖入的文件、外部链接都只能走
   * 页面内导航，那条已被 will-navigate 拦死（并有对抗测试守住）。
   *
   * 曾尝试在 did-start-navigation 里 stop() + loadFile 拉回，结论是**不该做**：
   *  - stop() 会让渲染进程崩溃（实测 crashpad 报错）；
   *  - 拉回与当前导航竞态，结果不稳定，反而制造「有时被带走」的错觉。
   * 真正的防线是 IPC 层：assertTrustedSender 只认 UI 自己的 index.html 帧，
   * 即使 UI 被 loadURL 换掉，那个页面也拿不到任何敏感能力（对抗测试已验证：
   * agentState 拿不到令牌、vaultList 返回 untrusted sender）。
   */
}

// ---------------------------------------------------------------------------
// IPC：内置去广告
// ---------------------------------------------------------------------------

/** content preload 用 sendSync 同步取规则，避免首帧闪烁；handler 只做纯内存读取 */
ipcMain.on("adblock:inject-payload", (event, payload = {}) => {
  event.returnValue = adblock
    ? adblock.getInjectPayload(String(payload.url || ""))
    : { enabled: false, css: "", selectors: [], host: "" };
});

registerUiHandler("adblock:get", () => (adblock ? adblock.getState() : null), { deny: DENY_NULL });
registerUiHandler("adblock:set-enabled", (_e, { enabled } = {}) => adblock?.setEnabled(enabled), {
  deny: DENY_OBJ,
});
registerUiHandler(
  "adblock:set-site",
  (_e, { host, enabled } = {}) => adblock?.setSiteEnabled(host, enabled),
  { deny: DENY_OBJ },
);
registerUiHandler("adblock:hits", (_e, { limit } = {}) => adblock?.getHits(limit) ?? [], {
  deny: DENY_ARR,
});
registerUiHandler("adblock:set-custom", (_e, { text } = {}) => adblock?.setCustomRules(text), {
  deny: DENY_OBJ,
});
registerUiHandler("adblock:update", (_e, { url } = {}) => adblock?.updateFromUrl(url), {
  deny: DENY_OBJ,
});
registerUiHandler("adblock:rollback", () => adblock?.rollback(), { deny: DENY_OBJ });
registerUiHandler("adblock:reset", () => adblock?.resetToDefault(), { deny: DENY_OBJ });
registerUiHandler("adblock:source", (_e, { url } = {}) => adblock?.setSourceUrl(url), {
  deny: DENY_OBJ,
});

// --- 资源拷贝工具 -----------------------------------------------------------
/** 内容视图 document_start 用 sendSync 取开关：只读内存，不做 IO */
ipcMain.on("grabber:state", (event) => {
  const cfg = getGrabberConfig();
  event.returnValue = {
    enabled: cfg.enabled,
    picker: cfg.picker,
    dir: cfg.dir || defaultGrabberDir(),
    dockPos: cfg.dockPos || null,
  };
});

/**
 * 拷贝栏拖动后的停靠位置：由内容视图 preload 回写，全局共享（同一位置应用到所有网页）。
 * 只接受来自我们自己的内容视图 / UI 帧的调用，位置经 cleanDockPos 校验为有限数字。
 * 传 null / 空对象表示复位到默认右下角。
 */
ipcMain.on("grabber:set-dock-pos", (event, payload) => {
  if (!assertTrustedSender(event, { allowContent: true }).ok) return;
  const pos = payload && typeof payload === "object" ? cleanDockPos(payload) : null;
  try {
    saveGrabberConfig({ dockPos: pos });
  } catch {
    /* 配置写入失败不影响本次拖动 */
  }
});

/** 页面动态插入播放器 iframe：preload 通知主进程给新子 frame 补注入桥脚本 */
ipcMain.on("grabber:inject-frames", (event) => {
  try {
    injectFrameBridges(event.sender);
  } catch {
    /* 视图销毁中 */
  }
});

registerUiHandler(
  "grabber:get-config",
  () => {
    const cfg = getGrabberConfig();
    return { enabled: cfg.enabled, picker: cfg.picker, dir: cfg.dir || defaultGrabberDir() };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "grabber:set-enabled",
  (_e, { enabled } = {}) => {
    const cfg = saveGrabberConfig({ enabled: !!enabled });
    broadcastToViews("grabber:state-changed", { enabled: cfg.enabled, picker: cfg.picker });
    sendToUI("omnibox:grabber-state", { enabled: cfg.enabled, picker: cfg.picker });
    // 开启时给已加载页面里的 iframe 立即补注入；关闭时由 preload 广播 state 让桥脚本停用
    if (cfg.enabled) {
      for (const { view } of tabViews.values()) injectFrameBridges(view.webContents);
    }
    return { enabled: cfg.enabled, picker: cfg.picker };
  },
  { deny: DENY_OBJ },
);

/** 拾取模式：自有 pointer 拖放，自定义播放器必须靠它；Alt+拖 始终可用 */
registerUiHandler(
  "grabber:set-picker",
  (_e, { enabled } = {}) => {
    const cfg = saveGrabberConfig({ picker: !!enabled });
    broadcastToViews("grabber:state-changed", { enabled: cfg.enabled, picker: cfg.picker });
    sendToUI("omnibox:grabber-state", { enabled: cfg.enabled, picker: cfg.picker });
    return { picker: cfg.picker };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "grabber:choose-dir",
  async () => {
    const current = getGrabberConfig().dir || defaultGrabberDir();
    const res = await dialog.showOpenDialog(win, {
      title: "选择资源拷贝的保存目录",
      defaultPath: current,
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !Array.isArray(res.filePaths) || !res.filePaths[0]) {
      return { ok: false, dir: current };
    }
    const dir = res.filePaths[0];
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* 下载时会再报错 */
    }
    saveGrabberConfig({ dir });
    return { ok: true, dir };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "grabber:reset-dir",
  () => {
    saveGrabberConfig({ dir: "" });
    return { dir: defaultGrabberDir() };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "grabber:open-dir",
  () => {
    const dir = grabberDir();
    void shell.openPath(dir);
    return { ok: true, dir };
  },
  { deny: DENY_OBJ },
);

/** 内容视图投放区 → 原始文件下载 */
registerUiHandler("grabber:save", (event, payload = {}) => startGrab(event.sender, payload), {
  allowContent: true,
  deny: DENY_OBJ,
});

/** blob / MSE 视频：返回该页面观察到的真实媒体请求与分片组 */
registerUiHandler(
  "grabber:stream-candidates",
  (event) => streamCandidatesFor(event.sender?.id ?? -1),
  { allowContent: true, deny: DENY_ARR },
);

/** HLS / DASH / 分片组：整片下载并合并落盘 */
registerUiHandler(
  "grabber:stream-save",
  (event, payload = {}) => startStreamGrab(event.sender, payload),
  { allowContent: true, deny: DENY_OBJ },
);

/** B 站：拉 playurl 清单，返回可选画质（视频 + 音轨）供 UI 选择 */
registerUiHandler(
  "grabber:bilibili-manifest",
  async (event) => {
    const wc = event.sender;
    const pageUrl = isHttpUrl(wc.getURL()) ? wc.getURL() : "";
    if (!isBiliVideoPage(pageUrl)) return { ok: false, reason: "not-bilibili" };
    const ref = extractBiliRef(pageUrl);
    try {
      return await biliManifestFor(ref);
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  },
  { allowContent: true, deny: DENY_OBJ },
);

/** B 站：按画质整片下载并合成音视频落盘 */
registerUiHandler(
  "grabber:bilibili-save",
  (event, payload = {}) => {
    const wc = event.sender;
    const pageUrl = isHttpUrl(wc.getURL()) ? wc.getURL() : "";
    const ref = extractBiliRef(pageUrl);
    const merged = {
      ...payload,
      pageTitle: String(payload.pageTitle || wc.getTitle() || "").slice(0, 120),
    };
    return startBiliSave(wc, ref, merged);
  },
  { allowContent: true, deny: DENY_OBJ },
);

/** 复制真实地址给 yt-dlp / ffmpeg 等外部工具（页面没有剪贴板权限） */
registerUiHandler(
  "grabber:copy-url",
  (_e, { url } = {}) => {
    if (!isHttpUrl(url)) return { ok: false };
    clipboard.writeText(String(url));
    return { ok: true };
  },
  { allowContent: true, deny: DENY_OBJ },
);

// --- 下载控制：暂停 / 继续 / 取消 / 重试 / 打开 / 打开所在文件夹 ---
registerUiHandler(
  "download:pause",
  (_e, { id } = {}) => {
    const r = downloads.get(Number(id));
    if (r && r.item && !r.item.isPaused()) {
      r.item.pause();
      return { ok: true };
    }
    return { ok: false };
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "download:resume",
  (_e, { id } = {}) => {
    const r = downloads.get(Number(id));
    if (r && r.item && r.item.isPaused()) {
      r.item.resume();
      return { ok: true };
    }
    return { ok: false };
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "download:cancel",
  (_e, { id } = {}) => {
    // 整片拷贝（synthetic）没有 DownloadItem，但同样要能中止卡住的任务
    const sid = String(id ?? "");
    if (sid.startsWith("grab-")) {
      const t = streamTasks.get(Number(sid.slice(5)));
      if (!t || t.controller.signal.aborted) return { ok: false };
      t.reason = "user";
      t.controller.abort();
      return { ok: true };
    }
    const r = downloads.get(Number(id));
    if (r && r.item) {
      try {
        r.item.cancel();
      } catch (_) {}
      return { ok: true };
    }
    return { ok: false };
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "download:retry",
  (_e, { id } = {}) => {
    const r = downloads.get(Number(id));
    if (r && r.url && win && !win.isDestroyed()) {
      win.webContents.downloadURL(r.url);
      return { ok: true };
    }
    return { ok: false };
  },
  { deny: DENY_OBJ },
);
/**
 * 下载文件「打开 / 定位」的路径白名单。
 *
 * 旧实现只判断 existsSync(path)：任意路径都会被交给 shell.openPath，
 * 一旦渲染层被污染（例如 UI 被导航到不可信页面），等于任意程序执行。
 * 现在只接受三类路径：
 *   ① 系统下载目录下  ② 资源拷贝目录下  ③ 本进程实际写出过的路径（trustedFilePaths）
 */
function isTrustedDownloadPath(p) {
  if (!p || typeof p !== "string") return false;
  if (trustedFilePaths.has(String(p))) return true;
  try {
    if (isWithinDir(p, app.getPath("downloads"))) return true;
    if (isWithinDir(p, grabberDir())) return true;
  } catch {
    /* 目录不可用时按不信任处理 */
  }
  return false;
}

ipcMain.handle("download:open", (e, { path } = {}) => {
  if (!assertTrustedSender(e).ok) return { ok: false, error: "untrusted sender" };
  if (path && isTrustedDownloadPath(path) && existsSync(path)) {
    void shell.openPath(path);
    return { ok: true };
  }
  return { ok: false, error: "path not allowed" };
});
ipcMain.handle("download:reveal", (e, { path } = {}) => {
  if (!assertTrustedSender(e).ok) return { ok: false, error: "untrusted sender" };
  if (path && isTrustedDownloadPath(path) && existsSync(path)) {
    shell.showItemInFolder(path);
    return { ok: true };
  }
  return { ok: false, error: "path not allowed" };
});

/**
 * 删除「未下载完全的拷贝」：中止进行中的任务、清理磁盘上的不完整文件、移除内存记录。
 * 护栏：
 *  - 仅处理非 completed 状态（completed 是成功下载，绝不动其文件，只防御性清内存记录）；
 *  - 仅删除本应用下载目录（系统下载目录 / 资源拷贝目录）之下的文件，杜绝误删系统文件；
 *  - 路径优先取主进程可信的 rec.path，UI 传入的 path 仅作回退并同样走目录校验。
 */
registerUiHandler(
  "download:remove",
  (_e, { id, path: reqPath } = {}) => {
    const numId = Number(id);
    const rec = Number.isFinite(numId) && downloads.get(numId);
    // 资源拷贝（synthetic）以 grab-<n> 标识，转交 AbortController 中止
    if (!rec && typeof id === "string" && id.startsWith("grab-")) {
      const sid = Number(id.slice(5));
      const t = streamTasks.get(sid);
      if (t && !t.controller.signal.aborted) {
        t.reason = "user";
        t.controller.abort();
      }
      return { ok: true, removed: false, state: "synthetic" };
    }
    const targetPath = rec ? rec.path : reqPath || "";
    const state = rec ? rec.state : "unknown";
    // completed 是成功下载：绝不删除磁盘文件（防御性只清内存记录）
    if (state === "completed") {
      if (rec) downloads.delete(numId);
      return { ok: true, removed: false, reason: "completed" };
    }
    // 仍在进行中：先中止，避免文件被持续写入
    if (rec && rec.item) {
      try {
        rec.item.cancel();
      } catch (_) {}
    }
    // 护栏：只删本应用下载目录（系统下载目录 / 资源拷贝目录）下的文件
    let removed = false;
    const safeDir =
      targetPath &&
      (isWithinDir(targetPath, app.getPath("downloads")) || isWithinDir(targetPath, grabberDir()));
    if (safeDir) {
      try {
        if (nodeFs.existsSync(targetPath)) {
          nodeFs.unlinkSync(targetPath);
          removed = true;
        }
      } catch (_) {
        /* 文件已被系统/用户清理或权限不足，忽略 */
      }
    }
    if (rec) downloads.delete(numId);
    return { ok: true, removed, path: targetPath || null, state };
  },
  { deny: DENY_OBJ },
);

// ---------------------------------------------------------------------------
// IPC：隐私防护
// ---------------------------------------------------------------------------

registerUiHandler("privacy:get", () => privacy?.getState() ?? null, { deny: DENY_NULL });
registerUiHandler(
  "privacy:set-enabled",
  (_e, { enabled } = {}) => privacy?.setEnabled(!!enabled) ?? null,
  { deny: DENY_NULL },
);
registerUiHandler("privacy:set-level", (_e, { level } = {}) => privacy?.setLevel(level) ?? null, {
  deny: DENY_NULL,
});
registerUiHandler(
  "privacy:set-option",
  (_e, { key, value } = {}) => privacy?.setOption(key, value) ?? null,
  { deny: DENY_NULL },
);
registerUiHandler("privacy:reset-stats", () => privacy?.resetStats() ?? null, { deny: DENY_NULL });
registerUiHandler(
  "privacy:clear-data",
  async () => {
    try {
      return await (privacy?.clearSiteData() ?? Promise.resolve({ ok: false }));
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  },
  { deny: DENY_OBJ },
);
/** 页面侧（隔离世界 preload）上报的拦截事件：只带类别，不带 URL / 表单内容 */
ipcMain.on("privacy:event", (_e, payload = {}) => {
  const type = String(payload?.type || "");
  if (type) privacy?.note(type);
});
/** content preload 用 sendSync 同步取开关，避免首帧抖动 */
ipcMain.on("privacy:inject-payload", (event) => {
  event.returnValue = {
    enabled: !!privacy?.isEnabled(),
    blockCrossSitePasswordForms: !!privacy?.policyOptions().blockCrossSitePasswordForms,
  };
});

// ---------------------------------------------------------------------------
// IPC：UI ↔ 视图
// ---------------------------------------------------------------------------

registerUiHandler(
  "tab:ensure",
  (_e, { tabId, url, incognito }) => {
    ensureView(String(tabId), String(url ?? ""), { incognito: !!incognito });
    return true;
  },
  { deny: DENY_FALSE },
);

registerUiHandler("perf:enabled", () => perf.enabled, { deny: DENY_FALSE });

/**
 * 阅读模式：作用于「UI 指定标签的内容视图」。
 *
 * 为什么按 tabId 而不是"当前活动标签"：阅读模式是每个标签各自的状态，
 * 而活动标签可能在用户点按钮的瞬间已经切换（尤其是键盘操作）。
 * 用 tabId 让 UI 明确说"我要对哪个标签操作"，避免误改到别的页面。
 */
registerUiHandler(
  "reader:toggle",
  async (_e, { tabId, on } = {}) => {
    const entry = tabViews.get(String(tabId ?? ""));
    const wc = wcOf(entry);
    if (!wc) return { ok: false, reason: "no-target", message: humanizeReader("no-target") };
    // on 显式给出时按指定状态；否则按当前状态取反（UI 只需传 tabId）
    let want = typeof on === "boolean" ? on : null;
    if (want === null) {
      const cur = await reader.probe(wc);
      want = !cur.on;
    }
    return want ? await reader.enter(wc) : await reader.exit(wc);
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "reader:state",
  async (_e, { tabId } = {}) => {
    const entry = tabViews.get(String(tabId ?? ""));
    const wc = wcOf(entry);
    if (!wc) return { on: false };
    return reader.probe(wc);
  },
  { deny: DENY_OBJ },
);
ipcMain.on("perf:frame", (_e, sample) => perf.writeFrame(sample));

ipcMain.on("tab:navigate", (_e, { tabId, url, incognito }) => {
  const target = String(url ?? "");
  if (!canNavigate(target)) {
    sendToUI("omnibox:tab-fail", {
      tabId: String(tabId),
      code: -1,
      desc: "不支持的协议",
      url: target,
      explain: {
        title: "地址被拒绝",
        detail: "只允许 http(s)、view-source: 与 about:blank；本地文件需设置 OMNIBOX_ALLOW_FILE=1",
      },
    });
    return;
  }
  const entry = ensureView(String(tabId), target, { incognito: !!incognito });
  perf.beginNav(String(tabId), target);
  // UI 连续发 ensure(invoke) + navigate(send)，invoke 未 await 时 navigate 可能先被处理。
  // 这里显式等 CDP 注入完成再 loadURL；800ms 兜底，避免 CDP 异常时导航永久卡住。
  const ready = Promise.race([
    entry.privacyReady || Promise.resolve(),
    new Promise((resolve) => setTimeout(resolve, 800)),
  ]);
  void ready
    .then(() => {
      // 等待注入期间标签可能已被关闭（entry.view 会被 destroyView 解引用）。
      // 这里必须逐步判空：直接 entry.view.webContents 在已销毁时会抛 TypeError，
      // 表现为未捕获的 Promise 拒绝（实测会在关闭标签后刷屏）。
      const view = entry?.view;
      if (!view) return;
      const wc = view.webContents;
      if (!wc || wc.isDestroyed?.()) return;
      wc.loadURL(target).catch(() => {});
    })
    .catch(() => {
      /* 注入失败不阻断导航，loadURL 仍会在兜底后执行 */
    });
});

ipcMain.on("tab:activate", (_e, { tabId, bounds }) => {
  if (bounds) stageBounds = normalizeBounds(bounds);
  activeTabId = tabId === null || tabId === undefined ? null : String(tabId);
  layoutActiveView();
  // 每个标签/站点的缩放档位可能不同，切换后把新页面的档位推给 UI
  publishZoom();
});

ipcMain.on("tab:close", (_e, { tabId }) => destroyView(String(tabId)));

/**
 * 标签静音 / 取消静音。返回操作后的真实状态，供 UI 立即回显（不必等事件）。
 * 无效 tabId 一律返回 { ok:false }，不抛异常——UI 侧关闭标签与点击可能并发。
 */
registerUiHandler(
  "tab:mute",
  (_e, { tabId, muted } = {}) => {
    const entry = tabViews.get(String(tabId));
    if (!entry) return { ok: false, muted: false };
    const wc = wcOf(entry);
    if (wc.isDestroyed?.()) return { ok: false, muted: false };
    try {
      wc.setAudioMuted(!!muted);
      return { ok: true, muted: wc.isAudioMuted(), audible: wc.isCurrentlyAudible() };
    } catch {
      return { ok: false, muted: false };
    }
  },
  { deny: DENY_OBJ },
);

ipcMain.on("tab:reload", (_e, { tabId }) => {
  tabViews.get(String(tabId))?.view.webContents.reload();
});

ipcMain.on("tab:stop", (_e, { tabId }) => {
  tabViews.get(String(tabId))?.view.webContents.stop();
});

ipcMain.on("tab:back", (_e, { tabId }) => {
  const wc = tabViews.get(String(tabId))?.view.webContents;
  if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
});

ipcMain.on("tab:forward", (_e, { tabId }) => {
  const wc = tabViews.get(String(tabId))?.view.webContents;
  if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
});

/**
 * 开发者工具入口。只作用于当前活动标签（或显式传入的 tabId），且只接受可信 UI。
 * 网页内容侧的 preload 没有这个 API；F12 / Ctrl+Shift+I 由各自 before-input-event 直接处理。
 * 返回真实开关状态，UI 无需自行维护一份可能漂移的标记。
 */
registerUiHandler(
  "devtools:toggle",
  (_e, { tabId } = {}) => {
    const id = tabId === undefined || tabId === null ? activeTabId : String(tabId);
    const wc = wcOf(tabViews.get(String(id)));
    if (!wc) return { ok: false, open: false };
    try {
      wc.toggleDevTools();
      return { ok: true, open: wc.isDevToolsOpened() };
    } catch {
      return { ok: false, open: false };
    }
  },
  { deny: DENY_OBJ },
);

/**
 * UI 遮罩层可见性。原生视图永远盖在 UI 之上（WebContentsView 是独立图层，
 * CSS z-index 对它无效），所以抽屉/弹窗打开时必须主动隐藏视图，否则内容会盖住面板。
 */
/** 页面内查找：返回匹配总数与当前序号（Chrome 式 Ctrl+F） */
/**
 * 网络诊断：区分「站点拒绝嵌入」（已由 WebContentsView 解决）
 * 与「网络层不可达」（DNS 污染 / TLS 阻断 / 代理未开）。
 * UI 可据此给出可操作的提示，而不是笼统的"打不开"。
 */
registerUiHandler(
  "proxy:get",
  async () => {
    const saved = readProxySetting();
    const extraHosts = readExtraHosts();
    return {
      proxyUrl: saved,
      envProxy: process.env.OMNIBOX_PROXY || "",
      effective: saved || process.env.OMNIBOX_PROXY || "",
      split: proxySplitState,
      extraHosts,
      hostCount: effectiveHosts().length,
    };
  },
  { deny: DENY_OBJ },
);

/**
 * 保存代理设置。extraHosts 是可选参数：
 *  - 传数组（含空数组）→ 覆盖自定义分流域名并立即重建 PAC；
 *  - 不传 → 保持已存清单不变，避免「只改代理地址」时把域名清掉。
 */
registerUiHandler(
  "proxy:set",
  async (_e, { proxyUrl, split, extraHosts } = {}) => {
    const value = typeof proxyUrl === "string" ? proxyUrl.trim() : "";
    if (Array.isArray(extraHosts)) writeExtraHosts(extraHosts);
    writeProxySetting(value);
    const applied = await applyProxy(value, typeof split === "boolean" ? split : undefined);
    return {
      ok: applied.mode !== "error",
      ...applied,
      proxyUrl: value,
      extraHosts: readExtraHosts(),
      hostCount: effectiveHosts().length,
    };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "net:diagnose",
  async (_e, { url }) => {
    const target = String(url || "");
    if (!isHttpUrl(target)) return { verdict: "invalid-url" };
    try {
      const host = new URL(target).hostname;
      // 与 applyProxy 同一优先级：设置面板 > 环境变量 > 系统代理
      const effective = readProxySetting() || process.env.OMNIBOX_PROXY || "";
      const proxyMode = effective ? "manual" : "system";
      // 手动代理 + 智能分流时，明确告诉调用方这个域名到底会不会走代理
      const viaProxy = effective
        ? proxySplitState
          ? hostMatches(host, effectiveHosts())
          : true
        : null;
      const notInList = viaProxy === false;
      return {
        verdict: "unknown",
        host,
        proxyMode,
        proxyRules: effective,
        viaProxy,
        hostCount: effectiveHosts().length,
        hint:
          "Chromium 已按" +
          (proxyMode === "manual" ? "手动代理" : "系统代理") +
          "发起请求。" +
          (proxyMode === "manual" ? "当前代理：" + effective + "。" : "") +
          (notInList
            ? `当前是智能分流，而 ${host} 不在分流清单中，请求会直连。可在「设置 → 网络 → 走代理的域名」加入该域名（子域自动生效），或关闭智能分流让全部站点都走代理。`
            : "先在系统浏览器和其他设备或网络下交叉测试同一网址，并核对完整域名。若只有本应用失败，再检查系统代理、DNS 与安全软件；若为 -105/-137，优先排查域名和 DNS，不要直接假定需要代理。"),
      };
    } catch {
      return { verdict: "invalid-url" };
    }
  },
  { deny: DENY_OBJ },
);

/** Chromium 网络错误码 → 中文可读原因（用于失败提示） */
function explainNetError(code, desc) {
  const map = {
    "-2": ["连接失败", "Chromium 返回通用失败，需结合原始错误描述继续判断"],
    "-3": ["加载被中止", "通常是用户主动停止或页面跳转"],
    "-6": ["文件未找到", "请求的文件或目录不存在，不是 DNS 错误；请检查本地文件路径或资源地址"],
    "-7": ["操作超时", "可能发生在连接或 TLS 等阶段；先交叉测试其他网站和网络"],
    "-21": ["网络连接已变化", "例如切换了 Wi-Fi、VPN 或代理，请重新加载"],
    "-100": ["连接被关闭", "服务器或中间设备主动断开"],
    "-101": ["连接被重置", "连接被对端或中间设备重置，可稍后重试或更换网络交叉测试"],
    "-102": ["连接被拒绝", "目标端口无服务或防火墙拦截"],
    "-105": [
      "域名解析失败",
      "DNS 未返回可用地址。先核对完整网址，并用其他设备或网络交叉测试；若公共 DNS 也返回 NXDOMAIN，需更换有效网址或由网站方修复 DNS，代理无法恢复不存在的域名",
    ],
    "-106": ["网络连接已断开", "本机网络连接已断开，请检查网络后重试"],
    "-109": ["地址不可达", "没有到目标地址的可用路由"],
    "-118": ["连接超时", "连接建立阶段超时；请检查目标服务、本地网络及代理配置"],
    "-137": [
      "域名解析服务失败",
      "DNS 解析过程失败；可更换 DNS、检查网络或稍后重试，不等同于域名一定不存在",
    ],
    "-200": ["证书域名不匹配", "证书对应的域名与当前网址不一致，不应忽略警告继续访问"],
    "-201": ["证书日期无效", "证书尚未生效或已过期，也请核对本机日期和时间"],
    "-202": ["证书颁发机构不受信任", "证书链不受信任，不应忽略警告继续访问"],
    "-501": ["不安全响应", "HTTPS 页面返回了不安全内容"],
  };
  const hit = map[String(code)];
  if (hit) return { title: hit[0], detail: hit[1] };
  return { title: "加载失败", detail: desc || "未知网络错误" };
}

registerUiHandler(
  "tab:find",
  (_e, { tabId, text, forward = true, findNext = false }) => {
    const wc = tabViews.get(String(tabId))?.view.webContents;
    if (!wc) return { matches: 0, activeMatch: 0 };
    if (!text) {
      wc.stopFindInPage("clearSelection");
      return { matches: 0, activeMatch: 0 };
    }
    return new Promise((resolve) => {
      const done = (_e2, result) => {
        wc.removeListener("found-in-page", done);
        resolve({ matches: result.matches, activeMatch: result.activeMatchOrdinal });
      };
      wc.on("found-in-page", done);
      wc.findInPage(text, { forward, findNext });
      // 兜底：3s 无响应返回当前状态
      setTimeout(() => {
        wc.removeListener("found-in-page", done);
        resolve({ matches: 0, activeMatch: 0 });
      }, 3000);
    });
  },
  { deny: DENY_OBJ },
);

/**
 * 内容区布局：UI 侧统一判断「哪些浮层需要让位」后一次性下发（矩形 + 是否隐藏）。
 * 隐藏用于整块覆盖内容区的卡片 / 抽屉 / 弹窗；矩形用于查找条这类只占顶部一条的浮层。
 */
ipcMain.on("stage:set-layout", (_e, { bounds, hidden } = {}) => {
  if (bounds) stageBounds = normalizeBounds(bounds);
  overlayVisible = hidden === true;
  layoutActiveView();
});

/** F11 全屏：切换窗口全屏状态并回传真实结果，供 UI 提示 */
/**
 * 新建窗口（Ctrl+N）。
 *
 * 每个窗口有独立的标签表与逐窗口持久化键（见 app.js 的 STORAGE_KEY 后缀），
 * 因此新窗口不会抢走旧窗口的标签。
 */
registerUiHandler(
  "window:new",
  (_e, { incognito } = {}) => {
    try {
      const before = windowContexts.size;
      createWindow({ isNew: true });
      const now = windowContexts.size;
      return { ok: now > before, windows: now };
    } catch (err) {
      console.warn(`[window] 新建窗口失败：${err?.message ?? err}`);
      return { ok: false, error: String(err?.message ?? err) };
    }
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "window:toggle-fullscreen",
  () => {
    if (!win || win.isDestroyed()) return { ok: false, fullscreen: false };
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return { ok: true, fullscreen: next };
  },
  { deny: DENY_OBJ },
);

/**
 * UI 切换亮/暗主题时同步 caption buttons 的底色与符号色。
 * 必须逐窗口设置（多窗口时各窗口主题互相独立），所以用 sender 定位窗口。
 */
ipcMain.on("window:chrome-theme", (event, { theme } = {}) => {
  if (!assertTrustedSender(event).ok) return;
  const target = BrowserWindow.fromWebContents(event.sender);
  if (!target || target.isDestroyed()) return;
  const colors = CHROME_COLORS[theme === "light" ? "light" : "dark"];
  try {
    target.setTitleBarOverlay({ ...colors, height: TITLEBAR_H });
  } catch (err) {
    console.warn(`[window] 标题栏配色更新失败：${err?.message ?? err}`);
  }
});

/**
 * 站点权限：设置页的查看 / 撤销，以及提示弹窗的回传。
 * 只有本应用的 UI 帧可以调用（防止内容页冒充 UI 给自己授权）。
 */
ipcMain.handle("permission:list", (event) => {
  if (!assertTrustedSender(event).ok) return { ok: false, rows: [] };
  return { ok: true, rows: permissionStore?.list() || [] };
});

ipcMain.handle("permission:respond", (event, payload = {}) => {
  if (!assertTrustedSender(event).ok) return { ok: false };
  const id = Number(payload?.id);
  if (!Number.isFinite(id)) return { ok: false };
  const ok =
    permissionGate?.resolve(
      id,
      payload?.decision === "allow" ? "allow" : "deny",
      !!payload?.remember,
    ) || false;
  return { ok };
});

ipcMain.handle("permission:revoke", (event, { host, permission } = {}) => {
  if (!assertTrustedSender(event).ok) return { ok: false, rows: [] };
  if (typeof host !== "string" || typeof permission !== "string" || !host || !permission) {
    return { ok: false, rows: permissionStore?.list() || [] };
  }
  const ok = !!permissionStore?.remove(host, permission);
  return { ok, rows: permissionStore?.list() || [] };
});

ipcMain.handle("permission:clear-all", (event) => {
  if (!assertTrustedSender(event).ok) return { ok: false, rows: [] };
  const ok = !!permissionStore?.clearAll();
  return { ok, rows: [] };
});

registerUiHandler(
  "nav:state",
  (_e, { tabId }) => {
    const wc = tabViews.get(String(tabId))?.view.webContents;
    if (!wc) return { canGoBack: false, canGoForward: false, loading: false, url: "" };
    return {
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
      url: wc.getURL(),
    };
  },
  { deny: DENY_OBJ },
);

registerUiHandler(
  "tab:screenshot",
  async (_e, { tabId }) => {
    const wc = tabViews.get(String(tabId))?.view.webContents;
    if (!wc) return null;
    try {
      const img = await wc.capturePage();
      return img.toDataURL();
    } catch {
      return null;
    }
  },
  { deny: DENY_NULL },
);

// 自动更新闭环（P0-3）：检查更新 / 应用更新 / 更新源配置
// 传入来源校验：更新源可指向任意地址、apply 用清单自带 sha256 校验后静默执行，
// 必须只允许 UI 自己的 index.html 调用。
registerUpdateIpc({ assertTrustedSender });

// 本地信誉防护（P0-4）：等级 / 放行名单 / 自维护名单 / 单点探针
registerUiHandler("reputation:get", () => reputation?.getState() ?? null, { deny: DENY_OBJ });
registerUiHandler(
  "reputation:set-level",
  (_e, { level } = {}) => reputation?.setLevel(level) ?? null,
  { deny: DENY_OBJ },
);
registerUiHandler("reputation:allow", (_e, { host } = {}) => reputation?.allowHost(host) ?? null, {
  deny: DENY_OBJ,
});
registerUiHandler(
  "reputation:remove-allow",
  (_e, { host } = {}) => reputation?.removeAllow(host) ?? null,
  { deny: DENY_OBJ },
);
registerUiHandler(
  "reputation:bypass",
  (_e, { host } = {}) => reputation?.bypassHost(host) ?? { ok: false },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "reputation:import",
  (_e, { text } = {}) => reputation?.importCustom(text) ?? null,
  { deny: DENY_OBJ },
);
registerUiHandler(
  "reputation:add-custom",
  (_e, { host, category } = {}) => reputation?.addCustom(host, category) ?? null,
  { deny: DENY_OBJ },
);
registerUiHandler(
  "reputation:remove-custom",
  (_e, { host } = {}) => reputation?.removeCustom(host) ?? null,
  { deny: DENY_OBJ },
);
registerUiHandler("reputation:reset", () => reputation?.reset() ?? null, { deny: DENY_OBJ });
registerUiHandler("reputation:check", (_e, { url } = {}) => reputation?.check(url) ?? null, {
  deny: DENY_OBJ,
});

// ---------------------------------------------------------------------------
// AI 驾驶模式（Agent Mode）
//
// 人在工具栏点一下「机器人」后：
//   · 本进程开一个只监听 127.0.0.1 的极简 HTTP 服务，外部 AI 用一条命令/一个请求
//     就能 goto / snapshot / click / type / read，不必碰 CDP 或写浏览器扩展；
//   · 每个动作自动翻译成中文大字，推给 UI 顶栏、抽屉时间线、以及网页内浮层 HUD；
//   · 目标元素会被圈出来并出现虚拟光标，围观的人能看清 AI 到底点了哪里。
// 安全边界：默认关闭、开启只能由人点 UI、每次开启换令牌、关闭即停服、Host 校验回环。
// ---------------------------------------------------------------------------

/** 当前活动网页的 WebContents（起始页 / 无标签时为 null） */
function agentActiveWc() {
  const entry = tabViews.get(String(activeTabId));
  const wc = entry?.view.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

/** 调 UI 层的适配函数：导航/切标签统一走 UI 自己的历史、地址栏与持久化逻辑 */
async function agentRunInUI(expr) {
  if (!win || win.isDestroyed()) throw new Error("浏览器窗口还没准备好");
  return await win.webContents.executeJavaScript(expr);
}

/** 幂等注入网页内 HUD：导航后 DOM 被替换，需由 did-stop-loading / dom-ready 补一次 */
async function injectAgentHud(wc, payload) {
  if (!agent || !agent.isEnabled() || !wc || wc.isDestroyed()) return;
  try {
    await wc.executeJavaScript(HUD_SOURCE);
    if (!wc.isDestroyed()) await wc.executeJavaScript(hudCall("show", payload || agent.hudState()));
  } catch {
    // 页面正好在导航，等下一次 did-stop-loading 再补
  }
}

/** 关闭模式 / 退出时把网页里的浮层、虚拟光标与编号标记清干净 */
function clearAgentHud() {
  const code =
    "(() => { try { if (window.__mbAgentHud) window.__mbAgentHud.destroy();" +
    " if (window.__mbAgent) window.__mbAgent.clearMarks(); } catch (e) {} })()";
  for (const [, entry] of tabViews) {
    const wc = wcOf(entry);
    if (!wc.isDestroyed()) void wc.executeJavaScript(code).catch(() => {});
  }
}

// AI 接线：受控桌面适配器在主进程后续初始化；这里先占位，避免模块初始化顺序耦合。
let desktopAgentAdapter = null;

const agentActions = createAgentActions({
  activeWc: agentActiveWc,
  wcFor: (tabId) => tabViews.get(String(tabId))?.view.webContents || null,
  activeTabId: () => activeTabId,
  canNavigate,
  stepDelay: Number(process.env.OMNIBOX_AGENT_DELAY ?? 300),
  // AI 接线：桌面适配器在主进程稍后创建，这里用闭包懒取，避免初始化顺序耦合。
  // 适配器只暴露 status/windows/explorer/notepad/result，没有 enable/confirm/stop。
  desktopAgent: () => desktopAgentAdapter,
  openInUI: (url, newTab) =>
    agentRunInUI("agentOpenUrl(" + JSON.stringify(url) + ", " + (newTab ? "true" : "false") + ")"),
  activateInUI: (id) => agentRunInUI("agentActivateTab(" + JSON.stringify(String(id)) + ")"),
  closeInUI: (id) => agentRunInUI("agentCloseTab(" + JSON.stringify(String(id)) + ")"),
  screenshot: async (wc) => {
    const img = await wc.capturePage();
    const size = img.getSize();
    return { dataURL: img.toDataURL(), width: size.width, height: size.height };
  },
});

const agent = createAgentBridge({
  // 自检可重定向到隔离目录 / 端口，避免污染用户真实配置或占用在跑的实例
  userDataDir: () => process.env.OMNIBOX_AGENT_USERDATA || app.getPath("userData"),
  port: Number(process.env.OMNIBOX_AGENT_PORT) || 17860,
  listTabs: () =>
    [...tabViews.entries()].map(([id, entry]) => {
      const wc = wcOf(entry);
      return {
        id: String(id),
        url: wc.isDestroyed() ? "" : wc.getURL(),
        title: wc.isDestroyed() ? "" : wc.getTitle(),
        active: String(id) === String(activeTabId),
      };
    }),
  runAction: (name, params, ctx) => agentActions.run(name, params, ctx),
  // 推给 UI 的事件同样要脱敏：snapshot 里含令牌，而 UI 只是用来渲染状态条
  emit: (s) => sendToUI("omnibox:agent-state", redactAgentForUI(s)),
  onHud: (h) => {
    const wc = agentActiveWc();
    if (h.enabled === false) clearAgentHud();
    else if (wc) void injectAgentHud(wc, h);
  },
  onDisabled: clearAgentHud,
  onLog: (m) => console.warn("[agent] " + m),
});

// 多 AI 圆桌：调度内核 + 本机回环协作桥。
// 与 agent 一样：默认关闭、只能由可信 UI 开启；令牌/密钥不随状态推送给 UI。
let roundtableHub = null;
const roundtable = createRoundtableGroups({
  userDataDir: () => process.env.OMNIBOX_RT_USERDATA || app.getPath("userData"),
  root: ROOT,
  emit: (s) => sendToUI("omnibox:roundtable-state", s),
  hubInfo: () => (roundtableHub ? roundtableHub.snapshot() : null),
  onLog: (m) => console.warn("[roundtable] " + m),
});
roundtableHub = createRoundtableHub({
  engine: roundtable,
  userDataDir: () => process.env.OMNIBOX_RT_USERDATA || app.getPath("userData"),
  port: Number(process.env.OMNIBOX_RT_PORT) || 17861,
  onLog: (m) => console.warn("[roundtable] " + m),
});

/** 给外部 AI 的一段可直接复制的接入说明（UI「复制接入信息」按钮用） */
function agentConnectText() {
  // 这里需要真实令牌来生成可直接使用的接入命令；只允许 UI 自己的 index.html 触发（见 handler 守卫）
  const s = agent.snapshot();
  if (!s.enabled) return "AI 驾驶模式未开启。请先在 Mini Browser 工具栏点机器人按钮。";
  return [
    "Mini Browser · AI 驾驶模式",
    "服务地址：" + s.baseUrl,
    "令牌：" + s.token,
    "",
    "最快用法（在项目目录执行，自动发现端口与令牌）：",
    "  node electron/agent/cli.mjs state",
    "  node electron/agent/cli.mjs goto https://example.com",
    "  node electron/agent/cli.mjs snap",
    "  node electron/agent/cli.mjs click 3",
    "  node electron/agent/cli.mjs type 5 关键词",
    "  node electron/agent/cli.mjs read",
    "  node electron/agent/cli.mjs shot out.png",
    "  node electron/agent/cli.mjs help",
    "",
    "最快的桌面 MCP 配置（支持 MCP 的桌面 Agent 直接粘贴这一段）：",
    JSON.stringify(
      {
        mcpServers: {
          "mini-browser-desktop": {
            command: "node",
            args: [join(ROOT, "electron", "agent", "mcp-server.mjs")],
            env: { MB_AGENT_URL: s.baseUrl, MB_AGENT_TOKEN: s.token },
          },
        },
      },
      null,
      2,
    ),
    "工具：desktop_status（只读）· desktop_notepad（写，需你在面板确认）· desktop_result（只读）。",
    "MCP 侧不能开启桌面模式、不能代替你确认、不能急停；桌面开关仍只在「桌面操作」面板。",
    "",
    "任意语言示例（curl）：",
    '  curl -H "X-MB-Agent-Token: ' + s.token + '" ' + s.baseUrl + "/help",
    '  curl -H "X-MB-Agent-Token: ' +
      s.token +
      '" -H "Content-Type: application/json" ' +
      '-d "{\\"action\\":\\"goto\\",\\"url\\":\\"https://example.com\\"}" ' +
      s.baseUrl +
      "/act",
    "",
    '批量：POST /act {"steps":[{...},{...}]}；看页面上有什么：GET /snapshot；',
    "全程记录：GET /state；动作字典：GET /help。",
    "连接信息文件：" + s.infoPath,
    "注意：每一步都会用中文显示在浏览器里；点「我来接管」可随时暂停 AI。",
  ].join("\n");
}

// UI ↔ Agent：开关 / 暂停 / 清空 / 接入信息
//
// 统一在 IPC 边界脱敏：bridge 里的 setEnabled / setPaused / clear / setPlan 全都
// return snapshot()（含令牌），逐个方法改容易漏；这里包一层，把「凡是交给渲染层的东西」
// 一次性抹掉 token。令牌只能经 agent:copy-connect 写入剪贴板。
const denied = () => ({ ok: false, error: "untrusted sender" });
const redactAgentForUI = (s) => {
  if (!s || typeof s !== "object") return s;
  return { ...s, token: "", hasToken: !!(s.enabled && s.token) };
};
/** 统一包装：来源不合法 → 拒绝；合法 → 执行并把返回值脱敏 */
const agentUiHandler = (fn) => async (event, arg) => {
  if (!assertTrustedSender(event).ok) return denied();
  const out = await fn(arg || {});
  return redactAgentForUI(out);
};
ipcMain.handle("agent:state", (e) => (assertTrustedSender(e).ok ? agent.stateForUI() : null));
registerUiHandler(
  "agent:set-enabled",
  agentUiHandler(async ({ enabled } = {}) => {
    const s = await agent.setEnabled(!!enabled);
    if (!enabled) clearAgentHud();
    else {
      const wc = agentActiveWc();
      if (wc) void injectAgentHud(wc, agent.hudState());
    }
    return s;
  }),
  { deny: DENY_OBJ },
);
ipcMain.handle(
  "agent:set-paused",
  agentUiHandler(({ paused } = {}) => agent.setPaused(!!paused)),
);
ipcMain.handle(
  "agent:clear",
  agentUiHandler(() => agent.clear()),
);
ipcMain.handle("agent:help", (e) => (assertTrustedSender(e).ok ? agent.help() : ""));
ipcMain.handle("agent:connect-text", (e) => (assertTrustedSender(e).ok ? agentConnectText() : ""));
ipcMain.handle("agent:copy-connect", (e) => {
  if (!assertTrustedSender(e).ok) return false;
  clipboard.writeText(agentConnectText());
  return true;
});

// UI ↔ 多 AI 圆桌：所有写操作都要过可信来源校验，异常不把堆栈/密钥抛给渲染层
const rtUiHandler = (fn) => async (event, arg) => {
  if (!assertTrustedSender(event).ok) return { ok: false, error: "untrusted sender" };
  try {
    return await fn(arg || {});
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
};
ipcMain.handle("roundtable:state", (e) =>
  assertTrustedSender(e).ok ? roundtable.stateForUI() : null,
);
registerUiHandler(
  "roundtable:set-enabled",
  rtUiHandler(async ({ enabled } = {}) => {
    if (enabled) {
      await roundtableHub.start();
      return roundtable.setEnabled(true);
    }
    roundtable.setEnabled(false);
    await roundtableHub.stop();
    return roundtable.stateForUI();
  }),
  { deny: DENY_OBJ },
);
ipcMain.handle("roundtable:groups", (e) =>
  assertTrustedSender(e).ok ? roundtable.groupList() : null,
);
registerUiHandler(
  "roundtable:group-new",
  rtUiHandler((input) => roundtable.createGroup(input)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:group-switch",
  rtUiHandler((input) => roundtable.switchGroup(input)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:group-rename",
  rtUiHandler((input) => roundtable.renameGroup(input)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:group-remove",
  rtUiHandler((input) => roundtable.removeGroup(input)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:config",
  rtUiHandler((patch) => roundtable.setConfig(patch)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:add",
  rtUiHandler((p) => roundtable.addParticipant(p)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:remove",
  rtUiHandler((input) => roundtable.removeParticipant(input)),
  { deny: DENY_OBJ },
);
registerUiHandler(
  "roundtable:profile",
  rtUiHandler((input) => roundtable.updateParticipantByToken(input)),
  { deny: DENY_OBJ },
);
ipcMain.handle(
  "roundtable:start",
  rtUiHandler((opts) => roundtable.start(opts)),
);
ipcMain.handle(
  "roundtable:stop",
  rtUiHandler((opts) => roundtable.stop(opts)),
);
ipcMain.handle(
  "roundtable:pause",
  rtUiHandler((opts) => roundtable.pause(opts)),
);
ipcMain.handle(
  "roundtable:resume",
  rtUiHandler((opts) => roundtable.resume(opts)),
);
ipcMain.handle(
  "roundtable:tasks",
  rtUiHandler((opts) => roundtable.taskList(opts || {})),
);
ipcMain.handle(
  "roundtable:task",
  rtUiHandler((input) => roundtable.taskAction(input || {})),
);
ipcMain.handle(
  "roundtable:clear",
  rtUiHandler((opts) => roundtable.clear(opts)),
);
ipcMain.handle(
  "roundtable:answer",
  rtUiHandler(({ id, text, group }) => roundtable.answer(id, text, group)),
);
ipcMain.handle(
  "roundtable:user-say",
  rtUiHandler((input) => roundtable.userSay(input)),
);
ipcMain.handle("roundtable:connect-text", (e) =>
  assertTrustedSender(e).ok ? roundtable.connectText() : "",
);
ipcMain.handle("roundtable:copy-connect", (e) => {
  if (!assertTrustedSender(e).ok) return false;
  clipboard.writeText(roundtable.connectText());
  return true;
});

// ── D0-04 桌面操作受控控制面 ──────────────────────────────────────────
// 默认关闭；只有可信 UI 能 enable。审计落 userData/desktop/desktop-audit.jsonl，
// 不含正文/令牌；急停立即截断队列并 close UIA 桥。无 shell:run（D0-03 撤下表述）。
const desktopController = createDesktopController({
  dir: join(app.getPath("userData"), "desktop"),
  onLog: (m) => console.warn("[desktop] " + m),
  onResult: () => pushDesktopState(),
  // D1：写操作（notepad.roundtrip / notepad.demo）逐次确认；只读动作免确认但留审计。
  requireConfirm: true,
});
registerRealRunners(desktopController, { onLog: (m) => console.warn("[desktop] " + m) });
// AI 接线：模型只经这个适配器提交动作。适配器没有 enable / confirm / stop，
// 因此外部 AI 既不能自己打开桌面能力，也不能替用户确认写操作或解除急停。
desktopAgentAdapter = createDesktopAgent({ controller: desktopController });
function pushDesktopState() {
  sendToUI("omnibox:desktop-state", desktopController.snapshot());
}

/**
 * 桌面面板的 IPC 契约：**凡被 UI 用来渲染状态的通道，都必须返回状态快照**。
 *
 * 历史缺陷（D-06 真实 UI 实录发现）：`desktop:confirm` / `desktop:run` / `desktop:reject`
 * 曾返回「操作结果」（{ ok, pending, id }），而 app.js 的 `setDesktopState(...)` 把返回值
 * 当作状态快照渲染，结果面板被一个没有 enabled / actionList 的对象覆盖 —— 表现为
 * 「点确认后开关变回关闭、允许清单变成未加载」，但动作其实已经在执行。
 *
 * 现在统一返回 `desktopController.snapshot()`，操作结果通过 `omnibox:desktop-state`
 * 推送与审计可见；调用方若需结果，应读 `lastResult` 或审计，而不是看返回体。
 */
registerUiHandler("desktop:state", () => desktopController.snapshot(), { deny: DENY_OBJ });
registerUiHandler("desktop:enable", ({ enabled } = {}) => desktopController.setEnabled(enabled), {
  deny: DENY_OBJ,
});
registerUiHandler(
  "desktop:run",
  (task) => {
    desktopController.run(task);
    return desktopController.snapshot();
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "desktop:confirm",
  ({ id, approve } = {}) => {
    desktopController.confirm({ id, approve });
    // 确认后动作可能已入队或已跑完：必须回最新快照，否则面板渲染会丢状态。
    return desktopController.snapshot();
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "desktop:reject",
  ({ reason } = {}) => {
    desktopController.rejectPending(reason || "用户拒绝");
    return desktopController.snapshot();
  },
  { deny: DENY_OBJ },
);
registerUiHandler(
  "desktop:stop",
  ({ reason } = {}) => desktopController.stop(reason || "UI 急停"),
  { deny: DENY_OBJ },
);
registerUiHandler("desktop:resume", () => desktopController.resume(), { deny: DENY_OBJ });
registerUiHandler(
  "desktop:audit",
  ({ limit } = {}) => ({ ok: true, entries: desktopController.readAuditFile(limit) }),
  { deny: DENY_OBJ },
);

// P1 日常可用项 + P3 崩溃上报 / 灰度开关：接线统一收在 main-wire.mjs
const product = registerProductivity({
  ipcMain,
  dialog,
  app,
  getWin: () => win,
  getActiveWc: () => tabViews.get(String(activeTabId))?.view?.webContents ?? null,
  sendToUI,
  getReputation: () => reputation,
  openPdfPreview: createPdfPreview({ BrowserWindow, fs: nodeFs, isHeadless: () => process.env.OMNIBOX_HEADLESS === "1" }),
  writeFile: writeFileSync,
  assertTrustedSender,
});
void product.p3.flushOnStart();
// 账号与档案：身份保险库 + 可插拔同步引擎，默认 offline（不发任何网络请求）。
// 云同步只有在显式配置 mode=http + endpoint + token 后才会启用，避免破坏 local-first 承诺。
const account = registerAccount({
  ipcMain,
  userData: app.getPath("userData"),
  assertTrustedSender,
  config: process.env.OMNIBOX_ACCOUNT_MODE
    ? { mode: process.env.OMNIBOX_ACCOUNT_MODE, endpoint: process.env.OMNIBOX_ACCOUNT_ENDPOINT }
    : null,
});

// 页面缩放：只从 UI 帧接受调用；档位落在 [min,max] 内，由 zoomSet/zoomBy 统一钳制。
registerUiHandler("zoom:get", () => zoomStateForUI());
registerUiHandler("zoom:set", (_e, { level, percent } = {}) => zoomSet(level, percent));
registerUiHandler("zoom:by", (_e, { delta } = {}) => zoomBy(zoomCurrentWc(), Number(delta) || 0));
registerUiHandler("zoom:reset", () => zoomReset());
/** 内置翻译端点（仅 127.0.0.1，token 每次启动更换）；未启用 builtin 时不会发送任何页面文本。 */
let translateEndpoint = null;
/**
 * 本地媒体中继（B 站 DASH .m4s 播放修复）：仅 127.0.0.1，token 校验。
 * Chromium 网络栈会 0ms 拦掉带 Referer 的 .m4s（ERR_BLOCKED_BY_CLIENT），
 * 而 Node https 正常；webRequest 把这类请求重定向到这里，用 Node 通道取字节回传。
 * OMNIBOX_MEDIA_RELAY=0 可关闭（自检/回退用）。
 */
let mediaRelay = null;
const mediaRelayEnabled = () => process.env.OMNIBOX_MEDIA_RELAY !== "0";

// ---------------------------------------------------------------------------
// 站点权限：静态分类 / 提示路由 / 屏幕共享
// ---------------------------------------------------------------------------

/**
 * 把提示送到「发起请求的标签所属窗口」。
 * 窗口已销毁或 UI 不可用时直接按拒绝收尾，避免页面一直等 30s。
 */
function showPermissionPrompt(req) {
  const ctx = ctxForWebContents(req.wc) || activeCtx;
  const ui = ctx && ctx.win && !ctx.win.isDestroyed() ? ctx.win.webContents : null;
  if (!ui || ui.isDestroyed()) {
    permissionGate?.resolve(req.id, "deny", false);
    return;
  }
  ui.send("omnibox:permission-request", {
    id: req.id,
    host: req.host,
    permission: req.permission,
    label: req.label,
    detail: req.detail,
  });
}

/**
 * 屏幕共享：Electron 走的是 setDisplayMediaRequestHandler，与
 * setPermissionRequestHandler 是两套入口，只做后者等于屏幕共享完全没管。
 *
 * 允许后自动选主屏幕（Electron 没有内置的选择器 UI）；要求音频时尝试
 * loopback，平台不支持就退回纯视频。
 */
function installDisplayCapture(ses) {
  if (typeof ses.setDisplayMediaRequestHandler !== "function") return;
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const url = request?.securityOrigin || request?.frame?.url || "";
    let allowed = false;
    try {
      allowed = await permissionGate.authorize({
        permission: "display-capture",
        url,
        wc: null,
        ephemeral: !ses.isPersistent(),
      });
    } catch (err) {
      console.warn(`[permissions] 屏幕共享裁决异常：${err?.message ?? err}`);
    }
    if (!allowed) {
      try {
        callback({});
      } catch (_) {
        /* 请求方可能已取消 */
      }
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      const source = sources && sources[0];
      if (!source) {
        callback({});
        return;
      }
      try {
        callback(
          request?.audioRequested ? { video: source, audio: "loopback" } : { video: source },
        );
      } catch (err) {
        console.warn(`[permissions] 带音频的屏幕共享不可用，退回纯视频：${err?.message ?? err}`);
        try {
          callback({ video: source });
        } catch (_) {
          /* ignore */
        }
      }
    } catch (err) {
      console.warn(`[permissions] 获取屏幕源失败：${err?.message ?? err}`);
      try {
        callback({});
      } catch (_) {
        /* ignore */
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

/**
 * 会话级配置：UA 去 Electron 标识 + 权限策略（决定「像不像真浏览器」）+ 各防护引擎接线。
 *
 * @param {string} [partition="persist:main"]
 *   必须按分区调用：去广告 / 隐私 / 信誉 / 代理的 webRequest 监听都是**会话级**的，
 *   只配 persist:main 的话，无痕分区的请求会完全绕过所有防护——
 *   那等于"隐私模式"比正常模式更不安全，是绝不能出现的状态。
 */
function configureSession(partition = "persist:main") {
  const ses = session.fromPartition(partition);

  // ---- 站点权限：存储与询问闸门只建一份，主分区 / 无痕分区共用同一套站点记忆 ----
  if (!permissionGate) {
    permissionStore = createSitePermissionStore(app.getPath("userData"));
    permissionGate = createPermissionGate({
      store: permissionStore,
      // 静态策略只回答「确定放行 / 确定拒绝」；敏感权限由 gate 转成询问
      classify: (permission) =>
        classifyPermission(permission, !!privacy?.permissionAllowed(permission)),
      ask: (req) => showPermissionPrompt(req),
      // 超时/发送失败时提示作废：通知 UI 收起，否则会留下一个点不动的死弹窗
      cancel: (id) => sendToUI("omnibox:permission-cancel", { id }),
      note: () => {
        try {
          privacy?.note("permission");
        } catch (_) {
          /* 统计失败不影响裁决 */
        }
      },
      isEphemeral: (wc) => {
        try {
          return wc?.session?.isPersistent?.() === false;
        } catch {
          return false;
        }
      },
    });
  }

  // ---- 隐私防护：必须在任何请求监听器注册前建好 ----
  // onBeforeRequest 归 adblock 独占，隐私判定以 privacy.beforeRequest() 的形式插入那个监听器；
  // onBeforeSendHeaders / onHeadersReceived / 权限 handler 由引擎自己接管。
  // 引擎对象只在第一次（主分区）创建；无痕分区复用同一份策略与规则，
  // 但 ses 绑定必须换成本分区的会话——否则无痕请求不受任何防护。
  if (!privacy)
    privacy = createPrivacyEngine({
      ses,
      dir: join(app.getPath("userData"), "privacy"),
      fromId: (id) => webContents.fromId(id),
      broadcast: (state) => sendToUI("omnibox:privacy-update", state),
      getViews: () => [...tabViews.values()].map((e) => e.view.webContents),
      // 屏幕画像不能小于真实窗口，否则「报 1366 宽但窗口 1440」就是台不存在的设备。
      // 用当前显示器的工作区做下界；取不到就回落到窗口默认尺寸。
      profileNeed: () => {
        try {
          const d = screen.getPrimaryDisplay();
          const b = d && (d.workAreaSize || d.size);
          return { minWidth: (b && b.width) || 1440, minHeight: (b && b.height) || 900 };
        } catch {
          return { minWidth: 1440, minHeight: 900 };
        }
      },
      // 权限 handler 交给运行时询问层：静态策略只给确定结论，敏感权限弹提示
      permissionGate,
      // Chrome 主版本：UA 头 / UA-CH 请求头 / 页内 UA-CH 三处共用同一个真相源，
      // 否则会出现「UA 说 156、UA-CH 说 157」这种自相矛盾（比不改更可疑）。
      chromeMajor: CHROME_MAJOR,
      // Chrome 完整版本（156.0.8078.100）：页内高熵 UA-CH 的 uaFullVersion /
      // fullVersionList 必须用真实完整版本，写成 .0.0.0 是可被一眼识破的伪造特征。
      chromeFull: CHROME_FULL,
    });
  else {
    try {
      privacy.rebindSession?.(ses);
    } catch (err) {
      console.warn(`[privacy] 会话重绑失败：${err?.message ?? err}`);
    }
  }
  console.log(
    `[privacy] ${partition} · ${privacy.getState().levelLabel}档 · 追踪域名 ${privacy.getState().trackerHostCount} 条`,
  );

  // ---- 内置去广告 L1：会话级请求拦截（对 persist:main 下所有标签生效） ----
  // 规则中心数据落在 userData/adblock，不联网上报；坏规则会在加载时自动回退内置快照。
  const abDir = join(app.getPath("userData"), "adblock");
  if (!adblock) adblock = createAdblockEngine(abDir); // 首次运行会落盘一份默认设置，作为可备份基线
  // 应用版本变化时，在写入新配置前把旧 adblock.json 存进 backups/
  const backup = backupOnVersionChange(abDir, app.getVersion());
  if (backup.created) {
    console.log(`[adblock] 应用版本 ${backup.from} → ${backup.to}，已备份设置：${backup.file}`);
  }

  // ---- 本地信誉防护（P0-4）：离线拦截钓鱼 / 恶意软件站点，替代 Safe Browsing ----
  // 判定完全本地：内置哈希名单 + 启发式（品牌仿冒 / 同形异义 / 高风险后缀），不联网查询任何 URL。
  // 同样不自行注册 webRequest 监听器（Electron 每事件只允许一个 listener），
  // 以 beforeRequest(details) 的形式插入下面的 onBeforeRequest 监听器。
  if (!reputation)
    reputation = createReputationEngine({
      ses,
      dir: join(app.getPath("userData"), "reputation"),
      fromId: (id) => webContents.fromId(id),
      broadcast: (state) => sendToUI("omnibox:reputation-update", state),
      getViews: () => [...tabViews.values()].map((e) => e.view.webContents),
    });
  else {
    try {
      reputation.rebindSession?.(ses);
    } catch (err) {
      console.warn(`[reputation] 会话重绑失败：${err?.message ?? err}`);
    }
  }
  {
    const rs = reputation.getState();
    console.log(
      `[reputation] ${partition} · ${rs.level} 档 · 内置名单 ${rs.listCount} 条 · 自维护 ${rs.customCount} 条`,
    );
  }

  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    // 主进程自己的抓取请求（ses.fetch / net.fetch）不带 webContentsId（实测是
    // undefined，历史上出现过 0）：绝不能被去广告拦掉。统一用 isMainProcessRequest
    // 判定「非正数即主进程」，避免 0 漏过去被 cancel。
    if (isMainProcessRequest(details.webContentsId)) {
      callback({ cancel: false });
      return;
    }
    // B 站 DASH 媒体中继：Chromium 会 0ms 拦掉带 Referer 的 *.bilivideo.com/*.m4s，
    // 重定向到本地 relay 用 Node https 取字节（已验证 HTTPS 页面内 fetch 可读回）。
    // 只碰页面发起的媒体请求，且 relay 自身是主进程 Node 服务、不经过此监听器，无自激。
    if (mediaRelay && mediaRelayEnabled() && shouldRelayRequest(details)) {
      try {
        callback({ redirectURL: mediaRelay.urlFor(details.url) });
        return;
      } catch (err) {
        console.warn(`[media-relay] 重定向失败，按原路放行：${err?.message ?? err}`);
      }
    }
    // 本地信誉判定排在最前：钓鱼 / 恶意软件站点不该先被隐私与去广告处理。
    // 主文档命中 → 载入离线拦截页；子资源命中 → 静默取消。
    // 任何异常都按放行处理 —— 监听器抛异常会卡住该会话的全部请求。
    try {
      const rep = reputation?.beforeRequest(details);
      if (rep?.cancel) return callback({ cancel: true });
      if (rep?.warn) {
        callback({ cancel: true });
        console.warn(
          `[reputation] 已拦截 ${rep.warn.category} · ${rep.warn.host} · ${rep.warn.reason}`,
        );
        const target = webContents.fromId(details.webContentsId);
        if (target && !target.isDestroyed()) {
          const warnUrl = reputation.buildWarnUrl(rep.warn);
          setImmediate(() => {
            try {
              target.loadURL(warnUrl);
            } catch (err) {
              console.warn(`[reputation] 拦截页载入失败：${err?.message ?? err}`);
            }
          });
        }
        return;
      }
    } catch (err) {
      console.warn(`[reputation] 判定异常，已放行：${err?.message ?? err}`);
    }
    // 媒体请求嗅探必须在去广告判定之前：被拦掉的请求也可能是用户想要的视频直链
    maybeRecordMedia(details);
    // 隐私判定先于去广告：追踪器 / 跨站外发 / 归因参数重定向不进规则中心统计。
    // 任何异常都按放行处理 —— 监听器抛异常会卡住该会话的全部请求。
    try {
      const pv = privacy?.beforeRequest(details);
      if (pv?.cancel) return callback({ cancel: true });
      if (pv?.redirectURL) return callback({ redirectURL: pv.redirectURL });
    } catch (err) {
      console.warn(`[privacy] 请求判定异常，已放行：${err?.message ?? err}`);
    }
    try {
      const verdict = adblock.match(details.url, details.resourceType);
      if (verdict.block) {
        adblock.recordHit({ ...verdict, url: details.url });
        return callback({ cancel: true });
      }
    } catch (err) {
      // 监听器抛异常会卡住所有请求：任何异常都按放行处理
      console.warn(`[adblock] 判定异常，已放行：${err?.message ?? err}`);
    }
    callback({ cancel: false });
  });
  console.log(
    `[adblock] 已启用 · 规则 ${adblock.getState().stats.url} 条 URL / ${adblock.getState().stats.cssGlobal} 条通用 DOM`,
  );

  // 播放期字节镜像（「长期有效」第 2 期）：onCompleted 目前没有其它消费者
  // （privacy 只占 onBeforeSendHeaders / onHeadersReceived），挂独立监听不会覆盖别人。
  // Electron 每事件只允许一个 listener；同一分区重复 configureSession 时后者覆盖前者，幂等。
  // 镜像请求由主进程发起、不带 webContentsId，queuePlaybackMirror 会自行跳过，不会自激。
  try {
    ses.webRequest.onCompleted({ urls: ["<all_urls>"] }, (details) => {
      try {
        queuePlaybackMirror(details);
      } catch {
        /* 镜像失败绝不影响页面 */
      }
      try {
        // 无扩展名视频（抖音 / YouTube）按响应 Content-Type 补记，补上 URL 路径规则的盲区
        recordMediaByResponse(details);
      } catch {
        /* 嗅探失败绝不影响页面 */
      }
    });
  } catch (err) {
    console.warn(`[grabber] 播放期镜像监听未启用：${err?.message ?? err}`);
  }

  // Chromium 默认 UA 里带 Electron/版本 —— 很多站点据此判为"非浏览器"直接拦。
  // 覆盖为纯 Chrome UA，版本号与内核对齐，避免版本指纹矛盾。
  //
  // 关键：必须用 webContents.setUserAgent，不能只用 session.setUserAgent。
  // 实测（Electron 45.3.2）：session.setUserAgent 只改网络请求头，
  // 页面里的 navigator.userAgent 仍然带 "Electron/45.3.2"：
  //   session.setUserAgent(ua) → navigator.userAgent = "... Chrome/156.0.8078.100 Electron/45.3.2 Safari/537.36"
  //   webContents.setUserAgent(ua) → navigator.userAgent = "... Chrome/156.0.8078.100 Safari/537.36"
  // Turnstile / reCAPTCHA 读的是 navigator.userAgent，所以这里必须落到 webContents。
  // 兜底仅在 process.versions.chrome 缺失时生效；升级 Electron 换 Chromium 大版本后
  // 必须同步此值，否则 UA 与实际内核自相矛盾（由 security:check 硬断言）。
  ses.setUserAgent(CHROME_UA);

  // 权限：request / check handler 由 privacy 引擎注册（只允许一个 handler），
  // 实际裁决在 permissionGate：基础能力静默放行、硬件接口拒绝、敏感权限询问并记忆。
  // 屏幕共享是另一套入口，必须单独装 handler，否则 getDisplayMedia 完全绕过询问。
  installDisplayCapture(ses);

  // 下载：Electron 默认不会自己下载，必须显式接管，否则点击下载链接毫无反应
  ses.on("will-download", (_event, item) => {
    // 危险文件拦截必须早于 setSavePath，否则文件已经开始落盘
    try {
      const dv = privacy?.downloadVerdict(item.getFilename(), item.getMimeType?.() || "");
      if (dv?.block) {
        item.cancel();
        const name = safeFilename(item.getFilename() || "文件");
        sendToUI("omnibox:privacy-alert", {
          kind: "download",
          text: `已拦截危险下载：${name}（${dv.reason}）`,
        });
        console.warn(`[privacy] 拦截危险下载：${name} · ${dv.reason}`);
        return;
      }
    } catch (err) {
      console.warn(`[privacy] 下载判定异常，已放行：${err?.message ?? err}`);
    }
    const id = ++downloadSeq;
    // 资源拷贝：把这次下载与投放区记录配对（重定向时用整条 URL 链匹配）
    const chain = (() => {
      try {
        return item.getURLChain?.() || [];
      } catch {
        return [];
      }
    })();
    const grab = consumePendingGrab(item.getURL(), chain);
    const mime = (() => {
      try {
        return item.getMimeType?.() || "";
      } catch {
        return "";
      }
    })();
    // 只取文件名：避免远端返回带路径分隔符的名称写出下载目录
    let filename = safeFilename(item.getFilename() || "download");
    if (grab) {
      const hasRealExt = /\.[a-z0-9]{2,5}$/i.test(filename);
      const generic =
        /^download(?:\.[a-z0-9]{2,5})?$/i.test(filename) || /^[a-f0-9]{24,}$/i.test(filename);
      // CDN 常给图片起 hash 名，用内容脚本从 URL 推出的名字更可读
      filename = hasRealExt && !generic ? filename : grab.filename;
    }
    filename = withExtension(filename, mime, grab?.kind);
    const targetDir = grab ? grabberDir() : app.getPath("downloads");
    const savePath = uniquePath(join(targetDir, filename));
    item.setSavePath(savePath);
    // 登记为「本进程产生的路径」，供 download:open / reveal 的白名单校验
    trustedFilePaths.add(String(savePath));
    if (grab) {
      grab.downloadId = id;
      grab.path = savePath;
      grab.state = "progressing";
    }

    const rec = {
      id,
      item,
      filename,
      path: savePath,
      url: item.getURL(),
      received: 0,
      total: 0,
      startTime: Date.now(),
      lastTime: Date.now(),
      lastReceived: 0,
      lastEmitAt: 0, // 进度广播节流（DOWNLOAD_PROGRESS_MS）
      state: "progressing",
    };
    downloads.set(id, rec);
    sendToUI("omnibox:download", { phase: "start", id, filename, path: savePath, url: rec.url });
    if (grab) {
      sendToUI("omnibox:grabber-item", {
        phase: "link",
        id: grab.id,
        downloadId: id,
        filename,
        path: savePath,
        state: "progressing",
      });
    }

    item.on("updated", (_e, state) => {
      if (item.isPaused()) {
        rec.state = "paused";
        sendToUI("omnibox:download", { phase: "paused", id, filename, path: rec.path });
        return;
      }
      if (state === "interrupted") {
        rec.state = "interrupted";
        sendToUI("omnibox:download", {
          phase: "paused",
          id,
          filename,
          path: rec.path,
          interrupted: true,
        });
        return;
      }
      if (state === "progressing") {
        rec.received = item.getReceivedBytes();
        rec.total = item.getTotalBytes();
        const now = Date.now();
        const dt = (now - rec.lastTime) / 1000;
        const speed = dt > 0 ? (rec.received - rec.lastReceived) / dt : 0;
        rec.lastTime = now;
        rec.lastReceived = rec.received;
        rec.state = "progressing";
        // 高频进度事件会让 UI 反复全量重建下载面板；与整片拷贝一致按 400ms 合并。
        // done / failed 不节流，最终状态一定到达。
        if (now - (rec.lastEmitAt || 0) >= DOWNLOAD_PROGRESS_MS) {
          rec.lastEmitAt = now;
          sendToUI("omnibox:download", {
            phase: "progress",
            id,
            filename,
            received: rec.received,
            total: rec.total,
            speed,
          });
        }
      }
    });
    item.once("done", (_e, state) => {
      rec.state = state;
      if (state === "completed") {
        sendToUI("omnibox:download", { phase: "done", id, filename, path: item.getSavePath() });
      } else {
        // cancelled / interrupted：UI 据此标记「已取消」或「下载失败」。
        // 以前这里不带 note，下载历史里就只剩「失败 · 0 B 已下载」，用户完全不知道为什么。
        const failNote =
          state === "cancelled"
            ? "下载被取消：未收到任何数据"
            : `下载失败（${state}）：服务器未返回任何数据（0 B）。` +
              "常见原因是防盗链 / 签名过期 / 站点主动中断，请重新播放视频后再试";
        sendToUI("omnibox:download", {
          phase: "failed",
          id,
          filename,
          path: item.getSavePath(),
          state,
          note: failNote,
        });
      }
      if (!grab) return;

      const finalMime = (() => {
        try {
          return item.getMimeType?.() || mime;
        } catch {
          return mime;
        }
      })();
      let size = 0;
      try {
        size = statSync(savePath).size;
      } catch {
        /* 文件可能已被取消删除 */
      }
      // 防盗链常返回 HTML 错误页并伪装成成功下载；这类"假完成"要判失败并换下一个候选
      const wrongPayload =
        state !== "completed" ||
        /text\/html|application\/json/i.test(finalMime) ||
        (grab.kind === "image" && /^text\//i.test(finalMime));
      if (wrongPayload && state !== "cancelled" && grab.candidates.length && retryGrab(grab)) {
        try {
          if (size < 256 * 1024) unlinkSync(savePath);
        } catch {
          /* 忽略 */
        }
        return;
      }
      grab.path = savePath;
      grab.size = size;
      grab.state = wrongPayload ? "failed" : "completed";
      sendToUI("omnibox:grabber-item", {
        phase: "finish",
        id: grab.id,
        filename,
        path: savePath,
        size,
        state: grab.state,
      });
    });
  });

  // 代理：Chromium 默认走系统代理，但显式声明更可靠（部分环境下 system 模式不生效）。
  // 支持三种来源，优先级从高到低：
  //   1) OMNIBOX_PROXY 环境变量（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）
  //   2) 命令行 --proxy-server=...
  //   3) 系统代理（Windows 的 Internet 选项 / macOS 网络设置）
  // 代理：设置面板保存的值优先，其次环境变量，最后系统代理
  void applyProxy(readProxySetting());

  // 代理认证：需要用户名密码的代理，这里统一拒绝（避免无限弹窗卡死页面）
  ses.on("login", (event, _details, authInfo, callback) => {
    if (authInfo.isProxy) {
      event.preventDefault();
      callback("", "");
    }
  });

  // 证书错误由 app 级 certificate-error 统一处理（见下方），此处不做静默放行
  return ses;
}

/**
 * 运行期切换代理。来源优先级：
 *   1) 设置面板保存的 proxyUrl（持久化到 userData）
 *   2) OMNIBOX_PROXY 环境变量
 *   3) 系统代理
 * 切换后对已打开的视图同样生效（Chromium 会话级）。
 */
async function applyProxy(proxyUrl, splitOverride) {
  const ses = session.fromPartition("persist:main");
  const manual = (proxyUrl || process.env.OMNIBOX_PROXY || "").trim();
  try {
    if (manual) {
      const parsed = parseProxyUrl(manual);
      if (!parsed.ok) throw new Error(parsed.error);
      if (parsed.assumedPort) {
        console.warn(
          `[proxy] 代理未写端口，按 ${parsed.scheme} 默认补为 ${parsed.hostPort}；建议显式填写端口`,
        );
      }
      const smart =
        typeof splitOverride === "boolean"
          ? splitOverride
          : process.env.OMNIBOX_PROXY_SPLIT !== "0";
      proxySplitState = smart;
      if (smart) {
        const hosts = effectiveHosts();
        // pacScript 必须是 PAC 的 URL：直接传脚本文本会被 Chromium 判为非法并静默退回 DIRECT
        const pac = buildPac(manual, hosts);
        await ses.setProxy({ mode: "pac_script", pacScript: toPacUrl(pac) });
        console.log(
          `[proxy] 智能分流（${hosts.length} 个域名走代理，其余直连）· ${parsed.pacResult}`,
        );
        return { mode: "split", rules: parsed.proxyRules, split: true, hostCount: hosts.length };
      }
      // 全局代理：Electron 的 proxyRules 不吃 http:// 前缀，需转成 http=host:port;https=...
      const rules = toProxyRules(manual);
      await ses.setProxy({ proxyRules: rules });
      console.log(`[proxy] 全局代理：${rules}`);
      return { mode: "manual", rules, split: false };
    }
    await ses.setProxy({ mode: "system" });
    console.log("[proxy] 系统代理");
    return { mode: "system", rules: "" };
  } catch (err) {
    console.warn(`[proxy] 设置失败：${err.message}`);
    return { mode: "error", rules: "", error: err.message };
  }
}

// 分流域名清单、精确匹配与 PAC / proxyRules 生成已抽到 electron/proxy/pac.mjs
// （纯函数，可用 npm run proxy:check 离线自检）。
// 本次会话的清单由 effectiveHosts() 合并：内置清单（或 OMNIBOX_SLOW_HOSTS 整体替换）
// + 设置面板持久化（userData/proxy-hosts.json）+ OMNIBOX_EXTRA_HOSTS 追加。

/** 同名文件自动加 (1)(2) 后缀，避免覆盖 */
function uniquePath(target) {
  const fs = nodeFs;
  if (!fs.existsSync(target)) return target;
  const dot = target.lastIndexOf(".");
  const base = dot > 0 ? target.slice(0, dot) : target;
  const ext = dot > 0 ? target.slice(dot) : "";
  for (let i = 1; i < 1000; i += 1) {
    const candidate = `${base} (${i})${ext}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return target;
}

/**
 * DNS over HTTPS：默认**关闭**。
 *
 * 实测结论（本机网络）：223.5.5.5 与 1.1.1.1 的 DoH 端点不可达，只有 doh.pub 可用，
 * 而它返回的 github.com 同样是 20.205.243.166 —— 说明问题不在 DNS 污染，
 * 而在链路层，DoH 解决不了；强制 secure 模式反而会让原本能开的站点（github）也失败。
 *
 * 因此默认走系统 DNS，仅在明确需要时用 OMNIBOX_DOH=1 开启。
 */
async function configureDns() {
  if (process.env.OMNIBOX_DOH !== "1") {
    return;
  }
  try {
    await app.configureHostResolver({
      secureDnsMode: "secure",
      secureDnsServers: ["https://doh.pub/dns-query"],
    });
    console.log("[dns] DoH 已启用（doh.pub）");
  } catch (err) {
    console.warn("[dns] DoH 配置失败，回退系统 DNS：", err.message);
  }
}

// ---------------------------------------------------------------------------
// 启动参数（必须在 app ready 之前设置）
// ---------------------------------------------------------------------------

// 磁盘缓存：静态资源（JS/CSS/图片/字体）二次访问直接命中，
// 对面像 github.githubassets.com 这种慢域名是决定性优化。
app.commandLine.appendSwitch("disk-cache-size", String(512 * 1024 * 1024));

// 网络栈：QUIC/HTTP3 会话与进程内网络服务（注意：这不是预连接，也没有 prefetch）
app.commandLine.appendSwitch("enable-features", "NetworkServiceInProcess2,QuicSessions");

// 后台节流：不再全局关闭。默认让 Chromium 对非活动标签降速，避免后台页的
// 定时器 / rAF 全速抢占前台帧；由 layoutActiveView() 对活动视图与保活视图
// 单独 setBackgroundThrottling(false)。OMNIBOX_KEEP_BACKGROUND=1 时全部不节流，
// 等同旧行为，可一键回退。

/**
 * 证书错误：默认保持 Chromium 的拒绝行为（真浏览器语义）。
 * OMNIBOX_ALLOW_INSECURE_TLS=1 才放行自签名 / 企业 MITM 证书；
 * 例外仅存在于本次进程，不落盘、不写入持久白名单。
 */
app.on("certificate-error", (event, _wc, url, error, _cert, callback) => {
  if (ALLOW_INSECURE_TLS) {
    console.warn(`[tls] 按开关放行证书错误：${error} · ${url}`);
    event.preventDefault();
    callback(true);
  } else {
    callback(false);
  }
});

// ---------------------------------------------------------------------------
// 自定义协议：外部浏览器把页面投回 Mini Browser 抓取（复用现有拷贝能力）
// ---------------------------------------------------------------------------
const isTestEnv =
  process.env.OMNIBOX_HEADLESS === "1" ||
  process.env.OMNIBOX_SELFTEST === "1" ||
  process.env.OMNIBOX_ADBLOCK_TEST === "1" ||
  // 启动探针会反复拉起/退出：不加入的话会与用户正在用的实例抢单实例锁
  process.env.OMNIBOX_STARTUP_PROBE === "1";

try {
  if (!isStoreBuild() && !app.isDefaultProtocolClient(CAPTURE_PROTOCOL))
    app.setAsDefaultProtocolClient(CAPTURE_PROTOCOL);
} catch {
  /* 某些环境（无注册表权限）注册失败可忽略；商店版由 AppX manifest 声明协议，MSIX 下写注册表会被虚拟化回滚 */
}

/** 处理一个 deep link：校验后排队，并在窗口就绪时开标签；目标非法则静默忽略 */
function handleCaptureUrl(raw) {
  const target = parseCaptureUrl(raw); // 内部已限定仅 http/https，杜绝 javascript:/file: 等
  if (!target) return;
  pendingAutoOpen.add(target);
  if (win && !win.isDestroyed()) {
    sendToUI("omnibox:open-tab", target);
    win.focus();
  } else {
    pendingLaunchUrl = target; // createWindow 后再开
  }
}

// 单实例：保证协议触发落到已运行的主实例；测试环境放行多实例以免互相抢占
let gotLock = true;
if (!isTestEnv) {
  gotLock = app.requestSingleInstanceLock();
  if (!gotLock) app.quit();
  app.on("second-instance", (_event, argv) => {
    const u = argv.find((a) => a.startsWith(`${CAPTURE_PROTOCOL}://`));
    if (u) handleCaptureUrl(u);
    if (win && !win.isDestroyed()) win.focus();
  });
}
// macOS：首启/已运行都走 open-url
app.on("open-url", (event, url) => {
  event.preventDefault();
  handleCaptureUrl(url);
});
// Windows 首启（无旧实例）URL 落在 argv，锁持有者启动时消费；非锁持有者（即将退出）不重复处理
if (gotLock) {
  const argUrl = process.argv.find((a) => a.startsWith(`${CAPTURE_PROTOCOL}://`));
  if (argUrl) handleCaptureUrl(argUrl);
}

app.whenReady().then(async () => {
  // 启动埋点第一段：app ready（Electron 自身初始化 + 主进程静态代码）
  startupMeter.mark("ready");
  // 端到端自检改用隔离 userData：不读也不写用户真实会话 / 规则 / 设置
  const e2eTag =
    process.env.OMNIBOX_ADBLOCK_TEST === "1"
      ? "adblock"
      : process.env.OMNIBOX_PERF_E2E === "1"
        ? "perf"
        : process.env.OMNIBOX_PERF_SAMPLE === "1"
          ? "perf-sample"
          : process.env.OMNIBOX_STARTUP_PROBE === "1"
            ? // 启动探针：隔离目录，避免历史会话/规则影响测量，也不污染真实配置
              "startup"
            : process.env.OMNIBOX_TRANSLATE_E2E === "1"
              ? "translate"
              : process.env.OMNIBOX_DOWNLOAD_CLEANUP_E2E === "1"
                ? "dlcleanup"
                : "";
  if (e2eTag) {
    const dir = join(app.getPath("temp"), `omnibox-${e2eTag}-e2e-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    app.setPath("userData", dir);
  }
  pendingSessionRestore = consumeSessionCrash(app.getPath("userData"));
  cleanupStalePdfPreviews(app.getPath("userData"));
  Menu.setApplicationMenu(null); // 自绘 UI，不需要系统菜单
  // 内置翻译端点：只听本机回环，POST 需 token；启动失败不影响浏览（自定义端点仍可用）
  try {
    const translator = createTranslator({
      getConfig: () => product.translate.getPrivateConfig(),
      fetchImpl: globalThis.fetch,
    });
    translateEndpoint = await createTranslateServer({
      translator,
      token: newEndpointToken(),
      getState: () => ({ builtin: !!product.translate.getConfig().builtin }),
      logger: (m) => console.log(m),
    });
    product.translate.setBuiltinUrl(translateEndpoint.urlWithToken);
  } catch (err) {
    console.log(`[translate] 内置端点不可用（不影响浏览）：${err?.message || err}`);
  }
  // 本地媒体中继：在会话监听器注册前就绪（仅 127.0.0.1，token 校验；失败不影响浏览）
  if (mediaRelayEnabled()) {
    try {
      mediaRelay = await createMediaRelay({ logger: (m) => console.log(m) });
    } catch (err) {
      console.log(`[media-relay] 不可用（B 站 DASH 播放可能受影响）：${err?.message || err}`);
    }
  }
  await configureDns();
  configureSession();
  /**
   * 无痕分区必须与主分区享受**同一套**防护（去广告 / 隐私 / 信誉 / 代理）。
   * 这些监听都是会话级的，漏配的话无痕窗口会变成"无防护窗口"。
   * 放在启动时一次性装好，避免首次打开无痕窗口那一刻有请求漏过。
   */
  configureSession(INCOGNITO_PARTITION);
  await privacy?.ready; // 「退出后清空」必须在任何页面加载前跑完
  startEngine();
  createWindow();
  /**
   * 第二段：窗口已创建。
   * ready → window 的差值就是「本进程在 whenReady 里串行 await 的启动工作量」
   * （翻译端点 / 媒体中继 / DNS / 会话配置 / 隐私 ready）。
   * 这一段是我们自己能优化的部分，也是最容易因新增 await 而悄悄变长的部分。
   */
  startupMeter.mark("window");
  // 后台标签休眠：每分钟检查，回收长时间未访问的后台标签释放内存。
  // 自检 / AI 驾驶模式 / OMNIBOX_KEEP_BACKGROUND=1 下不生效（hibernateIdleTabs 内有豁免）。
  if (!SELFTEST_MODE) startHibernateLoop();
  // 首启即由协议拉起（Windows argv / macOS 已排队）时，窗口就绪后开标签并自动弹面板
  if (pendingLaunchUrl) {
    const u = pendingLaunchUrl;
    pendingLaunchUrl = null;
    sendToUI("omnibox:open-tab", u);
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // 自检模式：AI 驾驶模式有独立的轻量入口（只测控制链路，不跑整套 selfTest，
  // 也避免本地 fixture 被系统代理拦住）；其余沿用既有自检。
  if (process.env.OMNIBOX_AGENT_E2E === "1")
    void agentStandaloneE2E({
      app,
      win,
      agent,
      ensureView,
      wcOf,
      layoutActiveView,
      session,
      setActiveTabId: (id) => {
        activeTabId = id;
      },
    });
  else if (process.env.OMNIBOX_PERF_E2E === "1")
    void perfStandaloneE2E({ app, win, perf, ensureView, wcOf, join, waitUiReady });
  else if (process.env.OMNIBOX_PERF_SAMPLE === "1")
    void perfSampleRun({ app, win, perf, ensureView, wcOf });
  else if (process.env.OMNIBOX_TRANSLATE_E2E === "1")
    void translateStandaloneE2E({ app, win, p1: product, ensureView, wcOf, waitUiReady });
  else if (process.env.OMNIBOX_DOWNLOAD_CLEANUP_E2E === "1")
    void downloadCleanupE2E({ app, win, downloads, join, nodeFs, waitUiReady });
  else if (process.env.OMNIBOX_ADBLOCK_TEST === "1")
    void adblockSelfTest({
      app,
      adblock,
      ensureView,
      wcOf,
      layoutActiveView,
      setActiveTabId: (id) => {
        activeTabId = id;
      },
    });
  else if (process.env.OMNIBOX_SELFTEST === "1") void selfTest(selfTestDeps());
});

/**
 * 端到端去广告自检（npm run adblock:check）：
 * 在真 Chromium 视图里加载本地样本页，验证 L1 请求拦截、L2 DOM 隐藏、
 * 动态节点清理、禁误伤、站点开关自救、坏规则拒绝与回退。
 * 全程使用隔离 userData，不访问外网、不改动用户配置。
 */

/**
 * 性能埋点 + P0 动画优化端到端自检
 * （OMNIBOX_PERF_E2E=1，由 scripts/check-perf.mjs --e2e-only 驱动）。
 * 真 Chromium UI 窗口里验证起始页动画的停/起、骨架复用、导航样本落盘。
 */
/**
 * 敏感 IPC 统一入口：默认要求「UI 自己的 index.html 帧」发起，否则直接返回拒绝值。
 *
 * 为什么需要：assertTrustedSender 已存在，但历史上只手工插在 20 处；
 * 一旦 UI 被导航到不可信页面，未加守卫的 handler 就成了该页面的浏览器控制 API。
 * 用包装器把「忘记加守卫」变成不可能，allowContent=true 显式放行内容视图
 * （抓取器 / 划词翻译这类必须由网页侧 preload 发起的接口）。
 *
 * deny 需与 fn 的正常返回类型一致：对象用 DENY_OBJ，布尔用 DENY_FALSE，
 * 数组用 DENY_ARR —— 让 UI 能把「被拒」和「正常的空结果」区分开。
 */
function registerUiHandler(name, fn, { allowContent = false, deny = DENY_OBJ } = {}) {
  ipcMain.handle(name, (event, ...args) =>
    assertTrustedSender(event, { allowContent }).ok ? fn(event, ...args) : deny,
  );
}

/**
 * 多轮导航采样（OMNIBOX_PERF_SAMPLE=1，由 scripts/perf-sample.mjs 驱动）。
 * 一次 headless 实例里连续 reload 固定页面 N 次，产出 N 条 nav 样本；
 * 只有积累到足够样本，噪声带判定才有意义。
 */

/**
 * 资源拷贝自检的依赖包。
 *
 * 为什么用一个工厂而不是散着传：`grabberE2E` 需要 20 项依赖，
 * 其中包含 5 个可变集合（streamGroups / streamTasks / mediaSightings 等）。
 * 集中在一处构造，才能保证"selfTest 里调用"与"独立 e2e 入口调用"
 * 拿到的是**同一份状态引用**——否则两条路径会各测各的，看起来都绿。
 */
function grabberDeps() {
  return {
    session,
    ROOT,
    // win 是多窗口下会被替换的全局引用，必须走 getter 才能拿到当前窗口
    get win() {
      return win;
    },
    applyProxy,
    assembleStream,
    broadcastToViews,
    downloadSegments,
    getGrabberConfig,
    getPlaybackCache,
    mirrorMediaSegment,
    readProxySetting,
    saveGrabberConfig,
    sendToUI,
    startStreamGrab,
    streamCandidatesFor,
    mediaSightings,
    // mirrorSuccesses 是原始值，必须走 getter 才能拿到最新计数
    get mirrorSuccesses() {
      return mirrorSuccesses;
    },
    streamGroups,
    streamTasks,
    nextGrabSeq: () => ++grabSeq,
  };
}

/**
 * 主自检的依赖包。
 *
 * 与 grabberDeps 同一思路：把「谁依赖什么」写在签名里，而不是藏在模块级作用域。
 * 其中 win / activeCtx 是会被替换的全局引用，activeTabId 是原始值——
 * 三者都必须走 getter/setter，否则模块内看到的是启动那一刻的快照。
 */
function selfTestDeps() {
  return {
    ROOT,
    HERE,
    APP_HTML,
    CONTENT_PRELOAD,
    INCOGNITO_PARTITION,
    tabViews,
    windowContexts,
    agent,
    privacy,
    mediaRelay,
    applyProxy,
    createWindow,
    ensureView,
    explainNetError,
    grabberDeps,
    grabberE2E,
    isUiOwnUrl,
    layoutActiveView,
    readProxySetting,
    sendToUI,
    wcOf,
    reader,
    // 引擎 / 翻译 / 信誉 / 分流域状态（均为对象或集合，传引用即可）
    p1: product,
    reputation,
    translateEndpoint,
    grabberPure,
    // proxySplitState 是布尔原始值且会被改写，必须走 getter
    get proxySplitState() {
      return proxySplitState;
    },
    effectiveHosts,
    findFfmpeg,
    readExtraHosts,
    mediaRelayEnabled,
    get win() {
      return win;
    },
    get activeCtx() {
      return activeCtx;
    },
    setActiveTabId: (id) => {
      activeTabId = id;
    },
  };
}

app.on("window-all-closed", () => {
  if (engineProc && !engineProc.killed) {
    try {
      engineProc.kill();
    } catch {
      // 忽略
    }
  }
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  privacy?.flushStats();
  privacy?.markClearOnQuit(); // 只写标记，实际清空在下次启动、首个页面加载前完成
  agent.stop(); // 关闭本机控制端口并清空令牌，避免退出后残留可访问服务
  roundtable?.closeAll?.();
  if (roundtableHub) void roundtableHub.stop();
  if (translateEndpoint) {
    try {
      void translateEndpoint.close();
    } catch {
      /* 忽略 */
    }
  }
  if (mediaRelay) {
    try {
      void mediaRelay.close();
    } catch {
      /* 忽略 */
    }
  }
  if (engineProc && !engineProc.killed) {
    try {
      engineProc.kill();
    } catch {
      // 忽略
    }
  }
});
