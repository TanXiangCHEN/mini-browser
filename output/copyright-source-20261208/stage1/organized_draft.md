# Mini Browser 源程序鉴别材料

本材料由 0.1.149 版本核心源码按固定顺序拼接后取前 1500 行与后 1500 行组成，共 3000 行、60 页，每页 50 行。

```text
0001  /**
0002   * Electron 主进程：真浏览器外壳（纯 ESM JS，零构建步骤）。
0003   *
0004   * 与 Web 模式的唯一区别是「渲染载体」：iframe → WebContentsView（真 Chromium 视图）。
0005   * UI（index.html 的标签栏 / 地址栏 / omnibox 下拉）完全复用，通过 preload 暴露的
0006   * window.omnibox API 切换行为。
0007   *
0008   * 为什么检索引擎不在本进程内直接 import：
0009   *   src/recall 依赖 better-sqlite3（原生模块），Electron 的 ABI 与 Node 不同，
0010   *   需要 electron-rebuild 才能用。这里改为拉起本地引擎子进程（demo/server.ts），
0011   *   UI 继续走 HTTP —— 与 Web 模式同一条通道，且 UI 本身已有引擎离线的降级路径。
0012   *
0013   * 关键约束：WebContentsView 是原生层，永远盖在 UI 之上，所以必须按内容区
0014   * (#stage) 的实际矩形设置 bounds，并在窗口 resize / UI 布局变化时同步。
0015   */
0016  import {
0017    app,
0018    BrowserWindow,
0019    WebContentsView,
0020    ipcMain,
0021    shell,
0022    Menu,
0023    MenuItem,
0024    session,
0025    screen,
0026    dialog,
0027    webContents,
0028    clipboard,
0029    desktopCapturer,
0030  } from "electron";
0031  import * as nodeFs from "node:fs";
0032  import { join, dirname, basename, resolve, sep } from "node:path";
0033  import { fileURLToPath } from "node:url";
0034  import { spawn } from "node:child_process";
0035  import https from "node:https";
0036  import http from "node:http";
0037  import { createRequire } from "node:module";
0038  import {
0039    existsSync,
0040    mkdirSync,
0041    readFileSync,
0042    writeFileSync,
0043    appendFileSync,
0044    statSync,
0045    unlinkSync,
0046    readdirSync,
0047    rmdirSync,
0048  } from "node:fs";
0049  import { createAdblockEngine } from "./adblock/engine.mjs";
0050  import { backupOnVersionChange } from "./adblock/backup.mjs";
0051  import {
0052    parseHls,
0053    parseDash,
0054    pickVariant,
0055    isPlaylistUrl,
0056    isSegmentUrl,
0057    isMediaFile,
0058    isMediaSegmentUrl,
0059    isDisguisedSegmentCandidate,
0060    isVideoContentType,
0061    hasUsableMediaSegment,
0062    classifyMediaBuffer,
0063    isSafeMediaBuffer,
0064    mediaBodyLabel,
0065    groupSegmentUrls,
0066    detectSegmentKind,
0067    orderSegments,
0068    concatListText,
0069    ffmpegConcatArgs,
0070    ffmpegMuxArgs,
0071    ffmpegRemuxArgs,
0072    safeStreamName,
0073  } from "./grabber/stream.mjs";
0074  import {
0075    extractBiliRef,
0076    isBiliVideoPage,
0077    fetchWbiKeys,
0078    buildBiliManifest,
0079    parseDashFromPlayurl,
0080    pickQuality,
0081  } from "./grabber/bilibili.mjs";
0082  import {
0083    isMainProcessRequest,
0084    shouldFallbackToNode,
0085    progressNote,
0086    nodeHttpsBuffer,
0087    nodeHttpsBufferWithRetry,
0088    isEdgeBlackhole,
0089    refererForChromium,
0090    raceWithHedge,
0091    noteChromiumFailure,
0092    noteChromiumSuccess,
0093    noteChromiumLatency,
0094    chromiumHedgeMs,
0095    chromiumLooksUnreliable,
0096    chromiumCircuitOpen,
0097    createHostGate,
0098    withHardTimeout,
0099  } from "./grabber/netguard.mjs";
0100  import {
0101    classifyStreamFailure,
0102    describeFreshness,
0103    httpStatusOf,
0104    STREAM_STALE_MS,
0105  } from "./grabber/stream-diagnosis.mjs";
0106  import { aesSegmentPlan, assertAes128Key, decryptAes128Segment } from "./grabber/aes128.mjs";
0107  import {
0108    refreshSignedUrl,
0109    refreshUrlList,
0110    findFreshPlaylist,
0111    refreshLabel,
0112  } from "./grabber/freshness.mjs";
0113  import {
0114    createPlaybackCache,
0115    segmentCacheKey,
0116    cacheBodyAllowed,
0117    MAX_SEGMENT_CACHE_BYTES,
0118  } from "./grabber/playback-cache.mjs";
0119  import { createMediaRelay, shouldRelayRequest } from "./grabber/media-relay.mjs";
0120  import {
0121    mergeHosts,
0122    normalizeHosts,
0123    hostMatches,
0124    buildPac,
0125    toPacUrl,
0126    toProxyRules,
0127    parseProxyUrl,
0128  } from "./proxy/pac.mjs";
0129  import { CAPTURE_PROTOCOL, parseCaptureUrl, makeCaptureUrl } from "./grabber/protocol.mjs";
0130  import { createPrivacyEngine } from "./privacy/engine.mjs";
0131  import {
0132    createSitePermissionStore,
0133    createPermissionGate,
0134    classifyPermission,
0135  } from "./permissions.mjs";
0136  import { createReputationEngine } from "./reputation/engine.mjs";
0137  import { registerUpdateIpc, isStoreBuild } from "./update-center.mjs";
0138  import { sourceCandidates } from "./update-channel.mjs";
0139  import { registerProductivity } from "./p1/main-wire.mjs";
0140  import { reportRendererGone } from "./p3/main-wire.mjs";
0141  import {
0142    markSessionCrash,
0143    consumeSessionCrash,
0144    cleanupStalePdfPreviews,
0145  } from "./session/restore.mjs";
0146  import { createPdfPreview } from "./print/preview.mjs";
0147  import { registerAccount } from "./account/register.mjs";
0148  import { createTranslator } from "./translate/translator.mjs";
0149  import { createTranslateServer, newEndpointToken } from "./translate/server.mjs";
0150  import { createAgentBridge } from "./agent/bridge.mjs";
0151  import { createRoundtableGroups } from "./roundtable/groups.mjs";
0152  import { createRoundtableHub } from "./roundtable/hub.mjs";
0153  // D0-04 桌面操作受控控制面：审计 + 可验证急停 + 动作白名单；默认关闭，仅可信 UI 可开启。
0154  import { createDesktopController } from "./desktop/controller.mjs";
0155  import { registerRealRunners } from "./desktop/runners.mjs";
0156  import { createDesktopAgent } from "./desktop/agent-adapter.mjs";
0157  import { isWithinDir } from "./download-cleanup.mjs";
0158  import { createPerfCollector } from "./perf/collector.mjs";
0159  import { createStartupMeter } from "./perf/startup.mjs";
0160  import { createReaderEngine, humanize as humanizeReader } from "./reader/engine.mjs";
0161  // 自检 / 端到端验证（约占主进程 31%，只在特定环境变量下执行）
0162  import { downloadCleanupE2E } from "./selftest/download-cleanup-e2e.mjs";
0163  import { perfSampleRun, perfStandaloneE2E } from "./selftest/perf-e2e.mjs";
0164  import { translateStandaloneE2E } from "./selftest/translate-e2e.mjs";
0165  import { adblockSelfTest } from "./selftest/adblock-e2e.mjs";
0166  import { agentStandaloneE2E } from "./selftest/agent-e2e.mjs";
0167  import { grabberE2E } from "./selftest/grabber-e2e.mjs";
0168  import { selfTest } from "./selftest/self-test.mjs";
0169  import { waitUiReady } from "./selftest/common.mjs";
0170  import { createAgentActions } from "./agent/actions.mjs";
0171  import { HUD_SOURCE, hudCall } from "./agent/hud.mjs";
0172  import { registerAiChat, cliConnectText } from "./aichat/wire.mjs";
0173  import { createAiChatWindows } from "./aichat/windows.mjs";
0174  import { createZoomController } from "./viewport/zoom.mjs";
0175  import { createStateStore } from "./session/state-store.mjs";
0176  import { createEngineLauncher } from "./engine/launcher.mjs";
0177  import { explainNetError } from "./net/errors.mjs";
0178  import { createUrlGuards } from "./net/url-guards.mjs";
0179  import { setupScholar } from "./scholar/main-wire.mjs";
0180  import { setupWorkbench } from "./workbench/main-wire.mjs";
0181  import { setupManager } from "./manager/wire.mjs";
0182  
0183  const HERE = dirname(fileURLToPath(import.meta.url));
0184  const ROOT = join(HERE, "..");
0185  const APP_HTML = join(ROOT, "index.html");
0186  const OMNIBOX_BASE = "http://localhost:4321";
0187  /**
0188   * 内容视图专用 preload（document_start 注入）：去广告 + 资源拷贝。
0189   * 沙箱化 preload 不支持相对 require，两个职责必须合并在同一文件里。
0190   */
0191  const CONTENT_PRELOAD = join(HERE, "grabber", "content-preload.cjs");
0192  
0193  /**
0194   * 纯 Chrome UA（去掉 Electron/版本标识）。
0195   *
0196   * 为什么必须是「纯 Chrome」：Chromium 默认 UA 里带 "Electron/<版本>"，
0197   * Cloudflare Turnstile / reCAPTCHA / 各类风控都会据此判定「非浏览器」直接拦，
0198   * 表现为挑战框一直转圈或直接报 Verification failed。
0199   *
0200   * 为什么版本号必须与内核对齐：UA 里的 Chrome 主版本与 UA-CH（navigator.userAgentData）
0201   * 必须同源。Electron 45.3.2 内置 Chromium 156，所以 UA 与 UA-CH 都必须是 156。
0202   * 升级 Electron 换 Chromium 大版本后必须同步这里与 inject.cjs 里的 UA-CH 兜底值，
0203   * 否则会出现「UA 说 156、UA-CH 说 157」这种自相矛盾（比不改更可疑）。
0204   * security:check 对这条有硬断言。
0205   */
0206  const CHROME_MAJOR =
0207    parseInt(String(process.versions.chrome || "").split(".")[0] || "156", 10) || 156;
0208  /**
0209   * 完整内核版本（如 156.0.8078.100）仅供 UA-CH 高熵值使用；
0210   * 必须是真实完整版本，写成 156.0.0.0 属于一眼可识破的伪造特征。
0211   */
0212  const CHROME_FULL = (() => {
0213    const raw = String(process.versions.chrome || "").trim();
0214    if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return raw;
0215    const p = raw.split(".");
0216    return `${CHROME_MAJOR}.${Number(p[1] || 8078)}.${Number(p[2] || 100)}.${Number(p[3] || 0)}`;
0217  })();
0218  /**
0219   * UA 头 / navigator.userAgent 用缩减版本号 `Chrome/<major>.0.0.0`（UA Reduction Spec），
0220   * UA-CH 高熵值用上面的完整版本；实测真 Chrome 两者就是这样，写反即暴露伪装。
0221   */
0222  const CHROME_UA =
0223    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
0224    `(KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
0225  
0226  /**
0227   * 全局 UA 兜底必须一起改：只调 setUserAgent 时 OOPIF 子框架（如 Turnstile 的
0228   * challenges.cloudflare.com iframe）仍读到 Electron 默认 UA，被判自动化（300010）。
0229   * app.userAgentFallback 覆盖所有框架与 Worker，是子框架 UA 一致的唯一正确入口。
0230   */
0231  app.userAgentFallback = CHROME_UA;
0232  
0233  /** 复用内容脚本里的纯函数（URL / srcset / 文件名），避免主进程再实现一遍 */
0234  const requireCjs = createRequire(import.meta.url);
0235  const grabberPure = requireCjs("./grabber/content-preload.cjs");
0236  /** 规则中心 / 隐私防护 / 本地信誉 / 站点权限：configureSession 时创建，标签共用 */
0237  let adblock = null;
0238  let privacy = null;
0239  let reputation = null;
0240  let permissionStore = null;
0241  let permissionGate = null;
0242  /**
0243   * 阅读模式引擎。无状态：每次调用都显式传入目标 webContents，
0244   * 因为「是否在阅读模式」是每个标签页各自的状态，引擎不该持有"当前页"引用。
0245   */
0246  const reader = createReaderEngine();
0247  
0248  /**
0249   * 多窗口：每个窗口独立一份标签表 / 活动标签 / 内容区矩形 / 遮罩状态。
0250   * 全局 `win` / `tabViews` / `activeTabId` / `stageBounds` / `overlayVisible`
0251   * 始终指向当前活动窗口的那一份（代理量），既隔离又不改现有 99 处 win.* 引用。
0252   */
0253  const windowContexts = new Map(); // webContentsId -> ctx
0254  let activeCtx = null;
0255  
0256  function makeContext(win) {
0257    return {
0258      win,
0259      tabViews: new Map(), // tabId -> { id, view, incognito, createdAt, lastActiveAt }
0260      activeTabId: null,
0261      stageBounds: { x: 0, y: 88, width: 1280, height: 720 },
0262      overlayVisible: false,
0263    };
0264  }
0265  
0266  /** 把某个窗口设为「当前窗口」：全局代理量随之切换 */
0267  function focusContext(ctx) {
0268    if (!ctx) return;
0269    activeCtx = ctx;
0270  }
0271  
0272  /**
0273   * 找到承载某个内容视图（WebContents）的窗口。
0274   * 权限提示必须弹在发起请求的标签所属窗口里，而不是「当前活动窗口」——
0275   * 后台窗口的网页也会请求通知 / 定位，提示跑到另一个窗口上就是错的。
0276   */
0277  function ctxForWebContents(target) {
0278    if (!target) return null;
0279    for (const ctx of windowContexts.values()) {
0280      for (const entry of ctx.tabViews.values()) {
0281        if (entry.view?.webContents === target) return ctx;
0282      }
0283    }
0284    return null;
0285  }
0286  
0287  /* ---- 以下四个是「当前活动窗口」的代理量，读写都转发到 activeCtx ---- */
0288  let win = null;
0289  let tabViews = new Map();
0290  let activeTabId = null;
0291  let stageBounds = { x: 0, y: 88, width: 1280, height: 720 };
0292  let overlayVisible = false;
0293  
0294  /** 从 activeCtx 同步代理量（切换窗口 / 打开新窗口后调用） */
0295  function syncActiveProxy() {
0296    if (!activeCtx) return;
0297    win = activeCtx.win;
0298    tabViews = activeCtx.tabViews;
0299    activeTabId = activeCtx.activeTabId;
0300    stageBounds = activeCtx.stageBounds;
0301    overlayVisible = activeCtx.overlayVisible;
0302  }
0303  
0304  /** 把代理量的最新值写回 activeCtx（切走窗口前 / 关键状态变更后调用） */
0305  function flushActiveProxy() {
0306    if (!activeCtx) return;
0307    activeCtx.tabViews = tabViews;
0308    activeCtx.activeTabId = activeTabId;
0309    activeCtx.stageBounds = stageBounds;
0310    activeCtx.overlayVisible = overlayVisible;
0311  }
0312  
0313  /**
0314   * 性能采集：仅 OMNIBOX_PERF=1 时启用，普通启动不建目录、不绑事件、不写文件。
0315   * 用 OMNIBOX_PERF_LABEL 给样本分组（baseline / after），配合 scripts/perf-baseline.mjs
0316   * 做「大样本 + 噪声带」对照，不对单次耗时下结论。
0317   */
0318  const perf = createPerfCollector({
0319    userDataDir: () => app.getPath("userData"),
0320    env: process.env,
0321    label: process.env.OMNIBOX_PERF_LABEL || "run",
0322  });
0323  /**
0324   * 启动三段埋点（同 perf 开关，默认零开销）。
0325   * 只记录「进程起点 → app ready → 窗口创建 → UI 首帧」，不参与功能逻辑。
0326   * 注意：第一段 ready 的打点在 app.whenReady() 回调里，不在模块顶层——
0327   * 顶层此时 app 还没 ready，打出来的时间是错的。
0328   */
0329  const startupMeter = createStartupMeter({
0330    userDataDir: () => app.getPath("userData"),
0331    env: process.env,
0332  });
0333  /**
0334   * 首帧探针抗节流（仅 OMNIBOX_STARTUP_PROBE=1）：Chromium 对不可见窗口会停 rAF，
0335   * 锁屏/休眠/远程断开时探针只能等 30s 超时，会把「测不出来」误判成启动变慢
0336   * （实测同机桌面首帧 350ms，休眠后 rAF 零回调）。关掉后台节流后测量口径才稳定。
0337   * 普通浏览必须保留后台标签节流（P0-C），否则多标签功耗与 CPU 全变。
0338   */
0339  if (process.env.OMNIBOX_STARTUP_PROBE === "1") {
0340    app.commandLine.appendSwitch("disable-background-timer-throttling");
0341    app.commandLine.appendSwitch("disable-renderer-backgrounding");
0342    app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
0343  }
0344  /** 后台保活开关：OMNIBOX_KEEP_BACKGROUND=1 恢复「所有标签永不节流」的旧行为 */
0345  const KEEP_ALL_BACKGROUND = process.env.OMNIBOX_KEEP_BACKGROUND === "1";
0346  /**
0347   * 自检 / 采样模式一律保持全速：不少既有 e2e 依赖 MutationObserver 在固定等待
0348   * 窗口内完成（例如去广告的动态插入广告清理），后台节流会让它们假失败。
0349   */
0350  const SELFTEST_MODE = Object.entries(process.env).some(
0351    ([k, v]) => /^OMNIBOX_/.test(k) && /(TEST|E2E|SELFTEST|SAMPLE)/.test(k) && v === "1",
0352  );
0353  /** 下载进度广播的最小间隔（与整片拷贝的 400ms 节流保持一致） */
0354  const DOWNLOAD_PROGRESS_MS = 400;
0355  
0356  /** 下载追踪：id -> { item, filename, path, url, received, total, startTime, lastTime, lastReceived, state } */
0357  let downloadSeq = 0;
0358  const downloads = new Map();
0359  
0360  // --- 资源拷贝工具 -----------------------------------------------------------
0361  /** 配置落在 userData/grabber.json，与 adblock 规则一样跨升级保留 */
0362  let grabberConfig = null;
0363  let grabSeq = 0;
0364  /** 候选面板里的分片组 id -> { urls, kind, ts }（只在内存，不落盘） */
0365  const streamGroups = new Map();
0366  /** 已发起、等待 will-download 配对的拷贝记录 */
0367  const pendingGrabs = [];
0368  /**
0369   * 页面加载过程中观察到的媒体请求（纯内存，最多 240 条）。
0370   * 现代视频站基本用 blob:/MSE，页面里拿不到直链；拖视频时靠这份清单反查真实地址。
0371   */
0372  const mediaSightings = [];
0373  
0374  // --- 播放期字节缓存（「长期有效」第 2 期）--------------------------------------
0375  /**
0376   * 缓存落在 userData/playback-cache，跨会话保留，7 天 / 2 GiB 上限自动淘汰。
0377   * 存的是「解密前的原始网络字节」，AES-128 密文分片也能复用；密钥仍只在内存。
0378   * E2E 用 OMNIBOX_CACHE_DIR 指到临时目录，不污染用户缓存。
0379   */
0380  let playbackCache = null;
0381  function getPlaybackCache() {
0382    if (playbackCache) return playbackCache;
0383    const dir = process.env.OMNIBOX_CACHE_DIR || join(app.getPath("userData"), "playback-cache");
0384    playbackCache = createPlaybackCache(dir, {
0385      maxBytes: Number(process.env.OMNIBOX_CACHE_MAX_BYTES) || 0,
0386      ttlMs: Number(process.env.OMNIBOX_CACHE_TTL_MS) || 0,
0387    });
0388    return playbackCache;
0389  }
0390  /** 完成提示里标出有多少片没走网络，让用户能确认确实命中了缓存 */
0391  function cacheLabel(stats) {
0392    const hits = Number(stats?.hits) || 0;
0393    return hits ? ` · 缓存复用 ${hits} 片` : "";
0394  }
0395  
0396  /**
0397   * onCompleted 之后把播放器刚取到的分片镜像一份到本机。
0398   * Electron 的 webRequest 不提供响应体，且 onBeforeRequest 已被 adblock 独占；
0399   * 这里用同一会话即时 GET 一次（此刻签名必然有效），并发限制 2，失败只静默跳过，
0400   * 绝不阻塞或改变页面请求。主进程自己的抓片请求不带 webContentsId，必须跳过，
0401   * 否则镜像请求完成又会触发 onCompleted，形成自激循环。
0402   */
0403  const MIRROR_CONCURRENCY = 2;
0404  const PLAYBACK_MIRROR_TIMEOUT_MS = 15000;
0405  const mirrorQueued = new Set();
0406  const mirrorFailures = new Map();
0407  const mirrorQueue = [];
0408  let mirrorActive = 0;
0409  let mirrorSuccesses = 0; // 只统计 onCompleted 镜像成功，不含整片拷贝的回写
0410  const mirrorEnabled = process.env.OMNIBOX_CACHE_MIRROR !== "0";
0411  
0412  /** 镜像单片；供 onCompleted 队列与 selfTest 直接调用，返回是否写入了缓存 */
0413  function mirrorMediaSegment(url, wcId = -1) {
0414    const u = String(url || "");
0415    if (!mirrorEnabled || !isHttpUrl(u)) return Promise.resolve(false);
0416    if (isPlaylistUrl(u) || !isMediaSegmentUrl(u)) return Promise.resolve(false);
0417    if (!(isSegmentUrl(u) || isMediaFile(u))) return Promise.resolve(false);
0418    const key = segmentCacheKey(u);
0419    const cache = getPlaybackCache();
0420    if (!key || cache.has(key) || mirrorQueued.has(key)) return Promise.resolve(false);
0421    if ((mirrorFailures.get(key) || 0) >= 2) return Promise.resolve(false);
0422    mirrorQueued.add(key);
0423    return (async () => {
0424      try {
0425        const { buffer } = await fetchSessionBuffer(
0426          u,
0427          { wcId },
0428          {
0429            timeoutMs: PLAYBACK_MIRROR_TIMEOUT_MS,
0430            stage: "边播边缓存",
0431            // 镜像不参与双通道竞速：它只是后台锦上添花，跟播放器的请求叠加会
0432            // 加倍打到 CDN 上（实测被限流的 CDN 会因此更慢）。
0433            noRace: true,
0434          },
0435        );
0436        // 只缓存原始网络字节：加密流留给 forEachSegment 的 decrypt 处理。
0437        // 清单 / 错误页 / 图片不进缓存，避免把脏字节固化下来。
0438        if (
0439          !buffer.length ||
0440          buffer.length > MAX_SEGMENT_CACHE_BYTES ||
0441          !cacheBodyAllowed(classifyMediaBuffer(buffer))
0442        )
0443          return false;
0444        const ok = cache.put(key, buffer, { host: hostOf(u) });
0445        if (ok) mirrorSuccesses += 1;
0446        return ok;
0447      } catch (err) {
0448        mirrorFailures.set(key, (mirrorFailures.get(key) || 0) + 1);
0449        console.warn(
0450          `[grabber] 播放期镜像跳过：${shortUrl(u)} · ${String(err?.message || err).slice(0, 80)}`,
0451        );
0452        return false;
0453      } finally {
0454        mirrorQueued.delete(key);
0455      }
0456    })();
0457  }
0458  
0459  function pumpMirrorQueue() {
0460    while (mirrorActive < MIRROR_CONCURRENCY && mirrorQueue.length) {
0461      const item = mirrorQueue.shift();
0462      mirrorActive += 1;
0463      void mirrorMediaSegment(item.url, item.wcId)
0464        .catch(() => false)
0465        .finally(() => {
0466          mirrorActive -= 1;
0467          pumpMirrorQueue();
0468        });
0469    }
0470  }
0471  
0472  function queuePlaybackMirror(details) {
0473    if (isMainProcessRequest(details?.webContentsId)) return; // 防止镜像请求自激
0474    const status = Number(details?.statusCode) || 0;
0475    if (status < 200 || status >= 300) return; // 403 / 404 不镜像
0476    const url = String(details?.url || "");
0477    const key = segmentCacheKey(url);
0478    if (!key || mirrorQueued.has(key) || (mirrorFailures.get(key) || 0) >= 2) return;
0479    mirrorQueue.push({ url, wcId: details.webContentsId ?? -1 });
0480    if (mirrorQueue.length > 120) mirrorQueue.splice(0, mirrorQueue.length - 120);
0481    pumpMirrorQueue();
0482  }
0483  
0484  /**
0485   * 外部浏览器经 minibrowser:// 投回的抓取意图。
0486   * pendingAutoOpen 存「目标 URL / 同 host」→ 页面加载完自动弹出候选面板。
0487   * pendingLaunchUrl 存「窗口尚未就绪时排队的目标」，createWindow 后再开标签。
0488   */
0489  const pendingAutoOpen = new Set();
0490  let pendingLaunchUrl = null;
0491  
0492  /**
0493   * 能力开关（默认安全，显式开启才放宽）。
0494   * - OMNIBOX_ALLOW_INSECURE_TLS=1：放行自签名/企业 MITM 证书站点；
0495   * - OMNIBOX_ALLOW_FILE=1        ：允许地址栏打开本地 file:// 页面。
0496   * 二者只应在本机可信环境使用；放行证书等于关闭 TLS 身份验证。
0497   */
0498  const ALLOW_INSECURE_TLS = process.env.OMNIBOX_ALLOW_INSECURE_TLS === "1";
0499  const ALLOW_LOCAL_FILE = process.env.OMNIBOX_ALLOW_FILE === "1";
0500  
0501  // E-04 第三批：URL 协议判定与 IPC 来源守卫外移到 ./net/url-guards.mjs。
0502  // 这里只做一次工厂注入并保留同名局部绑定：40+ 个调用点以及
0503  // registerAccount / registerUpdateIpc / registerAgent 的传参全部零改动。
0504  const urlGuards = createUrlGuards({
0505    appHtml: APP_HTML,
0506    allowLocalFile: ALLOW_LOCAL_FILE,
0507    getWindowContexts: () => windowContexts,
0508    getTabViews: () => tabViews,
0509  });
0510  const { isHttpUrl, canNavigate, isSafeExternal, isUiOwnUrl, assertTrustedSender } = urlGuards;
0511  
0512  /** 被拒调用的统一返回：不同类型让 UI 能区分「拒绝」与「空结果」 */
0513  const DENY_OBJ = { ok: false, error: "untrusted sender" };
0514  const DENY_NULL = null;
0515  const DENY_FALSE = false;
0516  const DENY_TRUE = true;
0517  const DENY_ZERO = 0;
0518  const DENY_ARR = [];
0519  
0520  /** 已登记为「本进程产生」的下载文件路径，用于 download:open / reveal 的路径收敛 */
0521  const trustedFilePaths = new Set();
0522  
0523  function normalizeBounds(b) {
0524    const x = Math.max(0, Math.round(Number(b?.x) || 0));
0525    const y = Math.max(0, Math.round(Number(b?.y) || 0));
0526    const width = Math.max(0, Math.round(Number(b?.width) || 0));
0527    const height = Math.max(0, Math.round(Number(b?.height) || 0));
0528    return { x, y, width, height };
0529  }
0530  
0531  /**
0532   * 后台标签是否要保持全速。
0533   * AI 驾驶模式开启时外部 AI 可能切换并操作后台标签，此时全部保速；
0534   * OMNIBOX_KEEP_BACKGROUND=1 可一键恢复「永不节流」的旧行为。
0535   */
0536  function shouldKeepAlive() {
0537    if (KEEP_ALL_BACKGROUND || SELFTEST_MODE) return true;
0538    try {
0539      return !!agent?.isEnabled?.();
0540    } catch {
0541      return false;
0542    } // agent 尚未初始化时按不保活
0543  }
0544  
0545  /**
0546   * 安全取 webContents：标签可能已被 destroyView 解引用（entry.view = null）。
0547   * 所有「异步 / 事件回调里读标签」的地方都必须走这里，否则关闭标签后会抛
0548   * `Cannot read properties of undefined (reading 'isDestroyed')`。
0549   */
0550  function wcOf(entry) {
0551    const wc = entry && entry.view ? entry.view.webContents : null;
0552    if (!wc || wc.isDestroyed?.()) return null;
0553    return wc;
0554  }
0555  
0556  /** 按内容区矩形摆放当前活动视图，其余隐藏并允许 Chromium 对后台页降速 */
0557  function layoutActiveView() {
0558    if (!win) return;
0559    const keep = shouldKeepAlive();
0560    for (const [tabId, entry] of tabViews) {
0561      const active = tabId === activeTabId && !overlayVisible;
0562      if (active) {
0563        entry.view.setBounds(stageBounds);
0564        entry.view.setVisible(true);
0565        // 被激活即刷新"最后访问时间"，休眠计时从这里重新算
0566        entry.lastActiveAt = Date.now();
0567      } else {
0568        entry.view.setVisible(false);
0569      }
0570      const wc = wcOf(entry);
0571      if (wc && !wc.isDestroyed?.() && typeof wc.setBackgroundThrottling === "function") {
0572        try {
0573          wc.setBackgroundThrottling(!(active || keep));
0574        } catch {
0575          /* 视图正在销毁 */
0576        }
0577      }
0578    }
0579  }
0580  
0581  /**
0582   * 后台标签休眠：长时间未访问的后台标签释放 WebContents，只留 UI 侧的 URL，
0583   * 再次激活时由 syncStage 的 needsLoad 路径重建视图。
0584   *
0585   * 为什么需要：每个标签都是一整个 Chromium 渲染进程（几十到几百 MB）。
0586   * 开十几个标签后内存会持续上涨，而其中大部分是"看了就不再动"的页面。
0587   *
0588   * 三条硬性豁免（休眠它们会造成用户可感知的功能中断）：
0589   *  1. 正在出声的（音乐/视频在播）；
0590   *  2. 正在加载中的（还没加载完就回收等于白加载）；
0591   *  3. 全局保活开关打开时（OMNIBOX_KEEP_BACKGROUND=1 或 AI 驾驶模式）整个休眠停用。
0592   */
0593  const HIBERNATE_AFTER_MS = Math.max(
0594    60_000,
0595    Number(process.env.OMNIBOX_HIBERNATE_MS) || 30 * 60_000,
0596  );
0597  let hibernateTimer = null;
0598  
0599  function hibernateIdleTabs() {
0600    if (!win || shouldKeepAlive()) return { hibernated: 0, skipped: "keep-alive" };
0601    const now = Date.now();
0602    let count = 0;
0603    for (const [tabId, entry] of [...tabViews.entries()]) {
0604      if (tabId === activeTabId) continue;
0605      const wc = wcOf(entry);
0606      if (!wc || wc.isDestroyed?.()) continue;
0607      // 豁免：出声中 / 加载中 / 有未完成的下载式活动
0608      let audible = false;
0609      try {
0610        audible = wc.isCurrentlyAudible();
0611      } catch {
0612        /* 忽略 */
0613      }
0614      if (audible) continue;
0615      try {
0616        if (wc.isLoading()) continue;
0617      } catch {
0618        /* 忽略 */
0619      }
0620      const last = entry.lastActiveAt || entry.createdAt || now;
0621      if (now - last < HIBERNATE_AFTER_MS) continue;
0622      // 记录 URL 后销毁；UI 侧 tab 对象保留，激活时会重新加载
0623      entry.hibernatedUrl = (() => {
0624        try {
0625          return wc.getURL();
0626        } catch {
0627          return "";
0628        }
0629      })();
0630      try {
0631        win.contentView.removeChildView(entry.view);
0632      } catch {
0633        /* 已移除 */
0634      }
0635      try {
0636        wc.close();
0637      } catch {
0638        /* 已销毁 */
0639      }
0640      tabViews.delete(tabId);
0641      count += 1;
0642      sendToUI("omnibox:tab-hibernated", { tabId, url: entry.hibernatedUrl });
0643    }
0644    return { hibernated: count };
0645  }
0646  
0647  function startHibernateLoop() {
0648    if (hibernateTimer) clearInterval(hibernateTimer);
0649    // 每分钟检查一次；休眠阈值本身是分钟级，检查频率无需更高
0650    hibernateTimer = setInterval(() => {
0651      try {
0652        hibernateIdleTabs();
0653      } catch (err) {
0654        console.warn(`[hibernate] 检查异常：${err?.message ?? err}`);
0655      }
0656    }, 60_000);
0657    if (hibernateTimer.unref) hibernateTimer.unref();
0658  }
0659  
0660  function sendToUI(channel, payload) {
0661    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
0662  }
0663  
0664  // ---------------------------------------------------------------------------
0665  // 资源拷贝：配置 / 媒体请求嗅探 / 原文件下载
0666  // ---------------------------------------------------------------------------
0667  
0668  const MIME_EXT = {
0669    "image/jpeg": ".jpg",
0670    "image/png": ".png",
0671    "image/gif": ".gif",
0672    "image/webp": ".webp",
0673    "image/avif": ".avif",
0674    "image/svg+xml": ".svg",
0675    "image/bmp": ".bmp",
0676    "video/mp4": ".mp4",
0677    "video/webm": ".webm",
0678    "video/quicktime": ".mov",
0679    "video/x-m4v": ".m4v",
0680    "application/octet-stream": ".bin",
0681  };
0682  
0683  function defaultGrabberDir() {
0684    return join(app.getPath("downloads"), "MiniBrowser-Copies");
0685  }
0686  
0687  /**
0688   * 拷贝栏停靠位置（视口左上角像素），null 表示用默认右下角。
0689   * 只接受有限数字，防止脏配置把悬浮栏定位到 NaN / 屏外。
0690   */
0691  function cleanDockPos(raw) {
0692    if (!raw || typeof raw !== "object") return null;
0693    const x = Number(raw.x);
0694    const y = Number(raw.y);
0695    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
0696    return { x: Math.round(x), y: Math.round(y) };
0697  }
0698  
0699  function getGrabberConfig() {
0700    if (grabberConfig) return grabberConfig;
0701    try {
0702      const raw = JSON.parse(readFileSync(join(app.getPath("userData"), "grabber.json"), "utf8"));
0703      grabberConfig = {
0704        enabled: !!raw.enabled,
0705        dir: typeof raw.dir === "string" ? raw.dir : "",
0706        // 拾取模式：自有 pointer 拖放，B 站 / 抖音式自定义播放器必须靠它
0707        picker: typeof raw.picker === "boolean" ? raw.picker : true,
0708        // 拷贝栏拖动后的停靠位置（全局共享，不写第三方网页的 localStorage）
0709        dockPos: cleanDockPos(raw.dockPos),
0710      };
0711    } catch {
0712      grabberConfig = { enabled: false, dir: "", picker: true, dockPos: null };
0713    }
0714    return grabberConfig;
0715  }
0716  
0717  function saveGrabberConfig(patch) {
0718    grabberConfig = { ...getGrabberConfig(), ...patch };
0719    try {
0720      const file = join(app.getPath("userData"), "grabber.json");
0721      mkdirSync(dirname(file), { recursive: true });
0722      writeFileSync(file, JSON.stringify(grabberConfig, null, 2), "utf8");
0723    } catch (err) {
0724      console.warn(`[grabber] 配置写入失败（本次仍生效）：${err?.message ?? err}`);
0725    }
0726    return grabberConfig;
0727  }
0728  
0729  /** 保存目录：不存在时按需创建，返回绝对路径 */
0730  function grabberDir() {
0731    const target = getGrabberConfig().dir || defaultGrabberDir();
0732    try {
0733      mkdirSync(target, { recursive: true });
0734    } catch {
0735      /* 下载时会再报错 */
0736    }
0737    return target;
0738  }
0739  
0740  function safeFilename(name) {
0741    return (
0742      basename(String(name || "download"))
0743        .replace(/[\\/:*?"<>|]/g, "_")
0744        .slice(0, 160) || "download"
0745    );
0746  }
0747  
0748  /** CDN 常返回无扩展名的文件名，用响应 MIME 补齐 */
0749  function withExtension(name, mime, kind) {
0750    if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
0751    const main = String(mime || "")
0752      .split(";")[0]
0753      .trim()
0754      .toLowerCase();
0755    return name + (MIME_EXT[main] || (kind === "video" ? ".mp4" : ".jpg"));
0756  }
0757  
0758  function broadcastToViews(channel, payload) {
0759    for (const { view } of tabViews.values()) {
0760      try {
0761        const wc = view.webContents;
0762        if (!wc.isDestroyed()) wc.send(channel, payload);
0763      } catch {
0764        /* 视图销毁中 */
0765      }
0766    }
0767  }
0768  
0769  /**
0770   * 遍历 WebContents 的 frame 树（含 iframe / 嵌套 iframe）。
0771   * WebFrameMain.frames 只含直接子 frame，必须自己递归。
0772   */
0773  function eachContentFrame(wc, cb) {
0774    const walk = (frame, depth) => {
0775      if (!frame || depth > 6) return;
0776      cb(frame);
0777      for (const child of frame.frames || []) walk(child, depth + 1);
0778    };
0779    try {
0780      walk(wc.mainFrame, 0);
0781    } catch {
0782      /* 视图销毁 / frame 树重建 */
0783    }
0784  }
0785  
0786  /**
0787   * 给每个子 frame 注入资源拷贝桥脚本。
0788   *
0789   * 实测（Electron 45.3.2）：sandbox:true + nodeIntegrationInSubFrames:false 下，
0790   * preload 只在主 frame 运行，跨域 iframe 里没有任何注入；强行开启
0791   * nodeIntegrationInSubFrames 会直接让渲染进程崩溃。所以只能用主进程的
0792   * WebFrameMain.executeJavaScript 把自包含桥脚本送进子 frame 主世界，
0793   * 由它 postMessage 回主 frame 的 preload 统一保存。
0794   *
0795   * 幂等：桥脚本首行检查 window.__mbFrameBridge，重复注入无副作用。
0796   */
0797  function injectFrameBridges(wc) {
0798    if (!wc || wc.isDestroyed() || !getGrabberConfig().enabled) return;
0799    const src = grabberPure.FRAME_BRIDGE_SOURCE;
0800    if (!src) return;
0801    eachContentFrame(wc, (frame) => {
0802      if (frame === wc.mainFrame) return;
0803      try {
0804        const p = frame.executeJavaScript(src);
0805        if (p && typeof p.catch === "function") p.catch(() => {});
0806      } catch {
0807        /* frame 尚未就绪：dom-ready / did-frame-navigate / 动态插入时会再补 */
0808      }
0809    });
0810  }
0811  
0812  /** 在去广告判定之前记录媒体请求；只存内存，不落盘、不上报 */
0813  function maybeRecordMedia(details) {
0814    const url = String(details?.url || "");
0815    if (!isHttpUrl(url)) return;
0816    const type = String(details?.resourceType || "");
0817    // 只认「路径里」带媒体扩展名或明确分片序号模式的地址。B 站 / 抖音的埋点上报
0818    // 端点（data.bilibili.com/log/web?...）会在 query 里内嵌一个 .m4s 链接作为上报
0819    // 参数，若用整条 URL 做扩展名匹配就会误判成真实分片，导致「整片拷贝」去下载一个
0820    // 根本不是媒体的地址并失败。isMediaFile / isSegmentUrl 已把判定锚定到路径。
0821    if (!(isMediaFile(url) || isSegmentUrl(url))) return;
0822    let host = "";
0823    try {
0824      host = new URL(url).host;
0825    } catch {
0826      /* 忽略 */
0827    }
0828    pushMediaSighting({ url, host, type, wcId: details.webContentsId ?? -1 });
0829  }
0830  
0831  /**
0832   * 写入一条媒体观察：同一 webContents 内对同一 URL 去重并刷新时间戳。
0833   * 去重很关键——抖音分片会重复请求、签名刷新会产生多条同 URL 记录，
0834   * 不去重会让候选列表出现十几条一模一样的项。
0835   */
0836  function pushMediaSighting({ url, host, type, wcId, contentType = "" }) {
0837    const now = Date.now();
0838    const hit = mediaSightings.find((s) => s.url === url && s.wcId === wcId);
0839    if (hit) {
0840      hit.ts = now;
0841      if (contentType) hit.contentType = contentType;
0842      return;
0843    }
0844    mediaSightings.push({ url, host, ts: now, wcId, type, contentType });
0845    if (mediaSightings.length > 240) mediaSightings.splice(0, 60);
0846  }
0847  
0848  /**
0849   * 响应到达后按 Content-Type 补记「无扩展名」的视频地址（抖音 / YouTube / 通用 CDN）。
0850   *
0851   * 为什么需要它：maybeRecordMedia 只认 URL 路径里的扩展名或分片序号。抖音视频地址
0852   * 形如 https://v26-web.douyinvod.com/xxxx/video/tos/...?a=xxx，路径里没有 .mp4，
0853   * 于是被整批漏掉，候选面板只剩一句「未检测到视频地址」。而这些响应的
0854   * Content-Type 是 video/mp4 或 application/vnd.apple.mpegurl，是可靠得多的信号。
0855   *
0856   * 挂在既有的 onCompleted 监听里（Electron 每事件只允许一个 listener；
0857   * onHeadersReceived / onBeforeSendHeaders 已被隐私引擎独占，不能另起监听）。
0858   * onCompleted 的 details 含 responseHeaders / statusCode / resourceType
0859   * （已对照 electron.d.ts 确认）。只记 2xx，跳过主进程自发请求防止自激。
0860   */
0861  function recordMediaByResponse(details) {
0862    if (isMainProcessRequest(details?.webContentsId)) return;
0863    const status = Number(details?.statusCode) || 0;
0864    if (status < 200 || status >= 300) return;
0865    const url = String(details?.url || "");
0866    if (!isHttpUrl(url)) return;
0867    const headers = details?.responseHeaders || {};
0868    let contentType = "";
0869    for (const [k, v] of Object.entries(headers)) {
0870      if (String(k).toLowerCase() === "content-type") {
0871        contentType = String(Array.isArray(v) ? v[0] : v || "");
0872        break;
0873      }
0874    }
0875    if (!isVideoContentType(contentType)) return;
0876    let host = "";
0877    try {
0878      host = new URL(url).host;
0879    } catch {
0880      return;
0881    }
0882    pushMediaSighting({
0883      url,
0884      host,
0885      type: String(details?.resourceType || "media"),
0886      wcId: details.webContentsId ?? -1,
0887      contentType,
0888    });
0889  }
0890  
0891  /**
0892   * 把视频地址提炼成人能看懂的短标签。
0893   * 旧版按钮直接截断整条 URL，B 站 / 抖音 URL 的前半段几乎完全相同，
0894   * 于是十几行候选看起来一模一样，用户根本分不出哪个是想要的视频。
0895   */
0896  function streamLabel(url, host) {
0897    let pathname = String(url || "");
0898    try {
0899      pathname = new URL(url).pathname;
0900    } catch {
0901      /* 忽略 */
0902    }
0903    const parts = pathname.split("/").filter(Boolean);
0904    let file = parts[parts.length - 1] || host || "视频";
0905    try {
0906      file = decodeURIComponent(file);
0907    } catch {
0908      /* 保留原样 */
0909    }
0910    const short = file.length > 30 ? file.slice(0, 29) + "…" : file;
0911    const ext = (/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(pathname) || [, ""])[1].toLowerCase();
0912    const format =
0913      ext === "m3u8"
0914        ? "HLS 清单"
0915        : ext === "mpd"
0916          ? "DASH 清单"
0917          : ext === "ts"
0918            ? "TS 分片"
0919            : /^m4[sf]$/.test(ext)
0920              ? "fMP4 分片"
0921              : ext
0922                ? ext.toUpperCase() + " 文件"
0923                : "视频地址";
0924    // B 站 DASH 的轨道 / 清晰度常是 5~6 位数字（30280.m4s、/30080/seg-1.m4s），
0925    // 用它当「轨道编号」比截断 URL 更容易区分视频轨与音频轨。
0926    const nums =
0927      parts
0928        .slice(-3)
0929        .join("/")
0930        .match(/\d{4,6}/g) || [];
0931    const track = nums.length ? `#${nums[nums.length - 1]}` : "";
0932    return { short, format, track };
0933  }
0934  
0935  /** 拖到 blob 视频时给页面列出可选的真实地址：本视图优先、直链优先、近 15 分钟 */
0936  function streamCandidatesFor(wcId) {
0937    const now = Date.now();
0938    const seen = new Set();
0939    const recent = [...mediaSightings].reverse().filter((s) => now - s.ts < 15 * 60 * 1000);
0940    const ordered = [
0941      ...recent.filter((s) => s.wcId === wcId),
0942      ...recent.filter((s) => s.wcId !== wcId),
0943    ];
0944    const observed = new Set(ordered.map((s) => s.url)).size;
0945    // 带签名的分片地址通常只活几分钟；候选窗口却放宽到 15 分钟，用户「先播放、
0946    // 过一会儿再点虚线框」拿到的很可能已是一串 403 / 404。把每个地址的年龄回给 UI，
0947    // 让面板明确提示「先重新播放几秒」，而不是让用户对着 0 B 猜原因。
0948    const tsByUrl = new Map();
0949    for (const s of ordered) if (!tsByUrl.has(s.url)) tsByUrl.set(s.url, s.ts);
0950    const latestTs = recent.length ? recent.reduce((m, s) => Math.max(m, s.ts), 0) : 0;
0951    const freshness = describeFreshness(latestTs, now);
0952    const out = [];
0953    for (const s of ordered) {
0954      if (seen.has(s.url)) continue;
0955      seen.add(s.url);
0956      const ct = String(s.contentType || "").toLowerCase();
0957      // 无扩展名视频（抖音 /video/tos/...、YouTube /videoplayback）：URL 路径判定不了，
0958      // 但响应 Content-Type 是可靠的视频/清单信号。ctPlaylist 覆盖不带 .m3u8 后缀的清单。
0959      const ctPlaylist = /mpegurl|dash\+xml/.test(ct);
0960      const playlist = isPlaylistUrl(s.url) || ctPlaylist;
0961      const extDirect = /\.(?:mp4|webm|mov|m4v|mkv|avi|flv|ogv)(?:[?#]|$)/i.test(s.url);
0962      // 只有「确认是视频体、且不是分片」才算无扩展名直链：分片仍交给下面的分组统一表达，
0963      // 否则抖音一串 fMP4 分片会被逐条列出来，刷屏且单个分片不是完整视频。
0964      const ctVideo = isVideoContentType(ct) && !ctPlaylist && !isSegmentUrl(s.url);
0965      const direct = extDirect || ctVideo;
0966      // 裸分片（*.ts / *.m4s / init.mp4）由下面的「分片组」统一表达：
0967      // 逐条列出来只会让用户面对十几行名字几乎相同的选项，且单个分片不是完整视频。
0968      // 以前把 .m4s/.ts 也算「清单」，点它还会走进清单解析并失败。
0969      if (!playlist && !direct) continue;
0970      if (!playlist && /\b(?:init|seg|segment|chunk|part)[-_/]?\d*\b/i.test(s.url)) continue;
0971      const meta = streamLabel(s.url, s.host);
0972      out.push({
0973        url: s.url,
0974        filename: grabberPure.filenameFromUrl(s.url, "video"),
0975        playlist,
0976        host: s.host,
0977        label: meta.short,
0978        format: meta.format,
0979        track: meta.track,
0980        ageSec: Math.max(0, Math.round((now - (tsByUrl.get(s.url) || now)) / 1000)),
0981        observedTs: tsByUrl.get(s.url) || 0,
0982      });
0983      if (out.length >= 12) break;
0984    }
0985  
0986    // 没有清单时的兜底：把观察到的 m4s / ts 请求按 URL 模板聚成「同一轨」，
0987    // B 站 DASH 与抖音 MSE 都属于这一类（init + 一串 media 分片）。
0988    const rawGroups = groupSegmentUrls(ordered.filter((s) => isSegmentUrl(s.url)).map((s) => s.url))
0989      .filter((g) => g.urls.length >= 2)
0990      .filter((g) => !g.urls.some((u) => isPlaylistUrl(u))); // 清单组不伪装成分片组候选
0991    // 图片序列 / 字幕 / 网页地址也可能带 seg-1 之类的序号而被聚成组，但它们不是视频分片。
0992    // 这种假组以前会顶着「★ 完整视频（推荐）」出现在候选里，点整片拷贝才在
0993    // onlyMediaSegments 里被剔空报错；这里提前过滤，并把剔除数量回给 UI 作为提示。
0994    const usableGroups = rawGroups.filter((g) => hasUsableMediaSegment(g.urls));
0995    const skippedGroups = rawGroups.length - usableGroups.length;
0996    const groups = usableGroups.slice(0, 6).map((g, i) => {
0997      const id = `sg-${wcId}-${i}`;
0998      // observedTs = 这一组最早被观察到的时间。点击时只接受「比它更新」的观察来重放，
0999      // 否则页面里一条更旧的带签名地址可能反过来覆盖掉刚拿到的新地址。
1000      const observed = g.urls.map((u) => tsByUrl.get(u) || 0).filter(Boolean);
1001      const observedTs = observed.length ? Math.min(...observed) : 0;
1002      streamGroups.set(id, {
1003        urls: g.urls,
1004        kind: g.kind,
1005        ts: now,
1006        key: g.key,
1007        wcId,
1008        observedTs,
1009      });
1010      const meta = streamLabel(g.urls.find((u) => !/init/i.test(u)) || g.urls[0], g.host);
1011      const groupLatest = g.urls.reduce((m, u) => Math.max(m, tsByUrl.get(u) || 0), 0);
1012      const age = describeFreshness(groupLatest, now);
1013      // 缓存键忽略签名 query：即使观察早于签名有效期，本地字节仍是可用的。
1014      // 把「已缓存多少片」回传给面板，用户不必靠重播赌运气。
1015      const cachePlan = getPlaybackCache().plan(g.urls);
1016      return {
1017        id,
1018        key: g.key,
1019        kind: g.kind,
1020        host: g.host,
1021        count: g.urls.length,
1022        sample: g.urls[0],
1023        label: meta.short,
1024        format: g.kind === "ts" ? "TS 分片" : "fMP4 分片",
1025        track: meta.track,
1026        recommended: i === 0,
1027        ageSec: age.seconds,
1028        stale: age.stale,
1029        cached: cachePlan.cached.length,
1030        cacheTotal: cachePlan.total,
1031        cacheComplete: cachePlan.complete,
1032      };
1033    });
1034    if (streamGroups.size > 40) {
1035      for (const [k, v] of streamGroups) {
1036        if (now - v.ts > 15 * 60 * 1000) streamGroups.delete(k);
1037        if (streamGroups.size <= 40) break;
1038      }
1039    }
1040    // 只有一个推荐项：分片最多的视频轨 > 清单 > 整片直链，用户不必再猜。
1041    const best = out.find((c) => c.playlist) || out.find((c) => !c.playlist);
1042    for (const c of out) c.recommended = !groups.length && c === best;
1043    return {
1044      items: out.sort((a, b) => Number(a.playlist) - Number(b.playlist)),
1045      groups,
1046      observed,
1047      skippedGroups,
1048      freshness,
1049      staleMs: STREAM_STALE_MS,
1050      cache: getPlaybackCache().stats(),
1051    };
1052  }
1053  
1054  /** 主进程二次校验：只放行 http(s)、去协议危险的 URL，限制候选数量 */
1055  function normalizeGrabItems(items) {
1056    if (!Array.isArray(items)) return [];
1057    const out = [];
1058    const seen = new Set();
1059    for (const raw of items.slice(0, 10)) {
1060      const url = String(raw?.url || "");
1061      if (!isHttpUrl(url) || seen.has(url)) continue;
1062      seen.add(url);
1063      const kind = raw?.kind === "video" ? "video" : "image";
1064      out.push({
1065        url,
1066        kind,
1067        label: String(raw?.label || "媒体").slice(0, 40),
1068        filename: safeFilename(raw?.filename || grabberPure.filenameFromUrl(url, kind)),
1069      });
1070    }
1071    return out.slice(0, 8);
1072  }
1073  
1074  function publicGrab(rec) {
1075    return {
1076      id: rec.id,
1077      filename: rec.filename,
1078      url: rec.url,
1079      kind: rec.kind,
1080      pageUrl: rec.pageUrl,
1081      pageTitle: rec.pageTitle,
1082      host: rec.host,
1083      state: rec.state,
1084      path: rec.path || "",
1085      size: rec.size || 0,
1086      time: rec.time,
1087      attempt: rec.attempt,
1088    };
1089  }
1090  
1091  /**
1092   * 把主进程内的「整片拷贝」任务镜像到下载面板。
1093   * 这类任务不经过 will-download（没有 DownloadItem），不镜像的话下载面板永远看不到进度。
1094   * id 加 `grab-` 前缀避免与真实下载 id 撞车；这类记录标记 synthetic，
1095   * UI 据此隐藏「暂停 / 取消 / 重试」（对 buffer 下载没有意义）。
1096   */
1097  function mirrorGrabTask(phase, rec, extra = {}) {
1098    const id = `grab-${rec.id}`;
1099    if (phase === "start") {
1100      sendToUI("omnibox:download", {
1101        phase: "start",
1102        id,
1103        filename: rec.filename,
1104        path: "",
1105        url: rec.pageUrl || "",
1106        synthetic: true,
1107      });
1108      return;
1109    }
1110    sendToUI("omnibox:download", { phase, id, filename: rec.filename, synthetic: true, ...extra });
1111  }
1112  
1113  function consumePendingGrab(url, chain = []) {
1114    const keys = new Set([url, ...chain].filter(Boolean));
1115    const idx = pendingGrabs.findIndex((r) => keys.has(r.url));
1116    return idx < 0 ? null : pendingGrabs.splice(idx, 1)[0];
1117  }
1118  
1119  /**
1120   * 用「页面自己的 WebContents」发起下载：Cookie / UA / 代理与页面一致，
1121   * 并补 Referer 绕过防盗链。下载仍由 will-download 统一接管，进度进现有下载面板。
1122   */
1123  function startGrab(wc, payload = {}) {
1124    const items = normalizeGrabItems(payload.items);
1125    if (!items.length)
1126      return { ok: false, error: "没有可用的 http(s) 媒体地址（blob / data 地址不能直接下载）" };
1127    if (!wc || wc.isDestroyed()) return { ok: false, error: "页面视图已关闭" };
1128  
1129    const pageUrl = isHttpUrl(payload.pageUrl) ? String(payload.pageUrl) : "";
1130    const first = items.shift();
1131    let host = "";
1132    try {
1133      host = new URL(first.url).host;
1134    } catch {
1135      /* 忽略 */
1136    }
1137  
1138    const rec = {
1139      id: ++grabSeq,
1140      url: first.url,
1141      filename: first.filename,
1142      kind: first.kind,
1143      label: first.label,
1144      pageUrl,
1145      pageTitle: String(payload.pageTitle || "").slice(0, 120),
1146      host,
1147      candidates: items,
1148      attempt: 1,
1149      wcId: wc.id,
1150      state: "starting",
1151      path: "",
1152      size: 0,
1153      time: Date.now(),
1154    };
1155    pendingGrabs.push(rec);
1156    try {
1157      wc.downloadURL(first.url, pageUrl ? { headers: { Referer: pageUrl } } : undefined);
1158    } catch (err) {
1159      const idx = pendingGrabs.indexOf(rec);
1160      if (idx >= 0) pendingGrabs.splice(idx, 1);
1161      return { ok: false, error: "发起下载失败：" + (err?.message ?? err) };
1162    }
1163    sendToUI("omnibox:grabber-item", { phase: "start", ...publicGrab(rec) });
1164  
1165    // 站点 / 扩展可能直接掐断请求，导致 will-download 永远不触发：超时回收，不留下悬挂记录
1166    setTimeout(() => {
1167      const idx = pendingGrabs.indexOf(rec);
1168      if (idx < 0) return;
1169      pendingGrabs.splice(idx, 1);
1170      sendToUI("omnibox:grabber-item", {
1171        phase: "finish",
1172        id: rec.id,
1173        state: "failed",
1174        note: "下载未开始：地址可能被站点拦截，或需要登录后才能访问",
1175      });
1176    }, 12000).unref?.();
1177    return { ok: true, id: rec.id, filename: rec.filename };
1178  }
1179  
1180  /** 首选地址 404 / 返回 HTML 时，自动换下一个候选（原图属性、srcset、大图链接…） */
1181  function retryGrab(rec) {
1182    const next = rec.candidates.shift();
1183    if (!next || rec.attempt >= 8) return false;
1184    const wc = webContents.fromId(rec.wcId);
1185    if (!wc || wc.isDestroyed()) return false;
1186    rec.url = next.url;
1187    rec.filename = next.filename;
1188    rec.kind = next.kind;
1189    rec.label = next.label;
1190    rec.attempt += 1;
1191    rec.state = "starting";
1192    pendingGrabs.push(rec);
1193    try {
1194      wc.downloadURL(rec.url, rec.pageUrl ? { headers: { Referer: rec.pageUrl } } : undefined);
1195    } catch {
1196      const idx = pendingGrabs.indexOf(rec);
1197      if (idx >= 0) pendingGrabs.splice(idx, 1);
1198      return false;
1199    }
1200    sendToUI("omnibox:grabber-item", {
1201      phase: "retry",
1202      ...publicGrab(rec),
1203      note: `第 ${rec.attempt} 个候选地址`,
1204    });
1205    return true;
1206  }
1207  
1208  /** 右键菜单：不经过拖放，直接把当前图片 / 视频（或其链接）存成原文件 */
1209  function grabFromContext(wc, params) {
1210    const src = String(params?.srcURL || "");
1211    const kind = params?.mediaType === "video" ? "video" : "image";
1212    const base = { pageUrl: wc.getURL(), pageTitle: wc.getTitle() };
1213    let items = [];
1214    if (/^blob:/i.test(src)) {
1215      const found = streamCandidatesFor(wc.id);
1216      const direct = found.items
1217        .filter((c) => !c.playlist)
1218        .slice(0, 3)
1219        .map((c) => ({
1220          url: c.url,
1221          kind: "video",
1222          label: "检测到的视频直链",
1223          filename: c.filename,
1224        }));
1225      if (direct.length) return startGrab(wc, { ...base, items: direct });
1226      // 自定义播放器：没有直链就整片拷贝清单 / 分片组，不再只回「请用外部工具」
1227      const playlist = found.items.find((c) => c.playlist);
1228      if (playlist)
1229        return startStreamGrab(wc, { ...base, url: playlist.url, pageTitle: wc.getTitle() });
1230      const videoGroup = found.groups[0];
1231      if (videoGroup) {
1232        return startStreamGrab(wc, {
1233          ...base,
1234          groupId: videoGroup.id,
1235          audioGroupId: found.groups[1]?.id,
1236          pageTitle: wc.getTitle(),
1237        });
1238      }
1239      return { ok: false, error: "该视频是分片流媒体，未检测到可保存的原视频地址" };
1240    } else {
1241      items.push({
1242        url: src,
1243        kind,
1244        label: "右键菜单",
1245        filename: grabberPure.filenameFromUrl(src, kind),
1246      });
1247      if (isHttpUrl(params?.linkURL)) {
1248        items.push({
1249          url: params.linkURL,
1250          kind,
1251          label: "链接地址",
1252          filename: grabberPure.filenameFromUrl(params.linkURL, kind),
1253        });
1254      }
1255    }
1256    return startGrab(wc, { ...base, items });
1257  }
1258  
1259  // --- 流媒体整片拷贝（HLS / DASH / MSE 分片） ---------------------------------
1260  
1261  /** 单分片请求超时：60s 太长，签名失效时一个分片就能让整条任务看起来「卡死」 */
1262  const STREAM_SEGMENT_TIMEOUT_MS = 20000;
1263  /** 整片拷贝总上限：分片再多也不能无限等，超时后明确失败并允许重试 */
1264  const STREAM_GRAB_TIMEOUT_MS = 4 * 60 * 1000;
1265  /**
1266   * 停滞看门狗：任何一路都没有字节返回超过此时间，立即中止并给出明确失败。
1267   * 与「总预算超时」（4~30 分钟）互补：长视频（分片多）的总预算会被放宽到 30 分钟，
1268   * 但「首字节前就卡死」或「下到一半突然断流」不该傻等那么久——120 秒足够覆盖
1269   * 正常分片间隔，又能在 CDN 挂起时快速失败，避免界面一直停在「0 B 已下载」。
1270   */
1271  const STREAM_STALL_MS =
1272    Number(process.env.OMNIBOX_STREAM_STALL_MS) > 0
1273      ? Math.max(1000, Math.floor(Number(process.env.OMNIBOX_STREAM_STALL_MS)))
1274      : 120 * 1000;
1275  /**
1276   * 双通道竞速的「并行启动」延迟：Chromium 通道超过这个时间还没结果，
1277   * 就并行拉起 Node https（CDN 边缘节点不稳时 Chromium 偶尔会挂住）。
1278   *
1279   * 实测（2026-11-22，hhls.jfly.xyz / cdnawsgoogle.456311.xyz）：
1280   *   Chromium 命中时单片 4-48ms；Node https 要 0.9-42s。
1281   *   串行「等 Chromium 超时(20s) → 再走 Node」单片最坏 35s，
1282   *   竞速后 ≈ Node 的时间（1-10s）。1.2s 足够区分「Chromium 挂了」和「Chromium 慢但正常」。
1283   */
1284  const STREAM_HEDGE_MS =
1285    Number(process.env.OMNIBOX_STREAM_HEDGE_MS) > 0
1286      ? Math.max(0, Math.floor(Number(process.env.OMNIBOX_STREAM_HEDGE_MS)))
1287      : 1200;
1288  /**
1289   * 「Chromium 明显更快」时的 hedge 延迟（毫秒）。
1290   *
1291   * 实测（2026-11-22 晚，hhls.jfly.xyz）：Chromium 通道在这个 CDN 上 5-23ms 返回，
1292   * Node 通道要 2-7 秒甚至挂死。此时用 1200ms 的默认延迟，每个分片都会拉起
1293   * 一个 Node 请求 —— CDN 请求量直接翻倍，这正是把站点打进限流的元凶。
1294   * 所以按「速度画像」放大延迟，让 Chromium 独自完成。
1295   */
1296  const STREAM_HEDGE_SLOW_MS =
1297    Number(process.env.OMNIBOX_STREAM_HEDGE_SLOW_MS) > 0
1298      ? Math.max(0, Math.floor(Number(process.env.OMNIBOX_STREAM_HEDGE_SLOW_MS)))
1299      : 8000;
1300  /**
1301   * 内存拼接阈值：旧实现把全部分片 Buffer 存进数组再 concat，1000+ 分片会把主进程撑爆，
1302   * 所以以前直接拒绝「分片过多」。超过此值改走磁盘分段流式拼接（每片落盘即释放）。
1303   * 环境变量只用于端到端验证把阈值调小，让 3 片 fixture 也覆盖大分片路径。
1304   */
1305  const STREAM_INLINE_MAX_SEGMENTS =
1306    Number(process.env.OMNIBOX_STREAM_INLINE_MAX) > 0
1307      ? Math.floor(Number(process.env.OMNIBOX_STREAM_INLINE_MAX))
1308      : 800;
1309  /** 硬上限约 3 小时视频（2s 分片），以及磁盘写入保护 */
1310  const STREAM_MAX_SEGMENTS = 6000;
1311  const STREAM_MAX_TOTAL_BYTES = 4 * 1024 ** 3;
1312  /** 运行中的整片任务：id -> { controller, timer, reason }，供「取消」与总超时使用 */
1313  const streamTasks = new Map();
1314  
1315  /** ffmpeg 可选：找到就转封装 / 合并音视频；找不到就纯字节拼接（TS / fMP4 仍可播放） */
1316  let ffmpegPath;
1317  function findFfmpeg() {
1318    if (ffmpegPath !== undefined) return ffmpegPath;
1319    if (process.env.OMNIBOX_GRABBER_NO_FFMPEG === "1") return (ffmpegPath = "");
1320    const custom = process.env.OMNIBOX_GRABBER_FFMPEG;
1321    if (custom && existsSync(custom)) return (ffmpegPath = custom);
1322    // 不用 `where ffmpeg`：中文 Windows 上它输出 GBK，Node 按 UTF-8 解码会得到乱码路径，
1323    // existsSync 永远为 false。直接扫 PATH 目录（环境变量本身是正确 Unicode）。
1324    const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
1325    const sep = process.platform === "win32" ? ";" : ":";
1326    for (const raw of String(process.env.PATH || "").split(sep)) {
1327      const dir = raw.replace(/^"|"$/g, "").trim();
1328      if (!dir) continue;
1329      try {
1330        const full = join(dir, exe);
1331        if (existsSync(full)) return (ffmpegPath = full);
1332      } catch {
1333        /* 忽略非法 PATH 段 */
1334      }
1335    }
1336    return (ffmpegPath = "");
1337  }
1338  
1339  function runFfmpeg(bin, args, timeoutMs = 120000, signal) {
1340    return new Promise((resolve, reject) => {
1341      const p = spawn(bin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
1342      let err = "";
1343      p.stderr?.on("data", (d) => {
1344        err = (err + String(d)).slice(-4000);
1345      });
1346      if (signal) {
1347        if (signal.aborted) {
1348          try {
1349            p.kill();
1350          } catch {
1351            /* 忽略 */
1352          }
1353        } else
1354          signal.addEventListener(
1355            "abort",
1356            () => {
1357              try {
1358                p.kill();
1359              } catch {
1360                /* 忽略 */
1361              }
1362            },
1363            { once: true },
1364          );
1365      }
1366      const timer = setTimeout(() => {
1367        try {
1368          p.kill();
1369        } catch {
1370          /* 忽略 */
1371        }
1372        reject(new Error("ffmpeg 超时"));
1373      }, timeoutMs);
1374      p.on("error", (e) => {
1375        clearTimeout(timer);
1376        reject(e);
1377      });
1378      p.on("close", (code) => {
1379        clearTimeout(timer);
1380        if (code === 0) resolve();
1381        else reject(new Error(`ffmpeg 退出码 ${code}：${err.slice(-300)}`));
1382      });
1383    });
1384  }
1385  
1386  /**
1387   * 带页面会话凭据的 GET。
1388   * 优先 session.fetch：它走 Electron 会话的代理 / PAC / 连接池与 TLS 指纹，
1389   * 登录态与防盗链都靠它（Node 原生 fetch 走 undici 会绕过这些，实测 B 站部分
1390   * CDN 节点会挂起直到超时）。但 Chromium 网络栈对个别媒体 CDN 会直接返回
1391   * ERR_BLOCKED_BY_CLIENT（见 nodeHttpsBuffer 注释），此时自动换 Node https
1392   * 重试一次，并把字节进度回传给调用方。
1393   *
1394   * Referer 有两套（关键，详见 netguard.mjs 的 refererForChromium 注释）：
1395   *   发给 Chromium 的必须与 Chromium 自己按 referrer policy 重算的值一致，
1396   *   否则请求在发出前就被取消（"Cancelling request to ... with invalid referrer ..."）；
1397   *   发给 Node https 的用完整页面 URL，防盗链严格按整页校验时只有它能过。
1398   */
1399  /**
1400   * 手动合并多个 AbortSignal：任一触发即整体 abort。
1401   * 不依赖 AbortSignal.any（旧运行环境可能没有），也不因外部 signal 存在就丢掉内部超时信号——
1402   * 否则分段请求挂起时永远不会触发超时，整片拷贝会永久卡在「开始下载 / 2%」。
1403   */
1404  function combineSignals(...sigs) {
1405    const ctrl = new AbortController();
1406    for (const s of sigs) {
1407      if (!s) continue;
1408      if (s.aborted) {
1409        ctrl.abort();
1410        break;
1411      }
1412      s.addEventListener("abort", () => ctrl.abort(), { once: true });
1413    }
1414    return ctrl.signal;
1415  }
1416  
1417  /**
1418   * Referer / Origin 每次请求都从当前 WebContents 现取。
1419   * ctx.pageUrl 是「整片拷贝启动时」的一次性快照，用户中途跳页、站点做一次
1420   * 内部跳转后就会变旧，带来源校验的 CDN 会直接 403。这里只做读取，不改页面。
1421   */
1422  function livePageUrl(ctx = {}) {
1423    try {
1424      const wc = Number.isFinite(Number(ctx.wcId)) ? webContents.fromId(Number(ctx.wcId)) : null;
1425      const url = wc && !wc.isDestroyed() ? wc.getURL() : "";
1426      if (isHttpUrl(url)) return url;
1427    } catch {
1428      /* 视图已销毁 */
1429    }
1430    return isHttpUrl(ctx.pageUrl) ? String(ctx.pageUrl) : "";
1431  }
1432  
1433  async function fetchSessionBuffer(url, ctx = {}, opts = {}) {
1434    if (!isHttpUrl(url)) throw new Error("只允许 http(s) 地址");
1435    const ses = session.fromPartition("persist:main");
1436    const livePage = livePageUrl(ctx);
1437    // 两套 Referer 各司其职：
1438    //   headers     —— 发给 Chromium。必须与 Chromium 自己按 referrer policy 重算的值一致，
1439    //                  否则请求在发出之前就被取消（ERR_BLOCKED_BY_CLIENT / "invalid referrer"）。
1440    //   nodeHeaders —— 发给 Node https。Node 不做 policy 校验，继续用完整页面 URL：
1441    //                  防盗链严格按整页 URL 校验时，只有完整 URL 能过。
1442    const headers = { "User-Agent": ses.getUserAgent(), Accept: "*/*" };
1443    const nodeHeaders = { ...headers };
1444    if (livePage) {
1445      const chromiumReferer = refererForChromium(livePage, url);
1446      if (chromiumReferer) headers.Referer = chromiumReferer;
1447      nodeHeaders.Referer = livePage;
1448      try {
1449        // Origin 只给 Node 通道：Chromium 的 ses.fetch 手动带 Origin 头会直接
1450        // net::ERR_FAILED（实测 cdnawsgoogle.456311.xyz：带 Origin → 失败，
1451        // 去掉 → HTTP 200）。CDN 本来也不校验 Origin，没必要为它牺牲整条快通道。
1452        nodeHeaders.Origin = new URL(livePage).origin;
1453      } catch {
1454        /* 忽略 */
1455      }
1456    }
1457    try {
1458      const cookies = await ses.cookies.get({ url });
1459      const jar = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
1460      if (jar) {
1461        headers.Cookie = jar;
1462        nodeHeaders.Cookie = jar;
1463      }
1464    } catch {
1465      /* 忽略 */
1466    }
1467    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 60000;
1468    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
1469    // onProgress 统一上报「增量字节」：session.fetch 只在完成后给一次总长，
1470    // Node https 通道会按 200ms 给累计值，不换算成增量会重复计数。
1471    // 双通道竞速时两个通道可能同时在途：只发布「当前生效通道」的字节，
1472    // 通道切换时先把上一个通道发布出去的字节退回来，避免进度虚高。
1473    let activeChannel = "";
1474    let reported = 0;
1475    const publish = (channel, received) => {
1476      const n = Number(received) || 0;
1477      if (activeChannel && activeChannel !== channel) {
1478        if (reported > 0 && onProgress) onProgress(-reported); // 换通道：退回上一通道已发布的字节
1479        reported = 0;
1480      }
1481      activeChannel = channel;
1482      const delta = n - reported;
1483      reported = n;
1484      if (delta > 0 && onProgress) onProgress(delta);
1485    };
1486    // 内部超时控制器：无论外部 signal 是否存在，单分片请求都必须在 timeoutMs 内结束。
1487    // 用 combineSignals 把「内部超时」和「整体取消」合并，挂起的请求一定会被 abort，
1488    // 不会再无限期卡住。
1489    const local = new AbortController();
1490    const localTimer = setTimeout(() => local.abort(), timeoutMs);
1491    const combined = combineSignals(opts.signal, local.signal);
1492    // Node 通道单独一个取消器：Chromium 赢了就把 Node 那条路掐掉，别白耗带宽。
1493    const nodeAbort = new AbortController();
1494    const nodeSignal = combineSignals(opts.signal, nodeAbort.signal);
1495    const nodeTimeout = Math.min(timeoutMs, 15000);
1496  
1497    // Chromium 通道：优先走它（命中时只要几毫秒）。
1498    const hostKey = hostOf(url);
1499    // 熔断：这个 host 的 Chromium 通道连续失败过（实测：Chromium 网络服务
1500    // 在高并发跨洋连接下直接崩溃，崩溃瞬间所有在途请求一起 ERR_FAILED）。
1501          let realRoot;
1502          try {
1503            realRoot = realpathSync(root);
1504            const realDir = realpathSync(dirname(resolved.path));
1505            if (!inside(realRoot, realDir))
1506              return { ok: false, error: "目标目录超出工作空间，已拒绝写入" };
1507          } catch (e) {
1508            return { ok: false, error: "目标目录校验失败，已拒绝写入" };
1509          }
1510        }
1511        writeFileSync(resolved.path, buffer);
1512      } catch (e) {
1513        return { ok: false, error: "写入文件失败：" + String(e?.message || e).slice(0, 200) };
1514      }
1515      log(`docgen: 已生成 ${resolved.format} ${basename(resolved.path)} (${buffer.length} 字节)`);
1516      return {
1517        ok: true,
1518        format: resolved.format,
1519        path: resolved.path,
1520        name: basename(resolved.path),
1521        bytes: buffer.length,
1522        mime: DOC_FORMATS[resolved.format].mime,
1523        createdAt: stamp.toISOString(),
1524      };
1525    }
1526  
1527    return { saveDocument, resolveTarget, normalizeFormat, DOC_FORMATS };
1528  }
1529  /**
1530   * CLI-Anything · 写操作确认闸（P2）
1531   *
1532   * 与桌面控制器 D1 同一套语义，但只服务 CLI 本机命令：
1533   *   - 只读命令直接跑；mutating 命令先入 pending，绝不在此等待人工确认
1534   *     （人工确认时间不可控，会把工具调用的 30 秒超时撞穿）；
1535   *   - approve 必须严格 === true 且 id 与当前 pending 一致，防止旧确认 / 错确认
1536   *     触发另一条命令；
1537   *   - 模型无法自确认、无法解急停：确认只能来自可信 UI 的 cli:confirm；
1538   *   - P3：确认 5 分钟过期、按 origin 隔离多队列、一次性 token 防重放，
1539   *     错 id / 错 token 单独留痕，高频尝试广播 suspicious；
1540   *   - 审计只留在本地内存与本地日志文件，不外发。
1541   *
1542   * 纯模块：run 由注入的执行器提供，onEvent 把状态推给 UI，可被 Node 直接自检。
1543   */
1544  
1545  import { randomBytes } from "node:crypto";
1546  import { digestArgv, previewArgv } from "./capabilities.mjs";
1547  
1548  const AUDIT_MAX = 200;
1549  const DEFAULT_EXPIRE_MS = 5 * 60 * 1000;
1550  const MISMATCH_WINDOW = 10 * 1000;
1551  const MISMATCH_BURST = 5;
1552  
1553  export function createCliGate({
1554    run,
1555    onEvent,
1556    log,
1557    auditDir = null,
1558    auditSink = null,
1559    isAllowed = null,
1560    now = () => Date.now(),
1561    // P3：以下开关默认关闭，旧调用行为完全不变；由 wire 在主进程显式启用。
1562    expiresMs = DEFAULT_EXPIRE_MS,
1563    multiQueue = false,
1564    strictMismatch = false,
1565    requireToken = false,
1566    maxPending = 8,
1567  } = {}) {
1568    if (typeof run !== "function") throw new Error("cli gate 需要 run 执行器");
1569    const emit = typeof onEvent === "function" ? onEvent : () => {};
1570    const logger = typeof log === "function" ? log : () => {};
1571    // P5：审计落盘钩子与回滚开关均为可选。不传时行为与 P1–P4 完全一致。
1572    const sink = typeof auditSink === "function" ? auditSink : () => {};
1573    const allowed = typeof isAllowed === "function" ? isAllowed : () => true;
1574  
1575    let seq = 0;
1576    // P3：pending 由单条改为 id -> entry 的 Map；单闸默认行为由 multiQueue 开关保持。
1577    const pendings = new Map();
1578    let lastPendingId = null;
1579    let halted = false;
1580    const mismatchTimes = [];
1581    let lastBurstAt = 0;
1582    // P2：用户显式选择「本次会话」后，同一 来源|应用|命令|argv 摘要 不再重复询问；
1583    // 仅内存有效，重启即失效；外部通道无法自行写入这个集合。
1584    const sessionGrants = new Set();
1585    const grantKey = (e) => [e.source, e.app, e.cmd, e.argvDigest].join("|");
1586    const results = new Map(); // id -> 终态
1587    const waiters = new Map(); // id -> [{ resolve, timer }]
1588    const audit = [];
1589  
1590    function auditLog(event, fields = {}) {
1591      const entry = { at: now(), event, ...fields };
1592      audit.push(entry);
1593      if (audit.length > AUDIT_MAX) audit.shift();
1594      try {
1595        sink(entry);
1596      } catch (e) {
1597        logger("[cli-gate] 审计落盘失败（不影响命令）：" + String(e?.message || e));
1598      }
1599    }
1600  
1601    function pendingView(e) {
1602      if (!e) return null;
1603      return {
1604        id: e.id,
1605        app: e.app,
1606        cmd: e.cmd,
1607        cmdText: e.cmdText,
1608        label: e.label,
1609        mutating: e.mutating,
1610        source: e.source,
1611        createdAt: e.createdAt,
1612        capability: e.capability,
1613        level: e.level,
1614        reason: e.reason,
1615        escalated: e.escalated,
1616        argvPreview: e.argvPreview,
1617        argvDigest: e.argvDigest,
1618        origin: e.origin,
1619        expiresAt: e.expiresAt,
1620        token: e.token,
1621      };
1622    }
1623  
1624    function currentPending() {
1625      if (lastPendingId && pendings.has(lastPendingId)) return pendings.get(lastPendingId);
1626      return pendings.size ? pendings.values().next().value : null;
1627    }
1628  
1629    function dropPending(id) {
1630      pendings.delete(id);
1631      if (lastPendingId === id) lastPendingId = pendings.size ? [...pendings.keys()].at(-1) : null;
1632    }
1633  
1634    /** 过期条目自动作废：不执行命令，回终态 EXPIRED，并推事件让 UI 撤卡。 */
1635    function expireDue() {
1636      const t = now();
1637      for (const [id, e] of [...pendings]) {
1638        if (!e.expiresAt || t < e.expiresAt) continue;
1639        dropPending(id);
1640        settle(id, {
1641          ok: false,
1642          id,
1643          app: e.app,
1644          cmd: e.cmd,
1645          code: "EXPIRED",
1646          msg: "确认已超时，命令未执行",
1647        });
1648        emit({
1649          type: "cli-confirm",
1650          phase: "expired",
1651          id,
1652          ok: false,
1653          app: e.app,
1654          cmd: e.cmd,
1655          origin: e.origin,
1656        });
1657        auditLog("expired", {
1658          id,
1659          app: e.app,
1660          cmd: e.cmd,
1661          source: e.source,
1662          origin: e.origin,
1663          level: e.level,
1664        });
1665      }
1666    }
1667  
1668    /** 错 id / 错 token 单独留痕；短时高频时广播一次 suspicious 供 UI 提示。 */
1669    function recordMismatch(fields) {
1670      auditLog("confirm-mismatch", fields);
1671      const t = now();
1672      mismatchTimes.push(t);
1673      while (mismatchTimes.length && t - mismatchTimes[0] > MISMATCH_WINDOW) mismatchTimes.shift();
1674      if (mismatchTimes.length >= MISMATCH_BURST && t - lastBurstAt > MISMATCH_WINDOW) {
1675        lastBurstAt = t;
1676        auditLog("confirm-mismatch-burst", { count: mismatchTimes.length });
1677        emit({
1678          type: "cli-confirm",
1679          phase: "suspicious",
1680          count: mismatchTimes.length,
1681          origin: String(fields?.origin || ""),
1682        });
1683      }
1684    }
1685  
1686    function state() {
1687      expireDue();
1688      const current = currentPending();
1689      return {
1690        pending: pendingView(current),
1691        pendings: [...pendings.values()].map(pendingView),
1692        pendingCount: pendings.size,
1693        halted,
1694        sessionGrants: sessionGrants.size,
1695        auditCount: audit.length,
1696        recent: results.size ? [...results.keys()].slice(-5) : [],
1697      };
1698    }
1699  
1700    function settle(id, result) {
1701      if (results.has(id)) return; // 先到者为准，避免拒绝与正常完成互相覆盖
1702      results.set(id, result);
1703      const list = waiters.get(id) || [];
1704      waiters.delete(id);
1705      for (const w of list) {
1706        clearTimeout(w.timer);
1707        w.resolve(result);
1708      }
1709      if (results.size > AUDIT_MAX * 2) results.delete(results.keys().next().value);
1710    }
1711  
1712    async function execute(entry) {
1713      const id = entry.id;
1714      try {
1715        const r = await run({ ...(entry.task || entry), turnId: entry.turnId });
1716        const out = {
1717          ok: r?.ok !== false,
1718          id,
1719          app: entry.app,
1720          cmd: entry.cmd,
1721          text: typeof r?.text === "string" ? r.text.slice(0, 4000) : undefined,
1722          code: r?.code,
1723          msg: r?.msg,
1724        };
1725        settle(id, out);
1726        emit({ type: "cli-confirm", phase: "done", id, ok: out.ok, app: entry.app, cmd: entry.cmd });
1727        auditLog("done", { id, app: entry.app, cmd: entry.cmd, ok: out.ok, source: entry.source });
1728        return out;
1729      } catch (e) {
1730        const out = {
1731          ok: false,
1732          id,
1733          app: entry.app,
1734          cmd: entry.cmd,
1735          code: e?.code || "EXEC_FAILED",
1736          msg: String(e?.message || e).slice(0, 200),
1737        };
1738        settle(id, out);
1739        emit({ type: "cli-confirm", phase: "done", id, ok: false, app: entry.app, cmd: entry.cmd });
1740        auditLog("failed", {
1741          id,
1742          app: entry.app,
1743          cmd: entry.cmd,
1744          error: out.msg,
1745          source: entry.source,
1746        });
1747        return out;
1748      }
1749    }
1750  
1751    /**
1752     * 提交一条命令。只读的直接执行并返回终态；mutating 的入 pending 立即返回。
1753     */
1754    function submit(task) {
1755      expireDue();
1756      if (halted) return { ok: false, code: "HALTED", msg: "命令执行已急停，需用户在面板恢复" };
1757      // P5 回滚：外部来源被总闸关掉时，即使来源层缓存了旧命令也在这里二次拒绝。
1758      const source = String(task?.source || "local");
1759      if (!allowed(source, task?.capability))
1760        return {
1761          ok: false,
1762          code: "SOURCE_DISABLED",
1763          msg: "该来源已被安全回滚停用，请先在设置页恢复",
1764        };
1765      // execTask：P2 插件命令的「显示 app/cmd」与「runner 实际 target」不同，
1766      // 显式分离；未传时沿用整包（既有本机命令行为不变）。
1767      const execTask = task?.execTask || task;
1768      const entry = {
1769        id: "c" + ++seq,
1770        app: String(task?.app || ""),
1771        cmd: String(task?.cmd || ""),
1772        cmdText: String(task?.cmdText || ""),
1773        label: String(task?.label || task?.cmd || ""),
1774        mutating: !!task?.mutating,
1775        source: String(task?.source || "local"),
1776        task: execTask,
1777        createdAt: now(),
1778        capability: String(task?.capability || ""),
1779        level: String(task?.level || ""),
1780        reason: String(task?.reason || ""),
1781        escalated: !!task?.escalated,
1782        argvPreview: previewArgv(task?.argv),
1783        argvDigest: digestArgv(task?.argv),
1784        origin: String(task?.origin || "ui").slice(0, 40),
1785        // S10b：生成轮次（不是确认时刻）决定文件产物归属，延后确认仍能回退到原对话轮次
1786        turnId: String(task?.turnId || "").slice(0, 80),
1787        expiresAt: expiresMs > 0 ? now() + expiresMs : 0,
1788        token: requireToken ? randomBytes(6).toString("hex") : null,
1789      };
1790      if (!entry.mutating) return execute(entry);
1791      // 本次会话授权只对完全相同的命令签名生效；升级过的命令不享受免确认。
1792      if (!entry.escalated && sessionGrants.has(grantKey(entry))) {
1793        auditLog("session-grant-used", {
1794          id: entry.id,
1795          app: entry.app,
1796          cmd: entry.cmd,
1797          source: entry.source,
1798          level: entry.level,
1799          argvDigest: entry.argvDigest,
1800          scope: "session",
1801        });
1802        return execute(entry);
1803      }
1804      if (multiQueue) {
1805        // 先判同通道重复，给调用方更准确的错误；再判总量上限。
1806        for (const [id, e] of pendings) {
1807          if (e.origin === entry.origin)
1808            return {
1809              ok: false,
1810              code: "PENDING_EXISTS",
1811              msg: "该通道已有待确认命令，请先确认或拒绝",
1812              pendingId: id,
1813            };
1814        }
1815        if (pendings.size >= maxPending)
1816          return {
1817            ok: false,
1818            code: "PENDING_LIMIT",
1819            msg: "待确认命令已达上限（" + maxPending + "），请先处理已有命令",
1820          };
1821      } else if (pendings.size) {
1822        const first = pendings.values().next().value;
1823        return {
1824          ok: false,
1825          code: "PENDING_EXISTS",
1826          msg: "已有待确认命令，请先确认或拒绝",
1827          pendingId: first.id,
1828        };
1829      }
1830      pendings.set(entry.id, entry);
1831      lastPendingId = entry.id;
1832      auditLog("pending", {
1833        id: entry.id,
1834        app: entry.app,
1835        cmd: entry.cmd,
1836        source: entry.source,
1837        origin: entry.origin,
1838        expiresAt: entry.expiresAt,
1839      });
1840      emit({
1841        type: "cli-confirm",
1842        phase: "pending",
1843        id: entry.id,
1844        app: entry.app,
1845        cmd: entry.cmd,
1846        cmdText: entry.cmdText,
1847        label: entry.label,
1848        mutating: entry.mutating,
1849        source: entry.source,
1850        capability: entry.capability,
1851        level: entry.level,
1852        reason: entry.reason,
1853        escalated: entry.escalated,
1854        argvPreview: entry.argvPreview,
1855        argvDigest: entry.argvDigest,
1856        origin: entry.origin,
1857        expiresAt: entry.expiresAt,
1858        token: entry.token,
1859      });
1860      logger("[cli-gate] 写操作已入待确认：" + entry.cmdText);
1861      return {
1862        ok: true,
1863        pending: true,
1864        id: entry.id,
1865        state: "pending",
1866        note:
1867          "写操作需用户在面板确认；模型不能自行确认。确认后用 cli_result(id=" +
1868          entry.id +
1869          ") 读取终态。",
1870      };
1871    }
1872  
1873    /** 用户确认：approve 严格 true、id 与 token 匹配。返回 Promise<终态>。 */
1874    function confirm({ id, approve, scope, token, origin } = {}) {
1875      expireDue();
1876      const key = String(id || "");
1877      const entry = pendings.get(key);
1878      const mismatchFields = { id: key, origin: String(origin || "") };
1879      if (!entry) {
1880        const cur = currentPending();
1881        if (strictMismatch) {
1882          recordMismatch({ ...mismatchFields, reason: "UNKNOWN_ID" });
1883          return {
1884            ok: false,
1885            code: "CONFIRM_MISMATCH",
1886            error: "确认目标不匹配，请核对当前待确认命令",
1887          };
1888        }
1889        if (!cur) return { ok: false, error: "当前没有待确认的命令" };
1890        // 旧语义：错 id 丢弃当前唯一待确认项。
1891        const ref = { id: cur.id, app: cur.app, cmd: cur.cmd };
1892        dropPending(cur.id);
1893        settle(ref.id, {
1894          ok: false,
1895          id: ref.id,
1896          app: ref.app,
1897          cmd: ref.cmd,
1898          code: "DENIED",
1899          msg: "确认被拒绝或目标不匹配，命令已丢弃",
1900        });
1901        auditLog("confirm-denied", ref);
1902        emit({
1903          type: "cli-confirm",
1904          phase: "done",
1905          id: ref.id,
1906          ok: false,
1907          app: ref.app,
1908          cmd: ref.cmd,
1909        });
1910        return { ok: false, error: "确认被拒绝或目标不匹配，命令已丢弃" };
1911      }
1912      const tokenOk = !requireToken || !entry.token || token === entry.token;
1913      if (approve !== true || !tokenOk) {
1914        const reason = approve !== true ? "NOT_APPROVED" : "BAD_TOKEN";
1915        if (strictMismatch) {
1916          recordMismatch({ ...mismatchFields, reason });
1917          return {
1918            ok: false,
1919            code: "CONFIRM_MISMATCH",
1920            error: "确认被拒绝或凭据不匹配，命令保持待确认",
1921          };
1922        }
1923        dropPending(entry.id);
1924        settle(entry.id, {
1925          ok: false,
1926          id: entry.id,
1927          app: entry.app,
1928          cmd: entry.cmd,
1929          code: "DENIED",
1930          msg: "确认被拒绝或目标不匹配，命令已丢弃",
1931        });
1932        auditLog("confirm-denied", { id: entry.id, app: entry.app, cmd: entry.cmd });
1933        emit({
1934          type: "cli-confirm",
1935          phase: "done",
1936          id: entry.id,
1937          ok: false,
1938          app: entry.app,
1939          cmd: entry.cmd,
1940        });
1941        return { ok: false, error: "确认被拒绝或目标不匹配，命令已丢弃" };
1942      }
1943      dropPending(entry.id);
1944      const grantScope = scope === "session" ? "session" : "once";
1945      if (grantScope === "session" && !entry.escalated) sessionGrants.add(grantKey(entry));
1946      auditLog("confirm-approved", {
1947        id: entry.id,
1948        app: entry.app,
1949        cmd: entry.cmd,
1950        source: entry.source,
1951        level: entry.level,
1952        argvDigest: entry.argvDigest,
1953        scope: grantScope,
1954        origin: entry.origin,
1955      });
1956      emit({
1957        type: "cli-confirm",
1958        phase: "running",
1959        id: entry.id,
1960        app: entry.app,
1961        cmd: entry.cmd,
1962        origin: entry.origin,
1963      });
1964      return execute(entry);
1965    }
1966  
1967    /** 用户拒绝。多队列下按 id 精确拒绝，不误伤其他通道的待确认项。 */
1968    function reject({ id, reason } = {}) {
1969      expireDue();
1970      const entry = pendings.get(String(id || ""));
1971      if (!entry) {
1972        if (strictMismatch) recordMismatch({ id: String(id || ""), reason: "UNKNOWN_REJECT" });
1973        return { ok: false, error: "当前没有待确认的命令" };
1974      }
1975      const ref = { id: entry.id, app: entry.app, cmd: entry.cmd };
1976      dropPending(entry.id);
1977      settle(ref.id, {
1978        ok: false,
1979        id: ref.id,
1980        app: ref.app,
1981        cmd: ref.cmd,
1982        code: "REJECTED",
1983        msg: String(reason || "用户拒绝").slice(0, 120),
1984      });
1985      auditLog("rejected", {
1986        ...ref,
1987        reason: String(reason || "").slice(0, 120),
1988        origin: entry.origin,
1989      });
1990      emit({
1991        type: "cli-confirm",
1992        phase: "done",
1993        id: ref.id,
1994        ok: false,
1995        app: ref.app,
1996        cmd: ref.cmd,
1997        origin: entry.origin,
1998      });
1999      return { ok: true, rejected: true, ...ref };
2000    }
2001  
2002    /** 急停：丢弃待确认项，之后所有提交都拒绝；只有用户能 resume。 */
2003    function halt(reason = "UI 急停") {
2004      halted = true;
2005      // 急停即撤销所有「本次会话」免确认授权，恢复后需要重新逐条确认。
2006      sessionGrants.clear();
2007      for (const [id, e] of [...pendings]) {
2008        dropPending(id);
2009        settle(id, {
2010          ok: false,
2011          id,
2012          app: e.app,
2013          cmd: e.cmd,
2014          code: "HALTED",
2015          msg: "已急停，待确认命令丢弃",
2016        });
2017      }
2018      auditLog("halt", { reason: String(reason).slice(0, 120) });
2019      emit({ type: "cli-confirm", phase: "halt", halted: true });
2020      return state();
2021    }
2022  
2023    function resume() {
2024      halted = false;
2025      auditLog("resume", {});
2026      emit({ type: "cli-confirm", phase: "resume", halted: false });
2027      return state();
2028    }
2029  
2030    /** 读取终态：pending/running 立即返回 state，不阻塞工具调用 */
2031    function result(id) {
2032      expireDue();
2033      const key = String(id || "");
2034      if (results.has(key)) return { ok: results.get(key).ok !== false, ...results.get(key) };
2035      const e = pendings.get(key);
2036      if (e)
2037        return {
2038          ok: true,
2039          id: key,
2040          state: "pending",
2041          origin: e.origin,
2042          expiresAt: e.expiresAt,
2043          msg: e.expiresAt
2044            ? "命令待用户确认（限时 " + Math.round((e.expiresAt - now()) / 1000) + " 秒）"
2045            : "命令待用户确认",
2046        };
2047      return { ok: false, code: "UNKNOWN_RESULT", msg: "没有这个命令 id：" + key };
2048    }
2049  
2050    return {
2051      submit,
2052      confirm,
2053      reject,
2054      halt,
2055      resume,
2056      result,
2057      state,
2058      isHalted: () => halted,
2059      expireDue,
2060      audit: () => audit.slice(),
2061    };
2062  }
2063  /**
2064   * CLI-Anything · 安全加固（P5 总闸/审计/分级 + P4 审计链/统计/导出）
2065   *
2066   * 四个能力，全部本机、绝不外发：
2067   *   1. 回滚开关：plugins / mcpClient 两个总闸，默认开。任一关掉后，对应来源
2068   *      在 sources 层不可见、不可执行（优先级高于单个插件/连接的 enabled）；
2069   *      `rollback()` 一键全关，回到「只有 browser + 本机软件」的纯本地态。
2070   *   2. 审计复核：gate 的每条事件同步落盘到 userData/cli-audit.jsonl（append-only），
2071   *      只记时间/事件/app/cmd/source/结果等归因字段，不记命令正文与返回值，
2072   *      可在设置页按时间倒序复核；本地文件写入失败不影响命令执行。
2073   *   3. 权限分级：外部来源永远是写操作（plugin 依清单声明，mcp 强制 mutating），
2074   *      用户只能「降级」（关来源/拒绝/急停），模型与外部 server 不能提权。
2075   *   4. 审计完整性（P4）：每条记录带 seq + prevHash + hash 链式摘要，另有独立
2076   *      head 指针防尾部截断；verify 可检出字段篡改、中间删除与尾部截断；
2077   *      stats 聚合异常，export 由用户显式导出 JSONL 供评审取证。仍不记正文。
2078   *
2079   * 设计约束：纯模块，fs / 时间由参数注入，可被 Node 直接自检，不 import electron。
2080   * 旧版审计文件（无链字段）可读、可统计、可导出，verify 标为 legacy 而不误报。
2081   */
2082  
2083  import { createHash, randomBytes } from "node:crypto";
2084  import {
2085    readFileSync,
2086    writeFileSync,
2087    existsSync,
2088    mkdirSync,
2089    appendFileSync,
2090    statSync,
2091    openSync,
2092    readSync,
2093    closeSync,
2094  } from "node:fs";
2095  import { dirname } from "node:path";
2096  import { classifyCapability, rankCapability, capabilityLabel } from "./capabilities.mjs";
2097  
2098  const KINDS = Object.freeze({ PLUGINS: "plugins", MCP: "mcpClient" });
2099  const AUDIT_FIELDS = [
2100    "at",
2101    "event",
2102    "id",
2103    "app",
2104    "cmd",
2105    "code",
2106    "ok",
2107    "source",
2108    "phase",
2109    "level",
2110    "capability",
2111    "declared",
2112    "reason",
2113    "scope",
2114    "argvDigest",
2115    "origin",
2116    "expiresAt",
2117    // P4 链元数据：只存摘要，不存命令正文
2118    "seq",
2119    "prevHash",
2120    "hash",
2121  ];
2122  const CHAIN_META = new Set(["seq", "prevHash", "hash"]);
2123  const GENESIS = "0000000000000000";
2124  const HASH_LEN = 16;
2125  const MAX_LIST = 200;
2126  const MAX_FILE_BYTES = 2 * 1024 * 1024; // 审计文件软上限：超限后只保留最近一半
2127  const TAIL_MIN = 32 * 1024;
2128  
2129  // P5 精细回滚：按能力上限收窄，而不是一律关掉整个来源。
2130  const ROLLBACK_SCOPES = Object.freeze({
2131    ALL: "all",
2132    NO_USER_WRITE: "no-user-write",
2133    READ_ONLY: "read-only",
2134  });
2135  const CEILING_FOR_SCOPE = Object.freeze({
2136    [ROLLBACK_SCOPES.ALL]: null,
2137    [ROLLBACK_SCOPES.NO_USER_WRITE]: "write-sandbox",
2138    [ROLLBACK_SCOPES.READ_ONLY]: "read",
2139  });
2140  const RESTORE_TTL_MS = 5 * 60 * 1000;
2141  
2142  function normalizeScope(scope) {
2143    const s = String(scope || ROLLBACK_SCOPES.ALL).toLowerCase();
2144    return Object.prototype.hasOwnProperty.call(CEILING_FOR_SCOPE, s) ? s : ROLLBACK_SCOPES.ALL;
2145  }
2146  const TAIL_PER_ENTRY = 640;
2147  
2148  const DEFAULT_FS = {
2149    readFileSync,
2150    writeFileSync,
2151    existsSync,
2152    mkdirSync,
2153    appendFileSync,
2154    statSync,
2155    openSync,
2156    readSync,
2157    closeSync,
2158  };
2159  
2160  function clampText(s, n) {
2161    return String(s ?? "")
2162      .slice(0, n)
2163      .replace(/[\r\n]+/g, " ");
2164  }
2165  
2166  /** 链摘要：固定字段顺序 + 前序摘要，避免 JSON 键序造成验证分歧。 */
2167  function chainHash(prevHash, line) {
2168    const canonical = AUDIT_FIELDS.filter((k) => k !== "hash" && line[k] !== undefined)
2169      .map((k) => k + "=" + JSON.stringify(line[k]))
2170      .join("|");
2171    return createHash("sha256")
2172      .update(String(prevHash || GENESIS))
2173      .update("|")
2174      .update(canonical)
2175      .digest("hex")
2176      .slice(0, HASH_LEN);
2177  }
2178  
2179  function pickAuditFields(o, includeMeta = true) {
2180    const clean = {};
2181    for (const key of AUDIT_FIELDS) {
2182      if (!includeMeta && CHAIN_META.has(key)) continue;
2183      if (o && o[key] !== undefined) clean[key] = o[key];
2184    }
2185    return clean;
2186  }
2187  
2188  /**
2189   * @param {object} deps
2190   * @param {string} deps.file       开关配置路径（userData/cli-security.json）
2191   * @param {string} deps.auditFile  审计日志路径（userData/cli-audit.jsonl）
2192   * @param {string} [deps.headFile] 链尾指针路径（默认 auditFile + '.head'）
2193   * @param {Function} [deps.log]
2194   */
2195  export function createSecurity({
2196    file,
2197    auditFile,
2198    headFile = auditFile ? auditFile + ".head" : null,
2199    log,
2200    now = () => Date.now(),
2201    fs = DEFAULT_FS,
2202  } = {}) {
2203    if (!file || !auditFile) throw new Error("security 需要 file 与 auditFile");
2204    const logger = typeof log === "function" ? log : () => {};
2205  
2206    // 默认两个来源都开；只有用户显式关才变 false。读取失败保持默认开（不因磁盘
2207    // 抖动把用户的扩展能力全锁死），但写失败会如实返回，不假装成功。
2208    let flags = {
2209      plugins: true,
2210      mcpClient: true,
2211      rollbackAt: 0,
2212      capabilityCeiling: null, // read / write-sandbox / null（不限制）
2213      rollbackScope: "",
2214    };
2215  
2216    // 链状态：由 head 指针恢复；head 缺失时从审计文件尾部推断（兼容旧版）。
2217    let chain = { seq: 0, hash: GENESIS, lines: 0 };
2218    // P5 恢复二次确认：一次性凭据只在内存，重启即失效，不落盘。
2219    let restoreChallenge = null;
2220  
2221    function ensureDir(path) {
2222      try {
2223        const dir = dirname(path);
2224        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
2225        return true;
2226      } catch (e) {
2227        logger("[cli-security] 建目录失败：" + String(e?.message || e));
2228        return false;
2229      }
2230    }
2231  
2232    function load() {
2233      try {
2234        if (!fs.existsSync(file)) return { ok: true, ...flags };
2235        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
2236        const ceiling = raw?.capabilityCeiling;
2237        flags = {
2238          plugins: raw?.plugins !== false,
2239          mcpClient: raw?.mcpClient !== false,
2240          rollbackAt: Number(raw?.rollbackAt) || 0,
2241          capabilityCeiling: ceiling === "read" || ceiling === "write-sandbox" ? ceiling : null,
2242          rollbackScope: raw?.rollbackScope ? normalizeScope(raw.rollbackScope) : "",
2243        };
2244      } catch (e) {
2245        logger("[cli-security] 读取开关失败，按默认开启处理：" + String(e?.message || e));
2246      }
2247      return { ok: true, ...flags };
2248    }
2249  
2250    function persist() {
2251      try {
2252        if (!ensureDir(file)) return { ok: false, code: "WRITE_FAILED", msg: "无法创建配置目录" };
2253        fs.writeFileSync(file, JSON.stringify({ version: 1, ...flags }, null, 2) + "\n", "utf8");
2254        return { ok: true };
2255      } catch (e) {
2256        return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
2257      }
2258    }
2259  
2260    function readHead() {
2261      if (!headFile) return null;
2262      try {
2263        if (!fs.existsSync(headFile)) return null;
2264        const raw = JSON.parse(fs.readFileSync(headFile, "utf8"));
2265        const seq = Number(raw?.seq);
2266        if (!Number.isFinite(seq) || seq < 0 || typeof raw?.hash !== "string") return null;
2267        return { seq, hash: raw.hash.slice(0, HASH_LEN), lines: Number(raw?.lines) || 0 };
2268      } catch {
2269        return null;
2270      }
2271    }
2272  
2273    function writeHead() {
2274      if (!headFile) return;
2275      try {
2276        if (!ensureDir(headFile)) return;
2277        fs.writeFileSync(
2278          headFile,
2279          JSON.stringify({ version: 1, ...chain, at: now() }) + "\n",
2280          "utf8",
2281        );
2282      } catch (e) {
2283        logger("[cli-security] 链尾指针写入失败：" + String(e?.message || e));
2284      }
2285    }
2286  
2287    /** 从审计文件尾部恢复链状态，供旧版审计文件或 head 丢失时使用。 */
2288    function recoverChain() {
2289      chain = { seq: 0, hash: GENESIS, lines: 0 };
2290      const head = readHead();
2291      if (head) {
2292        chain = head;
2293        return;
2294      }
2295      const parsed = parseAll();
2296      chain.lines = parsed.lines.length;
2297      for (const o of parsed.lines) {
2298        if (o._broken || !o.hash || !Number.isFinite(Number(o.seq))) continue;
2299        chain.seq = Number(o.seq);
2300        chain.hash = String(o.hash);
2301      }
2302    }
2303  
2304    /** sources.executor 在解析到 plugin / mcp 时调用；browser/local 恒 true */
2305    function isAllowed(kind, capability = null) {
2306      const k = String(kind || "").toLowerCase();
2307      let sourceOk = true;
2308      if (k === "plugin" || k === "plugins") sourceOk = flags.plugins !== false;
2309      else if (k === "mcp" || k === "mcpclient") sourceOk = flags.mcpClient !== false;
2310      // S5-4：学术外发属外部来源，跟随统一回滚总闸（plugins 或 mcp 任一关闭即拒绝）。
2311      else if (k === "scholar") sourceOk = flags.plugins !== false && flags.mcpClient !== false;
2312      if (!sourceOk) return false;
2313      // P5 精细回滚：能力上限对所有来源生效（含 browser/local），不传 capability
2314      // 时只做来源判定，旧调用语义不变。
2315      const ceiling = flags.capabilityCeiling;
2316      if (!ceiling || !capability) return true;
2317      return rankCapability(capability) <= rankCapability(ceiling);
2318    }
2319  
2320    /**
2321     * 权限分级（P2）：实际能力可注入，声明低于实际时升级并留痕；用户只能降级。
2322     * 旧签名 mustConfirm(source, declaredMutating) 保持不变。
2323     */
2324    function mustConfirm(source, declaredMutating = false, capability = null) {
2325      // 旧双参签名：未提供实际能力时保持原有布尔语义（mcp 强制、插件依声明）。
2326      if (capability === null || capability === undefined || capability === "") {
2327        const k = String(source || "").toLowerCase();
2328        if (k === "mcp" || k === "mcpclient") return true;
2329        return !!declaredMutating;
2330      }
2331      return classifyCapability(source, capability, declaredMutating).mustConfirm;
2332    }
2333  
2334    /** 返回完整分级结论；escalated 时写一条本地审计（不记正文）。 */
2335    function classify(source, capability = null, declaredMutating = false, fields = {}) {
2336      const info = classifyCapability(source, capability, declaredMutating);
2337      if (info.escalated) {
2338        record("capability-escalation", {
2339          id: fields.id,
2340          app: fields.app,
2341          cmd: fields.cmd,
2342          source,
2343          level: info.level,
2344          capability: info.capability,
2345          declared: info.declared,
2346          reason: info.reason,
2347        });
2348      }
2349      return info;
2350    }
2351  
2352    function setFlag(kind, enabled) {
2353      const k = String(kind || "").toLowerCase();
2354      const field =
2355        k === "plugin" || k === "plugins"
2356          ? "plugins"
2357          : k === "mcp" || k === "mcpclient"
2358            ? "mcpClient"
2359            : null;
2360      if (!field) return { ok: false, code: "BAD_KIND", msg: "未知来源：" + kind };
2361      const next = enabled === true;
2362      if (flags[field] === next) return { ok: true, state: state(), unchanged: true };
2363      const prev = flags[field];
2364      flags[field] = next;
2365      if (next && !flags.rollbackAt) flags.rollbackAt = 0;
2366      const w = persist();
2367      if (!w.ok) {
2368        flags[field] = prev;
2369        return w;
2370      }
2371      record("security-flag", { source: field, ok: next });
2372      return { ok: true, state: state() };
2373    }
2374  
2375    /**
2376     * 回滚：默认全量（旧行为），也可只按能力收窄——保留来源只读能力，
2377     * 仅拒绝超过上限的命令。所有命令都会在 gate 的 isAllowed(kind, capability) 二次判定。
2378     */
2379    function rollback(scope = ROLLBACK_SCOPES.ALL) {
2380      const s = normalizeScope(scope);
2381      const prev = { ...flags };
2382      if (s === ROLLBACK_SCOPES.ALL) {
2383        flags.plugins = false;
2384        flags.mcpClient = false;
2385      }
2386      flags.capabilityCeiling = CEILING_FOR_SCOPE[s];
2387      flags.rollbackScope = s;
2388      flags.rollbackAt = now();
2389      const w = persist();
2390      if (!w.ok) {
2391        flags = prev;
2392        return w;
2393      }
2394      restoreChallenge = null;
2395      record("rollback", { ok: false, reason: s });
2396      return {
2397        ok: true,
2398        state: state(),
2399        scope: s,
2400        note:
2401          s === ROLLBACK_SCOPES.ALL
2402            ? "已回滚到纯本地态：插件与外部 MCP 全部停用，浏览器命令不受影响。"
2403            : "已限制到「" +
2404              capabilityLabel(CEILING_FOR_SCOPE[s]) +
2405              "及以下」：更高的命令一律拒绝，来源开关保持不变。",
2406      };
2407    }
2408  
2409    /** 恢复第一步：生成一次性确认凭据（只存内存、带 5 分钟时效）。 */
2410    function restoreRequest(scope = ROLLBACK_SCOPES.ALL) {
2411      const s = normalizeScope(scope);
2412      const at = now();
2413      const token = randomBytes(12).toString("hex");
2414      restoreChallenge = { token, scope: s, at, expiresAt: at + RESTORE_TTL_MS };
2415      return {
2416        ok: true,
2417        requiresConfirm: true,
2418        token,
2419        scope: s,
2420        expiresAt: restoreChallenge.expiresAt,
2421        label: "确认恢复" + (s === ROLLBACK_SCOPES.ALL ? "外部来源" : "被限制的能力"),
2422        note:
2423          s === ROLLBACK_SCOPES.ALL
2424            ? "将重新打开插件与外部 MCP 来源开关；单个插件/连接仍需各自启用。"
2425            : "将解除当前能力上限，恢复更高等级命令的执行；外部来源仍按各自开关与确认闸约束。",
2426      };
2427    }
2428  
2429    /**
2430     * 恢复第二步：必须显式 confirm === true + 一次性 token 匹配 + 未过期。
2431     * 无参数调用保留模块内部旧语义（Node 自检 / 迁移），IPC 入口一律传对象，无法绕过确认。
2432     */
2433    function restore(opts = null) {
2434      let scope = ROLLBACK_SCOPES.ALL;
2435      if (opts && typeof opts === "object") {
2436        if (opts.confirm !== true)
2437          return {
2438            ok: false,
2439            code: "RESTORE_CONFIRM_REQUIRED",
2440            msg: "恢复需要显式二次确认",
2441          };
2442        const ch = restoreChallenge;
2443        if (!ch || opts.token !== ch.token)
2444          return {
2445            ok: false,
2446            code: "RESTORE_TOKEN_INVALID",
2447            msg: "确认凭据无效或已使用，请重新请求",
2448          };
2449        if (now() > ch.expiresAt) {
2450          restoreChallenge = null;
2451          return { ok: false, code: "RESTORE_EXPIRED", msg: "确认已过期，请重新请求" };
2452        }
2453        if (opts.scope && normalizeScope(opts.scope) !== ch.scope)
2454          return { ok: false, code: "RESTORE_SCOPE_MISMATCH", msg: "恢复范围不匹配" };
2455        scope = ch.scope;
2456      }
2457      const prev = { ...flags };
2458      flags.plugins = true;
2459      flags.mcpClient = true;
2460      flags.capabilityCeiling = null;
2461      flags.rollbackScope = "";
2462      flags.rollbackAt = 0;
2463      const w = persist();
2464      if (!w.ok) {
2465        flags = prev;
2466        return w;
2467      }
2468      restoreChallenge = null;
2469      record("restore", { ok: true, reason: scope });
2470      return {
2471        ok: true,
2472        state: state(),
2473        scope,
2474        note: "已恢复：插件与外部 MCP 来源开启，能力上限解除；单个插件/连接仍需各自启用。",
2475      };
2476    }
2477  
2478    function state() {
2479      return {
2480        plugins: flags.plugins !== false,
2481        mcpClient: flags.mcpClient !== false,
2482        rolledBack: flags.plugins === false && flags.mcpClient === false,
2483        rollbackAt: Number(flags.rollbackAt) || 0,
2484        auditCount: countAudit(),
2485        capabilityCeiling: flags.capabilityCeiling,
2486        capabilityLabel: flags.capabilityCeiling
2487          ? capabilityLabel(flags.capabilityCeiling) + "及以下"
2488          : "",
2489        restricted: !!flags.capabilityCeiling,
2490        rollbackScope: flags.rollbackScope || null,
2491      };
2492    }
2493  
2494    // ---- 审计落盘、链式完整性与复核 ----
2495  
2496    function record(event, fields = {}) {
2497      const line = { at: now(), event };
2498      for (const key of AUDIT_FIELDS) {
2499        if (key === "at" || key === "event" || CHAIN_META.has(key)) continue;
2500        const v = fields[key];
2501        if (v === undefined || v === null) continue;
2502        line[key] = typeof v === "string" ? clampText(v, 120) : v;
2503      }
2504      chain.seq += 1;
2505      line.seq = chain.seq;
2506      line.prevHash = chain.hash;
2507      line.hash = chainHash(line.prevHash, line);
2508      try {
2509        if (!ensureDir(auditFile)) return false;
2510        appendFileSync(auditFile, JSON.stringify(line) + "\n", "utf8");
2511        chain.hash = line.hash;
2512        chain.lines += 1;
2513        writeHead();
2514        return true;
2515      } catch (e) {
2516        chain.seq -= 1; // 写失败不留空洞，避免 verify 误报跳号
2517        logger("[cli-security] 审计写入失败：" + String(e?.message || e));
2518        return false;
2519      }
2520    }
2521  
2522    function countAudit() {
2523      const head = readHead();
2524      if (head && head.lines > 0) return head.lines;
2525      try {
2526        if (!fs.existsSync(auditFile)) return 0;
2527        const text = fs.readFileSync(auditFile, "utf8");
2528        let n = 0;
2529        for (const line of text.split("\n")) if (line.trim()) n += 1;
2530        return n;
2531      } catch {
2532        return 0;
2533      }
2534    }
2535  
2536    /** 全量解析（verify / stats / export / trim 用），坏行保留行号供定位。 */
2537    function parseAll() {
2538      let text = "";
2539      try {
2540        if (!fs.existsSync(auditFile)) return { lines: [], text };
2541        text = fs.readFileSync(auditFile, "utf8");
2542      } catch (e) {
2543        return { lines: [], text, error: String(e?.message || e) };
2544      }
2545      const lines = [];
2546      text.split("\n").forEach((raw, idx) => {
2547        if (!raw.trim()) return;
2548        try {
2549          lines.push({ ...JSON.parse(raw), _line: idx + 1 });
2550        } catch {
2551          lines.push({ _line: idx + 1, _broken: true });
2552        }
2553      });
2554      return { lines, text };
2555    }
2556  
2557    /** 尾读：只读文件末尾窗口，避免大文件全量 IO；无底层 fs 时退化为全读。 */
2558    function tailText(limit) {
2559      try {
2560        if (!fs.existsSync(auditFile)) return "";
2561        const window = Math.min(MAX_FILE_BYTES, Math.max(TAIL_MIN, limit * TAIL_PER_ENTRY));
2562        if (
2563          typeof fs.statSync !== "function" ||
2564          typeof fs.openSync !== "function" ||
2565          typeof fs.readSync !== "function" ||
2566          typeof fs.closeSync !== "function"
2567        ) {
2568          return fs.readFileSync(auditFile, "utf8");
2569        }
2570        const size = Number(fs.statSync(auditFile).size) || 0;
2571        const start = Math.max(0, size - window);
2572        if (start === 0) return fs.readFileSync(auditFile, "utf8");
2573        const fd = fs.openSync(auditFile, "r");
2574        let buf;
2575        try {
2576          buf = Buffer.alloc(size - start);
2577          const got = fs.readSync(fd, buf, 0, buf.length, start);
2578          buf = buf.subarray(0, got);
2579        } finally {
2580          fs.closeSync(fd);
2581        }
2582        let text = buf.toString("utf8");
2583        const cut = text.indexOf("\n"); // 起点可能落在多行 UTF-8 中间，丢掉残行
2584        return cut === -1 ? "" : text.slice(cut + 1);
2585      } catch (e) {
2586        logger("[cli-security] 审计尾读失败：" + String(e?.message || e));
2587        return "";
2588      }
2589    }
2590  
2591    /** 审计复核：时间倒序，只返回归因字段；正文不在此文件里。 */
2592    function auditList(limit = 50) {
2593      const n = Math.min(MAX_LIST, Math.max(1, Number(limit) || 50));
2594      try {
2595        const text = tailText(n);
2596        const entries = [];
2597        for (const line of text.split("\n")) {
2598          if (!line.trim()) continue;
2599          try {
2600            entries.push(pickAuditFields(JSON.parse(line)));
2601          } catch {
2602            /* 半行/损坏行跳过，不影响其余审计 */
2603          }
2604        }
2605        const head = readHead();
2606        const total = Math.max(head?.lines || 0, entries.length);
2607        return { ok: true, entries: entries.reverse().slice(0, n), total };
2608      } catch (e) {
2609        return {
2610          ok: false,
2611          code: "READ_FAILED",
2612          msg: String(e?.message || e).slice(0, 200),
2613          entries: [],
2614        };
2615      }
2616    }
2617  
2618    /**
2619     * 链式完整性校验：字段篡改 → HASH_MISMATCH；中间删除 → SEQ_GAP / CHAIN_BREAK；
2620     * 尾部截断 → TAIL_TRUNCATED（head 指针存在时）。坏行 → BAD_JSON。
2621     * 旧版无链记录只计 legacy，不误判为篡改。
2622     */
2623    function auditVerify() {
2624      const { lines } = parseAll();
2625      const issues = [];
2626      let checked = 0;
2627      let legacy = 0;
2628      let prev = GENESIS;
2629      let expectSeq = 0;
2630      for (const o of lines) {
2631        if (o._broken) {
2632          issues.push({ line: o._line, code: "BAD_JSON" });
2633          continue;
2634        }
2635        if (!o.hash || !o.seq) {
2636          legacy += 1;
2637          if (checked > 0) issues.push({ line: o._line, code: "LEGACY_AFTER_CHAIN" });
2638          continue;
2639        }
2640        checked += 1;
2641        expectSeq += 1;
2642        if (Number(o.seq) !== expectSeq)
2643          issues.push({ line: o._line, code: "SEQ_GAP", expect: expectSeq, got: o.seq });
2644        if (o.prevHash !== prev) issues.push({ line: o._line, code: "CHAIN_BREAK" });
2645        if (chainHash(o.prevHash, o) !== o.hash)
2646          issues.push({ line: o._line, code: "HASH_MISMATCH" });
2647        prev = o.hash;
2648      }
2649      const head = readHead();
2650      const headChecked = !!(head && head.seq > 0);
2651      if (headChecked && (head.seq !== expectSeq || head.hash !== prev)) {
2652        issues.push({
2653          line: lines.length,
2654          code: "TAIL_TRUNCATED",
2655          expect: head.seq,
2656          got: expectSeq,
2657        });
2658      }
2659      return {
2660        ok: issues.length === 0,
2661        total: lines.length,
2662        checked,
2663        legacy,
2664        headChecked,
2665        issueCount: issues.length,
2666        issues: issues.slice(0, 50),
2667      };
2668    }
2669  
2670    /** 异常统计：按事件/来源/失败码聚合，供评审快速定位异常，不返回正文。 */
2671    function auditStats() {
2672      const { lines } = parseAll();
2673      const events = {};
2674      const sources = {};
2675      const codes = {};
2676      let total = 0;
2677      let failures = 0;
2678      for (const o of lines) {
2679        if (o._broken) continue;
2680        total += 1;
2681        if (o.event) events[o.event] = (events[o.event] || 0) + 1;
2682        if (o.source) sources[o.source] = (sources[o.source] || 0) + 1;
2683        if (o.code) codes[o.code] = (codes[o.code] || 0) + 1;
2684        if (o.ok === false) failures += 1;
2685      }
2686      return { ok: true, total, failures, events, sources, codes };
2687    }
2688  
2689    /** 显式导出 JSONL：只含归因与链字段，附 sha256 便于评审核对，不写磁盘。 */
2690    function auditExport() {
2691      const { lines } = parseAll();
2692      const clean = lines.filter((o) => !o._broken).map((o) => pickAuditFields(o));
2693      const text = clean.length ? clean.map((o) => JSON.stringify(o)).join("\n") + "\n" : "";
2694      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
2695      return {
2696        ok: true,
2697        count: clean.length,
2698        text,
2699        sha256: createHash("sha256").update(text, "utf8").digest("hex"),
2700        filename: "minibrowser-cli-audit-" + stamp + ".jsonl",
2701      };
2702    }
2703  
2704    /** 清空审计（用户显式操作）；删除用空串覆盖，避免触碰文件删除权限。 */
2705    function auditClear() {
2706      try {
2707        if (!ensureDir(auditFile)) return { ok: false, code: "WRITE_FAILED" };
2708        fs.writeFileSync(auditFile, "", "utf8");
2709        chain = { seq: 0, hash: GENESIS, lines: 0 };
2710        writeHead();
2711        record("audit-clear", { ok: true });
2712        return { ok: true };
2713      } catch (e) {
2714        return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
2715      }
2716    }
2717  
2718    /** 审计软上限：超限时重写为最近一半，并重建链，避免裁剪后 verify 误报断裂。 */
2719    function trimAudit() {
2720      try {
2721        if (!fs.existsSync(auditFile)) return { ok: true, trimmed: false };
2722        const size = Number(fs.statSync(auditFile).size) || 0;
2723        if (size <= MAX_FILE_BYTES) return { ok: true, trimmed: false };
2724        const all = fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
2725        const kept = all.slice(-Math.floor(all.length / 2));
2726        let seq = 0;
2727        let hash = GENESIS;
2728        const rebuilt = [];
2729        for (const raw of kept) {
2730          try {
2731            const o = JSON.parse(raw);
2732            const line = pickAuditFields(o, false);
2733            seq += 1;
2734            line.seq = seq;
2735            line.prevHash = hash;
2736            line.hash = chainHash(hash, line);
2737            hash = line.hash;
2738            rebuilt.push(JSON.stringify(line));
2739          } catch {
2740            /* 坏行不参与重建 */
2741          }
2742        }
2743        fs.writeFileSync(auditFile, rebuilt.join("\n") + "\n", "utf8");
2744        // 续链而非清零：裁剪后的留痕记录必须接在保留段的末尾，否则 verify 会报断裂。
2745        chain = { seq, hash, lines: rebuilt.length };
2746        writeHead();
2747        record("audit-trim", { ok: true, reason: "size-limit" });
2748        return { ok: true, trimmed: true, kept: rebuilt.length };
2749      } catch (e) {
2750        return { ok: false, msg: String(e?.message || e).slice(0, 200) };
2751      }
2752    }
2753  
2754    load();
2755    recoverChain();
2756    return {
2757      KINDS,
2758      state,
2759      load,
2760      isAllowed,
2761      mustConfirm,
2762      classify,
2763      setFlag,
2764      rollback,
2765      restoreRequest,
2766      restore,
2767      record,
2768      auditList,
2769      auditVerify,
2770      auditStats,
2771      auditExport,
2772      auditClear,
2773      trimAudit,
2774    };
2775  }
2776  
2777  /** 给 gate 用的审计 sink 工厂：只把闸事件归因字段交给 security.record。 */
2778  export function gateAuditSink(security) {
2779    return (entry) => {
2780      if (!security || typeof security.record !== "function") return;
2781      security.record(entry?.event || "gate", {
2782        id: entry?.id,
2783        app: entry?.app,
2784        cmd: entry?.cmd,
2785        code: entry?.code,
2786        ok: entry?.ok,
2787        source: entry?.source,
2788        phase: entry?.phase,
2789        level: entry?.level,
2790        capability: entry?.capability,
2791        declared: entry?.declared,
2792        reason: entry?.reason,
2793        scope: entry?.scope,
2794        argvDigest: entry?.argvDigest,
2795        origin: entry?.origin,
2796        expiresAt: entry?.expiresAt,
2797      });
2798    };
2799  }
2800  /**
2801   * S10b · 轮次文件台账（对话回退时恢复文件副作用）
2802   *
2803   * 只记两类**受控**产物，不追踪外部程序在任意路径的写盘：
2804   *   - patch：apply_patch 确认后写入的 workspace 文件，用写入前的 .bak 覆盖恢复；
2805   *   - sandbox：CLI 命令在 userData/cli-sandbox 下创建的临时目录，整目录 rename 进隔离区。
2806   *
2807   * 安全不变量：
2808   *   - turnId 白名单；所有路径必须在注入的三个根之内，越界一律拒收；
2809   *   - 台账只存路径与备份文件名，不存文件内容；
2810   *   - 恢复按写入倒序执行；无论成功失败都清掉该轮台账，避免重复回退把旧内容盖回新文件；
2811   *   - 沙箱目录只 rename、不删除（与工作空间「旧稿-不要用」同纪律）；
2812   *   - 有界：轮次数与单轮条目数封顶，超出从最旧的轮次淘汰。
2813   *
2814   * 纯模块：文件 IO 全部由 fs 注入，可在 Node 下直接自检。
2815   */
2816  import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
2817  import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
2818  
2819  export const MAX_TURNS = 200;
2820  export const MAX_ITEMS_PER_TURN = 30;
2821  const TURN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
2822  
2823  const DEFAULT_FS = {
2824    existsSync,
2825    mkdirSync,
2826    readFileSync,
2827    renameSync,
2828    statSync,
2829    writeFileSync,
2830  };
2831  
2832  function inside(base, target) {
2833    const root = String(base || "");
2834    const t = String(target || "");
2835    if (!root || !t || !isAbsolute(root) || !isAbsolute(t)) return false;
2836    const rel = relative(root, t);
2837    return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
2838  }
2839  
2840  /**
2841   * @param deps.file             台账 JSON 路径（userData/aichat/turn-files.json）
2842   * @param deps.workspaceRoot    apply_patch 允许写入的根
2843   * @param deps.backupRoot       apply_patch 的 .bak 备份根
2844   * @param deps.sandboxRoot      CLI 沙箱根
2845   * @param deps.quarantineDir    沙箱目录回退后的隔离区
2846   */
2847  export function createTurnFileStore({
2848    file,
2849    workspaceRoot,
2850    backupRoot,
2851    sandboxRoot,
2852    quarantineDir,
2853    fs = DEFAULT_FS,
2854    log = () => {},
2855    now = () => Date.now(),
2856  } = {}) {
2857    if (!file || !workspaceRoot || !backupRoot || !sandboxRoot || !quarantineDir)
2858      throw new Error("turn-files 缺少必要的目录参数");
2859    const logger = typeof log === "function" ? log : () => {};
2860  
2861    function empty() {
2862      return { version: 1, turns: {} };
2863    }
2864  
2865    function load() {
2866      try {
2867        const raw = JSON.parse(String(fs.readFileSync(file, "utf8")));
2868        if (!raw || raw.version !== 1 || !raw.turns || typeof raw.turns !== "object") return empty();
2869        const turns = {};
2870        for (const [id, list] of Object.entries(raw.turns)) {
2871          if (!TURN_ID_RE.test(id) || !Array.isArray(list)) continue;
2872          turns[id] = list
2873            .filter((x) => x && (x.kind === "patch" || x.kind === "sandbox"))
2874            .slice(-MAX_ITEMS_PER_TURN)
2875            .map((x) =>
2876              x.kind === "patch"
2877                ? { kind: "patch", target: String(x.target || ""), backup: String(x.backup || "") }
2878                : { kind: "sandbox", path: String(x.path || "") },
2879            );
2880        }
2881        return { version: 1, turns };
2882      } catch {
2883        return empty();
2884      }
2885    }
2886  
2887    let data = load();
2888  
2889    function save() {
2890      try {
2891        fs.mkdirSync(dirname(file), { recursive: true });
2892        fs.writeFileSync(file, JSON.stringify(data), "utf8");
2893      } catch (e) {
2894        logger("[turn-files] 台账写入失败：" + (e?.message || e));
2895      }
2896    }
2897  
2898    function cleanId(value) {
2899      const s = String(value || "");
2900      return TURN_ID_RE.test(s) ? s : "";
2901    }
2902  
2903    function prune() {
2904      const ids = Object.keys(data.turns);
2905      for (const id of ids.slice(0, Math.max(0, ids.length - MAX_TURNS))) delete data.turns[id];
2906    }
2907  
2908    /** 记一条受控文件变更；同轮同路径去重，超额拒收。 */
2909    function record(turnId, change) {
2910      const id = cleanId(turnId);
2911      if (!id) return { ok: false, code: "BAD_TURN" };
2912      const kind = String(change?.kind || "");
2913      let item;
2914      if (kind === "patch") {
2915        const target = String(change.target || "");
2916        const backup = String(change.backup || "");
2917        if (!inside(workspaceRoot, target) || !inside(backupRoot, backup))
2918          return { ok: false, code: "ESCAPE_REJECTED" };
2919        item = { kind, target, backup };
2920      } else if (kind === "sandbox") {
2921        const path = String(change.path || "");
2922        if (!inside(sandboxRoot, path)) return { ok: false, code: "ESCAPE_REJECTED" };
2923        item = { kind, path };
2924      } else {
2925        return { ok: false, code: "BAD_KIND" };
2926      }
2927      const key = item.target || item.path;
2928      const list = data.turns[id] || (data.turns[id] = []);
2929      if (list.some((x) => (x.target || x.path) === key)) return { ok: false, code: "DUPLICATE" };
2930      if (list.length >= MAX_ITEMS_PER_TURN) return { ok: false, code: "LIMIT" };
2931      list.push(item);
2932      prune();
2933      save();
2934      return { ok: true, count: list.length };
2935    }
2936  
2937    function list(turnId) {
2938      const id = cleanId(turnId);
2939      return (data.turns[id] || []).map((x) => ({ ...x }));
2940    }
2941  
2942    /** 按倒序恢复该轮文件；无论结果如何都清空台账条目，杜绝重复回退。 */
2943    function rollback(turnId) {
2944      const id = cleanId(turnId);
2945      const items = data.turns[id] || [];
2946      const result = { ok: true, turnId: id, restored: [], skipped: [], errors: [] };
2947      for (const item of [...items].reverse()) {
2948        const path = item.target || item.path || "";
2949        try {
2950          if (item.kind === "patch") {
2951            if (!inside(workspaceRoot, item.target) || !inside(backupRoot, item.backup)) {
2952              result.skipped.push(path);
2953              continue;
2954            }
2955            if (!fs.existsSync(item.backup) || !fs.statSync(item.backup).isFile()) {
2956              result.skipped.push(path);
2957              continue;
2958            }
2959            const before = String(fs.readFileSync(item.backup, "utf8"));
2960            fs.writeFileSync(item.target, before, "utf8");
2961            result.restored.push(item.target);
2962          } else {
2963            if (!inside(sandboxRoot, item.path) || !fs.existsSync(item.path)) {
2964              result.skipped.push(path);
2965              continue;
2966            }
2967            fs.mkdirSync(quarantineDir, { recursive: true });
2968            const base = basename(item.path);
2969            const stamp = String(now());
2970            let dest = join(quarantineDir, id + "-" + base);
2971            if (fs.existsSync(dest)) dest = join(quarantineDir, id + "-" + stamp + "-" + base);
2972            fs.renameSync(item.path, dest); // 只隔离，不删除
2973            result.restored.push(dest);
2974          }
2975        } catch (e) {
2976          result.errors.push({ path, error: String(e?.message || e).slice(0, 160) });
2977        }
2978      }
2979      delete data.turns[id];
2980      save();
2981      result.ok = result.errors.length === 0 && items.length > 0;
2982      return result;
2983    }
2984  
2985    function drop(turnId) {
2986      const id = cleanId(turnId);
2987      if (!id || !data.turns[id]) return { ok: false };
2988      delete data.turns[id];
2989      save();
2990      return { ok: true };
2991    }
2992  
2993    return {
2994      record,
2995      list,
2996      rollback,
2997      drop,
2998      count: () => Object.keys(data.turns).length,
2999    };
3000  }
```
