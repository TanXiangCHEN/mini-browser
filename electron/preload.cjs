/**
 * preload：把「真浏览器视图」的能力以最小面暴露给 UI。
 *
 * contextBridge 只暴露白名单方法，不暴露 ipcRenderer 本体；
 * UI 通过 window.omnibox 是否存在判断当前是 Electron 模式还是 Web 模式。
 */
const { contextBridge, ipcRenderer } = require('electron');
// Task 10：域映射表内联在 preload 中。
// sandbox preload 的 require 只允许 electron 与 node:*，不能加载本地 .cjs；
// 所以这里不拆文件。新增 API 必须在下表显式落到一个域，不得回到平铺层。
const META_KEYS = ["isElectron","platform","windowId","selftest"];

const TABS_KEYS = [
  "ensure", "navigate", "activate", "close", "mute", "toggleFullScreen", "setChromeTheme", "newWindow",
  "windowControl", "windowState", "reload", "stop", "back", "forward", "setLayout", "state",
  "screenshot", "find", "extractTabContext",
];

const SEARCH_KEYS = [
  "aiChatSearch", "aiChatMemorySearch", "suggestQuery", "suggestStatus", "suggestConfigure", "scholarSearch",
];

const LIBRARY_KEYS = [
  "scholarPageMeta", "scholarPageMetaBatch", "scholarStatus", "scholarFormatCitation", "scholarEnable", "scholarRollback", "scholarAudit", "scholarCard",
  "scholarCardFromText", "scholarCardFromSelection", "libraryList", "librarySearch", "libraryAdd", "libraryUpdate", "libraryTagAdd", "libraryTagRemove",
  "libraryNoteAdd", "libraryNoteRemove", "libraryRemove", "libraryVerifyFiles", "libraryAttachPdf", "libraryExport", "libraryImportBib", "libraryDuplicates",
  "libraryMerge", "scholarPaperOpen", "scholarPaperAsk", "scholarPaperCiteCheck", "scholarPaperInvalidate", "scholarGlossaryList", "scholarGlossaryAdd", "scholarGlossaryRemove",
];

const AI_KEYS = [
  "agentState", "agentSetEnabled", "agentSetPaused", "agentClear", "agentHelp", "agentConnectText", "agentCopyConnect", "onAgentState",
  "aiChatConfigGet", "aiChatConfigSet", "aiChatSend", "aiChatStop", "aiChatPause", "aiChatResume", "aiChatClear", "aiChatSetWork",
  "aiChatState", "aiChatUsageSummary", "aiChatProcessList", "aiChatPackExport", "aiChatPackImport", "aiArtifactOpen", "aiArtifactOpenFolder", "aiArtifactSaveFile",
  "aiChatRollback", "aiChatCompact", "aiChatDistill", "aiChatVoiceTranscribe", "aiChatMemoryList", "aiChatMemoryGet", "aiChatMemoryAdd", "aiChatMemoryRecall",
  "aiChatMemorySupersede", "aiChatMemoryRemove", "aiChatMemoryClear", "aiChatMemoryPurgeExpired", "aiChatMemoryExport", "aiChatMemoryImport", "aiChatMemoryStats", "automationList",
  "automationAdd", "automationRemove", "automationToggle", "automationStats", "automationRun", "automationHistory", "aiNotifyState", "aiNotifySet",
  "aiDelegateStop", "aiChatLocalList", "aiChatLocalPick", "aiChatLocalAdd", "aiChatLocalRead", "aiChatLocalRemove", "aiChatLocalReadFull", "aiChatLocalWrite",
  "cliState", "cliApps", "cliToolList", "cliBundledList", "cliLocalSkillsList", "cliSkillPacksList", "cliSkillPacksSet", "cliSkillPacksExport",
  "cliSkillPacksImport", "cliDepsState", "cliDepsInstall", "cliToolCall", "cliToolResult", "cliPlugins", "cliPluginToggle", "cliMcpList",
  "cliMcpAdd", "cliMcpRemove", "cliMcpToggle", "cliMcpConnect", "cliMcpDisconnect", "cliConfirm", "cliReject", "cliHalt",
  "cliResume", "cliSecurityState", "cliSecurityFlag", "cliAudit", "cliAuditClear", "cliAuditVerify", "cliAuditStats", "cliAuditExport",
  "cliRollback", "cliRestoreRequest", "cliRestore", "roundtableState", "roundtableSetEnabled", "roundtableGroups", "roundtableGroupNew", "roundtableGroupSwitch",
  "roundtableGroupRename", "roundtableGroupRemove", "roundtableConfig", "roundtableAdd", "roundtableRemove", "roundtableProfile", "roundtableStart", "roundtableStop",
  "roundtablePause", "roundtableResume", "roundtableTasks", "roundtableTask", "roundtableClear", "roundtableAnswer", "roundtableUserSay", "roundtableConnectText",
  "roundtableCopyConnect", "desktopState", "desktopEnable", "desktopRun", "desktopConfirm", "desktopReject", "desktopStop", "desktopResume",
  "desktopAudit", "onDesktopState", "managerStart", "managerMembers", "managerCreed", "managerDistill", "managerMemberAdd", "managerMemberRemove",
  "managerStatus", "managerSummary", "managerStop", "managerApprove", "managerOpenReport", "onManagerEvent", "agentContext",
  // Task 13：工作模式控制面（只落在 ai 域，顶层仍 12 键）
  "workStart", "workState", "workPause", "workResume", "workStop", "workApprove", "workReject", "workRollback", "onWorkEvent",
];

const WORKSPACE_KEYS = [
  "aiChatConvList", "aiChatConvPatch", "aiTaskStepsSave", "aiTaskStepsList", "aiTaskStepUpdate", "aiChatConvCreate", "aiChatConvSwitch", "aiChatConvRename",
  "aiChatConvRemove", "aiChatConvHistory", "aiGroupListApi", "aiGroupCreate", "aiGroupAction", "aiConvPin", "aiConvGroup", "aiConvRead",
  "aiChatArtifactList", "aiChatAssetList", "aiChatArtifactPreview", "aiLocalSkillList", "aiLocalSkillCreate", "aiLocalSkillUpdate", "aiLocalSkillRemove", "aiLocalSkillRead",
  "aiLocalSkillSet", "aiPersonaList", "aiPersonaSet", "aiContextState", "aiProjectContext", "aiChatArtifactReview", "aiChatWorkspaceInfo", "aiChatWorkspacePick",
  "aiChatWorkspaceSet", "aiChatWorkspaceClear", "aiChatDocExport", "aiChatDocPickSave", "model3dStatus", "model3dExport", "onAiChatEvent", "wbTemplates", "wbTemplate", "wbTemplateApply",
  "wbArtifactAdd", "wbArtifactAttach", "wbArtifactList", "wbArtifactGet", "wbArtifactVersions", "wbArtifactVersion", "wbArtifactPreview", "wbArtifactExport",
  "wbArtifactReview", "wbArtifactRemove", "wbTraceQuery", "wbTraceList", "wbTraceVerify", "wbTraceCorrect", "wbReviewRun", "wbReviewCsv",
];

const SETTINGS_KEYS = [
  "diagnose", "getProxy", "setProxy", "adblockGet", "adblockSetEnabled", "adblockSetSite", "adblockHits", "adblockSetCustom",
  "adblockSetSource", "adblockUpdate", "adblockRollback", "adblockReset", "privacyGet", "privacySetEnabled", "privacySetLevel", "privacySetOption",
  "privacyResetStats", "privacyClearData", "appMeta", "checkUpdate", "applyUpdate", "getUpdateSource", "setUpdateSource", "reputationGet",
  "reputationSetLevel", "reputationAllow", "reputationRemoveAllow", "reputationBypass", "reputationImport", "reputationAddCustom", "reputationRemoveCustom", "reputationReset",
  "reputationCheck", "vaultGet", "vaultCurrent", "vaultSetup", "vaultUnlock", "vaultLock", "vaultSetAutoLock", "vaultList",
  "vaultMatches", "vaultAdd", "vaultUpdate", "vaultRemove", "vaultDestroy", "vaultGenerate", "vaultFill", "vaultQuickFill",
  "vaultSettings", "vaultReveal", "vaultSaveConfirm", "vaultAutofill", "privateBmState", "privateBmSetup", "privateBmUnlock", "privateBmLock",
  "privateBmAutoLock", "privateBmList", "privateBmAdd", "privateBmHas", "privateBmRemove", "privateBmClear", "privateBmDestroy", "printInfo",
  "printPdf", "printPreview", "printDialog", "translateGet", "translateSet", "translateLookup", "translatePage", "translateRestore",
  "translateTest", "readerToggle", "readerState", "permissionRespond", "permissionList", "permissionRevoke", "permissionClearAll", "perfEnabled",
  "perfFrame", "accountStatus", "accountSetToken", "accountClearToken", "accountSync", "zoomGet", "zoomBy", "zoomSet",
  "zoomReset", "crashStatus", "crashConfigure", "crashList", "crashFlush", "crashClear", "statsStatus", "statsConfigure",
  "statsHit", "statsFlush", "statsClear", "flagsStatus", "flagsSetOverride", "flagsResetOverrides",
];

const REMAINING_KEYS = [
  "grabberGetConfig", "grabberSetEnabled", "grabberSetPicker", "grabberChooseDir", "grabberResetDir", "grabberOpenDir", "grabberSaveUrl", "onSessionRestored",
  "onVaultHint", "onVaultSaveAsk", "onReputationUpdate", "onPrivacyUpdate", "onPrivacyAlert", "onTitle", "onUrl", "onAudio",
  "onHibernated", "onLoading", "onFail", "onCrash", "onOpenTab", "onShortcut", "onDownload", "onPermissionRequest",
  "onPermissionCancel", "onGrabberItem", "onGrabberState", "onGrabberToast", "onRoundtableState", "downloadControl", "onZoomChanged", "toggleDevTools",
];

const DOMAIN_KEYS = Object.freeze({
  tabs: TABS_KEYS,
  search: SEARCH_KEYS,
  library: LIBRARY_KEYS,
  ai: AI_KEYS,
  workspace: WORKSPACE_KEYS,
  settings: SETTINGS_KEYS,
  remaining: REMAINING_KEYS,
});

/** 旧平铺 API 全量清单（按域名顺序），用于门禁棘轮与 legacy 组装。 */
const LEGACY_KEYS = Object.freeze(Object.values(DOMAIN_KEYS).flat());

/**
 * 把平铺 api 投影成 12 个顶层键：4 元信息 + 7 域 + legacy。
 * legacy 保留一个稳定版本的旧平铺 API，迁移期间不删除任何键。
 */
function buildFacadeApi(flat) {
  const api = {};
  for (const key of META_KEYS) api[key] = flat[key];
  for (const [domain, keys] of Object.entries(DOMAIN_KEYS)) {
    const ns = {};
    for (const key of keys) ns[key] = flat[key];
    api[domain] = ns;
  }
  const legacy = {};
  for (const key of LEGACY_KEYS) legacy[key] = flat[key];
  api.legacy = legacy;
  return api;
}

/**
 * 窗口序号（1 = 主窗口；2、3… 是 Ctrl+N 新建的）。
 * 由主进程通过 additionalArguments 注入，能在页面脚本执行前就拿到，
 * 供 app.js 决定用哪个 localStorage 键（多窗口必须隔离，否则互相覆盖）。
 */
const WINDOW_ID = (() => {
  try {
    const hit = (process.argv || []).find((a) => String(a).startsWith('--mb-window-id='));
    const n = hit ? Number(String(hit).split('=')[1]) : 1;
    return Number.isFinite(n) && n > 0 ? n : 1;
  } catch {
    return 1;
  }
})();

/**
 * 自检 / E2E 模式标记：由主进程按 SELFTEST_MODE 注入。
 * 渲染层据此关闭「启动自检更新弹窗」，避免自动化流程被意外模态框打断。
 */
const IS_SELFTEST = (() => {
  try {
    return (process.argv || []).some((a) => String(a) === '--mb-selftest=1');
  } catch {
    return false;
  }
})();

/** 事件订阅统一收口：返回取消函数，避免 UI 侧泄漏监听 */
function on(channel, handler) {
  const wrapped = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

/**
 * 旧平铺 API 的完整定义。历史上这里直接 exposeInMainWorld（386 个顶层键），
 * Task 10 起只作为 buildFacadeApi 的输入：顶层只暴露 4 元信息 + 7 域 + legacy。
 * 保留这份平铺定义不是技术债，而是迁移期的稳定别名层：任何 UI / 真机脚本
 * 仍可通过 legacy.foo() 调到完全相同的实现，回退时只需把末尾一行换回去。
 */
const flat = {
  /** 标记：UI 据此切换渲染载体 */
  isElectron: true,
  platform: process.platform,
  // 页面脚本执行前即可读（app.js 用来选 localStorage 键）
  windowId: WINDOW_ID,
  // 自检 / E2E 环境（app.js 用来跳过启动自检更新弹窗）
  selftest: IS_SELFTEST,

  // --- 视图生命周期 ---
  // incognito=true 时主进程用非持久化分区（纯内存会话）
  ensure: (tabId, url, opts) =>
    ipcRenderer.invoke('tab:ensure', { tabId, url, incognito: !!(opts && opts.incognito) }),
  navigate: (tabId, url, opts) =>
    ipcRenderer.send('tab:navigate', { tabId, url, incognito: !!(opts && opts.incognito) }),
  activate: (tabId, bounds) => ipcRenderer.send('tab:activate', { tabId, bounds }),
  close: (tabId) => ipcRenderer.send('tab:close', { tabId }),
  mute: (tabId, muted) => ipcRenderer.invoke('tab:mute', { tabId, muted: !!muted }),
  toggleFullScreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  // 单层 chrome：主题 / 配色切换时同步系统 caption buttons 的配色（颜色由渲染层从 CSS 变量读出）
  setChromeTheme: (theme, color, symbolColor) =>
    ipcRenderer.send('window:chrome-theme', {
      theme: theme === 'light' ? 'light' : 'dark',
      color: typeof color === 'string' ? color : undefined,
      symbolColor: typeof symbolColor === 'string' ? symbolColor : undefined,
    }),
  newWindow: () => ipcRenderer.invoke('window:new', {}),
  // 自绘窗口控制：最小化 / 最大化还原 / 关闭（原生 caption overlay 已关闭）
  windowControl: (action) => ipcRenderer.invoke('window:control', action),
  windowState: () => ipcRenderer.invoke('window:state'),
  reload: (tabId) => ipcRenderer.send('tab:reload', { tabId }),
  stop: (tabId) => ipcRenderer.send('tab:stop', { tabId }),
  back: (tabId) => ipcRenderer.send('tab:back', { tabId }),
  forward: (tabId) => ipcRenderer.send('tab:forward', { tabId }),

  // --- 布局 ---
  // 单一通道：UI 侧统一判断「哪些浮层需要让位」，这里只负责把结果（矩形 + 是否隐藏）转发给主进程。
  // bounds 用 CSS 像素 / DIP（与 WebContentsView.setBounds 同口径，不乘 devicePixelRatio）。
  setLayout: (bounds, hidden, pinnedTabs) =>
    ipcRenderer.send('stage:set-layout', {
      bounds,
      hidden: hidden === true,
      // 置顶标签豁免休眠；走既有布局通道，不新增顶层 API
      pinnedTabs: Array.isArray(pinnedTabs) ? pinnedTabs.map(String) : undefined,
    }),
  state: (tabId) => ipcRenderer.invoke('nav:state', { tabId }),

  // --- 诊断 ---
  screenshot: (tabId) => ipcRenderer.invoke('tab:screenshot', { tabId }),
  find: (tabId, text, opts) => ipcRenderer.invoke('tab:find', { tabId, text, ...opts }),
  diagnose: (url) => ipcRenderer.invoke('net:diagnose', { url }),
  // getProxy 返回 { proxyUrl, envProxy, effective, split, extraHosts, hostCount }；
  // setProxy 的 opts 支持 { split, extraHosts }（extraHosts 不传则保持已存清单不变）
  getProxy: () => ipcRenderer.invoke('proxy:get'),
  setProxy: (proxyUrl, opts) => ipcRenderer.invoke('proxy:set', { proxyUrl, ...opts }),

  // --- 内置去广告 ---
  adblockGet: () => ipcRenderer.invoke('adblock:get'),
  adblockSetEnabled: (enabled) => ipcRenderer.invoke('adblock:set-enabled', { enabled }),
  adblockSetSite: (host, enabled) => ipcRenderer.invoke('adblock:set-site', { host, enabled }),
  adblockHits: (limit) => ipcRenderer.invoke('adblock:hits', { limit }),
  adblockSetCustom: (text) => ipcRenderer.invoke('adblock:set-custom', { text }),
  adblockSetSource: (url) => ipcRenderer.invoke('adblock:source', { url }),
  adblockUpdate: () => ipcRenderer.invoke('adblock:update', {}),
  adblockRollback: () => ipcRenderer.invoke('adblock:rollback'),
  adblockReset: () => ipcRenderer.invoke('adblock:reset'),

  // --- 资源拷贝工具：拖网页里的图片 / 视频到页面内投放区，保存原文件 ---
  grabberGetConfig: () => ipcRenderer.invoke('grabber:get-config'),
  grabberSetEnabled: (enabled) => ipcRenderer.invoke('grabber:set-enabled', { enabled: !!enabled }),
  grabberSetPicker: (enabled) => ipcRenderer.invoke('grabber:set-picker', { enabled: !!enabled }),
  grabberChooseDir: () => ipcRenderer.invoke('grabber:choose-dir'),
  grabberResetDir: () => ipcRenderer.invoke('grabber:reset-dir'),
  grabberOpenDir: () => ipcRenderer.invoke('grabber:open-dir'),
  // 粘贴地址一键整片拷贝：走与页面内候选相同的 grabber:stream-save 链路，
  // 由主进程解析清单、下载全部分片、复用播放期缓存、合并落盘。
  grabberSaveUrl: (payload) => ipcRenderer.invoke('grabber:stream-save', payload),

  // --- 隐私防护：等级 / 分项开关 / 统计 / 清空站点数据 ---
  privacyGet: () => ipcRenderer.invoke('privacy:get'),
  privacySetEnabled: (enabled) => ipcRenderer.invoke('privacy:set-enabled', { enabled }),
  privacySetLevel: (level) => ipcRenderer.invoke('privacy:set-level', { level }),
  privacySetOption: (key, value) => ipcRenderer.invoke('privacy:set-option', { key, value }),
  privacyResetStats: () => ipcRenderer.invoke('privacy:reset-stats'),
  privacyClearData: () => ipcRenderer.invoke('privacy:clear-data'),

  // --- 自动更新闭环（P0-3） ---
  appMeta: () => ipcRenderer.invoke('app:meta'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  getUpdateSource: () => ipcRenderer.invoke('update:source-get'),
  setUpdateSource: (url) => ipcRenderer.invoke('update:source-set', { url }),

  // --- 本地信誉防护（P0-4）：离线拦截钓鱼 / 恶意软件站点 ---
  reputationGet: () => ipcRenderer.invoke('reputation:get'),
  reputationSetLevel: (level) => ipcRenderer.invoke('reputation:set-level', { level }),
  reputationAllow: (host) => ipcRenderer.invoke('reputation:allow', { host }),
  reputationRemoveAllow: (host) => ipcRenderer.invoke('reputation:remove-allow', { host }),
  reputationBypass: (host) => ipcRenderer.invoke('reputation:bypass', { host }),
  reputationImport: (text) => ipcRenderer.invoke('reputation:import', { text }),
  reputationAddCustom: (host, category) =>
    ipcRenderer.invoke('reputation:add-custom', { host, category }),
  reputationRemoveCustom: (host) => ipcRenderer.invoke('reputation:remove-custom', { host }),
  reputationReset: () => ipcRenderer.invoke('reputation:reset'),
  reputationCheck: (url) => ipcRenderer.invoke('reputation:check', { url }),

  // --- P1 日常可用项：本地密码保险库（加密存储 / 域名绑定填充） ---
  vaultGet: () => ipcRenderer.invoke('vault:get'),
  vaultCurrent: () => ipcRenderer.invoke('vault:current'),
  vaultSetup: (master) => ipcRenderer.invoke('vault:setup', { master }),
  vaultUnlock: (master) => ipcRenderer.invoke('vault:unlock', { master }),
  vaultLock: () => ipcRenderer.invoke('vault:lock'),
  vaultSetAutoLock: (ms) => ipcRenderer.invoke('vault:auto-lock', { ms }),
  vaultList: () => ipcRenderer.invoke('vault:list'),
  vaultMatches: () => ipcRenderer.invoke('vault:matches'),
  vaultAdd: (entry) => ipcRenderer.invoke('vault:add', entry || {}),
  vaultUpdate: (id, patch) => ipcRenderer.invoke('vault:update', { id, patch }),
  vaultRemove: (id) => ipcRenderer.invoke('vault:remove', { id }),
  vaultDestroy: () => ipcRenderer.invoke('vault:destroy'),
  vaultGenerate: (length, noSymbols) =>
    ipcRenderer.invoke('vault:generate', { length: length || 20, noSymbols: !!noSymbols }),
  vaultFill: (id) => ipcRenderer.invoke('vault:fill', { id }),
  vaultQuickFill: () => ipcRenderer.invoke('vault:quick-fill'),
  vaultSettings: (patch) => ipcRenderer.invoke('vault:settings', patch),
  vaultReveal: (id) => ipcRenderer.invoke('vault:reveal', { id }),
  vaultSaveConfirm: (token, accept) => ipcRenderer.invoke('vault:save-confirm', { token, accept }),
  vaultAutofill: () => ipcRenderer.invoke('vault:autofill'),

  // --- 私密收藏：独立密码 + AES-256-GCM，密文落盘 ---
  privateBmState: () => ipcRenderer.invoke('private-bm:state'),
  privateBmSetup: (password) => ipcRenderer.invoke('private-bm:setup', { password }),
  privateBmUnlock: (password) => ipcRenderer.invoke('private-bm:unlock', { password }),
  privateBmLock: () => ipcRenderer.invoke('private-bm:lock'),
  privateBmAutoLock: (ms) => ipcRenderer.invoke('private-bm:auto-lock', { ms }),
  privateBmList: () => ipcRenderer.invoke('private-bm:list'),
  privateBmAdd: (title) => ipcRenderer.invoke('private-bm:add', { title }),
  privateBmHas: () => ipcRenderer.invoke('private-bm:has'),
  privateBmRemove: (id) => ipcRenderer.invoke('private-bm:remove', { id }),
  privateBmClear: () => ipcRenderer.invoke('private-bm:clear'),
  privateBmDestroy: () => ipcRenderer.invoke('private-bm:destroy'),

  // --- P1 日常可用项：打印 / 另存为 PDF ---
  printInfo: () => ipcRenderer.invoke('print:info'),
  printPdf: (opts) => ipcRenderer.invoke('print:pdf', opts || {}),
  printPreview: (opts) => ipcRenderer.invoke('print:preview', opts || {}),
  printDialog: (opts) => ipcRenderer.invoke('print:dialog', opts || {}),

  // --- P1 日常可用项：页面翻译（划词离线 / 整页可选端点） ---
  translateGet: () => ipcRenderer.invoke('translate:get'),
  translateSet: (patch) => ipcRenderer.invoke('translate:set', patch || {}),
  translateLookup: (text) => ipcRenderer.invoke('translate:lookup', { text }),
  translatePage: (opts) => ipcRenderer.invoke('translate:page', opts || {}),
  translateRestore: () => ipcRenderer.invoke('translate:restore'),
  translateTest: () => ipcRenderer.invoke('translate:test'),

  // --- 阅读模式：按标签独立开关（纯本地排版，不联网） ---
  readerToggle: (tabId, on) =>
    ipcRenderer.invoke('reader:toggle', {
      tabId: String(tabId || ''),
      on: typeof on === 'boolean' ? on : undefined,
    }),
  readerState: (tabId) => ipcRenderer.invoke('reader:state', { tabId: String(tabId || '') }),
  // Task 9：多页对比只读「显式勾选」的页面，参数只含 tabId / url / 长度上限
  extractTabContext: ({ tabId, expectedUrl, maxChars } = {}) =>
    ipcRenderer.invoke('reader:tab-context', {
      tabId: String(tabId || ''),
      expectedUrl: String(expectedUrl || ''),
      maxChars: Number(maxChars) || undefined,
    }),

  // --- 主进程 → UI 事件 ---
  onSessionRestored: (h) => on('omnibox:session-restored', h),
  onVaultHint: (h) => on('omnibox:vault-hint', h),
  // 自动保存询问条：载荷只有 token / 站点 / 用户名，不含密码
  onVaultSaveAsk: (h) => on('omnibox:vault-save-ask', h),
  onReputationUpdate: (h) => on('omnibox:reputation-update', h),
  onPrivacyUpdate: (h) => on('omnibox:privacy-update', h),
  onPrivacyAlert: (h) => on('omnibox:privacy-alert', h),
  onTitle: (h) => on('omnibox:tab-title', h),
  onUrl: (h) => on('omnibox:tab-url', h),
  onAudio: (h) => on('omnibox:tab-audio', h),
  onHibernated: (h) => on('omnibox:tab-hibernated', h),
  onLoading: (h) => on('omnibox:tab-loading', h),
  onFail: (h) => on('omnibox:tab-fail', h),
  onCrash: (h) => on('omnibox:tab-crash', h),
  onOpenTab: (h) => on('omnibox:open-tab', h),
  onShortcut: (h) => on('omnibox:shortcut', h),
  onDownload: (h) => on('omnibox:download', h),
  // --- 站点权限：请求提示 + 设置页查看/撤销 ---
  onPermissionRequest: (h) => on('omnibox:permission-request', h),
  onPermissionCancel: (h) => on('omnibox:permission-cancel', h),
  permissionRespond: (id, decision, remember) =>
    ipcRenderer.invoke('permission:respond', {
      id,
      decision: decision === 'allow' ? 'allow' : 'deny',
      remember: !!remember,
    }),
  permissionList: () => ipcRenderer.invoke('permission:list'),
  permissionRevoke: (host, permission) =>
    ipcRenderer.invoke('permission:revoke', { host, permission }),
  permissionClearAll: () => ipcRenderer.invoke('permission:clear-all'),
  onGrabberItem: (h) => on('omnibox:grabber-item', h),
  onGrabberState: (h) => on('omnibox:grabber-state', h),
  onGrabberToast: (h) => on('omnibox:grabber-toast', h),
  // --- AI 驾驶模式：外部 AI 极简控制 + 全程人话播报 ---
  agentState: () => ipcRenderer.invoke('agent:state'),
  agentSetEnabled: (enabled) => ipcRenderer.invoke('agent:set-enabled', { enabled: !!enabled }),
  agentSetPaused: (paused) => ipcRenderer.invoke('agent:set-paused', { paused: !!paused }),
  agentClear: () => ipcRenderer.invoke('agent:clear'),
  agentHelp: () => ipcRenderer.invoke('agent:help'),
  agentConnectText: () => ipcRenderer.invoke('agent:connect-text'),
  agentCopyConnect: () => ipcRenderer.invoke('agent:copy-connect'),
  onAgentState: (h) => on('omnibox:agent-state', h),

  // --- 内置 AI 对话：就当前网页聊天（可选「工作模式」让 AI 操作浏览器） ---
  aiChatConfigGet: () => ipcRenderer.invoke('aichat:config-get'),
  aiChatConfigSet: (patch) => ipcRenderer.invoke('aichat:config-set', patch || {}),
  aiChatSend: (payload) => ipcRenderer.invoke('aichat:send', payload || {}),
  aiChatStop: (payload) => ipcRenderer.invoke('aichat:stop', payload || {}),
  aiChatPause: (payload) => ipcRenderer.invoke('aichat:pause', payload || {}),
  aiChatResume: (payload) => ipcRenderer.invoke('aichat:resume', payload || {}),
  aiChatClear: (payload) => ipcRenderer.invoke('aichat:clear', payload || {}),
  aiChatSetWork: (enabled, convId) =>
    ipcRenderer.invoke('aichat:set-work', { enabled: !!enabled, convId: convId || undefined }),
  aiChatState: () => ipcRenderer.invoke('aichat:state'),
  aiChatUsageSummary: () => ipcRenderer.invoke('aichat:usage-summary'),
  // 多对话：切换/新建/重命名/删除 + 手动压缩上下文
  aiChatConvList: (filters) => ipcRenderer.invoke('aichat:conv-list', filters || {}),
  aiChatConvPatch: (convId, patch) =>
    ipcRenderer.invoke('aichat:conv-patch', { convId, patch: patch || {} }),
  aiTaskStepsSave: (convId, steps) => ipcRenderer.invoke('task:steps-save', { convId, steps: steps || [] }),
  aiTaskStepsList: (convId) => ipcRenderer.invoke('task:steps-list', { convId }),
  aiTaskStepUpdate: (convId, seq, patch) => ipcRenderer.invoke('task:step-update', { convId, seq, patch: patch || {} }),
  aiChatConvCreate: (title) => ipcRenderer.invoke('aichat:conv-create', { title }),
  aiChatConvSwitch: (convId) => ipcRenderer.invoke('aichat:conv-switch', { convId }),
  aiChatConvRename: (convId, title) => ipcRenderer.invoke('aichat:conv-rename', { convId, title }),
  aiChatConvRemove: (convId) => ipcRenderer.invoke('aichat:conv-remove', { convId }),
  aiChatConvHistory: (convId) => ipcRenderer.invoke('aichat:conv-history', { convId }),
  // 新一轮 P0-B：置顶 / 分组 / 最近查看（渲染层只传 id 与开关，不碰绝对路径）
  aiGroupListApi: () => ipcRenderer.invoke('aichat:group-list'),
  aiGroupCreate: (name) => ipcRenderer.invoke('aichat:group-create', { name }),
  aiGroupAction: (action, id, name) =>
    ipcRenderer.invoke('aichat:group-action', { action, id, name }),
  aiConvPin: (convId, pinned) => ipcRenderer.invoke('aichat:conv-pin', { convId, pinned }),
  aiConvGroup: (convId, groupId) => ipcRenderer.invoke('aichat:conv-group', { convId, groupId }),
  aiConvRead: (convId) => ipcRenderer.invoke('aichat:conv-read', { convId }),
  aiChatArtifactList: (convId) => ipcRenderer.invoke('aichat:artifact-list', { convId }),
  aiChatAssetList: () => ipcRenderer.invoke('aichat:asset-list'),
  aiChatProcessList: (convId) => ipcRenderer.invoke('aichat:process-list', { convId }),
  // 新一轮 P0-A：全局搜索（只回投影，渲染层不能指定落盘路径）
  aiChatSearch: (payload) => ipcRenderer.invoke('aichat:search', payload || {}),
  aiChatArtifactPreview: (convId, id, limit) =>
    ipcRenderer.invoke('aichat:artifact-preview', { convId, id, limit }),
  // P3-B：任务包导出 / 导入（路径只由主进程系统对话框产生）
  aiChatPackExport: (convId) => ipcRenderer.invoke('aichat:pack-export', { convId }),
  aiChatPackImport: () => ipcRenderer.invoke('aichat:pack-import', {}),
  // P1-A1：本地提示词技能（写入 / 开关 / 只读预览；不碰执行面）
  aiLocalSkillList: () => ipcRenderer.invoke('aichat:local-skill-list'),
  aiLocalSkillCreate: (payload) => ipcRenderer.invoke('aichat:local-skill-create', payload || {}),
  aiLocalSkillUpdate: (id, payload) =>
    ipcRenderer.invoke('aichat:local-skill-update', { id, ...(payload || {}) }),
  aiLocalSkillRemove: (id) => ipcRenderer.invoke('aichat:local-skill-remove', { id }),
  aiLocalSkillRead: (id) => ipcRenderer.invoke('aichat:local-skill-read', { id }),
  aiLocalSkillSet: (id, enabled) =>
    ipcRenderer.invoke('aichat:local-skill-set', { id, enabled: !!enabled }),
  // P1-A2：专家人设 + 上下文摘要（只读）
  aiPersonaList: () => ipcRenderer.invoke('aichat:persona-list'),
  aiPersonaSet: (id) => ipcRenderer.invoke('aichat:persona-set', { id: id || '' }),
  aiContextState: () => ipcRenderer.invoke('aichat:context-state'),
  aiProjectContext: () => ipcRenderer.invoke('aichat:project-context'),
  aiChatArtifactReview: (convId, id, action, note) =>
    ipcRenderer.invoke('aichat:artifact-review', { convId, id, action, note }),
  // P3-A2：二进制产物文件动作，渲染层只传 artifactId
  aiArtifactOpen: (convId, id) => ipcRenderer.invoke('aichat:artifact-open', { convId, id }),
  aiArtifactOpenFolder: (convId, id) =>
    ipcRenderer.invoke('aichat:artifact-open-folder', { convId, id }),
  aiArtifactSaveFile: (convId, id) =>
    ipcRenderer.invoke('aichat:artifact-save-file', { convId, id }),
  aiChatRollback: (turnIndex, convId) =>
    ipcRenderer.invoke('aichat:rollback', { turnIndex, convId }),
  aiChatCompact: (convId) => ipcRenderer.invoke('aichat:compact', { convId }),
  aiChatDistill: (payload) => ipcRenderer.invoke('aichat:distill', payload || {}),
  aiChatVoiceTranscribe: (payload) => ipcRenderer.invoke('aichat:voice-transcribe', payload || {}),
  // 阶段3/5 长期记忆：本机审阅 / 写入 / 更正 / 召回 / 导入导出，来源由主进程固定
  aiChatMemoryList: (kind) => ipcRenderer.invoke('aichat:memory-list', { kind }),
  aiChatMemorySearch: (query, kind, ranked) =>
    ipcRenderer.invoke('aichat:memory-search', { query, kind, ranked: !!ranked }),
  aiChatMemoryGet: (id) => ipcRenderer.invoke('aichat:memory-get', { id }),
  aiChatMemoryAdd: (kind, text, ttlDays) =>
    ipcRenderer.invoke('aichat:memory-add', { kind, text, ttlDays }),
  aiChatMemoryRecall: (query, kind, limit) =>
    ipcRenderer.invoke('aichat:memory-recall', { query, kind, limit }),
  aiChatMemorySupersede: (id, kind, text, ttlDays) =>
    ipcRenderer.invoke('aichat:memory-supersede', { id, kind, text, ttlDays }),
  aiChatMemoryRemove: (id) => ipcRenderer.invoke('aichat:memory-remove', { id }),
  aiChatMemoryClear: () => ipcRenderer.invoke('aichat:memory-clear'),
  aiChatMemoryPurgeExpired: () => ipcRenderer.invoke('aichat:memory-purge-expired'),
  aiChatMemoryExport: () => ipcRenderer.invoke('aichat:memory-export'),
  aiChatMemoryImport: (payload) => ipcRenderer.invoke('aichat:memory-import', { payload }),
  aiChatMemoryStats: () => ipcRenderer.invoke('aichat:memory-stats'),
  // 阶段4 本地定时自动化：任务只引用已注册技能命令，mutating 仍进确认闸
  automationList: () => ipcRenderer.invoke('automation:list'),
  automationAdd: (job) => ipcRenderer.invoke('automation:add', job),
  automationRemove: (id) => ipcRenderer.invoke('automation:remove', { id }),
  automationToggle: (id, enabled) =>
    ipcRenderer.invoke('automation:toggle', { id, enabled: !!enabled }),
  automationStats: () => ipcRenderer.invoke('automation:stats'),
  automationRun: (id) => ipcRenderer.invoke('automation:run', { id }),
  automationHistory: (id, limit) =>
    ipcRenderer.invoke('automation:history', { id, limit: limit || 10 }),
  aiNotifyState: () => ipcRenderer.invoke('aichat:notify-state'),
  aiNotifySet: (enabled) => ipcRenderer.invoke('aichat:notify-set', { enabled: !!enabled }),
  aiDelegateStop: (runId) => ipcRenderer.invoke('aichat:delegate-stop', { runId }),
  // @ 引用本机文件：只能由用户在本机对话框挑选，渲染层不能凭路径直接读盘
  aiChatLocalList: () => ipcRenderer.invoke('aichat:local-list'),
  aiChatLocalPick: (kind) => ipcRenderer.invoke('aichat:local-pick', { kind }),
  aiChatLocalAdd: (path) => ipcRenderer.invoke('aichat:local-add', { path }),
  aiChatLocalRead: (path) => ipcRenderer.invoke('aichat:local-read', { path }),
  aiChatLocalRemove: (path) => ipcRenderer.invoke('aichat:local-remove', { path }),
  // P7 文件编辑：全文本读取（不截断）与写回原文件，白名单/备份/原子写在主进程校验
  aiChatLocalReadFull: (path) => ipcRenderer.invoke('aichat:local-read-full', { path }),
  aiChatLocalWrite: (payload) => ipcRenderer.invoke('aichat:local-write', payload || {}),
  // S6 工作空间：渲染层只管选择 / 展示，文件内容只经主进程工具层给模型
  aiChatWorkspaceInfo: () => ipcRenderer.invoke('aichat:workspace-info'),
  aiChatWorkspacePick: () => ipcRenderer.invoke('aichat:workspace-pick'),
  aiChatWorkspaceSet: (path) => ipcRenderer.invoke('aichat:workspace-set', { path }),
  aiChatWorkspaceClear: () => ipcRenderer.invoke('aichat:workspace-clear'),
  // docgen：把 AI 回答生成 md / docx / pdf，默认写工作空间；另存路径必须先经系统对话框
  aiChatDocExport: (payload) => ipcRenderer.invoke('aichat:doc-export', payload || {}),
  aiChatDocPickSave: (payload) => ipcRenderer.invoke('aichat:doc-pick-save', payload || {}),
  // 网页截图 → 本地 3D 面板：只写 AI 工作空间，零出网（workspace 域）
  model3dStatus: () => ipcRenderer.invoke('model3d:status'),
  model3dExport: (payload) => ipcRenderer.invoke('model3d:export', payload || {}),
  onAiChatEvent: (h) => on('omnibox:aichat-event', h),
  // --- Task 13：工作模式控制面（ai 域；主进程 work:* 全部经 registerUiHandler）---
  workStart: (input) => ipcRenderer.invoke('work:start', input || {}),
  workState: (runId) => ipcRenderer.invoke('work:state', { runId: String(runId || '') }),
  workPause: (runId) => ipcRenderer.invoke('work:pause', { runId: String(runId || '') }),
  workResume: (runId) => ipcRenderer.invoke('work:resume', { runId: String(runId || '') }),
  workStop: (runId) => ipcRenderer.invoke('work:stop', { runId: String(runId || '') }),
  workApprove: (input) => ipcRenderer.invoke('work:approve', input || {}),
  workReject: (input) => ipcRenderer.invoke('work:reject', input || {}),
  workRollback: (runId) => ipcRenderer.invoke('work:rollback', { runId: String(runId || '') }),
  // 与 onAiChatEvent 共用同一事件流；渲染层只消费 work-event / work-approval / work-state / cli-confirm。
  onWorkEvent: (h) => on('omnibox:aichat-event', h),

  // --- CLI-Anything P2：本机软件清单 + 写操作确认闸 ---
  cliState: () => ipcRenderer.invoke('cli:state'),
  cliApps: () => ipcRenderer.invoke('cli:apps'),
  cliToolList: () => ipcRenderer.invoke('cli:tool-list'),
  cliBundledList: () => ipcRenderer.invoke('cli:bundled-list'),
  // S3a 本地提示词技能：只读发现，不进执行面
  cliLocalSkillsList: () => ipcRenderer.invoke('cli:local-skills-list'),
  // 阶段6 本机技能包：审阅 / 开关 / 导出 / 导入（清单只含启用 id）
  cliSkillPacksList: () => ipcRenderer.invoke('cli:skillpacks-list'),
  cliSkillPacksSet: (id, enabled) => ipcRenderer.invoke('cli:skillpacks-set', { id, enabled }),
  cliSkillPacksExport: () => ipcRenderer.invoke('cli:skillpacks-export'),
  cliSkillPacksImport: (payload) => ipcRenderer.invoke('cli:skillpacks-import', { payload }),
  cliDepsState: () => ipcRenderer.invoke('cli:deps-state'),
  cliDepsInstall: (id) => ipcRenderer.invoke('cli:deps-install', { id }),
  cliToolCall: (target, args) => ipcRenderer.invoke('cli:tool-call', { target, args }),
  cliToolResult: (id) => ipcRenderer.invoke('cli:tool-result', { id }),
  cliPlugins: () => ipcRenderer.invoke('cli:plugins'),
  cliPluginToggle: (id, enabled) =>
    ipcRenderer.invoke('cli:plugin-toggle', { id, enabled: !!enabled }),
  cliMcpList: () => ipcRenderer.invoke('cli:mcp-list'),
  cliMcpAdd: (server) => ipcRenderer.invoke('cli:mcp-add', server),
  cliMcpRemove: (id) => ipcRenderer.invoke('cli:mcp-remove', { id }),
  cliMcpToggle: (id, enabled) => ipcRenderer.invoke('cli:mcp-toggle', { id, enabled: !!enabled }),
  cliMcpConnect: (id) => ipcRenderer.invoke('cli:mcp-connect', { id }),
  cliMcpDisconnect: (id) => ipcRenderer.invoke('cli:mcp-disconnect', { id }),
  cliConfirm: (id, approve, scope, token) =>
    ipcRenderer.invoke('cli:confirm', {
      id,
      approve: !!approve,
      scope: scope === 'session' ? 'session' : 'once',
      token: token ? String(token) : '',
      origin: 'ui',
    }),
  cliReject: (id, reason) => ipcRenderer.invoke('cli:reject', { id, reason }),
  cliHalt: (reason) => ipcRenderer.invoke('cli:halt', { reason }),
  cliResume: () => ipcRenderer.invoke('cli:resume'),
  // --- CLI-Anything P5：安全总闸 + 本机审计复核 ---
  cliSecurityState: () => ipcRenderer.invoke('cli:security-state'),
  cliSecurityFlag: (kind, enabled) =>
    ipcRenderer.invoke('cli:security-flag', { kind, enabled: !!enabled }),
  cliAudit: (limit) => ipcRenderer.invoke('cli:audit', { limit }),
  cliAuditClear: () => ipcRenderer.invoke('cli:audit-clear'),
  cliAuditVerify: () => ipcRenderer.invoke('cli:audit-verify'),
  cliAuditStats: () => ipcRenderer.invoke('cli:audit-stats'),
  cliAuditExport: () => ipcRenderer.invoke('cli:audit-export'),
  cliRollback: (scope) => ipcRenderer.invoke('cli:rollback', { scope }),
  cliRestoreRequest: (scope) => ipcRenderer.invoke('cli:restore-request', { scope }),
  cliRestore: (opts) => ipcRenderer.invoke('cli:restore', opts || {}),

  // --- 多 AI 圆桌：本地模型 / CLI 智能体 / 桌面 Agent 协作讨论 ---
  roundtableState: () => ipcRenderer.invoke('roundtable:state'),
  roundtableSetEnabled: (enabled) =>
    ipcRenderer.invoke('roundtable:set-enabled', { enabled: !!enabled }),
  roundtableGroups: () => ipcRenderer.invoke('roundtable:groups'),
  roundtableGroupNew: (input) => ipcRenderer.invoke('roundtable:group-new', input || {}),
  roundtableGroupSwitch: (input) => ipcRenderer.invoke('roundtable:group-switch', input || {}),
  roundtableGroupRename: (input) => ipcRenderer.invoke('roundtable:group-rename', input || {}),
  roundtableGroupRemove: (input) => ipcRenderer.invoke('roundtable:group-remove', input || {}),
  roundtableConfig: (patch) => ipcRenderer.invoke('roundtable:config', patch || {}),
  roundtableAdd: (participant) => ipcRenderer.invoke('roundtable:add', participant || {}),
  roundtableRemove: (input) => ipcRenderer.invoke('roundtable:remove', input || {}),
  roundtableProfile: (input) => ipcRenderer.invoke('roundtable:profile', input || {}),
  roundtableStart: (opts) => ipcRenderer.invoke('roundtable:start', opts || {}),
  roundtableStop: () => ipcRenderer.invoke('roundtable:stop'),
  roundtablePause: (input) => ipcRenderer.invoke('roundtable:pause', input || {}),
  roundtableResume: (input) => ipcRenderer.invoke('roundtable:resume', input || {}),
  roundtableTasks: (input) => ipcRenderer.invoke('roundtable:tasks', input || {}),
  roundtableTask: (input) => ipcRenderer.invoke('roundtable:task', input || {}),
  roundtableClear: () => ipcRenderer.invoke('roundtable:clear'),
  roundtableAnswer: (id, text, group) =>
    ipcRenderer.invoke('roundtable:answer', { id, text, group }),
  roundtableUserSay: (input) =>
    ipcRenderer.invoke(
      'roundtable:user-say',
      typeof input === 'string' ? { text: input } : input || {},
    ),
  roundtableConnectText: () => ipcRenderer.invoke('roundtable:connect-text'),
  roundtableCopyConnect: () => ipcRenderer.invoke('roundtable:copy-connect'),
  onRoundtableState: (h) => on('omnibox:roundtable-state', h),

  // --- 学生工作台：A-01 模板 / A-03 交付物区 / A-04 轨迹 / S5-3 综述流水线 ---
  wbTemplates: () => ipcRenderer.invoke('workbench:templates'),
  wbTemplate: (id) => ipcRenderer.invoke('workbench:template', { id }),
  wbTemplateApply: (input) => ipcRenderer.invoke('workbench:template-apply', input || {}),
  wbArtifactAdd: (input) => ipcRenderer.invoke('workbench:artifact-add', input || {}),
  wbArtifactAttach: (id, input) =>
    ipcRenderer.invoke('workbench:artifact-attach', { id, ...(input || {}) }),
  wbArtifactList: (opts) => ipcRenderer.invoke('workbench:artifact-list', opts || {}),
  wbArtifactGet: (id) => ipcRenderer.invoke('workbench:artifact-get', { id }),
  wbArtifactVersions: (id) => ipcRenderer.invoke('workbench:artifact-versions', { id }),
  wbArtifactVersion: (id, version) =>
    ipcRenderer.invoke('workbench:artifact-version', { id, version }),
  wbArtifactPreview: (id, limit) => ipcRenderer.invoke('workbench:artifact-preview', { id, limit }),
  wbArtifactExport: (id) => ipcRenderer.invoke('workbench:artifact-export', { id }),
  wbArtifactReview: (id, action, input) =>
    ipcRenderer.invoke('workbench:artifact-review', { id, action, ...(input || {}) }),
  wbArtifactRemove: (id, confirmId) =>
    ipcRenderer.invoke('workbench:artifact-remove', { id, confirmId }),
  wbTraceQuery: (artifactId, limit) =>
    ipcRenderer.invoke('workbench:trace-query', { artifactId, limit }),
  wbTraceList: () => ipcRenderer.invoke('workbench:trace-list'),
  wbTraceVerify: () => ipcRenderer.invoke('workbench:trace-verify'),
  wbTraceCorrect: (edgeId, patch) =>
    ipcRenderer.invoke('workbench:trace-correct', { edgeId, patch }),
  wbReviewRun: (input) => ipcRenderer.invoke('workbench:review-run', input || {}),
  wbReviewCsv: (rows) => ipcRenderer.invoke('workbench:review-csv', { rows: rows || [] }),

  // --- D0-04 桌面操作受控控制面：默认关闭，急停/审计/状态 ---
  desktopState: () => ipcRenderer.invoke('desktop:state'),
  desktopEnable: (enabled) => ipcRenderer.invoke('desktop:enable', { enabled: !!enabled }),
  desktopRun: (task) => ipcRenderer.invoke('desktop:run', task || {}),
  desktopConfirm: (id, approve) =>
    ipcRenderer.invoke('desktop:confirm', { id, approve: !!approve }),
  desktopReject: (reason) => ipcRenderer.invoke('desktop:reject', { reason }),
  desktopStop: (reason) => ipcRenderer.invoke('desktop:stop', { reason }),
  desktopResume: () => ipcRenderer.invoke('desktop:resume'),
  desktopAudit: (limit) => ipcRenderer.invoke('desktop:audit', { limit }),
  onDesktopState: (h) => on('omnibox:desktop-state', h),

  // --- 性能采样：仅 OMNIBOX_PERF=1 时采集，普通启动零开销 ---
  perfEnabled: () => ipcRenderer.invoke('perf:enabled'),
  perfFrame: (sample) => ipcRenderer.send('perf:frame', sample),

  // 下载控制：action ∈ pause|resume|cancel|retry|open|reveal；open/reveal 传 { path }
  downloadControl: (action, id, extra) =>
    ipcRenderer.invoke('download:' + action, { id, ...extra }),

  // --- 账号与档案：档案注册表在渲染层（localStorage），身份/同步在主进程 ---
  // 令牌只进不出：这里没有 getToken，渲染层永远拿不到明文。
  accountStatus: () => ipcRenderer.invoke('account:status'),
  accountSetToken: (token) => ipcRenderer.invoke('account:setToken', { token }),
  accountClearToken: () => ipcRenderer.invoke('account:clearToken'),
  accountSync: (snapshot) => ipcRenderer.invoke('account:sync', { snapshot }),

  // --- 页面缩放：档位由主进程钳制，UI 只传 delta / percent / level ---
  zoomGet: () => ipcRenderer.invoke('zoom:get'),
  zoomBy: (delta) => ipcRenderer.invoke('zoom:by', { delta }),
  zoomSet: (patch) => ipcRenderer.invoke('zoom:set', patch || {}),
  zoomReset: () => ipcRenderer.invoke('zoom:reset'),
  // 主进程在快捷键 / 滚轮 / 切标签 / 导航后回推最新档位
  onZoomChanged: (h) => on('omnibox:zoom-changed', h),

  // 开发者工具：仅 UI 可用，作用于当前活动标签；内容视图不暴露这个 API
  toggleDevTools: () => ipcRenderer.invoke('devtools:toggle'),

  // --- 地址栏联网建议：默认离线零请求，配置与请求都走主进程受控代理 ---
  suggestQuery: (input) => ipcRenderer.invoke('suggest:query', { input }),
  suggestStatus: () => ipcRenderer.invoke('suggest:status'),
  suggestConfigure: (patch) => ipcRenderer.invoke('suggest:configure', patch || {}),

  // --- AI 项目群自动化任务管理者：时长窗口 + 双通道派单 + 模型验收 + 到点总结 ---
  // key / admin 令牌 / 端点都不经这里，只有归因与状态；人工只能否决，通过由模型验收
  managerStart: (input) => ipcRenderer.invoke('manager:start', input || {}),
  managerMembers: () => ipcRenderer.invoke('manager:members'),
  // 准则查看 / 项目规则沉淀（第三、四层）；默认只读，add 才写 userData/creed/rules.json
  managerCreed: (input) => ipcRenderer.invoke('manager:creed', input || {}),
  managerDistill: (input) => ipcRenderer.invoke('manager:distill', input || {}),
  managerMemberAdd: (input) => ipcRenderer.invoke('manager:member-add', input || {}),
  managerMemberRemove: (input) => ipcRenderer.invoke('manager:member-remove', input || {}),
  managerStatus: () => ipcRenderer.invoke('manager:status'),
  managerSummary: () => ipcRenderer.invoke('manager:summary'),
  managerStop: (reason, mode) => ipcRenderer.invoke('manager:stop', { reason, mode }),
  managerApprove: (input) => ipcRenderer.invoke('manager:approve', input || {}),
  managerOpenReport: () => ipcRenderer.invoke('manager:open-report'),
  onManagerEvent: (h) => on('omnibox:manager-event', h),

  // --- AI 驾驶当前页上下文：只读摘要，经主进程守卫，供侧栏展示 ---
  agentContext: () => ipcRenderer.invoke('agent:context'),

  // --- P3 匿名崩溃上报：本地留痕默认开，外发必须用户显式同意 ---
  crashStatus: () => ipcRenderer.invoke('crash:status'),
  crashConfigure: (patch) => ipcRenderer.invoke('crash:configure', patch || {}),
  crashList: (limit) => ipcRenderer.invoke('crash:list', { limit: Number(limit) || 20 }),
  crashFlush: () => ipcRenderer.invoke('crash:flush'),
  crashClear: () => ipcRenderer.invoke('crash:clear'),

  // --- 匿名使用统计：默认关闭，只在本机累计次数与活跃天数，不含任何页面内容 ---
  statsStatus: () => ipcRenderer.invoke('stats:status'),
  statsConfigure: (patch) => ipcRenderer.invoke('stats:configure', patch || {}),
  statsHit: (module) => ipcRenderer.invoke('stats:hit', { module: String(module || '') }),
  statsFlush: () => ipcRenderer.invoke('stats:flush'),
  statsClear: () => ipcRenderer.invoke('stats:clear'),

  // --- P3 灰度开关：只读状态 + 用户覆盖，均经主进程守卫 ---
  flagsStatus: () => ipcRenderer.invoke('flags:status'),
  flagsSetOverride: (key, value) =>
    ipcRenderer.invoke('flags:set-override', { key, value: value === null ? null : !!value }),
  flagsResetOverrides: () => ipcRenderer.invoke('flags:reset-overrides'),

  // --- 学术增强（S 线）：默认关；状态/开关/回滚/卡片全经主进程来源守卫 ---
  // 知网伴随 P0：只读当前页元数据（title/url/正文/文献 meta），零外发
  scholarPageMeta: () => ipcRenderer.invoke('scholar:page-meta'),
  // 主动选择导入：按 tabId 批量只读已打开的学术页元数据，零外发
  scholarPageMetaBatch: (tabIds) => ipcRenderer.invoke('scholar:page-meta-batch', { tabIds }),
  scholarStatus: () => ipcRenderer.invoke('scholar:status'),
  scholarFormatCitation: (record, style) =>
    ipcRenderer.invoke('scholar:format-citation', { record, style }),
  scholarEnable: (enabled) => ipcRenderer.invoke('scholar:enable', { enabled: !!enabled }),
  scholarRollback: () => ipcRenderer.invoke('scholar:rollback', {}),
  scholarAudit: (limit) => ipcRenderer.invoke('scholar:audit', { limit }),
  scholarCard: (identifier, enrich) =>
    ipcRenderer.invoke('scholar:card', { identifier, enrich: !!enrich }),
  scholarCardFromText: (text, enrich) =>
    ipcRenderer.invoke('scholar:card-from-text', { text, enrich: !!enrich }),
  scholarCardFromSelection: (identifier, url) =>
    ipcRenderer.invoke('scholar:card-from-selection', {
      identifier: String(identifier || '').slice(0, 200),
      url: String(url || '').slice(0, 2000),
    }),
  scholarSearch: (query, opts) =>
    ipcRenderer.invoke('scholar:search', {
      query,
      limit: opts && opts.limit,
      offset: opts && opts.offset,
    }),

  // --- S3 本地文献库（local-first，写操作需精确 confirmId） ---
  libraryList: (opts) => ipcRenderer.invoke('library:list', opts || {}),
  // Task 9：本地论文 + 可选笔记全文检索；只读、零外发，includeNotes 必须显式打开
  librarySearch: ({ query, includeNotes, limit } = {}) =>
    ipcRenderer.invoke('library:search', {
      query: String(query || '').slice(0, 120),
      includeNotes: includeNotes === true,
      limit: Number(limit) || undefined,
    }),
  libraryAdd: (card, tags) => ipcRenderer.invoke('library:add', { card, tags }),
  libraryUpdate: (id, patch) => ipcRenderer.invoke('library:update', { id, patch }),
  libraryTagAdd: (id, tag) => ipcRenderer.invoke('library:tag-add', { id, tag }),
  libraryTagRemove: (id, tag) =>
    ipcRenderer.invoke('library:tag-remove', { id, tag, confirmId: id }),
  libraryNoteAdd: (id, text, anchor) =>
    ipcRenderer.invoke('library:note-add', { id, text, anchor }),
  libraryNoteRemove: (id, noteId) =>
    ipcRenderer.invoke('library:note-remove', { id, noteId, confirmId: id }),
  libraryRemove: (id) => ipcRenderer.invoke('library:remove', { id, confirmId: id }),
  libraryVerifyFiles: () => ipcRenderer.invoke('library:verify-files'),
  libraryAttachPdf: (id) => ipcRenderer.invoke('library:attach-pdf', { id }),
  libraryExport: (format, ids) => ipcRenderer.invoke('library:export', { format, ids }),
  libraryImportBib: () => ipcRenderer.invoke('library:import-bib', {}),
  libraryDuplicates: () => ipcRenderer.invoke('library:duplicates', {}),
  libraryMerge: (primaryId, duplicateIds) =>
    ipcRenderer.invoke('library:merge', { primaryId, duplicateIds, confirmId: primaryId }),

  // --- S4 论文阅读与问答（PDF 只在主进程解析，锚点由渲染层渲染） ---
  scholarPaperOpen: (id) => ipcRenderer.invoke('scholar:paper-open', { id }),
  scholarPaperAsk: (id, question, history) =>
    ipcRenderer.invoke('scholar:paper-ask', { id, question, history }),
  scholarPaperCiteCheck: (id, answer) =>
    ipcRenderer.invoke('scholar:paper-cite-check', { id, answer }),
  scholarPaperInvalidate: (id) => ipcRenderer.invoke('scholar:paper-invalidate', { id }),
  scholarGlossaryList: () => ipcRenderer.invoke('scholar:glossary-list', {}),
  scholarGlossaryAdd: (term, translation) =>
    ipcRenderer.invoke('scholar:glossary-add', { term, translation }),
  scholarGlossaryRemove: (term) => ipcRenderer.invoke('scholar:glossary-remove', { term }),
};

// Task 10：12 个顶层键 = 4 元信息 + 7 域 + legacy（旧平铺别名，只减不增）。
contextBridge.exposeInMainWorld('omnibox', buildFacadeApi(flat));
