'use strict';

/**
 * 渲染层纯函数（转义 / 域名 / 高亮 / 体积 / 下载筛选）已抽到 app/ui-pure.cjs。
 * 这里只保留同名包装：调用点、门禁断言、调试时的函数名都不变。
 */
// Task 10：IPC 门面。旧平铺键由 window.omnibox.legacy 投影，调用点统一走 omni。
// facade 缺失时退回原始 omnibox，保证 UI 与旧版 preload 仍可组合运行。
const MB_OMNI = window.MB_OMNI;
const omni = MB_OMNI ? MB_OMNI.create(window.omnibox) : window.omnibox || {};
// 自检 / 真机脚本在 UI 页面里通过 window.omni 调用同一 facade（window.omnibox 顶层仍是 12 键）。
window.omni = omni;
const MB_PURE = window.MB_PURE;
const MB_ACCOUNTS = window.MB_ACCOUNTS;
const MB_SEARCH = window.MB_SEARCH;
const MB_WORKSPACE = window.MB_WORKSPACE;
const MB_AI_SIDE = window.MB_AI_SIDE;
const MB_AI_UI = window.MB_AI_UI;
const MB_SKINS = window.MB_SKINS;

/* ==================== 1. 常量与配置 ==================== */
/**
 * 本地存储键：标签页、书签、历史、设置与快捷入口全部保存在这里。
 *
 * 多窗口隔离：两个窗口若共用同一个键，后保存的会覆盖前一个，
 * 表现为「在 A 窗口开的新标签，到 B 窗口点了别的就消失」。
 * 这里按「窗口序号」加后缀：主窗口沿用原键（向后兼容既有用户数据），
 * 后续窗口用 `#w2`、`#w3`……
 *
 * 窗口序号由主进程注入（window.__MB_WINDOW_ID__），Web 模式恒为 0 即主键。
 */
const MB_WINDOW_ID = (() => {
  try {
    // 主窗口 windowId=1 → 用主键（0 表示"主键"）；其余窗口 2、3… → 带后缀
    const v = Number(window.omnibox && omni.windowId);
    if (!Number.isFinite(v) || v <= 1) return 0;
    return v;
  } catch (_) {
    return 0;
  }
})();
/**
 * 档案注册表：默认档案沿用 'mini-browser.v1' 原键，老用户数据原地可读。
 * 新档案用 'mini-browser.v1#p-<id>'，再叠加窗口后缀。
 * 注册表本身存放在独立键里，与业务数据完全分离。
 */
const acc = MB_ACCOUNTS;
let profileRegistry = null;
function loadProfileRegistry() {
  if (!acc) return null;
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(acc.REGISTRY_KEY) || 'null');
  } catch (_) {
    raw = null;
  }
  profileRegistry = acc.normalizeRegistry(raw, new Date().toISOString());
  // 首次启动把归一化结果写回，后续切换都改这里
  try {
    localStorage.setItem(acc.REGISTRY_KEY, JSON.stringify(profileRegistry));
  } catch (_) {}
  return profileRegistry;
}
function saveProfileRegistry(reg) {
  profileRegistry = reg;
  try {
    localStorage.setItem(acc.REGISTRY_KEY, JSON.stringify(reg));
  } catch (_) {}
}
function activeProfileId() {
  return profileRegistry ? profileRegistry.activeId : acc.DEFAULT_ID;
}
function currentStorageKey() {
  if (!acc) return MB_WINDOW_ID > 0 ? 'mini-browser.v1#w' + MB_WINDOW_ID : 'mini-browser.v1';
  return acc.withWindowSuffix(acc.currentKey(profileRegistry), MB_WINDOW_ID);
}
loadProfileRegistry();
const STORAGE_KEY = currentStorageKey();

// 默认搜索引擎（设置面板中可切换，也支持自定义引擎）
// alias：地址栏前缀快捷切换，如「g 猫咪」「bd 天气」「ddg news」
// 带 %s 的 query 会替换 %s 为编码后的关键词；否则在末尾追加。
const SEARCH_ENGINES = {
  bing: { name: '必应', query: 'https://www.bing.com/search?q=', alias: 'b', icon: 'B' },
  baidu: { name: '百度', query: 'https://www.baidu.com/s?wd=', alias: 'bd', icon: '百' },
  google: { name: '谷歌', query: 'https://www.google.com/search?q=', alias: 'g', icon: 'G' },
  sogou: { name: '搜狗', query: 'https://www.sogou.com/web?query=', alias: 'sg', icon: '搜' },
  duckduckgo: { name: 'DuckDuckGo', query: 'https://duckduckgo.com/?q=', alias: 'ddg', icon: 'D' },
  yahoo: { name: '雅虎', query: 'https://search.yahoo.com/search?p=', alias: 'y', icon: 'Y' },
  brave: { name: 'Brave', query: 'https://search.brave.com/search?q=', alias: 'br', icon: '⚡' },
  yandex: { name: 'Yandex', query: 'https://yandex.com/search/?text=', alias: 'yx', icon: 'Я' },
  ecosia: { name: 'Ecosia', query: 'https://www.ecosia.org/search?q=', alias: 'ec', icon: '🌿' },
};

/** 合并内置 + 自定义引擎；自定义引擎按 key 覆盖内置 */
function allEngines() {
  const out = Object.assign({}, SEARCH_ENGINES);
  (state.settings.customEngines || []).forEach((e) => {
    if (e && e.key && e.query) {
      out[e.key] = {
        name: e.name || e.key,
        query: e.query,
        alias: e.alias || '',
        icon: e.icon || (e.name || e.key).slice(0, 1) || '🔍',
        custom: true,
      };
    }
  });
  return out;
}

/** alias（小写）-> 引擎 key 映射（内置 + 自定义） */
function aliasMap() {
  const m = {};
  const engines = allEngines();
  for (const key of Object.keys(engines)) {
    const a = String(engines[key].alias || '').toLowerCase();
    if (a) m[a] = key;
  }
  return m;
}

/** 构造某引擎的搜索地址：query 含 %s 则替换，否则末尾追加 */
function engineUrl(engine, query) {
  const q = encodeURIComponent(query);
  if (engine.query.includes('%s')) return engine.query.replace('%s', q);
  return engine.query + q;
}

/** 地址栏前缀快捷切换：识别「alias 关键词」或「!alias 关键词」，返回 { key, query } 或 null */
function parseEnginePrefix(input) {
  const s = String(input || '').trim();
  const m = s.match(/^(!?)([a-zA-Z][\w-]*)\s+(.+)$/);
  if (!m) return null;
  const token = m[2].toLowerCase();
  const query = m[3];
  // 仅当 token 是已知 alias 时才拦截，避免误伤正常搜索（如「gmail 登录」）
  if (aliasMap()[token]) return { key: aliasMap()[token], query };
  return null;
}

/** 根据地址栏输入推断要用的引擎（含前缀切换）：返回引擎对象或 null */
function engineForInput(input) {
  const p = parseEnginePrefix(input);
  if (!p) return null;
  return allEngines()[p.key] || null;
}

// 起始页默认快捷入口（用户可增删，保存在 localStorage）
const DEFAULT_SHORTCUTS = [
  { title: '哔哩哔哩', url: 'https://www.bilibili.com' },
  { title: '知乎', url: 'https://www.zhihu.com' },
  { title: '微博', url: 'https://weibo.com' },
  { title: 'GitHub', url: 'https://github.com' },
  { title: '豆瓣', url: 'https://www.douban.com' },
  { title: '维基百科', url: 'https://zh.wikipedia.org' },
];

// iframe 超过该时长仍未触发 load → 判定为加载失败/禁止内嵌（毫秒）
const LOAD_TIMEOUT = 8000;
// 代理加载的服务端抓取超时 30s + 余量：慢链路（CN→GitHub 整页 ~20s）需要更长等待
const PROXY_LOAD_TIMEOUT_MS = 40000;
// load 触发过快（小于该值）通常意味着加载的是浏览器错误页 → 判定为可能被拦截（毫秒）
const SUSPECT_FAST_LOAD = 650;

// 浏览历史最多保留的条数
// 浏览历史上限：300 条在天天使用下大约只覆盖一周，提到 5000（UI 已按天分组，量不再是问题）
const HISTORY_LIMIT = 5000;
/* V2b 页面状态：读取时补默认 unread（旧数据天然兼容），不写盘迁移。
   写入统一走 markPageStatus，关联键是当前活动标签 URL（用户已确认接受多标签误标风险）。 */
const PAGE_STATUSES = ['unread', 'reading', 'summarized', 'cited', 'archived'];
const PAGE_STATUS_LABEL = {
  unread: '未读',
  reading: '阅读中',
  summarized: '已总结',
  cited: '已引用',
  archived: '已归档',
};
const normalizePageStatus = (s) => (PAGE_STATUSES.includes(s) ? s : 'unread');

/* 配色主题：只换色板，不改深浅模式；id 必须与 app.css 的 [data-skin='...'] 一致。
   设置页与起始页的圆点预览直接读这里的 sw1/sw2，新增配色只改这一处 + CSS 一段。 */
const SKINS = {
  default: { name: '原版', sw1: '#4da3ff', sw2: '#2ee6b6' },
  argentina: { name: '阿根廷', sw1: '#74acdf', sw2: '#f6b40e' },
  aurora: { name: '极光', sw1: '#35e0c8', sw2: '#7cc8ff' },
  dusk: { name: '暮紫', sw1: '#a78bfa', sw2: '#ff8ab0' },
  'aurora-page': { name: 'AURORA', sw1: '#4fa8ff', sw2: '#79e3ff' },
  swiss: { name: '网格宣言', sw1: '#E03C31', sw2: '#1A1A1A' },
  glitch: { name: '故障频道', sw1: '#00E5FF', sw2: '#FF2BD6' },
  ink: { name: '留白帖', sw1: '#A63A2B', sw2: '#2B2B26' },
  pixel: { name: '像素驿站', sw1: '#39FF14', sw2: '#FFB000' },
  jelly: { name: '果冻泳池', sw1: '#7B5CFF', sw2: '#FF4FA3' },
  moss: { name: '苔原呼吸', sw1: '#7FB685', sw2: '#D9A441' },
  air: { name: '空气层', sw1: '#4C7DFF', sw2: '#8FE3FF' },
  brass: { name: '黄铜弥撒', sw1: '#D4A94E', sw2: '#6E1F24' },
  star: { name: '星轨观测站', sw1: '#8FD3FF', sw2: '#6C5CE7' },
  neonfox: { name: '霓虹神狐', sw1: '#FF3CAC', sw2: '#00E5FF' },
  magiclib: { name: '魔法书库', sw1: '#C9A24B', sw2: '#1F3A32' },
  deepsea: { name: '深海回声', sw1: '#3FA9C9', sw2: '#FF8E8E' },
  sakura: { name: '樱花通学路', sw1: '#FFC2D4', sw2: '#A9D8F5' },
  pixelpub: { name: '像素勇者酒馆', sw1: '#6FCF4A', sw2: '#E8893A' },
  bento: { name: '便当盒', sw1: '#D94728', sw2: '#1F7A63' },
  glass: { name: '玻璃拟态', sw1: '#7DE9FF', sw2: '#8D8CFF' },
  ainative: { name: 'AI 原生', sw1: '#4F4FD8', sw2: '#6F6A58' },
  brutal: { name: '新粗野', sw1: '#FFE14D', sw2: '#FF4D3D' },
  clay: { name: '黏土拟态', sw1: '#F58A9B', sw2: '#A8D8C8' },
  materialyou: { name: '动态色彩', sw1: '#6750A4', sw2: '#7BD0C8' },
  spatial: { name: '空间感', sw1: '#C6A8FF', sw2: '#74E0FF' },
  editorial: { name: '编辑极简', sw1: '#C84630', sw2: '#1A1918' },
  neon: { name: '暗黑霓虹', sw1: '#00F0FF', sw2: '#FF2BD6' },
  motion: { name: '动效叙事', sw1: '#D8411F', sw2: '#335CFF' },
};

/* ==================== 2. 状态与持久化 ==================== */
const state = {
  tabs: [], // 标签页：{id, url, kind, title, hist, histIdx, ...运行时字段}
  activeId: null, // 当前激活标签页 id
  settings: {
    engine: 'bing', // 默认搜索引擎
    openInNew: false, // 是否在新标签页打开链接（影响起始页/书签）
    theme: 'dark', // 主题：dark / light
    skin: 'default', // 配色主题：default / argentina / aurora / dusk（与深浅正交）
    tabLayout: 'horizontal', // 标签栏布局：horizontal（顶部）/ vertical（左侧）
    customEngines: [], // 自定义搜索引擎：[{key,name,query,alias,icon}]
    grabberEnabled: false, // 资源拷贝开关（UI 缓存；真实值以主进程 userData/grabber.json 为准）
  },
  // 标签组：[{id,name,color,collapsed}]；成员关系存在 tab.groupId，删除组时自动解绑
  groups: [],
  bookmarks: [], // 书签：[{url,title,time}]
  history: [], // 浏览历史：[{url,title,time}]，最新的在前
  shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })), // 起始页快捷入口
  downloads: [], // 下载历史（已完成/失败）：[{id,filename,path,url,total,state,time}]
  grabberItems: [], // 资源拷贝记录：[{id,filename,url,kind,host,state,path,size,downloadId,time}]
};

/** 标签组调色板：固定值，避免从存档里读任意 CSS 字符串 */
const GROUP_COLORS = ['#7c9cff', '#57c7a3', '#f2b366', '#e879a8', '#a98bff'];

const GRABBER_LIMIT = 60;
const GRABBER_STATE_LABEL = {
  starting: '准备中',
  progressing: '下载中',
  paused: '已暂停',
  interrupted: '已中断',
  completed: '已保存',
  failed: '失败',
  cancelled: '已取消',
};
/** 主进程配置缓存（保存目录等）；面板打开时会再拉一次最新值 */
let grabberConfigCache = { enabled: false, picker: true, dir: '' };

/** P3 运行时状态：不进 localStorage，避免把上报配置与分桶结果混进用户档案快照 */
let p3State = { crash: null, flags: [], installHash: '' };

// 下载实时状态（内存，不持久化）：id -> {id,filename,path,url,received,total,speed,state,startTime}
const liveDownloads = new Map();

// 运行时 iframe 容器：tabId -> iframe（iframe 不持久化，恢复标签时重新加载）
const frames = new Map();
// 内核弹窗 targetId -> 已为其创建过 UI 标签（防止多会话重复收到 newtab 时重复开标签）
const claimedKernelTargets = new Set();

/* ==================== 4.5 Electron 真浏览器模式（渲染载体适配层） ====================
 * 存在 window.omnibox（preload 注入）时，渲染载体从 iframe 换成 WebContentsView：
 * 网页由主进程的真 Chromium 渲染，登录/SPA/支付/WebSocket 全部原生可用。
 * Web 模式（浏览器直接打开 index.html）行为完全不变，两条路径互不干扰。
 */
const IS_ELECTRON = !!(window.omnibox && omni.isElectron);
/**
 * Web 完整模式（默认）：/app 不再用 iframe 承载第三方页面，
 * 而是由服务端真实 Chromium 渲染（原始 origin 保留），这里只做投屏与输入转发。
 * - /app            完整模式（真浏览器内核）
 * - /app?kernel=1   同完整模式（保留给验证脚本/书签）
 * - /app?legacy=1   回退到旧的 iframe + /proxy 只读路径
 * Electron 路径完全不受影响（window.omnibox 存在时优先）。
 */
const IS_KERNEL =
  !IS_ELECTRON &&
  location.protocol.startsWith('http') &&
  new URLSearchParams(location.search).get('legacy') !== '1';

if (IS_KERNEL) {
  // 遥控器脚本是异步加载的：先放一个调用桩，加载完成后由脚本消费队列
  const kernelQueue = [];
  if (!window.remoteKernel) {
    window.remoteKernel = {
      ready: false,
      _q: kernelQueue,
      navigate: (...a) => kernelQueue.push(['navigate', ...a]),
      activate: (...a) => kernelQueue.push(['activate', ...a]),
      show: (...a) => kernelQueue.push(['show', ...a]),
      close: (...a) => kernelQueue.push(['close', ...a]),
      back: (...a) => kernelQueue.push(['back', ...a]),
      forward: (...a) => kernelQueue.push(['forward', ...a]),
      reload: (...a) => kernelQueue.push(['reload', ...a]),
      resize: (...a) => kernelQueue.push(['resize', ...a]),
      on: (...a) => kernelQueue.push(['on', ...a]),
    };
  }
  const ks = document.createElement('script');
  ks.src = '/kernel.js';
  ks.async = true;
  document.head.appendChild(ks);

  const bindKernel = setInterval(() => {
    if (!window.remoteKernel || !window.remoteKernel.on || window.remoteKernel._q) return;
    clearInterval(bindKernel);
    const k = window.remoteKernel;
    k.on('ready', () => toast('浏览器内核已就绪'));
    k.on('disconnected', () => toast('内核连接断开，正在重连…'));
    k.on('title', ({ tabId, title }) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (!tab || !title) return;
      tab.title = title;
      tab.loading = false;
      renderTabs();
      saveState();
    });
    k.on('url', ({ tabId, url }) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (!tab || !url || url === 'about:blank') return;
      tab.url = url;
      tab.kind = 'page';
      tab.loading = true;
      if (tab.id === state.activeId) syncChrome();
      renderTabs();
      saveState();
    });
    k.on('fail', ({ desc }) => {
      const tab = activeTab();
      if (tab) tab.loading = false;
      toast('页面加载失败：' + (desc || '未知原因'));
      renderTabs();
    });
    // window.open / target=_blank：认领同一个 Chromium target，保留 opener 关系（OAuth 关键）
    k.on('newtab', ({ url, targetId }) => {
      if (!url || !/^https?:\/\//i.test(url)) return;
      // 同一弹窗可能被多个内核会话重复广播 newtab：用 targetId 去重，只开一个 UI 标签
      if (targetId && claimedKernelTargets.has(targetId)) return;
      const tab = createTab({ url, kind: 'page', activate: true });
      if (targetId) {
        tab.kernelTargetId = targetId;
        claimedKernelTargets.add(targetId);
      }
      recordHistory(url, hostOf(url));
    });
    // 页面自己关掉弹窗（如 GitHub OAuth 弹窗 window.close）：内核回传 tabClosed，
    // 这里关掉对应的 UI 标签，避免它成孤儿、站点又反复重开弹窗。
    k.on('tabClosed', ({ targetId }) => {
      if (!targetId) return;
      const tab = state.tabs.find((t) => t.kernelTargetId === targetId);
      if (!tab) return;
      claimedKernelTargets.delete(targetId);
      // 真实 target 已由内核销毁，标记后再 closeTab 即可跳过回环调用内核 close
      tab.__kernelClosing = true;
      closeTab(tab.id);
    });
  }, 40);
}

/** 内容区矩形（CSS 像素，相对窗口左上角）：原生视图按它定位。
 *  用 getElementById 而非 $：本段代码位于 $ 声明之前（TDZ），函数体惰性求值才安全。 */
function stageBoundsNow() {
  const stage = document.getElementById('stage');
  if (!stage) return { x: 0, y: 0, width: 0, height: 0 };
  const r = stage.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

/**
 * 内容区让位判断：**唯一**决定「原生视图怎么给 UI 让位」的地方。
 *
 * WebContentsView 是原生层，永远盖在 UI 之上，CSS z-index 对它无效，所以：
 *  - 抽屉 / 弹窗 / 失败卡 / 崩溃卡：整块覆盖内容区 → 隐藏原生视图；
 *  - 查找条：只占内容区顶部一条 → 视图整体下移并缩掉这条高度，页面在剩余区域内重排。
 * 新增任何浮层都必须登记在这里，否则会被网页盖住。
 *
 * 单位：全部用 CSS 像素（= Electron 的 DIP，也是 setBounds 的入参口径）。
 * 本机 devicePixelRatio=2.5 时 1 DIP = 2.5 物理像素，但 setBounds 不接收物理像素，
 * 因此**不能**乘 DPR，否则会把视图缩成一条或缩过头。
 */
function contentLayoutNow() {
  const base = stageBoundsNow();
  if (!IS_ELECTRON) return { bounds: base, hidden: false };
  const el = (id) => document.getElementById(id);
  const drawerOpen = !!(el('drawer') && !el('drawer').hidden);
  const modalOpen = !!(el('modalRoot') && !el('modalRoot').hidden);
  // L7：产物预览浮层覆盖内容区，必须与弹窗同款隐藏原生视图，否则会被网页盖住
  const previewOpen = !!(el('aiPreviewRoot') && !el('aiPreviewRoot').hidden);
  const fallbackOpen = !!(el('fallback') && !el('fallback').hidden);
  // 账号栏 / 缩放菜单 / 更多工具面板悬浮在内容区之上，需隐藏原生 BrowserView 才能盖住网页
  const accountOpen = !!(el('accountPopover') && !el('accountPopover').hidden);
  const zoomOpen = !!(el('zoomMenu') && !el('zoomMenu').hidden);
  const toolMoreOpen = !!(el('toolMoreMenu') && !el('toolMoreMenu').hidden);
  // AI 对话全屏：侧栏铺满内容区，原生视图必须整块隐藏（CSS opacity 对原生层无效）。
  // 必须与 ai-chat-fullscreen class 同步，否则侧栏可见但网页仍盖在上面。
  const aiFullscreen =
    document.body.classList.contains('ai-chat-fullscreen') &&
    !!(el('chatSide') && !el('chatSide').hidden);
  // 学术工作台全屏主页：整块铺满内容区，原生视图同样必须隐藏。
  // 用 DOM 实测而非闭包状态，避免初始化早期读取未提升的 let 变量。
  const wbHome = !!(el('wbHome') && !el('wbHome').hidden);
  if (
    drawerOpen ||
    modalOpen ||
    previewOpen ||
    fallbackOpen ||
    accountOpen ||
    zoomOpen ||
    toolMoreOpen ||
    aiFullscreen ||
    wbHome
  )
    return { bounds: base, hidden: true };

  // AI 侧栏只占内容区右侧一条：原生视图缩掉这条宽度，页面在剩余区域重排，
  // 而不是整块隐藏——这样「边看页面边看 AI 上下文」才成立。
  const side = el('agentSide');
  let sideW = 0;
  if (side && !side.hidden) {
    const w = Math.round(side.getBoundingClientRect().width);
    if (w > 0 && w < base.width) sideW += w;
  }
  // 内置 AI 对话侧栏同款让位：网页在左、对话在右（Tabbit Chat 布局）
  const chatSide = el('chatSide');
  if (chatSide && !chatSide.hidden) {
    const w = Math.round(chatSide.getBoundingClientRect().width);
    if (w > 0 && sideW + w < base.width) sideW += w;
  }
  // 知网伴随侧栏：与 AI 两侧栏同款让位（开启时已互斥关闭 AI 侧栏，见 openWorkbenchCompanion）
  const wbCompanion = el('wbCompanion');
  if (wbCompanion && !wbCompanion.hidden) {
    const w = Math.round(wbCompanion.getBoundingClientRect().width);
    if (w > 0 && sideW + w < base.width) sideW += w;
  }
  if (sideW > 0) {
    return {
      bounds: { x: base.x, y: base.y, width: base.width - sideW, height: base.height },
      hidden: false,
    };
  }

  const findBar = el('findBar');
  const stage = el('stage');
  if (!findBar || !stage || findBar.hidden) return { bounds: base, hidden: false };
  // 查找条底边到内容区顶边的距离（含它自身的 top 偏移），即需要让出的那一条
  const inset = Math.max(
    0,
    Math.ceil(findBar.getBoundingClientRect().bottom - stage.getBoundingClientRect().top),
  );
  if (!inset) return { bounds: base, hidden: false };
  return {
    bounds: {
      x: base.x,
      y: base.y + inset,
      width: base.width,
      height: Math.max(0, base.height - inset),
    },
    hidden: false,
  };
}

/** 立即把内容区布局同步给主进程（UI 状态变化时调用，保证同一帧生效）。
 *  只在矩形或让位状态真正变化时才发 IPC，避免无谓的 setBounds。 */
let _lastSentLayout = null;
function applyContentViewLayout() {
  if (!IS_ELECTRON) return;
  const { bounds, hidden } = contentLayoutNow();
  // 置顶标签随布局一起下发：主进程据此豁免休眠，避免新增 IPC 通道。
  const pinnedTabs = state.tabs.filter((t) => t.pinned).map((t) => String(t.id));
  const pinnedKey = pinnedTabs.join(',');
  const last = _lastSentLayout;
  if (
    last &&
    last.hidden === hidden &&
    last.x === bounds.x &&
    last.y === bounds.y &&
    last.width === bounds.width &&
    last.height === bounds.height &&
    last.pinned === pinnedKey
  )
    return;
  _lastSentLayout = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    hidden,
    pinned: pinnedKey,
  };
  // 布局同步是"尽力而为"：IPC/桥接异常不能中断调用方后续的状态保存
  // （典型场景：切换标签栏布局时抛错 → saveState 没跑 → 重启又回旧布局）。
  try {
    omni.setLayout(bounds, hidden, pinnedTabs);
  } catch (_) {}
}

/** 合并高频布局变化（窗口缩放 / 退出全屏 / 地址栏高度变化）后再上报。
 *  节流：用 rAF 合并同一帧内的多次触发，最终仍走 applyContentViewLayout。 */
let _layoutRaf = 0;
function syncStageBounds() {
  if (!IS_ELECTRON) return;
  if (_layoutRaf) return;
  _layoutRaf = requestAnimationFrame(() => {
    _layoutRaf = 0;
    applyContentViewLayout();
  });
}

/* ===== 知网伴随（P1）：本地 hostname 命中 → 浮层提示 → 用户点一下才开侧栏 =====
 * 只读用户已打开的那一页，不抓站、不外发；数据链路见 omni.scholarPageMeta。 */
const SCHOLAR_PAGE_HOSTS = [
  'cnki.net',
  'wanfangdata.com.cn',
  'cqvip.com',
  'arxiv.org',
  'pubmed.ncbi.nlm.nih.gov',
  'sciencedirect.com',
  'springer.com',
  'doi.org',
];
function isAcademicPageUrl(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (_) {
    return false;
  }
  return SCHOLAR_PAGE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}
let wbCompanionOpen = false;
let wbCompanionCtx = null;
let wbCompanionTabId = null; // 异步回写竞态校验：只接受发起时的那次读取

/** 学术页浮层唯一同步点：导航 / 切标签 / 恢复 / 关伴随都重算，避免只在 onUrl 更新导致隐藏。 */
function syncCompanionHint() {
  const hint = document.getElementById('wbCompanionHint');
  if (!hint) return;
  const tab = state.tabs.find((t) => t.id === state.activeId);
  const academic = !!tab && isAcademicPageUrl(tab.url || '');
  hint.hidden = !academic || wbCompanionOpen;
  if (!academic && wbCompanionOpen) closeWorkbenchCompanion();
}

function closeWorkbenchCompanion() {
  if (!wbCompanionOpen) return;
  wbCompanionOpen = false;
  wbCompanionTabId = null;
  const el = document.getElementById('wbCompanion');
  if (el) el.hidden = true;
  syncStageBounds();
  syncCompanionHint();
}

async function openWorkbenchCompanion(tabId) {
  const el = document.getElementById('wbCompanion');
  const body = document.getElementById('wbCompanionBody');
  const foot = document.getElementById('wbCompanionFoot');
  const hint = document.getElementById('wbCompanionHint');
  if (!el || !body) return;
  if (hint) hint.hidden = true;
  // 互斥：伴随栏与两个 AI 侧栏不同屏叠加，否则页面被挤没
  const agentSide = document.getElementById('agentSide');
  const chatSide = document.getElementById('chatSide');
  if (agentSide) agentSide.hidden = true;
  if (chatSide) chatSide.hidden = true;
  wbCompanionOpen = true;
  wbCompanionTabId = tabId ?? state.activeId;
  el.hidden = false;
  syncStageBounds();
  renderWorkbenchCompanionLoading(body, foot);
  if (!omni?.scholarPageMeta) {
    renderWorkbenchCompanionError(body, foot, '当前环境不支持页面元数据读取');
    return;
  }
  try {
    const ctx = await omni.scholarPageMeta();
    // 竞态：用户已关闭或切到别的标签，丢弃这次回写
    if (!wbCompanionOpen || wbCompanionTabId !== tabId) return;
    wbCompanionCtx = ctx || {};
    renderWorkbenchCompanion(body, foot, wbCompanionCtx);
  } catch (e) {
    if (!wbCompanionOpen || wbCompanionTabId !== tabId) return;
    renderWorkbenchCompanionError(body, foot, String(e?.message || e));
  }
}

let workbenchHomeOpen = false;

// P3 三态互通：研究问题/筛选词原本只存在 DOM 里，切容器就丢。
// 提到模块级草稿后，抽屉 / 伴随带入 / 全屏共用同一份输入状态。
const workbenchDraft = { question: '', include: '', exclude: '' };
const WB_MODE_KEY = 'mini-browser.workbench-mode.v1';

/** 工作台落地形态（二元）：上次用的是抽屉还是全屏主页；伴随是临时态，不改它 */
function getWorkbenchMode() {
  try {
    return localStorage.getItem(WB_MODE_KEY) === 'home' ? 'home' : 'drawer';
  } catch (_) {
    return 'drawer';
  }
}
function setWorkbenchMode(mode) {
  try {
    localStorage.setItem(WB_MODE_KEY, mode === 'home' ? 'home' : 'drawer');
  } catch (_) {}
}

/** 全屏主页 rail 的四步高亮跟随 workbenchWizard（面板内部点步骤由事件委托回写） */
function syncWorkbenchHomeNav() {
  document.querySelectorAll('#wbHome [data-wb-home-step]').forEach((btn) => {
    btn.classList.toggle('is-on', Number(btn.dataset.wbHomeStep) === workbenchWizard);
  });
}

/** 全屏主页：工作台铺满内容区。四步面板复用 renderWorkbenchPanel，与抽屉态同一渲染源。 */
function setWorkbenchHome(on) {
  const next = !!on;
  workbenchHomeOpen = next;
  if (next) setWorkbenchMode('home');
  document.body.classList.toggle('workbench-home', next);
  const home = document.getElementById('wbHome');
  if (home) home.hidden = !next;
  if (!next) return syncStageBounds();

  // 与另两种形态互斥：抽屉 / AI 全屏 / 两个 AI 侧栏 / 伴随栏都不叠在全屏主页上
  if (aiChatFullscreen) exitAiChatFullscreen();
  const drawer = document.getElementById('drawer');
  const backdrop = document.getElementById('backdrop');
  if (drawer) drawer.hidden = true;
  if (backdrop) backdrop.hidden = true;
  panelKind = null;
  closeWorkbenchCompanion();
  const agentSide = document.getElementById('agentSide');
  const chatSide = document.getElementById('chatSide');
  if (agentSide) agentSide.hidden = true;
  if (chatSide) chatSide.hidden = true;

  const main = document.getElementById('wbHomeMain');
  if (main) void renderWorkbenchPanel(main);
  syncWorkbenchHomeNav();
  syncStageBounds();
}

function toggleWorkbenchHome() {
  setWorkbenchHome(!workbenchHomeOpen);
}

function renderWorkbenchCompanionLoading(body, foot) {
  if (!body) return;
  body.innerHTML = '<div class="wbc-card"><span class="wbc-meta">正在读取本页元数据…</span></div>';
  if (foot) foot.innerHTML = '';
}

function renderWorkbenchCompanionError(body, foot, message) {
  if (!body) return;
  body.innerHTML =
    '<div class="wbc-card"><span class="wbc-badge miss">读取失败</span>' +
    '<div class="wbc-value">' +
    escapeHtml(message || '未知错误') +
    '</div></div>';
  if (foot) foot.innerHTML = '';
}

/**
 * 主动选择导入：列出「用户已经打开的」学术页标签供勾选，逐条只读元数据 → 入库。
 * 只读本机的标签 URL，不导航、不抓站、不外发；不在这里写库，入库仍走 libraryAdd。
 */
async function openCompanionBatchImport() {
  if (!omni?.scholarPageMetaBatch) return toast('当前环境不支持批量导入');
  const pages = (state.tabs || [])
    .filter((t) => t && t.kind === 'page' && isAcademicPageUrl(t.url || ''))
    .map((t) => ({ id: t.id, title: t.title || hostOf(t.url), url: t.url }));
  if (!pages.length) return toast('没有已打开的学术页可选（需先打开知网等论文页）');

  const rows = pages
    .map(
      (p, i) =>
        '<label class="wbc-pick">' +
        '<input type="checkbox" name="wbcPick" value="' +
        escapeHtml(String(p.id)) +
        '" checked>' +
        '<span class="wbc-pick-title">' +
        escapeHtml(String(p.title)).slice(0, 100) +
        '</span>' +
        '<span class="wbc-pick-url">' +
        escapeHtml(String(p.url)).slice(0, 120) +
        '</span></label>',
    )
    .join('');
  openModal({
    title: '选择论文导入文献库',
    okText: '导入选中',
    bodyHTML:
      '<p class="muted">只读取你已打开的这些学术页的公开元数据，逐条写入本地库；不联网、不抓站、不下 PDF。</p>' +
      '<div class="wbc-pick-list">' +
      rows +
      '</div>',
    // openModal 的 submit 只收 name→value、不看 checked，故在 onSubmit 直接读 DOM 勾选态
    onSubmit: () => {
      const checked = Array.from(
        document.querySelectorAll('.wbc-pick input[name="wbcPick"]:checked'),
      ).map((el) => el.value);
      const picked = pages.filter((p) => checked.includes(String(p.id)));
      if (!picked.length) {
        toast('请至少勾选一篇论文');
        return false;
      }
      void importPickedAcademicPages(picked);
    },
  });
}

/** Alt+I：把当前标签的论文一键入库；非学术页明确提示，不静默失败。 */
async function quickImportActivePage() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'page' || !isAcademicPageUrl(tab.url || '')) {
    toast('当前页不是学术论文页，无法一键入库（需在知网等白名单学术页使用）');
    return;
  }
  await importPickedAcademicPages([
    { id: tab.id, title: tab.title || hostOf(tab.url), url: tab.url },
  ]);
}

/** 逐条读已打开页元数据 → 组成本地 card → libraryAdd；全程 enrich=false 零外发。 */
async function importPickedAcademicPages(pages) {
  const ids = pages.map((p) => p.id);
  try {
    const res = await omni.scholarPageMetaBatch(ids);
    const items = Array.isArray(res?.items) ? res.items : [];
    const byId = new Map(items.map((it) => [String(it.tabId), it]));
    let added = 0;
    let duplicate = 0;
    let failed = 0;
    for (const page of pages) {
      const it = byId.get(String(page.id));
      if (!it?.ok) {
        failed += 1;
        continue;
      }
      const fields = it.fields || {};
      const base = {
        identifier: fields.doi
          ? { kind: 'doi', value: fields.doi }
          : { kind: 'url', value: it.url || page.url },
        title: fields.title || it.title || page.title,
        authors: Array.isArray(fields.authors) ? fields.authors : [],
        year: fields.date || '',
        venue: fields.venue || hostOf(it.url || page.url),
      };
      let card = base;
      try {
        if (omni?.scholarCardFromText) {
          const text = [base.title, fields.doi, base.authors.join(' '), fields.description]
            .filter(Boolean)
            .join(' ');
          const enriched = await omni.scholarCardFromText(text, false);
          if (enriched?.ok) card = enriched;
        }
      } catch (_) {}
      try {
        const r = await omni.libraryAdd(card, ['已打开页导入']);
        if (r?.ok) {
          if (r.duplicate) duplicate += 1;
          else added += 1;
        } else {
          failed += 1;
        }
      } catch (_) {
        failed += 1;
      }
    }
    void refreshLibrary();
    toast('导入完成：新增 ' + added + ' · 重复 ' + duplicate + ' · 失败 ' + failed);
  } catch (e) {
    toast('批量导入失败：' + String(e?.message || e));
  }
}

/** 轻量渲染：页面线索卡 + 标识符卡 + 隐私说明 + 三行动。不复用四步流水线渲染器。 */
async function renderWorkbenchCompanion(body, foot, ctx) {
  if (!body) return;
  const esc = (v) => escapeHtml(String(v ?? ''));
  const fields = ctx?.fields || {};
  const title = fields.title || ctx?.title || '（页面无标题）';
  const url = String(ctx?.url || '');
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch (_) {
    host = url;
  }
  const authors = Array.isArray(fields.authors) ? fields.authors.join('、') : '';
  const card =
    '<div class="wbc-card">' +
    '<span class="wbc-badge">学术页伴随</span>' +
    '<div class="wbc-title">' +
    esc(title) +
    '</div>' +
    '<div class="wbc-meta">' +
    esc(host) +
    (fields.venue ? ' · ' + esc(fields.venue) : '') +
    '</div>' +
    (fields.doi
      ? '<span class="wbc-label">DOI</span><div class="wbc-value">' + esc(fields.doi) + '</div>'
      : '') +
    (authors
      ? '<span class="wbc-label">作者</span><div class="wbc-value">' + esc(authors) + '</div>'
      : '') +
    (fields.date
      ? '<span class="wbc-label">年份</span><div class="wbc-value">' + esc(fields.date) + '</div>'
      : '') +
    '</div>' +
    '<div class="wbc-privacy">只读你已打开的这一页 · 不联网、不抓站 · 自动补全元数据需另行开启学术增强</div>';
  body.innerHTML = card;

  // 三行动：存库 / 带入综述 / 阅读问答（问答需本地 PDF 锚点，无则置灰）
  if (!foot) return;
  foot.innerHTML =
    '<button class="btn" type="button" id="wbcSave">存入文献库</button>' +
    '<button class="btn ghost" type="button" id="wbcEditSave" title="先校对元数据再入库">校对入库</button>' +
    '<button class="btn ghost" type="button" id="wbcPickImport" title="勾选多个已打开的学术页批量入库">选择论文导入</button>' +
    '<button class="btn ghost" type="button" id="wbcReview">带入综述</button>' +
    '<button class="btn ghost" type="button" id="wbcAsk" disabled title="需先归档本地 PDF 才能逐句问答">阅读问答</button>';

  // 构造本地卡片：优先页面标识符，enrich=false 保证零外发
  let paperCard = null;
  try {
    if (omni?.scholarCardFromText) {
      const text = [title, fields.doi, authors, fields.description].filter(Boolean).join(' ');
      paperCard = await omni.scholarCardFromText(text, false);
    }
  } catch (_) {
    paperCard = null;
  }

  foot.querySelector('#wbcSave')?.addEventListener('click', async () => {
    if (!omni?.libraryAdd) return toast('当前环境不支持文献库');
    const fallback = {
      identifier: fields.doi ? { kind: 'doi', value: fields.doi } : { kind: 'url', value: url },
      title: title,
      authors: Array.isArray(fields.authors) ? fields.authors : [],
      year: fields.date || '',
      venue: fields.venue || host,
    };
    const card = paperCard?.ok ? paperCard : fallback;
    try {
      const r = await omni.libraryAdd(card, ['知网伴随']);
      if (r?.ok) toast('已存入文献库');
      else toast('入库失败：' + String(r?.error || '未知错误'));
    } catch (e) {
      toast('入库失败：' + String(e?.message || e));
    }
  });

  foot.querySelector('#wbcEditSave')?.addEventListener('click', () => {
    if (!omni?.libraryAdd) return toast('当前环境不支持文献库');
    const base = paperCard?.ok
      ? paperCard
      : {
          identifier: fields.doi ? { kind: 'doi', value: fields.doi } : { kind: 'url', value: url },
          title: title,
          authors: Array.isArray(fields.authors) ? fields.authors : [],
          year: fields.date || '',
          venue: fields.venue || host,
        };
    openModal({
      title: '校对元数据后入库',
      okText: '存入文献库',
      bodyHTML:
        '<p class="muted">页面元数据可能不准，改完再存。全程只写本地库，不联网补全。</p>' +
        '<label style="display:block;margin-bottom:8px;font-size:12px">标题<input name="title" maxlength="200" value="' +
        escapeHtml(base.title || '') +
        '" style="' +
        p1InputStyle +
        '"></label>' +
        '<label style="display:block;margin-bottom:8px;font-size:12px">作者（逗号分隔）<input name="authors" value="' +
        escapeHtml((base.authors || []).join('、')) +
        '" style="' +
        p1InputStyle +
        '"></label>' +
        '<label style="display:block;margin-bottom:8px;font-size:12px">年份<input name="year" value="' +
        escapeHtml(String(base.year || '')) +
        '" style="' +
        p1InputStyle +
        '"></label>' +
        '<label style="display:block;font-size:12px">期刊 / 来源<input name="venue" value="' +
        escapeHtml(base.venue || '') +
        '" style="' +
        p1InputStyle +
        '"></label>',
      onSubmit: (v) => {
        const card = {
          ...base,
          title: String(v.title || '').trim() || base.title,
          authors: String(v.authors || '')
            .split(/[、,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          year: String(v.year || '').trim(),
          venue: String(v.venue || '').trim(),
        };
        if (!card.title) {
          toast('标题不能为空');
          return false;
        }
        void (async () => {
          try {
            const r = await omni.libraryAdd(card, ['知网伴随', '已校对']);
            toast(r?.ok ? '已存入文献库（已校对）' : '入库失败：' + String(r?.error || '未知'));
            if (r?.ok) closeWorkbenchCompanion();
          } catch (e) {
            toast('入库失败：' + String(e?.message || e));
          }
        })();
      },
    });
  });

  foot
    .querySelector('#wbcPickImport')
    ?.addEventListener('click', () => void openCompanionBatchImport());

  foot.querySelector('#wbcReview')?.addEventListener('click', () => {
    // P3 互通：写进模块草稿（不再轮询 DOM），按上次形态落到全屏主页或工作台抽屉
    workbenchDraft.question = [title, host].filter(Boolean).join(' · ');
    const mode = getWorkbenchMode();
    closeWorkbenchCompanion();
    if (mode === 'home' && typeof setWorkbenchHome === 'function') setWorkbenchHome(true);
    else if (typeof openDrawer === 'function') openDrawer('workbench');
  });

  // 阅读问答：本轮不提供无锚点问答，按钮保持禁用并给出明确提示
  foot.querySelector('#wbcAsk')?.addEventListener('click', () => {
    toast('需先归档本地 PDF 才能逐句问答');
  });
}

function initWorkbenchCompanionUI() {
  const hint = document.getElementById('wbCompanionHint');
  const close = document.getElementById('wbCompanionClose');
  hint?.addEventListener('click', () => {
    void openWorkbenchCompanion(state.activeId);
  });
  close?.addEventListener('click', () => closeWorkbenchCompanion());
}

function initWorkbenchHomeUI() {
  const main = document.getElementById('wbHomeMain');
  document.getElementById('wbHomeExit')?.addEventListener('click', () => setWorkbenchHome(false));
  document.getElementById('wbHomeCompanion')?.addEventListener('click', () => {
    setWorkbenchHome(false);
    // 记住 P1 伴随态最后一次读到的页面上下文；没有则只退出，不做假伴随
    if (wbCompanionCtx) void openWorkbenchCompanion(state.activeId);
    else toast('当前没有伴随页，已退出全屏工作台');
  });
  // rail 步骤 → 点击面板内真实步骤按钮，复用 renderWorkbenchPanel 的事件绑定
  document.querySelectorAll('#wbHome [data-wb-home-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const n = Number(btn.dataset.wbHomeStep);
      const target = main?.querySelector('[data-wb-step="' + n + '"]');
      if (target) {
        target.click();
        syncWorkbenchHomeNav();
      }
    }),
  );
  // 面板内部切步骤时同步 rail 高亮：委托挂在容器上，面板重渲染不失效
  main?.addEventListener('click', (e) => {
    if (e.target.closest('[data-wb-step]')) queueMicrotask(syncWorkbenchHomeNav);
  });
}

if (IS_ELECTRON) {
  const mountObservers = () => {
    // 只观察 stage 内容区的尺寸变化即可覆盖窗口缩放（不再额外监听 window.resize，
    // 否则二者叠加会在拖窗时产生 IPC 风暴）。
    const stage = document.getElementById('stage');
    if (window.ResizeObserver && stage) new ResizeObserver(syncStageBounds).observe(stage);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountObservers, { once: true });
  } else {
    mountObservers();
  }
  // 主进程 → UI 事件
  omni.onTitle(({ tabId, title }) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.title = title || tab.title;
    // 能拿到标题说明页面已成功加载：重置退避额度，
    // 这样用户下次再遇到断线时仍有完整的重试机会。
    tab.netRetryCount = 0;
    if (tab.netRetryTimer) {
      clearTimeout(tab.netRetryTimer);
      tab.netRetryTimer = null;
    }
    renderTabs();
    saveState();
  });
  omni.onUrl(({ tabId, url }) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab || !url) return;
    tab.url = url;
    tab.kind = 'page';
    const cur = tab.hist[tab.histIdx];
    if (cur !== url) {
      tab.hist = tab.hist.slice(0, tab.histIdx + 1);
      tab.hist.push(url);
      tab.histIdx = tab.hist.length - 1;
    }
    if (tabId === state.activeId) {
      syncChrome();
      // AI 侧栏跟随当前页导航刷新（只展示，不影响导航本身）
      const side = $('agentSide');
      if (side && !side.hidden) void refreshAgentSide();
      // 知网伴随：统一由 syncCompanionHint 按当前激活标签重算浮层与伴随态
      syncCompanionHint();
    }
    saveState();
  });
  // 音频状态：哪个标签在出声 / 是否静音
  if (omni.onAudio) {
    omni.onAudio(({ tabId, audible, muted }) => {
      const tab = getTab(tabId);
      if (!tab) return;
      tab.audible = !!audible;
      tab.muted = !!muted;
      renderTabs();
    });
  }
  // 后台标签被休眠：UI 侧只标记，等用户点回来时按 needsLoad 重建视图
  if (omni.onHibernated) {
    omni.onHibernated(({ tabId }) => {
      const tab = getTab(tabId);
      if (!tab) return;
      tab.audible = false;
      tab.muted = false;
      tab.needsLoad = true; // 激活时 syncStage 会重新走 loadTabUrl
      tab.hibernated = true;
      renderTabs();
    });
  }
  omni.onLoading(({ tabId, loading }) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.loading = !!loading;
    if (loading) {
      tab.suspect = false;
      tab.failReason = '';
      tab.netExplain = null;
      tab.netCode = null;
      tab.netDesc = '';
      tab.netUrl = '';
      // 重新导航 → 收起失败卡，并按统一判断把原生视图放回来
      if (tabId === state.activeId) hideFallback();
    }
    renderTabs();
  });
  window.__mbHandleTabFail = handleTabFail; // 自检探针入口
  omni.onFail(({ tabId, desc, url, code, explain }) => {
    handleTabFail(tabId, code, desc, url, explain);
  });

  /* 标签加载失败统一入口：从 onFail 抽出，便于单测与复用。 */
  function handleTabFail(tabId, code, desc, url, explain) {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.loading = false;
    tab.failReason = desc || 'load-failed';
    // 归因（explainNetError）先记在标签上，由 showFallback 统一渲染；
    // 之前在这里直接写 DOM，紧接着 showFallback 又用 iframe 措辞覆盖，
    // 导致 DNS 解析失败被解释成「站点禁止被嵌入」。
    tab.netExplain = explain || null;
    tab.netCode = code;
    tab.netDesc = desc || '';
    tab.netUrl = url || tab.url || '';
    // 间歇性网络错误自动重试（退避策略）。
    //
    // 实测依据（5 分钟连续采样，30 次）：到 github 的阻断是「按时间窗口成段出现」的——
    // t+8s ~ t+161s 连续 153 秒全部失败（每次精确卡满超时），
    // 之后 t+170s 起连续 14 次全部成功（每次约 0.48s）。
    // 也就是说：失败后隔 0.6 秒重试必然还在同一个坏窗口里，纯属浪费。
    // 因此改为「等一段时间再试」，且间隔逐步拉长，尽量跨过窗口边界。
    //
    // 上限 3 次、总时长约 8 秒：足够跨过常见的短窗口，又不至于让用户干等。
    // 仍失败则正常显示错误页，用户可手动重试。
    const RETRYABLE_NET = new Set([-7, -21, -100, -101, -102, -105, -106, -109, -118, -137, -501]);
    const NET_RETRY_DELAYS = [2000, 3000, 4000];

    // 去重：主进程会因为子资源（favicon / 预连接）各自失败而重复下发 did-fail-load，
    // 若不去重，一次导航会连着触发多轮 toast 且计数被连推好几档。
    // 用「同一标签 + 相同错误码 + 500ms 内」视为同一次失败。
    const now = Date.now();
    const dup = tab.netFailSig === String(code) && tab.netFailAt && now - tab.netFailAt < 500;
    tab.netFailSig = String(code);
    tab.netFailAt = now;
    if (dup) return;

    const attempt = tab.netRetryCount || 0;
    const canRetryNet = RETRYABLE_NET.has(Number(code)) && attempt < NET_RETRY_DELAYS.length;
    if (canRetryNet) {
      tab.netRetryCount = attempt + 1;
      const delay = NET_RETRY_DELAYS[attempt];
      const total = NET_RETRY_DELAYS.length;
      toast(
        `网络连接被中断，${Math.round(delay / 1000)} 秒后自动重试（第 ${attempt + 1}/${total} 次）…`,
      );
      // 记录定时器，切走/关闭标签时能取消，避免回到已关闭的标签
      tab.netRetryTimer = setTimeout(() => {
        tab.netRetryTimer = null;
        tab.netFailSig = ''; // 新一轮加载，重新允许触发
        tab.netFailAt = 0;
        if (!state.tabs.some((t) => t.id === tab.id)) return; // 标签已关闭
        try {
          reloadTab(tab);
        } catch (_) {
          /* 忽略 */
        }
      }, delay);
      return;
    }
    tab.netRetryCount = 0;
    if (tabId === state.activeId) showFallback(tab, 'fail');
  }
  // 渲染进程崩溃：与「被站点拒绝嵌入」分开处理，并自动重载一次
  if (omni.onCrash) {
    omni.onCrash(({ tabId, reason, url, retryable }) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (!tab) return;
      tab.loading = false;
      tab.failReason = 'crash';
      // 只对偶发原因（crash / oom / abnormal-exit）自动重试，且每个标签最多一次，
      // 避免「崩→重载→再崩」的死循环把 CPU 打满。
      const canRetry = retryable && !tab.crashRetried;
      if (canRetry) {
        tab.crashRetried = true;
        toast('页面进程异常退出，正在自动重新加载一次…');
        setTimeout(() => {
          try {
            reloadTab(tab);
          } catch (_) {}
        }, 350);
        return;
      }
      tab.crashRetried = false; // 下次导航成功后重置（见 loadTabUrl）
      if (tabId === state.activeId) {
        showFallback(tab, 'crash');
        const r = document.getElementById('fbReason');
        if (r && reason && reason !== 'crashed') {
          r.textContent += '（原因代码：' + reason + '）';
        }
      }
    });
  }
  // 页面内 target=_blank / window.open → 新标签页
  omni.onOpenTab((url) => {
    if (/^view-source:/i.test(url)) {
      // 查看源码：用内部新标签打开（绕过 http(s) 判定）
      createTab({ url, kind: 'page', activate: true });
      return;
    }
    createTab({ url, kind: 'page', activate: true });
    recordHistory(url, hostOf(url));
  });

  // 下载进度/完成/失败反馈（Electron 默认不下载，主进程接管后在这里反馈）
  omni.onDownload((d) => {
    if (!d || !d.id) return;
    if (d.phase === 'start') {
      liveDownloads.set(d.id, {
        id: d.id,
        filename: d.filename,
        path: d.path,
        url: d.url,
        received: 0,
        total: 0,
        speed: 0,
        state: 'progressing',
        startTime: Date.now(),
        lastProgressAt: Date.now(),
        note: '',
        totalEstimated: false,
        synthetic: !!d.synthetic,
      });
      if (!d.synthetic) toast('开始下载：' + d.filename);
    } else if (d.phase === 'progress') {
      const rec = liveDownloads.get(d.id);
      if (rec) {
        // 只在字段真的下发时更新：整片拷贝的字节级事件不发 speed，
        // 旧写法会把已累计的 received / total 又覆盖回 0。
        if (typeof d.received === 'number') rec.received = d.received;
        if (typeof d.total === 'number') rec.total = d.total;
        if (typeof d.speed === 'number') rec.speed = d.speed;
        if (typeof d.percent === 'number') rec.percent = d.percent;
        if (typeof d.totalEstimated === 'boolean') rec.totalEstimated = d.totalEstimated;
        if (typeof d.note === 'string') rec.note = d.note;
        rec.lastProgressAt = Date.now();
        rec.state = 'progressing';
      }
    } else if (d.phase === 'paused') {
      const rec = liveDownloads.get(d.id);
      if (rec) rec.state = d.interrupted ? 'interrupted' : 'paused';
    } else if (d.phase === 'done') {
      const rec = liveDownloads.get(d.id);
      if (rec) {
        rec.state = 'completed';
        rec.path = d.path || rec.path;
        rec.received = rec.total;
      }
      commitDownload(d.id, d.filename, d.path, d.url, rec ? rec.total : 0, 'completed');
      // 完成后以「历史」记录为唯一展示：liveDownloads 里那条没有 note，
      // 留着会同时渲染两行，且进行中那行只会显示兜底猜测文案。
      liveDownloads.delete(d.id);
      // synthetic（整片拷贝镜像）不重复弹提示：拷贝面板已有「已保存」toast
      if (!d.synthetic) toast('已下载：' + d.filename);
    } else if (d.phase === 'failed') {
      const rec = liveDownloads.get(d.id);
      const cancelled = d.state === 'cancelled';
      if (rec) {
        rec.state = cancelled ? 'cancelled' : 'failed';
        rec.path = d.path || rec.path;
        if (d.note) rec.note = d.note;
        if (d.diagnosis) rec.diagnosis = d.diagnosis;
      }
      commitDownload(
        d.id,
        d.filename,
        d.path,
        d.url,
        rec ? rec.total : 0,
        cancelled ? 'cancelled' : 'failed',
        d.note || (rec && rec.note) || '',
        d.diagnosis || null,
      );
      liveDownloads.delete(d.id);
      // 同上：synthetic 失败由拷贝面板提示「拷贝失败」，此处不再重复
      if (!d.synthetic) toast(cancelled ? '已取消：' + d.filename : '下载失败：' + d.filename);
    }
    // 资源拷贝记录的进度同样跟随下载事件（打开 / 文件夹 / 取消都复用下载管理器）
    const gi = state.grabberItems.find((x) => x.downloadId === d.id);
    if (gi) {
      if (d.phase === 'progress') {
        gi.state = 'progressing';
        gi.size = d.received || 0;
      } else if (d.phase === 'done') {
        gi.state = 'completed';
        gi.path = d.path || gi.path;
      } else if (d.phase === 'failed') gi.state = d.state === 'cancelled' ? 'cancelled' : 'failed';
      else if (d.phase === 'paused') gi.state = d.interrupted ? 'interrupted' : 'paused';
    }
    updateDownloadBadge();
    updateGrabberBadge();
    if (gi) {
      saveState();
      scheduleGrabberRender();
    }
    scheduleDownloadsRender();
  });

  // 资源拷贝：主进程发来的记录 / 开关状态 / 右键菜单提示
  omni.onGrabberItem((d) => {
    if (!d || !d.id) return;
    const idx = state.grabberItems.findIndex((x) => String(x.id) === String(d.id));
    const cur =
      idx >= 0 ? state.grabberItems[idx] : { id: d.id, time: Date.now(), downloadId: null };
    const st = d.state ?? cur.state ?? 'starting';
    const next = {
      ...cur,
      filename: d.filename ?? cur.filename ?? 'media',
      url: d.url ?? cur.url ?? '',
      kind: d.kind ?? cur.kind ?? 'image',
      pageUrl: d.pageUrl ?? cur.pageUrl ?? '',
      host: d.host ?? cur.host ?? '',
      state: st,
      path: d.path ?? cur.path ?? '',
      size: d.size ?? cur.size ?? 0,
      downloadId: d.downloadId ?? cur.downloadId ?? null,
      note: d.note || '',
      // 进度：整片拷贝（B 站清单 / 分片组）由主进程按字节或分片数上报，用来画进度条
      percent:
        st === 'completed' ? 100 : typeof d.percent === 'number' ? d.percent : cur.percent || 0,
      received: typeof d.received === 'number' ? d.received : cur.received || 0,
      total: typeof d.total === 'number' ? d.total : cur.total || 0,
    };
    if (idx >= 0) state.grabberItems[idx] = next;
    else state.grabberItems.unshift(next);
    state.grabberItems = state.grabberItems.slice(0, GRABBER_LIMIT);
    saveState();
    updateGrabberBadge();
    scheduleGrabberRender();
    if (d.phase === 'start') toast('开始拷贝：' + next.filename);
    else if (d.phase === 'finish') {
      toast(
        next.state === 'completed'
          ? '已保存：' + next.filename
          : '拷贝失败：' + (d.note || next.filename),
      );
    } else if (d.phase === 'retry') toast('原地址不可用，正在尝试下一个候选…');
  });
  omni.onGrabberState((s) => {
    if (!s) return;
    state.settings.grabberEnabled = !!s.enabled;
    grabberConfigCache.enabled = !!s.enabled;
    if (typeof s.picker === 'boolean') grabberConfigCache.picker = s.picker;
    saveState();
    if (isDrawerOpen() && panelKind === 'grabber') renderGrabberPanel($('panelBody'));
  });
  omni.onGrabberToast((s) => {
    if (s && s.message) toast(s.message);
  });

  // 隐私防护：拦截统计推送 + 危险下载提示（状态拉取放在 init()，避开 TDZ）
  omni.onPrivacyUpdate((s) => {
    if (!s) return;
    privacyState = s;
    updatePrivacyBadge();
    syncPrivacyPanelNumbers();
  });
  omni.onPrivacyAlert((a) => {
    if (a && a.text) toast(a.text);
  });
  // 站点权限：网页请求摄像头 / 麦克风 / 通知 / 定位 / 剪贴板 / MIDI / 屏幕共享时弹提示
  if (omni.onPermissionRequest) {
    omni.onPermissionRequest((req) => enqueuePermissionPrompt(req));
  }
  // 主进程超时/发送失败会让请求作废：同步收起对应提示，避免留下点不动的死弹窗
  if (omni.onPermissionCancel) {
    omni.onPermissionCancel((msg) => cancelPermissionPrompt(msg && msg.id));
  }
  // 上次异常退出：标签已由 localStorage 恢复，这里只告知用户，避免误以为会话丢了
  if (omni.onSessionRestored) {
    omni.onSessionRestored((h) => {
      const n = Number(h && h.count) || 0;
      if (n > 0) toast('上次有 ' + n + ' 个页面异常退出，标签已从上次会话恢复');
    });
  }
  // 页面内检测到密码框 → 地址栏钥匙角标（只提示，不读取任何输入）
  if (omni.onVaultHint) {
    omni.onVaultHint((h) => {
      const b = $('vaultHintBadge');
      if (b) b.hidden = !(h && h.present);
      if (b && h && h.present) b.title = '密码保险库 · Alt+V 填充';
    });
  }
  if (omni.onVaultSaveAsk) {
    omni.onVaultSaveAsk((ask) => showVaultSaveAsk(ask));
  }
  // 启动即以主进程配置为准（配置在 userData，重装 / 回滚都不丢）
  omni.grabberGetConfig()
    .then((cfg) => {
      if (!cfg) return;
      state.settings.grabberEnabled = !!cfg.enabled;
      grabberConfigCache = {
        enabled: !!cfg.enabled,
        picker: typeof cfg.picker === 'boolean' ? cfg.picker : true,
        dir: cfg.dir || '',
      };
      saveState();
      if (isDrawerOpen() && panelKind === 'grabber') renderGrabberPanel($('panelBody'));
    })
    .catch(() => {});

  // 页面内快捷键（视图有焦点时由主进程转发到这里）
  omni.onShortcut((action) => {
    if (action === 'new-tab') {
      createTab({ activate: true });
      return;
    }
    if (action === 'close-tab') {
      if (state.activeId) closeTab(state.activeId);
      return;
    }
    if (action === 'focus-address') {
      focusAddress();
      return;
    }
    if (action === 'find') {
      openFindBar();
      return;
    }
    if (action === 'print') {
      openPrintModal();
      return;
    }
    // 阶段 1：页面内焦点时由主进程转发的同一批快捷键
    if (action === 'reopen-tab') {
      reopenClosedTab();
      return;
    }
    if (action === 'incognito-tab') {
      createIncognitoTab();
      return;
    }
    if (action === 'new-window') {
      openNewWindow();
      return;
    }
    if (action === 'bookmark') {
      toggleBookmark();
      return;
    }
    if (action === 'history') {
      openDrawer('history');
      return;
    }
    if (action === 'downloads') {
      openDrawer('downloads');
      return;
    }
    if (action === 'vault-quick-fill') {
      quickFillVault();
      return;
    }
    // Alt+I：网页视图有焦点时由主进程转发的「当前论文一键入库」
    if (action === 'scholar-quick-import') {
      void quickImportActivePage();
      return;
    }
    if (action === 'home') {
      goHome();
      return;
    }
    if (action === 'clear-data') {
      openDrawer('privacy');
      return;
    }
    if (action === 'fullscreen') {
      toggleFullScreen();
      return;
    }
    if (action === 'switch-tab-next') {
      switchTabBy(1);
      return;
    }
    if (action === 'switch-tab-prev') {
      switchTabBy(-1);
      return;
    }
    if (typeof action === 'string' && action.startsWith('switch-tab:')) {
      const idx = Number(action.slice('switch-tab:'.length));
      const tab = state.tabs[idx];
      if (tab) activateTab(tab.id);
    }
  });
}

let saveTimer = null;
let tabSeq = 0;
let dragTabId = null;
let panelKind = null;
let toastTimer = null;

/** 防抖写入 localStorage（250ms） */
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 250);
}

/** 立即序列化写入（定时器 / 页面关闭时使用） */
function persistNow() {
  const data = {
    tabs: state.tabs.map((t) => ({
      id: t.id,
      url: t.url,
      kind: t.kind,
      title: t.title,
      hist: t.hist,
      histIdx: t.histIdx,
      // 固定状态必须持久化：否则重开浏览器后固定效果消失，用户会认为「固定没用」
      pinned: !!t.pinned,
      // 标签组归属；组本身单独存，避免每个标签都复制一份组元数据
      groupId: typeof t.groupId === 'string' ? t.groupId : '',
    })),
    activeId: state.activeId,
    settings: state.settings,
    groups: state.groups,
    bookmarks: state.bookmarks,
    history: state.history,
    shortcuts: state.shortcuts,
    downloads: state.downloads,
    grabberItems: state.grabberItems,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    // 存储空间不足或被禁用时静默降级，不影响使用
  }
}

/** 从 localStorage 恢复状态，返回是否恢复成功 */
function loadState() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch (e) {
    data = null;
  }
  if (!data || typeof data !== 'object') return false;

  // 设置项逐项校验，避免损坏的数据导致异常
  const s = data.settings || {};
  if (SEARCH_ENGINES[s.engine]) state.settings.engine = s.engine;
  if (typeof s.openInNew === 'boolean') state.settings.openInNew = s.openInNew;
  if (s.theme === 'light' || s.theme === 'dark') state.settings.theme = s.theme;
  if (SKINS[s.skin]) state.settings.skin = s.skin;
  if (s.tabLayout === 'vertical' || s.tabLayout === 'horizontal')
    state.settings.tabLayout = s.tabLayout;
  if (typeof s.grabberEnabled === 'boolean') state.settings.grabberEnabled = s.grabberEnabled;
  // 标签组：只接受形状合法的条目；颜色是固定调色板里的值，不读取任意 CSS
  if (Array.isArray(data.groups)) {
    state.groups = data.groups
      .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string')
      .slice(0, 32)
      .map((g) => ({
        id: g.id,
        name: g.name.slice(0, 24),
        color: GROUP_COLORS.includes(g.color) ? g.color : GROUP_COLORS[0],
        collapsed: g.collapsed === true,
      }));
  }
  if (Array.isArray(s.customEngines)) {
    state.settings.customEngines = s.customEngines.filter(
      (e) => e && typeof e.key === 'string' && typeof e.query === 'string',
    );
  }

  // 标签页
  if (Array.isArray(data.tabs)) {
    data.tabs.forEach((t) => {
      if (!t || !t.id) return;
      const kind = t.kind === 'page' ? 'page' : 'start';
      const url = typeof t.url === 'string' ? t.url : '';
      state.tabs.push({
        id: String(t.id),
        url,
        kind,
        title: typeof t.title === 'string' && t.title ? t.title : url ? hostOf(url) : '新标签页',
        // 旧存档没有这个字段：布尔化即可，不能因为缺字段就把已有标签当成"已固定"
        pinned: t.pinned === true,
        groupId: typeof t.groupId === 'string' && t.groupId ? t.groupId : '',
        hist: Array.isArray(t.hist)
          ? t.hist.filter((x) => typeof x === 'string')
          : url
            ? [url]
            : [],
        histIdx: Number.isInteger(t.histIdx) ? t.histIdx : url ? 0 : -1,
        loading: false,
        suspect: false,
        failReason: '',
        fallbackHidden: false,
        navStartedAt: 0,
        timer: null,
        needsLoad: kind === 'page' && !!url,
      });
    });
  }
  if (typeof data.activeId === 'string') state.activeId = data.activeId;

  // 书签 / 历史 / 快捷入口
  state.bookmarks = Array.isArray(data.bookmarks)
    ? data.bookmarks
        .filter((b) => b && typeof b.url === 'string')
        .map((b) => ({
          url: b.url,
          title: typeof b.title === 'string' && b.title ? b.title : hostOf(b.url),
          time: Number(b.time) || Date.now(),
        }))
    : [];

  state.history = Array.isArray(data.history)
    ? data.history
        .filter((h) => h && typeof h.url === 'string')
        .map((h) => ({
          url: h.url,
          title: typeof h.title === 'string' && h.title ? h.title : hostOf(h.url),
          time: Number(h.time) || Date.now(),
          status: normalizePageStatus(h.status), // 旧条目无字段 → unread，不写盘迁移
        }))
        .slice(0, HISTORY_LIMIT)
    : [];
  invalidateLocalSearchIndex();

  state.shortcuts = Array.isArray(data.shortcuts)
    ? data.shortcuts.filter((x) => x && typeof x.url === 'string' && typeof x.title === 'string')
    : DEFAULT_SHORTCUTS.map((x) => ({ ...x }));

  state.downloads = Array.isArray(data.downloads)
    ? data.downloads
        .filter((d) => d && typeof d.id !== 'undefined' && typeof d.filename === 'string')
        .map((d) => ({
          id: d.id,
          filename: d.filename,
          path: d.path || '',
          url: d.url || '',
          total: Number(d.total) || 0,
          state: d.state || 'completed',
          note: String(d.note || '').slice(0, 400),
          time: Number(d.time) || Date.now(),
        }))
        .slice(0, 100)
    : [];

  state.grabberItems = Array.isArray(data.grabberItems)
    ? data.grabberItems
        .filter((d) => d && typeof d.id !== 'undefined' && typeof d.filename === 'string')
        .map((d) => {
          const next = {
            id: d.id,
            filename: d.filename,
            url: d.url || '',
            kind: d.kind === 'video' ? 'video' : 'image',
            host: d.host || '',
            pageUrl: d.pageUrl || '',
            state: d.state || 'completed',
            path: d.path || '',
            size: Number(d.size) || 0,
            downloadId: d.downloadId ?? null,
            note: d.note || '',
            time: Number(d.time) || Date.now(),
          };
          // 整片拷贝没有 downloadId，任务随应用退出就没了，主进程不可能再补发 finish。
          // 不兜底的话记录会永远停在 progressing「下载音频轨 N 个分片…」。
          if (!next.downloadId && (next.state === 'progressing' || next.state === 'starting')) {
            next.state = 'failed';
            next.note = `${next.note ? next.note + ' · ' : ''}上次运行中断，请重新播放视频后再拖动一次`;
          }
          return next;
        })
        .slice(0, GRABBER_LIMIT)
    : [];

  return state.tabs.length > 0;
}

/* ==================== 3. 工具函数 ==================== */
const $ = (id) => document.getElementById(id);

/* 站点图标色：低饱和暖墨色系，与引擎 12 阶色板同源。
   仅输出色相/饱和度，明度交给 CSS 变量 --avatar-l 随主题翻转。 */
const AVATAR_HUES = [
  [32, 20], // 墨褐
  [208, 24], // 靛青
  [18, 32], // 赭朱
  [96, 15], // 苔绿
  [300, 16], // 淡紫
  [190, 22], // 冷青
  [38, 28], // 琥珀
  [150, 13], // 青绿
];

/** 取域名（去掉 www.），用于标题占位与头像颜色 */
function hostOf(url) {
  return MB_PURE.hostOf(url);
}

/** 站点根地址，用于尝试加载 favicon */
function faviconUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin + '/favicon.ico';
  } catch (e) {
    return '';
  }
}

/** 由字符串稳定地映射到一个头像颜色 */
function colorFor(text) {
  let h = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const c = AVATAR_HUES[h % AVATAR_HUES.length];
  return 'hsl(' + c[0] + ' ' + c[1] + '% var(--avatar-l))';
}

/** 取首字母占位（中文取第一个字，英文取大写首字母） */
function letterFor(text) {
  const s = String(text || '').trim();
  if (!s) return '·';
  const ch = s[0];
  if (/[a-z]/i.test(ch)) return ch.toUpperCase();
  if (/[\u4e00-\u9fa5]/.test(ch)) return ch;
  if (/\d/.test(ch)) return ch;
  return '·';
}

/** 生成标签/列表用的图标：先尝试站点 favicon，失败则显示首字母色块。
 *  起始页标签（无站点 url）用品牌水晶图标，让主页在产品各处形象一致。 */
function buildFavicon(title, url, cls) {
  const node = document.createElement('span');
  node.className = cls;
  node.style.background = colorFor(hostOf(url) || title || '');
  node.textContent = letterFor(title || hostOf(url));
  const src = faviconUrl(url);
  if (!src && cls === 'tab-fav') {
    node.style.background = 'transparent';
    node.textContent = '';
    const mark = new Image();
    mark.alt = '';
    mark.src = 'app/brand.png';
    node.appendChild(mark);
    return node;
  }
  if (src) {
    const img = new Image();
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      node.style.background = 'transparent';
      node.textContent = '';
      node.appendChild(img);
    };
    img.onerror = () => {
      img.remove();
    };
    img.src = src;
  }
  return node;
}

function escapeHtml(str) {
  return MB_PURE.escapeHtml(str);
}

/** 格式化历史时间 */
function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 用当前默认搜索引擎构造搜索地址 */
function searchUrl(query) {
  const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
  return engineUrl(engine, query);
}

/**
 * 把地址栏输入解析成可访问地址：
 * 前缀快捷切换（如「g 猫咪」）→ 对应引擎；完整 URL 直接用；像域名的补 https://；其余按关键词搜索。
 */
function normalizeInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const p = parseEnginePrefix(s);
  if (p) return engineUrl(allEngines()[p.key] || SEARCH_ENGINES.bing, p.query);
  if (/^(https?:\/\/|file:|about:|data:|view-source:)/i.test(s)) return s;
  if (/^\/\//.test(s)) return 'https:' + s;
  if (/\s/.test(s)) return searchUrl(s); // 含空格 → 搜索
  if (/^localhost(:\d+)?(\/.*)?$/i.test(s) || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(s)) {
    return 'http://' + s;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(s)) return 'https://' + s;
  return searchUrl(s);
}

/** 底部轻提示 */
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 1800);
}

/* ==================== 4. 标签页 ==================== */
function newTabId() {
  return 'tab-' + ++tabSeq + '-' + Math.random().toString(36).slice(2, 6);
}
function getTab(id) {
  return state.tabs.find((t) => t.id === id) || null;
}
function activeTab() {
  return getTab(state.activeId);
}

/** 新建标签页；kind='start' 为起始页，kind='page' 会加载 url */
function createTab(opts = {}) {
  const url = typeof opts.url === 'string' ? opts.url : '';
  const kind = opts.kind === 'page' ? 'page' : 'start';
  const hist = Array.isArray(opts.hist) ? opts.hist.slice() : kind === 'page' && url ? [url] : [];
  const tab = {
    id: opts.id || newTabId(),
    // 无痕标签：主进程用纯内存分区，UI 侧据此显示标记且不写入历史
    incognito: !!opts.incognito,
    // 固定标签：压成图标宽、不参与 Ctrl+Tab 循环、不被「关闭其他」波及。
    // 无痕标签也允许固定（与 Chrome 一致），否则用户找不到它。
    pinned: !!opts.pinned,
    // 标签组：新建标签默认不进组，复制标签时沿用源标签的组
    groupId: typeof opts.groupId === 'string' ? opts.groupId : '',
    url,
    kind,
    title: opts.title || (kind === 'page' && url ? hostOf(url) : '新标签页'),
    hist,
    histIdx: Number.isInteger(opts.histIdx) ? opts.histIdx : hist.length ? hist.length - 1 : -1,
    loading: false,
    suspect: false,
    failReason: '',
    fallbackHidden: false,
    navStartedAt: 0,
    timer: null,
    needsLoad: kind === 'page' && !!url,
  };
  state.tabs.push(tab);
  if (opts.activate !== false) state.activeId = tab.id;
  renderTabs();
  if (tab.id === state.activeId) {
    syncStage();
    syncChrome();
    syncCompanionHint();
  }
  noteTabCount();
  saveState();
  return tab;
}

/** 新建窗口（Ctrl+N）：每个窗口有独立的标签表与独立持久化键 */
async function openNewWindow() {
  if (!IS_ELECTRON || !window.omnibox || !omni.newWindow) {
    toast('多窗口仅在桌面版可用');
    return;
  }
  const r = await omni.newWindow().catch(() => null);
  if (!r || !r.ok) toast('新建窗口失败' + (r && r.error ? '：' + r.error : ''));
}

/** 新建无痕标签：主进程用纯内存分区，cookie/存储不落盘，历史不记录 */
function createIncognitoTab(url) {
  const target = typeof url === 'string' && url ? url : 'https://www.bing.com/';
  const tab = createTab({ url: target, kind: 'page', activate: true, incognito: true });
  toast('已打开无痕标签：不保留 cookie、存储与历史记录');
  return tab;
}

function activateTab(id) {
  if (state.activeId === id) return;
  state.activeId = id;
  renderTabs();
  syncStage();
  syncChrome();
  // 阅读模式是每标签独立状态：切过去要把按钮同步成该标签的真实状态
  syncReaderButton();
  // 知网伴随：切标签必须重算浮层，否则后台打开的学术页切回来仍然不显示
  syncCompanionHint();
  // 缩放按站点记忆：切标签后把新页面的档位同步到百分比按钮
  refreshZoom();
  saveState();
}

function closeTab(id) {
  const idx = state.tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const tab = state.tabs[idx];
  if (tab.timer) clearTimeout(tab.timer);
  if (tab.kernelTargetId) claimedKernelTargets.delete(tab.kernelTargetId);
  if (typeof aiLinkedTabs !== 'undefined') aiLinkedTabs.delete(String(tab.id));
  // 关闭即彻底销毁：不进「最近关闭」栈，Ctrl+Shift+T 不可恢复，也不写入持久化快照。
  // 站点 Cookie / 登录态保留（由 Chromium session 管理），下一次打开仍登录。
  // 由内核 tabClosed 触发的关闭：真实 target 已被内核销毁，不要再发 close，避免回环
  if (!tab.__kernelClosing) {
    if (IS_ELECTRON) omni.close(id);
    if (IS_KERNEL) window.remoteKernel.close(id);
  }
  const frame = frames.get(id);
  if (frame) {
    frame.remove();
    frames.delete(id);
  }
  state.tabs.splice(idx, 1);

  if (state.activeId === id) {
    const next = state.tabs[idx] || state.tabs[idx - 1] || null;
    state.activeId = next ? next.id : null;
  }
  if (!state.tabs.length) {
    createTab({ activate: true }); // 始终保持至少一个标签页
    return;
  }
  renderTabs();
  if (state.activeId) {
    syncStage();
    syncChrome();
    syncCompanionHint();
  }
  saveState();
}

/** 标签节点缓存：tabId -> { root, fav, title, close, url, kind, text, active, loading }
 *  用于增量更新，避免每次 title/loading 事件都全量重建标签栏导致反复 reflow。 */
const tabEls = new Map();
/** 组头节点缓存：groupId -> {root,dot,name,count}；组头不是 tab，不参与 roving tabindex */
const groupEls = new Map();

function groupById(id) {
  return state.groups.find((g) => g.id === id) || null;
}

function createTabGroup(name, color) {
  if (state.groups.length >= 32) {
    toast('最多创建 32 个标签组');
    return null;
  }
  const g = {
    id: 'grp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    name:
      String(name || '')
        .trim()
        .slice(0, 24) || '新标签组',
    color: GROUP_COLORS.includes(color)
      ? color
      : GROUP_COLORS[state.groups.length % GROUP_COLORS.length],
    collapsed: false,
  };
  state.groups.push(g);
  saveState();
  return g;
}

function renameTabGroup(id, name) {
  const g = groupById(id);
  if (!g) return;
  const next = String(name || '')
    .trim()
    .slice(0, 24);
  if (!next) return;
  g.name = next;
  renderTabs();
  saveState();
}

/** 解散组只解绑成员，不关闭任何标签——组是组织方式，不是容器 */
function removeTabGroup(id) {
  state.groups = state.groups.filter((g) => g.id !== id);
  state.tabs.forEach((t) => {
    if (t.groupId === id) t.groupId = '';
  });
  renderTabs();
  saveState();
  toast('已解散标签组，标签仍保留');
}

function toggleGroupCollapse(id) {
  const g = groupById(id);
  if (!g) return;
  g.collapsed = !g.collapsed;
  renderTabs();
  applyContentViewLayout();
  saveState();
}

/** 设置标签归属；加入组时自动展开，避免用户以为标签消失了 */
function setTabGroup(tabId, groupId) {
  const tab = getTab(tabId);
  if (!tab) return;
  const next = typeof groupId === 'string' && groupById(groupId) ? groupId : '';
  tab.groupId = next;
  const g = groupById(next);
  if (g) g.collapsed = false;
  renderTabs();
  syncChrome();
  saveState();
}

function createGroupEl(g) {
  const root = document.createElement('div');
  root.className = 'tab-group';
  root.dataset.groupId = g.id;
  const dot = document.createElement('i');
  dot.className = 'tab-group-dot';
  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'tab-group-name';
  name.addEventListener('click', () => toggleGroupCollapse(g.id));
  name.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    openRenameGroupModal(g.id);
  });
  const count = document.createElement('span');
  count.className = 'tab-group-count';
  root.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openGroupMenu(g.id, e.clientX, e.clientY);
  });
  root.append(dot, name, count);
  const entry = { root, dot, name, count };
  updateGroupEl(entry, g, 0);
  return entry;
}

function updateGroupEl(entry, g, count) {
  entry.root.style.setProperty('--group-color', g.color);
  entry.root.classList.toggle('collapsed', !!g.collapsed);
  entry.name.textContent = g.name;
  entry.name.title = g.collapsed ? '展开「' + g.name + '」' : '折叠「' + g.name + '」· 双击重命名';
  entry.name.setAttribute('aria-expanded', g.collapsed ? 'false' : 'true');
  entry.count.textContent = String(count);
}

function openRenameGroupModal(id) {
  const g = groupById(id);
  if (!g) return;
  openModal({
    title: '重命名标签组',
    okText: '保存',
    bodyHTML:
      '<label style="display:block;font-size:12px">组名<input name="groupName" maxlength="24" value="' +
      g.name.replace(/[&<>"]/g, '') +
      '" style="' +
      p1InputStyle +
      '"></label>',
    onSubmit: (v) => {
      renameTabGroup(id, v.groupName);
    },
  });
}

/** 标签右键菜单入口：加入已有组，或直接建一个新组并把当前标签放进去 */
function openGroupAssignModal(tabId) {
  const tab = getTab(tabId);
  if (!tab) return;
  const esc = (s) => String(s).replace(/[&<>"]/g, '');
  const options = state.groups
    .map(
      (g) =>
        '<option value="' +
        g.id +
        '"' +
        (tab.groupId === g.id ? ' selected' : '') +
        '>' +
        esc(g.name) +
        '</option>',
    )
    .join('');
  openModal({
    title: '标签组',
    okText: '加入',
    bodyHTML:
      '<label style="display:block;margin-bottom:10px;font-size:12px">已有分组<select name="groupId" style="' +
      p1InputStyle +
      '"><option value="">（不分组）</option>' +
      options +
      '</select></label>' +
      '<label style="display:block;font-size:12px">或新建分组<input name="newGroup" maxlength="24" placeholder="输入组名后优先新建" style="' +
      p1InputStyle +
      '"></label>',
    onSubmit: (v) => {
      const name = String(v.newGroup || '').trim();
      if (name) {
        const g = createTabGroup(name);
        if (g) setTabGroup(tabId, g.id);
      } else {
        setTabGroup(tabId, v.groupId);
      }
    },
  });
}

/** 组头右键菜单：重命名 / 折叠 / 解散；复用标签菜单的视觉与贴边逻辑 */
function openGroupMenu(id, x, y) {
  const g = groupById(id);
  if (!g) return;
  document.querySelector('.tab-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'tab-menu';
  const items = [
    { label: '重命名标签组', run: () => openRenameGroupModal(id) },
    { label: g.collapsed ? '展开标签组' : '折叠标签组', run: () => toggleGroupCollapse(id) },
    { sep: true },
    { label: '解散标签组（保留标签）', run: () => removeTabGroup(id) },
  ];
  items.forEach((it) => {
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'tab-menu-sep';
      menu.appendChild(s);
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab-menu-item';
    b.textContent = it.label;
    b.addEventListener('click', () => {
      menu.remove();
      it.run();
    });
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
}

/** 增量重建标签栏 DOM：复用已有节点，只更新变化的属性，并按 state.tabs 顺序重排 */
function renderTabs() {
  const strip = $('tabStrip');
  const ids = new Set(state.tabs.map((t) => t.id));

  // 1) 移除已不存在的标签节点与组头
  for (const [id, el] of tabEls) {
    if (!ids.has(id)) {
      el.root.remove();
      tabEls.delete(id);
    }
  }
  const liveGroups = new Set(state.groups.map((g) => g.id));
  for (const [gid, el] of groupEls) {
    if (!liveGroups.has(gid)) {
      el.root.remove();
      groupEls.delete(gid);
    }
  }

  // 2) 按 state.tabs 顺序创建/更新/重排；组头插在该组第一个标签之前
  const counts = {};
  state.tabs.forEach((t) => {
    if (t.groupId) counts[t.groupId] = (counts[t.groupId] || 0) + 1;
  });
  let prev = null;
  let lastGroupId = '';
  for (const tab of state.tabs) {
    const gid = tab.groupId || '';
    const g = gid ? groupById(gid) : null;
    if (g && gid !== lastGroupId) {
      let ge = groupEls.get(gid);
      if (!ge) {
        ge = createGroupEl(g);
        groupEls.set(gid, ge);
      }
      updateGroupEl(ge, g, counts[gid] || 0);
      const target = prev ? prev.root.nextElementSibling : strip.firstChild;
      if (ge.root !== target) strip.insertBefore(ge.root, target);
      prev = ge;
    }
    lastGroupId = gid;

    // 折叠组的成员保留状态与节点缓存，但不占 DOM；展开时由本函数重新插入
    if (g && g.collapsed) {
      tabEls.get(tab.id)?.root.remove();
      continue;
    }

    let entry = tabEls.get(tab.id);
    if (!entry) {
      entry = createTabEl(tab);
      tabEls.set(tab.id, entry);
    } else {
      updateTabEl(entry, tab);
    }
    const target = prev ? prev.root.nextElementSibling : strip.firstChild;
    if (entry.root !== target) strip.insertBefore(entry.root, target);
    prev = entry;
  }

  // 3) 激活项滚动可见 + 导航按钮
  const activeEl = tabEls.get(state.activeId)?.root;
  if (activeEl && activeEl.scrollIntoView) {
    activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  updateNavButtons();
  // 起始页若正显示着，状态条上的标签数要跟着变（整页不重建，只改读数）
  syncStartHud();
}

/** 创建单个标签节点（事件只绑定一次） */
function createTabEl(tab) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'tab';
  item.draggable = true;
  item.setAttribute('role', 'tab');
  // roving tabindex：整组标签只占一个 Tab 位（当前选中项），
  // 组内切换用左右方向键 —— 这是 WAI-ARIA tabs 模式的标准做法。
  // 不加的话，用户要按 N 次 Tab 才能越过 N 个标签，键盘体验会非常差。
  item.tabIndex = -1;
  item.dataset.id = tab.id;
  // AI 对话操作过的网页标签：重绘后补回特效标记（映射在侧栏模块初始化）
  if (typeof aiLinkedTabs !== 'undefined' && aiLinkedTabs.has(String(tab.id))) {
    item.dataset.aiLinked = '1';
  }

  const fav = buildFavicon(tab.title, tab.kind === 'page' ? tab.url : '', 'tab-fav');
  item.appendChild(fav);

  const title = document.createElement('span');
  title.className = 'tab-title';
  item.appendChild(title);

  const dot = document.createElement('i');
  dot.className = 'tab-dot';
  item.appendChild(dot);

  // 音频指示（默认隐藏；tab.audible 时才显示）——点击就地静音/恢复
  const audio = document.createElement('button');
  audio.type = 'button';
  audio.className = 'tab-audio';
  audio.textContent = '🔊';
  audio.title = '静音此标签页';
  audio.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTabMute(tab.id);
  });
  item.appendChild(audio);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tab-close';
  close.textContent = '×';
  close.title = '关闭标签页 (Ctrl+W)';
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(tab.id);
  });
  item.appendChild(close);

  item.addEventListener('click', () => activateTab(tab.id));
  item.addEventListener('auxclick', (e) => {
    if (e.button === 1) {
      e.preventDefault();
      closeTab(tab.id);
    }
  });
  // 标签右键菜单：固定 / 复制 / 静音 / 关闭其他 / 关闭右侧
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openTabMenu(tab.id, e.clientX, e.clientY);
  });

  const entry = {
    root: item,
    fav,
    title,
    close,
    audio,
    url: '',
    kind: '',
    text: '',
    active: false,
    loading: false,
    audible: false,
    muted: false,
    incognito: null,
    pinned: null,
    ariaLabel: '',
  };
  updateTabEl(entry, tab);
  return entry;
}

/* ==================== 标签页治理（音频 / 重开 / 右键菜单） ==================== */
/** 标签关闭即彻底销毁：不保留「最近关闭」栈，Ctrl+Shift+T 不再复活标签。
 *  站点 Cookie / 登录态由 Chromium session 管理，不受此策略影响。
 *  保留此函数是为了让快捷键 / 右键菜单有明确反馈，而不是静默无响应。 */
function reopenClosedTab() {
  toast('标签关闭即彻底销毁，不支持恢复');
  return null;
}

/**
 * 固定标签：压成图标宽、固定在最左侧、不参与 Ctrl+Tab、不被「关闭其他」波及。
 *
 * 为什么要有：开十几个标签时，最常用的那几个总被滚动挤到看不见；
 * 「关闭其他」还会把常驻站点一起关掉。固定同时解决这两个痛点，也是
 * Chrome/Edge 用户最依赖的标签治理动作之一。
 *
 * 排序放在最左侧：固定标签的价值一半在「永远在同一位置」，
 * 如果允许它们散落在中间，肌肉记忆就建立不起来。
 */
const MAX_PINNED = 12; // Chrome 也是约 12 个，再压缩会导致图标小到看不清
const TAB_SOFT_LIMIT = 20; // 超过这个数量给一次轻提示，引导用户休眠或关闭

/** 把固定标签整体移到最前，返回是否发生移动（未移动就不必重渲染） */
function reorderPinnedFirst() {
  const pinned = state.tabs.filter((t) => t.pinned);
  if (!pinned.length) return false;
  const rest = state.tabs.filter((t) => !t.pinned);
  const next = [...pinned, ...rest];
  // 逐个比对，避免"所有标签都固定"时白白触发一次重渲染
  const changed = next.some((t, i) => t !== state.tabs[i]);
  if (changed) state.tabs = next;
  return changed;
}

function toggleTabPin(id) {
  const tab = getTab(id);
  if (!tab) return;
  if (!tab.pinned) {
    const pinnedCount = state.tabs.filter((t) => t.pinned).length;
    if (pinnedCount >= MAX_PINNED) {
      toast(`最多固定 ${MAX_PINNED} 个标签，请先取消一些`);
      return;
    }
  }
  tab.pinned = !tab.pinned;
  reorderPinnedFirst();
  renderTabs();
  // 固定改变宽度与位置，需要让内容区重新对齐（否则视图会用旧边界）
  syncStageBounds();
  saveState();
  toast(tab.pinned ? '已固定：' + (tab.title || hostOf(tab.url || '')) : '已取消固定');
}

/**
 * 标签数量提示：只在「刚刚越线」时提示一次，避免每次新建都跳。
 * 用 tabLimitHinted 记忆，降到阈值以下再复位，这样用户关掉一些标签后
 * 下次超限仍能被提醒，而不是永久静音。
 */
let tabLimitHinted = false;
function noteTabCount() {
  const n = state.tabs.length;
  if (n <= TAB_SOFT_LIMIT) {
    tabLimitHinted = false;
    return;
  }
  if (tabLimitHinted) return;
  tabLimitHinted = true;
  const alive = state.tabs.filter((t) => !t.hibernated).length;
  toast(
    `已开 ${n} 个标签（其中 ${alive} 个活跃），可用右键「固定」留住常用页，或让后台标签自动休眠`,
    6000,
  );
}

/**
 * 阅读模式：按当前标签开关。
 *
 * 为什么要把「页面不支持」讲清楚：正文提取是启发式的，
 * 列表页 / 表单页 / 纯图页本来就没有可识别正文。
 * 如果只说"失败"，用户会反复点同一个页面，以为坏了。
 */
async function toggleReaderMode(tabId = state.activeId) {
  if (!IS_ELECTRON || !window.omnibox || !omni.readerToggle) {
    toast('阅读模式仅在桌面版可用');
    return;
  }
  const tab = getTab(tabId);
  if (!tab || tab.kind !== 'page') {
    toast('阅读模式需要在网页标签上使用');
    return;
  }
  try {
    const r = await omni.readerToggle(tabId);
    if (!r || !r.ok) {
      // 已是阅读模式时"退出"不会走这里；其余情况给出可执行的说明
      toast(r && r.message ? r.message : '这个页面暂时无法进入阅读模式');
      syncReaderButton();
      return;
    }
    if (r.title) {
      toast(`已进入阅读模式：${r.title}（约 ${r.readMinutes || 1} 分钟）`);
    } else {
      toast('已退出阅读模式');
    }
    syncReaderButton();
  } catch (_) {
    toast('阅读模式切换失败（页面可能正在加载）');
  }
}

/** 让工具栏按钮反映当前标签是否在阅读模式（切标签/刷新后都要同步） */
async function syncReaderButton() {
  const btn = $('btnReader');
  if (!btn) return;
  btn.classList.remove('accent');
  if (!IS_ELECTRON || !window.omnibox || !omni.readerState) return;
  const tab = activeTab();
  if (!tab || tab.kind !== 'page') return;
  try {
    const st = await omni.readerState(tab.id);
    if (st && st.on) {
      btn.classList.add('accent');
      btn.title = '退出阅读模式';
    } else {
      btn.title = '阅读模式（剥离正文，纯本地排版）';
    }
  } catch (_) {
    /* 状态探测失败不应打扰用户 */
  }
}

/** 静音切换：Electron 走主进程，Web 模式不支持（iframe 无法控制音频） */
async function toggleTabMute(id) {
  const tab = getTab(id);
  if (!tab) return;
  if (!IS_ELECTRON) {
    toast('静音仅在桌面版可用');
    return;
  }
  const next = !tab.muted;
  try {
    const r = await omni.mute(id, next);
    if (r && r.ok) {
      tab.muted = !!r.muted;
      // 静音后声音停掉，audible 可能变 false；保留图标以便再次恢复
      if (r.muted) tab.audible = true;
      renderTabs();
    }
  } catch (_) {
    /* IPC 断开时静默 */
  }
}

/** 标签右键菜单：用轻量自绘面板，避免依赖系统菜单（原生菜单会盖住 UI 层） */
let tabMenuEl = null;
function closeTabMenu() {
  if (tabMenuEl && tabMenuEl.parentNode) tabMenuEl.parentNode.removeChild(tabMenuEl);
  tabMenuEl = null;
}
function openTabMenu(id, x, y) {
  const tab = getTab(id);
  if (!tab) return;
  closeTabMenu();
  const menu = document.createElement('div');
  menu.className = 'tab-menu';
  const items = [
    { label: '重新加载', run: () => reloadTab(tab) },
    {
      label: '复制标签页',
      run: () => {
        if (tab.url) createTab({ url: tab.url, kind: 'page', activate: true });
      },
    },
    {
      label: tab.muted ? '恢复声音' : '静音此标签页',
      run: () => toggleTabMute(id),
      hidden: !IS_ELECTRON || tab.kind !== 'page',
    },
    {
      // 固定放在「关闭」之前：这是治理动作，不该和破坏性操作混在一起
      label: tab.pinned ? '取消固定' : '固定标签页',
      run: () => toggleTabPin(id),
    },
    {
      label: tab.groupId ? '更换标签组…' : '新建标签组…',
      run: () => openGroupAssignModal(id),
    },
    ...(tab.groupId ? [{ label: '从标签组移出', run: () => setTabGroup(id, '') }] : []),
    { sep: true },
    {
      label: '关闭其他标签页',
      // 固定标签受保护：这是固定最核心的承诺，否则用户固定了也会被一并关掉
      run: () => closeOtherTabs(id),
      disabled: state.tabs.filter((t) => t.id !== id && !t.pinned).length === 0,
    },
    {
      label: '关闭右侧标签页',
      run: () => closeTabsToRight(id),
      // 右侧若只剩固定标签，关闭操作同样无意义
      disabled: state.tabs
        .slice(state.tabs.findIndex((t) => t.id === id) + 1)
        .every((t) => t.pinned),
    },
    { label: '关闭标签页', run: () => closeTab(id) },
  ];
  items.forEach((it) => {
    if (it.hidden) return;
    if (it.sep) {
      const s = document.createElement('div');
      s.className = 'tab-menu-sep';
      menu.appendChild(s);
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab-menu-item';
    b.textContent = it.label;
    if (it.disabled) b.disabled = true;
    b.addEventListener('click', () => {
      closeTabMenu();
      it.run();
    });
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  // 贴边回正，避免菜单跑出窗口
  const r = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - r.width - 8);
  const top = Math.min(y, window.innerHeight - r.height - 8);
  menu.style.left = Math.max(4, left) + 'px';
  menu.style.top = Math.max(4, top) + 'px';
  tabMenuEl = menu;
}

/**
 * 关闭其他标签：**保留固定标签**。
 *
 * 这是「固定」最核心的承诺。若这里不跳过固定标签，
 * 用户固定了常驻站点后点一次「关闭其他」就全没了，固定等于白设。
 */
function closeOtherTabs(keepId) {
  state.tabs.filter((t) => t.id !== keepId && !t.pinned).forEach((t) => closeTab(t.id));
  activateTab(keepId);
}
/**
 * 导入书签（Chrome / Edge 导出的 NETSCAPE 书签 HTML）。
 *
 * 为什么必须支持：用户换浏览器时，第一件事就是把旧书签搬过来。
 * 不支持导入的话，书签抽屉越攒越多也只是"新浏览器里的一张白纸"。
 *
 * 解析只认 <A HREF="...">标题</A>，忽略目录层级（扁平化）——
 * 本项目的书签模型就是扁平数组，强行造目录会让后续所有逻辑复杂化，
 * 而实际使用中"搜索"比"翻目录"更快。
 */
function parseBookmarkHtml(html) {
  const out = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const url = String(m[1] || '').trim();
    if (!/^https?:\/\//i.test(url)) continue; // 只收 http(s)：javascript:/file: 不该进书签
    // 标题里可能有实体与 <DT> 残留，统一清理
    let title = String(m[2] || '')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .trim();
    if (!title) title = hostOf(url);
    out.push({ url, title, time: Date.now() });
  }
  return out;
}

/** 把解析结果并入书签（按 URL 去重，保留已有条目的收藏时间） */
function mergeBookmarks(list) {
  const have = new Set(state.bookmarks.map((b) => b.url));
  let added = 0;
  for (const b of list) {
    if (have.has(b.url)) continue;
    state.bookmarks.push(b);
    have.add(b.url);
    added += 1;
  }
  if (added) invalidateLocalSearchIndex();
  return added;
}

/** 选文件 → 读取 → 解析 → 合并（用隐藏 input，不依赖主进程对话框） */
function importBookmarksFromFile(kind) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.html,.htm,text/html';
  input.style.display = 'none';
  document.body.appendChild(input);
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const list = parseBookmarkHtml(reader.result);
      if (!list.length) {
        toast('这个文件里没有可导入的书签（需要浏览器导出的 HTML）');
        return;
      }
      const added = mergeBookmarks(list);
      saveState();
      if (isDrawerOpen() && panelKind === kind) renderPanel(kind);
      renderStartPage();
      toast(
        added
          ? `已导入 ${added} 条书签${added < list.length ? `（跳过 ${list.length - added} 条重复）` : ''}`
          : '这些书签已经都在列表里了',
      );
    };
    reader.onerror = () => toast('文件读取失败');
    reader.readAsText(file, 'utf-8');
  });
  input.click();
}

/** Ctrl+Tab 相邻切换，首尾循环 */
/**
 * Ctrl+Tab 相邻切换，首尾循环；**跳过固定标签**。
 *
 * 为什么跳过：固定标签是常驻的"工具箱"，用户按 Ctrl+Tab 想看的是
 * 正在浏览的那组页面。若把固定页也纳入循环，每轮都要多按几次才能越过它们
 * ——Chrome 也是这个行为，别自作聪明改动。
 *
 * 边界：若所有标签都被固定，则退回为「全部参与循环」，否则 Ctrl+Tab 会彻底失效。
 */
function switchTabBy(delta) {
  if (state.tabs.length < 2) return;
  const movable = state.tabs.filter((t) => !t.pinned);
  const pool = movable.length >= 2 ? movable : state.tabs;
  let start = pool.findIndex((t) => t.id === state.activeId);
  // 当前激活的是固定标签（不在 pool 里）：从第一个可切换项进入循环，而不是原地不动
  if (start < 0) start = pool.findIndex((t) => !t.pinned);
  if (start < 0) start = 0;
  const next = (start + delta + pool.length) % pool.length;
  activateTab(pool[next].id);
}

/** F11 全屏：桌面版走窗口 API（隐藏窗口边框），Web 模式请求浏览器全屏 */
function toggleFullScreen() {
  if (IS_ELECTRON && window.omnibox && omni.toggleFullScreen) {
    omni.toggleFullScreen()
      .then((r) => {
        if (r && typeof r.fullscreen === 'boolean')
          toast(r.fullscreen ? '已进入全屏（F11 退出）' : '已退出全屏');
      })
      .catch(() => {});
    return;
  }
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  } catch (_) {
    /* 浏览器拒绝时忽略 */
  }
}
function closeTabsToRight(id) {
  const idx = state.tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  state.tabs
    .slice(idx + 1)
    .filter((t) => !t.pinned) // 同「关闭其他」：固定标签受保护
    .map((t) => t.id)
    .forEach((tid) => closeTab(tid));
  activateTab(id);
}

/** 只更新发生变化的属性（类名切换 / 标题文本 / favicon），未变化则不触碰 DOM */
function updateTabEl(entry, tab) {
  const isPage = tab.kind === 'page';
  const url = isPage ? tab.url : '';
  const text = isPage ? tab.title : '新标签页';
  const isActive = tab.id === state.activeId;
  const isLoading = !!tab.loading;

  // 无痕标记（同步 class，仅在变化时触碰 DOM）
  const isIncog = !!tab.incognito;
  if (entry.incognito !== isIncog) {
    entry.root.classList.toggle('incognito', isIncog);
    entry.incognito = isIncog;
  }
  // 固定标记：CSS 负责压成图标宽、隐藏标题与关闭按钮。
  // 同时更新 aria-label —— 固定后标题不可见，读屏必须另有一份可读名称，
  // 否则无障碍用户面对一排无字图标无从判断。
  const isPinned = !!tab.pinned;
  if (entry.pinned !== isPinned) {
    entry.root.classList.toggle('pinned', isPinned);
    entry.pinned = isPinned;
  }
  const label = (isPinned ? '已固定：' : '') + (isPage ? tab.title || tab.url : '新标签页');
  if (entry.ariaLabel !== label) {
    entry.root.setAttribute('aria-label', label);
    entry.ariaLabel = label;
  }
  if (entry.active !== isActive) {
    entry.root.classList.toggle('active', isActive);
    entry.active = isActive;
    // 同步给屏幕阅读器：选中项写成 aria-selected=true，并让它成为唯一可 Tab 进入的标签
    entry.root.setAttribute('aria-selected', isActive ? 'true' : 'false');
    entry.root.tabIndex = isActive ? 0 : -1;
  }
  if (entry.loading !== isLoading) {
    entry.root.classList.toggle('loading', isLoading);
    entry.loading = isLoading;
  }
  // 音频：出声才显示喇叭；静音时换图标并降低不透明度
  const audible = !!tab.audible;
  const muted = !!tab.muted;
  if (entry.audible !== audible) {
    entry.root.classList.toggle('audible', audible);
    entry.audible = audible;
  }
  if (entry.muted !== muted) {
    entry.root.classList.toggle('muted', muted);
    entry.audio.textContent = muted ? '🔇' : '🔊';
    entry.audio.title = muted ? '恢复此标签页的声音' : '静音此标签页';
    entry.muted = muted;
  }
  entry.root.title = isPage ? tab.url : '新标签页';

  if (entry.text !== text) {
    entry.title.textContent = text;
    entry.text = text;
  }

  // favicon 仅在 url / kind 变化时重建，避免标题高频变化时重复请求网络图标
  if (entry.url !== url || entry.kind !== tab.kind) {
    const newFav = buildFavicon(tab.title, url, 'tab-fav');
    entry.fav.replaceWith(newFav);
    entry.fav = newFav;
    entry.url = url;
    entry.kind = tab.kind;
  }
}

/** 同步内容区：只显示当前标签的 iframe / 起始页 / 失败提示 */
function syncStage() {
  const tab = activeTab();
  const isStart = !tab || tab.kind === 'start';

  // 离开起始页立即停转粒子循环：不必等下一帧 frame() 命中 hidden 判断，
  // 否则切标签后仍会多跑一帧，且测试里 running() 会短暂为 true（时序 flake）。
  if (!isStart && window.__liquid && window.__liquid.stop) window.__liquid.stop();
  // GS5-P13：离开起始页（切标签/打开网页）时清掉搜索引导描边层——fixed + BODY，
  // 不随 startPage.hidden 隐藏，残留会浮在其他页面文字之上。
  if (!isStart && typeof gs2ClearAll === 'function') gs2ClearAll();

  if (IS_KERNEL) {
    $('startPage').hidden = !isStart;
    $('fallback').hidden = true;
    frames.forEach((f) => {
      f.style.display = 'none';
    });
    if (isStart) {
      window.remoteKernel.show(false);
      if (tab) renderStartPage();
      return;
    }
    window.remoteKernel.show(true);
    window.remoteKernel.activate(tab.id);
    if (tab.needsLoad && tab.url) {
      tab.needsLoad = false;
      loadTabUrl(tab, tab.url, { push: false });
    }
    return;
  }

  if (IS_ELECTRON) {
    // 原生视图层：切换活动视图并同步矩形；起始页时全部隐藏
    $('startPage').hidden = !isStart;
    $('fallback').hidden = true;
    // 切换前先按统一判断复位让位状态（切标签后卡片不保留，视图要回来）
    applyContentViewLayout();
    const layout = contentLayoutNow();
    if (isStart) {
      omni.activate(null, layout.bounds);
      if (tab) renderStartPage();
      if ($('startPage').dataset.view === 'browse' && window.resumeLiquid) window.resumeLiquid();
      return;
    }
    if (tab.needsLoad && tab.url) {
      tab.needsLoad = false;
      loadTabUrl(tab, tab.url, { push: false });
      return;
    }
    omni.activate(tab.id, layout.bounds);
    return;
  }

  frames.forEach((frame, id) => {
    frame.style.display = id === state.activeId && !isStart ? 'block' : 'none';
  });
  $('startPage').hidden = !isStart;

  if (isStart) {
    hideFallback();
    if (tab) renderStartPage();
    if ($('startPage').dataset.view === 'browse' && window.resumeLiquid) window.resumeLiquid();
    return;
  }

  // 恢复会话后首次激活的网页标签，此时才真正创建 iframe 并加载
  if (tab.needsLoad && !tab.loading) {
    tab.needsLoad = false;
    loadTabUrl(tab, tab.url, { push: false });
  }

  if (tab.suspect && !tab.fallbackHidden) showFallback(tab, tab.failReason);
  else hideFallback();
}

/** 地址栏前置图标：锁 / 地球 / 主页。统一 24×24、1.6px 线性描边，随 currentColor 变色 */
const ADDR_SCHEME_ICONS = {
  lock: '<span class="glyph"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="5.6" y="10.6" width="12.8" height="8.4" rx="2"/><path d="M8.8 10.6V8.2a3.2 3.2 0 0 1 6.4 0v2.4"/></svg></span>',
  globe:
    '<span class="glyph"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M4 12h16"/><path d="M12 4c2.4 2.4 2.4 13.6 0 16"/><path d="M12 4c-2.4 2.4-2.4 13.6 0 16"/></svg></span>',
  home: '<span class="glyph"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.2 12 4.6l8 6.6"/><path d="M6.6 10.2V19.2h10.8v-9"/></svg></span>',
};

/** 同步地址栏、按钮可用状态、收藏星标 */
function syncChrome() {
  // 无痕状态透到 body，供地址栏描边等全局样式使用
  const cur = activeTab();
  document.body.classList.toggle('incognito-active', !!(cur && cur.incognito));
  const tab = activeTab();
  const addr = $('addrInput');
  if (document.activeElement !== addr) {
    addr.value = tab && tab.kind === 'page' ? tab.url : '';
  }
  const isPage = !!(tab && tab.kind === 'page');
  $('addrScheme').innerHTML =
    ADDR_SCHEME_ICONS[isPage ? (tab.url.startsWith('https') ? 'lock' : 'globe') : 'home'];

  const marked = isPage && isBookmarked(tab.url);
  const star = $('btnStar');
  star.disabled = !isPage;
  star.classList.toggle('on', marked);
  star.title = marked ? '取消收藏' : '收藏当前页面';

  // 私密收藏🔒：非页面禁用；锁定态弱化；已解锁且当前页已收藏时点亮
  const priv = $('btnPrivate');
  if (priv) {
    priv.disabled = !isPage || !IS_ELECTRON;
    priv.classList.toggle('locked', privateBmLocked);
    priv.classList.toggle('on', !privateBmLocked && privateBmUrls.has(tab && tab.url));
    priv.title = !IS_ELECTRON
      ? '私密收藏仅桌面版可用'
      : privateBmLocked
        ? '私密收藏（已锁定，点击解锁）'
        : privateBmUrls.has(tab && tab.url)
          ? '取消私密收藏'
          : '私密收藏当前页面';
  }

  $('btnReload').disabled = !isPage;

  // 「在新窗口打开当前页」：无页面时禁用；登录墙站点高亮提示（一键切出）
  const popout = $('btnPopout');
  popout.disabled = !isPage;
  const onLoginWall = isPage && OMNI_ANTIBOT_HOSTS.has(hostOfUrl(tab.url));
  popout.classList.toggle('accent', onLoginWall);
  popout.title = onLoginWall
    ? '在新窗口打开当前页（该站点为登录墙站点，推荐在此打开）'
    : '在新窗口打开当前页';

  updateNavButtons();
}

/** 前进/后退按钮可用状态 */
function updateNavButtons() {
  const tab = activeTab();
  const isPage = !!(tab && tab.kind === 'page');
  $('btnBack').disabled = !isPage || tab.histIdx <= 0;
  $('btnForward').disabled = !isPage || tab.histIdx >= tab.hist.length - 1;
  if (IS_ELECTRON && isPage) {
    const tabId = tab.id;
    omni.state(tabId)
      .then((s) => {
        if (!s || state.activeId !== tabId) return;
        $('btnBack').disabled = !s.canGoBack;
        $('btnForward').disabled = !s.canGoForward;
      })
      .catch(() => {});
  }
}

/* ==================== 5.6 代理渲染（实验）：被拦站点的内部打开 ==================== */
// 目标站点通过 X-Frame-Options/CSP 禁止 iframe 内嵌时，iframe 改走引擎的文档代理
// /proxy?url=…（服务端抓取不受该头约束）。只读浏览：登录、SPA 交互受限。
const PROXY_HOST_KEY = 'mini-browser.proxyHosts.v1';
// 内置「登录墙站点」：这类站点对无登录态请求一律跳登录/风控（实测知乎对所有
// 无 Cookie 请求 302 → signin，换 UA 无效），服务端抓取只会拿到登录墙或 404 页。
// 它们不走代理、直接 iframe 渲染（站点不发 XFO 时能看到正常登录页），优先级高于
// 用户点过的「内部打开」记忆。
const OMNI_ANTIBOT_HOSTS = new Set([
  'zhihu.com',
  'www.zhihu.com',
  'm.zhihu.com',
  'zhuanlan.zhihu.com',
]);
let proxyHosts = new Set();
try {
  proxyHosts = new Set(JSON.parse(localStorage.getItem(PROXY_HOST_KEY) || '[]'));
} catch (e) {
  proxyHosts = new Set();
}

function saveProxyHosts() {
  try {
    localStorage.setItem(PROXY_HOST_KEY, JSON.stringify([...proxyHosts]));
  } catch (e) {}
}

function hostOfUrl(u) {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch (e) {
    return '';
  }
}

/** 标签页是否应走代理：登录墙站点强制直连，其余看用户的「内部打开」记忆 */
function shouldProxyUrl(url) {
  const h = hostOfUrl(url);
  if (OMNI_ANTIBOT_HOSTS.has(h)) return false;
  return proxyHosts.has(h);
}

/** iframe 实际加载的 src：代理标签包一层 /proxy，地址栏/历史/回写仍用真实 URL */
function frameSrcFor(url) {
  return shouldProxyUrl(url) ? OMNI_BASE + '/proxy?url=' + encodeURIComponent(url) : url;
}

function rememberProxyHost(url) {
  const h = hostOfUrl(url);
  if (!h || proxyHosts.has(h)) return;
  proxyHosts.add(h);
  saveProxyHosts();
}

function forgetProxyHost(url) {
  const h = hostOfUrl(url);
  if (!h) return;
  proxyHosts.delete(h);
  saveProxyHosts();
}

/** 被拦后点「内部打开」：记忆该站 + 重建 iframe 走代理 */
function openViaProxy(tab) {
  rememberProxyHost(tab.url);
  // 登录墙站点（知乎等）不走代理：直接 iframe 渲染出它们的登录页，比 404 风控页有用
  if (!shouldProxyUrl(tab.url)) {
    toast('该站点需要登录（登录墙），已用直连方式打开；完整体验请用「在新窗口打开」');
  }
  const frame = frames.get(tab.id);
  if (frame) {
    frame.remove();
    frames.delete(tab.id);
  }
  if (tab.timer) {
    clearTimeout(tab.timer);
    tab.timer = null;
  }
  tab.loading = false;
  tab.suspect = false;
  tab.failReason = '';
  tab.fallbackHidden = false;
  hideFallback();
  loadTabUrl(tab, tab.url, { push: false });
  renderTabs();
  syncStage();
  syncChrome();
}

/** 代理页 postMessage：loaded（标题上报）/ navigate（站内链接点击）/ proxyError */
function handleProxyMessage(e) {
  const d = e && e.data;
  if (!d || d.__omniboxProxy !== true) return;
  // 消息可能来自其他 frame，找到对应标签页
  let tab = null;
  for (const t of state.tabs) {
    const f = frames.get(t.id);
    if (f && f.contentWindow === e.source) {
      tab = t;
      break;
    }
    if (t.kind === 'page' && !f && shouldProxyUrl(t.url)) {
      tab = t;
      break;
    }
  }
  if (!tab) return;

  if (d.type === 'loaded') {
    tab.proxyError = '';
    if (d.title && d.title.trim() && d.title !== 'omnibox-proxy error') {
      tab.title = d.title.trim();
      const entry = state.history.find((h) => h.url === tab.url);
      if (entry) entry.title = tab.title;
    }
    // 代理页真实内容到达 → 无条件清除超时/被拦误报（慢链路下内容可能晚于 8s 判定才到）
    if (tab.timer) {
      clearTimeout(tab.timer);
      tab.timer = null;
    }
    tab.loading = false;
    tab.suspect = false;
    tab.failReason = '';
    renderTabs();
    if (tab.id === state.activeId) {
      hideFallback();
      syncChrome();
    }
    saveState();
    return;
  }
  if (d.type === 'proxyError') {
    tab.proxyError = typeof d.message === 'string' ? d.message : '';
    tab.loading = false;
    if (tab.timer) {
      clearTimeout(tab.timer);
      tab.timer = null;
    }
    tab.suspect = true;
    tab.failReason = 'proxy';
    renderTabs();
    if (tab.id === state.activeId) showFallback(tab, 'proxy');
    return;
  }
  if (d.type === 'navigate' && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) {
    navigateTo(tab, d.url);
  }
}

/* ==================== 5. 导航与页面加载 ==================== */
/** 为标签页创建（或复用）iframe */
function ensureFrame(tab) {
  if (frames.has(tab.id)) return frames.get(tab.id);
  const frame = document.createElement('iframe');
  frame.className = 'page-frame';
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.addEventListener('load', () => onFrameLoad(tab));
  frames.set(tab.id, frame);
  $('frames').appendChild(frame);
  return frame;
}

/** 开始一次加载计时（超时判定用） */
function beginLoad(tab) {
  tab.loading = true;
  tab.navStartedAt = performance.now();
  tab.suspect = false;
  tab.failReason = '';
  tab.proxyError = '';
  tab.fallbackHidden = false;
  if (tab.timer) clearTimeout(tab.timer);
  const loadLimit = shouldProxyUrl(tab.url) ? PROXY_LOAD_TIMEOUT_MS : LOAD_TIMEOUT;
  tab.timer = setTimeout(() => {
    if (!tab.loading) return;
    tab.loading = false;
    tab.suspect = true;
    tab.failReason = 'timeout';
    renderTabs();
    if (tab.id === state.activeId) showFallback(tab, 'timeout');
  }, loadLimit);
}

/**
 * 核心加载：设置地址、维护前进/后退栈、写入 iframe。
 * push=false 用于后退/前进/恢复会话，不产生新的历史栈条目。
 */
function loadTabUrl(tab, url, opts = {}) {
  if (!tab || !url) return;
  tab.kind = 'page';
  tab.url = url;
  tab.title = hostOf(url);
  tab.needsLoad = false;
  tab.crashRetried = false; // 新的导航开始，重置崩溃自动重试额度
  // 新导航重置网络重试额度。自动重试走 reloadTab（不经此处），
  // 因此不会被重置，保证退避次数不会因重试本身而无限续期。
  tab.netRetryCount = 0;
  beginLoad(tab);

  if (opts.push !== false) {
    const current = tab.hist[tab.histIdx];
    if (current !== url) {
      tab.hist = tab.hist.slice(0, tab.histIdx + 1);
      tab.hist.push(url);
      tab.histIdx = tab.hist.length - 1;
    }
  }

  if (IS_KERNEL) {
    // 完整模式：交给服务端真实 Chromium，页面保留原始 origin
    if (tab.timer) {
      clearTimeout(tab.timer);
      tab.timer = null;
    }
    tab.loading = true;
    tab.suspect = false;
    tab.failReason = '';
    window.remoteKernel.navigate(tab.id, url);
    window.remoteKernel.activate(tab.id);
    window.remoteKernel.show(true);
    renderTabs();
    return;
  }

  if (IS_ELECTRON) {
    // 真浏览器路径：清掉 iframe 层的加载计时（由主进程 did-start/stop-loading 驱动）
    if (tab.timer) {
      clearTimeout(tab.timer);
      tab.timer = null;
    }
    tab.loading = true;
    // 新导航：收起失败卡并恢复原生视图（若查找条还开着，保持让出那一条）
    hideFallback();
    omni.ensure(tab.id, url, { incognito: !!tab.incognito });
    omni.activate(tab.id, contentLayoutNow().bounds);
    omni.navigate(tab.id, url, { incognito: !!tab.incognito });
    renderTabs();
    return;
  }

  const frame = ensureFrame(tab);
  frame.style.display = 'block';
  // 代理页与浏览器同源：不 sandbox 的话，被代理站点的 JS 可以改写 parent.location
  // 或操纵父页面（同源特权），把整个迷你浏览器替换掉——「无法返回主页」的根源。
  // sandbox 只留 allow-scripts：页面只能安静渲染，postMessage 上报照常工作。
  if (shouldProxyUrl(url)) frame.setAttribute('sandbox', 'allow-scripts');
  else frame.removeAttribute('sandbox');
  frame.src = frameSrcFor(url);
}

/** iframe load 事件：用“耗时”启发式判断是否加载了浏览器错误页 */
function onFrameLoad(tab) {
  if (!tab.loading) return;
  const frame = frames.get(tab.id);

  // 忽略 iframe 初始 about:blank 的 load
  try {
    const doc = frame && frame.contentDocument;
    if (doc && doc.URL === 'about:blank') return;
  } catch (e) {
    // 跨域访问抛出异常是正常现象，继续按已加载处理
  }

  tab.loading = false;
  if (tab.timer) {
    clearTimeout(tab.timer);
    tab.timer = null;
  }
  const elapsed = performance.now() - tab.navStartedAt;

  // 同源页面可以直接读取内容，能读到就说明页面真实加载成功；
  // 跨域被拦截或加载错误页时读不到，才用地耗时启发式提示用户。
  let readable = false;
  try {
    const doc = frame && frame.contentDocument;
    if (doc) {
      readable = true;
      const t = doc.title;
      if (t && t.trim()) {
        tab.title = t.trim();
        // 同源页面加载后可拿到真实标题，顺手更新历史条目
        const entry = state.history.find((h) => h.url === tab.url);
        if (entry) entry.title = tab.title;
      }
    }
  } catch (e) {
    /* 跨域不可读，属正常现象 */
  }

  // 代理页经 sandbox 隔离后对外不可读，其真实性由服务端与 postMessage 通道保证，
  // 不参与「加载过快」误报判定（缓存命中 15ms 的代理页会被误判成被拦页）
  if (shouldProxyUrl(tab.url)) readable = true;

  tab.suspect = elapsed < SUSPECT_FAST_LOAD && !readable;
  tab.failReason = tab.suspect ? 'fast' : '';
  tab.needsLoad = false;

  renderTabs();
  if (tab.id === state.activeId) {
    if (tab.suspect && !tab.fallbackHidden) showFallback(tab, 'fast');
    else hideFallback();
    syncChrome();
  }
  saveState();
}

function showFallback(tab, reason) {
  // 登录墙站点代理无意义（拿到的是登录墙/风控页），不提供「内部打开」
  const antibot = !!(tab.url && OMNI_ANTIBOT_HOSTS.has(hostOfUrl(tab.url)));
  const crashed = reason === 'crash';
  // 桌面壳的网络失败自带归因（explainNetError：DNS 解析失败 / 连接超时…），
  // 走独立文案分支；iframe / X-Frame-Options 那套只留给 Web 模式。
  const netFail = IS_ELECTRON && !crashed;
  // 崩溃页与「被站点拒绝嵌入」是两件事：图标、标题、按钮都要跟着换，
  // 否则用户会看到一张与自己处境无关的解释卡。
  $('fbProxy').hidden = antibot || crashed || netFail;
  $('fbOpen').textContent = crashed ? '在新标签页重新打开' : '在新窗口打开';
  $('fbDismiss').hidden = crashed;
  $('fbIcon').textContent = crashed ? '💥' : netFail ? '⚠️' : '🛡️';
  $('fbTitle').textContent = crashed
    ? '页面已崩溃'
    : netFail
      ? (tab.netExplain && tab.netExplain.title) || '页面加载失败'
      : '这个页面可能不允许被嵌入';
  $('fbUrl').textContent = (netFail ? tab.netUrl : tab.url) || '';
  $('fbReason').textContent = crashed
    ? '这个标签的页面进程异常退出了（通常是页面本身占内存过多或触发了渲染进程崩溃）。已经自动重新加载过一次；若仍然崩溃，可以点「重新加载」再试，或换个方式打开该页面。'
    : netFail
      ? tab.netExplain
        ? tab.netExplain.detail + '（错误码 ' + tab.netCode + '）'
        : '页面加载失败：' + (tab.netDesc || '未知错误')
      : reason === 'timeout'
        ? '等待较长时间仍未加载完成，可能是网络不可达，或该站点禁止被 iframe 嵌入。可以稍后重试，或在新窗口打开。'
        : reason === 'proxy'
          ? '代理加载失败（' +
            (tab.proxyError || '原因未知') +
            '）。目标站点可能当前不可达或被反爬拦截；若它需要代理工具才能访问，开启代理后重新加载即可，也可以改用新窗口打开。'
          : antibot
            ? '该站点需要登录（登录墙）：无登录态的请求会被跳转到登录页或风控拦截，迷你浏览器内无法完整显示。建议「在新窗口打开」使用完整功能。'
            : '目标站点可能通过 X-Frame-Options 或 CSP 禁止被 iframe 嵌入。这是浏览器的安全限制，纯前端无法绕过；可尝试「内部打开（实验）」经由本机引擎代理渲染。';
  $('fallback').hidden = false;
  // 这张卡整块覆盖内容区，缩一条没有意义：直接让原生视图让位
  applyContentViewLayout();
}

function hideFallback() {
  $('fallback').hidden = true;
  applyContentViewLayout();
}

/** 记录到全局浏览历史（按 URL 去重，最新的在最前） */
/**
 * 记录到全局浏览历史（按 URL 去重，最新的在最前）。
 *
 * incognito=true 时**完全不写**：无痕的承诺是"不留下记录"，
 * 只清 sessionStorage 但历史里留着 URL 是假无痕。
 * 调用方要把当前标签的 incognito 标记透传进来。
 */
/** V2b：按当前活动标签 URL 关联历史条目写状态；未命中或无有效 URL 时静默跳过（不外发、不新建条目）。 */
function markPageStatus(status, url) {
  if (!PAGE_STATUSES.includes(status)) return false;
  const target = url || (IS_ELECTRON && activeTab() ? activeTab().url || '' : '');
  if (!target || !/^https?:\/\//i.test(target)) return false;
  const entry = state.history.find((h) => h.url === target);
  if (!entry) return false;
  entry.status = status;
  saveState();
  return true;
}

function recordHistory(url, title, incognito) {
  if (incognito) return;
  state.history = state.history.filter((h) => h.url !== url);
  state.history.unshift({ url, title: title || hostOf(url), time: Date.now(), status: 'reading' });
  if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
  invalidateLocalSearchIndex();
  saveState();
}

/** 在指定标签页打开地址（会进入前进/后退栈） */
function navigateTo(tab, url) {
  if (!tab || !url) return;
  const same = tab.kind === 'page' && tab.url === url;
  if (same) {
    reloadTab(tab);
    recordHistory(url, tab.title, tab.incognito);
    return;
  }
  loadTabUrl(tab, url, { push: true });
  recordHistory(url, tab.title, tab.incognito);
  if (tab.id !== state.activeId) state.activeId = tab.id;
  renderTabs();
  syncStage();
  syncChrome();
  saveState();
}

function navigateActiveUrl(url, title) {
  if (!url) return;
  const tab = activeTab();
  if (!tab) {
    const created = createTab({ url, kind: 'page', activate: true });
    recordHistory(url, hostOf(url), created && created.incognito);
  } else {
    navigateTo(tab, url);
  }
  omniReportVisit(url, title); // 导航回写引擎（fire-and-forget，不阻塞打开）
  hideOmni();
  $('addrInput').blur();
}

/** 处理地址栏输入：学术指令优先；完整网址直接访问，关键词走默认搜索引擎 */
function submitAddress() {
  const raw = $('addrInput').value;
  if (handleScholarCommand(raw)) return;
  recordUsage('search');
  const url = normalizeInput(raw);
  if (url) navigateActiveUrl(url);
}

function histStep(dir) {
  const tab = activeTab();
  if (!tab || tab.kind !== 'page') return;
  if (IS_KERNEL) {
    if (dir < 0) window.remoteKernel.back(tab.id);
    else window.remoteKernel.forward(tab.id);
    return;
  }
  if (IS_ELECTRON) {
    // 真浏览器语义：用 Chromium 自己的会话历史（含 302/站内跳转），
    // 而不是 UI 侧记录的那份简化栈
    if (dir < 0) omni.back(tab.id);
    else omni.forward(tab.id);
    return;
  }
  const next = tab.histIdx + dir;
  if (next < 0 || next >= tab.hist.length) return;
  tab.histIdx = next;
  loadTabUrl(tab, tab.hist[next], { push: false });
  renderTabs();
  syncStage();
  syncChrome();
  saveState();
}

function goBack() {
  histStep(-1);
}
function goForward() {
  histStep(1);
}

/** 刷新：重建 iframe，确保绕过缓存状态并重新触发加载判定 */
function reloadTab(tab = activeTab()) {
  if (!tab || tab.kind !== 'page' || !tab.url) return;
  if (IS_KERNEL) {
    window.remoteKernel.reload(tab.id);
    tab.loading = true;
    renderTabs();
    return;
  }
  if (IS_ELECTRON) {
    omni.reload(tab.id);
    renderTabs();
    syncChrome();
    return;
  }
  const frame = frames.get(tab.id);
  if (frame) {
    frame.remove();
    frames.delete(tab.id);
  }
  if (tab.timer) {
    clearTimeout(tab.timer);
    tab.timer = null;
  }
  loadTabUrl(tab, tab.url, { push: false });
  renderTabs();
  syncStage();
  syncChrome();
  saveState();
}

/** 主页：把当前标签页变为起始页 */
function goHome() {
  const tab = activeTab();
  if (!tab) {
    createTab({ activate: true });
    return;
  }
  if (tab.timer) {
    clearTimeout(tab.timer);
    tab.timer = null;
  }
  const frame = frames.get(tab.id);
  if (frame) {
    frame.remove();
    frames.delete(tab.id);
  }

  tab.kind = 'start';
  tab.url = '';
  tab.title = '新标签页';
  tab.hist = [];
  tab.histIdx = -1;
  tab.loading = false;
  tab.suspect = false;
  tab.failReason = '';
  tab.fallbackHidden = false;
  tab.needsLoad = false;

  renderTabs();
  syncStage();
  syncChrome();
  saveState();
}

/**
 * 从起始页/书签/历史等入口打开链接。
 * 是否新标签页由设置项控制；forceNew 可强制新建。
 */
function openUrl(url, opts = {}) {
  if (!url) return;
  const tab = activeTab();
  const useNew = opts.newTab === true || state.settings.openInNew || !tab;
  // 无痕窗口里新开的链接必须仍是无痕的，否则点一个链接就"退出"了隐私模式
  const keepIncognito = !!(tab && tab.incognito) || !!opts.incognito;
  if (useNew) {
    const created = createTab({ url, kind: 'page', activate: true, incognito: keepIncognito });
    recordHistory(url, hostOf(url), created && created.incognito);
    syncChrome();
  } else {
    navigateTo(tab, url);
  }
  if (isDrawerOpen()) closeDrawer();
}

/* ==================== 私密收藏（独立密码 + AES-256-GCM 密文） ====================
 * 与普通书签完全隔离：不进 localStorage、不进历史、不进地址栏联想。
 * 明文列表只在解锁态由主进程解密后短暂驻留本模块变量，锁定即清空。
 */
let privateBmLocked = true; // 初值=锁定，UI 初始化后向主进程查询真实状态
let privateBmReady = false; // 是否已查询过主进程状态
let privateBmItems = []; // [{id,url,title,time}]，仅解锁态有值
const privateBmUrls = new Set(); // 当前已私密收藏的 URL，供🔒星标高亮

/** 查询主进程私密收藏状态；成功后刷新内存标记与 UI。 */
async function refreshPrivateBmState() {
  if (!IS_ELECTRON || !window.omnibox || !omni.privateBmState) return null;
  const st = await omni.privateBmState().catch(() => null);
  if (!st) return null;
  privateBmLocked = !!st.locked;
  privateBmReady = true;
  if (privateBmLocked) {
    privateBmItems = [];
    privateBmUrls.clear();
  } else {
    const r = await omni.privateBmList().catch(() => null);
    privateBmItems = r && Array.isArray(r.items) ? r.items : [];
    privateBmUrls.clear();
    privateBmItems.forEach((b) => privateBmUrls.add(b.url));
  }
  refreshAccountBar();
  syncChrome();
  if (isDrawerOpen() && panelKind === 'private') renderPanel('private');
  return st;
}

/** 地址栏🔒：未建立→引导建库；锁定→引导解锁；已解锁→收藏/取消当前页。 */
async function togglePrivateBookmark() {
  if (!IS_ELECTRON || !window.omnibox || !omni.privateBmState) {
    toast('私密收藏仅桌面版可用');
    return;
  }
  const tab = activeTab();
  if (!tab || tab.kind !== 'page' || !tab.url) return;
  const st = await omni.privateBmState().catch(() => null);
  if (!st) {
    toast('私密收藏不可用');
    return;
  }
  privateBmLocked = !!st.locked;
  privateBmReady = true;

  // 尚未建立：引导设置独立密码
  if (!st.exists) {
    openPrivateSetupModal(() => togglePrivateBookmark());
    return;
  }
  // 已锁定：引导解锁，解锁后继续本次收藏动作
  if (st.locked) {
    openPrivateUnlockModal(() => togglePrivateBookmark());
    return;
  }

  // 已解锁：收藏 / 取消当前页（URL 以主进程当前标签为准）
  const norm = normalizeUrlForPrivate(tab.url);
  if (privateBmUrls.has(tab.url) || privateBmUrls.has(norm)) {
    const hit = privateBmItems.find((b) => b.url === tab.url || b.url === norm);
    if (hit) await omni.privateBmRemove(hit.id).catch(() => null);
    toast('已取消私密收藏');
  } else {
    const r = await omni.privateBmAdd(tab.title || hostOf(tab.url)).catch(() => null);
    toast(r && r.ok ? '已加入私密收藏' : '收藏失败：' + ((r && r.error) || '未知'));
  }
  await refreshPrivateBmState();
}

/** URL 规范化兜底（主进程用 new URL 规整过，这里做同样的尾部斜杠兼容读取）。 */
function normalizeUrlForPrivate(u) {
  try {
    return new URL(u).href;
  } catch {
    return u;
  }
}

/** 建立私密收藏：独立密码，两次确认。 */
function openPrivateSetupModal(onDone) {
  openModal({
    title: '建立私密收藏',
    okText: '建立',
    bodyHTML:
      '<p style="margin:0 0 12px;font-size:12.5px;line-height:1.6;opacity:.8">' +
      '私密收藏使用独立密码（与密码保险库互不相通），网址与标题以 AES-256-GCM 密文存在本机，不进历史、不进地址栏联想。密码只用于本机派生密钥，不上传、不保存、也无法找回。</p>' +
      '<label style="display:block;margin-bottom:8px;font-size:12px">密码（至少 8 位）<input type="password" name="p1" autocomplete="new-password" style="' +
      p1InputStyle +
      '"></label>' +
      '<label style="display:block;font-size:12px">再输入一次<input type="password" name="p2" autocomplete="new-password" style="' +
      p1InputStyle +
      '"></label>',
    onSubmit: (v) => {
      if (!v.p1 || v.p1.length < 8) {
        toast('密码至少 8 位');
        return false;
      }
      if (v.p1 !== v.p2) {
        toast('两次输入不一致');
        return false;
      }
      omni.privateBmSetup(v.p1)
        .then(async (r) => {
          if (!r || !r.ok) {
            toast('建立失败：' + ((r && r.error) || '未知'));
            return;
          }
          toast('私密收藏已建立');
          await refreshPrivateBmState();
          if (typeof onDone === 'function') onDone();
        })
        .catch(() => toast('建立失败'));
    },
  });
}

/** 解锁私密收藏。 */
function openPrivateUnlockModal(onDone) {
  openModal({
    title: '解锁私密收藏',
    okText: '解锁',
    bodyHTML:
      '<p style="margin:0 0 12px;font-size:12.5px;opacity:.8">输入建立私密收藏时设置的独立密码。密钥只在解锁期间驻留内存。</p>' +
      '<label style="display:block;font-size:12px">密码<input type="password" name="pw" autocomplete="current-password" style="' +
      p1InputStyle +
      '"></label>',
    onSubmit: (v) => {
      if (!v.pw) {
        toast('请输入密码');
        return false;
      }
      omni.privateBmUnlock(v.pw)
        .then(async (r) => {
          if (!r || !r.ok) {
            toast('解锁失败：' + ((r && r.error) || '密码不正确'));
            return;
          }
          toast('私密收藏已解锁');
          await refreshPrivateBmState();
          if (typeof onDone === 'function') onDone();
        })
        .catch(() => toast('解锁失败'));
    },
  });
}

function isBookmarked(url) {
  return state.bookmarks.some((b) => b.url === url);
}

/** 收藏 / 取消收藏当前页面 */
function toggleBookmark() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'page' || !tab.url) return;
  const idx = state.bookmarks.findIndex((b) => b.url === tab.url);
  if (idx >= 0) {
    state.bookmarks.splice(idx, 1);
    toast('已取消收藏');
  } else {
    state.bookmarks.unshift({
      url: tab.url,
      title: tab.title || hostOf(tab.url),
      time: Date.now(),
    });
    toast('已添加到书签');
  }
  invalidateLocalSearchIndex();
  saveState();
  syncChrome();
  if (isDrawerOpen() && panelKind === 'bookmarks') renderPanel('bookmarks');
}

/* ==================== 5.5 地址栏智能（omnibox 引擎） ==================== */
// 本地引擎服务（demo/server.ts，默认 :4321）。由引擎的 /app 页面打开时与引擎同源，
// 直接用相对路径；以 file:// 双击直开时退回 4321 端口直连。
// 引擎不可达时整条链路降级：联想回退本地子串匹配，回车回退 normalizeInput 判定。
const OMNI_BASE = location.protocol.startsWith('http') ? '' : 'http://localhost:4321';
const OMNI_SYNC_KEY = 'mini-browser.omniSynced.v1';
const OMNI_DEBOUNCE_MS = 100;
const OMNI_TIMEOUT_MS = 1500;
const OMNI_SOURCE_LABEL = { hot: '热门', trie: '直达', fts: '全文', vec: '语义' };

// 隐私防护：引擎服务要求本机 UI 带 token 才查真实库；外部访问者拿到的 token 只能查诱饵库。
// token 通过 /api/session 握手获得（回环请求自动拿真 token），进程内缓存，失败时退化为不带 token
// ——服务端会把无 token 请求同样导向诱饵库，因此这里失败不会造成"绕过鉴权"。
let omniToken = '';
let omniTokenPending = null;
function omniEnsureToken() {
  if (omniToken) return Promise.resolve(omniToken);
  if (omniTokenPending) return omniTokenPending;
  omniTokenPending = fetch(OMNI_BASE + '/api/session', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      omniToken = d && typeof d.token === 'string' ? d.token : '';
      omniTokenPending = null;
      return omniToken;
    })
    .catch(() => {
      omniTokenPending = null;
      return '';
    });
  return omniTokenPending;
}
/** 统一的引擎请求头：带 token 时用 header，否则保持原样（服务端静默降级） */
function omniHeaders() {
  const h = { 'content-type': 'application/json' };
  if (omniToken) h['x-omni-token'] = omniToken;
  return h;
}

let omniSeq = 0; // 请求序号：只认最后一笔，防止慢的旧响应覆盖新响应
let omniTimer = null;
let omniAbort = null;
let omniOnline = null; // null=未知；true/false 为引擎可达性（驱动降级）
let omniRows = []; // 当前下拉的扁平行：{url, title, kind}
let omniSelected = 0;
// 联网建议：默认关闭（local-first 零请求承诺）。状态与主进程 suggest.json 对齐，
// 只有 status.enabled===true 且用户正在输入时才会经 IPC 走主进程受控代理。
let suggestOnlineEnabled = false;
let suggestSeq = 0;
let suggestCache = new Map(); // 查询词 → 建议文本数组，避免逐键请求

/** 引擎的 engineHint（!g / !bd 等）映射到本浏览器的搜索引擎表 */
function omniEngineFor(parse) {
  const hint = parse && parse.engineHint ? String(parse.engineHint).toLowerCase() : '';
  const keyMap = {
    g: 'google',
    google: 'google',
    b: 'bing',
    bing: 'bing',
    bd: 'baidu',
    baidu: 'baidu',
  };
  return (
    SEARCH_ENGINES[keyMap[hint] || ''] ||
    SEARCH_ENGINES[state.settings.engine] ||
    SEARCH_ENGINES.bing
  );
}

/** 输入本身像地址时给出直达 URL；搜索地址不算直达（沿用 normalizeInput 的判定） */
function omniDirectUrl(input) {
  const u = normalizeInput(input);
  if (!u) return null;
  for (const k in SEARCH_ENGINES) {
    if (u.startsWith(SEARCH_ENGINES[k].query)) return null;
  }
  return u;
}

/** 用引擎返回的 matchRanges 做切片高亮；这里不做任何字符串匹配 */
function omniHighlight(text, ranges, field) {
  const s = String(text == null ? '' : text);
  const list = (ranges || [])
    .filter((r) => r && r.field === field && Number.isFinite(r.start) && Number.isFinite(r.end))
    .map((r) => ({
      start: Math.max(0, Math.min(s.length, r.start)),
      end: Math.max(0, Math.min(s.length, r.end)),
    }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const r of list) {
    if (r.start < cursor) {
      if (r.end > cursor) r.start = cursor;
      else continue;
    }
    out += escapeHtml(s.slice(cursor, r.start));
    out += '<mark>' + escapeHtml(s.slice(r.start, r.end)) + '</mark>';
    cursor = r.end;
  }
  return out + escapeHtml(s.slice(cursor));
}

/* ---- P0-1 元数据过滤 chips（维度内单选，维度间可叠加） ---- */
const omniFilters = { timeWindow: null, minVisits: null };
function omniFiltersBody() {
  const f = {};
  if (omniFilters.timeWindow) f.timeWindow = omniFilters.timeWindow;
  if (omniFilters.minVisits) f.minVisits = omniFilters.minVisits;
  return Object.keys(f).length > 0 ? f : undefined;
}
function omniFilterBarHtml() {
  const chip = (label, attrs, on) =>
    '<button type="button" class="sg-chip' +
    (on ? ' on' : '') +
    '" ' +
    attrs +
    '>' +
    label +
    '</button>';
  return (
    '<div class="sg-filters">' +
    chip('7 天内', 'data-ftime="week"', omniFilters.timeWindow === 'week') +
    chip('30 天内', 'data-ftime="month"', omniFilters.timeWindow === 'month') +
    chip('≥3 次', 'data-fvisits="3"', omniFilters.minVisits === 3) +
    chip('≥10 次', 'data-fvisits="10"', omniFilters.minVisits === 10) +
    '</div>'
  );
}
function omniFilterToggle(chip) {
  const t = chip.getAttribute('data-ftime');
  const v = chip.getAttribute('data-fvisits');
  if (t) omniFilters.timeWindow = omniFilters.timeWindow === t ? null : t;
  else if (v) {
    const n = Number(v);
    omniFilters.minVisits = omniFilters.minVisits === n ? null : n;
  }
  const q = $('addrInput').value.trim();
  if (!q) return;
  if (omniOnline === false) showSuggestFor(q);
  else omniQuery(q); // 切换后立即刷新候选
}
function omniFilterWire(box) {
  const fbar = box.querySelector('.sg-filters');
  if (!fbar) return;
  fbar.addEventListener('click', (e) => {
    const chip = e.target.closest('.sg-chip');
    if (chip) {
      e.preventDefault();
      omniFilterToggle(chip);
    }
  });
}

function handleAddrInput(raw) {
  const q = String(raw || '').trim();
  if (!q) {
    hideOmni();
    return;
  }
  if (scholarDirective(q)) {
    // 学术指令：清掉在线联想行，回车直接走前缀检索，不被在线候选覆盖
    hideOmni();
    showSuggestFor(q);
    return;
  }
  showSuggestFor(q); // 即时本地命中（也是引擎不可达时的最终形态）
  if (suggestOnlineEnabled) pullRemoteSuggest(q); // 可选联网建议：默认关，主进程受控代理
  if (omniOnline === false) return;
  clearTimeout(omniTimer);
  omniTimer = setTimeout(() => {
    omniQuery(q);
  }, OMNI_DEBOUNCE_MS);
}

/** 联网建议词 → 外跳搜索 URL：用当前输入前缀引擎，否则用默认引擎 */
function remoteSuggestUrl(text, input) {
  const engine =
    engineForInput(input) || allEngines()[state.settings.engine] || SEARCH_ENGINES.bing;
  return engineUrl(engine, text);
}

/**
 * 拉取并合并联网建议。仅在开关开启时发请求（走主进程 suggest:query，UI 不放宽 CSP）。
 * 三层防护：查询词缓存、序号防抖、响应回来时输入框仍匹配——任一不满足就丢弃。
 */
async function pullRemoteSuggest(q) {
  if (!suggestOnlineEnabled || !window.omnibox || !omni.suggestQuery) return;
  const query = String(q || '').trim();
  if (query.length < 2) return;
  const seq = ++suggestSeq;
  let texts = suggestCache.get(query);
  if (!texts) {
    try {
      const r = await omni.suggestQuery(query);
      if (seq !== suggestSeq || !r || !r.ok || !Array.isArray(r.items)) return;
      texts = r.items.map((it) => it.text).filter(Boolean);
      suggestCache.set(query, texts);
      if (suggestCache.size > 100) suggestCache.delete(suggestCache.keys().next().value);
    } catch {
      return; // 联网建议失败是增强项失效，绝不影响本地建议与回车导航
    }
  }
  if (seq !== suggestSeq) return;
  appendRemoteSuggestRows(query, texts || []);
}

/** 把联网建议追加到当前下拉（不重建、不覆盖本地/引擎行），保留键盘选中态 */
function appendRemoteSuggestRows(input, texts) {
  const box = $('suggest');
  if (box.hidden || document.activeElement !== $('addrInput')) return;
  if ($('addrInput').value.trim() !== input) return;
  const existing = new Set(omniRows.map((r) => r.url));
  let added = 0;
  for (const text of texts) {
    const url = remoteSuggestUrl(text, input);
    if (existing.has(url)) continue;
    existing.add(url);
    const idx = omniRows.length;
    omniRows.push({ url, title: text, kind: '联网' });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sg-item';
    btn.setAttribute('data-omni', String(idx));
    const fav = document.createElement('span');
    fav.className = 'sg-fav';
    fav.style.background = 'var(--accent)';
    fav.textContent = '↗';
    const main = document.createElement('span');
    main.className = 'sg-main';
    const t = document.createElement('span');
    t.className = 'sg-t';
    t.textContent = text;
    const u = document.createElement('span');
    u.className = 'sg-u';
    u.textContent = input;
    main.append(t, u);
    const k = document.createElement('span');
    k.className = 'sg-kind';
    k.textContent = '联网';
    btn.append(fav, main, k);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => omniExecute(idx));
    box.insertBefore(btn, box.querySelector('.sg-filters') || null);
    added += 1;
    if (added >= 6) break;
  }
  if (added) omniMarkSelected();
}

/** 启动时同步联网建议开关状态（默认关闭，用户不配置就零请求） */
async function initSuggestStatus() {
  if (!window.omnibox || !omni.suggestStatus) return;
  try {
    const s = await omni.suggestStatus();
    suggestOnlineEnabled = !!(s && s.ok && s.enabled && s.hasEndpoint);
    reflectSuggestStatus(s);
  } catch {
    suggestOnlineEnabled = false;
  }
}

/** 把主进程状态回填到设置面板控件 */
function reflectSuggestStatus(s) {
  const toggle = $('suggestToggle');
  const endpoint = $('suggestEndpoint');
  const status = $('suggestStatus');
  if (!toggle || !endpoint || !status) return;
  const enabled = !!(s && s.ok && s.enabled);
  toggle.checked = enabled;
  endpoint.value = s && typeof s.endpoint === 'string' ? s.endpoint : '';
  const usable = enabled && !!(s && s.hasEndpoint);
  suggestOnlineEnabled = usable;
  status.textContent = !enabled
    ? '未启用 · 完全离线（零请求）'
    : usable
      ? '已启用 · 输入词经主进程代理查询'
      : '已开启但未填服务地址 · 仍为零请求';
}

/** 设置面板接线：Web 模式禁用；改动写入主进程 suggest.json（永不存明文凭据） */
function wireSuggestSettings() {
  const toggle = $('suggestToggle');
  const endpoint = $('suggestEndpoint');
  const status = $('suggestStatus');
  if (!toggle || !endpoint || !status) return;
  if (!IS_ELECTRON || !window.omnibox || !omni.suggestConfigure) {
    toggle.disabled = true;
    endpoint.disabled = true;
    status.textContent = '仅桌面版可用';
    return;
  }
  initSuggestStatus();
  const apply = async () => {
    try {
      const s = await omni.suggestConfigure({
        enabled: toggle.checked,
        endpoint: endpoint.value.trim(),
      });
      reflectSuggestStatus(s);
      toast(s && s.ok ? '联网建议设置已保存' : '保存失败：' + (s?.error || '未知错误'));
    } catch (e) {
      toast('保存失败：' + (e?.message || e));
    }
  };
  toggle.addEventListener('change', apply);
  endpoint.addEventListener('change', apply);
}

/** P3：启动时拉一次状态，不写 localStorage，避免把上报同意状态混进档案快照。 */
async function initP3Status() {
  if (!IS_ELECTRON || !window.omnibox || !omni.flagsStatus) return;
  try {
    const [crash, flags] = await Promise.all([
      typeof omni.crashStatus === 'function' ? omni.crashStatus() : null,
      omni.flagsStatus(),
    ]);
    p3State = {
      crash: crash && crash.ok ? crash : null,
      flags: flags && Array.isArray(flags.flags) ? flags.flags : [],
      installHash: String((flags && flags.installHash) || ''),
    };
    reflectP3Status();
  } catch {
    /* 状态读取失败不该影响浏览器主流程；面板会显示「读取失败」 */
  }
}

function reflectP3Status() {
  const toggle = $('crashEnabled');
  const endpoint = $('crashEndpoint');
  const statusEl = $('crashStatus');
  if (!toggle || !endpoint || !statusEl) return;
  const s = p3State.crash;
  toggle.checked = !!(s && s.enabled);
  endpoint.value = s && typeof s.endpoint === 'string' ? s.endpoint : '';
  if (!s) {
    statusEl.textContent = '状态读取失败（仅桌面版可用）';
  } else if (!s.enabled) {
    statusEl.textContent = `已关闭 · 本地 ${s.total || 0} 条 / 待发 ${s.pending || 0} 条 · 零外发`;
  } else if (!s.hasEndpoint) {
    statusEl.textContent = `已同意但未配置端点 · 本地 ${s.total || 0} 条 / 待发 ${s.pending || 0} 条 · 仍为零外发`;
  } else {
    statusEl.textContent = `已授权 · 累计上报 ${s.sentCount || 0} 条 / 待发 ${s.pending || 0} 条`;
  }
  const details = p3State.flags.find((f) => f.key === 'p3.crashDetails');
  const detailsBtn = $('crashDetailsBtn');
  if (detailsBtn) detailsBtn.hidden = !details || details.enabled !== true;
  renderFlagList();
}

function renderFlagList() {
  const host = $('flagList');
  const hint = $('flagStatusHint');
  if (!host) return;
  if (hint) {
    hint.textContent = p3State.installHash
      ? `安装桶 ${p3State.installHash} · 按该标识稳定分桶；「自动」跟随灰度比例，用户选择优先。`
      : '按安装 ID 稳定分桶；「自动」跟随灰度比例，用户选择优先。';
  }
  if (!p3State.flags.length) {
    host.innerHTML = '<div class="flag-row">仅桌面版可用</div>';
    return;
  }
  host.innerHTML = p3State.flags
    .map((f) => {
      const active = f.source === 'user' ? String(f.enabled) : 'auto';
      const btn = (value, label) =>
        `<button type="button" data-flag-value="${value}" class="${active === value ? 'on' : ''}">${label}</button>`;
      const stage =
        { stable: '稳定', rollout: '放量', canary: '灰度', off: '关闭' }[f.stage] || f.stage;
      return `<div class="flag-row" data-flag-key="${escapeHtml(f.key)}">
        <div><b>${escapeHtml(f.description || f.key)}</b><small>${stage} · 灰度 ${f.rollout}% · 桶 ${f.bucket} · 当前${f.enabled ? '开' : '关'}</small></div>
        <div class="seg" role="group" aria-label="${escapeHtml(f.key)} 覆盖">
          ${btn('true', '开')}${btn('auto', '自动')}${btn('false', '关')}
        </div>
      </div>`;
    })
    .join('');
}

/** 模块使用频次：统计关闭时主进程内部直接跳过，调用方不需要判断开关状态。 */
function recordUsage(module) {
  try {
    void omni?.statsHit?.(module)?.catch?.(() => {});
  } catch {
    /* 统计失败绝不影响主流程 */
  }
}

/** 匿名使用统计：默认关闭；开关、端点与计数都在主进程本机文件里，设置面板每次重渲染都要重新绑定。 */
function wireUsageStatsSettings() {
  const toggle = $('usageStatsEnabled');
  const stateEl = $('usageStatsState');
  const endpoint = $('usageStatsEndpoint');
  const clearBtn = $('usageStatsClearBtn');
  if (!toggle || !stateEl || !endpoint) return;
  if (!IS_ELECTRON || !window.omnibox || !omni.statsStatus) {
    toggle.disabled = true;
    endpoint.disabled = true;
    if (clearBtn) clearBtn.disabled = true;
    stateEl.textContent = '仅桌面版可用';
    return;
  }
  const reflect = (s) => {
    toggle.checked = !!(s && s.enabled);
    if (s && typeof s.endpoint === 'string') endpoint.value = s.endpoint;
    if (!s) stateEl.textContent = '状态读取失败';
    else if (!s.enabled) stateEl.textContent = '已关闭 · 零采集、零写盘、零外发';
    else if (!s.hasEndpoint)
      stateEl.textContent = `已开启 · 打开 ${s.opens || 0} 次 / 活跃 ${s.activeDayCount || 0} 天 · 未配端点（零外发）`;
    else
      stateEl.textContent = `已开启 · 打开 ${s.opens || 0} 次 / 活跃 ${s.activeDayCount || 0} 天 · 已上报 ${s.sentCount || 0} 次`;
  };
  const refresh = () =>
    omni.statsStatus()
      .then(reflect)
      .catch(() => reflect(null));
  void refresh();
  const save = async () => {
    const s = await omni.statsConfigure({
      enabled: toggle.checked,
      endpoint: endpoint.value.trim(),
    });
    reflect(s);
    toast(s && s.ok ? '统计设置已保存' : '保存失败：' + (s?.error || '未知错误'));
  };
  toggle.addEventListener('change', save);
  const saveBtn = $('usageStatsSave');
  if (saveBtn) saveBtn.addEventListener('click', save);
  const flushBtn = $('usageStatsFlush');
  if (flushBtn)
    flushBtn.addEventListener('click', async () => {
      flushBtn.disabled = true;
      try {
        const r = await omni.statsFlush();
        await refresh();
        toast(
          r?.ok
            ? r.skipped === 'disabled'
              ? '统计未开启，未发送'
              : r.skipped === 'no-endpoint'
                ? '未配置端点，未发送'
                : '已上报聚合数据'
            : '上报失败：' + (r?.error || '未知错误'),
        );
      } finally {
        flushBtn.disabled = false;
      }
    });
  if (clearBtn)
    clearBtn.addEventListener('click', async () => {
      await omni.statsClear();
      await refresh();
      toast('本机统计已清空');
    });
}

/** 设置面板每次重渲染都会重新绑控件；只作用于当前 body 中的节点。 */
function wireP3Settings() {
  const toggle = $('crashEnabled');
  const endpoint = $('crashEndpoint');
  const statusEl = $('crashStatus');
  if (!toggle || !endpoint || !statusEl) return;
  if (!IS_ELECTRON || !window.omnibox || !omni.crashConfigure) {
    toggle.disabled = true;
    endpoint.disabled = true;
    statusEl.textContent = '仅桌面版可用';
    renderFlagList();
    return;
  }
  void initP3Status();

  const save = async () => {
    try {
      const s = await omni.crashConfigure({
        enabled: toggle.checked,
        endpoint: endpoint.value.trim(),
      });
      p3State.crash = s && s.ok ? s : null;
      reflectP3Status();
      toast(s && s.ok ? '崩溃上报设置已保存' : '保存失败：' + (s?.error || '未知错误'));
    } catch (e) {
      toast('保存失败：' + (e?.message || e));
    }
  };
  toggle.addEventListener('change', save);
  const saveBtn = $('crashSave');
  if (saveBtn) saveBtn.addEventListener('click', save);

  const flushBtn = $('crashFlush');
  if (flushBtn)
    flushBtn.addEventListener('click', async () => {
      flushBtn.disabled = true;
      try {
        const r = await omni.crashFlush();
        p3State.crash = await omni.crashStatus();
        reflectP3Status();
        toast(
          r?.ok
            ? r.sent
              ? `已上报 ${r.sent} 条`
              : '没有需要上报的记录'
            : '上报失败：' + (r?.error || '未知错误'),
        );
      } finally {
        flushBtn.disabled = false;
      }
    });

  const clearBtn = $('crashClearBtn');
  if (clearBtn)
    clearBtn.addEventListener('click', async () => {
      if (!confirm('清空本机全部崩溃记录？此操作不可恢复。')) return;
      p3State.crash = await omni.crashClear();
      const list = $('crashDetailList');
      if (list) {
        list.hidden = true;
        list.textContent = '';
      }
      reflectP3Status();
      toast('本地崩溃记录已清空');
    });

  const detailsBtn = $('crashDetailsBtn');
  if (detailsBtn)
    detailsBtn.addEventListener('click', async () => {
      const r = await omni.crashList(50);
      const list = $('crashDetailList');
      if (!list) return;
      list.textContent =
        (r?.events || [])
          .map((e) =>
            JSON.stringify({
              at: new Date(e.at).toLocaleString('zh-CN'),
              version: e.version,
              process: e.process,
              reason: e.reason,
              errorClass: e.errorClass,
              exitCode: e.exitCode,
              cohorts: e.cohorts,
              sent: e.sent,
            }),
          )
          .join('\n') || '暂无本地记录';
      list.hidden = false;
    });

  const flagList = $('flagList');
  if (flagList)
    flagList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-flag-value]');
      const row = btn && btn.closest('[data-flag-key]');
      if (!btn || !row) return;
      const value = btn.dataset.flagValue;
      await omni.flagsSetOverride(
        row.dataset.flagKey,
        value === 'auto' ? null : value === 'true',
      );
      void initP3Status();
    });
  const resetBtn = $('flagResetBtn');
  if (resetBtn)
    resetBtn.addEventListener('click', async () => {
      await omni.flagsResetOverrides();
      void initP3Status();
      toast('灰度开关已恢复默认分桶');
    });
}

async function omniQuery(q) {
  const seq = ++omniSeq;
  if (omniAbort) {
    try {
      omniAbort.abort();
    } catch (_) {}
  }
  const ctrl = new AbortController();
  omniAbort = ctrl;
  const killer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch (_) {}
  }, OMNI_TIMEOUT_MS);
  try {
    await omniEnsureToken();
    if (seq !== omniSeq) return;
    const res = await fetch(OMNI_BASE + '/api/query', {
      method: 'POST',
      headers: omniHeaders(),
      body: JSON.stringify({ input: q, filters: omniFiltersBody() }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (seq !== omniSeq) return;
    omniOnline = true;
    omniRender(q, data);
  } catch (err) {
    if (seq !== omniSeq) return;
    omniOnline = false;
    const cur = $('addrInput').value.trim();
    if (cur === q) showSuggestFor(q); // 引擎失败 → 保留本地行；无命中则隐藏，回车走原判定
  } finally {
    clearTimeout(killer);
  }
}

function omniRender(input, data) {
  if (document.activeElement !== $('addrInput')) return;
  const box = $('suggest');
  const candidates = Array.isArray(data && data.candidates) ? data.candidates : [];
  const rows = [];
  const parts = [];

  // 直达行：敲域名/完整网址回车就走（置顶，保持「地址优先」的 Chrome 式行为）
  const direct = omniDirectUrl(input);
  if (direct) {
    rows.push({ url: direct, title: '', kind: 'direct' });
    parts.push(
      '<button type="button" class="sg-item" data-omni="' +
        (rows.length - 1) +
        '">' +
        favChipHtml(input, direct, 'sg-fav') +
        '<span class="sg-main">' +
        '<span class="sg-t">打开 <b>' +
        escapeHtml(input) +
        '</b></span>' +
        '<span class="sg-u">' +
        escapeHtml(direct) +
        '</span>' +
        '</span><span class="sg-kind">直达</span></button>',
    );
  }

  // 引擎候选：按 orchestrator 去重排序后的顺序渲染，高亮区间全部来自后端
  for (const c of candidates.slice(0, 8)) {
    const label = OMNI_SOURCE_LABEL[c.source] || c.source || '';
    const aliasNote =
      Number.isFinite(c.moreAliases) && c.moreAliases > 0 ? ' · +' + c.moreAliases + ' 别名' : '';
    rows.push({ url: c.url, title: c.title || c.url, kind: 'engine' });
    parts.push(
      '<button type="button" class="sg-item" data-omni="' +
        (rows.length - 1) +
        '">' +
        favChipHtml(c.title || c.url, c.url, 'sg-fav') +
        '<span class="sg-main">' +
        '<span class="sg-t">' +
        omniHighlight(c.title || c.url, c.matchRanges, 'title') +
        '</span>' +
        '<span class="sg-u">' +
        omniHighlight(c.url, c.matchRanges, 'url') +
        '</span>' +
        '</span><span class="sg-kind">' +
        escapeHtml(label + aliasNote) +
        '</span></button>',
    );
  }

  // 兜底行：搜索引擎保证「任何输入都有去向」；地址栏前缀优先，其次引擎的 engineHint，最后默认引擎
  const engine = engineForInput(input) || omniEngineFor(data && data.parse);
  rows.push({ url: engineUrl(engine, input), title: '', kind: 'search' });
  parts.push(
    '<button type="button" class="sg-item" data-omni="' +
      (rows.length - 1) +
      '">' +
      '<span class="sg-fav" style="background:var(--accent)">🔍</span>' +
      '<span class="sg-main">' +
      '<span class="sg-t">用 ' +
      escapeHtml(engine.name) +
      ' 搜索 “' +
      escapeHtml(input) +
      '”</span>' +
      '<span class="sg-u">' +
      escapeHtml(input) +
      '</span>' +
      '</span><span class="sg-kind">搜索</span></button>',
  );

  omniRows = rows;
  omniSelected = 0;
  box.innerHTML = parts.join('') + omniFilterBarHtml();
  box.querySelectorAll('[data-omni]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // 防止输入框先失焦
    btn.addEventListener('click', () => omniExecute(Number(btn.getAttribute('data-omni'))));
  });
  omniFilterWire(box);
  omniMarkSelected();
  box.hidden = false;
}

function omniMarkSelected() {
  const box = $('suggest');
  box.querySelectorAll('[data-omni]').forEach((btn) => {
    btn.classList.toggle('sel', Number(btn.getAttribute('data-omni')) === omniSelected);
  });
  const sel = box.querySelector('[data-omni="' + omniSelected + '"]');
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}

function omniMove(delta) {
  if (!omniRows.length) return;
  const n = omniRows.length;
  omniSelected = (omniSelected + delta + n) % n;
  omniMarkSelected();
}

function omniExecute(idx) {
  const row = omniRows[typeof idx === 'number' && idx >= 0 ? idx : omniSelected];
  if (!row) return;
  $('addrInput').value = row.url;
  // 引擎候选把页面标题带给反馈闭环；直达/搜索行没有更有信息量的标题
  navigateActiveUrl(row.url, row.kind === 'engine' ? row.title : '');
}

function hideOmni() {
  omniRows = [];
  omniSelected = 0;
  clearTimeout(omniTimer);
  hideSuggest();
}

/** 导航回写（fire-and-forget）：喂给引擎的行为日志 + 增量索引，越用越准的数据来源 */
function omniReportVisit(url, title) {
  if (omniOnline === false) return;
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) return;
  try {
    omniEnsureToken().then(() =>
      fetch(OMNI_BASE + '/api/visit', {
        method: 'POST',
        headers: omniHeaders(),
        body: JSON.stringify({ url: u, title: String(title || '') }),
      })
        .then((r) => {
          if (r.ok) omniOnline = true;
        })
        .catch(() => {
          omniOnline = false;
        }),
    );
  } catch (_) {}
}

/** 首启灌库：把书签/快捷入口批量回写一次，让引擎从一开始就认识用户的常用站 */
function omniSyncOnce() {
  if (localStorage.getItem(OMNI_SYNC_KEY)) return;
  const map = new Map();
  state.bookmarks.forEach((b) => {
    if (b && b.url) map.set(b.url, b.title || '');
  });
  state.shortcuts.forEach((s) => {
    if (s && s.url && !map.has(s.url)) map.set(s.url, s.title || '');
  });
  const post = ([url, title]) =>
    omniEnsureToken().then(() =>
      fetch(OMNI_BASE + '/api/visit', {
        method: 'POST',
        headers: omniHeaders(),
        body: JSON.stringify({ url, title }),
      }),
    );
  const done = () => {
    try {
      localStorage.setItem(OMNI_SYNC_KEY, '1');
    } catch (_) {}
  };
  if (!map.size) {
    done();
    return;
  }
  Promise.all([...map.entries()].map(post))
    .then((rs) => {
      if (rs.every((r) => r.ok)) done();
    })
    .catch(() => {}); // 引擎不在就下次启动再同步，不置标志
}

/** 地址栏下拉建议（历史 + 书签 + 快捷入口） */
function hideSuggest() {
  const box = $('suggest');
  box.hidden = true;
  box.innerHTML = '';
}

// ---- 打包版本地联想增强：MiniQuery 由 electron/omni/engine.js 注入（纯 TS 编译，无外部依赖）----
const _omniPinyinCache = new Map(); // url -> {full, initials}（基于标题，懒计算）
function omniPinyinOf(text) {
  if (!window.MiniQuery || typeof window.MiniQuery.pinyinFields !== 'function') return null;
  try {
    return window.MiniQuery.pinyinFields(String(text || ''));
  } catch (_) {
    return null;
  }
}
function omniItemPinyin(it) {
  if (_omniPinyinCache.has(it.url)) return _omniPinyinCache.get(it.url);
  const pf = omniPinyinOf(it.title || it.url);
  _omniPinyinCache.set(it.url, pf);
  return pf;
}
/** 转义后高亮命中的子串（地址栏下拉的安全渲染，避免 XSS） */
function omniMark(text, q) {
  return MB_PURE.omniMark(text, q);
}
/** 评分：子串命中 +3；拼音全拼命中 +2；拼音首字母命中 +1。返回 0 表示无关 */
function omniScoreItem(it, q, qf, qinit) {
  const u = it.url.toLowerCase();
  const t = String(it.title || '').toLowerCase();
  let score = 0;
  if (u.includes(q)) score += 3;
  if (t.includes(q)) score += 3;
  if (qf || qinit) {
    const pf = omniItemPinyin(it);
    if (pf) {
      const f = (pf.full || '').replace(/\s+/g, '');
      const i = (pf.initials || '').replace(/\s+/g, '');
      if (f && (f.includes(qf) || qf.includes(f))) score += 2; // 拼音全拼：baidu↔百度
      if (i && qinit && (i.includes(qinit) || qinit.includes(i))) score += 1; // 首字母：zh↔知乎
    }
  }
  return score;
}

/** 地址栏里的学术标识符（DOI / arXiv / PMID:）；仅识别，不外发。 */
function scholarQuery(text) {
  const raw = String(text || '').trim();
  if (/^10\.\d{4,9}\/[^\s]+$/i.test(raw)) return raw;
  if (/^(?:arxiv:)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(raw)) return raw.replace(/^arxiv:/i, '');
  if (/^pmid:\d{1,9}$/i.test(raw)) return raw;
  return '';
}

/** S2-1 学术指令前缀识别：与 MiniQuery directives 同源，Web 演示用正则兜底。 */
function scholarDirective(raw) {
  const s = String(raw || '');
  try {
    if (window.MiniQuery && typeof window.MiniQuery.extractDirectives === 'function') {
      const dirs = window.MiniQuery.extractDirectives(s).directives || [];
      const hit = dirs.find((d) => d.type === 'scholar');
      if (hit) return hit.value;
      if (dirs.length) return null; // >/@/! 是既有指令，不抢占
    }
  } catch (_) {}
  const m = /^\s*(?:论文[:：]|scholar[:：])\s*([\s\S]+)$/.exec(s);
  return m && m[1].trim() ? m[1].trim() : null;
}

/**
 * 学术增强闸门引导：关闭时给可一键开启的确认卡，而不是让用户自己翻设置。
 * 确认后开启并回调原操作；取消则维持零外发。开关始终默认关，绝不自动打开。
 */
function ensureScholarEnabled(continueAction) {
  openModal({
    title: '学术增强当前关闭（零外发）',
    okText: '开启并继续',
    bodyHTML:
      '<p style="margin:0 0 10px;font-size:13px;line-height:1.7">联网检索会向 Crossref / OpenAlex / arXiv / PubMed / Unpaywall 白名单域名发送<b>查询词或 DOI</b>，绝不含页面正文、Cookie 与令牌；走独立会话，不复用网页登录态。</p>' +
      '<p style="margin:0;font-size:12.5px;line-height:1.7;opacity:.8">只要本机文献库与论文阅读，无需开启——顶栏「更多工具 → 学术工作台」可直接零外发打开。</p>',
    onSubmit: () => {
      void (async () => {
        const r = await omni.scholarEnable(true);
        if (!r?.ok) {
          toast('开启失败，未发出任何请求');
          return;
        }
        toast('学术增强已开启（仅白名单域名）');
        void renderScholarSetting();
        if (typeof continueAction === 'function') await continueAction();
      })();
    },
  });
}

/** S2-2 学术检索结果（内存态，不落盘；侧栏重开时从此处读）。 */
let scholarResults = null;
/** C1 检索视图状态：排序/筛选/勾选只作用于已取回的结果，不发新请求。 */
const scholarView = { sort: 'relevance', source: '', yearFrom: '', selected: new Set() };
/** S4 论文阅读视图：{ id, paper?, data?, answers: [], error? } */
let paperView = null;

/** S3 本地文献库（只存筛选条件，数据每次从主进程 SQLite 读）。 */
let libraryItems = [];
let libraryStats = null;
let libraryTotal = 0;
let librarySelected = new Set();
const libraryFilter = { query: '', tag: '', sort: 'added', offset: 0, limit: 20 };

async function refreshLibrary() {
  if (!window.omnibox || typeof omni.libraryList !== 'function') return;
  try {
    const r = await omni.libraryList(libraryFilter);
    libraryItems = Array.isArray(r?.items) ? r.items : [];
    libraryStats = r?.stats || null;
    libraryTotal = Number(r?.total) || libraryItems.length;
    if (isDrawerOpen() && panelKind === 'library') renderPanel('library');
  } catch (e) {
    toast('文献库读取失败：' + String(e?.message || e));
  }
}

/** C1：检索条目 → 本地库卡片；标识符优先 DOI，其次 arXiv/PubMed 形态。 */
function scholarCardId(it) {
  return (
    it?.doi ||
    (it?.source === 'arXiv'
      ? String(it.url || '')
          .split('/abs/')
          .pop()
      : '') ||
    (it?.source === 'PubMed' ? String(it.url || '').match(/\d+/)?.[0] : '') ||
    ''
  );
}

function scholarItemToCard(it, id) {
  return {
    identifier: {
      kind: it?.doi ? 'doi' : it?.source === 'arXiv' ? 'arxiv' : 'pmid',
      value: String(id || ''),
    },
    title: it?.title || '',
    authors: Array.isArray(it?.authors) ? it.authors : [],
    year: it?.year || null,
    venue: it?.venue || '',
    citations: it?.citations ?? null,
    oaUrl: it?.oaUrl || '',
    source: it?.source || '',
    url: it?.url || '',
  };
}

/** C1：前端排序/筛选，组合结果稳定且不改变原始结果集。 */
function scholarVisibleItems() {
  let list = (scholarResults?.items || []).slice();
  if (scholarView.source) list = list.filter((it) => it.source === scholarView.source);
  if (scholarView.yearFrom)
    list = list.filter((it) => Number(it.year || 0) >= Number(scholarView.yearFrom));
  if (scholarView.sort === 'year')
    list.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
  else if (scholarView.sort === 'citations')
    list.sort((a, b) => (Number(b.citations) || 0) - (Number(a.citations) || 0));
  else if (scholarView.sort === 'title')
    list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  return list;
}

/** C1：把勾选结果批量写入本地库；重复标识符幂等，逐类计数如实回报。 */
async function storeSelectedScholar() {
  const ids = Array.from(scholarView.selected);
  if (!ids.length) return toast('先勾选要入库的条目');
  const items = scholarResults?.items || [];
  let added = 0;
  let duplicated = 0;
  let failed = 0;
  for (const id of ids) {
    const found = items.find((it) => scholarCardId(it) === id);
    if (!found) {
      failed += 1;
      continue;
    }
    try {
      const r = await omni.libraryAdd(scholarItemToCard(found, id));
      if (!r?.ok) failed += 1;
      else if (r.duplicate) duplicated += 1;
      else added += 1;
    } catch (_) {
      failed += 1;
    }
  }
  scholarView.selected.clear();
  toast('入库完成：新增 ' + added + ' · 重复 ' + duplicated + (failed ? ' · 失败 ' + failed : ''));
  void refreshLibrary();
  if (isDrawerOpen() && panelKind === 'scholar') renderPanel('scholar');
}

/** C1：加载下一页并合并；跨页重复按标识符跳过，不重复渲染同一条。 */
async function loadMoreScholar() {
  const r = scholarResults;
  if (!r || !omni?.scholarSearch) return;
  try {
    const next = await omni.scholarSearch(r.query, {
      limit: 15,
      offset: (r.items || []).length,
    });
    if (!next) return toast('加载更多失败');
    const seen = new Set((r.items || []).map(scholarCardId).filter(Boolean));
    const appended = (next.items || []).filter((it) => {
      const id = scholarCardId(it);
      return !id || !seen.has(id);
    });
    r.items = (r.items || []).concat(appended);
    r.page = next.page || { hasMore: false };
    if (!appended.length && !next.page?.hasMore) toast('没有更多结果');
    if (isDrawerOpen() && panelKind === 'scholar') renderPanel('scholar');
  } catch (e) {
    toast('加载更多失败：' + String(e?.message || e));
  }
}

/** 论文卡片一键入库：不额外外发，直接复用已取到的卡片字段。 */
async function addCardToLibrary(card) {
  if (!window.omnibox || typeof omni.libraryAdd !== 'function') {
    toast('Web 演示：文献库仅在桌面端可用');
    return;
  }
  try {
    const r = await omni.libraryAdd(card);
    toast(r?.duplicate ? '该文献已在库中' : '已存入本地文献库');
    void refreshLibrary();
  } catch (e) {
    toast('入库失败：' + String(e?.message || e));
  }
}

async function runScholarSearch(query) {
  if (!window.omnibox || typeof omni.scholarSearch !== 'function') {
    toast('Web 演示：学术检索仅在桌面端可用');
    return;
  }
  try {
    const status = await omni.scholarStatus();
    if (!status?.enabled) {
      ensureScholarEnabled(() => runScholarSearch(query));
      return;
    }
    toast('学术检索中：' + query);
    scholarView.selected.clear();
    const r = await omni.scholarSearch(query, { limit: 15, offset: 0 });
    scholarResults = r;
    hideSuggest();
    openDrawer('scholar');
    if (!r?.items?.length) {
      const denied = (r?.sources || []).some((s) => /disabled/.test(s.error || ''));
      toast(denied ? '学术增强已关闭，零外发' : '学术检索无结果（来源状态见侧栏）');
    }
  } catch (e) {
    toast('学术检索失败：' + String(e?.message || e));
  }
}

/** 提交前拦截学术指令；命中返回 true，调用方不再走直达/搜索判定。 */
function handleScholarCommand(raw) {
  const query = scholarDirective(raw);
  if (!query) return false;
  void runScholarSearch(query);
  return true;
}

/** S1-4 页面内卡片：正文与模态兜底同源，贴在 #stage 右上角，不打断阅读流。 */
function showScholarCardFloat(card, bodyHTML) {
  const stage = $('stage');
  if (!stage) return false;
  document.querySelectorAll('[data-scholar-inline-card]').forEach((node) => node.remove());
  const el = document.createElement('div');
  el.setAttribute('data-scholar-inline-card', '');
  el.className = 'scholar-inline-card';
  el.innerHTML =
    '<div class="float-head"><strong>论文卡片</strong>' +
    '<button type="button" class="float-close" aria-label="关闭论文卡片">×</button></div>' +
    bodyHTML;
  stage.appendChild(el);
  el.querySelector('.float-close')?.addEventListener('click', () => el.remove());
  el.querySelector('#scholarSaveToLibrary')?.addEventListener(
    'click',
    () => void addCardToLibrary(card),
  );
  const citeBtn = document.createElement('button');
  citeBtn.type = 'button';
  citeBtn.className = 'btn ghost scholar-copy-cite';
  citeBtn.textContent = '复制引文';
  el.querySelector('.scholar-card')?.appendChild(citeBtn);
  citeBtn.addEventListener('click', () => void copyScholarCitation(card, el));
  return true;
}

/** 引文复制：浮层与模态共用，避免两条路径行为漂移。 */
async function copyScholarCitation(card, root) {
  try {
    const style = root.querySelector('#scholarCiteStyle')?.value || 'gbt7714';
    const r = await (omni.scholarFormatCitation
      ? omni.scholarFormatCitation(card, style)
      : Promise.resolve(null));
    if (!r?.ok) {
      toast('引文格式化失败：' + String(r?.code || r?.error || '不可用'));
      return;
    }
    await navigator.clipboard.writeText(r.text);
    toast('已复制 ' + style + ' 引文');
  } catch (e) {
    toast('复制失败：' + String(e?.message || e));
  }
}

/** 论文卡片浮层：先确认开关（默认关），再由主进程过隐私门取数。 */
async function openScholarCard(identifier, opts = {}) {
  if (!window.omnibox || typeof omni.scholarCard !== 'function') {
    toast('Web 演示：论文卡片仅在桌面端可用');
    return;
  }
  try {
    const status = await omni.scholarStatus();
    if (!status?.enabled) {
      ensureScholarEnabled(() => openScholarCard(identifier));
      return;
    }
    const card = await omni.scholarCard(identifier, true);
    if (!card?.ok) {
      toast('卡片获取失败：' + String(card?.error || '未知错误'));
      return;
    }
    const esc = (v) => escapeHtml(String(v ?? ''));
    const authors = (card.authors || []).join('、');
    const body =
      '<div class="scholar-card">' +
      '<h3>' +
      esc(card.title || '（无标题）') +
      '</h3>' +
      '<p class="muted">' +
      esc(authors) +
      (card.year ? ' · ' + esc(card.year) : '') +
      (card.venue ? ' · ' + esc(card.venue) : '') +
      '</p>' +
      '<p>引用数：' +
      esc(card.citations ?? '未知') +
      (card.cached ? ' · 来自本机缓存' : '') +
      '</p>' +
      (card.oaUrl
        ? '<p><a href="' + esc(card.oaUrl) + '" target="_blank" rel="noopener">打开 OA 全文</a></p>'
        : '') +
      '<p class="muted">来源：' +
      esc(card.source || '本机') +
      ' · 外发仅查询词/DOI，独立会话</p>' +
      '<p class="scholar-cite-row"><label for="scholarCiteStyle">引文格式</label>' +
      '<select id="scholarCiteStyle">' +
      [
        ['apa', 'APA 7'],
        ['gbt7714', 'GB/T 7714'],
        ['bibtex', 'BibTeX'],
        ['csl-json', 'CSL-JSON'],
      ]
        .map(
          ([v, l]) =>
            '<option value="' +
            v +
            '"' +
            (v === 'gbt7714' ? ' selected' : '') +
            '>' +
            l +
            '</option>',
        )
        .join('') +
      '</select></p>' +
      '<p><button type="button" class="btn ghost" id="scholarSaveToLibrary">存入本地文献库</button></p>' +
      '</div>';
    if (!opts.forceModal && showScholarCardFloat(card, body)) return;
    openModal({
      title: '论文卡片',
      bodyHTML: body,
      okText: '复制引文',
      onOpen: () => {
        const saveBtn = $('scholarSaveToLibrary');
        if (saveBtn)
          saveBtn.addEventListener('click', () => {
            void addCardToLibrary(card);
          });
      },
      onSubmit: () => {
        void (async () => {
          try {
            const style = $('scholarCiteStyle')?.value || 'gbt7714';
            const r = await (omni.scholarFormatCitation
              ? omni.scholarFormatCitation(card, style)
              : Promise.resolve(null));
            if (!r?.ok) {
              toast('引文格式化失败：' + String(r?.code || r?.error || '不可用'));
              return;
            }
            await navigator.clipboard.writeText(r.text);
            toast('已复制 ' + style + ' 引文');
          } catch (e) {
            toast('复制失败：' + String(e?.message || e));
          }
        })();
        return false;
      },
    });
  } catch (e) {
    toast('论文卡片失败：' + String(e?.message || e));
  }
}

function showSuggestFor(query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  const box = $('suggest');
  if (!q) {
    hideSuggest();
    return;
  }

  const pool = [];
  // 当前打开的标签优先：Chrome 式「输入即匹配已开页面」，纯本地、零请求。
  // 无痕标签（含私密收藏打开的页面）不进联想，避免私密网址在地址栏泄露。
  state.tabs.forEach((t) => {
    if (t.url && t.url !== 'about:blank' && !t.incognito)
      pool.push({ kind: '标签页', url: t.url, title: t.title || '' });
  });
  state.history.forEach((h) => pool.push({ kind: '历史', url: h.url, title: h.title }));
  state.bookmarks.forEach((b) => pool.push({ kind: '书签', url: b.url, title: b.title }));
  state.shortcuts.forEach((s) => pool.push({ kind: '快捷', url: s.url, title: s.title }));

  // 本地引擎可用时，用拼音变体扩展匹配（中文/拼音都能命中历史与书签）
  const qpy = omniPinyinOf(q);
  const qf = qpy ? (qpy.full || '').replace(/\s+/g, '') : '';
  const qinit = qpy ? (qpy.initials || '').replace(/\s+/g, '') : '';

  const seen = new Set();
  const items = [];
  for (const it of pool) {
    if (seen.has(it.url)) continue;
    const score = omniScoreItem(it, q, qf, qinit);
    if (score <= 0) continue;
    seen.add(it.url);
    items.push({ it, score });
  }
  const scholarId = scholarQuery(String(query || '').trim());
  const scholarQueryText = scholarDirective(String(query || '').trim());
  // 前缀半成品（论文 / scholar 未带冒号）：给可点的引导，别让用户猜语法
  const scholarHint = /^(?:论文|scholar)\s*$/i.test(String(query || '').trim());
  if (!items.length && !scholarId && !scholarQueryText && !scholarHint) {
    hideSuggest();
    return;
  }
  items.sort((a, b) => b.score - a.score);
  const top = items.slice(0, 8).map((x) => x.it);

  box.innerHTML = '';
  if (scholarHint) {
    const hintBtn = document.createElement('button');
    hintBtn.type = 'button';
    hintBtn.className = 'sg-item';
    hintBtn.innerHTML =
      '<span class="sg-fav">研</span><span class="sg-main"><span class="sg-t">学术检索 · 输入查询词后回车</span>' +
      '<span class="sg-u">例：论文: 大语言模型检索增强　·　scholar: attention is all you need</span></span>' +
      '<span class="sg-kind">提示</span>';
    hintBtn.addEventListener('mousedown', (e) => e.preventDefault());
    hintBtn.addEventListener('click', () => {
      const addr = $('addrInput');
      addr.value = '论文: ';
      addr.focus();
      handleAddrInput(addr.value);
    });
    box.appendChild(hintBtn);
  }
  if (scholarQueryText) {
    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'sg-item';
    searchBtn.innerHTML =
      '<span class="sg-fav">研</span><span class="sg-main"><span class="sg-t">学术检索 · ' +
      escapeHtml(scholarQueryText) +
      '</span><span class="sg-u">OpenAlex / arXiv / PubMed 三源聚合；仅查询词外发</span></span><span class="sg-kind">学术</span>';
    searchBtn.addEventListener('mousedown', (e) => e.preventDefault());
    searchBtn.addEventListener('click', () => {
      hideSuggest();
      void runScholarSearch(scholarQueryText);
    });
    box.appendChild(searchBtn);
  }
  if (scholarId) {
    const cardBtn = document.createElement('button');
    cardBtn.type = 'button';
    cardBtn.className = 'sg-item';
    cardBtn.innerHTML =
      '<span class="sg-fav">论</span><span class="sg-main"><span class="sg-t">论文卡片 · ' +
      escapeHtml(scholarId) +
      '</span><span class="sg-u">需先开启学术增强；仅查询词/DOI 外发</span></span><span class="sg-kind">学术</span>';
    cardBtn.addEventListener('mousedown', (e) => e.preventDefault());
    cardBtn.addEventListener('click', () => {
      hideSuggest();
      void openScholarCard(scholarId);
    });
    box.appendChild(cardBtn);
  }
  top.forEach((it) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sg-item';
    btn.appendChild(buildFavicon(it.title, it.url, 'sg-fav'));
    const main = document.createElement('span');
    main.className = 'sg-main';
    const t = document.createElement('span');
    t.className = 'sg-t';
    t.innerHTML = omniMark(it.title, q);
    const u = document.createElement('span');
    u.className = 'sg-u';
    u.innerHTML = omniMark(it.url, q);
    main.append(t, u);
    btn.appendChild(main);
    const k = document.createElement('span');
    k.className = 'sg-kind';
    k.textContent = it.kind;
    btn.appendChild(k);
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // 防止输入框先失焦
    btn.addEventListener('click', () => {
      $('addrInput').value = it.url;
      navigateActiveUrl(it.url, it.title);
    });
    box.appendChild(btn);
  });
  box.insertAdjacentHTML('beforeend', omniFilterBarHtml());
  omniFilterWire(box);
  box.hidden = false;
}

function focusAddress() {
  const input = $('addrInput');
  input.focus();
  input.select();
}

/* ==================== 6. 起始页 ==================== */
/** 起始页用的小图标（首字母色块，避免额外网络请求） */
function favChipHtml(title, url, cls) {
  const base = hostOf(url) || title || '';
  return `<span class="${cls}" style="background:${colorFor(base)}">${escapeHtml(letterFor(title || base))}</span>`;
}

/** 渲染新标签页：搜索框 + 快捷入口 + 最近访问 */
/** 渲染新标签页：液态雕塑首屏 + 搜索 / 快捷入口 / 最近访问 */
/** 首屏粒子场的延迟初始化句柄（见 renderStartPage 里的说明） */
let liquidInitHandle = 0;
let liquidLoadPromise = null;

function ensureLiquidLoaded() {
  if (typeof window.initLiquid === 'function') return Promise.resolve(true);
  if (liquidLoadPromise) return liquidLoadPromise;
  liquidLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'liquid-start.js';
    script.onload = () => resolve(typeof window.initLiquid === 'function');
    script.onerror = () => reject(new Error('粒子场脚本加载失败'));
    document.head.appendChild(script);
  }).catch((error) => {
    liquidLoadPromise = null;
    console.warn('[liquid]', error);
    return false;
  });
  return liquidLoadPromise;
}
/**
 * 把粒子场初始化挪到首帧之后。
 *
 * 粒子场是纯装饰：先让搜索框/快捷入口画出来，比让 canvas 早 70ms 出图更重要。
 * setTimeout(0) 与 requestIdleCallback 在本机实测仍会抢在首帧前执行（首帧只等两个
 * rAF，≈32ms），所以按时间推迟：160ms ≈ 首帧稳定后的 4–5 帧，实测能把这段成本移出首屏。
 */
function scheduleLiquidInit() {
  const run = () => {
    liquidInitHandle = 0;
    // 视图切换的 commit 走 200ms 淡出定时器，而本初始化只有 160ms：
    // 从 AI 态点浏览按钮时，160ms 处 view 仍是 ai，init() 会被 AI 守卫挡掉，
    // 之后的 resume() 又因 S.ctx 为空而 no-op，粒子场永久缺失（首屏只剩文字）。
    // 这里复查 view 已落地再初始化，未落地则重新排期。
    const p = $('startPage');
    if (p && p.dataset.view !== 'browse') {
      liquidInitHandle = setTimeout(run, 80);
      return;
    }
    void ensureLiquidLoaded().then((ready) => {
      if (!ready) return;
      const current = $('startPage');
      if (!current || current.dataset.view !== 'browse') return;
      if (typeof window.initLiquid === 'function') window.initLiquid();
    });
  };
  // 连续重渲染时取消上一次，避免同一个粒子场初始化两遍
  if (liquidInitHandle) {
    clearTimeout(liquidInitHandle);
    liquidInitHandle = 0;
  }
  // 320ms 让首帧和搜索框先完成；装饰粒子场不再参与启动关键路径。
  liquidInitHandle = setTimeout(run, 320);
}

/**
 * 状态条的标签数就地更新。
 *
 * 标签数不进起始页的骨架签名：一进签名，开/关一个标签就要整页 innerHTML + 重跑粒子场
 * （实测重建 ≈70ms，粒子再延后 160ms）。读数只需要改一个 <b>，没必要重画整页。
 */
function syncStartHud() {
  const page = $('startPage');
  if (!page) return;
  // 不看 page.hidden：隐藏时改一个数字同样廉价，而「关闭标签 → 回到起始页」的
  // 调用顺序是先 renderTabs 再切换可见性，加了判断反而会漏掉最后一次更新。
  const el = page.querySelector('[data-hud="tabs"]');
  const next = String(state.tabs.length);
  if (el && el.textContent !== next) el.textContent = next;
  const auEl = page.querySelector('[data-au-hud="tabs"]');
  if (auEl && auEl.textContent !== next) auEl.textContent = next;
  for (const tsEl of page.querySelectorAll('[data-ts-hud="tabs"]')) {
    if (tsEl.textContent !== next) tsEl.textContent = next;
  }
}

/** 起始页视图模式：ai（默认，一屏）/ browse（液态首屏 + 功能区）/ workbench（工作台）。
 *  与档案快照无关，属于设备级 UI 偏好；不进 startPageSig，切换时不重建 DOM。
 *  旧值只有 ai/browse，读时归一；workbench 是第三态，旧档案零迁移。 */
const START_VIEW_KEY = 'mini-browser.start-view.v1';
const START_VIEWS = Object.freeze(['ai', 'browse', 'workbench']);
const START_PANE_SELECTORS = Object.freeze({
  ai: '.ai-hero[data-view-pane]',
  browse: '.lb[data-view-pane], .lb__panel[data-view-pane]',
  workbench: '.wb-start[data-view-pane]',
});
function readStartView() {
  try {
    const saved = localStorage.getItem(START_VIEW_KEY);
    return START_VIEWS.includes(saved) ? saved : 'ai';
  } catch (_) {
    return 'ai';
  }
}

/* ===== V3 设备级 UI 偏好：动效三档 + 品牌/效率双态 =====
 * 与档案快照无关，照 START_VIEW_KEY 先例：都不进 startPageSig，
 * 读写只走 localStorage，切换时就地改 html/page 的 data 属性、不重建 DOM。 */
const MOTION_KEY = 'mini-browser.motion.v1';
const MOTION_LEVELS = Object.freeze(['full', 'lite', 'off']);
const VIBE_KEY = 'mini-browser.vibe.v1';
const VIBES = Object.freeze(['brand', 'focus']);
function readMotionLevel() {
  try {
    const saved = localStorage.getItem(MOTION_KEY);
    return MOTION_LEVELS.includes(saved) ? saved : 'full';
  } catch (_) {
    return 'full';
  }
}
function readVibe() {
  try {
    const saved = localStorage.getItem(VIBE_KEY);
    return VIBES.includes(saved) ? saved : 'brand';
  } catch (_) {
    return 'brand';
  }
}
/** 把三档/双态落到根元素与起始页；液态场读 html[data-motion='off'] 自行停帧。 */
function applyUIPrefs() {
  const motion = readMotionLevel();
  const vibe = readVibe();
  const root = document.documentElement;
  root.dataset.motion = motion;
  root.dataset.vibe = vibe;
  const page = $('startPage');
  if (page) page.dataset.vibe = vibe;
}
function setMotionLevel(next) {
  if (!MOTION_LEVELS.includes(next)) return;
  try {
    localStorage.setItem(MOTION_KEY, next);
  } catch (_) {}
  applyUIPrefs();
  // 关闭档立即停帧，不等下一帧的 frame() 闸门（切档当下就省电，也避免同步回读误判）
  if (next === 'off' && window.__liquid && typeof window.__liquid.stop === 'function') {
    window.__liquid.stop();
  }
}
function setVibe(next) {
  if (!VIBES.includes(next)) return;
  try {
    localStorage.setItem(VIBE_KEY, next);
  } catch (_) {}
  applyUIPrefs();
}
let viewSwitchTimer = 0;
/** 三态胶囊：渐变滑块滑到当前按钮下方并同步选中态。点击瞬间即触发，不等内容区动画。 */
function syncModeSwitchInk(page, view, instant = false) {
  const track = page.querySelector('.start__modeswitch-track');
  const ink = track?.querySelector('.start__modeswitch-ink');
  const btn = page.querySelector(`[data-start-view="${view}"]`);
  if (!track || !btn) return;
  track.dataset.view = view;
  if (!ink) return;
  if (instant) ink.classList.add('no-anim');
  ink.style.width = btn.offsetWidth + 'px';
  ink.style.transform = `translateX(${btn.offsetLeft}px)`;
  if (instant) requestAnimationFrame(() => ink.classList.remove('no-anim'));
}

/* ===== P5 · 栏目/浮层切换动效（复用起始页机制，零新依赖） =====
   syncAiSegInk 复用 syncModeSwitchInk 的 width+translateX 定位法；
   replayAiPaneFade 播一次淡入并在结束后清内联，避免 fill-mode:both 把
   opacity:0 钉住导致整块透明（起始页 applyStartView 里记过这个事故）。 */
function syncAiSegInk(container, instant = false) {
  if (!container) return;
  const ink = container.querySelector('.ai-seg-ink');
  const on = container.querySelector('.on');
  if (!ink || !on) return;
  const place = () => {
    ink.style.setProperty('--ink-w', on.offsetWidth + 'px');
    ink.style.setProperty('--ink-x', on.offsetLeft + 'px');
  };
  if (instant) ink.classList.add('no-anim');
  place();
  if (instant) requestAnimationFrame(() => ink.classList.remove('no-anim'));
}

function replayAiPaneFade(el) {
  if (!el) return;
  // 清掉上一次残留的内联值，让 CSS 动画重新接管（同 clearPaneInline）
  el.style.opacity = '';
  el.style.transform = '';
  el.classList.remove('ai-pane-fade');
  void el.offsetWidth; // 强制 reflow，保证连续切换也能重播
  el.classList.add('ai-pane-fade');
}

// P1 输入栏收敛：「更多」入口的启用角标。被折叠的按钮 id 与事件绑定全部不变，
// 这里只跟踪它们的 .on 状态（工作模式 / 已打开的浮层），不触碰任何能力逻辑。
let aiMoreBadgeObserver = null;
function syncAiMoreBadge() {
  const badge = $('aiFootMoreBadge');
  const box = $('aiFootMore');
  if (!badge || !box) return;
  const active = box.querySelectorAll('.ai-foot-btn.on').length;
  badge.textContent = String(active);
  badge.hidden = active === 0;
}
function bindAiMoreBadge() {
  const box = $('aiFootMore');
  if (!box) return;
  if (aiMoreBadgeObserver) aiMoreBadgeObserver.disconnect();
  if (typeof MutationObserver === 'function') {
    aiMoreBadgeObserver = new MutationObserver(() => syncAiMoreBadge());
    aiMoreBadgeObserver.observe(box, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  syncAiMoreBadge();
}

// P4 头部「⋯」外部点击关闭：模块级 guard 保证 document 监听只绑一次
let aiHeadMoreDocBound = false;
function closeAiHeadMore() {
  const box = $('aiHeadMore');
  if (!box || box.hidden) return;
  box.hidden = true;
  $('aiHeadMoreToggle')?.setAttribute('aria-expanded', 'false');
  $('aiHeadMoreToggle')?.classList.remove('on');
}
function bindAiHeadMoreOutside() {
  if (aiHeadMoreDocBound) return;
  aiHeadMoreDocBound = true;
  document.addEventListener('click', (ev) => {
    const box = $('aiHeadMore');
    if (!box || box.hidden) return;
    const toggle = $('aiHeadMoreToggle');
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    if (path.includes(box) || (toggle && path.includes(toggle))) return;
    if (box.contains(ev.target) || toggle?.contains(ev.target)) return;
    closeAiHeadMore();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeAiHeadMore();
  });
}

let modeInkResizeBound = false;
function bindModeInkResize() {
  if (modeInkResizeBound) return;
  modeInkResizeBound = true;
  let t = 0;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const page = $('startPage');
      if (page) syncModeSwitchInk(page, page.dataset.view, true);
      // P5：栏目墨条随窗口重算，避免布局变化后错位
      syncAiSegInk(document.querySelector('.ai-workspace-switch'), true);
      syncAiSegInk($('aiHistoryTabs'), true);
      syncAiSegInk($('aiSearchTabs'), true);
    }, 120);
  });
}

function applyStartView(view, animate) {
  const next = START_VIEWS.includes(view) ? view : 'ai';
  const page = $('startPage');
  if (!page) return;
  const prev = page.dataset.view;
  // 清理淡出时写入的内联样式：必须让 CSS 重新接管 pane 的可见性。
  // .lb__panel 没有 xfade 动画兜底，残留的 opacity:0 会让功能区
  // （搜索/常用/历史）在切回浏览模式后整块透明消失；reduced-motion 下动画被禁，
  // 更是只能靠这里清掉内联值才能恢复。
  const clearPaneInline = () => {
    page.querySelectorAll('[data-view-pane]').forEach((el) => {
      el.style.opacity = '';
      el.style.transition = '';
    });
  };
  const commit = () => {
    viewSwitchTimer = 0;
    page.dataset.view = next;
    clearPaneInline();
    // GS5-P13：离开浏览视图时清掉搜索引导的描边/粒子层。这些节点 fixed + append 到 body，
    // 不随 [data-view-pane] 切换隐藏，不清理会浮在 AI/工作台内容上（切页文字跟随）。
    if (next !== 'browse' && typeof gs2ClearAll === 'function') gs2ClearAll();
    try {
      localStorage.setItem(START_VIEW_KEY, next);
    } catch (_) {}
    page.querySelectorAll('[data-start-view]').forEach((btn) => {
      const on = btn.dataset.startView === next;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      // roving tabindex：三态 tablist 只占一个 Tab 位，方向键在组内移动
      btn.tabIndex = on ? 0 : -1;
    });
    if (typeof syncModeSwitchInk === 'function') syncModeSwitchInk(page, next, !animate);
    // 粒子场只在浏览模式跑：AI 与工作台模式都立即停帧，省电且不抢主线程
    if (next === 'browse') {
      // dataset.view 此时已落地为 browse。若 160ms 的抢跑被 AI 守卫挡掉，
      // 这里补一次真初始化；已初始化则只恢复循环，不重建（避免闪一下）。
      const liquid = window.__liquid;
      if (liquid && typeof liquid.initialized === 'function' && !liquid.initialized()) {
        if (typeof window.initLiquid === 'function') window.initLiquid();
      } else if (window.resumeLiquid) {
        window.resumeLiquid();
      }
    } else if (window.__liquid && typeof window.__liquid.stop === 'function') {
      window.__liquid.stop();
    }
    // 工作台第三态复用四步面板唯一渲染源；DOM 重建后只渲染一次，切走切回内容保留
    if (next === 'workbench') {
      const main = page.querySelector('#wbStartMain');
      if (main && !main.dataset.wbRendered) {
        main.dataset.wbRendered = '1';
        void renderWorkbenchPanel(main);
      }
    }
    if (typeof syncStartHud === 'function') syncStartHud();
  };
  // 连点时先撤销上一次未提交的淡出，避免旧定时器在切换后覆盖新状态
  if (viewSwitchTimer) {
    clearTimeout(viewSwitchTimer);
    viewSwitchTimer = 0;
    clearPaneInline();
  }
  if (animate && prev && prev !== next) {
    const leaving = page.querySelectorAll(START_PANE_SELECTORS[prev] || START_PANE_SELECTORS.ai);
    leaving.forEach((el) => {
      el.style.transition = 'opacity 200ms var(--ease-out)';
      el.style.opacity = '0';
    });
    viewSwitchTimer = setTimeout(commit, 200);
  } else {
    commit();
  }
}

/* ==================== AURORA 整页主题（起始页） ==================== */
/* 与配色皮肤不同，AURORA 是「整页」：选中时铺一层整页版面，
   原来的 AI 首屏 / 液态雕塑 / 工作台全部保留但不可见（visibility:hidden），
   所以切走主题不需要重建任何 DOM。 */
function themeNavPills(cls = 'skin8-pill') {
  return (
    `<button class="${cls}" type="button" data-ts-view="ai" title="进入 AI 模式（退出当前整页主题）">AI 模式</button>` +
    `<button class="${cls}" type="button" data-ts-view="workbench" title="进入工作台（退出当前整页主题）">工作台</button>` +
    `<button class="${cls}" type="button" data-ts-view="home" title="返回默认主页（退出当前整页主题）">默认主页</button>`
  );
}

/* ---------- V2a 最近工作：会话 / 定时任务 / 最近页面的只读聚合 ----------
   三源数据都已在手（aichat:conv-list、automation:list、state.history），不新增任何 IPC。
   拉取放到空闲后，落地只就地 patch #lbWorkBody，不进 startPageSig——否则每次数据到达都会整页重建。 */
const RECENT_WORK_TTL = 60 * 1000;
let recentWorkCache = { at: 0, convs: [], jobs: [] };

/** 三源合流后按时间倒序取前 6 条 */
/** 归属标签拼接：去空 + 截断，避免 rr-u 单行溢出（沿用既有 meta 文本位，不新增 DOM） */
function metaLine(parts, limit = 14) {
  return MB_WORKSPACE.metaLine(parts, limit);
}

function recentWorkRows() {
  const rows = [];
  for (const h of state.history.slice(0, 4)) {
    const host = hostOf(h.url) || '';
    const marked = state.bookmarks.some((b) => b.url === h.url) ? '已收藏 · ' : '';
    rows.push({
      kind: 'url',
      url: h.url,
      title: h.title || host,
      meta: marked + (host || '网页'),
      time: h.time,
      status: normalizePageStatus(h.status),
    });
  }
  for (const c of recentWorkCache.convs.slice(0, 4)) {
    rows.push({
      kind: 'conv',
      id: String(c.id || ''),
      title: c.title || '未命名对话',
      // 归属标签：分组名来自 convs.taskGroup，工作区只出 basename（conv-store 不投影绝对路径）
      meta: metaLine(['对话', c.taskGroup, c.workspaceName]),
      time: Number(c.lastViewedAt || c.updatedAt || 0),
    });
  }
  for (const j of recentWorkCache.jobs.slice(0, 4)) {
    rows.push({
      kind: 'job',
      id: String(j.id || ''),
      title: j.name || [j.plugin, j.cmd].filter(Boolean).join(':') || '定时任务',
      meta: metaLine(['定时任务', j.plugin]),
      time: Number(j.lastRunAt || j.createdAt || 0),
    });
  }
  return rows
    .filter((r) => r.title)
    .sort((a, b) => (b.time || 0) - (a.time || 0))
    .slice(0, 6);
}

function renderRecentWork(el) {
  if (!el) return;
  const rows = recentWorkRows();
  if (!rows.length) {
    el.innerHTML =
      '<div class="lb__empty"><span class="lb__empty-mark" aria-hidden="true"></span>' +
      '<span class="lb__empty-copy">还没有可继续的工作' +
      '<span class="lb__empty-hint">对话、定时任务与最近页面会出现在这里</span></span></div>';
    return;
  }
  el.innerHTML =
    '<div class="lb__recent">' +
    rows
      .map(
        (r) =>
          '<button class="lb__rec" type="button" data-work="' +
          r.kind +
          '" data-id="' +
          escapeHtml(r.id || '') +
          '" data-work-url="' +
          escapeHtml(r.url || '') +
          '" title="' +
          escapeHtml(r.url || r.title) +
          '">' +
          favChipHtml(r.title, r.url || '', 'rr-fav') +
          (r.status
            ? '<span class="rr-status" data-status="' +
              escapeHtml(r.status) +
              '" title="' +
              PAGE_STATUS_LABEL[r.status] +
              '"></span>'
            : '') +
          '<span class="rr-main"><span class="rr-t">' +
          escapeHtml(r.title) +
          '</span><span class="rr-u">' +
          escapeHtml(r.meta) +
          '</span></span>' +
          '<span class="rr-time">' +
          (r.time ? formatTime(r.time) : '') +
          '</span></button>',
      )
      .join('') +
    '</div>';
}

/* ---------- V2b 自动分组建议：同域名 ≥5 且都未分组时给一次建议 ----------
   纯渲染层统计，不引入模型；「暂不处理」写 localStorage 抑制 24h。 */
const GROUP_HINT_KEY = 'mini-browser.group-hint.v1';
const GROUP_HINT_SUPPRESS_MS = 24 * 60 * 60 * 1000;

function groupHintCandidates() {
  const buckets = new Map();
  for (const t of state.tabs) {
    if (t.groupId || !t.url) continue; // 已分组的不算
    const host = hostOf(t.url);
    if (!host || /^localhost$/i.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) continue;
    if (!buckets.has(host)) buckets.set(host, []);
    buckets.get(host).push(t.id);
  }
  const found = [...buckets.entries()].find(([, ids]) => ids.length >= 5);
  return found ? { host: found[0], ids: found[1] } : null;
}

function renderGroupHint(el) {
  if (!el) return;
  let suppressedUntil = 0;
  try {
    suppressedUntil = Number(localStorage.getItem(GROUP_HINT_KEY)) || 0;
  } catch (_) {
    /* 隐私模式 localStorage 不可用时，按未抑制处理 */
  }
  const cand = Date.now() >= suppressedUntil ? groupHintCandidates() : null;
  if (!cand) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML =
    '<div class="lb__group-hint">' +
    '<span>发现 ' +
    cand.ids.length +
    ' 个「' +
    escapeHtml(cand.host) +
    '」标签，归到一组？</span>' +
    '<button type="button" data-group-hint="apply">归到一组</button>' +
    '<button type="button" data-group-hint="dismiss">暂不处理</button>' +
    '</div>';
}

function bindGroupHint(el) {
  if (!el || el.dataset.wired === '1') return;
  el.dataset.wired = '1';
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-group-hint]');
    if (!btn || !el.contains(btn)) return;
    const action = btn.dataset.groupHint;
    if (action === 'dismiss') {
      try {
        localStorage.setItem(GROUP_HINT_KEY, String(Date.now() + GROUP_HINT_SUPPRESS_MS));
      } catch (_) {
        /* 忽略写入失败 */
      }
      el.innerHTML = '';
      return;
    }
    if (action === 'apply') {
      // 重新取一次候选：点击时标签可能已变化，避免给已分组/已关闭的标签建组
      const cand = groupHintCandidates();
      if (!cand) {
        el.innerHTML = '';
        toast('标签已变化，暂不分组');
        return;
      }
      const g = createTabGroup(cand.host.slice(0, 24));
      if (!g) return;
      for (const id of cand.ids) setTabGroup(id, g.id);
      toast('已把 ' + cand.ids.length + ' 个标签归到「' + g.name + '」');
      el.innerHTML = '';
    }
  });
}

/** 空闲后拉一次会话/任务；60s 内复用缓存，首屏不 await（守启动预算） */
function scheduleRecentWork(el) {
  const paint = () => renderRecentWork(el);
  if (Date.now() - recentWorkCache.at < RECENT_WORK_TTL) {
    paint();
    return;
  }
  if (!omni || typeof omni.aiChatConvList !== 'function') {
    paint();
    return;
  }
  const idle = (fn) =>
    typeof requestIdleCallback === 'function'
      ? requestIdleCallback(fn, { timeout: 1200 })
      : setTimeout(fn, 0);
  idle(() => {
    void (async () => {
      try {
        const [convRes, jobRes] = await Promise.all([
          Promise.resolve()
            .then(() => omni.aiChatConvList({}))
            .catch(() => null),
          typeof omni.automationList === 'function'
            ? Promise.resolve()
                .then(() => omni.automationList())
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        const convs = Array.isArray(convRes?.conversations) ? convRes.conversations : [];
        const jobs = Array.isArray(jobRes)
          ? jobRes
          : Array.isArray(jobRes?.items)
            ? jobRes.items
            : [];
        recentWorkCache = { at: Date.now(), convs, jobs };
      } catch (_) {
        recentWorkCache = { at: Date.now(), convs: [], jobs: [] };
      }
      paint();
    })();
  });
}

/** 渲染新标签页：搜索框 + 快捷入口 + 最近访问 */
/* ---------- V5a 本地优先：层 1 渲染层两源（零 IPC）+ 层 2 两条既有通道 ----------
   纪律：先出本地两源（毫秒级），IPC 回来再补；任何通道异常都当空结果，不弹错。
   笔记检索不在范围内（papers.note 不进 query 条件，要改主进程 SQL）。 */
const LOCAL_MIN_CHARS = 2;
const LOCAL_DEBOUNCE = 180;
const LOCAL_MAX_ROWS = 9;
let localSearchTimer = 0;
let localSearchSeq = 0;
let localSearchIndexCache = null;

/** 历史 / 书签变化时显式失效；普通输入只查询预计算索引。 */
function invalidateLocalSearchIndex() {
  localSearchIndexCache = null;
}

function getLocalSearchIndex() {
  if (!localSearchIndexCache) {
    localSearchIndexCache = MB_SEARCH.buildLocalSearchIndex({
      history: state.history,
      bookmarks: state.bookmarks,
    });
  }
  return localSearchIndexCache;
}

/** 层 1：历史 + 书签，纯渲染层过滤，去重后各取 3 条 */
function localSearchRows(q) {
  const index = getLocalSearchIndex();
  const bookmarks = MB_SEARCH.searchLocalIndex(index, {
    query: q,
    scope: 'web',
    kind: 'bookmark',
    limit: 3,
  }).items;
  const history = MB_SEARCH.searchLocalIndex(index, {
    query: q,
    scope: 'web',
    kind: 'history',
    limit: 6,
  }).items;
  const rows = [];
  const seen = new Set();
  for (const row of bookmarks) {
    seen.add(row.url);
    rows.push({ loc: 'url', url: row.url, title: row.title || row.host || row.url, meta: '书签' });
  }
  let historyCount = 0;
  for (const row of history) {
    if (historyCount >= 3) break;
    if (seen.has(row.url)) continue;
    seen.add(row.url);
    rows.push({ loc: 'url', url: row.url, title: row.title || row.host || row.url, meta: '历史' });
    historyCount += 1;
  }
  return rows;
}

/** 层 2：会话（aichat:search scope=conv）+ 文献（library:list query），各自取 2 条 */
async function localSearchRemote(q) {
  if (!omni) return [];
  const grab = (fn) =>
    Promise.resolve()
      .then(fn)
      .catch(() => null);
  const [conv, papers] = await Promise.all([
    typeof omni.aiChatSearch === 'function'
      ? grab(() => omni.aiChatSearch({ q, scope: 'conv', limit: 5 }))
      : null,
    typeof omni.libraryList === 'function'
      ? grab(() => omni.libraryList({ query: q, limit: 5 }))
      : null,
  ]);
  const rows = [];
  const convItems = Array.isArray(conv?.items) ? conv.items : Array.isArray(conv) ? conv : [];
  for (const it of convItems) {
    if (rows.filter((r) => r.loc === 'conv').length >= 2) break;
    if (!it || it.type !== 'conv' || !it.convId) continue;
    rows.push({ loc: 'conv', id: String(it.convId), title: it.title || '对话', meta: '对话' });
  }
  const paperItems = Array.isArray(papers?.items) ? papers.items : [];
  for (const p of paperItems.slice(0, 2)) {
    if (!p || !p.id) continue;
    rows.push({ loc: 'paper', id: String(p.id), title: p.title || '文献', meta: '文献' });
  }
  return rows;
}

function renderLocalResults(el, rows, q) {
  if (!el) return;
  el.hidden = false;
  if (!rows.length) {
    el.innerHTML =
      '<div class="lb__local-empty">本地暂无「' + escapeHtml(q) + '」，回车联网搜索</div>';
    return;
  }
  el.innerHTML =
    '<div class="lb__recent">' +
    rows
      .map(
        (r) =>
          '<button class="lb__rec" type="button" data-loc="' +
          r.loc +
          '" data-id="' +
          escapeHtml(r.id || '') +
          '" data-loc-url="' +
          escapeHtml(r.url || '') +
          '" title="' +
          escapeHtml(r.url || r.title) +
          '">' +
          favChipHtml(r.title, r.url || '', 'rr-fav') +
          '<span class="rr-main"><span class="rr-t">' +
          escapeHtml(r.title) +
          '</span><span class="rr-u">' +
          escapeHtml(r.meta) +
          '</span></span>' +
          '<span class="rr-time">本地</span></button>',
      )
      .join('') +
    '</div>';
}

function scheduleLocalSearch(el, raw) {
  clearTimeout(localSearchTimer);
  const q = String(raw || '').trim();
  if (!el) return;
  if (q.length < LOCAL_MIN_CHARS) {
    el.hidden = true;
    el.innerHTML = '';
    localSearchSeq += 1;
    return;
  }
  localSearchTimer = setTimeout(() => {
    void (async () => {
      const seq = ++localSearchSeq;
      renderLocalResults(el, localSearchRows(q), q);
      const remote = await localSearchRemote(q);
      if (seq !== localSearchSeq) return;
      const merged = localSearchRows(q).concat(remote).slice(0, LOCAL_MAX_ROWS);
      renderLocalResults(el, merged, q);
    })();
  }, LOCAL_DEBOUNCE);
}

function renderStartPage() {
  const page = $('startPage');
  // 首次构建时把持久化的视图模式落到 DOM 上，供模板生成初始选中态
  if (!page.dataset.view) page.dataset.view = readStartView();
  const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
  const isDark = document.documentElement.dataset.theme !== 'light';
  // 多窗口各有一份 UI；窗口号由 preload 注入，Web 模式下恒为 1
  const winNo = String((window.omnibox && omni.windowId) || 1).padStart(2, '0');

  // 骨架缓存：切回起始页时若内容没变，就不整页重建 DOM、也不重跑粒子场。
  // 之前每次 syncStage 都 innerHTML + initLiquid()，是前台掉帧的主要来源之一。
  const startPageSig = JSON.stringify([
    state.settings.engine,
    isDark,
    // 底部状态条的标签数不进签名：它一变就整页重建 + 重跑粒子场太贵。
    // 标签数改由 syncStartHud() 就地改文字（见 renderTabs 末尾）。
    state.shortcuts.map((s) => s.url + '|' + s.title),
    state.history.slice(0, 6).map((h) => h.url + '|' + h.title),
  ]);
  if (page.dataset.built === '1' && page.dataset.sig === startPageSig) {
    // V2b：签名早退时仍就地刷新分组建议（标签变化不改签名，避免整页重建）
    const hintEl = page.querySelector('#lbGroupHint');
    if (hintEl) {
      renderGroupHint(hintEl);
      bindGroupHint(hintEl);
    }
    if (typeof syncModeSwitchInk === 'function') syncModeSwitchInk(page, page.dataset.view, true);
    if (page.dataset.view === 'browse' && window.resumeLiquid) window.resumeLiquid();
    return;
  }
  page.dataset.built = '1';
  page.dataset.sig = startPageSig;

  const shortcutsHtml =
    state.shortcuts
      .map(
        (s) => `
    <div class="lb__site-wrap">
      <button class="lb__site" type="button" data-url="${escapeHtml(s.url)}" title="${escapeHtml(s.url)}">
        ${favChipHtml(s.title, s.url, 'sc-icon')}
        <span class="sc-name">${escapeHtml(s.title)}</span>
      </button>
      <button class="lb__site-del" type="button" data-del="${escapeHtml(s.url)}" title="删除快捷方式" aria-label="删除快捷方式：${escapeHtml(s.title)}">×</button>
    </div>`,
      )
      .join('') +
    `
    <button class="lb__site lb__site--add" type="button" id="addShortcutBtn">＋ 添加快捷方式</button>`;

  const recentHtml = state.history.length
    ? `<div class="lb__recent">${state.history
        .slice(0, 6)
        .map(
          (h) => `
        <button class="lb__rec" type="button" data-url="${escapeHtml(h.url)}" title="${escapeHtml(h.url)}">
          ${favChipHtml(h.title, h.url, 'rr-fav')}
          <span class="rr-status" data-status="${normalizePageStatus(h.status)}" title="${PAGE_STATUS_LABEL[normalizePageStatus(h.status)]}"></span>
          <span class="rr-main">
            <span class="rr-t">${escapeHtml(h.title)}</span>
            <span class="rr-u">${escapeHtml(h.url)}</span>
          </span>
          <span class="rr-time">${formatTime(h.time)}</span>
        </button>`,
        )
        .join('')}</div>`
    : `<div class="lb__empty">
        <span class="lb__empty-mark" aria-hidden="true"></span>
        <span class="lb__empty-copy">还没有浏览记录
          <span class="lb__empty-hint">在上方输入网址或搜索关键词，访问过的页面会出现在这里</span>
        </span>
      </div>`;

  page.innerHTML = `
    <!-- 模式切换条：滚动层之外的兄弟节点，固定在顶部，不随内容滚动 -->
    <div class="start__modeswitch" role="tablist" aria-label="起始页模式">
      <span class="start__modeswitch-track" data-view="${page.dataset.view}">
        <span class="start__modeswitch-ink" aria-hidden="true"></span>
        <button class="start__mode${page.dataset.view === 'ai' ? ' on' : ''}" type="button" role="tab" data-start-view="ai" tabindex="${page.dataset.view === 'ai' ? '0' : '-1'}" aria-selected="${page.dataset.view === 'ai' ? 'true' : 'false'}"><i aria-hidden="true"></i>AI 模式</button>
        <button class="start__mode${page.dataset.view === 'browse' ? ' on' : ''}" type="button" role="tab" data-start-view="browse" tabindex="${page.dataset.view === 'browse' ? '0' : '-1'}" aria-selected="${page.dataset.view === 'browse' ? 'true' : 'false'}"><i aria-hidden="true"></i>浏览模式</button>
        <button class="start__mode${page.dataset.view === 'workbench' ? ' on' : ''}" type="button" role="tab" data-start-view="workbench" tabindex="${page.dataset.view === 'workbench' ? '0' : '-1'}" aria-selected="${page.dataset.view === 'workbench' ? 'true' : 'false'}"><i aria-hidden="true"></i>工作台</button>
      </span>
      <!-- 研究 / 任务已收进工作模式子入口，不再与三态并列（Task 8） -->
    </div>
    <!-- 滚动层：状态条是它的兄弟节点，不参与滚动，也就遮不住任何内容 -->
    <div class="start__scroll">
    <!-- ==================== AI 首屏：参考 Tabbit 新标签页，数据仍全在本机 ==================== -->
    <section class="ai-hero" id="aiHero" data-view-pane="ai" aria-label="AI 起始页">
      <div class="ai-hero__paper" aria-hidden="true"></div>
      <div class="ai-hero__ghost" aria-hidden="true">MINI</div>
      <svg class="ai-hero__ink" viewBox="0 0 1000 420" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><defs>
        <linearGradient id="aiInkStroke" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="var(--warm)" stop-opacity="0" />
          <stop offset="0.35" stop-color="var(--warm)" stop-opacity="0.9" />
          <stop offset="0.7" stop-color="var(--warm-strong)" stop-opacity="0.8" />
          <stop offset="1" stop-color="var(--warm)" stop-opacity="0" />
        </linearGradient>
        <linearGradient id="aiInkCore" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="var(--warm)" stop-opacity="0" />
          <stop offset="0.28" stop-color="var(--warm)" stop-opacity="0.6" />
          <stop offset="0.5" stop-color="#fff4e6" stop-opacity="1" />
          <stop offset="0.72" stop-color="var(--warm-strong)" stop-opacity="0.7" />
          <stop offset="1" stop-color="var(--warm)" stop-opacity="0" />
        </linearGradient>
        <filter id="aiInkGlow" x="-20%" y="-40%" width="140%" height="180%">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="aiInkBloom" x="-40%" y="-80%" width="180%" height="260%">
          <feGaussianBlur stdDeviation="18" />
        </filter>
      </defs><g class="ai-hero__ink-halo"></g><g class="ai-hero__ink-group"></g><g class="ai-hero__ink-core"></g><g class="ai-hero__ink-flow"></g><g class="ai-hero__motes" aria-hidden="true"></g></svg>
      <div class="ai-hero__glow" aria-hidden="true"></div>
      <div class="ai-hero__mark" aria-hidden="true"><img src="app/brand.png" alt="" /></div>
      <div class="ai-hero__eyebrow">本地优先 · 零上传</div>
      <h1 class="ai-hero__title">问网页，也问本机</h1>
      <p class="ai-hero__sub">一个问题，两种答案。</p>
      <form class="ai-hero__composer" id="aiHeroForm" autocomplete="off">
        <input class="ai-hero__input" id="aiHeroInput" type="text" placeholder="就当前网页提问，或输入网址 / 关键词搜索" aria-label="AI 搜索或提问" spellcheck="false" />
        <div class="ai-hero__row">
          <div class="ai-hero__modes" role="group" aria-label="提问方式">
            <button class="ai-hero__mode on" type="button" data-hero-mode="page" id="aiHeroPage" title="把当前网页作为上下文" aria-pressed="true">@</button>
            <button class="ai-hero__mode" type="button" data-hero-mode="chat" id="aiHeroChat" title="直接提问，不引用网页" aria-pressed="false">对话</button>
            <button class="ai-hero__mode" type="button" data-hero-mode="prompt" id="aiHeroPrompt" title="从本机妙招模板里选一条" aria-pressed="false">妙招</button>
          </div>
          <span class="ai-hero__context" id="aiHeroContext" hidden title="点击切换到普通对话"></span>
          <span class="ai-hero__grow"></span>
          <button class="ai-hero__model" id="aiHeroModel" type="button">未配置模型 · 点击设置</button>
          <button class="ai-hero__mic ai-voice-mic" id="aiHeroMic" type="button" title="语音输入（本机转写，不联网）" aria-label="语音输入" aria-pressed="false"><span class="ai-voice-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></button>
          <button class="ai-hero__send" id="aiHeroSend" type="submit" aria-label="发送">↑</button>
        </div>
      </form>
      <div class="ai-hero__promos" role="group" aria-label="试试这样问">
        <span class="ai-hero__promos-hint" aria-hidden="true">试试这样问</span>
        <button type="button" data-ai-prompt="体验本地任务：用一句话描述你想让 AI 在本机上完成的事。">本地任务</button>
        <button type="button" data-ai-prompt="网页问答 Skill：总结当前页并给出可验证的出处。">网页问答</button>
        <button type="button" data-ai-prompt="为什么选择本地优先：说明数据留在本机的好处。">本地优先</button>
      </div>
      <div class="ai-hero__topics" role="group" aria-label="今日常见话题">
        <span class="ai-hero__topics-hint" aria-hidden="true">今日常见</span>
        <button type="button" data-ai-prompt="怎么备考四级？给我一份能执行的备考计划。">怎么备考四级</button>
        <button type="button" data-ai-prompt="帮我安排今天的学习计划，按时间段拆开。">今日学习计划</button>
        <button type="button" data-ai-prompt="帮我润色一段文字，让它更自然流畅：">润色一段文字</button>
      </div>
      <div class="ai-hero__quick">
        <button type="button" data-hero-action="chats" title="全部对话">对话</button>
        <button type="button" data-hero-action="prompts" title="妙招广场">妙招</button>
        <button type="button" data-hero-action="work" title="工作模式">工作</button>
        <button type="button" data-hero-action="scholar" title="学术工作台（本地文献库）">学术</button>
        <button type="button" data-hero-action="new" title="新增对话">新对话</button>
      </div>
    </section>
    <!-- ==================== 液态雕塑首屏 ==================== -->
    <section class="lb" data-view-pane="browse">
      <div class="lb__paper" aria-hidden="true"></div>
          <div class="lb__ghost" aria-hidden="true">MINI</div>
      <div class="lb__stage" aria-hidden="true"><canvas id="lbCanvas"></canvas></div>

      <header class="lb__top">
        <button class="lb__logo" type="button" id="lbLogo" title="回到顶部"><img class="lb__logo-mark" src="app/brand.png" alt="" aria-hidden="true" /><span>Mini<sup>®</sup></span></button>
        <!-- layout-v2: 顶栏导航下沉为功能区 01–05 目录 -->
        <div class="lb__acts">
          <button class="lp-switch" type="button" id="lbTheme" title="${isDark ? '切换到浅色主题' : '切换到深色主题'}" aria-label="${isDark ? '切换到浅色主题' : '切换到深色主题'}" aria-pressed="${isDark}">
            <span class="lp-switch__knob"><span class="lp-switch__glyph"></span></span>
            <span class="lp-switch__arrow"></span>
          </button>
          <button class="lb__pill" type="button" id="lbSkin" title="当前配色：${SKINS[state.settings.skin].name}（点击切换下一套）">配色 · ${SKINS[state.settings.skin].name}</button>
          <button class="lb__pill" type="button" id="lbDownloads">下载</button>
        </div>
      </header>

      <div class="lb__foot">
        <div class="lb__lead">
          <div class="lb__eyebrow">Mini Browser · Local First</div>
          <h1 class="lb__title">Everything you<br><em>need, answered.</em></h1>
          <p class="lb__sub">本地引擎先分流——直达、搜索、本地、命令、站内，答案再交到你手上。</p>
          <div class="lb__row">
            <button class="lb__solid" type="button" id="lbStart">开始浏览 <span class="arw">→</span></button>
            <button class="lb__link" type="button" id="lbJumpSites">常用站点 <span class="arw">→</span></button>
          </div>
        </div>
        <aside class="lb__aside">
          <div class="lb__note">
            <div class="lb__note-k">仅在这台设备</div>
            <p class="lb__para">你输入的一切都由本机引擎处理：分流、召回、排序。标签、书签与历史，不上传、不出机。</p>
            <p class="lb__sign">by mini browser · local engine</p>
          </div>
        </aside>
      </div>
      <!-- layout-v2: 参数轨并入底部状态栏 -->

      <div class="lb__hint" id="lbHint">移动指针拨动墨迹 · 按住中心拖拽，松手迸发暖点 / 冷点</div>
    </section>

    <!-- ==================== 功能区 ==================== -->
    <section class="lb__panel" data-view-pane="browse">
      <div class="lb__panel-in">
        <!-- layout-v2: 01–05 目录条；保留历史/书签入口为 06/07 -->
        <div class="lb__index">
          <span class="lb__index-k">Index / 本页目录</span>
          <nav class="lb__nav" aria-label="起始页目录">
            <button type="button" data-lb="search"><i>01</i>搜索</button>
            <button type="button" data-lb="sites"><i>02</i>常用站点</button>
            <button type="button" data-lb="recent"><i>03</i>最近访问</button>
            <button type="button" data-lb="scholar"><i>04</i>学术研究</button>
            <button type="button" data-lb="manager"><i>05</i>自动化任务</button>
            <button type="button" data-lb="history"><i>06</i>历史</button>
            <button type="button" data-lb="bookmarks"><i>07</i>书签</button>
          </nav>
        </div>

        <div class="lb__sec lb__sec--primary">
          <div class="lb__sec-head">
            <h2>搜索</h2>
            <span class="cnt">${escapeHtml(engine.name)}</span>
          </div>
          <form class="lb__search" id="startForm" autocomplete="off">
            <span class="mag" aria-hidden="true">
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                <circle cx="8.6" cy="8.6" r="5.6"/><path d="M12.8 12.8 L17 17"/>
              </svg>
            </span>
            <input id="startInput" type="text" placeholder="搜索网页、打开网址，或问我任何问题" spellcheck="false" aria-label="搜索或输入网址">
            <span class="lb__kind" id="startKind" data-kind="idle">等待输入</span>
            <button type="submit">搜索</button>
          </form>
          <!-- 本地优先结果：先出历史/书签，再补会话/文献；只就地 patch，不进骨架缓存 -->
          <div class="lb__local" id="lbLocal" hidden></div>
        </div>

        <div class="lb__sec" id="lbSites">
          <div class="lb__sec-head">
            <h2>常用站点</h2>
            <div class="acts">
              <span class="cnt">${state.shortcuts.length}</span>
              <button type="button" id="addShortcutTop">＋ 添加</button>
            </div>
          </div>
          <div class="lb__sites">${shortcutsHtml}</div>
        </div>

        <div class="lb__sec" id="lbWork">
          <div class="lb__sec-head">
            <h2>最近工作</h2>
            <span class="cnt">本机</span>
          </div>
          <div id="lbGroupHint"></div>
          <div id="lbWorkBody"></div>
        </div>

        <div class="lb__sec" id="lbRecent">
          <div class="lb__sec-head">
            <h2>最近访问</h2>
            <button type="button" id="viewHistoryBtn">查看全部</button>
          </div>
          ${recentHtml}
        </div>

        <div class="lb__sec" id="lbScholar">
          <div class="lb__sec-head">
            <h2>学术研究</h2>
            <span class="cnt">本机优先</span>
          </div>
          <div class="lb__scholar-entry">
            <div class="lse__copy">
              <b>文献库 · 论文阅读 · 问答</b>
              <span>零外发，全部留在本机。联网检索需在设置里单独开启，只发查询词。</span>
            </div>
            <div class="lse__acts">
              <button class="lb__pill" type="button" id="lbScholarLib" title="打开本地文献库（零外发）">打开文献库</button>
              <button class="lb__pill" type="button" id="lbScholarWB" title="四步完成一次文献综述：选模板、写问题、看草稿、验收导出">学生工作台 · 四步综述</button>
              <button class="lb__pill" type="button" id="wbHomeOpen" title="全屏铺开工作台，铺满内容区（零外发）">全屏工作台</button>
              <button class="lb__link" type="button" id="lbScholarSearch" title="地址栏输入 论文: 查询词 即可检索">怎么用 <span class="arw">→</span></button>
            </div>
          </div>
        </div>

        <div class="lb__sec" id="lbManager">
          <div class="lb__sec-head">
            <h2>自动化任务</h2>
            <span class="cnt">任务管理者</span>
          </div>
          <div class="lb__scholar-entry">
            <div class="lse__copy">
              <b>设个目标与时长，交给任务管理者</b>
              <span>自动拆任务 → 派给本地 AI / 项目群嘉宾 → 模型验收 → 驳回回炉，到点交付总结。密钥只在主进程。</span>
            </div>
            <div class="lse__acts">
              <button class="lb__pill" type="button" id="lbManagerOpen" title="打开自动化任务面板（需先在项目群添加带 key 的 AI 连接）">开始自动化任务</button>
            </div>
          </div>
        </div>
      </div>
    </section>
    <!-- ==================== 工作台起始页：与全屏 overlay 共用四步面板渲染源 ==================== -->
    <section class="wb-start" id="wbStartPane" data-view-pane="workbench" aria-label="工作台起始页">
      <nav class="start__jump wb-start__subnav" aria-label="工作台子入口">
        <button type="button" data-start-jump="scholar">研究</button>
        <button type="button" data-start-jump="manager">任务</button>
      </nav>
      <main class="wb-start__main" id="wbStartMain"></main>
    </section>
    </div>

    <!-- ==================== 底部状态条（只显示本机真实读数） ==================== -->
    <footer class="lb__hud" aria-label="运行状态">
      <span class="hd"><i>标签</i><b data-hud="tabs">${state.tabs.length}</b></span>
      <span class="hd"><i>快捷</i><b>${state.shortcuts.length}</b></span>
      <span class="hd"><i>历史</i><b>${state.history.length}</b></span>
      <span class="hd"><i>模式</i><b>${IS_ELECTRON ? '桌面 · 本地' : 'Web · 本地'}</b></span>
      <!-- layout-v2: 原参数轨「搜索源」并入状态栏 -->
      <span class="hd"><i>引擎</i><b>${escapeHtml(engine.name)}</b></span>
      <span class="hd hd--right"><i>WINDOW</i><b>${winNo}</b></span>
    </footer>
    ${MB_SKINS.htmlForLoaded()}`;

  // 粒子雕塑只在浏览模式排期初始化：AI 模式是一屏表单，粒子场既看不到也会空转。
  // 切到浏览模式时再调 scheduleLiquidInit()；停帧在同函数里的 applyStartView('ai') 完成。
  if (page.dataset.view === 'browse') scheduleLiquidInit();

  /* ---------- 模式切换 ---------- */
  const modeButtons = page.querySelectorAll('[data-start-view]');
  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.startView;
      if (view === page.dataset.view) return;
      applyStartView(view, true);
      if (view === 'browse') scheduleLiquidInit();
      const scroller = page.querySelector('.start__scroll');
      if (scroller) scroller.scrollTop = 0;
    });
  });
  // DOM 重建后若停在第三态，复用 commit 路径补渲染（未重建则不重复渲染）
  if (page.dataset.view === 'workbench') applyStartView(page.dataset.view, false);

  // 一级入口：研究 / 任务 → 直接开抽屉。不参与三态切换，也不影响 start__modeswitch-ink 的度量
  page.querySelectorAll('[data-start-jump]').forEach((btn) => {
    btn.addEventListener('click', () => openDrawer(btn.dataset.startJump));
  });

  // AURORA 整页主题：搜索 / 卡片 / 配色胶囊 / 时钟
  MB_SKINS.bind(page);

  // 左右方向键在三态 tablist 内循环切换，符合 role=tablist 键盘约定
  const switcher = page.querySelector('.start__modeswitch');
  if (switcher) {
    switcher.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const idx = START_VIEWS.indexOf(page.dataset.view);
      const base = idx < 0 ? 0 : idx;
      const step = e.key === 'ArrowRight' ? 1 : START_VIEWS.length - 1;
      const next = START_VIEWS[(base + step) % START_VIEWS.length];
      applyStartView(next, true);
      if (next === 'browse') scheduleLiquidInit();
      const target = page.querySelector(`[data-start-view="${next}"]`);
      if (target) target.focus({ preventScroll: true });
    });
  }

  /* ---------- 搜索 ---------- */
  const input = page.querySelector('#startInput');
  // 类型角标：直接比对 normalizeInput 的结果，保证角标承诺的跳转方式与实际一致
  const kindEl = page.querySelector('#startKind');
  /* V1a 意图预览：只做展示，不改提交路由。MiniQuery 由 electron/omni/engine.js 注入页面。
     ParseConfig 三个字段全是必填——缺字段时 classifyForms 内部抛错被 catch 吞掉，信号全空，
     www.baidu.com 会被判成 search（navigate=0），网址直达失效。这里按评测同口径构造。 */
  let intentConfig = null;
  let intentConfigSig = '';
  const intentBrandOf = (value) => {
    const host = String(value || '')
      .replace(/^[a-z]+:\/\//i, '')
      .split('/')[0]
      .replace(/:\d+$/, '')
      .replace(/^www\./i, '');
    const name = host.split('.')[0];
    return name ? name.toLowerCase() : '';
  };
  const intentParseConfig = () => {
    // V1b：brandSet 从常用站点 + 最近访问派生，让网址直达判断更贴合用户习惯。
    // 缓存签名纳入最近 40 条历史 host，历史变动即失效；只取近期避免 5000 条巨串。
    const recent = (state.history || []).slice(0, 40).map((h) => h.url || '');
    const sig = state.shortcuts.map((s) => s.url || '').join('|') + '#' + recent.join('|');
    if (intentConfig && sig === intentConfigSig) return intentConfig;
    const brands = new Set();
    for (const s of state.shortcuts) {
      const name = intentBrandOf(s.url);
      if (name) brands.add(name);
    }
    for (const url of recent) {
      const name = intentBrandOf(url);
      if (name) brands.add(name);
    }
    intentConfig = { enableCalculator: true, intranetNames: new Set(), brandSet: brands };
    intentConfigSig = sig;
    return intentConfig;
  };
  /** 意图五键里的最高分。引擎缺失或异常一律返回 null，角标回退到原三分类。 */
  const detectIntent = (raw) => {
    const MQ = window.MiniQuery;
    if (!MQ || typeof MQ.parseQuery !== 'function') return null;
    try {
      const r = MQ.parseQuery({ raw, now: 0, locale: 'zh-CN', config: intentParseConfig() });
      const intents = r && r.intents;
      if (!intents) return null;
      let key = 'search';
      for (const k of Object.keys(intents)) {
        if (intents[k] > intents[key]) key = k;
      }
      return { key, score: intents[key] || 0 };
    } catch (_) {
      return null;
    }
  };
  /* V1b 提交分流：五键意图分不出「问答/任务」（两者都是 search=1、directives 空），
     故在渲染层做正向命中的保守启发式——只有明确像问句或任务才走 AI 预填，
     其余（含网址/搜索/学术/命令）一律原路由，绝不因误判破坏搜索核心功能。
     返回 'ai'（问答/任务）/ null（走原路由）。 */
  const classifyHomeInput = (raw) => {
    const s = String(raw || '').trim();
    if (!s) return null;
    // 网址/域名/IP/localhost 优先排除，避免「www.什么.com」被问号规则误捕
    if (/^(https?:\/\/|file:|about:|data:|view-source:)/i.test(s)) return null;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(s)) return null;
    if (/^localhost(:\d+)?(\/.*)?$/i.test(s) || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(s))
      return null;
    // 问句：中文疑问词 / 中英文问号结尾 / 英文疑问词开头
    if (
      /[？?]\s*$/.test(s) ||
      /(什么|为什么|怎么|如何|哪|谁|是否|多少|吗|呢)\s*[？?？。]?\s*$/.test(s)
    )
      return 'ai';
    if (/^(what|why|how|who|when|where|which|can|is|are|does|do)\b/i.test(s)) return 'ai';
    // 任务：动词开头 + 宾语，面向本机 AI 执行
    if (
      /^(总结|生成|写|帮我|请|分析|对比|比较|翻译|整理|润色|改写|提炼|归纳|继续|检查|优化)/.test(s)
    )
      return 'ai';
    return null;
  };
  /** 打开 AI 侧栏并把输入预填进去；只预填不发送，用户可改后再决定（不烧 token）。 */
  const prefillAiChat = (raw) => {
    openAiChat();
    const box = $('aiChatInput');
    if (!box) return false;
    box.value = String(raw || '').trim();
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    return true;
  };
  const syncKind = () => {
    const raw = input.value.trim();
    let kind = 'idle';
    let label = '等待输入';
    let hint = '';
    if (raw) {
      const pref = parseEnginePrefix(raw);
      const scholar = scholarDirective(raw);
      const intent = detectIntent(raw);
      if (scholar) {
        // 提交时 handleScholarCommand 排在 normalizeInput 之前，角标必须先说「学术」
        kind = 'scholar';
        label = '学术研究';
        hint = '回车进入学术工作台：' + scholar;
      } else if (classifyHomeInput(raw) === 'ai') {
        // V1b：角标与提交路由同源——显示 AI 别名，回车预填到 AI 侧栏（不自动发）
        kind = 'ai';
        label = 'AI 问答';
        hint = '回车交给 AI（先预填，不自动发送）';
      } else if (pref) {
        const eng = allEngines()[pref.key];
        kind = 'engine';
        label = '引擎 · ' + (eng ? eng.name : pref.key);
      } else if (normalizeInput(raw) === searchUrl(raw)) {
        kind = 'search';
        label = '关键词搜索';
      } else {
        kind = 'url';
        label = '直达地址';
      }
      if (intent) {
        kindEl.dataset.intent = intent.key;
        hint +=
          (hint ? ' · ' : '') + '意图 ' + intent.key + ' ' + Math.round(intent.score * 100) + '%';
      } else {
        delete kindEl.dataset.intent;
      }
    } else {
      delete kindEl.dataset.intent;
    }
    kindEl.dataset.kind = kind;
    kindEl.textContent = label;
    if (hint) kindEl.title = hint;
    else kindEl.removeAttribute('title');
  };
  // GS2 逐字字形描边：IME 组合期用拼音中间态跳过多字判定，compositionend 后统一处理落字。
  input.addEventListener('compositionstart', () => {
    input.dataset.gs2Composing = '1';
  });
  input.addEventListener('compositionend', () => {
    delete input.dataset.gs2Composing;
    gs2OnInput({ target: input, isComposing: false });
  });
  input.addEventListener('input', (e) => {
    syncKind();
    if (!input.dataset.gs2Composing) gs2OnInput(e);
  });
  syncKind();
  /* GS1c 点搜索框准备输入：让彩色微粒浮到最外层展示，但不抢焦点、不滚动、不改输入。
     焦点保留在输入框（用户可立即打字）；微粒是 fixed/BODY/z9999/pointer-events:none，
     盖在功能区之上却不拦截点击或按键。reduced-motion 或未初始化时 launchSearchGuide 自行静默跳过。 */
  input.addEventListener('focus', () => {
    if (page.dataset.view !== 'browse') return;
    // 粒子场朝搜索方向轻微牵引（与「开始浏览」一致），但不滚动、不改输入值、不 blur。
    if (window.__liquid && typeof window.__liquid.attractTo === 'function') {
      window.__liquid.attractTo(0.5, 0.94, 0.34, 1100);
    }
    launchSearchGuide();
  });
  page.querySelector('#startForm').addEventListener('submit', (e) => {
    e.preventDefault();
    gs2ClearAll(); // GS2：提交后清掉逐字描边粒子，不留残影
    if (handleScholarCommand(input.value)) return;
    // V1b：问答/任务类走 AI 侧栏预填（不自动发、不烧 token）；网址/搜索仍走原导航。
    if (classifyHomeInput(input.value) === 'ai' && prefillAiChat(input.value)) return;
    const url = normalizeInput(input.value);
    if (url) navigateActiveUrl(url);
  });

  /* ---------- AI 首屏 ---------- */
  syncAiHeroModel();
  const hero = page.querySelector('#aiHero');
  if (hero) {
    let heroMode = 'page';
    let heroWithPage = true;
    const heroInput = page.querySelector('#aiHeroInput');
    const heroModes = Array.from(hero.querySelectorAll('[data-hero-mode]'));
    const contextChip = page.querySelector('#aiHeroContext');
    const applyHeroMode = (mode) => {
      heroMode = mode;
      heroWithPage = mode === 'page';
      hero.dataset.mode = mode;
      for (const m of heroModes) {
        const on = m.dataset.heroMode === mode;
        m.classList.toggle('on', on);
        m.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      if (heroInput) {
        heroInput.placeholder =
          mode === 'chat'
            ? '直接向 AI 提问（不引用网页）'
            : mode === 'prompt'
              ? '输入关键词，或从妙招广场选一条'
              : '就当前网页提问，或输入网址 / 关键词搜索';
      }
      syncAiHeroContext();
    };
    applyHeroMode('page');
    for (const btn of heroModes) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.heroMode;
        applyHeroMode(mode);
        if (mode === 'prompt') {
          openAiChat();
          toggleAiPalette(true);
          return;
        }
        heroInput?.focus({ preventScroll: true });
      });
    }
    // 上下文胶囊只在真的拿到活动标签时出现；点它等于关掉“引用当前页”
    contextChip?.addEventListener('click', () => {
      applyHeroMode('chat');
      heroInput?.focus({ preventScroll: true });
    });
    page.querySelector('#aiHeroForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = (heroInput?.value || '').trim();
      if (!raw) {
        if (heroMode === 'prompt') {
          openAiChat();
          toggleAiPalette(true);
        }
        return;
      }
      const url = normalizeInput(raw);
      if (url && url !== searchUrl(raw)) {
        navigateActiveUrl(url);
        return;
      }
      if (aiVoiceState.active && aiVoiceState.which === 'hero') aiVoiceReset();
      void submitAiHero(raw, heroWithPage);
    });
    const heroMic = page.querySelector('#aiHeroMic');
    if (heroMic) {
      heroMic.title = aiVoiceTitle();
      heroMic.addEventListener('click', () => toggleAiVoice('hero'));
      heroMic.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        cycleAiVoiceLimit();
      });
    }
    page.querySelector('#aiHeroModel').addEventListener('click', () => {
      openAiChat();
      const cfg = $('aiChatCfg');
      if (cfg) {
        cfg.dataset.collapsed = '0';
        renderAiChatConfig(aiChatCfgCache);
      }
    });
    for (const btn of hero.querySelectorAll('[data-ai-prompt]')) {
      btn.addEventListener('click', () => void submitAiHero(btn.dataset.aiPrompt, heroWithPage));
    }
    for (const btn of hero.querySelectorAll('[data-hero-action]')) {
      btn.addEventListener('click', () => {
        const action = btn.dataset.heroAction;
        if (action === 'chats') {
          openAiChat();
          if (!aiChatFullscreen) toggleAiChatFullscreen();
        } else if (action === 'prompts') {
          openAiChat();
          toggleAiPalette(true);
        } else if (action === 'work') {
          openAiChat();
          const toggle = $('aiChatWorkToggle');
          if (toggle && !toggle.disabled && !aiChatWork) toggle.click();
          else toast(aiChatWork ? '工作模式已开启' : '请先关闭 AI 驾驶模式');
        } else if (action === 'scholar') {
          void refreshLibrary();
          openDrawer('library');
        } else if (action === 'new') {
          void createAiConversation();
        }
      });
    }
    // 暖色丝带：复用浏览模式骨架（纯函数、零 rAF），一次注入四层——
    // 光雾底 / 11 股纤维 / 高光芯线 / 沿路径奔跑的光点。动效全交给 CSS。
    const inkGroup = hero.querySelector('.ai-hero__ink-group');
    if (inkGroup && typeof window.__liquid?.aiSpinePaths === 'function') {
      const ns = 'http://www.w3.org/2000/svg';
      const paths = window.__liquid.aiSpinePaths(1000, 420, 11);
      const mkPath = (d, cls, width, stroke) => {
        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        p.setAttribute('class', cls);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', stroke);
        p.setAttribute('stroke-width', String(width));
        p.setAttribute('stroke-linecap', 'round');
        return p;
      };
      const halo = hero.querySelector('.ai-hero__ink-halo');
      const haloFrag = document.createDocumentFragment();
      for (const d of window.__liquid.aiSpinePaths(1000, 420, 3)) {
        haloFrag.appendChild(mkPath(d, 'ai-ink-halo__path', 16, 'url(#aiInkStroke)'));
      }
      halo?.appendChild(haloFrag);
      const frag = document.createDocumentFragment();
      paths.forEach((d, i) => {
        const p = mkPath(d, 'ai-ink-fiber', i === 5 ? 2.2 : 1.45, 'url(#aiInkStroke)');
        p.style.setProperty('--fiber', String(i));
        frag.appendChild(p);
      });
      inkGroup.appendChild(frag);
      const core = hero.querySelector('.ai-hero__ink-core');
      if (core) {
        const coreFrag = document.createDocumentFragment();
        [4, 5, 6].forEach((i) => {
          const p = mkPath(paths[i], 'ai-ink-core__path', 1.15, 'url(#aiInkCore)');
          p.style.setProperty('--fiber', String(i));
          coreFrag.appendChild(p);
        });
        core.appendChild(coreFrag);
      }
      const flow = hero.querySelector('.ai-hero__ink-flow');
      if (flow) {
        const flowFrag = document.createDocumentFragment();
        [1, 5, 9].forEach((i, k) => {
          const dot = document.createElementNS(ns, 'circle');
          dot.setAttribute('class', 'ai-ink-flow__dot');
          dot.setAttribute('r', k === 1 ? '3.2' : '2.2');
          dot.style.setProperty('--fiber', String(k));
          dot.style.offsetPath = `path('${paths[i]}')`;
          flowFrag.appendChild(dot);
        });
        flow.appendChild(flowFrag);
      }
      hero.dataset.inkReady = '1';
    }

    // Q1 输入反馈：字数越多丝带越收（--ink-tight 0→1），清空回位。
    // Q3 微尘：仅在墨迹就绪时生成少量装饰点；指针跟随走 CSS 变量 + transition，无 rAF。
    const ink = hero.querySelector('.ai-hero__ink');
    const moteGroup = hero.querySelector('.ai-hero__motes');
    if (ink && heroInput) {
      const syncTyping = () => {
        const len = (heroInput.value || '').trim().length;
        if (len > 0) {
          ink.dataset.typing = '';
          ink.style.setProperty('--ink-tight', String(Math.min(1, len / 24)));
        } else {
          delete ink.dataset.typing;
          ink.style.removeProperty('--ink-tight');
        }
      };
      heroInput.addEventListener('input', syncTyping);
      syncTyping();
      // 提交瞬间收束：由表单 submit 触发，动画结束清标记以便下次提问复位
      page.querySelector('#aiHeroForm')?.addEventListener('submit', () => {
        if (!ink) return;
        ink.dataset.launch = '';
        const clear = () => {
          delete ink.dataset.launch;
          ink.removeEventListener('transitionend', clear);
        };
        ink.addEventListener('transitionend', clear);
        setTimeout(clear, 600);
      });
    }

    if (ink && moteGroup && typeof window.__liquid?.aiSpinePaths === 'function') {
      const ns = 'http://www.w3.org/2000/svg';
      const base = window.__liquid.aiSpinePaths(1000, 420, 1)[0] || '';
      const anchors = [0.18, 0.34, 0.52, 0.68, 0.82];
      // 从骨架 path 上取锚点作为微尘初始位置（path 形如 Mx yLx y…）
      const coords = base.match(/-?\d+(?:\.\d+)?/g) || [];
      const pts = [];
      for (const frac of anchors) {
        const idx = Math.min(
          coords.length - 2,
          Math.max(0, Math.floor(frac * (coords.length / 2)) * 2),
        );
        pts.push([parseFloat(coords[idx]) || 500, parseFloat(coords[idx + 1]) || 210]);
      }
      for (const [x, y] of pts) {
        const c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', String(x));
        c.setAttribute('cy', String(y));
        c.setAttribute('r', '2.1');
        moteGroup.appendChild(c);
      }
      // 指针进入首屏：微尘朝指针缓动聚拢；离开：回骨架锚位。
      // 只写 transform 变量，transition 承担动画，无逐帧循环。
      hero.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        const rect = hero.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * 1000;
        const py = ((e.clientY - rect.top) / rect.height) * 420;
        // O2 视差纵深：同一份指针坐标写归一化偏移，四层按 CSS 里的不同幅度位移（零 rAF）
        hero.style.setProperty('--px', (((e.clientX - rect.left) / rect.width) * 2 - 1).toFixed(3));
        hero.style.setProperty('--py', (((e.clientY - rect.top) / rect.height) * 2 - 1).toFixed(3));
        hero.dataset.motes = 'near';
        moteGroup.querySelectorAll('circle').forEach((c) => {
          const bx = parseFloat(c.getAttribute('cx'));
          const by = parseFloat(c.getAttribute('cy'));
          c.style.transform = `translate(${((px - bx) * 0.18).toFixed(1)}px, ${((py - by) * 0.18).toFixed(1)}px)`;
        });
      });
      hero.addEventListener('pointerleave', () => {
        delete hero.dataset.motes;
        hero.style.removeProperty('--px');
        hero.style.removeProperty('--py');
        moteGroup.querySelectorAll('circle').forEach((c) => {
          c.style.transform = '';
        });
      });
    }
  }

  /* ---------- 顶栏动作 ---------- */
  const scrollTo = (sel) => {
    const el = page.querySelector(sel);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const focusSearch = () => {
    /* GS1 进入搜索：先让粒子场朝搜索方向偏移，再发一簇光点飞向搜索框，最后滚动+聚焦。
       两段动效都不改滚动/焦点时序，reduced-motion 或未初始化时各自静默跳过。 */
    if (
      page.dataset.view === 'browse' &&
      window.__liquid &&
      typeof window.__liquid.attractTo === 'function'
    ) {
      window.__liquid.attractTo(0.5, 0.94, 0.34, 1100);
    }
    launchSearchGuide();
    scrollTo('.lb__search');
    if (input) input.focus({ preventScroll: true });
  };

  // 滚动发生在新加的滚动层上，不是 #startPage 本身
  const scroller = page.querySelector('.start__scroll');
  // layout-v2: 模式切换是贴在舞台顶部的浮层；阅读功能区时淡出，避免压住目录标题
  // GS5-P12：起始页滚动时同步 GS2 描边层偏移——描边用创建时的屏幕坐标 + offset-path，
  // fixed 元素本身不随 .start__scroll 移动；把 (当前 scrollTop - baseScrollY) 写入 CSS 变量，
  // 让粒子/线条整体反向平移，终点始终贴住文档流里的文字，不出现"描边飘在文字上方"。
  let gs2ShiftRaf = 0;
  const syncGs2Shift = () => {
    if (gs2ShiftRaf) return;
    gs2ShiftRaf = requestAnimationFrame(() => {
      gs2ShiftRaf = 0;
      const base = gs2.baseScrollY || 0;
      const dy = (scroller.scrollTop || 0) - base;
      document.documentElement.style.setProperty('--gs2-shift', -dy + 'px');
    });
  };
  const syncStartScroll = () => {
    page.classList.toggle('is-scrolled', scroller.scrollTop > 36);
    syncGs2Shift();
  };
  scroller.addEventListener('scroll', syncStartScroll, { passive: true });
  syncStartScroll();
  page
    .querySelector('#lbLogo')
    .addEventListener('click', () => scroller.scrollTo({ top: 0, behavior: 'smooth' }));
  page.querySelector('#lbStart').addEventListener('click', focusSearch);
  page.querySelector('#lbJumpSites').addEventListener('click', () => scrollTo('#lbSites'));
  page.querySelector('#lbTheme').addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });
  page.querySelector('#lbSkin')?.addEventListener('click', () => {
    const order = Object.keys(SKINS);
    const next = order[(order.indexOf(state.settings.skin) + 1) % order.length];
    applySkin(next);
    toast('配色已切换：' + SKINS[next].name);
  });
  page.querySelector('#lbDownloads').addEventListener('click', () => openDrawer('downloads'));
  page.querySelector('#lbScholarLib').addEventListener('click', () => {
    void refreshLibrary();
    openDrawer('library');
  });
  page.querySelector('#lbScholarWB').addEventListener('click', () => openDrawer('workbench'));
  page.querySelector('#lbManagerOpen')?.addEventListener('click', () => openDrawer('manager'));
  page.querySelector('#wbHomeOpen')?.addEventListener('click', () => setWorkbenchHome(true));
  page.querySelector('#lbScholarSearch').addEventListener('click', () => {
    const input = $('addrInput');
    input.value = '论文: ';
    input.focus();
    handleAddrInput(input.value);
    toast('输入查询词后回车即可检索；联网检索需先在设置里开启学术增强');
  });

  page.querySelectorAll('.lb__nav button[data-lb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.lb;
      if (kind === 'search') focusSearch();
      else if (kind === 'sites') scrollTo('#lbSites');
      // layout-v2: 目录条新增跳转
      else if (kind === 'recent') scrollTo('#lbRecent');
      else if (kind === 'scholar') scrollTo('#lbScholar');
      else if (kind === 'manager') scrollTo('#lbManager');
      else if (kind === 'history') openDrawer('history');
      else if (kind === 'bookmarks') openDrawer('bookmarks');
    });
  });

  /* ---------- 添加快捷方式 ---------- */
  page.querySelector('#addShortcutTop').addEventListener('click', openShortcutModal);
  const addBtn = page.querySelector('#addShortcutBtn');
  if (addBtn) addBtn.addEventListener('click', openShortcutModal);

  /* ---------- 快捷入口点击 / 删除 ---------- */
  // 删除按钮是站点按钮的兄弟节点（不能再嵌在里面：<button> 内放交互元素是非法结构，
  // 键盘也聚焦不到）。所以站点按钮只用处理自己，不需要再判断点没点到 × 上。
  page.querySelectorAll('.lb__site[data-url]').forEach((btn) => {
    btn.addEventListener('click', () => openUrl(btn.dataset.url));
  });
  page.querySelectorAll('.lb__site-del').forEach((btn) => {
    btn.addEventListener('click', () => removeShortcut(btn.dataset.del));
  });

  /* ---------- 最近访问 ---------- */
  page.querySelectorAll('.lb__rec[data-url]').forEach((btn) => {
    btn.addEventListener('click', () => openUrl(btn.dataset.url));
  });

  page.querySelector('#viewHistoryBtn').addEventListener('click', () => openDrawer('history'));

  /* ---------- 本地优先（V5a）：输入防抖出本地结果；提交分支零改动 ---------- */
  const localBox = page.querySelector('#lbLocal');
  if (localBox) {
    localBox.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-loc]');
      if (!btn || !localBox.contains(btn)) return;
      const kind = btn.dataset.loc;
      if (kind === 'url' && btn.dataset.locUrl) openUrl(btn.dataset.locUrl);
      else if (kind === 'conv' && btn.dataset.id) {
        openAiChat();
        void switchAiConversation(btn.dataset.id);
      } else if (kind === 'paper' && btn.dataset.id) void openPaperView(btn.dataset.id);
    });
    input.addEventListener('input', () => scheduleLocalSearch(localBox, input.value));
  }

  /* ---------- 最近工作（V2a）：按钮异步渲染，用事件委托，不逐条绑 ---------- */
  const workBody = page.querySelector('#lbWorkBody');
  if (workBody) {
    workBody.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-work]');
      if (!btn || !workBody.contains(btn)) return;
      const kind = btn.dataset.work;
      if (kind === 'url' && btn.dataset.workUrl) openUrl(btn.dataset.workUrl);
      else if (kind === 'conv' && btn.dataset.id) {
        openAiChat();
        void switchAiConversation(btn.dataset.id);
      } else if (kind === 'job') openDrawer('manager');
    });
    scheduleRecentWork(workBody);
  }

  // V2b 自动分组建议：就地渲染 + 一次性事件委托（骨架重建后重绑）
  const groupHintEl = page.querySelector('#lbGroupHint');
  if (groupHintEl) {
    renderGroupHint(groupHintEl);
    bindGroupHint(groupHintEl);
  }

  // 三态胶囊滑块：DOM 重建后按当前视图定位一次，并绑定 resize 重算
  if (typeof syncModeSwitchInk === 'function') {
    syncModeSwitchInk(page, page.dataset.view, true);
    if (typeof bindModeInkResize === 'function') bindModeInkResize();
  }
}

function removeShortcut(url) {
  state.shortcuts = state.shortcuts.filter((s) => s.url !== url);
  saveState();
  renderStartPage();
  toast('已删除快捷方式');
}

/** 添加快捷方式弹窗 */
function openShortcutModal() {
  openModal({
    title: '添加快捷方式',
    okText: '添加',
    bodyHTML: `
      <div class="field"><label>名称</label>
        <input name="title" maxlength="20" placeholder="例如：我的博客" autocomplete="off">
      </div>
      <div class="field"><label>网址</label>
        <input name="url" placeholder="例如：example.com" autocomplete="off">
      </div>`,
    onSubmit(v) {
      const title = (v.title || '').trim();
      const raw = (v.url || '').trim();
      if (!title) {
        toast('请填写名称');
        return false;
      }
      if (!raw) {
        toast('请填写网址');
        return false;
      }
      const url = normalizeInput(raw);
      if (state.shortcuts.some((s) => s.url === url)) {
        toast('该快捷方式已存在');
        return false;
      }
      state.shortcuts.push({ title, url });
      saveState();
      renderStartPage();
      toast('已添加快捷方式');
      return true;
    },
  });
}

/* ==================== 7. 侧边面板 / 设置 / 弹窗 ==================== */
function isDrawerOpen() {
  return !$('drawer').hidden;
}

/**
 * 页面内查找（Ctrl+F）：Electron 走 findInPage，Web 模式走浏览器原生。
 * 查找条只覆盖内容区顶部一条，按统一的让位判断（contentLayoutNow）把原生视图
 * 下移并缩掉这条高度，页面在剩余区域内重排，查找条才看得见、点得着。
 */
let findState = { text: '', matches: 0, active: 0 };

function openFindBar() {
  const bar = $('findBar');
  bar.hidden = false;
  applyContentViewLayout();
  const input = $('findInput');
  input.focus();
  input.select();
}

function closeFindBar() {
  $('findBar').hidden = true;
  $('findInput').value = '';
  findState = { text: '', matches: 0, active: 0 };
  $('findCount').textContent = '0/0';
  if (IS_ELECTRON) {
    const tab = activeTab();
    if (tab) omni.find(tab.id, '').catch(() => {});
  } else {
    // Web 模式：清除原生页内查找的高亮
    try {
      window.find('', false, false, false, false, true, false);
    } catch (_) {}
  }
  applyContentViewLayout();
}

async function runFind(text, forward = true, findNext = false) {
  const q = String(text || '');
  findState.text = q;
  // Web 模式：内容承载在 iframe 内，走浏览器原生页内查找（窗口级，覆盖子 frame）
  if (!IS_ELECTRON) {
    if (!q) {
      $('findCount').textContent = '0/0';
      return;
    }
    try {
      const found = window.find(q, false, !forward, true, false, true, false);
      $('findCount').textContent = found ? '✓' : '✗';
    } catch (_) {
      $('findCount').textContent = '✗';
    }
    return;
  }
  const tab = activeTab();
  if (!tab || tab.kind !== 'page') return;
  if (!q) {
    $('findCount').textContent = '0/0';
    omni.find(tab.id, '').catch(() => {});
    return;
  }
  try {
    const r = await omni.find(tab.id, q, { forward, findNext });
    findState.matches = r.matches || 0;
    findState.active = r.activeMatch || 0;
    $('findCount').textContent = (r.matches ? r.activeMatch : 0) + '/' + (r.matches || 0);
  } catch (e) {
    $('findCount').textContent = '0/0';
  }
}

/**
 * S4-1 论文阅读视图：从本地文献库拿锚点化正文，衬线限宽排版（沿用 reader 先例）。
 * PDF 解析全在主进程，渲染层只拿到句子锚点与文本；关掉侧栏不丢状态，切回即重绘。
 */
async function openPaperView(id) {
  if (!window.omnibox || typeof omni.scholarPaperOpen !== 'function') {
    toast('当前环境不支持论文阅读');
    return;
  }
  const key = String(id || '');
  paperView = { id: key, data: null, answers: [], loading: true, error: '' };
  openDrawer('paper');
  try {
    const r = await omni.scholarPaperOpen(key);
    if (!paperView || paperView.id !== key) return;
    if (!r?.ok) {
      paperView.error = r?.message || r?.error || '论文读取失败';
    } else {
      paperView.data = r;
      // C4：问答已持久化在本地库，重开阅读视图直接回填历史
      paperView.answers = (r.qa || []).map((x) => ({
        question: x.question,
        answer: x.answer,
        citations: x.citations,
      }));
    }
    paperView.loading = false;
    renderPanel('paper');
  } catch (e) {
    if (!paperView || paperView.id !== key) return;
    paperView.loading = false;
    paperView.error = '读取失败：' + String(e?.message || e);
    renderPanel('paper');
  }
}

/** S4-2 回答渲染：每个锚点做成可点按钮，核验失败显式提醒，不把伪引用伪装成有据。 */
function renderPaperAnswer(item, answerIndex) {
  const v = item.citations || {};
  const cls = v.ok ? ' ok' : v.unanchored ? ' none' : ' bad';
  const label = v.ok
    ? '引用已核验 ' + v.valid + '/' + v.total
    : v.unanchored
      ? '未标注原文锚点'
      : '无法核验 ' + v.invalid.length + ' 处';
  const body = escapeHtml(item.answer || '').replace(
    /\[(p\d+-b\d+-s\d+)\]/g,
    (_, id) =>
      '<button type="button" class="paper-cite" data-cite="' +
      escapeHtml(id) +
      '" title="定位到原文">[' +
      escapeHtml(id) +
      ']</button>',
  );
  return (
    '<div class="paper-qa">' +
    '<div class="paper-q">问：' +
    escapeHtml(item.question || '') +
    '</div>' +
    '<div class="paper-a">' +
    body +
    '</div>' +
    '<div class="paper-verify' +
    cls +
    '">' +
    escapeHtml(label) +
    '<button type="button" class="paper-recheck" data-paper-recheck="' +
    escapeHtml(String(answerIndex ?? 0)) +
    '" title="用当前本地锚点重新核验">复核</button>' +
    '</div>' +
    '</div>'
  );
}

/** 工作台交付物缓存：抬头导航状态点也读它，故在共用抬头前声明。 */
let workbenchArtifacts = [];

/** S4 UI 共用抬头：编号刻度 + 超大轻衬线标题 + 胶囊分段导航（检索/馆藏/问答/工作台）。 */
function workbenchHead(index, title, meta, active) {
  const pending = workbenchArtifacts.some((a) => a.status === 'pending');
  const seg = (key, label) =>
    '<button type="button" class="sw-seg' +
    (key === 'workbench' && pending ? ' has-pending' : '') +
    '" data-sw="' +
    key +
    '" aria-pressed="' +
    (key === active ? 'true' : 'false') +
    '">' +
    label +
    '</button>';
  return (
    '<div class="sw-hero">' +
    '<div class="sw-index float-head">' +
    '<button type="button" class="sw-close float-close" data-sw-close title="关闭面板（Esc）" aria-label="关闭面板">×</button>' +
    '<span>' +
    index +
    ' / 04</span><i></i><em>LOCAL-FIRST SCHOLAR</em>' +
    '</div>' +
    '<h3>' +
    escapeHtml(title) +
    '</h3>' +
    '<p>' +
    meta +
    '</p>' +
    '<div class="sw-scale" aria-hidden="true"><span>01</span><span>02</span><span>03</span><span>04</span></div>' +
    '</div>' +
    '<nav class="sw-segments" aria-label="学术面板切换">' +
    seg('scholar', '检索') +
    seg('library', '馆藏') +
    seg('paper', '问答') +
    seg('workbench', '工作台') +
    '</nav>'
  );
}

/** 分段导航接线：三个面板统一切 drawer，问答未打开论文时给明确提示。 */
function bindWorkbenchNav(body) {
  body.querySelectorAll('[data-sw]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const kind = btn.dataset.sw;
      if (kind === 'paper' && !paperView?.data) return toast('先从馆藏打开一篇论文');
      openDrawer(kind);
    }),
  );
  // 关闭按钮随抬头每次重渲染重建，这里统一接线：全屏主页关主页，抽屉关抽屉
  body.querySelectorAll('[data-sw-close]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (workbenchHomeOpen && $('wbHome')?.contains(btn)) setWorkbenchHome(false);
      else closeDrawer();
    }),
  );
}

/** S5-1/3/4 学生工作台：模板化角色协作 + 综述流水线 + 交付物区 + 轨迹回查。
 *  S7 完善：操作入口补全（验收/导出/删除/核验/修正）、模板×综述联动、
 *  草稿可编辑导出入库、一页式向导与空态示例。 */
let workbenchTemplates = null;
let workbenchTrace = null;
let workbenchTemplateId = 'paper';
let workbenchReview = null; // 最近一次综述结果（草稿/CSV/结构化行，供编辑导出入库）
let workbenchReviewArtifact = ''; // 最近一次综述的 artifactId（编辑后追加版本）
let workbenchWizard = 1; // 一页式向导当前步骤 1-4

/** 工作台轻量引导条：可关闭、设备级记忆；不阻断操作，不做模态蒙层。 */
const WB_GUIDE_KEY = 'mini-browser.workbench-guide.v1';
const WB_STEP_HELP = {
  1: '选一个工作方式。论文模板会按检索/筛选/质疑/验收四步展开；其余模板用于评审、调研与对比。',
  2: '写一句研究问题就能生成；纳入词与排除词可留空，展开「精细筛选」再填。',
  3: '草稿可直接改。保存会追加新版本，原版本保留；每条结论都可点「依据」回查来源。',
  4: '通过或驳回交付物后导出 Markdown/CSV，或勾选条目存入本地文献库。删除需手输完整 ID。',
};
function wbGuideDismissed() {
  try {
    return localStorage.getItem(WB_GUIDE_KEY) === 'off';
  } catch (_) {
    return false;
  }
}
function wbDismissGuide() {
  try {
    localStorage.setItem(WB_GUIDE_KEY, 'off');
  } catch (_) {}
}

/** 工作台本地文件下载：仅用已生成的文本载荷，不读任何本地路径。 */
function wbDownloadText(text, filename, mime) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch (_) {
    return false;
  }
}

/* ---------- M5 自动化任务管理者面板 ---------- */
const managerUi = {
  goal: '',
  durationMs: 30 * 60 * 1000,
  channels: { local: true, peer: true },
  adminStyle: 'balanced',
  policy: 'cost',
  memberIds: [],
  members: [],
  styles: [],
  policies: [],
  manualTasks: [],
  summary: null,
  lastReport: null,
  rules: [],
  layers: [],
  scenes: [],
  rulesLoaded: false,
};
let managerTimer = null;

function managerDurationLabel(ms) {
  const m = Math.round(Number(ms || 0) / 60000);
  return m >= 60 ? (m / 60).toFixed(m % 60 ? 1 : 0) + ' 小时' : m + ' 分钟';
}

/** 渲染自动化任务面板；所有 omnibox 访问做 typeof / 可选链守卫，适配单测沙箱。 */
async function renderManagerPanel(body) {
  const esc = (v) => escapeHtml(String(v ?? ''));
  if (!omni?.managerStart) {
    body.innerHTML = '<div class="panel-empty">自动化任务需要桌面端内核支持。</div>';
    return;
  }
  let status = { status: 'idle', stats: {} };
  let remainingMs = 0;
  let tasks = [];
  try {
    const r = await omni.managerStatus();
    if (r?.ok) {
      status = r.state || status;
      remainingMs = Number(r.remainingMs || 0);
      tasks = r.tasks || [];
    }
  } catch (_) {
    /* 首屏未启动属正常 */
  }

  // 成员清单：两类来源（AI 连接 / 项目群嘉宾）由主进程脱敏后给到面板。
  // typeof 守卫：测试沙箱与 Web 模式只注入了部分 omnibox 方法。
  if (typeof omni?.managerMembers === 'function') {
    try {
      const mr = await omni.managerMembers();
      if (mr?.ok) {
        managerUi.members = mr.members || [];
        managerUi.styles = mr.styles || [];
        managerUi.policies = mr.policies || [];
        // 首次拉取自动全选可用成员：否则新面板一进来没有任何成员，
        // 用户填完目标点开始却被「至少勾选一个成员」挡住，体验割裂。
        if (!managerUi.memberIds.length && typeof managerUi.memberIdsInitialized === 'undefined') {
          managerUi.memberIds = managerUi.members.filter((m) => m.ready !== false).map((m) => m.id);
          managerUi.memberIdsInitialized = true;
        }
      }
    } catch (_) {
      /* 成员拉取失败保留上次的清单 */
    }
  }
  // C3：规则清单由主进程从 userData/creed/rules.json 读出；驳回后自动回写的规则也在这里显示。
  if (typeof omni?.managerCreed === 'function') {
    try {
      const cr = await omni.managerCreed({ action: 'view' });
      if (cr?.ok) {
        managerUi.rules = Array.isArray(cr.rules) ? cr.rules : [];
        if (Array.isArray(cr.layers)) managerUi.layers = cr.layers;
        if (Array.isArray(cr.scenes)) managerUi.scenes = cr.scenes;
        managerUi.rulesLoaded = true;
      }
    } catch (_) {
      /* 规则文件不存在时 view 仍返回空数组，保留上次清单 */
    }
  }
  // 旧宿主（单测沙箱 / 老版本状态）可能没有新字段，统一在这里兜底，
  // 后续只读 local*，避免渲染中途因缺字段抛错。
  const localMembers = managerUi.members || [];
  const localStyles = managerUi.styles || [];
  const localMemberIds = managerUi.memberIds || [];
  const localManualTasks = managerUi.manualTasks || [];
  const localAdminStyle = managerUi.adminStyle || 'balanced';
  const localPolicies = managerUi.policies || [];
  const localPolicy = managerUi.policy || 'cost';
  const localRules = managerUi.rules || [];
  const kindOpts = (cur) =>
    [
      ['style-guide', '风格/拦网'],
      ['aesthetic', '审美'],
    ]
      .map(
        ([id, label]) => `<option value="${id}" ${cur === id ? 'selected' : ''}>${label}</option>`,
      )
      .join('');
  const sceneOpts = (cur) =>
    (managerUi.scenes || [])
      .filter((s) => s.id !== 'general')
      .map(
        (s) =>
          `<option value="${esc(s.id)}" ${cur === s.id ? 'selected' : ''}>${esc(s.label)}</option>`,
      )
      .join('');
  const layerLabel = (id) =>
    (managerUi.layers || []).find((x) => x.id === id)?.label || (id ? String(id) : '未归类');
  const ruleRows = localRules
    .map(
      (r, i) =>
        `<div class="mgr-rule-row" data-mgr-rule="${i}">` +
        `<input type="text" data-mgr-rule-text="${i}" value="${esc(r.text || '')}" maxlength="240" title="规则文本">` +
        `<select data-mgr-rule-kind="${i}" title="规则类别">${kindOpts(r.kind)}</select>` +
        `<select data-mgr-rule-scene="${i}" title="适用场景"><option value="general" ${!r.scene || r.scene === 'general' ? 'selected' : ''}>通用</option>${sceneOpts(r.scene)}</select>` +
        `<span class="mgr-meta">${esc(layerLabel(r.layer))} · ${esc(r.source || 'human')}</span>` +
        `<button type="button" class="mgr-rule-remove" data-mgr-rule-remove="${i}" title="删除该规则">×</button></div>`,
    )
    .join('');

  const running = ['planning', 'running', 'draining'].includes(status.status);
  const durationMinutes = Math.max(
    5,
    Math.min(480, Math.round(managerUi.durationMs / 60000) || 30),
  );
  const styleOpts = localStyles.length
    ? localStyles
    : [
        { id: 'balanced', label: '均衡' },
        { id: 'rigorous', label: '严谨' },
        { id: 'brisk', label: '高效' },
      ];
  const styleHtml = styleOpts
    .map(
      (s) =>
        `<option value="${esc(s.id)}" ${localAdminStyle === s.id ? 'selected' : ''}>${esc(s.label)}</option>`,
    )
    .join('');
  const policyOpts = localPolicies.length
    ? localPolicies
    : [
        { id: 'cost', label: '省钱优先' },
        { id: 'speed', label: '效率优先' },
      ];
  const policyHtml = policyOpts
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${localPolicy === p.id ? 'selected' : ''}>${esc(p.label)}</option>`,
    )
    .join('');
  const stat = (k) => Number((status.stats || {})[k] || 0);
  const originLabel = (o) => (o === 'user' ? '用户指定' : '管理员分配');
  const taskRows = (tasks || [])
    .map(
      (t) =>
        `<div class="mgr-row"><span class="mgr-t">${esc(t.title || t.id)}</span>` +
        `<span class="mgr-meta">${esc(originLabel(t.origin))}${t.assigneeName ? ' → ' + esc(t.assigneeName) : ''} · ${esc(t.channel || 'local')} · ${esc(t.status || '')}${Number(t.attempts || 0) > 0 ? ' · 重试 ' + esc(t.attempts) : ''}</span>` +
        (t.status === 'review'
          ? `<button type="button" class="mgr-reject" data-mgr-reject="${esc(t.id)}" title="人工否决，回炉重做">驳回</button>`
          : '') +
        `</div>`,
    )
    .join('');
  const memberRows = localMembers
    .map((m) => {
      const on = localMemberIds.includes(m.id);
      const badge = m.kind === 'local' ? '本地 AI' : m.runner === 'cli' ? '桌面成员' : '项目群嘉宾';
      const detail = m.kind === 'local' ? m.model || '未设模型' : m.role || m.capability || '嘉宾';
      return (
        `<label class="mgr-member" data-mgr-member="${esc(m.id)}">` +
        `<input type="checkbox" data-mgr-member-check="${esc(m.id)}" ${on ? 'checked' : ''} ${m.ready === false ? 'disabled' : ''}>` +
        `<span class="mgr-member-name">${esc(m.name)}</span>` +
        `<span class="mgr-member-kind">${esc(badge)} · ${esc(detail)}</span>` +
        (m.removable
          ? `<button type="button" class="mgr-member-remove" data-mgr-member-remove="${esc(m.id)}" title="移除成员">×</button>`
          : '') +
        `</label>`
      );
    })
    .join('');
  const manualRows = localManualTasks
    .map(
      (t, i) =>
        `<div class="mgr-manual-row" data-mgr-manual="${i}"><span>${esc(t.title)}</span>` +
        `<span class="mgr-meta">→ ${esc(t.assigneeName || '自动分配')} · ${esc(t.channel)}</span>` +
        `<button type="button" class="mgr-manual-remove" data-mgr-manual-remove="${i}" title="删除该任务">×</button></div>`,
    )
    .join('');

  body.innerHTML =
    '<div class="mgr-panel">' +
    '<div class="panel-head"><h2>自动化任务管理者</h2><span class="panel-sub">设目标与时长，自动拆解、派单、验收、回炉，到点交付</span></div>' +
    '<div class="mgr-form">' +
    `<label class="mgr-label">任务目标<textarea id="mgrGoal" rows="3" maxlength="2000" placeholder="例如：把本地文献库按主题分组，生成综述目录">${esc(managerUi.goal)}</textarea></label>` +
    `<label class="mgr-label">管理员风格<select id="mgrStyle">${styleHtml}</select></label>` +
    `<label class="mgr-label">模型策略<select id="mgrPolicy">${policyHtml}</select></label>` +
    `<label class="mgr-label">运行时长（分钟，5–480）<input type="number" id="mgrDuration" min="5" max="480" step="1" value="${durationMinutes}"></label>` +
    '<div class="mgr-label">成员（本地 AI + 项目群嘉宾，勾选后参与任务）' +
    `<div class="mgr-members">${memberRows || '<span class="mgr-hint">没有可用成员，请先在设置添加 AI 连接，或在项目群添加嘉宾。</span>'}</div>` +
    '<div class="mgr-member-add"><input type="text" id="mgrNewMemberName" placeholder="成员名称（可选）" maxlength="40">' +
    '<input type="text" id="mgrNewMemberModel" placeholder="模型，如 deepseek-v4" maxlength="120">' +
    '<input type="text" id="mgrNewMemberEndpoint" placeholder="接口地址 https://…" maxlength="300">' +
    '<input type="password" id="mgrNewMemberKey" placeholder="API Key（可选，仅入主进程保险库）">' +
    '<button type="button" id="mgrMemberAdd">＋ 添加本地成员</button></div>' +
    '</div>' +
    '<div class="mgr-label">指定任务（可选，用户指派优先于管理员规划）' +
    `<div class="mgr-manual">${manualRows || '<span class="mgr-hint">未指定时由管理员自动拆解目标。</span>'}</div>` +
    '<div class="mgr-manual-add"><input type="text" id="mgrNewTask" placeholder="任务标题" maxlength="120">' +
    `<select id="mgrNewTaskMember"><option value="">自动分配成员</option>${localMembers.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}（${m.kind === 'local' ? '本地' : '嘉宾'}）</option>`).join('')}</select>` +
    '<button type="button" id="mgrTaskAdd">＋ 指定任务</button></div>' +
    '</div>' +
    '<div class="mgr-acts">' +
    `<button type="button" class="mgr-start" id="mgrStart" ${running || !managerUi.goal ? 'disabled' : ''}>开始任务</button>` +
    `<button type="button" class="mgr-stop" id="mgrStop" ${running ? '' : 'disabled'}>停止并收尾</button>` +
    `<button type="button" class="mgr-stop mgr-kill" id="mgrKill" ${running ? '' : 'disabled'} title="立即终止：所有在途任务标记为中断，不等待收尾">立即终止</button>` +
    '</div></div>' +
    `<div class="mgr-progress"><span>状态：<b>${esc(status.status)}</b></span>` +
    `<span>剩余：${running && status.status === 'running' ? esc(managerDurationLabel(remainingMs)) : '—'}</span>` +
    `<span>完成 ${stat('accepted')} / 驳回 ${stat('rejected')} / 派单 ${stat('dispatched')} / 规划 ${stat('planned')}</span></div>` +
    (taskRows
      ? `<div class="mgr-tasks">${taskRows}</div>`
      : '<div class="mgr-hint">开始后这里显示任务进度；驳回的任务会带理由回炉重做。</div>') +
    '<div class="mgr-label">准则与规则（驳回理由自动归类回写，这里可直接编辑）' +
    `<div class="mgr-rules">${ruleRows || '<span class="mgr-hint">还没有沉淀规则；每次驳回会自动归类回写，也可在下方手动添加。</span>'}</div>` +
    '<div class="mgr-rule-add"><input type="text" id="mgrNewRule" placeholder="规则文本，例如：交稿前必须核对引用" maxlength="240">' +
    '<select id="mgrNewRuleKind"><option value="style-guide">风格/拦网</option><option value="aesthetic">审美</option></select>' +
    `<select id="mgrNewRuleScene"><option value="general">通用</option>${sceneOpts('')}</select>` +
    '<button type="button" id="mgrRuleAdd">＋ 添加</button>' +
    '<button type="button" id="mgrRuleSave">保存规则</button>' +
    '<button type="button" id="mgrRuleDistill" title="从最近一次任务的失败与终检未过项蒸馏规则（不存正文）">蒸馏本次任务</button></div>' +
    '</div>' +
    '<div class="mgr-summary" id="mgrSummary"></div>' +
    '</div>';

  const goal = body.querySelector('#mgrGoal');
  if (goal)
    goal.addEventListener('input', (e) => {
      managerUi.goal = e.target.value || '';
      const startBtn = body.querySelector('#mgrStart');
      if (startBtn && !running) startBtn.disabled = !managerUi.goal.trim();
    });
  const dur = body.querySelector('#mgrDuration');
  if (dur)
    dur.addEventListener('change', (e) => {
      const minutes = Math.max(5, Math.min(480, Math.round(Number(e.target.value)) || 30));
      e.target.value = String(minutes);
      managerUi.durationMs = minutes * 60000;
    });
  const styleSel = body.querySelector('#mgrStyle');
  if (styleSel)
    styleSel.addEventListener('change', (e) => {
      managerUi.adminStyle = e.target.value || 'balanced';
    });
  const policySel = body.querySelector('#mgrPolicy');
  if (policySel)
    policySel.addEventListener('change', (e) => {
      managerUi.policy = e.target.value || 'cost';
    });
  body.querySelectorAll('[data-mgr-member-check]').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const id = chk.getAttribute('data-mgr-member-check');
      const on = !!e.target.checked;
      managerUi.memberIds = on
        ? [...new Set([...managerUi.memberIds, id])]
        : managerUi.memberIds.filter((x) => x !== id);
      managerUi.channels = {
        local: managerUi.members.some(
          (m) => managerUi.memberIds.includes(m.id) && m.kind === 'local',
        ),
        peer: managerUi.members.some(
          (m) => managerUi.memberIds.includes(m.id) && m.kind === 'peer',
        ),
      };
    });
  });
  body.querySelector('#mgrMemberAdd')?.addEventListener('click', async () => {
    if (typeof omni?.managerMemberAdd !== 'function')
      return toast('桌面端才支持添加本地成员');
    const model = (body.querySelector('#mgrNewMemberModel')?.value || '').trim();
    const endpoint = (body.querySelector('#mgrNewMemberEndpoint')?.value || '').trim();
    if (!model || !endpoint) return toast('请填写模型与接口地址');
    try {
      const r = await omni.managerMemberAdd({
        name: (body.querySelector('#mgrNewMemberName')?.value || '').trim(),
        model,
        endpoint,
        apiKey: (body.querySelector('#mgrNewMemberKey')?.value || '').trim(),
      });
      if (!r?.ok) return toast(r?.error || '添加失败');
      managerUi.members = r.members || managerUi.members;
      toast('本地成员已添加');
      void renderManagerPanel(body);
    } catch (e) {
      toast('添加失败：' + (e?.message || e));
    }
  });
  body.querySelectorAll('[data-mgr-member-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-mgr-member-remove');
      if (typeof omni?.managerMemberRemove !== 'function') return;
      const r = await omni.managerMemberRemove({ id });
      if (!r?.ok) return toast(r?.error || '移除失败');
      managerUi.members = r.members || managerUi.members;
      managerUi.memberIds = managerUi.memberIds.filter((x) => x !== id);
      void renderManagerPanel(body);
    });
  });
  body.querySelector('#mgrTaskAdd')?.addEventListener('click', () => {
    const title = (body.querySelector('#mgrNewTask')?.value || '').trim();
    if (!title) return toast('请填写任务标题');
    const assignee = body.querySelector('#mgrNewTaskMember')?.value || '';
    const member = managerUi.members.find((m) => m.id === assignee);
    if (managerUi.manualTasks.length >= 20) return toast('最多指定 20 个任务');
    managerUi.manualTasks.push({
      title,
      assignee,
      assigneeName: member?.name || '',
      channel: member?.kind === 'peer' ? 'peer' : 'local',
    });
    void renderManagerPanel(body);
  });
  body.querySelectorAll('[data-mgr-manual-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      managerUi.manualTasks.splice(Number(btn.getAttribute('data-mgr-manual-remove')), 1);
      void renderManagerPanel(body);
    });
  });

  body.querySelector('#mgrStart')?.addEventListener('click', async () => {
    if (!managerUi.goal.trim()) return toast('先填写任务目标');
    const channels = Object.entries(managerUi.channels)
      .filter(([, on]) => on)
      .map(([k]) => k);
    if (!channels.length) return toast('至少勾选一个成员（本地 AI 或项目群嘉宾）');
    try {
      const r = await omni.managerStart({
        goal: managerUi.goal.trim(),
        durationMs: managerUi.durationMs,
        channels,
        adminStyle: localAdminStyle,
        policy: localPolicy,
        memberIds: [...localMemberIds],
        members: localMembers.filter((m) => localMemberIds.includes(m.id)),
        manualTasks: localManualTasks.map((t) => ({ ...t })),
      });
      if (!r?.ok) return toast(r?.error || '启动失败');
      toast('自动化任务已启动');
      void renderManagerPanel(body);
    } catch (e) {
      toast('启动失败：' + (e?.message || e));
    }
  });
  body.querySelector('#mgrStop')?.addEventListener('click', async () => {
    try {
      const r = await omni.managerStop('human');
      if (r?.ok) toast('已请求停止，等在途任务收尾');
      else toast(r?.error || '停止失败');
      void renderManagerPanel(body);
    } catch (e) {
      toast('停止失败：' + (e?.message || e));
    }
  });
  body.querySelector('#mgrKill')?.addEventListener('click', async () => {
    if (!window.confirm?.('立即终止会把所有在途任务标记为中断，且不可恢复。确定继续？')) return;
    try {
      const r = await omni.managerStop('human', 'immediate');
      if (r?.ok) toast('已立即终止，在途任务标记为中断');
      else toast(r?.error || '终止失败');
      void renderManagerPanel(body);
    } catch (e) {
      toast('终止失败：' + (e?.message || e));
    }
  });
  body.querySelectorAll('[data-mgr-reject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const taskId = btn.getAttribute('data-mgr-reject');
      const reason = window.prompt ? window.prompt('驳回理由（会交给执行者修正）：', '') : '';
      if (reason === null) return;
      try {
        const r = await omni.managerApprove({
          taskId,
          verdict: 'reject',
          reason: reason || '人工否决',
          by: 'user',
        });
        if (r?.ok) toast('已驳回回炉');
        else toast(r?.error || '驳回失败');
        void renderManagerPanel(body);
      } catch (e) {
        toast('驳回失败：' + (e?.message || e));
      }
    });
  });
  // C3 规则编辑：输入即时写回 managerUi，只在增/删/保存后重渲染，避免打字时失焦。
  body.querySelectorAll('[data-mgr-rule-text]').forEach((input) => {
    input.addEventListener('input', (e) => {
      const i = Number(input.getAttribute('data-mgr-rule-text'));
      if (managerUi.rules[i]) managerUi.rules[i].text = e.target.value || '';
    });
  });
  body.querySelectorAll('[data-mgr-rule-kind]').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const i = Number(sel.getAttribute('data-mgr-rule-kind'));
      if (managerUi.rules[i]) managerUi.rules[i].kind = e.target.value || 'style-guide';
    });
  });
  body.querySelectorAll('[data-mgr-rule-scene]').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const i = Number(sel.getAttribute('data-mgr-rule-scene'));
      if (managerUi.rules[i]) managerUi.rules[i].scene = e.target.value || 'general';
    });
  });
  body.querySelectorAll('[data-mgr-rule-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      managerUi.rules.splice(Number(btn.getAttribute('data-mgr-rule-remove')), 1);
      void renderManagerPanel(body);
    });
  });
  body.querySelector('#mgrRuleAdd')?.addEventListener('click', () => {
    const input = body.querySelector('#mgrNewRule');
    const text = (input?.value || '').trim();
    if (!text) {
      toast('先填写规则文本');
      return;
    }
    managerUi.rules.push({
      id: '',
      kind: body.querySelector('#mgrNewRuleKind')?.value || 'style-guide',
      scene: body.querySelector('#mgrNewRuleScene')?.value || 'general',
      text,
      source: 'human',
    });
    void renderManagerPanel(body);
  });
  body.querySelector('#mgrRuleSave')?.addEventListener('click', async () => {
    if (typeof omni?.managerCreed !== 'function') {
      toast('当前环境不支持规则保存');
      return;
    }
    const rules = (managerUi.rules || []).filter((r) => String(r?.text || '').trim());
    try {
      const r = await omni.managerCreed({ action: 'save', rules });
      if (r?.ok) {
        managerUi.rules = r.rules || [];
        toast('规则已保存，下次任务自动生效');
        void renderManagerPanel(body);
      } else toast(r?.error || '规则保存失败');
    } catch (e) {
      toast('规则保存失败：' + (e?.message || e));
    }
  });
  body.querySelector('#mgrRuleDistill')?.addEventListener('click', async () => {
    if (typeof omni?.managerDistill !== 'function') {
      toast('当前环境不支持经验蒸馏');
      return;
    }
    try {
      const r = await omni.managerDistill({});
      if (!r?.ok) {
        toast(r?.error || '蒸馏失败');
        return;
      }
      if (r.skipped) {
        toast(r.reason || '本次没有可蒸馏的内容');
        return;
      }
      managerUi.rules = r.rules || [];
      toast(`已蒸馏 ${(r.distilled || []).length} 条规则，下次任务自动生效`);
      void renderManagerPanel(body);
    } catch (e) {
      toast('蒸馏失败：' + (e?.message || e));
    }
  });
  void renderManagerSummary(body);

  if (managerTimer) clearInterval(managerTimer);
  if (running)
    managerTimer = setInterval(() => {
      // 兼容两处宿主：独立 manager 抽屉（panelKind==='manager'）与项目群「自动化任务」标签（rtActiveTab==='automation'）。
      // rtActiveTab 在未注入的沙箱里不存在，用 typeof 守卫避免 ReferenceError。
      const inDrawer = panelKind === 'manager';
      const inGroupTab = typeof rtActiveTab !== 'undefined' && rtActiveTab === 'automation';
      if (inDrawer || inGroupTab) void renderManagerPanel(body);
    }, 3000);
}

async function renderManagerSummary(body) {
  const box = body.querySelector('#mgrSummary');
  // 沙箱注入 escapeHtml 作参数，真实页面是全局；typeof 守卫兼容两处。
  const esc = (v) =>
    typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? '');
  if (!box) return;
  if (typeof omni?.managerSummary !== 'function') return;
  try {
    const r = await omni.managerSummary();
    const s = r?.summary;
    if (!s) {
      box.innerHTML = '';
      return;
    }
    const stats = s.stats || {};
    const delivery = s.delivery || {};
    const pending = !!delivery.status && delivery.status !== 'ready';
    const deliveryLabel = pending
      ? '终检待确认（' + ((delivery.failed || []).join('、') || '未过') + '）'
      : delivery.status === 'ready'
        ? '终检可交付'
        : '';
    const failedItems = (delivery.items || [])
      .filter((x) => !x.ok)
      .map((x) => `<li>${esc(x.label)}：${esc(x.reason)}</li>`)
      .join('');
    box.innerHTML =
      '<div class="mgr-summary-card"><b>最近一次总结</b>' +
      `<div class="mgr-meta">${esc(s.goal || '')} · 用时 ${managerDurationLabel(s.elapsedMs)} · ${esc(s.endReason || '')}</div>` +
      `<div class="mgr-meta">完成 ${Number(stats.accepted || 0)} / 驳回 ${Number(stats.rejected || 0)} / 超时 ${Number(stats.timedOut || 0)} / 中断 ${Number(stats.interrupted || 0)}</div>` +
      (deliveryLabel ? `<div class="mgr-meta">${esc(deliveryLabel)}</div>` : '') +
      (failedItems ? `<ul class="mgr-meta">${failedItems}</ul>` : '') +
      '<button type="button" id="mgrOpenReport">打开报告目录</button></div>';
    box.querySelector('#mgrOpenReport')?.addEventListener('click', async () => {
      const rr = await omni.managerOpenReport();
      if (!rr?.ok) toast(rr?.error || '打不开报告目录');
    });
  } catch (_) {
    /* 无总结属正常 */
  }
}

async function renderWorkbenchPanel(body, opts = {}) {
  const esc = (v) => escapeHtml(String(v ?? ''));
  if (!omni?.wbTemplates) {
    body.innerHTML = '<div class="panel-empty">学生工作台需要桌面端内核支持。</div>';
    return;
  }
  if (!workbenchTemplates) {
    try {
      const r = await omni.wbTemplates();
      workbenchTemplates = r?.templates || [];
    } catch (e) {
      workbenchTemplates = [];
      toast('模板读取失败：' + String(e?.message || e));
    }
  }
  try {
    const r = await omni.wbArtifactList({});
    workbenchArtifacts = r?.items || [];
  } catch (e) {
    workbenchArtifacts = [];
  }
  // 隐私状态贴在首屏，不让用户到设置页才知道「零外发」是什么意思
  let scholarOn = false;
  try {
    if (omni?.scholarStatus) {
      const s = await omni.scholarStatus();
      scholarOn = !!s?.enabled;
    }
  } catch (_) {
    scholarOn = false;
  }
  const activeTpl = opts.templateId || workbenchTemplateId;
  workbenchTemplateId = activeTpl;
  const tplCards = workbenchTemplates
    .map(
      (t) =>
        '<div class="sw-card wb-tpl" data-wb-tpl="' +
        esc(t.id) +
        '" role="button" tabindex="0" aria-pressed="' +
        (activeTpl === t.id ? 'true' : 'false') +
        '"><span class="sw-card-no">' +
        esc(String(t.roleCount).padStart(2, '0')) +
        '</span><span class="sw-card-main"><span class="sw-title">' +
        esc(t.name) +
        '</span><span class="sw-meta">' +
        esc(t.description) +
        '</span></span><span class="sw-tools"><button type="button" data-wb-tpl-detail="' +
        esc(t.id) +
        '" title="展开角色草稿">角色</button></span></div>',
    )
    .join('');
  const statusLabel = (s) => (s === 'accepted' ? '已通过' : s === 'rejected' ? '已驳回' : '待验收');
  const artifactRows = workbenchArtifacts
    .map(
      (a) =>
        '<article class="sw-card wb-artifact"><span class="sw-card-no">' +
        esc(a.kind) +
        '</span><span class="sw-card-main"><span class="sw-title">' +
        esc(a.title) +
        '</span><span class="sw-meta">' +
        '<span class="wb-badge wb-badge-' +
        esc(a.status || 'pending') +
        '">' +
        statusLabel(a.status) +
        '</span> · ' +
        esc(String(a.version)) +
        ' 版 · ' +
        esc(a.id) +
        '</span></span><span class="sw-tools"><button type="button" data-wb-artifact="' +
        esc(a.id) +
        '" title="预览内容">预览</button><button type="button" data-wb-export="' +
        esc(a.id) +
        '" title="导出到本地文件">导出</button><details class="wb-more"><summary title="更多操作">更多</summary><span class="wb-more-menu">' +
        '<button type="button" data-wb-trace="' +
        esc(a.id) +
        '" title="查看每条结论的依据">依据</button><button type="button" data-wb-versions="' +
        esc(a.id) +
        '" title="查看历史版本、对比与回滚">版本</button><button type="button" data-wb-meta="' +
        esc(a.id) +
        '" title="查看交付物元信息">元信息</button><button type="button" data-wb-accept="' +
        esc(a.id) +
        '" title="验收通过">通过</button><button type="button" data-wb-reject="' +
        esc(a.id) +
        '" title="驳回">驳回</button><button type="button" data-wb-remove="' +
        esc(a.id) +
        '" title="删除（需确认 ID）">删除</button></span></details></span></article>',
    )
    .join('');
  const step = (n, label) =>
    '<button type="button" class="wb-step' +
    (workbenchWizard === n ? ' is-on' : '') +
    (workbenchWizard > n ? ' is-done' : '') +
    '" data-wb-step="' +
    n +
    '" title="跳到第 ' +
    n +
    ' 步"><b>' +
    (workbenchWizard > n ? '✓' : n) +
    '</b>' +
    label +
    '</button>';
  const firstTime = !workbenchReview && workbenchArtifacts.length === 0;
  const structuredRows = workbenchReview?.structured?.rows || [];
  const excludedList = workbenchReview?.collected?.excludedList || [];
  const criteria = workbenchReview?.collected?.criteria || { include: [], exclude: [] };
  const criteriaText = (list) => (Array.isArray(list) && list.length ? list.join('、') : '未设置');
  // C2：提取表逐行可编辑；保存时由主进程同一 toCsv 生成 CSV，避免两套转义规则
  const extractHtml = structuredRows.length
    ? '<div class="wb-extract"><table><thead><tr><th>#</th><th>标题</th><th>样本量</th><th>方法</th><th>数据集</th><th>结论</th></tr></thead><tbody>' +
      structuredRows
        .map(
          (row, i) =>
            '<tr><td>' +
            (i + 1) +
            '</td><td class="wb-extract-title" title="' +
            esc(row.title) +
            '">' +
            esc(row.title || '未命名') +
            '</td>' +
            ['sample', 'method', 'dataset', 'conclusion']
              .map(
                (field) =>
                  '<td><input data-wb-row="' +
                  i +
                  '" data-wb-field="' +
                  field +
                  '" value="' +
                  esc(row[field] || '') +
                  '" maxlength="' +
                  (field === 'conclusion' ? 400 : 200) +
                  '" /></td>',
              )
              .join('') +
            '</tr>',
        )
        .join('') +
      '</tbody></table></div>' +
      '<div class="wb-actions"><button type="button" class="ag-btn" id="wbExtractSave">保存提取表为新版本</button></div>'
    : '';
  const excludedHtml = workbenchReview
    ? '<div class="sw-section"><details class="wb-excluded"><summary>排除清单（' +
      excludedList.length +
      ' 篇，含原因）</summary>' +
      '<p class="muted">纳入标准：' +
      esc(criteriaText(criteria.include)) +
      ' · 排除标准：' +
      esc(criteriaText(criteria.exclude)) +
      '</p>' +
      (excludedList.length
        ? '<ul>' +
          excludedList
            .map(
              (x) =>
                '<li><b>' +
                esc(x.title || x.identifier || '未命名') +
                '</b><span>' +
                esc(x.source || '') +
                (x.year ? ' · ' + x.year : '') +
                ' · ' +
                esc(x.reason) +
                '</span></li>',
            )
            .join('') +
          '</ul>'
        : '<p class="muted">本次没有条目被排除。</p>') +
      '</details></div>'
    : '';
  const draftHtml = workbenchReview
    ? '<div class="sw-section"><span class="sw-label">第 3 步 · 检查并修改草稿</span>' +
      '<textarea id="wbDraft" class="sw-command wb-draft" rows="12" spellcheck="false">' +
      esc(workbenchReview.review?.text || '') +
      '</textarea>' +
      extractHtml +
      '<div class="wb-actions">' +
      '<button type="button" class="ag-btn" id="wbDraftSave">保存新版本</button>' +
      '<button type="button" class="ag-btn" id="wbDraftExport">导出 Markdown</button>' +
      '<button type="button" class="ag-btn" id="wbCsvExport">导出 CSV</button>' +
      '<button type="button" class="ag-btn" id="wbBatchImport">批量入库</button>' +
      '</div><p class="muted">入库只写本地文献库；重复标识符自动去重，逐条可核。</p></div>' +
      excludedHtml
    : '';
  body.innerHTML =
    '<div data-workbench>' +
    workbenchHead('04', '学生工作台', '四步完成一次文献综述，结果只留本机', 'workbench') +
    '<div class="wb-privacy' +
    (scholarOn ? ' is-on' : '') +
    '" id="wbPrivacy">' +
    '<span class="wb-privacy-dot"></span><span class="wb-privacy-text">' +
    (scholarOn ? '联网检索已开启 · 仅白名单域名' : '本地模式 · 零外发') +
    '</span>' +
    '<button type="button" id="wbPrivacyToggle">' +
    (scholarOn ? '查看范围' : '一键开启') +
    '</button></div>' +
    '<div class="wb-steps" aria-label="工作台流程">' +
    step(1, '选模板') +
    step(2, '填问题') +
    step(3, '生成编辑') +
    step(4, '验收入库') +
    '</div>' +
    '<details class="wb-help"><summary>每一步做什么？</summary>' +
    Object.entries(WB_STEP_HELP)
      .map(([n, text]) => '<div><b>' + n + '</b><span>' + esc(text) + '</span></div>')
      .join('') +
    '</details>' +
    /* P1 骨架去重：guide 与 hint 语义重复，合并为互斥的一条——
       guide 未关闭时把「填入示例」收进 guide，不再渲染第二条 hint；
       guide 关闭后仍首次使用时才退回 hint，保证示例入口不丢。 */
    (!wbGuideDismissed()
      ? '<div class="sw-note wb-guide" id="wbGuide">' +
        '<b>30 秒上手</b><span>选模板 → 写问题 → 生成综述 → 验收导出。全程只在本机处理。</span>' +
        (firstTime ? '<button type="button" class="ag-btn" id="wbExample">填入示例</button>' : '') +
        '<button type="button" id="wbGuideClose" title="不再显示">知道了</button></div>'
      : firstTime
        ? '<div class="sw-note wb-hint">第一次用？先选模板、填研究问题，再生成综述；所有结果都留在本地。' +
          '<button type="button" class="ag-btn" id="wbExample">填入示例</button></div>'
        : '') +
    '<div class="sw-section"><span class="sw-label">第 1 步 · 选一个工作方式</span>' +
    '<div class="sw-stack">' +
    (tplCards || '<div class="muted">暂无模板</div>') +
    '</div></div>' +
    '<div class="sw-section wb-two-col"><div class="wb-col-main"><span class="sw-label">第 2 步 · 写下研究问题</span>' +
    '<div class="wb-review-form">' +
    '<input id="wbQuestion" class="sw-command" type="text" placeholder="一句话即可，例如：大模型的检索增强生成有哪些评测方法？" maxlength="500" value="' +
    esc(workbenchDraft.question) +
    '" />' +
    '<details class="wb-filters"><summary>精细筛选（可选，可留空）</summary>' +
    '<input id="wbInclude" class="sw-command" type="text" placeholder="纳入词，逗号分隔" maxlength="200" value="' +
    esc(workbenchDraft.include) +
    '" />' +
    '<input id="wbExclude" class="sw-command" type="text" placeholder="排除词，逗号分隔" maxlength="200" value="' +
    esc(workbenchDraft.exclude) +
    '" />' +
    '</details>' +
    '<button type="button" class="ag-btn primary" id="wbRunReview">生成综述</button>' +
    '</div></div>' +
    '<details class="wb-explain"><summary>点下去会发生什么</summary>' +
    '<span>1 · 按所选模板分工检索与筛选</span>' +
    '<span>2 · 生成可编辑草稿与逐条引用</span>' +
    '<span>3 · 验收后导出或存入本地文献库</span></details></div>' +
    draftHtml +
    '<div class="sw-section"><span class="sw-label">第 4 步 · 验收与导出</span>' +
    '<div class="wb-actions"><button type="button" class="ag-btn" id="wbArtifactNew">新建交付物</button></div>' +
    '<div class="sw-stack">' +
    (artifactRows ||
      '<div class="muted wb-empty"><span>尚无交付物，先运行一次综述或手动新建。</span></div>') +
    '</div></div>' +
    '<div class="sw-section"><span class="sw-label">全局轨迹 · 跨全部交付物</span>' +
    '<div class="wb-actions"><button type="button" class="ag-btn" id="wbTraceAll">查看全部轨迹</button></div>' +
    '<div id="wbTraceAllBody"></div></div>' +
    '<div class="sw-section" id="wbTraceHost" hidden><span class="sw-label">每条结论的依据（可展开）</span>' +
    '<div class="wb-actions"><button type="button" class="ag-btn" id="wbTraceVerify">核验轨迹</button></div>' +
    '<div id="wbTraceBody"></div></div>' +
    '</div>';
  bindWorkbenchNav(body);
  body.querySelector('#wbGuideClose')?.addEventListener('click', () => {
    wbDismissGuide();
    body.querySelector('#wbGuide')?.remove();
  });
  body.querySelectorAll('[data-wb-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const n = Number(btn.dataset.wbStep);
      if (!Number.isFinite(n) || n === workbenchWizard) return;
      workbenchWizard = n;
      void renderWorkbenchPanel(body);
    }),
  );
  body.querySelector('#wbPrivacyToggle')?.addEventListener('click', () => {
    if (scholarOn) {
      toast('联网检索仅向白名单域名发送查询词或 DOI；正文、Cookie、令牌一律不外发。');
      return;
    }
    void (async () => {
      try {
        const r = await omni.scholarEnable(true);
        if (!r?.ok) return toast('开启失败：' + String(r?.error || '请到设置页查看'));
        toast('已开启联网检索（仅白名单域名）；随时可在设置页关回零外发。');
        await renderWorkbenchPanel(body);
      } catch (e) {
        toast('开启失败：' + String(e?.message || e));
      }
    })();
  });
  body.querySelectorAll('[data-wb-tpl]').forEach((card) => {
    const choose = () => {
      workbenchTemplateId = card.dataset.wbTpl;
      workbenchWizard = 2;
      void renderWorkbenchPanel(body);
    };
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-wb-tpl-detail]')) return;
      choose();
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose();
      }
    });
  });
  body.querySelectorAll('[data-wb-tpl-detail]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      void applyWorkbenchTemplate(btn.dataset.wbTplDetail, body);
    }),
  );
  body.querySelector('#wbExample')?.addEventListener('click', () => {
    const q = body.querySelector('#wbQuestion');
    const inc = body.querySelector('#wbInclude');
    if (q) q.value = '大语言模型检索增强生成的最新进展';
    if (inc) inc.value = 'RAG,检索增强';
    workbenchWizard = 2;
    toast('已填入示例，点「生成综述」即可运行（学术增强关闭时不会外发）');
  });
  const run = body.querySelector('#wbRunReview');
  if (run)
    run.addEventListener('click', async () => {
      const q = body.querySelector('#wbQuestion')?.value?.trim();
      if (!q) return toast('请先填写研究问题');
      const split = (id) =>
        String(body.querySelector(id)?.value || '')
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean);
      run.disabled = true;
      run.textContent = '生成中…';
      try {
        const r = await omni.wbReviewRun({
          question: q,
          include: split('#wbInclude'),
          exclude: split('#wbExclude'),
          limit: 30,
          by: '用户',
          templateId: workbenchTemplateId,
        });
        if (!r?.ok) {
          toast('综述生成失败：' + String(r?.error || '未知原因'));
          return;
        }
        workbenchReview = r;
        workbenchReviewArtifact = r.artifactId || '';
        workbenchWizard = 3;
        const gaps = (r.structured?.rows || []).filter(
          (row) => !row.sample || !row.method || !row.anchor,
        ).length;
        toast(
          '综述已生成：' +
            (r.collected?.items || 0) +
            ' 篇纳入 · ' +
            (r.review?.citations?.length || 0) +
            ' 处引用 · ' +
            gaps +
            ' 项缺口待核。已跳到草稿，可直接修改或导出。',
        );
        await renderWorkbenchPanel(body);
        body.querySelector('#wbDraft')?.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        toast('综述生成失败：' + String(e?.message || e));
      } finally {
        run.disabled = false;
        run.textContent = '生成综述';
      }
    });
  body.querySelectorAll('[data-wb-artifact]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const r = await omni.wbArtifactPreview(btn.dataset.wbArtifact, 4000);
        if (!r?.ok) return toast('预览失败：' + String(r?.error || ''));
        openModal({
          title: r.title || '交付物预览',
          content: '<pre class="wb-preview">' + escapeHtml(r.content || '') + '</pre>',
          width: '720px',
        });
      } catch (e) {
        toast('预览失败：' + String(e?.message || e));
      }
    }),
  );
  body.querySelectorAll('[data-wb-meta]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const m = await omni.wbArtifactGet(btn.dataset.wbMeta);
        if (!m) return toast('读不到交付物元信息');
        const lines = [
          '标题：' + m.title,
          '类型：' + m.kind,
          '状态：' + statusLabel(m.status),
          '版本数：' + (m.versionCount || 0),
          '来源：' + (m.sourceLabel || '未署名'),
          '创建：' + (m.createdAt || ''),
          '更新：' + (m.updatedAt || ''),
          'ID：' + m.id,
        ];
        openModal({
          title: '交付物元信息',
          okText: '关闭',
          content: '<pre class="wb-preview">' + escapeHtml(lines.join('\n')) + '</pre>',
        });
      } catch (e) {
        toast('读取失败：' + String(e?.message || e));
      }
    }),
  );
  body.querySelector('#wbArtifactNew')?.addEventListener('click', () => {
    openModal({
      title: '新建交付物',
      okText: '创建',
      bodyHTML:
        '<label style="display:block;margin-bottom:8px;font-size:12px">标题<input name="title" maxlength="120" style="' +
        p1InputStyle +
        '"></label>' +
        '<label style="display:block;margin-bottom:8px;font-size:12px">类型<select name="kind" style="' +
        p1InputStyle +
        '">' +
        ['report', 'note', 'text', 'csv', 'json']
          .map((k) => '<option value="' + k + '">' + k + '</option>')
          .join('') +
        '</select></label>' +
        '<label style="display:block;font-size:12px">内容（可选，稍后可在版本里补）<textarea name="content" rows="5" style="' +
        p1InputStyle +
        ';resize:vertical"></textarea></label>',
      onSubmit: (v) => {
        if (!v.title || !v.title.trim()) {
          toast('请填写标题');
          return false;
        }
        omni.wbArtifactAdd({
            title: v.title.trim(),
            kind: v.kind,
            content: v.content || '（手动创建的空白交付物）',
            by: '手动新建',
            source: '工作台第 4 步',
          })
          .then((r) => {
            toast(r && r.ok ? '已创建交付物' : '创建失败：' + ((r && r.error) || '未知'));
            if (r && r.ok) void renderWorkbenchPanel(body);
          })
          .catch(() => toast('创建失败'));
      },
    });
  });
  body.querySelectorAll('[data-wb-trace]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        const r = await omni.wbTraceQuery(btn.dataset.wbTrace, 30);
        workbenchTrace = r;
        const host = body.querySelector('#wbTraceHost');
        const target = body.querySelector('#wbTraceBody');
        if (!host || !target) return;
        host.hidden = false;
        const rows = (arr, label) =>
          (arr || [])
            .map(
              (e) =>
                '<div class="sw-note"><b>' +
                esc(label) +
                '</b> · ' +
                esc(e.actor) +
                ' · 依据：' +
                esc(e.basis || '无') +
                '<button type="button" class="row-x" data-wb-fix="' +
                esc(e.edgeId) +
                '" title="人工修正关联">修正</button></div>',
            )
            .join('');
        target.innerHTML =
          rows(r?.claims, '结论') +
          rows(r?.evidence, '依据') +
          rows(r?.challenges, '质疑') +
          rows(r?.acceptances, '验收') +
          (r?.total ? '' : '<div class="muted">尚无轨迹记录</div>');
      } catch (e) {
        toast('轨迹回查失败：' + String(e?.message || e));
      }
    }),
  );

  // C6：版本历史——列表只取元信息，查看/对比时按需取某一版全文
  const showVersionDiff = async (id, version, preview) => {
    const [cur, prev] = await Promise.all([
      omni.wbArtifactVersion(id, version),
      omni.wbArtifactVersion(id, version - 1),
    ]);
    if (!cur?.ok || !prev?.ok) return toast('对比读取失败');
    const prevLines = String(prev.content || '').split('\n');
    const curLines = String(cur.content || '').split('\n');
    const prevSet = new Set(prevLines);
    const curSet = new Set(curLines);
    const added = curLines.filter((line) => !prevSet.has(line));
    const removed = prevLines.filter((line) => !curSet.has(line));
    if (preview)
      preview.textContent =
        'v' +
        (version - 1) +
        ' → v' +
        version +
        '（按行集合比较，非逐行 diff）\n\n新增 ' +
        added.length +
        ' 行：\n' +
        added.slice(0, 100).join('\n') +
        '\n\n删除 ' +
        removed.length +
        ' 行：\n' +
        removed.slice(0, 100).join('\n');
  };
  const showArtifactVersions = async (id) => {
    try {
      const r = await omni.wbArtifactVersions(id);
      if (!r?.ok) return toast('版本读取失败：' + String(r?.error || ''));
      const list = r.versions || [];
      openModal({
        title: '版本历史 · ' + (r.title || id),
        bodyHTML:
          '<p class="muted">共 ' +
          list.length +
          ' 个版本。回滚会追加新版本，不删除历史；验收后的交付物不可再改。</p>' +
          '<div class="wb-ver-list">' +
          list
            .map(
              (v) =>
                '<div class="wb-ver-row"><b>v' +
                v.version +
                '</b><span>' +
                new Date(v.at).toLocaleString() +
                ' · ' +
                esc(v.by) +
                ' · ' +
                esc(v.source || '') +
                ' · ' +
                v.length +
                ' 字</span><span class="wb-ver-acts">' +
                '<button type="button" data-ver-view="' +
                v.version +
                '">查看</button>' +
                (v.version > 1
                  ? '<button type="button" data-ver-diff="' + v.version + '">对比上一版</button>'
                  : '') +
                '<button type="button" data-ver-rollback="' +
                v.version +
                '">回滚到此版</button></span></div>',
            )
            .join('') +
          '</div><pre class="wb-preview" id="wbVerPreview"></pre>',
        okText: '关闭',
        onOpen: (card) => {
          const preview = card.querySelector('#wbVerPreview');
          const load = async (version) => {
            const res = await omni.wbArtifactVersion(id, version);
            if (!res?.ok) return toast('读取失败：' + String(res?.error || ''));
            if (preview) preview.textContent = res.content || '';
          };
          card
            .querySelectorAll('[data-ver-view]')
            .forEach((btn) =>
              btn.addEventListener('click', () => void load(Number(btn.dataset.verView))),
            );
          card
            .querySelectorAll('[data-ver-diff]')
            .forEach((btn) =>
              btn.addEventListener(
                'click',
                () => void showVersionDiff(id, Number(btn.dataset.verDiff), preview),
              ),
            );
          card.querySelectorAll('[data-ver-rollback]').forEach((btn) =>
            btn.addEventListener('click', () => {
              const version = Number(btn.dataset.verRollback);
              void (async () => {
                try {
                  const res = await omni.wbArtifactVersion(id, version);
                  if (!res?.ok) return toast('读取失败：' + String(res?.error || ''));
                  const attach = await omni.wbArtifactAttach(id, {
                    content: res.content,
                    by: '用户',
                    source: '回滚到 v' + version,
                  });
                  if (!attach?.ok) return toast('回滚失败：' + String(attach?.error || ''));
                  toast('已回滚为 v' + version + '（作为新版本 v' + attach.version + ' 保存）');
                  closeModal();
                  await renderWorkbenchPanel(body);
                } catch (e) {
                  toast('回滚失败：' + String(e?.message || e));
                }
              })();
            }),
          );
        },
      });
    } catch (e) {
      toast('版本读取失败：' + String(e?.message || e));
    }
  };
  body
    .querySelectorAll('[data-wb-versions]')
    .forEach((btn) =>
      btn.addEventListener('click', () => void showArtifactVersions(btn.dataset.wbVersions)),
    );

  // 草稿编辑：保存即追加新版本（原版本保留，验收后不可再改）
  body.querySelector('#wbDraftSave')?.addEventListener('click', () => {
    const id = workbenchReviewArtifact;
    if (!id) return toast('没有可保存的综述交付物');
    const content = String(body.querySelector('#wbDraft')?.value || '');
    void (async () => {
      try {
        const r = await omni.wbArtifactAttach(id, {
          content,
          by: '用户',
          source: '工作台草稿编辑',
        });
        if (!r?.ok) return toast('保存失败：' + String(r?.error || ''));
        toast('已保存为新版本 v' + r.version);
        await renderWorkbenchPanel(body);
      } catch (e) {
        toast('保存失败：' + String(e?.message || e));
      }
    })();
  });
  // C2：提取表逐行编辑 → 生成 CSV 新版本；已验收交付物由后端拒绝追加
  body.querySelector('#wbExtractSave')?.addEventListener('click', () => {
    const rows = (workbenchReview?.structured?.rows || []).map((r) => ({ ...r }));
    body.querySelectorAll('[data-wb-row]').forEach((input) => {
      const i = Number(input.dataset.wbRow);
      if (!rows[i]) return;
      rows[i][input.dataset.wbField] = String(input.value || '').slice(0, 400);
    });
    const csvId = workbenchReview?.csvArtifactId;
    if (!csvId) return toast('本次综述没有 CSV 交付物，无法保存');
    void (async () => {
      try {
        const csvRes = await omni.wbReviewCsv(rows);
        if (!csvRes?.ok) return toast('生成 CSV 失败');
        const r = await omni.wbArtifactAttach(csvId, {
          content: csvRes.csv,
          by: '用户',
          source: '工作台提取表编辑',
        });
        if (!r?.ok) return toast('保存失败：' + String(r?.error || ''));
        workbenchReview.structured.rows = rows;
        workbenchReview.csv = csvRes.csv;
        toast('提取表已保存为新版本 v' + r.version);
        await renderWorkbenchPanel(body);
      } catch (e) {
        toast('保存失败：' + String(e?.message || e));
      }
    })();
  });
  // 导出：从交付区读回最新内容，浏览器内下载，不经过文件系统写权限
  const exportArtifact = async (id) => {
    if (!id) return toast('没有可导出的交付物');
    try {
      const r = await omni.wbArtifactExport(id);
      if (!r?.ok) return toast('导出失败：' + String(r?.error || ''));
      if (!wbDownloadText(r.content || '', r.fileName || 'artifact.md', r.mime)) {
        toast('导出失败：浏览器不支持文件下载');
        return;
      }
      workbenchWizard = 4;
      toast('已导出 ' + r.fileName);
    } catch (e) {
      toast('导出失败：' + String(e?.message || e));
    }
  };
  body.querySelector('#wbDraftExport')?.addEventListener('click', () => {
    void exportArtifact(workbenchReviewArtifact);
  });
  body.querySelector('#wbCsvExport')?.addEventListener('click', () => {
    void exportArtifact(workbenchReview?.csvArtifactId || '');
  });
  body
    .querySelectorAll('[data-wb-export]')
    .forEach((btn) =>
      btn.addEventListener('click', () => void exportArtifact(btn.dataset.wbExport)),
    );

  // 批量入库：结构化行 → 本地 libraryAdd；先展示清单让用户显式确认，逐条可核
  body.querySelector('#wbBatchImport')?.addEventListener('click', () => {
    const rows = workbenchReview?.structured?.rows || [];
    if (!rows.length) return toast('没有可入库的条目');
    const list = rows
      .map(
        (r, i) =>
          '<label><input type="checkbox" name="row' +
          i +
          '" checked /> ' +
          esc('[' + (i + 1) + '] ' + (r.title || '未命名') + ' · ' + (r.identifier || '无标识符')) +
          '</label>',
      )
      .join('');
    openModal({
      title: '批量入库（仅写本地文献库）',
      bodyHTML:
        '<p class="muted">勾选要入库的条目。重复标识符会自动去重，不覆盖已有笔记与标签。</p>' +
        '<div class="wb-import-list">' +
        list +
        '</div>',
      okText: '确认入库',
      onSubmit: (values) => {
        const picked = rows.filter((_, i) => values['row' + i] === 'on');
        if (!picked.length) {
          toast('未勾选任何条目');
          return false;
        }
        void (async () => {
          let added = 0;
          let duplicated = 0;
          let failed = 0;
          for (const r of picked) {
            try {
              const kind = /^(doi|arxiv|pmid|pmcid)$/i.test(r.identifierKind || '')
                ? r.identifierKind.toLowerCase()
                : 'doi';
              const card = {
                identifier: { kind, value: String(r.identifier || '') },
                title: String(r.title || ''),
                authors: String(r.authors || '')
                  .split(/;\s*/)
                  .map((x) => x.trim())
                  .filter(Boolean),
                year: r.year || null,
                venue: String(r.venue || ''),
                source: String(r.source || '综述流水线'),
              };
              const res = await omni.libraryAdd(card, ['综述入库']);
              if (!res?.ok) failed += 1;
              else if (res.duplicate) duplicated += 1;
              else added += 1;
            } catch (_) {
              failed += 1;
            }
          }
          workbenchWizard = 4;
          toast(
            '入库完成：新增 ' +
              added +
              ' · 重复 ' +
              duplicated +
              (failed ? ' · 失败 ' + failed : ''),
          );
        })();
      },
    });
  });

  // 验收 / 驳回：验收员动作，仅改状态；已验收的交付物由后端拒绝再追加版本
  const reviewAction = (id, action) => {
    openModal({
      title: action === 'accept' ? '验收交付物' : '驳回交付物',
      bodyHTML:
        '<label>验收人<input name="by" maxlength="40" value="用户" /></label>' +
        '<label>说明<textarea name="note" maxlength="500" rows="3" placeholder="验收依据或驳回原因"></textarea></label>',
      okText: action === 'accept' ? '确认通过' : '确认驳回',
      onSubmit: (values) => {
        void (async () => {
          try {
            const r = await omni.wbArtifactReview(id, action, {
              by: String(values.by || '用户').trim() || '用户',
              note: String(values.note || ''),
            });
            if (!r?.ok) return toast('验收失败：' + String(r?.error || ''));
            workbenchWizard = 4;
            toast(action === 'accept' ? '已验收通过' : '已驳回');
            await renderWorkbenchPanel(body);
          } catch (e) {
            toast('验收失败：' + String(e?.message || e));
          }
        })();
      },
    });
  };
  body
    .querySelectorAll('[data-wb-accept]')
    .forEach((btn) =>
      btn.addEventListener('click', () => reviewAction(btn.dataset.wbAccept, 'accept')),
    );
  body
    .querySelectorAll('[data-wb-reject]')
    .forEach((btn) =>
      btn.addEventListener('click', () => reviewAction(btn.dataset.wbReject, 'reject')),
    );

  // 删除：严格确认闸——必须手动输入完整 artifactId，错一个字符都不删
  body.querySelectorAll('[data-wb-remove]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = btn.dataset.wbRemove;
      openModal({
        title: '删除交付物（不可撤销）',
        bodyHTML:
          '<p class="muted">请输入完整交付物 ID 确认删除：<code>' +
          esc(id) +
          '</code></p><label>确认 ID<input name="confirmId" maxlength="80" autocomplete="off" /></label>',
        okText: '确认删除',
        onSubmit: (values) => {
          if (String(values.confirmId || '') !== id) {
            toast('确认 ID 不一致，已取消删除');
            return false;
          }
          void (async () => {
            try {
              const r = await omni.wbArtifactRemove(id, id);
              if (!r?.ok) return toast('删除失败：' + String(r?.error || ''));
              if (workbenchReviewArtifact === id) {
                workbenchReviewArtifact = '';
                workbenchReview = null;
              }
              toast('已删除交付物');
              await renderWorkbenchPanel(body);
            } catch (e) {
              toast('删除失败：' + String(e?.message || e));
            }
          })();
        },
      });
    }),
  );

  body.querySelector('#wbTraceVerify')?.addEventListener('click', () => {
    void (async () => {
      try {
        const r = await omni.wbTraceVerify();
        if (!r) return toast('轨迹核验失败');
        toast(
          r.ok
            ? '轨迹核验通过：' + r.edgeCount + ' 条边均有归因与依据'
            : '轨迹核验发现 ' + r.dirty.length + ' 条脏边',
        );
      } catch (e) {
        toast('轨迹核验失败：' + String(e?.message || e));
      }
    })();
  });
  body.querySelector('#wbTraceAll')?.addEventListener('click', () => {
    void (async () => {
      try {
        const r = await omni.wbTraceList();
        const host = body.querySelector('#wbTraceAllBody');
        if (!r?.ok || !host) return toast('全部轨迹读取失败');
        const edges = Array.isArray(r.edges) ? r.edges : [];
        const corrections = Array.isArray(r.corrections) ? r.corrections : [];
        if (!edges.length && !corrections.length) {
          host.innerHTML = '<div class="muted">尚无轨迹记录</div>';
          return;
        }
        host.innerHTML =
          '<div class="muted">共 ' +
          edges.length +
          ' 条边 · ' +
          corrections.length +
          ' 条修正</div>' +
          '<div class="sw-stack">' +
          edges
            .slice(0, 30)
            .map(
              (e) =>
                '<div class="sw-note">' +
                escapeHtml(String(e.from || e.source || '')) +
                ' → ' +
                escapeHtml(String(e.to || e.target || '')) +
                (e.basis ? ' · 依据 ' + escapeHtml(String(e.basis)) : '') +
                '</div>',
            )
            .join('') +
          corrections
            .slice(0, 10)
            .map(
              (c) =>
                '<div class="sw-note">修正 ' +
                escapeHtml(String(c.edgeId || '')) +
                ' · ' +
                escapeHtml(String(c.actor || '用户')) +
                '</div>',
            )
            .join('') +
          '</div>';
      } catch (e) {
        toast('全部轨迹读取失败：' + String(e?.message || e));
      }
    })();
  });
  // P3 三态互通：输入即写回模块草稿，切到抽屉/全屏后重渲染能原样回填
  [
    ['#wbQuestion', 'question'],
    ['#wbInclude', 'include'],
    ['#wbExclude', 'exclude'],
  ].forEach(([sel, key]) => {
    body.querySelector(sel)?.addEventListener('input', (e) => {
      workbenchDraft[key] = String(e.target.value || '');
    });
  });

  body.querySelectorAll('[data-wb-fix]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const edgeId = btn.dataset.wbFix;
      openModal({
        title: '人工修正轨迹关联',
        bodyHTML:
          '<p class="muted">只修正关系指向与依据归因，不改写原文；修正前后都会留痕。</p>' +
          '<label>依据锚点<input name="basis" maxlength="200" placeholder="如 p1-b2-s3" /></label>' +
          '<label>修正人<input name="actor" maxlength="40" value="用户" /></label>' +
          '<label>修正理由<input name="reason" maxlength="300" /></label>',
        okText: '确认修正',
        onSubmit: (values) => {
          void (async () => {
            try {
              const r = await omni.wbTraceCorrect(edgeId, {
                basis: String(values.basis || '').trim(),
                actor: String(values.actor || '用户').trim() || '用户',
                reason: String(values.reason || ''),
              });
              if (!r?.ok) return toast('修正失败：' + String(r?.error || ''));
              toast('已修正并留痕');
            } catch (e) {
              toast('修正失败：' + String(e?.message || e));
            }
          })();
        },
      });
    }),
  );
}

async function applyWorkbenchTemplate(id, body) {
  const api = omni;
  try {
    const detail = await api.wbTemplate(id);
    if (!detail?.ok) return toast('模板读取失败：' + String(detail?.error || ''));
    const r = await api.wbTemplateApply({ id });
    if (!r?.ok) return toast('模板应用失败：' + String(r?.error || ''));
    openModal({
      title: '已展开「' + (detail.template?.name || id) + '」',
      content:
        '<p class="muted">已生成 ' +
        r.participants.length +
        ' 个角色与 ' +
        r.tasks.length +
        ' 项任务草稿。可到「工作项目群」添加成员并派活。</p>' +
        '<pre class="wb-preview">' +
        escapeHtml(r.participants.map((p) => p.role + '：' + p.hint).join('\n')) +
        '</pre>',
      width: '680px',
    });
  } catch (e) {
    toast('模板应用失败：' + String(e?.message || e));
  }
}

function renderPaperPanel(body) {
  const view = paperView;
  if (!view) {
    body.innerHTML =
      '<div data-workbench>' +
      workbenchHead('03', '论文阅读', '本地抽取 · 不联网', 'paper') +
      '<div class="panel-empty">还没有打开论文。</div>' +
      '</div>';
    bindWorkbenchNav(body);
    return;
  }
  if (view.loading) {
    body.innerHTML =
      '<div data-workbench>' +
      workbenchHead('03', '论文阅读', '本地抽取 · 不联网', 'paper') +
      '<div class="panel-empty">正在解析本地 PDF…</div>' +
      '</div>';
    bindWorkbenchNav(body);
    return;
  }
  if (view.error || !view.data) {
    body.innerHTML =
      '<div data-workbench>' +
      workbenchHead('03', '论文阅读', '本地抽取 · 不联网', 'paper') +
      '<div class="panel-empty">' +
      escapeHtml(view.error || '读取失败') +
      '</div>' +
      '<p><button class="btn ghost" type="button" id="paperBack">返回文献库</button></p>' +
      '</div>';
    bindWorkbenchNav(body);
    $('paperBack')?.addEventListener('click', () => openDrawer('library'));
    return;
  }
  const d = view.data;
  const stats = d.stats || {};
  const prose = (d.pages || [])
    .map(
      (p) =>
        '<section class="paper-page" data-page="' +
        Number(p.page) +
        '"><h4>第 ' +
        Number(p.page) +
        ' 页</h4>' +
        (p.blocks || [])
          .map(
            (b) =>
              '<p class="paper-para" data-block="' +
              escapeHtml(b.id) +
              '">' +
              escapeHtml(b.text) +
              '<span class="paper-anchor">[' +
              escapeHtml(b.id) +
              ']</span><button type="button" class="paper-note" data-paper-note="' +
              escapeHtml(b.id) +
              '" title="记一条锚点笔记">记</button></p>',
          )
          .join('') +
        '</section>',
    )
    .join('');
  body.innerHTML =
    '<div data-workbench>' +
    workbenchHead(
      '03',
      d.title || '论文阅读',
      '本地抽取 · ' +
        Number(stats.pages || 0) +
        ' 页 · ' +
        Number(stats.anchors || 0) +
        ' 个句级锚点' +
        (stats.truncated ? ' · 已截断' : '') +
        ' · 不联网',
      'paper',
    ) +
    '<div class="sw-actions">' +
    '<button class="btn ghost" type="button" id="paperBack">返回文献库</button>' +
    '<button class="btn ghost" type="button" id="paperCopy">复制引用</button>' +
    '<button class="btn ghost" type="button" id="paperReindex" title="PDF 已替换时重抽文本与锚点">重抽正文</button>' +
    '</div>' +
    '<div class="paper-find-row">' +
    '<input id="paperFind" type="search" placeholder="页内搜索正文…" aria-label="页内搜索" />' +
    '<span id="paperFindCount" class="muted">0</span>' +
    '<button class="btn ghost" type="button" id="paperFindPrev" title="上一个命中">↑</button>' +
    '<button class="btn ghost" type="button" id="paperFindNext" title="下一个命中">↓</button>' +
    '</div>' +
    '<section class="sw-section">' +
    '<span class="sw-label">页边批注 · 答案须带原文锚点</span>' +
    '<div class="wb-actions"><button type="button" class="ag-btn" id="paperExportQA">导出问答与笔记</button></div>' +
    '<div class="sw-command">' +
    '<form id="paperAskForm" class="scholar-filter">' +
    '<input name="q" placeholder="就这篇论文提问…" maxlength="500">' +
    '<button class="btn ghost" type="submit">问</button>' +
    '</form>' +
    '</div>' +
    '<div id="paperAnswers">' +
    (view.answers || []).map(renderPaperAnswer).join('') +
    '</div>' +
    '</section>' +
    ((view.data?.notes || []).length
      ? '<section class="sw-section"><span class="sw-label">我的锚点笔记</span><div class="sw-stack">' +
        (view.data.notes || [])
          .map(
            (n) =>
              '<div class="sw-note">' +
              (n.anchor
                ? '<button type="button" class="sw-anchor" data-paper-jump="' +
                  escapeHtml(n.anchor) +
                  '" title="跳到原文">' +
                  escapeHtml(n.anchor) +
                  '</button>'
                : '') +
              escapeHtml(n.text) +
              '</div>',
          )
          .join('') +
        '</div></section>'
      : '') +
    '<section class="sw-section">' +
    '<span class="sw-label">正文 · 锚点可点定位</span>' +
    '<article class="paper-prose">' +
    prose +
    '</article>' +
    '</section>' +
    '</div>';

  bindWorkbenchNav(body);
  $('paperBack')?.addEventListener('click', () => openDrawer('library'));
  $('paperExportQA')?.addEventListener('click', () => {
    const answers = view.answers || [];
    const notes = view.data?.notes || [] || [];
    if (!answers.length && !notes.length) return toast('还没有问答或笔记可导出');
    const lines = [
      '# ' + (view.data?.title || '论文阅读') + ' · 问答与笔记',
      '',
      '> 本机生成 · 答案锚点均指向本地 PDF 抽取文本，未外发。',
      '',
    ];
    answers.forEach((a, i) => {
      lines.push('## 问 ' + (i + 1) + '：' + (a.question || ''));
      lines.push('');
      lines.push(a.answer || '');
      const v = a.citations || {};
      if (v.ok) lines.push('', '（引用已核验 ' + v.valid + '/' + v.total + '）');
      lines.push('');
    });
    if (notes.length) {
      lines.push('## 我的锚点笔记', '');
      notes.forEach((n) => {
        lines.push('- ' + (n.anchor ? '[' + n.anchor + '] ' : '') + (n.text || ''));
      });
    }
    const safe = String(view.data?.title || '论文')
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 60);
    wbDownloadText(lines.join('\n'), safe + '-问答笔记.md', 'text/markdown');
    toast('已导出问答与笔记');
  });
  $('paperCopy')?.addEventListener('click', () => {
    const text = (view.answers || []).map((a) => a.answer || '').join('\n\n');
    if (!text) return toast('还没有可复制的回答');
    const task = navigator.clipboard?.writeText?.(text);
    if (task && typeof task.then === 'function')
      void task.then(
        () => toast('已复制回答'),
        () => toast('复制失败'),
      );
    else toast('当前环境不支持剪贴板');
  });
  $('paperReindex')?.addEventListener('click', () => {
    void (async () => {
      try {
        const r = await omni.scholarPaperInvalidate(view.id);
        if (!r?.ok) return toast('重抽失败：' + String(r?.error || '未知'));
        await openPaperView(view.id);
        toast('正文与锚点已重抽');
      } catch (e) {
        toast('重抽失败：' + String(e?.message || e));
      }
    })();
  });
  const jumpToAnchor = (anchor) => {
    const el = body.querySelector('[data-block="' + String(anchor).split('-s')[0] + '"]');
    if (!el) return toast('锚点不在当前视图');
    body.querySelectorAll('.sw-cited').forEach((n) => n.classList.remove('sw-cited'));
    el.classList.add('sw-cited');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  body.querySelectorAll('[data-cite]').forEach((btn) =>
    btn.addEventListener('click', () => {
      markPageStatus('cited'); // V2b：学术引用登记 → 当前页标 cited
      jumpToAnchor(btn.dataset.cite);
    }),
  );
  body
    .querySelectorAll('[data-paper-jump]')
    .forEach((btn) => btn.addEventListener('click', () => jumpToAnchor(btn.dataset.paperJump)));
  // C4：页内搜索纯前端匹配 data-block，命中高亮并可上下跳
  const findBox = $('paperFind');
  let findHits = [];
  let findIndex = 0;
  const runFind = (delta) => {
    const needle = String(findBox?.value || '')
      .trim()
      .toLowerCase();
    const blocks = Array.from(body.querySelectorAll('.paper-para'));
    if (!needle) {
      findHits = [];
      blocks.forEach((el) => el.classList.remove('paper-hit', 'paper-hit-current'));
      if ($('paperFindCount')) $('paperFindCount').textContent = '0';
      return;
    }
    const before = findHits.length;
    findHits = blocks.filter((el) => el.textContent.toLowerCase().includes(needle));
    blocks.forEach((el) => el.classList.remove('paper-hit', 'paper-hit-current'));
    findHits.forEach((el) => el.classList.add('paper-hit'));
    if (before !== findHits.length) findIndex = 0;
    else if (findHits.length) findIndex = (findIndex + delta + findHits.length) % findHits.length;
    if (findHits.length) {
      findIndex = Math.max(0, Math.min(findIndex, findHits.length - 1));
      findHits[findIndex].classList.add('paper-hit-current');
      findHits[findIndex].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if ($('paperFindCount'))
      $('paperFindCount').textContent = findHits.length
        ? String(findIndex + 1) + '/' + findHits.length
        : '0';
  };
  findBox?.addEventListener('input', () => {
    findIndex = 0;
    runFind(0);
  });
  $('paperFindPrev')?.addEventListener('click', () => runFind(-1));
  $('paperFindNext')?.addEventListener('click', () => runFind(1));
  body.querySelectorAll('[data-paper-recheck]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const answer = view.answers?.[Number(btn.dataset.paperRecheck)]?.answer;
      if (!answer) return;
      void (async () => {
        try {
          const r = await omni.scholarPaperCiteCheck(view.id, answer);
          if (!r?.ok) return toast('复核失败：' + String(r?.error || '未知'));
          const verdict = r.verdict || {};
          toast(
            verdict.ok
              ? '复核通过：' + verdict.valid + '/' + verdict.total + ' 处锚点有效'
              : verdict.unanchored
                ? '复核：回答未标注原文锚点'
                : '复核发现 ' + (verdict.invalid?.length || 0) + ' 处问题',
          );
        } catch (e) {
          toast('复核失败：' + String(e?.message || e));
        }
      })();
    }),
  );
  body
    .querySelectorAll('[data-paper-note]')
    .forEach((btn) =>
      btn.addEventListener('click', () => promptPaperNote(view.id, btn.dataset.paperNote)),
    );
  $('paperAskForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const q = String(form.querySelector('[name=q]')?.value || '').trim();
    if (!q) return;
    form.querySelector('[name=q]').value = '';
    void (async () => {
      const host = $('paperAnswers');
      if (host)
        host.insertAdjacentHTML(
          'beforeend',
          '<div class="paper-q muted">问：' + escapeHtml(q) + ' …</div>',
        );
      try {
        const r = await omni.scholarPaperAsk(
          view.id,
          q,
          (view.answers || []).slice(-3).flatMap((a) => [
            { role: 'user', content: a.question },
            { role: 'assistant', content: a.answer },
          ]),
        );
        if (!r?.ok) {
          toast('问答失败：' + String(r?.error || '未知错误'));
          renderPanel('paper');
          return;
        }
        view.answers.push({ question: q, answer: r.answer, citations: r.citations });
        renderPanel('paper');
      } catch (err) {
        toast('问答失败：' + String(err?.message || err));
        renderPanel('paper');
      }
    })();
  });
}

function openDrawer(kind) {
  // 互斥：抽屉要盖在内容区之上，先退出全屏主页避免两种全屏叠层
  if (workbenchHomeOpen) setWorkbenchHome(false);
  // P3：记住落地形态，伴随「带入综述」据此决定回抽屉还是全屏主页
  if (kind === 'workbench') setWorkbenchMode('drawer');
  panelKind = kind;
  $('drawer').hidden = false;
  $('backdrop').hidden = false;
  renderPanel(kind);
  applyContentViewLayout();
}

function closeDrawer() {
  $('drawer').hidden = true;
  $('backdrop').hidden = true;
  panelKind = null;
  applyContentViewLayout();
}

function setTheme(theme) {
  state.settings.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = state.settings.theme;
  // 单层 chrome：系统 caption buttons 的底色/符号色跟随「深浅 + 配色」
  syncChromeTheme();
  /* 开关的视觉状态完全由 data-theme 驱动，这里只同步无障碍语义 */
  const label = state.settings.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题';
  for (const el of [$('btnTheme'), $('lbTheme')]) {
    if (!el) continue;
    el.title = label;
    el.setAttribute('aria-label', label);
    el.setAttribute('aria-pressed', String(state.settings.theme === 'dark'));
  }
  saveState();
}

/** 标题栏 caption 按钮跟随「深浅 + 配色」：直接取当前 CSS 变量，避免两处色值各写一遍而漂移 */
function syncChromeTheme() {
  if (!IS_ELECTRON || !window.omnibox || !omni.setChromeTheme) return;
  const cs = getComputedStyle(document.documentElement);
  omni.setChromeTheme(
    state.settings.theme,
    cs.getPropertyValue('--chrome').trim(),
    cs.getPropertyValue('--text').trim(),
  );
}

/** L10 自绘窗口控制：三键点击走 window:control IPC；关闭键危险色三态纯 CSS。
    原生 caption overlay 已关；这里只发命令，不碰主进程 before-quit 清理链路。 */
let _winCtlWired = false;
function syncWinMaxIcon() {
  const btn = $('winMax');
  if (!btn || !IS_ELECTRON || !omni?.windowState) return;
  omni.windowState()
    .then((r) => {
      btn.classList.toggle('is-max', !!(r && r.ok && r.maximized));
      btn.title = btn.classList.contains('is-max') ? '还原' : '最大化';
      btn.setAttribute('aria-label', btn.title);
    })
    .catch(() => {});
}
function wireWindowControls() {
  if (_winCtlWired) return;
  if (!IS_ELECTRON || !omni?.windowControl) return;
  const bind = (id, action) => {
    const btn = $(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      omni.windowControl(action).catch(() => {});
      if (action === 'maximize') setTimeout(syncWinMaxIcon, 120);
    });
  };
  bind('winMin', 'minimize');
  bind('winMax', 'maximize');
  bind('winClose', 'close');
  _winCtlWired = true;
  syncWinMaxIcon();
  window.addEventListener('resize', syncWinMaxIcon);
}

/** 切换配色主题：先加载对应 CSS/DOM，再落 html[data-skin]。 */
let skinSwitchSeq = 0;
function applySkin(skin, opts = {}) {
  const id = SKINS[skin] ? skin : 'default';
  const previous = state.settings.skin;
  state.settings.skin = id;
  const root = document.documentElement;
  updateSkinLabels();
  if (opts.save !== false) saveState();
  const sequence = ++skinSwitchSeq;
  if (id === 'default') {
    root.removeAttribute('data-skin');
    syncChromeTheme();
    return Promise.resolve(true);
  }
  return MB_SKINS.ensureAndMount(id)
    .then(() => {
      if (sequence !== skinSwitchSeq) return false;
      root.dataset.skin = id;
      for (const pane of document.querySelectorAll('.an6-page, .u10-page')) pane.scrollTop = 0;
      syncChromeTheme();
      return true;
    })
    .catch((error) => {
      if (sequence !== skinSwitchSeq) return false;
      state.settings.skin = previous;
      if (previous === 'default') root.removeAttribute('data-skin');
      else root.dataset.skin = previous;
      updateSkinLabels();
      syncChromeTheme();
      toast('主题加载失败，已保留原主题');
      console.warn('[skin]', error);
      return false;
    });
}

/** 起始页「配色」胶囊随设置页切换同步文案 */
function updateSkinLabels() {
  const name = SKINS[state.settings.skin].name;
  for (const id of ['lbSkin', 'auSkin']) {
    const pill = $(id);
    if (!pill) continue;
    pill.textContent = '配色 · ' + name;
    pill.title = '当前配色：' + name + '（点击切换下一套）';
  }
  for (const pill of document.querySelectorAll('[data-ts-skin]')) {
    pill.textContent = '配色 · ' + name;
    pill.title = '当前配色：' + name + '（点击切换下一套）';
  }
}

/** 垂直标签只切 UI class；原生视图按 #stage 实测矩形定位，会自动让出左侧栏 */
function applyTabLayout() {
  const vertical = state.settings.tabLayout === 'vertical';
  document.querySelector('.app')?.classList.toggle('vertical-tabs', vertical);
  if (IS_ELECTRON) applyContentViewLayout();
}

/** S2-2 学术检索侧栏：三源状态 + 去重结果；C1 增摘要、排序筛选、勾选批量入库与分页。 */
function renderScholarPanel(body) {
  const r = scholarResults;
  if (!r) {
    // 空态也必须有抬头与关闭按钮：窄窗口下抽屉铺满，backdrop 点不到，否则只能靠 Esc
    body.innerHTML =
      '<div data-workbench>' +
      workbenchHead('01', '学术检索', '三源聚合 · 本机优先', 'scholar') +
      '<div class="panel-empty">尚无学术检索结果。在地址栏输入「论文: 查询词」或「scholar: 查询词」。</div>' +
      '</div>';
    bindWorkbenchNav(body);
    return;
  }
  const esc = (v) => escapeHtml(String(v ?? ''));
  const sourcesHtml = (r.sources || [])
    .map(
      (s) =>
        '<span class="chip' +
        (s.ok ? '' : ' off') +
        '">' +
        esc(s.name) +
        ' · ' +
        (s.ok ? esc(s.count ?? 0) : '失败') +
        '</span>',
    )
    .join('');
  const visible = scholarVisibleItems();
  const rowsHtml = visible
    .map((it, index) => {
      const cardId = scholarCardId(it);
      const meta = [...(it.authors || [])].slice(0, 3).join('、');
      const abstract = String(it.abstract || '').trim();
      return (
        '<article class="sw-card">' +
        '<label class="sw-pick"' +
        (cardId ? '' : ' hidden') +
        '><input type="checkbox" data-scholar-pick="' +
        esc(cardId) +
        '"' +
        (scholarView.selected.has(cardId) ? ' checked' : '') +
        ' aria-label="选择第 ' +
        (index + 1) +
        ' 条" /></label>' +
        '<span class="sw-card-no">' +
        String(index + 1).padStart(2, '0') +
        '</span>' +
        '<div class="sw-card-main">' +
        '<span class="sw-kicker">' +
        esc(String(it.source || 'SOURCE') + (it.year ? ' · ' + it.year : '')) +
        (it.doi ? ' · ' + esc(it.doi) : '') +
        '</span>' +
        '<span class="sw-title">' +
        esc(it.title || '（无标题）') +
        '</span>' +
        '<span class="sw-meta">' +
        esc(meta + (it.venue ? ' · ' + it.venue : '') + (it.doi ? '' : ' · ' + (it.url || ''))) +
        '</span>' +
        (abstract
          ? '<span class="sw-abstract" title="' +
            esc(abstract) +
            '">' +
            esc(abstract.slice(0, 260)) +
            (abstract.length > 260 ? '…' : '') +
            '</span>'
          : '') +
        '</div>' +
        (cardId
          ? '<div class="sw-tools">' +
            '<button type="button" data-scholar-card="' +
            esc(cardId) +
            '" title="论文卡片">卡</button>' +
            '<button type="button" data-scholar-store="' +
            esc(cardId) +
            '" title="存入本地文献库">存</button>' +
            '</div>'
          : '') +
        '</article>'
      );
    })
    .join('');
  const pickedCount = scholarView.selected.size;
  const opt = (value, label) =>
    '<option value="' +
    esc(value) +
    '"' +
    (scholarView.source === value ? ' selected' : '') +
    '>' +
    esc(label) +
    '</option>';
  const sortOpt = (value, label) =>
    '<option value="' +
    value +
    '"' +
    (scholarView.sort === value ? ' selected' : '') +
    '>' +
    label +
    '</option>';
  body.innerHTML =
    '<div data-workbench>' +
    workbenchHead(
      '01',
      String(r.query || '学术检索'),
      '三源聚合 · 去重 ' +
        esc(r.dedup?.before ?? 0) +
        ' → ' +
        esc(r.dedup?.after ?? 0) +
        ' · 外发仅查询词，独立会话',
      'scholar',
    ) +
    '<div class="scholar-sources">' +
    sourcesHtml +
    '</div>' +
    '<section class="sw-section">' +
    '<span class="sw-label">检索结果 · 摘要 / 排序 / 批量入库</span>' +
    '<div class="scholar-filters">' +
    '<select id="scholarSource" aria-label="按来源筛选">' +
    '<option value="">全部来源</option>' +
    opt('OpenAlex', 'OpenAlex') +
    opt('arXiv', 'arXiv') +
    opt('PubMed', 'PubMed') +
    '</select>' +
    '<input id="scholarYear" type="number" min="1900" max="2100" placeholder="年份 ≥" value="' +
    esc(scholarView.yearFrom) +
    '" aria-label="起始年份" />' +
    '<select id="scholarSort" aria-label="排序方式">' +
    sortOpt('relevance', '相关度') +
    sortOpt('year', '年份新→旧') +
    sortOpt('citations', '引用数高→低') +
    sortOpt('title', '标题 A→Z') +
    '</select>' +
    '<span class="muted">当前 <b id="scholarCount">' +
    visible.length +
    '</b> / ' +
    (r.items || []).length +
    ' 条</span>' +
    '</div>' +
    '<div class="sw-actions">' +
    '<button class="btn ghost" type="button" id="scholarPickAll">全选当前</button>' +
    '<button class="btn ghost" type="button" id="scholarStoreSelected">存入选中（<span id="scholarPickCount">' +
    pickedCount +
    '</span>）</button>' +
    (r.page?.hasMore
      ? '<button class="btn ghost" type="button" id="scholarMore">加载更多</button>'
      : '') +
    '</div>' +
    '<div class="sw-stack">' +
    (rowsHtml ||
      '<div class="muted">' +
        ((r.items || []).length ? '当前筛选没有匹配条目' : '无结果（各来源状态见上）') +
        '</div>') +
    '</div></section></div>';
  bindWorkbenchNav(body);
  const rerender = () => renderPanel('scholar');
  const sourceSel = $('scholarSource');
  if (sourceSel)
    sourceSel.addEventListener('change', () => {
      scholarView.source = sourceSel.value;
      rerender();
    });
  const yearInput = $('scholarYear');
  if (yearInput)
    yearInput.addEventListener('change', () => {
      const n = Number(yearInput.value);
      scholarView.yearFrom = Number.isFinite(n) && n > 0 ? String(Math.floor(n)) : '';
      rerender();
    });
  const sortSel = $('scholarSort');
  if (sortSel)
    sortSel.addEventListener('change', () => {
      scholarView.sort = sortSel.value;
      rerender();
    });
  const visibleIds = visible.map(scholarCardId).filter(Boolean);
  $('scholarPickAll')?.addEventListener('click', () => {
    const allPicked = visibleIds.length && visibleIds.every((id) => scholarView.selected.has(id));
    for (const id of visibleIds) {
      if (allPicked) scholarView.selected.delete(id);
      else scholarView.selected.add(id);
    }
    rerender();
  });
  $('scholarStoreSelected')?.addEventListener('click', () => void storeSelectedScholar());
  $('scholarMore')?.addEventListener('click', () => void loadMoreScholar());
  body.querySelectorAll('[data-scholar-pick]').forEach((box) =>
    box.addEventListener('change', () => {
      const id = box.dataset.scholarPick;
      if (box.checked) scholarView.selected.add(id);
      else scholarView.selected.delete(id);
      const counter = $('scholarPickCount');
      if (counter) counter.textContent = String(scholarView.selected.size);
    }),
  );
  body.querySelectorAll('[data-scholar-card]').forEach((btn) => {
    btn.addEventListener('click', () => void openScholarCard(btn.dataset.scholarCard));
  });
  body.querySelectorAll('[data-scholar-store]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.scholarStore;
      const found = (r?.items || []).find((it) => scholarCardId(it) === id);
      if (found) void addCardToLibrary(scholarItemToCard(found, id));
      else void openScholarCard(id);
    });
  });
}

/** S3 本地文献库侧栏：筛选 / 标签 / 笔记 / PDF 归档 / 导出互操作。 */
/** S4-3 个人术语表：纯本地读写，删除走确认卡（对齐写操作确认闸纪律） */
async function refreshGlossary() {
  const host = $('glossaryList');
  if (!host || !omni?.scholarGlossaryList) return;
  try {
    const r = await omni.scholarGlossaryList();
    const items = r?.items || [];
    host.innerHTML = items.length
      ? items
          .map(
            (x) =>
              '<div class="sw-glossary-row"><b>' +
              escapeHtml(x.term) +
              '</b><span>' +
              escapeHtml(x.translation) +
              '</span><button class="row-x" type="button" data-glossary-remove="' +
              escapeHtml(x.term) +
              '" title="删除术语">×</button></div>',
          )
          .join('')
      : '<span>暂无自定义术语</span>';
    host.querySelectorAll('[data-glossary-remove]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const term = btn.dataset.glossaryRemove;
        openModal({
          title: '删除术语',
          bodyHTML: '<p>确定删除「' + escapeHtml(term) + '」？翻译时将不再优先套用它。</p>',
          okText: '确认删除',
          onSubmit: () => {
            void (async () => {
              const res = await omni.scholarGlossaryRemove(term);
              toast(res?.ok ? '已删除' : '删除失败');
              void refreshGlossary();
            })();
          },
        });
      }),
    );
  } catch (e) {
    host.textContent = '读取失败：' + String(e?.message || e);
  }
}

function renderLibraryPanel(body) {
  const esc = (v) => escapeHtml(String(v ?? ''));
  const s = libraryStats || {};
  const rows = libraryItems
    .map((p, index) => {
      const tags = (p.tags || [])
        .map(
          (t) =>
            '<span class="chip">' +
            esc(t) +
            '<button type="button" class="row-x" data-lib-untag="' +
            esc(p.id) +
            '|' +
            esc(t) +
            '" title="移除标签">×</button></span>',
        )
        .join('');
      const notes = (p.notes || [])
        .map(
          (n) =>
            '<div class="sw-note">' +
            (n.anchor
              ? '<span class="sw-anchor" title="原文锚点">' + esc(n.anchor) + '</span>'
              : '') +
            esc(n.text) +
            '<button type="button" class="row-x" data-lib-unote="' +
            esc(p.id) +
            '|' +
            esc(n.id) +
            '" title="移除笔记">×</button></div>',
        )
        .join('');
      return (
        '<article class="sw-card">' +
        '<label class="sw-pick"><input type="checkbox" data-lib-pick="' +
        esc(p.id) +
        '"' +
        (librarySelected.has(p.id) ? ' checked' : '') +
        ' aria-label="选择该文献" /></label>' +
        '<span class="sw-card-no">' +
        String(libraryFilter.offset + index + 1).padStart(2, '0') +
        '</span>' +
        '<div class="sw-card-main">' +
        '<span class="sw-kicker">' +
        esc(p.year ? String(p.year) : 'NO YEAR') +
        (p.venue ? ' · ' + esc(p.venue) : '') +
        (p.doi ? ' · ' + esc(p.doi) : '') +
        '</span>' +
        '<span class="sw-title">' +
        esc(p.title || '（无标题）') +
        '</span>' +
        '<span class="sw-meta">' +
        esc((p.authors || []).slice(0, 3).join('、') || '作者未记录') +
        '</span>' +
        (tags ? '<div class="sw-tagrow">' + tags + '</div>' : '') +
        notes +
        '</div>' +
        '<div class="sw-tools">' +
        '<button type="button" data-lib-edit="' +
        esc(p.id) +
        '" title="编辑元数据">编</button>' +
        '<button type="button" data-lib-tag="' +
        esc(p.id) +
        '" title="添加标签">签</button>' +
        '<button type="button" data-lib-note="' +
        esc(p.id) +
        '" title="添加笔记">笔</button>' +
        (p.files && p.files.length
          ? '<button type="button" data-lib-read="' + esc(p.id) + '" title="阅读并提问">读</button>'
          : '') +
        '<button type="button" data-lib-pdf="' +
        esc(p.id) +
        '" title="归档本地 PDF">档</button>' +
        '<button type="button" data-lib-remove="' +
        esc(p.id) +
        '" title="移除文献">删</button>' +
        '</div>' +
        '</article>'
      );
    })
    .join('');
  body.innerHTML =
    '<div data-workbench>' +
    workbenchHead(
      '02',
      '本地文献库',
      '共 ' +
        esc(s.papers ?? 0) +
        ' 篇 · 标签 ' +
        esc(s.tags ?? 0) +
        ' · 笔记 ' +
        esc(s.notes ?? 0) +
        ' · PDF ' +
        esc(s.files ?? 0) +
        ' · 全部留在本机',
      'library',
    ) +
    '<section class="sw-section">' +
    '<span class="sw-label">筛选 · 标题 / DOI / 标签 / 排序</span>' +
    '<div class="sw-command">' +
    '<form id="libFilterForm" class="scholar-filter">' +
    '<input name="query" placeholder="筛选标题 / DOI" value="' +
    esc(libraryFilter.query) +
    '">' +
    '<input name="tag" placeholder="按标签筛选" value="' +
    esc(libraryFilter.tag) +
    '">' +
    '<select name="sort" aria-label="排序方式">' +
    [
      ['added', '最近添加'],
      ['year_desc', '年份新→旧'],
      ['year_asc', '年份旧→新'],
      ['title', '标题 A→Z'],
      ['citations', '引用数高→低'],
    ]
      .map(
        ([v, l]) =>
          '<option value="' +
          v +
          '"' +
          (libraryFilter.sort === v ? ' selected' : '') +
          '>' +
          l +
          '</option>',
      )
      .join('') +
    '</select>' +
    '<button class="btn ghost" type="submit">筛选</button>' +
    '</form>' +
    '</div>' +
    '<div class="sw-actions">' +
    '<button class="btn ghost" type="button" id="libExportBib">导出 BibTeX</button>' +
    '<button class="btn ghost" type="button" id="libExportCsl">导出 CSL-JSON</button>' +
    '<button class="btn ghost" type="button" id="libExportApa">导出 APA</button>' +
    '<button class="btn ghost" type="button" id="libExportGbt">导出 GB/T 7714</button>' +
    '<button class="btn ghost" type="button" id="libExportSelected">导出选中（<span id="libPickCount">' +
    librarySelected.size +
    '</span>）</button>' +
    '<button class="btn ghost" type="button" id="libCopyCite">复制选中引文</button>' +
    '<button class="btn ghost" type="button" id="libBatchTag">批量标签</button>' +
    '<button class="btn ghost" type="button" id="libBatchRemove">批量删除</button>' +
    '<button class="btn ghost" type="button" id="libImportBib">导入 BibTeX</button>' +
    '<button class="btn ghost" type="button" id="libImportOpen" title="勾选已打开的学术页批量导入">导入已打开论文</button>' +
    '<button class="btn ghost" type="button" id="libDuplicates">查重合并</button>' +
    '<button class="btn ghost" type="button" id="libVerify">核验 PDF</button>' +
    '</div>' +
    '<div class="sw-actions lib-pager">' +
    '<button class="btn ghost" type="button" id="libPrev"' +
    (libraryFilter.offset <= 0 ? ' disabled' : '') +
    '>上一页</button>' +
    '<span class="muted">第 ' +
    (libraryItems.length ? libraryFilter.offset + 1 : 0) +
    '–' +
    (libraryFilter.offset + libraryItems.length) +
    ' 条 / 共 ' +
    libraryTotal +
    ' 条</span>' +
    '<button class="btn ghost" type="button" id="libNext"' +
    (libraryFilter.offset + libraryItems.length >= libraryTotal ? ' disabled' : '') +
    '>下一页</button>' +
    '</div>' +
    '</section>' +
    '<section class="sw-section">' +
    '<span class="sw-label">馆藏 · 逐篇卡片</span>' +
    '<div class="sw-stack">' +
    (rows ||
      '<div class="panel-empty">库为空。在地址栏输入标识符出卡片，点「存入本地文献库」。</div>') +
    '</div>' +
    '</section>' +
    '<section class="paper-glossary sw-glossary">' +
    '<h4>个人术语表 <small>翻译时优先套用 · 仅存本机</small></h4>' +
    '<div class="sw-command">' +
    '<form id="glossaryForm" class="scholar-filter">' +
    '<input name="term" placeholder="原文术语" maxlength="80">' +
    '<input name="translation" placeholder="我的译法" maxlength="200">' +
    '<button class="btn ghost" type="submit">添加</button>' +
    '</form>' +
    '</div>' +
    '<div id="glossaryList" class="sw-glossary-list muted">读取中…</div>' +
    '</section>' +
    '</div>';

  bindWorkbenchNav(body);
  void refreshGlossary();
  $('glossaryForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const term = String(f.querySelector('[name=term]')?.value || '').trim();
    const translation = String(f.querySelector('[name=translation]')?.value || '').trim();
    if (!term || !translation) return;
    void (async () => {
      const r = await omni.scholarGlossaryAdd(term, translation);
      toast(r?.ok ? '术语已保存' : '保存失败：' + String(r?.error || '未知错误'));
      if (r?.ok) {
        f.querySelector('[name=term]').value = '';
        f.querySelector('[name=translation]').value = '';
      }
      void refreshGlossary();
    })();
  });

  const form = $('libFilterForm');
  if (form)
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      libraryFilter.query = String(form.querySelector('[name=query]')?.value || '').slice(0, 200);
      libraryFilter.tag = String(form.querySelector('[name=tag]')?.value || '').slice(0, 48);
      libraryFilter.sort = String(form.querySelector('[name=sort]')?.value || 'added');
      libraryFilter.offset = 0;
      void refreshLibrary();
    });
  const bind = (sel, fn) => {
    const el = $(sel);
    if (el) el.addEventListener('click', fn);
  };
  bind('libExportBib', () => void exportLibrary('bibtex'));
  bind('libExportCsl', () => void exportLibrary('csl-json'));
  bind('libExportApa', () => void exportLibrary('apa'));
  bind('libExportGbt', () => void exportLibrary('gbt7714'));
  bind('libExportSelected', () => {
    const ids = Array.from(librarySelected);
    if (!ids.length) return toast('先勾选要导出的文献');
    void exportLibrary('bibtex', ids);
  });
  bind('libCopyCite', () => {
    const ids = Array.from(librarySelected);
    if (!ids.length) return toast('先勾选要复制引文的文献');
    const picked = libraryItems.filter((p) => ids.includes(p.id));
    if (!omni?.scholarFormatCitation) return toast('引文格式化不可用');
    void (async () => {
      try {
        const parts = [];
        for (const p of picked) {
          const r = await omni.scholarFormatCitation(p, 'gbt7714');
          if (r?.ok && r.text) parts.push(r.text);
        }
        if (!parts.length) return toast('没有可复制的引文');
        await navigator.clipboard.writeText(parts.join('\n\n'));
        toast('已复制 ' + parts.length + ' 条 GB/T 7714 引文到剪贴板');
      } catch (e) {
        toast('复制失败：' + String(e?.message || e));
      }
    })();
  });
  bind('libBatchRemove', () => {
    const ids = Array.from(librarySelected);
    if (!ids.length) return toast('先勾选要删除的文献');
    openModal({
      title: '批量删除文献（' + ids.length + ' 篇）',
      bodyHTML:
        '<p class="muted">将逐条从本地文献库移除，仅删库内记录，不删除已归档的 PDF 文件。</p>' +
        '<ul style="max-height:200px;overflow:auto;font-size:12.5px">' +
        libraryItems
          .filter((p) => ids.includes(p.id))
          .map((p) => '<li>' + escapeHtml(p.title || '（无标题）') + '</li>')
          .join('') +
        '</ul>',
      okText: '确认删除',
      onSubmit: () => {
        void (async () => {
          let ok = 0;
          for (const id of ids) {
            // preload 的 libraryRemove(id) 内部已按 confirmId=id 走严格确认闸
            try {
              const r = await omni.libraryRemove(id);
              if (r?.ok !== false) ok += 1;
            } catch (_) {
              /* 单条失败不影响其余 */
            }
          }
          librarySelected.clear();
          toast('已删除 ' + ok + ' 篇');
          void refreshLibrary();
        })();
      },
    });
  });
  bind('libBatchTag', () => void batchTagLibrary());
  bind('libImportBib', () => void importLibraryBib());
  bind('libImportOpen', () => void openCompanionBatchImport());
  bind('libDuplicates', () => void showLibraryDuplicates());
  bind('libVerify', () => void verifyLibraryFiles());
  bind('libPrev', () => {
    libraryFilter.offset = Math.max(0, libraryFilter.offset - libraryFilter.limit);
    void refreshLibrary();
  });
  bind('libNext', () => {
    libraryFilter.offset += libraryFilter.limit;
    void refreshLibrary();
  });
  body.querySelectorAll('[data-lib-pick]').forEach((box) =>
    box.addEventListener('change', () => {
      const id = box.dataset.libPick;
      if (box.checked) librarySelected.add(id);
      else librarySelected.delete(id);
      const counter = $('libPickCount');
      if (counter) counter.textContent = String(librarySelected.size);
    }),
  );
  body
    .querySelectorAll('[data-lib-tag]')
    .forEach((btn) =>
      btn.addEventListener('click', () => void promptLibraryTag(btn.dataset.libTag)),
    );
  body
    .querySelectorAll('[data-lib-note]')
    .forEach((btn) =>
      btn.addEventListener('click', () => void promptLibraryNote(btn.dataset.libNote)),
    );
  body.querySelectorAll('[data-lib-remove]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = btn.dataset.libRemove;
      openModal({
        title: '确认移除文献',
        bodyHTML: '<p>将删除这条文献及其标签、笔记与 PDF 记录。此操作不可撤销。</p>',
        okText: '确认移除',
        onSubmit: () => {
          void (async () => {
            try {
              const r = await omni.libraryRemove(id);
              toast(r?.ok ? '已移除' : '移除失败：' + String(r?.error || r?.code || '未知'));
              void refreshLibrary();
            } catch (e) {
              toast('移除失败：' + String(e?.message || e));
            }
          })();
        },
      });
    }),
  );
  body.querySelectorAll('[data-lib-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const paper = libraryItems.find((p) => p.id === btn.dataset.libEdit);
      if (paper) openLibraryEdit(paper);
    }),
  );
  body
    .querySelectorAll('[data-lib-read]')
    .forEach((btn) => btn.addEventListener('click', () => void openPaperView(btn.dataset.libRead)));
  body
    .querySelectorAll('[data-lib-pdf]')
    .forEach((btn) =>
      btn.addEventListener('click', () => void attachLibraryPdf(btn.dataset.libPdf)),
    );
  body.querySelectorAll('[data-lib-untag]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const [id, tag] = btn.dataset.libUntag.split('|');
      void (async () => {
        await omni.libraryTagRemove(id, tag);
        void refreshLibrary();
      })();
    }),
  );
  body.querySelectorAll('[data-lib-unote]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const [id, noteId] = btn.dataset.libUnote.split('|');
      void (async () => {
        await omni.libraryNoteRemove(id, noteId);
        void refreshLibrary();
      })();
    }),
  );
}

/** 馆藏元数据编辑：libraryUpdate 复用既有 IPC，只提交 store.update 支持的四个字段。 */
function openLibraryEdit(paper) {
  const esc = (v) => escapeHtml(String(v ?? ''));
  const body =
    '<div class="sw-command" data-workbench>' +
    '<form id="libEditForm" class="scholar-filter">' +
    '<label>标题<input name="title" maxlength="200" value="' +
    esc(paper.title) +
    '"></label>' +
    '<label>刊名/来源<input name="venue" maxlength="300" value="' +
    esc(paper.venue) +
    '"></label>' +
    '<label>年份<input name="year" type="number" value="' +
    esc(paper.year) +
    '"></label>' +
    '<label>备注<textarea name="note" maxlength="1000">' +
    esc(paper.note) +
    '</textarea></label>' +
    '<p class="muted">只改本地元数据，不发任何网络请求。</p>' +
    '</form></div>';
  openModal({
    title: '编辑文献元数据',
    bodyHTML: body,
    okText: '保存',
    onSubmit: () => {
      void (async () => {
        try {
          const form = $('libEditForm');
          if (!form) return;
          const yearRaw = String(form.querySelector('[name=year]')?.value || '').trim();
          const patch = {
            title: String(form.querySelector('[name=title]')?.value || '').trim(),
            venue: String(form.querySelector('[name=venue]')?.value || '').trim(),
            year: yearRaw ? Number(yearRaw) : null,
            note: String(form.querySelector('[name=note]')?.value || '').trim(),
          };
          if (!patch.title) return toast('标题不能为空');
          const r = await omni.libraryUpdate(paper.id, patch);
          if (!r?.ok) return toast('保存失败：' + String(r?.code || r?.error || '未知'));
          toast('元数据已保存到本机');
          void refreshLibrary();
        } catch (e) {
          toast('保存失败：' + String(e?.message || e));
        }
      })();
      return false;
    },
  });
}

async function exportLibrary(format, ids) {
  try {
    const r = await omni.libraryExport(format, ids);
    if (r?.ok) toast('已导出 ' + String(r.count ?? 0) + ' 条：' + r.path);
    else if (!r?.canceled) toast('导出失败：' + String(r?.error || r?.code || '未知'));
  } catch (e) {
    toast('导出失败：' + String(e?.message || e));
  }
}

/** C3：批量标签；逐条调用既有幂等接口，不新开写旁路。 */
function batchTagLibrary() {
  const ids = Array.from(librarySelected);
  if (!ids.length) return toast('先勾选要打标签的文献');
  openModal({
    title: '批量添加标签（' + ids.length + ' 篇）',
    bodyHTML: '<input name="tag" maxlength="48" placeholder="例如：待读" />',
    okText: '添加',
    onSubmit: (values) => {
      const tag = String(values.tag || '').trim();
      if (!tag) return false;
      void (async () => {
        let ok = 0;
        for (const id of ids) {
          try {
            await omni.libraryTagAdd(id, tag);
            ok += 1;
          } catch (_) {
            /* 单条失败不影响其余 */
          }
        }
        toast('已为 ' + ok + ' 篇添加标签：' + tag);
        void refreshLibrary();
      })();
    },
  });
}

/** C3：.bib 导入（系统对话框选文件，解析与入库全在主进程）。 */
async function importLibraryBib() {
  try {
    const r = await omni.libraryImportBib();
    if (r?.canceled) return;
    if (!r?.ok) return toast('导入失败：' + String(r?.error || '未知错误'));
    toast(
      '导入完成：新增 ' +
        (r.added || 0) +
        ' · 重复 ' +
        (r.duplicate || 0) +
        (r.failed ? ' · 失败 ' + r.failed : ''),
    );
    libraryFilter.offset = 0;
    void refreshLibrary();
  } catch (e) {
    toast('导入失败：' + String(e?.message || e));
  }
}

/** C3：查重只读展示 + 显式确认后合并；不自动删任何条目。 */
async function showLibraryDuplicates() {
  try {
    const r = await omni.libraryDuplicates();
    if (!r?.ok) return toast('查重失败：' + String(r?.error || ''));
    const groups = r.groups || [];
    if (!groups.length) return toast('没有发现重复条目');
    const rows = groups
      .map((g, gi) => {
        const items = g.items || [];
        const primary = items[0] || {};
        return (
          '<label class="lib-dup"><input type="checkbox" data-dup-group="' +
          gi +
          '" checked /> <b>' +
          escapeHtml(primary.title || '未命名') +
          '</b><span class="muted"> 保留第 1 篇，合并其余 ' +
          Math.max(0, items.length - 1) +
          ' 篇</span></label>'
        );
      })
      .join('');
    const pickedGroups = new Set(groups.map((_, gi) => gi));
    openModal({
      title: '查重合并（' + groups.length + ' 组）',
      bodyHTML:
        '<p class="muted">勾选要合并的组。标签取并集，笔记/PDF/问答记录迁到每组第一篇；合并后其余条目删除。</p><div class="lib-dup-list">' +
        rows +
        '</div>',
      okText: '确认合并',
      onOpen: (card) => {
        card.querySelectorAll('[data-dup-group]').forEach((box) =>
          box.addEventListener('change', () => {
            const gi = Number(box.dataset.dupGroup);
            if (box.checked) pickedGroups.add(gi);
            else pickedGroups.delete(gi);
          }),
        );
      },
      onSubmit: () => {
        const picked = groups.filter((_, gi) => pickedGroups.has(gi));
        if (!picked.length) {
          toast('未勾选任何组');
          return false;
        }
        void (async () => {
          let merged = 0;
          let failed = 0;
          for (const g of picked) {
            const items = g.items || [];
            const primary = items[0];
            if (!primary || items.length < 2) continue;
            try {
              const res = await omni.libraryMerge(
                primary.id,
                items.slice(1).map((x) => x.id),
              );
              if (res?.ok) merged += res.merged || 0;
              else failed += 1;
            } catch (_) {
              failed += 1;
            }
          }
          toast('合并完成：并入 ' + merged + ' 条' + (failed ? ' · 失败 ' + failed + ' 组' : ''));
          librarySelected.clear();
          void refreshLibrary();
        })();
      },
    });
  } catch (e) {
    toast('查重失败：' + String(e?.message || e));
  }
}

async function verifyLibraryFiles() {
  try {
    const r = await omni.libraryVerifyFiles();
    const bad = (r?.files || []).filter((f) => !f.ok).length;
    toast(bad ? '核验完成：' + bad + ' 个文件哈希不匹配' : '核验完成：全部一致');
  } catch (e) {
    toast('核验失败：' + String(e?.message || e));
  }
}

function promptLibraryTag(id) {
  openModal({
    title: '添加标签',
    bodyHTML: '<input name="tag" maxlength="48" placeholder="例如：机器学习">',
    okText: '添加',
    onSubmit: (values) => {
      const tag = String(values.tag || '').trim();
      if (!tag) return false;
      void (async () => {
        await omni.libraryTagAdd(id, tag);
        void refreshLibrary();
      })();
    },
  });
}

function promptLibraryNote(id) {
  openModal({
    title: '添加笔记',
    bodyHTML: '<textarea name="text" maxlength="2000" rows="5" placeholder="只存本机"></textarea>',
    okText: '保存',
    onSubmit: (values) => {
      const text = String(values.text || '').trim();
      if (!text) return false;
      void (async () => {
        await omni.libraryNoteAdd(id, text);
        void refreshLibrary();
      })();
    },
  });
}

/** C4：锚点笔记——只把锚点与文字存本地库，不读正文、不联网。 */
function promptPaperNote(id, anchor) {
  openModal({
    title: '锚点笔记',
    bodyHTML:
      '<p class="muted">锚点：' +
      escapeHtml(anchor) +
      '</p><textarea name="text" maxlength="2000" rows="5" placeholder="只存本机"></textarea>',
    okText: '保存',
    onSubmit: (values) => {
      const text = String(values.text || '').trim();
      if (!text) return false;
      void (async () => {
        try {
          const r = await omni.libraryNoteAdd(id, text, anchor);
          if (!r?.ok) return toast('保存失败：' + String(r?.error || '未知错误'));
          toast('笔记已保存');
          if (paperView && paperView.id === id && paperView.data) {
            paperView.data.notes = [
              { id: r.note?.id || '', text, anchor, at: r.note?.at || Date.now() },
              ...(paperView.data.notes || []),
            ];
            renderPanel('paper');
          }
        } catch (e) {
          toast('保存失败：' + String(e?.message || e));
        }
      })();
    },
  });
}

async function attachLibraryPdf(id) {
  try {
    const r = await omni.libraryAttachPdf(id);
    if (r?.ok) toast('已归档 PDF（sha256 记账）');
    else if (!r?.canceled) toast('归档失败：' + String(r?.error || r?.code || '未知'));
  } catch (e) {
    toast('归档失败：' + String(e?.message || e));
  }
}

/** 渲染私密收藏抽屉：未建立 / 已锁定 / 已解锁三种形态。 */
async function renderPrivatePanel(body) {
  if (!IS_ELECTRON || !window.omnibox || !omni.privateBmState) {
    body.innerHTML =
      '<div class="panel-head"><b>私密收藏</b><button class="icon-btn" id="panelClose" type="button" title="关闭">×</button></div>' +
      '<div class="empty-state"><b>仅桌面版可用</b><span>私密收藏需要主进程的加密能力。</span></div>';
    $('panelClose')?.addEventListener('click', closeDrawer);
    return;
  }
  const st = await omni.privateBmState().catch(() => null);
  privateBmLocked = st ? !!st.locked : true;
  privateBmReady = true;

  const head =
    '<div class="panel-head"><b>私密收藏</b>' +
    '<span class="sub">独立密码 · 密文存储</span>' +
    '<button class="icon-btn" id="panelClose" type="button" title="关闭">×</button></div>';

  // 未建立：引导建立
  if (!st || !st.exists) {
    body.innerHTML =
      head +
      '<div class="empty-state"><span class="em">🔒</span><b>还没有建立私密收藏</b>' +
      '<span>用一个独立密码保护网址，密文只存在本机。不进历史、不进地址栏联想。</span>' +
      '<button class="link-btn" id="privSetup" type="button">建立私密收藏</button></div>';
    $('panelClose')?.addEventListener('click', closeDrawer);
    $('privSetup')?.addEventListener('click', () =>
      openPrivateSetupModal(() => renderPanel('private')),
    );
    return;
  }

  // 已锁定：引导解锁
  if (st.locked) {
    body.innerHTML =
      head +
      '<div class="empty-state"><span class="em">🔐</span><b>私密收藏已锁定</b>' +
      '<span>已加密保存 ' +
      (st.count || 0) +
      ' 条网址。解锁后密钥只驻留内存。</span>' +
      '<button class="link-btn" id="privUnlock" type="button">解锁</button></div>';
    $('panelClose')?.addEventListener('click', closeDrawer);
    $('privUnlock')?.addEventListener('click', () =>
      openPrivateUnlockModal(() => renderPanel('private')),
    );
    return;
  }

  // 已解锁：列出明文（只在内存），支持打开（无痕）/删除/锁定/清空
  const r = await omni.privateBmList().catch(() => null);
  privateBmItems = r && Array.isArray(r.items) ? r.items : [];
  privateBmUrls.clear();
  privateBmItems.forEach((b) => privateBmUrls.add(b.url));
  const rowHtml = (item) =>
    '<div class="data-row" data-id="' +
    escapeHtml(item.id) +
    '">' +
    favChipHtml(item.title, item.url, 'dr-fav') +
    '<span class="dr-main" data-open>' +
    '<span class="dr-t">' +
    escapeHtml(item.title) +
    '</span><span class="dr-u">' +
    escapeHtml(item.url) +
    '</span></span>' +
    '<button class="row-x" type="button" title="移除">×</button></div>';
  const isEmpty = privateBmItems.length === 0;
  body.innerHTML =
    head +
    '<div class="panel-search"><span>🔍</span><input id="panelFilter" type="text" placeholder="搜索私密收藏" autocomplete="off"></div>' +
    '<div class="panel-tools"><span>打开时不写入浏览历史、不进地址栏联想</span>' +
    '<button class="link-btn" id="privLock" type="button">锁定</button>' +
    (isEmpty ? '' : '<button class="link-btn" id="clearPanel" type="button">清空</button>') +
    '</div>' +
    '<div class="row-list" id="panelList">' +
    privateBmItems.map(rowHtml).join('') +
    '</div>' +
    '<div class="empty-state" id="panelEmpty" ' +
    (isEmpty ? '' : 'hidden') +
    '><span class="em">🔒</span><b>还没有私密收藏</b>' +
    '<span>在网页上点地址栏右侧的🔒即可加入。</span></div>';

  $('panelClose')?.addEventListener('click', closeDrawer);
  $('panelFilter')?.addEventListener('input', filterPanelList);
  $('privLock')?.addEventListener('click', async () => {
    await omni.privateBmLock().catch(() => null);
    await refreshPrivateBmState();
  });
  $('clearPanel')?.addEventListener('click', () => {
    openModal({
      title: '清空私密收藏',
      okText: '确认清空',
      bodyHTML:
        '<p style="margin:0;font-size:13px;opacity:.85">将删除全部 ' +
        privateBmItems.length +
        ' 条私密收藏，此操作不可撤销。</p>',
      onSubmit: () => {
        omni.privateBmClear()
          .then(async () => {
            await refreshPrivateBmState();
            toast('私密收藏已清空');
          })
          .catch(() => toast('清空失败'));
      },
    });
  });
  body.querySelectorAll('.data-row [data-open]').forEach((el) => {
    el.addEventListener('click', () => {
      const row = el.closest('.data-row');
      const item = privateBmItems.find((b) => b.id === row?.dataset.id);
      if (item) openPrivateUrl(item.url);
    });
  });
  body.querySelectorAll('.data-row .row-x').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const row = btn.closest('.data-row');
      if (!row) return;
      void omni.privateBmRemove(row.dataset.id)
        .then(async () => {
          await refreshPrivateBmState();
        })
        .catch(() => toast('移除失败'));
    });
  });
}

/** 打开私密网址：强制无痕标签，确保不写浏览历史。 */
function openPrivateUrl(url) {
  if (!url) return;
  openUrl(url, { incognito: true, newTab: true });
}

/** 渲染抽屉：历史 / 书签 / 设置 */
function renderPanel(kind) {
  panelKind = kind;
  const body = $('panelBody');

  if (kind === 'agent') {
    renderAgentPanel(body);
    return;
  }

  if (kind === 'roundtable') {
    renderRoundtablePanel(body);
    return;
  }

  if (kind === 'desktop') {
    renderDesktopPanel(body);
    return;
  }

  if (kind === 'settings') {
    renderSettingsPanel(body);
    void renderCliBundledList();
    void renderCliSkillPacks();
    void renderCliDeps();
    void renderCliPluginList();
    void renderCliMcpList();
    void renderCliSecurity();
    return;
  }

  if (kind === 'downloads') {
    renderDownloadsPanel(body);
    return;
  }

  if (kind === 'grabber') {
    renderGrabberPanel(body);
    return;
  }

  if (kind === 'privacy') {
    renderPrivacyPanel(body);
    return;
  }

  if (kind === 'scholar') {
    renderScholarPanel(body);
    return;
  }

  if (kind === 'paper') {
    renderPaperPanel(body);
    return;
  }

  if (kind === 'library') {
    renderLibraryPanel(body);
    return;
  }

  if (kind === 'workbench') {
    renderWorkbenchPanel(body);
    return;
  }

  if (kind === 'manager') {
    void renderManagerPanel(body);
    return;
  }

  if (kind === 'private') {
    void renderPrivatePanel(body);
    return;
  }

  const isHistory = kind === 'history';
  const items = isHistory ? state.history : state.bookmarks;
  const title = isHistory ? '浏览历史' : '书签';

  const rowHtml = (item) => {
    const search = (item.title + ' ' + item.url).toLowerCase();
    return `<div class="data-row" data-url="${escapeHtml(item.url)}" data-search="${escapeHtml(search)}">
      ${favChipHtml(item.title, item.url, 'dr-fav')}
      ${isHistory ? `<button class="dr-status" type="button" data-status-cycle="${escapeHtml(item.url)}" data-status="${normalizePageStatus(item.status)}" title="${PAGE_STATUS_LABEL[normalizePageStatus(item.status)]} · 点击切换" aria-label="切换页面状态"></button>` : ''}
      <span class="dr-main" data-open>
        <span class="dr-t">${escapeHtml(item.title)}</span>
        <span class="dr-u">${escapeHtml(item.url)}</span>
      </span>
      <span class="dr-time">${formatTime(item.time)}</span>
      <button class="row-x" type="button" data-remove title="移除">×</button>
    </div>`;
  };

  /**
   * 历史按天分组：300 → 5000 条后，一条平铺的长列表没法用。
   * 「今天 / 昨天 / 更早」三组足够覆盖日常回看需求，也不必引入日期选择器。
   */
  let rowsHtml = '';
  if (isHistory) {
    const dayStart = (d) => {
      const x = new Date(d);
      x.setHours(0, 0, 0, 0);
      return x.getTime();
    };
    const today = dayStart(Date.now());
    const yesterday = today - 86400000;
    const groups = [
      { label: '今天', test: (ts) => ts >= today },
      { label: '昨天', test: (ts) => ts >= yesterday && ts < today },
      { label: '更早', test: (ts) => ts < yesterday },
    ];
    groups.forEach((g) => {
      const rows = items.filter((it) => g.test(Number(it.time) || 0));
      if (!rows.length) return;
      rowsHtml += `<div class="hist-group"><span>${g.label}</span><i>${rows.length} 条</i></div>`;
      rowsHtml += rows.map(rowHtml).join('');
    });
  } else {
    rowsHtml = items.map(rowHtml).join('');
  }
  const isEmpty = items.length === 0;

  body.innerHTML = `
    <div class="panel-head">
      <h2>${title}</h2>
      <span class="sub">${items.length} 条</span>
      <button class="icon-btn" id="panelClose" type="button" title="关闭" aria-label="关闭">×</button>
    </div>
    <div class="panel-search">
      <span>🔍</span>
      <input id="panelFilter" type="text" placeholder="${isHistory ? '搜索历史记录' : '搜索书签'}" autocomplete="off">
      ${isHistory ? `<select id="panelStatusFilter" aria-label="按状态筛选"><option value="">全部状态</option>${PAGE_STATUSES.map((s) => `<option value="${s}">${PAGE_STATUS_LABEL[s]}</option>`).join('')}</select>` : ''}
    </div>
    <div class="panel-tools">
      <span>${isHistory ? '记录仅保存在本机浏览器' : '点击任意一项即可打开'}</span>
      ${isHistory ? '' : '<button class="link-btn" id="importBookmarks" type="button">导入书签</button>'}
      <button class="link-btn" id="clearPanel" type="button">${isHistory ? '清空历史' : '清空书签'}</button>
    </div>
    <div class="row-list" id="panelList">${rowsHtml}</div>
    <div class="empty-state" id="panelEmpty" ${isEmpty ? '' : 'hidden'}>
      <span class="em">${isHistory ? '🕘' : '⭐'}</span>
      <b>${isHistory ? '还没有浏览记录' : '还没有收藏任何页面'}</b>
      <span>${isHistory ? '打开几个网页后再回来看看。' : '浏览页面时点击地址栏右侧的星标即可收藏，或用「导入书签」批量导入。'}</span>
    </div>`;

  $('panelClose').addEventListener('click', closeDrawer);

  $('panelFilter').addEventListener('input', filterPanelList);
  const statusSel = $('panelStatusFilter');
  if (statusSel) statusSel.addEventListener('change', filterPanelList);
  // V2b：点击状态点循环切换五态（archived 由此写入），就地更新 DOM 不整表重建
  body.querySelectorAll('[data-status-cycle]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const url = btn.dataset.statusCycle;
      const entry = state.history.find((h) => h.url === url);
      if (!entry) return;
      const next =
        PAGE_STATUSES[
          (PAGE_STATUSES.indexOf(normalizePageStatus(entry.status)) + 1) % PAGE_STATUSES.length
        ];
      entry.status = next;
      saveState();
      btn.dataset.status = next;
      btn.title = PAGE_STATUS_LABEL[next] + ' · 点击切换';
      filterPanelList();
    });
  });

  // 书签导入（Chrome / Edge 导出的 NETSCAPE 书签 HTML）
  const importBtn = $('importBookmarks');
  if (importBtn) importBtn.addEventListener('click', () => importBookmarksFromFile(kind));

  $('clearPanel').addEventListener('click', () => {
    if (!items.length) {
      toast('列表已经是空的');
      return;
    }
    const tip = isHistory ? '确定清空全部浏览历史？' : '确定清空全部书签？';
    if (!confirm(tip)) return;
    if (isHistory) {
      state.history = [];
      invalidateLocalSearchIndex();
      toast('已清空浏览历史');
    } else {
      state.bookmarks = [];
      invalidateLocalSearchIndex();
      toast('已清空书签');
    }
    saveState();
    renderPanel(kind);
    renderStartPage();
    syncChrome();
  });

  // 点击行打开页面
  body.querySelectorAll('.dr-main').forEach((el) => {
    el.addEventListener('click', () => {
      const row = el.closest('.data-row');
      if (row) openUrl(row.dataset.url);
    });
  });

  // 单条删除
  body.querySelectorAll('.row-x').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const row = btn.closest('.data-row');
      if (!row) return;
      if (isHistory) {
        state.history = state.history.filter((h) => h.url !== row.dataset.url);
        invalidateLocalSearchIndex();
        saveState();
        renderPanel('history');
        renderStartPage();
      } else {
        state.bookmarks = state.bookmarks.filter((b) => b.url !== row.dataset.url);
        invalidateLocalSearchIndex();
        saveState();
        renderPanel('bookmarks');
        syncChrome();
      }
    });
  });
}

/** 下载完成/失败后写入历史并持久化（按 id 去重，最多保留 100 条） */
function commitDownload(id, filename, path, url, total, dlState, note = '', diagnosis = null) {
  let reason = String(note || '').slice(0, 400);
  const bad = dlState === 'failed' || dlState === 'cancelled' || dlState === 'interrupted';
  // 整片拷贝的失败原因由 grabber-item 事件单独下发；如果这条下载历史自己没带 note
  // （will-download 的 cancelled / interrupted 分支、旧版本记录等），按文件名回溯拷贝记录，
  // 否则用户看到的就只有「失败 · 0 B 已下载」而完全不知道原因。
  if (!reason && bad) {
    const match = (state.grabberItems || []).find(
      (g) =>
        g && g.filename === filename && g.note && (g.state === 'failed' || g.state === 'cancelled'),
    );
    if (match) reason = String(match.note).slice(0, 400);
  }
  if (!reason && dlState === 'failed') {
    // 这是「没有拿到具体原因」的兜底，不能伪装成诊断结论：旧版本记录本来就
    // 没有 note，写死「多为防盗链」会让用户误以为服务器真的返回了 403。
    reason =
      '未收到任何数据（0 B）：这条记录没有保存具体失败原因（多为旧版本记录）。' +
      '请重新播放视频、等画面开始缓冲几秒后再点虚线框重试；新版本失败会直接显示具体原因';
  }
  state.downloads = state.downloads.filter((d) => d.id !== id);
  state.downloads.unshift({
    id,
    filename,
    path,
    url,
    total,
    state: dlState,
    note: reason,
    diagnosis: diagnosis || null,
    time: Date.now(),
  });
  if (state.downloads.length > DL_HISTORY_MAX) state.downloads.length = DL_HISTORY_MAX;
  saveState();
}

/** 工具栏角标：显示进行中（下载中/已暂停/已中断）的下载数量 */
function updateDownloadBadge() {
  const badge = $('downloadBadge');
  if (!badge) return;
  const active = [...liveDownloads.values()].filter(
    (r) => r.state === 'progressing' || r.state === 'paused' || r.state === 'interrupted',
  ).length;
  badge.textContent = active > 0 ? String(active) : '';
  badge.hidden = active === 0;
}

function fmtBytes(n) {
  return MB_PURE.fmtBytes(n);
}

const DL_STATE_LABEL = {
  progressing: '下载中',
  paused: '已暂停',
  interrupted: '已中断',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 高频进度事件合并到下一帧：避免一次 IPC 一次 innerHTML 全量重建面板 */
let downloadsRenderRaf = 0,
  grabberRenderRaf = 0;
function scheduleDownloadsRender() {
  if (downloadsRenderRaf) return;
  downloadsRenderRaf = requestAnimationFrame(() => {
    downloadsRenderRaf = 0;
    if (isDrawerOpen() && panelKind === 'downloads') renderDownloadsPanel($('panelBody'));
  });
}
function scheduleGrabberRender() {
  if (grabberRenderRaf) return;
  grabberRenderRaf = requestAnimationFrame(() => {
    grabberRenderRaf = 0;
    if (isDrawerOpen() && panelKind === 'grabber') renderGrabberPanel($('panelBody'));
  });
}

/** 面板打开且有进行中任务时定时重绘，让「等待响应 Ns」自己走，不依赖新事件 */
let downloadsRefreshTimer = 0;
function scheduleDownloadsRefresh() {
  clearTimeout(downloadsRefreshTimer);
  const active = [...liveDownloads.values()].some((r) => r.state === 'progressing');
  if (!active || !isDrawerOpen() || panelKind !== 'downloads') return;
  downloadsRefreshTimer = setTimeout(() => {
    if (isDrawerOpen() && panelKind === 'downloads') renderDownloadsPanel($('panelBody'));
  }, 2000);
}

/** 下载历史保留上限。100 条对「找上周下过的那个文件」明显不够，提到 1000；
 *  记录本身只有几十字节，1000 条约几十 KB，对 localStorage 无压力。 */
const DL_HISTORY_MAX = 1000;

/** 下载面板的筛选状态（跨重渲染保留；不落盘，属临时视图状态） */
const dlFilter = { q: '', state: 'all' };
const DL_FILTER_STATES = [
  { id: 'all', label: '全部' },
  { id: 'completed', label: '已完成' },
  { id: 'failed', label: '失败' },
  { id: 'active', label: '未完成' },
];

/** 按关键字 + 状态过滤一条下载记录 */
function matchDlFilter(d, isLive) {
  return MB_PURE.matchDlFilter(d, isLive, dlFilter);
}

/** 渲染下载管理器面板（进行中 + 历史） */
function renderDownloadsPanel(body) {
  const live = [...liveDownloads.values()].sort((a, b) => b.startTime - a.startTime);
  const hist = state.downloads;
  const rowHtml = (d, isLive) => {
    // 整片拷贝的总长是按已下分片平均大小估算的，用它反推百分比会来回跳；
    // 这类任务以分片进度（percent）为准，字节数只用来显示「已下载 / 约总大小」。
    const pct =
      (d.totalEstimated || d.synthetic) && typeof d.percent === 'number'
        ? Math.max(0, Math.min(100, Math.round(d.percent)))
        : d.total > 0
          ? Math.round(((d.received || 0) / d.total) * 100)
          : Math.max(0, Math.min(100, Number(d.percent) || 0));
    const st = d.state;
    const showBar = st === 'progressing' || st === 'paused' || st === 'interrupted';
    const hasTotal = Number(d.total) > 0;
    const sizeText = hasTotal
      ? `${fmtBytes(d.received || 0)} / ${d.totalEstimated ? '约 ' : ''}${fmtBytes(d.total)}`
      : (st === 'failed' || st === 'cancelled' || st === 'interrupted') && !Number(d.received)
        ? '未产生文件'
        : `${fmtBytes(d.received || 0)} 已下载`;
    const stalled =
      isLive && st === 'progressing' && d.lastProgressAt && Date.now() - d.lastProgressAt > 15000;
    const stallText = stalled
      ? ` · 等待响应 ${Math.round((Date.now() - d.lastProgressAt) / 1000)}s`
      : '';
    const noteText = (() => {
      const own = String(d.note || '');
      if (own) return `<div class="dl-note">${escapeHtml(own)}</div>`;
      // 旧版本留下的失败记录没有原因；渲染层再兜一层，避免又变成
      // 光秃秃的「失败 · 0 B 已下载」而用户无从下手。
      if (st === 'cancelled' || st === 'interrupted') {
        return `<div class="dl-note">任务已中止，未产生文件（0 B）。可重新播放视频后再试。</div>`;
      }
      if (st === 'failed') {
        // 旧记录没有 note：明确说「原因未保存」，不要再拿「多为防盗链」冒充诊断结论。
        return `<div class="dl-note">未收到任何数据（0 B）：这是旧版本留下的失败记录，未保存具体原因，不能据此判断是防盗链还是签名过期。请重新播放视频、等画面开始缓冲几秒后再点虚线框重试；新版本失败会显示具体原因。</div>`;
      }
      return '';
    })();
    // 主进程下发的结构化诊断（错误类型 / 阶段 / HTTP 状态），只在真有数据时显示。
    // 具体原因与下一步已经在 note 里，这里只补一行可扫读的标签。
    const diagText = (() => {
      const dg = d.diagnosis;
      if (!dg || typeof dg !== 'object') return '';
      const bits = [];
      if (dg.kind) bits.push('类型：' + dg.kind);
      if (dg.stage) bits.push('阶段：' + dg.stage);
      if (dg.status) bits.push('HTTP ' + dg.status);
      // 签名过期 / 防盗链 / 限流：给出与「点击时重放最新地址」一致的下一步，
      // 别让用户对着 403 反复重播重试却不知道该何时点。
      if ([401, 403, 404, 410, 429].includes(Number(dg.status))) {
        bits.push('下一步：重新播放几秒后立刻点虚线框，点击时会自动重放最新地址');
        bits.push(
          '若反复过期，可把视频完整播放一遍：播放时工具会缓存分片字节，之后不必依赖签名地址也能续传',
        );
      }
      return bits.length
        ? `<div class="dl-note dl-diag">诊断 · ${escapeHtml(bits.join(' · '))}</div>`
        : '';
    })();
    const actions = [];
    // 整片拷贝没有 DownloadItem，暂停 / 重试不适用；但「取消」现在可用（AbortController）
    if (isLive && d.synthetic && st === 'progressing') {
      actions.push(`<button class="dl-act" data-act="cancel" data-id="${d.id}">取消</button>`);
    }
    if (isLive && !d.synthetic) {
      if (st === 'progressing')
        actions.push(`<button class="dl-act" data-act="pause" data-id="${d.id}">暂停</button>`);
      if (st === 'paused' || st === 'interrupted')
        actions.push(`<button class="dl-act" data-act="resume" data-id="${d.id}">继续</button>`);
      if (st === 'progressing' || st === 'paused' || st === 'interrupted')
        actions.push(`<button class="dl-act" data-act="cancel" data-id="${d.id}">取消</button>`);
    } else if (!d.synthetic && (st === 'failed' || st === 'cancelled' || st === 'interrupted')) {
      actions.push(`<button class="dl-act" data-act="retry" data-id="${d.id}">重试</button>`);
    }
    if ((st === 'completed' || st === 'failed' || st === 'cancelled') && d.path) {
      actions.push(
        `<button class="dl-act" data-act="open" data-path="${escapeHtml(d.path)}">打开</button>`,
      );
      actions.push(
        `<button class="dl-act" data-act="reveal" data-path="${escapeHtml(d.path)}">文件夹</button>`,
      );
    }
    // 未下载完全的拷贝：提供「删除」——中止进行中任务 + 清理磁盘不完整文件 + 移除记录
    if (st !== 'completed') {
      actions.push(
        `<button class="dl-act danger" data-act="remove" data-id="${d.id}" data-path="${escapeHtml(d.path || '')}">删除</button>`,
      );
    }
    // 已完成的「历史」记录：仅清除记录（文件是成功下载，不删）
    if (!isLive && st === 'completed') {
      actions.push(
        `<button class="dl-act danger" data-act="clear" data-id="${d.id}">清除</button>`,
      );
    }
    return `
      <div class="dl-row ${st}">
        <div class="dl-top">
          <span class="dl-name" title="${escapeHtml(d.filename)}">${escapeHtml(d.filename)}</span>
          <span class="dl-state">${DL_STATE_LABEL[st] || st}</span>
        </div>
        ${showBar ? `<div class="dl-bar"><i style="width:${pct}%"></i></div>` : ''}
        <div class="dl-meta">${sizeText}${d.speed ? ' · ' + fmtBytes(d.speed) + '/s' : ''}${stallText}${d.percent != null && Number(d.total) === 0 ? ' · ' + pct + '%' : ''}</div>
        ${noteText}
        ${diagText}
        <div class="dl-actions">${actions.join('')}</div>
      </div>`;
  };

  const totalAll = live.length + hist.length;
  if (!totalAll) {
    body.innerHTML = `
      <div class="panel-head"><h2>下载</h2><button class="icon-btn" id="panelClose" type="button">×</button></div>
      <div class="empty-state"><span class="em">📥</span><b>还没有下载</b><span>点击网页里的下载链接即可在这里查看进度与管理。</span></div>`;
    $('panelClose').addEventListener('click', closeDrawer);
    return;
  }

  // 筛选只作用于渲染，不改动 state.downloads —— 避免「筛着筛着记录被吞」的错觉
  const shownLive = live.filter((d) => matchDlFilter(d, true));
  const shownHist = hist.filter((d) => matchDlFilter(d, false));
  const filtering = !!dlFilter.q.trim() || dlFilter.state !== 'all';
  const shownCount = shownLive.length + shownHist.length;

  const chips = DL_FILTER_STATES.map(
    (f) =>
      `<button class="dl-chip${dlFilter.state === f.id ? ' on' : ''}" data-filter="${f.id}" type="button">${f.label}</button>`,
  ).join('');

  let html = `<div class="panel-head"><h2>下载</h2><button class="dl-bulk" id="clearIncomplete" type="button" title="删除所有未下载完全的拷贝（取消/失败/中断的残留文件）">清除未完成</button><button class="icon-btn" id="panelClose" type="button">×</button></div>`;
  html += `<div class="dl-toolbar">
      <input class="dl-search" id="dlSearch" type="search" placeholder="搜索文件名、地址或失败原因" value="${escapeHtml(dlFilter.q)}" spellcheck="false" autocomplete="off">
      <div class="dl-chips">${chips}</div>
    </div>`;
  if (shownLive.length)
    html += `<h3 class="dl-h">进行中</h3>` + shownLive.map((d) => rowHtml(d, true)).join('');
  if (shownHist.length)
    html += `<h3 class="dl-h">历史</h3>` + shownHist.map((d) => rowHtml(d, false)).join('');
  if (!shownCount) {
    // 空态要区分「没有记录」与「筛掉了」，并给一键清除筛选，别让用户以为记录丢了
    html += `<div class="empty-state"><span class="em">🔍</span><b>没有匹配的下载</b>
      <span>当前共 ${totalAll} 条记录，${filtering ? '已被筛选条件隐藏' : '均不匹配'}。</span>
      <button class="dl-bulk" id="dlReset" type="button">清除筛选</button></div>`;
  }
  body.innerHTML = html;
  $('panelClose').addEventListener('click', closeDrawer);
  const bulk = $('clearIncomplete');
  if (bulk) bulk.addEventListener('click', () => dlAction('remove-all'));

  // 搜索：输入时只重渲染面板，不触发全量 syncStage
  const search = $('dlSearch');
  if (search) {
    search.addEventListener('input', () => {
      dlFilter.q = search.value;
      const pos = search.selectionStart;
      renderDownloadsPanel(body);
      const again = $('dlSearch');
      if (again) {
        again.focus();
        try {
          again.setSelectionRange(pos, pos);
        } catch (_) {}
      }
    });
  }
  body.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dlFilter.state = btn.dataset.filter;
      renderDownloadsPanel(body);
    });
  });
  const reset = $('dlReset');
  if (reset)
    reset.addEventListener('click', () => {
      dlFilter.q = '';
      dlFilter.state = 'all';
      renderDownloadsPanel(body);
    });

  body.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dlAction(btn.dataset.act, btn.dataset.id, btn.dataset.path),
    );
  });
  scheduleDownloadsRefresh();
}

/** 资源拷贝角标：显示进行中的拷贝条数 */
function updateGrabberBadge() {
  const badge = $('grabberBadge');
  if (!badge) return;
  const busy = state.grabberItems.filter(
    (d) =>
      d.state === 'starting' ||
      d.state === 'progressing' ||
      d.state === 'paused' ||
      d.state === 'interrupted',
  ).length;
  badge.hidden = busy === 0;
  badge.textContent = busy > 9 ? '9+' : String(busy);
}

/** 本地路径 → file:// URL（Windows 盘符路径；# 要转义，否则会被当成锚点） */
function fileUrlOf(p) {
  if (!p) return '';
  const s = String(p).replace(/\\/g, '/');
  return encodeURI(/^\//.test(s) ? 'file://' + s : 'file:///' + s).replace(/#/g, '%23');
}

/** 资源拷贝工具面板：开关 / 保存目录 / 用法 / 拷贝记录 */
function renderGrabberPanel(body) {
  const on = !!state.settings.grabberEnabled;
  const picker = grabberConfigCache.picker !== false;
  const dir = grabberConfigCache.dir || '（读取中…）';
  const items = state.grabberItems;

  const rows = items
    .map((d) => {
      const st = d.state || 'starting';
      const ok = st === 'completed';
      const bad = st === 'failed' || st === 'cancelled';
      const cls = ok ? 'ok' : bad ? 'bad' : '';
      const pct = Math.max(0, Math.min(100, Number(d.percent) || 0));
      const busy = st === 'starting' || st === 'progressing';
      const bar = busy && pct > 0 ? `<div class="gb-bar"><i style="width:${pct}%"></i></div>` : '';
      const thumb =
        ok && d.kind === 'image' && d.path
          ? // 不用内联 onerror：CSP 会拦掉它（也会静默留下破图图标）。
            // 改为标记属性 + 面板级事件委托处理（见 renderGrabberPanel 末尾的 error 捕获）。
            `<img src="${escapeHtml(fileUrlOf(d.path))}" alt="" data-gb-thumb>`
          : '';
      const acts = [];
      if (ok && d.path) {
        acts.push(
          `<button class="dl-act" data-gb-act="open" data-path="${escapeHtml(d.path)}">打开</button>`,
        );
        acts.push(
          `<button class="dl-act" data-gb-act="reveal" data-path="${escapeHtml(d.path)}">文件夹</button>`,
        );
      }
      acts.push(
        `<button class="dl-act danger" data-gb-act="clear" data-id="${escapeHtml(d.id)}">清除</button>`,
      );
      return `<div class="gb-row">
      <div class="gb-thumb">${thumb}<span>${d.kind === 'video' ? '🎬' : '🖼️'}</span></div>
      <div class="gb-main">
        <div class="gb-name" title="${escapeHtml(d.url)}">${escapeHtml(d.filename)}</div>
        <div class="gb-meta" title="${escapeHtml(d.note || '')}"><span class="gb-tag">${d.kind === 'video' ? '视频' : '图片'}</span>
          <span class="gb-state ${cls}">${GRABBER_STATE_LABEL[st] || st}</span>
          · ${escapeHtml(d.host || '本地')} · ${fmtBytes(d.size || 0)}${pct ? ' · ' + pct + '%' : ''}${d.note ? ' · ' + escapeHtml(d.note) : ''}</div>
        ${bar}
      </div>
      <div class="gb-actions">${acts.join('')}</div>
    </div>`;
    })
    .join('');

  const activeUrl = IS_ELECTRON && activeTab() ? activeTab().url || '' : '';
  const savedMedia = state.settings.grabberLastMedia || '';
  const savedPage = state.settings.grabberLastPage || '';

  body.innerHTML = `
    <div class="panel-head"><h2>资源拷贝</h2><button class="icon-btn" id="panelClose" type="button" title="关闭">×</button></div>
    <div class="set-group gb-paste-group">
      <h3>粘贴地址，整片拷贝</h3>
      <div class="gb-paste-row">
        <label for="gbMediaUrl">视频地址 <small>m3u8 / mpd 清单地址，或视频直链</small></label>
        <input type="text" id="gbMediaUrl" class="gb-input" placeholder="https://…/pl.m3u8" value="${escapeHtml(savedMedia)}" spellcheck="false" autocomplete="off">
      </div>
      <div class="gb-paste-row">
        <label for="gbPageUrl">来源页地址 <small>防盗链 Referer；留空则用当前标签页地址</small></label>
        <input type="text" id="gbPageUrl" class="gb-input" placeholder="${escapeHtml(activeUrl || 'https://…/video/123')}" value="${escapeHtml(savedPage)}" spellcheck="false" autocomplete="off">
      </div>
      <div class="gb-paste-actions">
        <button class="btn primary" id="gbPasteCopy" type="button">开始整片拷贝</button>
        <button class="btn ghost" id="gbPasteFill" type="button">用当前标签页地址</button>
      </div>
      <div class="gb-paste-hint">按清单下载全部分片；播放时已缓冲的分片自动复用、不会丢，中途失败只补下缺失片。进度在下方「拷贝记录」显示。</div>
    </div>
    <div class="set-group">
      <h3>拷贝模式</h3>
      <div class="set-row">
        <div class="lbl">启用拖放投放区<small>开启后，每个网页右下角出现「资源拷贝」投放区；把图片或视频拖进去即保存原文件。</small></div>
        <label class="switch"><input type="checkbox" id="grabberToggle" ${on ? 'checked' : ''}><span></span></label>
      </div>
      <div class="set-row">
        <div class="lbl">拾取模式（自定义播放器）<small>B 站 / 抖音等播放器会禁掉原生拖动。开启后直接在画面上按住左键拖动、松手即开始拷贝，无需拖到投放区；进度条与控制栏不接管。关闭时按住 Alt 拖动仍可拾取。</small></div>
        <label class="switch"><input type="checkbox" id="grabberPickerToggle" ${picker ? 'checked' : ''}><span></span></label>
      </div>
      <div class="set-row col">
        <div class="lbl">保存目录<small class="gb-dir" id="grabberDirText">${escapeHtml(dir)}</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" id="grabberDirBtn" type="button">更改目录</button>
          <button class="btn ghost" id="grabberDirOpen" type="button">打开文件夹</button>
          <button class="btn ghost" id="grabberDirReset" type="button">恢复默认</button>
        </div>
      </div>
    </div>
    <div class="gb-note">
      <b>怎么用</b>
      <ol>
        <li>打开上面的开关（点工具栏 🧲 会自动开启）→ 关闭本面板，网页右下角出现投放区。</li>
        <li>按住网页里的图片 / 视频，拖进投放区松手，即保存原文件。</li>
        <li>自定义播放器：在视频画面上按住左键拖动一小段，松手即开始拷贝；会列出整片拷贝 / 直链 / 复制地址供选择。</li>
        <li>也可以右键图片或视频 → 「拷贝原图 / 原视频（保存原文件）」。</li>
      </ol>
      <b>原图 / 原视频怎么来</b>：优先取 srcset 最大尺寸、懒加载原图属性、包裹链接的大图与视频直链；
      首选地址失效会自动换下一个候选。下载带页面 Cookie 与 Referer，进度在「下载」面板里也能看到。<br>
      <b>分片流媒体（HLS / DASH）</b>：m3u8 / mpd 清单与页面实际请求到的 m4s / ts 分片会按序下载并合并成整文件；
      检测到 ffmpeg 会转封装、并尝试把音视频两轨合成 mp4，未加密分片也可纯字节拼接。分片过多或已加密（AES-128 / DRM）会明确拒绝，
      可复制真实地址交给 yt-dlp / ffmpeg。整片拷贝进度显示在本面板记录里。
    </div>
    <h3 class="dl-h">拷贝记录（${items.length}）</h3>
    ${rows || '<div class="empty-state"><span class="em">🧲</span><b>还没有拷贝记录</b><span>开启开关后，把网页里的图片或视频拖到投放区即可。</span></div>'}
  `;

  $('panelClose').addEventListener('click', closeDrawer);

  // 粘贴地址一键整片拷贝：把 m3u8/mpd/直链交给主进程的流媒体拷贝链路。
  // 来源页地址用于 Referer（防盗链），留空时回退到当前标签页地址。
  const pasteCopy = async () => {
    const mediaRaw = ($('gbMediaUrl').value || '').trim();
    const pageRaw = ($('gbPageUrl').value || '').trim();
    if (!mediaRaw) {
      toast('请先粘贴视频地址（m3u8 / mpd 清单，或视频直链）');
      return;
    }
    if (!/^https?:\/\//i.test(mediaRaw)) {
      toast('视频地址需以 http:// 或 https:// 开头');
      return;
    }
    const pageUrl = pageRaw || activeUrl;
    if (pageUrl && !/^https?:\/\//i.test(pageUrl)) {
      toast('来源页地址需以 http:// 或 https:// 开头');
      return;
    }
    // 记住这次输入，下次打开面板不用重打
    state.settings.grabberLastMedia = mediaRaw;
    state.settings.grabberLastPage = pageRaw;
    saveState();

    const btn = $('gbPasteCopy');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在提交…';
    }
    try {
      const r = await omni.grabberSaveUrl({
        url: mediaRaw,
        pageUrl,
        pageTitle: hostOf(mediaRaw) || 'video',
        fromPaste: true,
      });
      if (!r || !r.ok) {
        toast('提交失败：' + ((r && r.error) || '未知错误'));
        return;
      }
      toast('已开始整片拷贝：' + (r.filename || 'video'));
    } catch (e) {
      toast('提交失败：' + (e && e.message ? e.message : String(e)));
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = '开始整片拷贝';
      }
    }
  };
  const pasteBtn = $('gbPasteCopy');
  if (pasteBtn) pasteBtn.addEventListener('click', pasteCopy);
  const fillBtn = $('gbPasteFill');
  if (fillBtn) {
    fillBtn.addEventListener('click', () => {
      if (!activeUrl) {
        toast('当前标签页不是网页地址');
        return;
      }
      const mediaInput = $('gbPageUrl');
      if (mediaInput) {
        mediaInput.value = activeUrl;
        mediaInput.focus();
      }
      toast('已填入当前标签页地址');
    });
  }

  $('grabberToggle').addEventListener('change', async (e) => {
    const enabled = !!e.target.checked;
    state.settings.grabberEnabled = enabled;
    grabberConfigCache.enabled = enabled;
    saveState();
    try {
      await omni.grabberSetEnabled(enabled);
    } catch {
      toast('开关保存失败');
      return;
    }
    toast(enabled ? '已开启资源拷贝：把网页里的图片 / 视频拖到右下角投放区' : '已关闭资源拷贝');
  });
  $('grabberPickerToggle').addEventListener('change', async (e) => {
    const enabled = !!e.target.checked;
    grabberConfigCache.picker = enabled;
    try {
      await omni.grabberSetPicker(enabled);
    } catch {
      toast('拾取模式保存失败');
      return;
    }
    toast(
      enabled
        ? '已开启拾取模式：直接拖动视频画面松手即拷贝'
        : '已关闭拾取模式：按住 Alt 拖动仍可拾取',
    );
  });
  $('grabberDirBtn').addEventListener('click', async () => {
    const r = await omni.grabberChooseDir().catch(() => null);
    if (!r || !r.ok) return;
    grabberConfigCache.dir = r.dir;
    $('grabberDirText').textContent = r.dir;
    toast('保存目录已更新：' + r.dir);
  });
  $('grabberDirReset').addEventListener('click', async () => {
    const r = await omni.grabberResetDir().catch(() => null);
    if (!r) return;
    grabberConfigCache.dir = r.dir;
    $('grabberDirText').textContent = r.dir;
    toast('已恢复默认目录');
  });
  $('grabberDirOpen').addEventListener('click', () => {
    omni.grabberOpenDir().catch(() => toast('打开目录失败'));
  });
  body.querySelectorAll('[data-gb-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.gbAct;
      if (act === 'open' || act === 'reveal') {
        omni.downloadControl(act, null, { path: btn.dataset.path });
      } else if (act === 'clear') {
        state.grabberItems = state.grabberItems.filter(
          (d) => String(d.id) !== String(btn.dataset.id),
        );
        saveState();
        updateGrabberBadge();
        renderGrabberPanel($('panelBody'));
      }
    });
  });

  // 缩略图加载失败就地移除（替代原来的内联 onerror，CSP 下内联处理器会被拦）
  // 用捕获阶段监听 error（img 的 error 不冒泡）
  body.querySelectorAll('img[data-gb-thumb]').forEach((img) => {
    img.addEventListener('error', () => img.remove(), { once: true });
  });

  // 面板打开时刷新主进程配置；只改文本/开关，不整面板重绘，避免打断交互
  if (IS_ELECTRON) {
    omni.grabberGetConfig()
      .then((cfg) => {
        if (!cfg) return;
        grabberConfigCache = {
          enabled: !!cfg.enabled,
          picker: typeof cfg.picker === 'boolean' ? cfg.picker : true,
          dir: cfg.dir || '',
        };
        const d = $('grabberDirText');
        if (d) d.textContent = cfg.dir || '';
        const t = $('grabberToggle');
        if (t && t.checked !== !!cfg.enabled) {
          t.checked = !!cfg.enabled;
          state.settings.grabberEnabled = !!cfg.enabled;
          saveState();
        }
        const p = $('grabberPickerToggle');
        if (p && p.checked !== grabberConfigCache.picker) p.checked = grabberConfigCache.picker;
      })
      .catch(() => {});
  }
}

/** 下载管理器的操作分发 */
function dlAction(act, id, path) {
  if (act === 'open') {
    omni.downloadControl('open', null, { path });
    return;
  }
  if (act === 'reveal') {
    omni.downloadControl('reveal', null, { path });
    return;
  }
  if (act === 'clear') {
    state.downloads = state.downloads.filter((d) => String(d.id) !== String(id));
    saveState();
    renderDownloadsPanel($('panelBody'));
    return;
  }
  if (act === 'remove') {
    // 删除未下载完全的拷贝：主进程中止任务 + 清理磁盘不完整文件 + 移除记录
    omni.downloadControl('remove', id, { path });
    const sid = String(id);
    const dlId = sid.startsWith('grab-') ? sid : Number(sid);
    liveDownloads.delete(dlId);
    state.downloads = state.downloads.filter((d) => String(d.id) !== String(id));
    saveState();
    renderDownloadsPanel($('panelBody'));
    toast('已删除未完成的拷贝');
    return;
  }
  if (act === 'remove-all') {
    // 批量清除所有未下载完全的拷贝（进行中/暂停/中断/失败/已取消）
    let count = 0;
    const liveIds = [...liveDownloads.values()]
      .filter((r) => r.state !== 'completed')
      .map((r) => r.id);
    for (const lid of liveIds) {
      const r = liveDownloads.get(lid);
      omni.downloadControl('remove', lid, { path: r?.path });
      count += 1;
    }
    state.downloads.forEach((d) => {
      if (d.state !== 'completed') {
        omni.downloadControl('remove', d.id, { path: d.path });
        count += 1;
      }
    });
    for (const lid of liveIds) liveDownloads.delete(lid);
    state.downloads = state.downloads.filter((d) => d.state === 'completed');
    saveState();
    renderDownloadsPanel($('panelBody'));
    if (count) toast(`已清除 ${count} 个未完成的拷贝`);
    return;
  }
  if (id != null) {
    // synthetic 任务的 id 是 'grab-N' 字符串，不能 Number() 成 NaN
    const sid = String(id);
    const dlId = sid.startsWith('grab-') ? sid : Number(sid);
    omni.downloadControl(act, dlId);
    if (act === 'cancel') {
      const r = liveDownloads.get(dlId);
      if (r) r.state = 'cancelled';
      updateDownloadBadge();
      renderDownloadsPanel($('panelBody'));
    }
  }
}

/** 面板内实时过滤（不重建 DOM，避免输入焦点丢失） */
function filterPanelList() {
  const input = $('panelFilter');
  const list = $('panelList');
  const empty = $('panelEmpty');
  if (!input || !list) return;
  const q = input.value.trim().toLowerCase();
  const statusSel = $('panelStatusFilter');
  const wantStatus = statusSel ? statusSel.value : '';
  let visible = 0;
  list.querySelectorAll('.data-row').forEach((row) => {
    const stBtn = row.querySelector('[data-status]');
    const rowStatus = stBtn ? stBtn.dataset.status : 'unread';
    const hit = (!q || row.dataset.search.includes(q)) && (!wantStatus || rowStatus === wantStatus);
    row.hidden = !hit;
    if (hit) visible++;
  });
  if (empty) {
    empty.hidden = visible > 0;
    if (visible === 0 && q) {
      empty.querySelector('b').textContent = '没有匹配的记录';
      empty.querySelector('span:last-child').textContent = '换个关键词试试。';
    }
  }
}

/** 设置面板 */
/* ==================== 隐私防护面板 ==================== */
let privacyState = null;

/** 启动 / 打开面板时以主进程配置为准（配置落在 userData，重装与回滚都不丢） */
async function refreshPrivacyState() {
  if (!IS_ELECTRON || !window.omnibox || !omni.privacyGet) return;
  try {
    privacyState = await omni.privacyGet();
    updatePrivacyBadge();
    if (isDrawerOpen() && panelKind === 'privacy') renderPrivacyPanel($('panelBody'));
  } catch {
    /* 主进程尚未就绪时忽略，后续状态推送会补上 */
  }
}

/** 只显示拦截次数最多的前 4 类，避免刷屏 */
function privacyStatLine(s) {
  const items = Object.keys(s.stats || {})
    .filter((k) => (s.stats[k] || 0) > 0)
    .sort((a, b) => s.stats[b] - s.stats[a])
    .slice(0, 4)
    .map((k) => `${s.statLabels[k] || k} ${s.stats[k]}`);
  return items.length ? items.join(' · ') : '暂无拦截记录';
}

function updatePrivacyBadge() {
  const badge = $('privacyBadge');
  const btn = $('btnPrivacy');
  const s = privacyState;
  if (!badge || !btn) return;
  if (!s) {
    badge.hidden = true;
    btn.classList.remove('accent');
    return;
  }
  const n = Number(s.total) || 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n === 0;
  btn.classList.toggle('accent', !!s.enabled);
  btn.title = `隐私防护 · ${s.enabled ? s.levelLabel + '档' : '已关闭'} · 已拦截 ${n} 次`;
  btn.setAttribute('aria-label', btn.title);
}

/** 统计推送很频繁：只改数字，不整块重绘面板，避免打断用户正在操作的开关 */
function syncPrivacyPanelNumbers() {
  if (!isDrawerOpen() || panelKind !== 'privacy' || !privacyState) return;
  const s = privacyState;
  const t = $('privacyTotal');
  if (t) t.textContent = String(s.total || 0);
  const line = $('privacyStatsLine');
  if (line) line.textContent = privacyStatLine(s);
  const lv = $('privacyLevel');
  if (lv) lv.textContent = s.enabled ? `${s.levelLabel}档` : '已关闭';
}

function privacyOptionHint(k) {
  const hints = {
    blockTrackers: '内置追踪域名与统计端点清单',
    stripThirdPartyCookies: '跨站请求不带 Cookie，第三方响应也不许写',
    trimReferer: '不再把「你正在看哪个页面」告诉别的网站',
    stripTrackingParams: 'utm_* / fbclid / gclid / spm 等',
    sendDnt: 'DNT: 1 与 Sec-GPC: 1',
    antiFingerprint: 'Canvas / WebGL / 音频 / 字体 / 屏幕 / 硬件 / 时区',
    blockWebrtcLocalIp: '禁用非代理 UDP，避免暴露 192.168.x.x',
    denySensitivePermissions: '位置、摄像头、麦克风、通知、剪贴板读取、屏幕共享一律拒绝',
    blockDangerousDownloads: 'exe / msi / bat / ps1 / jar / dmg / 宏文档等',
    blockCrossSitePasswordForms: '含密码框的表单提交到其它域名时直接阻止',
    blockThirdPartySubresources: '最严格，CDN 图片与脚本也会被拦，站点可能显示不全',
    blockCrossSitePosts: '阻断页面把数据 POST 到第三方域名',
    clearOnQuit: '下次启动时清空，登录态不跨会话保留',
  };
  return hints[k] || '';
}

function renderPrivacyPanel(body) {
  const s = privacyState;
  if (!s) {
    body.innerHTML = `
      <div class="panel-head"><h2>隐私防护</h2><button class="icon-btn" id="panelClose" type="button">×</button></div>
      <div class="empty-state"><span class="em">🛡</span><b>${IS_ELECTRON ? '正在读取防护状态…' : '桌面版专属能力'}</b><span>${IS_ELECTRON ? '若长时间停留在此，请重启应用。' : '请用 Mini Browser 应用打开以使用信息防护。'}</span></div>`;
    $('panelClose').addEventListener('click', closeDrawer);
    return;
  }
  const levelBtns = s.levels
    .map(
      (l) =>
        `<button type="button" data-privacy-level="${l.key}" class="${s.level === l.key ? 'on' : ''}">${l.label}</button>`,
    )
    .join('');
  const optRows = s.optionKeys
    .map(
      (k) => `
    <div class="set-row">
      <div class="lbl">${s.optionLabels[k] || k}<small>${privacyOptionHint(k)}</small></div>
      <label class="switch">
        <input type="checkbox" data-privacy-option="${k}" ${s.options[k] ? 'checked' : ''}>
        <span></span>
      </label>
    </div>`,
    )
    .join('');

  body.innerHTML = `
    <div class="panel-head">
      <h2>隐私防护</h2>
      <span class="sub" id="privacyLevel">${s.enabled ? s.levelLabel + '档' : '已关闭'}</span>
      <button class="icon-btn" id="panelClose" type="button" title="关闭" aria-label="关闭">×</button>
    </div>

    <div class="set-group">
      <div class="set-row">
        <div class="lbl">信息防护总开关<small>关闭后所有防护暂停，回到普通浏览器行为</small></div>
        <label class="switch"><input type="checkbox" id="privacyEnabled" ${s.enabled ? 'checked' : ''}><span></span></label>
      </div>
      <div class="set-row col">
        <div class="lbl">防护等级<small>标准＝保兼容｜强化＝默认，兼顾隐私与可用性｜隔离＝阻断全部第三方资源与跨站外发，部分站点会打不开</small></div>
        <div class="seg" id="privacyLevels">${levelBtns}</div>
      </div>
    </div>

    <div class="set-group">
      <h3>本次累计拦截</h3>
      <div class="set-row">
        <div class="lbl"><b id="privacyTotal" style="font-size:17px">${s.total || 0}</b> 次<small id="privacyStatsLine">${privacyStatLine(s)}</small></div>
        <button class="btn ghost" id="privacyResetStats" type="button">统计清零</button>
      </div>
      <div class="set-row">
        <div class="lbl">注入状态<small>${
          !s.options.antiFingerprint
            ? '当前档位未启用反指纹脚本，网络层防护仍然生效'
            : s.injected
              ? `主世界脚本已覆盖 ${s.injectedViews} 个标签`
              : '主世界脚本注入未生效，网络层防护不受影响'
        }</small></div>
      </div>
    </div>

    <div class="set-group">
      <h3>防护项</h3>
      ${optRows}
    </div>

    <div class="set-group">
      <h3>站点数据</h3>
      <div class="set-row">
        <div class="lbl">清空 Cookie / 本地存储<small>会退出所有网站登录，需要重新登录</small></div>
        <button class="btn" id="privacyClearData" type="button">立即清空</button>
      </div>
    </div>

    <div class="set-group">
      <h3>数据都去哪了（静态说明，不联网）</h3>
      <div class="privacy-flow-cols">
        <div class="privacy-flow-col">
          <b>本地处理</b>
          <small>历史、书签、会话、密码保险库、检索索引与学术文献库全部留在本机；默认离线、零外发请求。</small>
        </div>
        <div class="privacy-flow-col">
          <b>联网仅搜索词</b>
          <small>只有你主动发起的搜索会把关键词发给所选搜索引擎；无痕与隔离档不携带 Cookie、Referer 与归因参数。</small>
        </div>
        <div class="privacy-flow-col">
          <b>未处理（密码支付私密页）</b>
          <small>你在网页里亲手输入的账号、密码与支付内容由该网站自身处理，浏览器不读取、不上传、不代填，除非你确认保存。</small>
        </div>
      </div>
      <details class="privacy-flow-detail">
        <summary>数据流向说明（只读）</summary>
        <div class="privacy-flow-text">
          本机内：地址栏解析、意图预览、最近工作聚合、页面状态与自动分组，均只读写本地存储，不经过网络。<br>
          出网时：搜索仅发送你输入的检索词；学术检索在你显式开启联网后发送查询词，结果只做本地引用登记。<br>
          不出网：拦截统计只记归因不记正文；同步默认 offline；崩溃只落本地。任何外发都遵守域名与载荷双白名单。<br>
          控制权：本页开关实时生效，设置存于本机 userData，重装与回滚都不丢；「站点数据」可一键清空 Cookie 与本地存储。
        </div>
      </details>
    </div>

    <div class="set-group">
      <h3>能力边界（请务必了解）</h3>
      <div class="set-row col">
        <div class="lbl">已经防住的<small>追踪器与统计像素、第三方 Cookie、跨站 Referer、网址归因参数、浏览器指纹（Canvas / WebGL / 音频 / 字体 / 硬件 / 时区）、剪贴板读取与摄像头麦克风等权限、WebRTC 内网 IP、密码跨站提交、后台外发通道、危险文件下载。</small></div>
      </div>
      <div class="set-row col">
        <div class="lbl">浏览器做不到的<small>你在网页里亲手输入并提交给该网站的内容，页面脚本本身就有权读取；伪装成正规站点的钓鱼页也无法靠配置全部识别。请只在确认域名正确的页面输入账号密码，重要账号开启两步验证。</small></div>
      </div>
    </div>`;

  $('panelClose').addEventListener('click', closeDrawer);
  $('privacyEnabled').addEventListener('change', async (e) => {
    privacyState = await omni.privacySetEnabled(e.target.checked);
    updatePrivacyBadge();
    renderPrivacyPanel(body);
    toast(privacyState.enabled ? '信息防护已开启' : '信息防护已暂停');
  });
  body.querySelectorAll('[data-privacy-level]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      privacyState = await omni.privacySetLevel(btn.dataset.privacyLevel);
      updatePrivacyBadge();
      renderPrivacyPanel(body);
      toast('已切换到' + (privacyState.levelLabel || '') + '档，刷新页面后对已打开的站点完全生效');
    });
  });
  body.querySelectorAll('[data-privacy-option]').forEach((input) => {
    input.addEventListener('change', async () => {
      privacyState = await omni.privacySetOption(
        input.dataset.privacyOption,
        input.checked,
      );
      updatePrivacyBadge();
      renderPrivacyPanel(body);
    });
  });
  $('privacyResetStats').addEventListener('click', async () => {
    privacyState = await omni.privacyResetStats();
    updatePrivacyBadge();
    renderPrivacyPanel(body);
    toast('拦截统计已清零');
  });
  $('privacyClearData').addEventListener('click', async () => {
    if (!confirm('确定清空全部站点数据？所有网站登录态都会丢失。')) return;
    const r = await omni.privacyClearData();
    toast(r && r.ok ? '站点数据已清空' : '清空失败');
  });
}

/* ==================== 设置栏：分类 / 搜索 / 折叠 ====================
 * 分组原本平铺成一个很长的列表。这里按语义归为 4 类 + 「全部」，
 * 并提供跨分类搜索与分组折叠。所有分组 DOM 始终保留（只移动 / 隐藏），
 * 因此现有 $('xxx') 接线、selfTest 断言、Web 模式降级守卫都不受影响。
 */
const SETTINGS_CATS = [
  {
    key: 'general',
    label: '常规',
    desc: '主题、默认搜索、快捷键与本地数据 —— 日常最常用的基础设置。',
    groups: ['外观', '浏览', '快捷键', '数据'],
  },
  {
    key: 'security',
    label: '隐私安全',
    desc: '广告过滤、本地信誉判定、加密保险库与崩溃上报。默认只在本机判定与留痕。',
    groups: ['去广告', '安全', '站点权限', '密码保险库', '稳定性与灰度'],
  },
  {
    key: 'tools',
    label: '效率工具',
    desc: '网络诊断、截图、打印 PDF、插件、外部 MCP 工具、安全总闸与翻译。整页翻译默认完全离线。',
    groups: [
      '工具',
      '打印 / PDF',
      '翻译',
      'AI 工作模式 · 插件',
      'AI 工作模式 · MCP',
      'AI 工作模式 · 安全',
    ],
  },
  {
    key: 'network',
    label: '网络与更新',
    desc: '代理分流配置与自动更新通道。',
    groups: ['网络', '更新'],
  },
  {
    key: 'account',
    label: '账号与档案',
    desc: '本地多档案隔离与可选云同步。默认完全离线，数据只在本机。',
    groups: ['账号与档案'],
  },
];
const SETTINGS_ALL = {
  key: 'all',
  label: '全部',
  desc: '一页查看全部设置项，配合上方搜索框定位更快。',
  groups: [],
};
const SETTINGS_TABS = SETTINGS_CATS.concat([SETTINGS_ALL]);
const settingsUi = { cat: 'general', query: '', collapsed: Object.create(null) };

function settingsGroupTitle(group) {
  const h3 = group.querySelector('h3');
  if (!h3) return '';
  const first = h3.childNodes[0];
  return String((first && first.textContent) || h3.textContent || '').trim();
}

/** 把选中的分类胶囊滚进胶囊行的可视区（只横向、只动这一行）。
 *  几何一律用视口矩形相减推导，不用 offsetLeft：胶囊的 offsetParent 是 sticky 的
 *  .set-toolbar，不是滚动容器，拿它算会在容器已经滚过之后再次偏移。 */
function revealCatButton(scroller, btn) {
  if (!scroller || !btn) return;
  const box = scroller.getBoundingClientRect();
  const item = btn.getBoundingClientRect();
  if (!box.width || !item.width) return;
  // 换算成「相对滚动容器内容原点」的坐标，再加上容器当前已滚过的距离
  const left = item.left - box.left + scroller.scrollLeft;
  const right = item.right - box.left + scroller.scrollLeft;
  const viewLeft = scroller.scrollLeft;
  const viewRight = viewLeft + scroller.clientWidth;
  // 留一点内边距，避免胶囊紧贴裁切边缘
  const pad = 8;
  if (left - pad < viewLeft) scroller.scrollLeft = Math.max(0, left - pad);
  else if (right + pad > viewRight) scroller.scrollLeft = right + pad - scroller.clientWidth;
}

/** 把面板里平铺的分组移入分类容器；必须在绑定控件事件之前调用。 */
function setupSettingsNav(body) {
  const host = $('settingsGroups');
  const catsEl = $('settingsCats');
  const searchEl = $('settingsSearch');
  if (!host || !catsEl || !searchEl) return;

  const sections = {};
  SETTINGS_CATS.forEach((c) => {
    const sec = document.createElement('section');
    sec.className = 'set-cat';
    sec.dataset.cat = c.key;
    host.appendChild(sec);
    sections[c.key] = sec;
  });
  const other = document.createElement('section');
  other.className = 'set-cat';
  other.dataset.cat = 'other';
  host.appendChild(other);
  sections.other = other;

  Array.prototype.slice
    .call(body.children)
    .filter((el) => el.classList && el.classList.contains('set-group'))
    .forEach((group) => {
      const title = settingsGroupTitle(group);
      const cat = SETTINGS_CATS.find((c) => c.groups.includes(title));
      group.dataset.group = title;
      const h3 = group.querySelector('h3');
      if (h3) {
        const fold = document.createElement('span');
        fold.className = 'set-fold';
        fold.textContent = '▾';
        fold.setAttribute('aria-hidden', 'true');
        h3.appendChild(fold);
        h3.title = '点击折叠 / 展开';
        h3.addEventListener('click', (e) => {
          if (e.target.closest('button, input, a, label, select')) return;
          settingsUi.collapsed[title] = !settingsUi.collapsed[title];
          applySettingsNav();
        });
      }
      sections[cat ? cat.key : 'other'].appendChild(group);
    });

  catsEl.innerHTML = SETTINGS_TABS.map(
    (c) =>
      `<button type="button" class="set-cat-btn" data-cat="${c.key}">${escapeHtml(c.label)}` +
      (c.key === 'network' ? '<span class="set-dot" data-dot="network" hidden></span>' : '') +
      '</button>',
  ).join('');
  catsEl.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectSettingsCat(btn.dataset.cat);
    });
  });

  setupSettingsCatMenu();

  /* ---- 左右滑动（保留并加强） ------------------------------------------
     滑动本身有三种入口：触控板/触屏的原生横滑、滚轮、以及下面这套"按住整行拖"。
     6px 滑轨只是可见性提示，不该是唯一能够滑的手段——鼠标用户抓不住那么细的条，
     所以整行都可按住拖动；拖到位后松手不触发误点分类。 */
  let dragFrom = null;
  let dragMoved = false;
  const canSlide = () => catsEl.scrollWidth - catsEl.clientWidth > 1;

  catsEl.addEventListener('pointerdown', (e) => {
    dragMoved = false;
    // 触屏交给原生横滑，避免两套手势互相抢
    if (e.pointerType === 'touch') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!canSlide()) return;
    dragFrom = { x: e.clientX, left: catsEl.scrollLeft };
  });

  catsEl.addEventListener('pointermove', (e) => {
    if (!dragFrom) return;
    const dx = e.clientX - dragFrom.x;
    // 先过一个小阈值再进入拖动，轻微手抖不该把点击吃掉
    if (!dragMoved && Math.abs(dx) < 5) return;
    if (!dragMoved) {
      dragMoved = true;
      catsEl.classList.add('dragging');
      if (catsEl.setPointerCapture) {
        try {
          catsEl.setPointerCapture(e.pointerId);
        } catch (_) {
          /* 指针已释放时忽略 */
        }
      }
    }
    catsEl.scrollLeft = dragFrom.left - dx;
    e.preventDefault();
  });

  const endDrag = () => {
    dragFrom = null;
    catsEl.classList.remove('dragging');
  };
  catsEl.addEventListener('pointerup', endDrag);
  catsEl.addEventListener('pointercancel', endDrag);
  catsEl.addEventListener('pointerleave', endDrag);

  // 拖动结束后的那次 click 是"松手"的副产品，不是选择分类的意图；
  // 用捕获阶段拦一次，然后复位标记让下一次正常点击生效。
  catsEl.addEventListener(
    'click',
    (e) => {
      if (!dragMoved) return;
      e.stopPropagation();
      e.preventDefault();
      dragMoved = false;
    },
    true,
  );

  // 鼠标滚轮直接横滑胶囊行：横条很矮，用户多半不会去精准抓那 6px 滑轨；
  // 只吃纵向滚轮且横向确有溢出时才接管，不拦截面板自身的纵向滚动。
  catsEl.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (!canSlide()) return;
      catsEl.scrollLeft += e.deltaY;
      e.preventDefault();
    },
    { passive: false },
  );

  // 窗口变窄会让可滑宽度变大，选中那颗可能又被挤出视野；尺寸变化后重新定位一次。
  // ResizeObserver 只在面板活着时存在，面板整体重建时随节点一起被丢弃。
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      const on = catsEl.querySelector('.set-cat-btn.on');
      if (on) revealCatButton(catsEl, on);
    });
    ro.observe(catsEl);
  }

  searchEl.value = settingsUi.query;
  searchEl.addEventListener('input', () => {
    settingsUi.query = searchEl.value.trim();
    applySettingsNav();
  });
  searchEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    searchEl.value = '';
    settingsUi.query = '';
    applySettingsNav();
    searchEl.blur();
  });

  applySettingsNav();
}

/** 切到某个分类：清空搜索词，避免搜索态把新的分类页挡住。 */
function selectSettingsCat(key) {
  const searchEl = $('settingsSearch');
  settingsUi.cat = key;
  settingsUi.query = '';
  if (searchEl) searchEl.value = '';
  applySettingsNav();
}

/** 分类下拉的开关；与工具栏其它浮层一致：点外部 / Esc 收起。 */
function toggleSettingsCatMenu(force) {
  const menu = $('settingsCatMenu');
  const btn = $('settingsCatMenuBtn');
  if (!menu || !btn) return;
  const willOpen = typeof force === 'boolean' ? force : menu.hidden;
  menu.hidden = !willOpen;
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (willOpen) syncSettingsCatMenu();
}

/** 下拉里复选态与胶囊行同源：选中项打勾并写 aria-checked。 */
function syncSettingsCatMenu() {
  const menu = $('settingsCatMenu');
  if (!menu) return;
  const cur = settingsUi.cat;
  menu.querySelectorAll('[data-cat]').forEach((item) => {
    const on = item.dataset.cat === cur;
    item.classList.toggle('on', on);
    item.setAttribute('aria-checked', on ? 'true' : 'false');
  });
}

/** 构建分类下拉：分类多到一屏放不下时，下拉是比横滑更直接的入口。 */
function setupSettingsCatMenu() {
  const menu = $('settingsCatMenu');
  const btn = $('settingsCatMenuBtn');
  if (!menu || !btn) return;

  menu.innerHTML = SETTINGS_TABS.map(
    (c) =>
      `<button type="button" class="set-cat-item" role="menuitemradio" data-cat="${c.key}" aria-checked="false">` +
      `<span class="set-cat-name">${escapeHtml(c.label)}</span>` +
      '<span class="set-cat-tick" aria-hidden="true">✓</span>' +
      '</button>',
  ).join('');

  menu.querySelectorAll('[data-cat]').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      selectSettingsCat(item.dataset.cat);
      toggleSettingsCatMenu(false);
    });
  });

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSettingsCatMenu();
  });

  // 点面板别处或按 Esc 收起；监听挂在 document 上，卸载时随面板重建一并丢弃旧节点监听。
  document.addEventListener('click', (e) => {
    if (menu.hidden) return;
    if (e.target.closest('#settingsCatMenu, #settingsCatMenuBtn')) return;
    toggleSettingsCatMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || menu.hidden) return;
    toggleSettingsCatMenu(false);
    btn.focus();
  });

  syncSettingsCatMenu();
}

/** 统一应用「当前分类 + 搜索词 + 折叠状态」，是唯一的视图刷新入口。 */
function applySettingsNav() {
  const host = $('settingsGroups');
  if (!host) return;
  const q = settingsUi.query.toLowerCase();
  const searching = q.length > 0;
  const cur = SETTINGS_TABS.find((c) => c.key === settingsUi.cat) || SETTINGS_TABS[0];

  const catsEl = $('settingsCats');
  if (catsEl)
    catsEl.querySelectorAll('[data-cat]').forEach((b) => {
      const on = b.dataset.cat === cur.key;
      b.classList.toggle('on', on);
      // 选中态同时写入 aria-selected：视觉状态与无障碍语义同源，
      // 读屏器才能知道当前在哪个分类（role=tab 的标准做法）。
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      // 窄窗口里选中的分类可能整颗滑到可视区外（比如从「账号与档案」切回「常规」），
      // 这里把它滚回视野，滚动只发生在胶囊行内部，不动整个面板。
      if (on) revealCatButton(catsEl, b);
    });
  // 下拉按钮的文字与菜单勾选也跟随同一状态，两处入口不会各说一套。
  const catLabel = $('settingsCatBtnLabel');
  if (catLabel) catLabel.textContent = searching ? '搜索结果' : cur.label;
  syncSettingsCatMenu();
  const descEl = $('settingsDesc');
  if (descEl)
    descEl.textContent = searching
      ? `正在搜索「${settingsUi.query}」· 跨全部分类查找，按分组聚合结果。`
      : cur.desc;

  let shownGroups = 0;
  let shownItems = 0;
  host.querySelectorAll('.set-cat').forEach((sec) => {
    let sectionHasHit = false;
    sec.querySelectorAll('.set-group').forEach((group) => {
      const title = group.dataset.group || settingsGroupTitle(group);
      const items = Array.prototype.slice.call(group.children).filter((el) => el.tagName !== 'H3');
      const titleHit = title.toLowerCase().includes(q);
      let groupHit = false;
      items.forEach((item) => {
        const match =
          !searching ||
          titleHit ||
          String(item.textContent || '')
            .toLowerCase()
            .includes(q);
        item.classList.toggle('search-hidden', !match);
        if (match) {
          groupHit = true;
          shownItems += 1;
        }
      });
      if (!items.length && titleHit) groupHit = true;
      group.classList.toggle('search-hidden', searching && !groupHit);
      // 搜索时强制展开，避免命中项被折叠状态藏起来
      group.classList.toggle('collapsed', !searching && !!settingsUi.collapsed[title]);
      if (searching && groupHit) {
        sectionHasHit = true;
        shownGroups += 1;
      }
    });
    const otherOK = sec.dataset.cat === 'other' && (cur.key === 'all' || searching);
    sec.hidden = searching
      ? !sectionHasHit
      : !(cur.key === 'all' || sec.dataset.cat === cur.key || otherOK);
    if (!sec.hidden && !searching) shownGroups += sec.querySelectorAll('.set-group').length;
  });

  const countEl = $('settingsCount');
  if (countEl)
    countEl.textContent = searching
      ? `${shownGroups} 组 · ${shownItems} 项`
      : `${host.querySelectorAll('.set-group').length} 个分组`;
  const emptyEl = $('settingsEmpty');
  if (emptyEl) emptyEl.hidden = !(searching && shownGroups === 0);
}

/** 更新可用时，在「网络与更新」分类按钮上点一个小红点（与面板内角标同步）。 */
function syncUpdateDot(show) {
  const dot = document.querySelector('[data-dot="network"]');
  if (dot) dot.hidden = !show;
}

/** 内置插件：清单来自代码常量，依赖状态来自主进程真实探测；未装依赖如实标注 */
async function renderCliBundledList() {
  const host = $('cliBundledList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliBundledList !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：内置插件仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliBundledList();
    const installed = Array.isArray(snap?.plugins?.installed) ? snap.plugins.installed : [];
    const skills = Array.isArray(snap?.skills) ? snap.skills.length : 0;
    if (!installed.length) {
      host.innerHTML = '<span class="muted">内置插件清单读取失败</span>';
      return;
    }
    host.innerHTML =
      installed
        .map(
          (p) =>
            '<div class="cli-plugin-item" data-bundled="' +
            escapeHtml(String(p.id)) +
            '"><span class="cli-plugin-name">' +
            escapeHtml(String(p.name)) +
            ' · v' +
            escapeHtml(String(p.version)) +
            '<span class="cli-bundled-tag">内置</span></span><span class="cli-plugin-cmds">' +
            (p.available
              ? escapeHtml((p.commands || []).join(' · '))
              : '依赖未安装：' + escapeHtml((p.missing || []).join('、')) + ' · 不可调用') +
            '</span><span class="cli-bundled-state ' +
            (p.available ? 'ok' : 'off') +
            '">' +
            (p.available ? '可用' : '不可用') +
            '</span></div>',
        )
        .join('') +
      '<div class="cli-bundled-summary">本机可扫描到 ' +
      skills +
      ' 个技能（含内置插件），Skill scanner / Find skills 只读清单、不执行内容。</div>';
  } catch (e) {
    host.innerHTML =
      '<span class="muted">内置插件读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }
}

/** 阶段6 本机技能包：审阅 / 开关 / 导入导出，纯 cliSkillPacks* 调用 */
function cliSkillPackMsg(text) {
  const el = $('cliSkillPackMsg');
  if (el) el.textContent = String(text || '');
}

/** S3a 本地提示词技能：只读列表，不提供启用/调用按钮 */
async function renderCliLocalSkills() {
  const host = $('cliLocalSkillList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliLocalSkillsList !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：本地技能发现仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliLocalSkillsList();
    const skills = Array.isArray(snap?.skills) ? snap.skills : [];
    const rejected = Array.isArray(snap?.rejected) ? snap.rejected : [];
    host.innerHTML =
      (skills.length
        ? skills
            .map(
              (s) =>
                '<div class="cli-plugin-item">' +
                '<span class="cli-plugin-name">' +
                escapeHtml(String(s.name || s.id)) +
                ' <em>' +
                escapeHtml(String(s.id)) +
                '</em></span>' +
                '<span class="cli-bundled-tag">提示词 · 不可调用</span>' +
                '<span class="cli-plugin-cmds">' +
                escapeHtml(String(s.description || '无描述')) +
                '</span></div>',
            )
            .join('')
        : '<span class="muted">没有发现本地提示词技能</span>') +
      (rejected.length
        ? '<div class="muted">已跳过 ' +
          rejected.length +
          ' 项（越界或读取失败）：' +
          escapeHtml(rejected.map((r) => r.code).join('、')) +
          '</div>'
        : '');
  } catch (e) {
    host.innerHTML =
      '<span class="muted">本地技能读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }
}

async function renderCliSkillPacks() {
  void renderCliLocalSkills();
  const host = $('cliSkillPackList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliSkillPacksList !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：本机技能包仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliSkillPacksList();
    const packs = Array.isArray(snap?.packs) ? snap.packs : [];
    const manifest = snap?.manifest || {};
    host.innerHTML = packs.length
      ? packs
          .map((p) => {
            const cmds = Array.isArray(p.commands) ? p.commands : [];
            const confirmCount = cmds.filter((c) => !!c.mutating).length;
            return (
              '<div class="cli-plugin-item">' +
              '<span class="cli-plugin-name">' +
              escapeHtml(String(p.label || p.id)) +
              ' <em>' +
              escapeHtml(String(p.id)) +
              '</em></span>' +
              '<span class="cli-bundled-tag">' +
              cmds.length +
              ' 条命令' +
              (confirmCount ? ' · ' + confirmCount + ' 条需确认' : '') +
              '</span>' +
              '<span class="cli-plugin-cmds">' +
              escapeHtml(cmds.map((c) => c.label || c.id).join(' · ')) +
              '</span>' +
              '<span class="cli-bundled-state ' +
              (p.enabled ? 'ok' : 'off') +
              '">' +
              (p.enabled ? '已启用' : '未启用') +
              '</span>' +
              '<button class="ai-ext-item__btn" type="button" data-skillpack-toggle data-id="' +
              escapeHtml(String(p.id)) +
              '" data-on="' +
              (p.enabled ? '1' : '0') +
              '">' +
              (p.enabled ? '停用' : '启用') +
              '</button></div>'
            );
          })
          .join('')
      : '<span class="muted">没有可审阅的技能包</span>';
    if (manifest.error) cliSkillPackMsg('清单读取失败：' + String(manifest.error));
    bindCliSkillPackEvents();
  } catch (e) {
    host.innerHTML =
      '<span class="muted">技能包读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }
}

function bindCliSkillPackEvents() {
  const host = $('cliSkillPackList');
  if (host && host.dataset.s6Bound !== '1') {
    host.dataset.s6Bound = '1';
    host.addEventListener('click', async (ev) => {
      const btn = ev.target?.closest?.('[data-skillpack-toggle]');
      if (!btn || !window.omnibox) return;
      btn.disabled = true;
      try {
        const next = btn.getAttribute('data-on') !== '1';
        const r = await omni.cliSkillPacksSet(btn.getAttribute('data-id'), next);
        cliSkillPackMsg(
          r?.ok
            ? next
              ? '已启用，命令已加入当前工作模式'
              : '已停用，命令不再暴露'
            : String(r?.msg || r?.error || '操作失败'),
        );
      } catch (e) {
        cliSkillPackMsg('操作失败：' + String(e?.message || e));
      } finally {
        void renderCliSkillPacks();
        if (typeof renderAiExtPanel === 'function') void renderAiExtPanel();
      }
    });
  }
  const exportBtn = $('cliSkillPackExport');
  if (exportBtn && exportBtn.dataset.s6Bound !== '1') {
    exportBtn.dataset.s6Bound = '1';
    exportBtn.addEventListener('click', async () => {
      try {
        const r = await omni.cliSkillPacksExport();
        if (!r || r.ok === false) return cliSkillPackMsg(String(r?.msg || r?.error || '导出失败'));
        const blob = new Blob([JSON.stringify(r.payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'omnibox-skill-packs-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        cliSkillPackMsg('清单已导出');
      } catch (e) {
        cliSkillPackMsg('导出失败：' + String(e?.message || e));
      }
    });
  }
  const importBtn = $('cliSkillPackImport');
  if (importBtn && importBtn.dataset.s6Bound !== '1') {
    importBtn.dataset.s6Bound = '1';
    importBtn.addEventListener('click', () => $('cliSkillPackFile')?.click());
  }
  const file = $('cliSkillPackFile');
  if (file && file.dataset.s6Bound !== '1') {
    file.dataset.s6Bound = '1';
    file.addEventListener('change', async (ev) => {
      const picked = ev.target?.files?.[0];
      if (!picked) return;
      try {
        const payload = JSON.parse(await picked.text());
        const r = await omni.cliSkillPacksImport(payload);
        cliSkillPackMsg(r?.ok ? '已导入并生效' : String(r?.msg || r?.error || '导入失败'));
      } catch (e) {
        cliSkillPackMsg('导入失败：' + String(e?.message || e));
      } finally {
        ev.target.value = '';
        void renderCliSkillPacks();
        if (typeof renderAiExtPanel === 'function') void renderAiExtPanel();
      }
    });
  }
}

/** 内置插件依赖：真实探测 + 受控一键安装；安装后重刷内置插件与扩展面板 */
async function renderCliDeps() {
  const host = $('cliDepsList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliDepsState !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：依赖安装仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliDepsState();
    const entries = Array.isArray(snap?.entries) ? snap.entries : [];
    if (!entries.length) {
      host.innerHTML = '<span class="muted">依赖状态读取失败</span>';
      return;
    }
    host.innerHTML = entries
      .map((d) => {
        const on = !!d.installed;
        const busy = !!d.inProgress;
        return (
          '<div class="cli-deps-item" data-dep="' +
          escapeHtml(String(d.id)) +
          '"><span class="cli-deps-name">' +
          escapeHtml(String(d.label)) +
          '<small>' +
          escapeHtml(String((d.plugins || []).join('、'))) +
          '</small></span><span class="cli-deps-state ' +
          (on ? 'ok' : 'off') +
          '">' +
          (on ? '已就绪' : busy ? '安装中…' : '未安装') +
          '</span><button type="button" class="btn ghost cli-deps-install" data-install="' +
          escapeHtml(String(d.id)) +
          '"' +
          (on || busy ? ' disabled' : '') +
          '>' +
          (on ? '已安装' : busy ? '安装中…' : '安装') +
          '</button></div>' +
          (on ? '' : '<div class="cli-deps-hint">' + escapeHtml(String(d.hint || '')) + '</div>')
        );
      })
      .join('');
    host.querySelectorAll('.cli-deps-install').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-install');
        if (!id) return;
        btn.disabled = true;
        btn.textContent = '安装中…';
        try {
          const r = await omni.cliDepsInstall(id);
          toast(r?.ok ? '依赖安装完成，已重新探测' : '安装失败：' + String(r?.msg || '未知错误'));
        } catch (e) {
          toast('安装失败：' + String(e?.message || e));
        } finally {
          void renderCliDeps();
          void renderCliBundledList();
          void renderCliSkillPacks();
          if (typeof renderAiExtPanel === 'function') void renderAiExtPanel();
        }
      });
    });
  } catch (e) {
    host.innerHTML =
      '<span class="muted">依赖状态读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }
}

/** P2 插件管理：列表来自主进程真实扫描，不伪造插件；开关走 cli:plugin-toggle */
async function renderCliPluginList() {
  const host = $('cliPluginList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliPlugins !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：插件仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliPlugins();
    const installed = Array.isArray(snap?.installed) ? snap.installed : [];
    if (!installed.length) {
      host.innerHTML =
        '<span class="muted">未安装插件。把命令预设包放到用户数据 plugins/目录后，重新打开设置即可看到。</span>';
      return;
    }
    host.innerHTML = installed
      .map(
        (p) =>
          '<div class="cli-plugin-item" data-plugin="' +
          escapeHtml(String(p.id)) +
          '"><span class="cli-plugin-name">' +
          escapeHtml(String(p.name)) +
          ' · v' +
          escapeHtml(String(p.version)) +
          '</span><span class="cli-plugin-cmds">' +
          escapeHtml((p.commands || []).join(' · ')) +
          '</span><button type="button" class="btn ghost" data-plugin-toggle="' +
          escapeHtml(String(p.id)) +
          '" data-on="' +
          (p.enabled !== false ? '1' : '0') +
          '">' +
          (p.enabled !== false ? '停用' : '启用') +
          '</button></div>',
      )
      .join('');
    host.querySelectorAll('[data-plugin-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await omni.cliPluginToggle(
          btn.dataset.pluginToggle,
          btn.dataset.on !== '1',
        );
        toast(r?.ok ? (btn.dataset.on !== '1' ? '插件已启用' : '插件已停用') : '插件开关失败');
        void renderCliPluginList();
      });
    });
  } catch (e) {
    host.innerHTML =
      '<span class="muted">插件列表读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }
}

/** P3：按传输类型显示对应输入项；只影响表单，不发起任何连接。 */
function syncMcpFormFields() {
  const http = $('mcpNewTransport')?.value === 'http';
  const cmd = $('mcpNewCommand');
  const args = $('mcpNewArgs');
  const url = $('mcpNewUrl');
  if (cmd) cmd.hidden = http;
  if (args) args.hidden = http;
  if (url) url.hidden = !http;
  const trust = $('mcpNewTrustWrap');
  if (trust) trust.hidden = http;
}

/** P3 MCP 连接管理：显式添加/连接/断开，全部走真实 IPC，绝不自动连接。 */
async function renderCliMcpList() {
  const host = $('cliMcpList');
  if (!host) return;
  if (!window.omnibox || typeof omni.cliMcpList !== 'function') {
    host.innerHTML = '<span class="muted">Web 演示：MCP 连接仅在桌面端可用</span>';
    return;
  }
  try {
    const snap = await omni.cliMcpList();
    const configured = Array.isArray(snap?.configured) ? snap.configured : [];
    host.innerHTML = configured.length
      ? configured
          .map((s) => {
            const id = escapeHtml(String(s.id));
            const connected = !!s.connected;
            return (
              '<div class="cli-mcp-item" data-mcp="' +
              id +
              '"><span class="cli-mcp-name">' +
              escapeHtml(String(s.name)) +
              ' <em>' +
              id +
              '</em></span><span class="cli-mcp-state' +
              (connected ? ' on' : '') +
              '">' +
              (connected ? '已连接 · ' + Number(s.tools || 0) + ' 工具' : '未连接') +
              '</span><span class="cli-mcp-transport">' +
              escapeHtml(String(s.transport)) +
              '</span><button type="button" class="btn ghost" data-mcp-connect="' +
              id +
              '" data-on="' +
              (connected ? '1' : '0') +
              '">' +
              (connected ? '断开' : '连接') +
              '</button><button type="button" class="btn ghost" data-mcp-toggle="' +
              id +
              '" data-on="' +
              (s.enabled !== false ? '1' : '0') +
              '">' +
              (s.enabled !== false ? '停用' : '启用') +
              '</button><button type="button" class="btn ghost" data-mcp-remove="' +
              id +
              '">删除</button></div>'
            );
          })
          .join('')
      : '<span class="muted">未添加外部 MCP 连接。填写下方表单添加后，再点「连接」才会建立会话。</span>';

    host.querySelectorAll('[data-mcp-connect]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r =
          btn.dataset.on === '1'
            ? await omni.cliMcpDisconnect(btn.dataset.mcpConnect)
            : await omni.cliMcpConnect(btn.dataset.mcpConnect);
        toast(
          r?.ok
            ? btn.dataset.on === '1'
              ? '连接已断开'
              : '已连接，工具已加入命令目录'
            : '操作失败：' + String(r?.msg || '请检查服务器'),
        );
        void renderCliMcpList();
      });
    });
    host.querySelectorAll('[data-mcp-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const enabled = btn.dataset.on !== '1';
        const r = await omni.cliMcpToggle(btn.dataset.mcpToggle, enabled);
        toast(r?.ok ? (enabled ? '连接已启用' : '连接已停用') : '开关失败');
        void renderCliMcpList();
      });
    });
    host.querySelectorAll('[data-mcp-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await omni.cliMcpRemove(btn.dataset.mcpRemove);
        toast(r?.ok ? '连接已删除' : '删除失败');
        void renderCliMcpList();
      });
    });
  } catch (e) {
    host.innerHTML =
      '<span class="muted">MCP 列表读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }

  const transportSel = $('mcpNewTransport');
  if (transportSel && !transportSel.dataset.bound) {
    transportSel.dataset.bound = '1';
    transportSel.addEventListener('change', syncMcpFormFields);
    syncMcpFormFields();
  }
  const addBtn = $('mcpAddBtn');
  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = '1';
    addBtn.addEventListener('click', async () => {
      const raw = {
        id: ($('mcpNewId')?.value || '').trim(),
        name: ($('mcpNewName')?.value || '').trim(),
        transport: transportSel?.value || 'stdio',
      };
      if (raw.transport === 'stdio') {
        raw.command = ($('mcpNewCommand')?.value || '').trim();
        raw.args = ($('mcpNewArgs')?.value || '').trim().split(/\s+/).filter(Boolean);
        raw.trusted = !!$('mcpNewTrusted')?.checked;
      } else {
        raw.url = ($('mcpNewUrl')?.value || '').trim();
      }
      const r = await omni.cliMcpAdd(raw);
      toast(
        r?.ok ? '连接已添加，请点「连接」建立会话' : '添加失败：' + String(r?.msg || '请检查配置'),
      );
      if (r?.ok) {
        for (const key of ['mcpNewId', 'mcpNewName', 'mcpNewCommand', 'mcpNewArgs', 'mcpNewUrl']) {
          const input = $(key);
          if (input) input.value = '';
        }
        const trustBox = $('mcpNewTrusted');
        if (trustBox) trustBox.checked = false;
      }
      void renderCliMcpList();
    });
  }
}

/** P5 安全总闸 + 本机审计复核：全部走真实 IPC，不伪造状态。 */
/** 学术增强开关：默认关，展示外发域名清单，写操作经主进程守卫。 */
async function renderScholarSetting() {
  const stateEl = $('scholarState');
  if (!stateEl) return;
  if (!window.omnibox || typeof omni.scholarStatus !== 'function') {
    stateEl.textContent = 'Web 演示：学术增强仅在桌面端可用';
    return;
  }
  try {
    const s = await omni.scholarStatus();
    stateEl.textContent = s?.enabled
      ? '已开启 · 仅查询词/DOI 外发，独立会话，审计只记归因'
      : '关闭（零外发）· 仅本机识别与缓存可用';
    const liveBadge = $('scholarBadge');
    if (liveBadge) liveBadge.hidden = !s?.enabled;
    const on = $('scholarOn');
    const off = $('scholarOff');
    if (on && !on.dataset.bound) {
      on.dataset.bound = '1';
      on.addEventListener('click', async () => {
        const r = await omni.scholarEnable(true);
        toast(r?.ok ? '学术增强已开启（仅白名单域名）' : '开启失败');
        void renderScholarSetting();
      });
    }
    if (off && !off.dataset.bound) {
      off.dataset.bound = '1';
      off.addEventListener('click', async () => {
        const r = await omni.scholarEnable(false);
        toast(r?.ok ? '学术增强已关闭：零外发' : '关闭失败');
        void renderScholarSetting();
      });
    }
    const openLib = $('openLibraryBtn');
    if (openLib && !openLib.dataset.bound) {
      openLib.dataset.bound = '1';
      openLib.addEventListener('click', () => {
        void refreshLibrary();
        openDrawer('library');
      });
    }
    const openWb = $('openWorkbenchBtn');
    if (openWb && !openWb.dataset.bound) {
      openWb.dataset.bound = '1';
      openWb.addEventListener('click', () => openDrawer('workbench'));
    }
    // C8：审计列表只展示归因字段，不展示查询词/DOI 原文
    const auditBox = $('scholarAuditList');
    if (auditBox && typeof omni.scholarAudit === 'function') {
      try {
        const a = await omni.scholarAudit(20);
        const events = (a?.events || []).slice().reverse();
        auditBox.innerHTML = events.length
          ? events
              .map(
                (e) =>
                  '<div class="cli-audit-item"><span class="cli-audit-time">' +
                  escapeHtml(
                    String(e.at || '')
                      .replace('T', ' ')
                      .slice(0, 19),
                  ) +
                  '</span><span class="cli-audit-event">' +
                  escapeHtml(e.event || '') +
                  '</span><span class="cli-audit-detail">' +
                  escapeHtml(e.host || '') +
                  (e.reason ? ' · ' + escapeHtml(e.reason) : '') +
                  '</span></div>',
              )
              .join('')
          : '<span class="muted">' +
            (s?.enabled ? '尚无外发记录' : '当前零外发，无审计记录') +
            '</span>';
      } catch (e) {
        auditBox.innerHTML =
          '<span class="muted">审计读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
      }
    }
    const rollbackBtn = $('scholarRollbackBtn');
    if (rollbackBtn && !rollbackBtn.dataset.bound) {
      rollbackBtn.dataset.bound = '1';
      rollbackBtn.addEventListener('click', () => {
        openModal({
          title: '一键回滚到零外发',
          bodyHTML: '<p>将立即关闭学术增强并停止一切外发。本地文献库、笔记与问答不受影响。</p>',
          okText: '确认回滚',
          onSubmit: () => {
            void (async () => {
              try {
                const r = await omni.scholarRollback();
                toast(r?.ok ? '已回滚到纯本地态（零外发）' : '回滚失败');
                void renderScholarSetting();
              } catch (e) {
                toast('回滚失败：' + String(e?.message || e));
              }
            })();
          },
        });
      });
    }
  } catch (e) {
    stateEl.textContent = '学术状态读取失败：' + String(e?.message || e);
  }
}

async function renderCliSecurity() {
  const stateBox = $('cliSecurityState');
  const auditBox = $('cliAuditList');
  void renderScholarSetting();
  if (!stateBox && !auditBox) return;
  if (!window.omnibox || typeof omni.cliSecurityState !== 'function') {
    if (stateBox)
      stateBox.innerHTML = '<span class="muted">Web 演示：安全总闸仅在桌面端可用</span>';
    if (auditBox)
      auditBox.innerHTML = '<span class="muted">Web 演示：本机审计仅在桌面端可用</span>';
    return;
  }
  try {
    const [sec, audit, verify, stats] = await Promise.all([
      omni.cliSecurityState(),
      typeof omni.cliAudit === 'function'
        ? omni.cliAudit(30)
        : Promise.resolve({ entries: [] }),
      typeof omni.cliAuditVerify === 'function'
        ? omni.cliAuditVerify()
        : Promise.resolve(null),
      typeof omni.cliAuditStats === 'function'
        ? omni.cliAuditStats()
        : Promise.resolve(null),
    ]);
    if (stateBox) {
      const rolled = !!(sec && sec.rolledBack);
      const restricted = !!(sec && sec.restricted);
      const pluginsOn = !!(sec && sec.plugins);
      const mcpOn = !!(sec && sec.mcpClient);
      stateBox.innerHTML =
        '<div class="cli-security-flags' +
        (rolled ? ' rolled' : '') +
        '">' +
        '<span class="cli-flag' +
        (pluginsOn ? ' on' : '') +
        '">插件 ' +
        (pluginsOn ? '开' : '关') +
        '</span>' +
        '<span class="cli-flag' +
        (mcpOn ? ' on' : '') +
        '">外部 MCP ' +
        (mcpOn ? '开' : '关') +
        '</span>' +
        (rolled
          ? '<span class="cli-flag rolled">已回滚到纯本地态</span>'
          : restricted
            ? '<span class="cli-flag limited">上限 · ' +
              escapeHtml(String(sec?.capabilityLabel || '')) +
              '</span>'
            : '<span class="cli-flag">正常</span>') +
        '<span class="cli-audit-count">' +
        Number(sec?.auditCount || 0) +
        ' 条审计</span>' +
        '</div>';
    }
    if (auditBox) {
      const entries = Array.isArray(audit?.entries) ? audit.entries : [];
      auditBox.innerHTML = entries.length
        ? entries
            .map((e) => {
              const t = e.at ? new Date(Number(e.at)).toLocaleString() : '—';
              const src = e.source ? ' · ' + escapeHtml(String(e.source)) : '';
              const app = e.app ? ' · ' + escapeHtml(String(e.app)) : '';
              const ok = e.ok === false ? '失败' : e.ok === true ? '成功' : '';
              return (
                '<div class="cli-audit-item">' +
                '<span class="cli-audit-time">' +
                escapeHtml(t) +
                '</span><span class="cli-audit-event">' +
                escapeHtml(String(e.event || '')) +
                '</span><span class="cli-audit-detail">' +
                escapeHtml(String(e.cmd || '')) +
                app +
                src +
                (ok ? ' · ' + ok : '') +
                '</span></div>'
              );
            })
            .join('')
        : '<span class="muted">暂无审计记录。执行命令后，归因会留在本机。</span>';
    }
    const healthBox = $('cliAuditHealth');
    if (healthBox) {
      if (!verify) {
        healthBox.innerHTML = '<span class="muted">Web 演示：完整性校验仅在桌面端可用</span>';
      } else {
        const healthy = verify.ok === true;
        const checked = Number(verify.checked || 0);
        const legacy = Number(verify.legacy || 0);
        const issues = Number(verify.issueCount || 0);
        const label = healthy
          ? legacy > 0
            ? '链完整 · 含 ' + legacy + ' 条旧版记录'
            : '链完整 · ' + checked + ' 条已校验'
          : '发现 ' + issues + ' 处异常';
        const first =
          Array.isArray(verify.issues) && verify.issues.length ? verify.issues[0] : null;
        healthBox.innerHTML =
          '<span class="cli-audit-health ' +
          (healthy ? 'ok' : 'bad') +
          '">' +
          escapeHtml(label) +
          '</span>' +
          (first
            ? '<span class="cli-audit-issue">首个异常：第 ' +
              escapeHtml(String(first.line || 0)) +
              ' 行 · ' +
              escapeHtml(String(first.code || '')) +
              '</span>'
            : '') +
          (stats
            ? '<span class="cli-audit-stats">事件 ' +
              Number(stats.total || 0) +
              ' · 失败 ' +
              Number(stats.failures || 0) +
              '</span>'
            : '');
      }
    }
  } catch (e) {
    if (stateBox)
      stateBox.innerHTML =
        '<span class="muted">安全状态读取失败：' + escapeHtml(String(e?.message || e)) + '</span>';
  }

  // 按钮接线按 dataset 守卫，避免每次重渲染重复绑定。
  const bind = (id, handler) => {
    const btn = $(id);
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', handler);
    }
  };
  const afterSecurityChange = () => {
    void renderCliSecurity();
    void renderCliPluginList();
    void renderCliMcpList();
    void refreshAiCliPanel();
  };
  bind('cliRollbackBtn', async () => {
    const r = await omni.cliRollback();
    toast(r?.ok ? '已回滚到纯本地态：插件与外部 MCP 全部停用' : '回滚失败');
    afterSecurityChange();
  });
  bind('cliRollbackWriteBtn', async () => {
    const r = await omni.cliRollback('no-user-write');
    toast(r?.ok ? '已限制到沙箱写入及以下' : '回滚失败');
    afterSecurityChange();
  });
  bind('cliRollbackReadBtn', async () => {
    const r = await omni.cliRollback('read-only');
    toast(r?.ok ? '已仅保留只读命令' : '回滚失败');
    afterSecurityChange();
  });
  bind('cliRestoreBtn', async () => {
    const req = await omni.cliRestoreRequest();
    if (!req?.ok) {
      toast('获取恢复凭据失败');
      return;
    }
    openModal({
      title: req.label || '确认恢复',
      bodyHTML:
        '<p>' +
        escapeHtml(String(req.note || '')) +
        '</p><p class="muted">此确认一次性有效，5 分钟内未确认自动作废；取消或关闭弹窗不会改变当前设置。</p>',
      okText: '确认恢复',
      onSubmit: () => {
        // 异步 RPC 期间阻止弹窗自动关闭，成功后由这里统一收尾。
        void (async () => {
          const r = await omni.cliRestore({
            token: req.token,
            confirm: true,
            scope: req.scope,
          });
          if (r?.ok) {
            closeModal();
            toast(r.note || '已恢复');
            afterSecurityChange();
          } else {
            toast('恢复失败：' + String(r?.msg || r?.code || '未知错误'));
          }
        })();
        return false;
      },
    });
  });
  bind('cliAuditClearBtn', async () => {
    const r = await omni.cliAuditClear();
    toast(r?.ok ? '本机审计已清空' : '清空失败');
    void renderCliSecurity();
  });
  bind('cliAuditVerifyBtn', () => {
    void renderCliSecurity();
  });
  bind('cliAuditExportBtn', async () => {
    if (typeof omni.cliAuditExport !== 'function') {
      toast('Web 演示：导出仅在桌面端可用');
      return;
    }
    const r = await omni.cliAuditExport();
    if (!r?.ok || !r.text) {
      toast(r?.ok ? '暂无可导出的审计记录' : '导出失败');
      return;
    }
    // 用户显式点击才生成文件；内容只含本机归因字段，不上传、不联网。
    const url = URL.createObjectURL(new Blob([r.text], { type: 'application/x-ndjson' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = String(r.filename || 'minibrowser-cli-audit.jsonl');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(
      '已导出 ' +
        Number(r.count || 0) +
        ' 条本机审计 · sha256 ' +
        String(r.sha256 || '').slice(0, 12),
    );
  });
}

/** 工作模式面板开着时刷新命令状态条，用于回滚/恢复后同步徽标。 */
function refreshAiCliPanel() {
  if (aiCliPanelShown) void renderAiCliPanel();
}

function renderSettingsPanel(body) {
  const engineOptions = Object.keys(allEngines())
    .map((key) => {
      const e = allEngines()[key];
      return `<option value="${key}" ${state.settings.engine === key ? 'selected' : ''}>${e.name}${e.custom ? '（自定义）' : ''}</option>`;
    })
    .join('');

  body.innerHTML = `
    <div class="panel-head">
      <h2>设置</h2>
      <span class="sub" id="settingsBuild"></span>
      <button class="icon-btn" id="panelClose" type="button" title="关闭" aria-label="关闭">×</button>
    </div>

    <div class="set-toolbar">
      <div class="set-search">
        <input id="settingsSearch" type="search" placeholder="搜索设置项，如 代理 / 密码 / PDF" autocomplete="off" spellcheck="false" aria-label="搜索设置项">
        <span class="set-count" id="settingsCount"></span>
        <div class="set-cat-pick">
          <button type="button" class="set-cat-menu-btn" id="settingsCatMenuBtn" title="选择设置分类" aria-haspopup="menu" aria-expanded="false" aria-controls="settingsCatMenu">
            <span id="settingsCatBtnLabel">分类</span><span class="set-cat-caret" aria-hidden="true">▾</span>
          </button>
          <div class="set-cat-menu" id="settingsCatMenu" role="menu" aria-label="设置分类" hidden></div>
        </div>
      </div>
      <div class="set-cats" id="settingsCats"></div>
    </div>
    <div class="set-cat-desc" id="settingsDesc"></div>
    <div id="settingsGroups"></div>
    <div class="set-empty" id="settingsEmpty" hidden>没有匹配的设置项，试试别的关键词或清空搜索。</div>

    <div class="set-group">
      <h3>外观</h3>
      <div class="set-row">
        <div class="lbl">主题<small>深色适合夜间浏览，浅色适合白天</small></div>
        <div class="seg">
          <button type="button" data-theme-set="light" class="${state.settings.theme === 'light' ? 'on' : ''}">浅色</button>
          <button type="button" data-theme-set="dark" class="${state.settings.theme === 'dark' ? 'on' : ''}">深色</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">配色主题<small id="skinCur">换一套主色，深色 / 浅色各自保留。当前：${SKINS[state.settings.skin].name}</small></div>
        <div class="skin-seg" role="group" aria-label="配色主题">
          ${Object.entries(SKINS)
            .map(
              ([id, s]) =>
                `<button type="button" data-skin-set="${id}" class="${state.settings.skin === id ? 'on' : ''}" aria-pressed="${state.settings.skin === id}"><span class="skin-dots"><i style="background:${s.sw1}"></i><i style="background:${s.sw2}"></i></span>${s.name}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">标签栏布局<small>左侧布局适合宽屏和大量标签；组头与拖拽在两种布局下都可用</small></div>
        <div class="seg">
          <button type="button" data-tab-layout="horizontal" class="${state.settings.tabLayout === 'horizontal' ? 'on' : ''}">顶部</button>
          <button type="button" data-tab-layout="vertical" class="${state.settings.tabLayout === 'vertical' ? 'on' : ''}">左侧</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">动效强度<small>完整＝现状；精简＝去掉装饰动画；关闭＝停掉起始页粒子循环（最省电，不影响功能）</small></div>
        <div class="seg" id="motionSeg">
          <button type="button" data-motion-set="full" class="${readMotionLevel() === 'full' ? 'on' : ''}">完整</button>
          <button type="button" data-motion-set="lite" class="${readMotionLevel() === 'lite' ? 'on' : ''}">精简</button>
          <button type="button" data-motion-set="off" class="${readMotionLevel() === 'off' ? 'on' : ''}">关闭</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">起始页风格<small>品牌态＝完整装饰；效率态＝收敛装饰、突出输入与工作区，随时可切回</small></div>
        <div class="seg" id="vibeSeg">
          <button type="button" data-vibe-set="brand" class="${readVibe() === 'brand' ? 'on' : ''}">品牌态</button>
          <button type="button" data-vibe-set="focus" class="${readVibe() === 'focus' ? 'on' : ''}">效率态</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>浏览</h3>
      <div class="set-row">
        <div class="lbl">默认搜索引擎<small>地址栏输入关键词时使用</small></div>
        <select id="engineSelect">${engineOptions}</select>
      </div>
      <div class="set-row">
        <div class="lbl">在新标签页打开链接<small>作用于起始页快捷入口、书签与历史列表；网页内部链接由站点自身决定。</small></div>
        <label class="switch">
          <input type="checkbox" id="openNewToggle" ${state.settings.openInNew ? 'checked' : ''}>
          <span></span>
        </label>
      </div>
      <div class="set-row col" id="suggestRow">
        <div class="lbl">联网搜索建议<small>默认关闭：地址栏只从本机历史 / 书签 / 已开标签联想，不发任何网络请求。开启后需填写自建建议服务地址（https 或本机），输入词经主进程代理查询，点选仍走你选的搜索引擎。</small></div>
        <label class="switch">
          <input type="checkbox" id="suggestToggle">
          <span></span>
        </label>
        <input id="suggestEndpoint" type="text" placeholder="建议服务地址，如 https://api.example.com/suggest?q=%s" spellcheck="false" aria-label="建议服务地址">
        <div class="set-hint" id="suggestStatus">未启用 · 完全离线</div>
      </div>
      <div class="set-row col">
        <div class="lbl">自定义搜索引擎<small>搜索地址用 %s 表示关键词（如 https://zh.wikipedia.org/wiki/%s）；前缀别名用于地址栏快捷切换（如 wk 维基）。</small></div>
        <div id="customEngineList" class="ce-list"></div>
        <form id="customEngineForm" class="ce-form" autocomplete="off">
          <input id="ceName" type="text" placeholder="名称，如 维基" maxlength="20">
          <input id="ceQuery" type="text" placeholder="搜索地址，含 %s" spellcheck="false">
          <input id="ceAlias" type="text" placeholder="别名(可选)，如 wk" maxlength="10">
          <button type="submit" class="btn">添加</button>
        </form>
      </div>
    </div>

    <div class="set-group">
      <h3>去广告</h3>
      <div class="set-row">
        <div class="lbl">网页广告过滤<small id="adblockState">读取中…</small></div>
        <label class="switch">
          <input type="checkbox" id="adblockToggle" checked>
          <span></span>
        </label>
      </div>
      <div class="set-row">
        <div class="lbl">当前站点<small id="adblockSiteHint">打开任意网站即自动生效，可单独关闭。</small></div>
        <button class="btn" id="adblockSiteBtn" type="button">关闭本站点</button>
      </div>
      <div class="set-row">
        <div class="lbl">规则与统计<small id="adblockStats">读取中…</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" id="adblockHitsBtn" type="button">拦截记录</button>
          <button class="btn ghost" id="adblockRollbackBtn" type="button">回退规则</button>
        </div>
      </div>
      <div class="set-row col rules-row" data-row="custom-rules">
        <div class="lbl">自定义规则<small>每行一条，支持 ||domain^ / ##.选择器 / @@ 例外。保存后重新加载页面生效。</small></div>
        <textarea id="adblockCustom" rows="4" placeholder="||ads.example.com^&#10;##.my-ad" style="width:100%;padding:6px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px;font-family:monospace;resize:vertical;box-sizing:border-box"></textarea>
        <div class="set-actions">
          <button class="btn" id="adblockCustomSave" type="button">保存规则</button>
          <button class="btn ghost" id="adblockResetBtn" type="button">恢复内置</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">订阅规则源<small>可选，填 http(s) 地址后手动更新；默认不自动联网。支付 / 网银类站点始终不过滤。</small></div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input id="adblockSource" type="text" placeholder="https://.../easylist.txt" style="width:170px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <button class="btn" id="adblockUpdateBtn" type="button">更新</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>网络</h3>
      <div class="set-row">
        <div class="lbl">代理服务器<small>留空跟随系统代理。例：http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。保存后立即生效，重新加载页面即可。</small></div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input id="proxyInput" type="text" placeholder="http://127.0.0.1:7890" style="width:170px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <button class="btn" id="proxySave" type="button">保存</button>
          <button class="btn ghost" id="proxyClear" type="button">清除</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">当前生效<small id="proxyState">读取中…</small></div>
      </div>
      <div class="set-row">
        <div class="lbl">自动配置<small>只扫描 127.0.0.1 / ::1 的常见代理端口，并用目标域名验证是否真能连通；不会连接外部代理服务，也不会内置任何网络通道。</small></div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input id="autoProxyTarget" type="text" placeholder="目标域名，如 tripo3d.ai" style="width:170px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--text)"><input type="checkbox" id="autoProxyOnStart"> 启动时自动配置</label>
          <button class="btn" id="autoProxyBtn" type="button">自动配置</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">智能分流<small>只让清单内的站点走代理，其余直连。关闭后所有站点都走代理（不需要逐个添加域名）。</small></div>
        <label class="switch">
          <input type="checkbox" id="proxySplit" checked>
          <span></span>
        </label>
      </div>
      <div class="set-row col proxy-hosts-row" data-row="proxy-hosts">
        <div class="lbl">走代理的域名<small>在内置清单之外追加：每行或逗号分隔一个域名，子域自动生效（例：example.com）。保存后立即重建分流规则；清空即回到内置清单。仅添加你已具备合法访问条件的站点。</small></div>
        <div class="set-actions">
          <textarea id="proxyHosts" rows="3" placeholder="example.com" style="width:100%;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px;resize:vertical;box-sizing:border-box"></textarea>
          <button class="btn" id="proxyHostsSave" type="button">保存域名</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">合规提示<small>本浏览器只提供网络配置界面，不内置、不提供任何代理服务或网络通道。请仅在你已具备合法合规的访问条件（例如境外网络环境、企业合规跨境专线）时使用，并遵守所在地区法律法规。</small></div>
      </div>
    </div>

    <div class="set-group">
      <h3>快捷键</h3>
      <div class="set-row">
        <div class="kbd-list">
          <div><span class="kbd">Ctrl</span>+<span class="kbd">T</span> 新建标签</div>
          <div><span class="kbd">Ctrl</span>+<span class="kbd">W</span> 关闭标签</div>
          <div><span class="kbd">Ctrl</span>+<span class="kbd">L</span> 聚焦地址栏</div>
          <div><span class="kbd">Ctrl</span>+<span class="kbd">R</span> 刷新页面</div>
          <div><span class="kbd">Alt</span>+<span class="kbd">←</span> 后退</div>
          <div><span class="kbd">Alt</span>+<span class="kbd">→</span> 前进</div>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>数据</h3>
      <div class="set-row">
        <div class="lbl">本地存储<small>标签页、书签、历史、设置与快捷入口全部保存在本机 localStorage，不会上传到服务器。</small></div>
      </div>
      <div class="set-row">
        <div class="lbl">匿名使用统计<small id="usageStatsHint">默认关闭。开启后只在本机累计打开次数、活跃天数与模块使用频次，不含网址、标题、正文或任何内容数据。</small></div>
        <label class="switch"><input type="checkbox" id="usageStatsEnabled" aria-label="开启匿名使用统计"><span></span></label>
      </div>
      <div class="set-row">
        <div class="lbl">统计上报端点<small>可留空。留空 = 只在本机累计，一个字节都不外发；只能填 https 或本机地址，开启后每 20 小时最多自动上报一次。</small></div>
        <div class="set-actions">
          <input id="usageStatsEndpoint" type="url" placeholder="https://your-domain.example/api/usage" spellcheck="false" aria-label="统计上报端点">
          <button class="btn" id="usageStatsSave" type="button">保存</button>
          <button class="btn ghost" id="usageStatsFlush" type="button">立即上报</button>
        </div>
        <div class="sub" id="usageStatsState">读取中…</div>
      </div>
      <div class="set-row">
        <div class="lbl">本机统计<small>清空后计数归零，开关与端点保持不变。</small></div>
        <button class="btn ghost" id="usageStatsClearBtn" type="button">清空统计</button>
      </div>
      <button class="full-btn danger" id="resetShortcuts" type="button">恢复默认快捷入口</button>
    </div>

    <div class="set-group">
      <h3>工具</h3>
      <div class="set-row">
        <div class="lbl">网络诊断<small>对当前网页做代理分流判定与常见网络错误归因。</small></div>
        <button class="btn" id="toolDiagnose" type="button">诊断当前页</button>
      </div>
      <div class="set-row">
        <div class="lbl">截图当前页<small>把当前网页渲染成图片并在弹窗查看 / 下载。</small></div>
        <button class="btn" id="toolScreenshot" type="button">截图</button>
      </div>
    </div>

    <div class="set-group">
      <h3>安全</h3>
      <div class="set-row">
        <div class="lbl">本地信誉防护<small id="reputationState">读取中…</small></div>
        <div class="seg">
          <button type="button" data-rep-level="off" id="repLevelOff">关闭</button>
          <button type="button" data-rep-level="standard" id="repLevelStandard">标准</button>
          <button type="button" data-rep-level="strict" id="repLevelStrict">严格</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">拦截记录<small id="reputationStats">读取中…</small></div>
        <button class="btn" id="reputationCheckBtn" type="button">检测当前网址</button>
      </div>
      <div class="set-row col">
        <div class="lbl">误报放行<small>确认安全的域名加入后永久放行（含其子域）。</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="reputationAllowInput" type="text" placeholder="example.com" aria-label="要放行的域名" style="flex:1;min-width:160px;padding:6px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px;box-sizing:border-box" />
          <button class="btn" id="reputationAllowBtn" type="button">加入放行</button>
        </div>
        <div id="reputationAllowList" class="ce-list" style="margin-top:8px"></div>
      </div>
      <div class="set-row col">
        <div class="lbl">自维护信誉名单<small>每行一个域名，可附类别（phishing / malware / scam / suspicious）。导入后立即生效，名单只存在本机。</small></div>
        <textarea id="reputationCustom" rows="3" placeholder="bad-site.example phishing" style="width:100%;padding:6px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px;font-family:monospace;resize:vertical;box-sizing:border-box"></textarea>
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button class="btn" id="reputationImportBtn" type="button">导入名单</button>
          <button class="btn" id="reputationAddCustomBtn" type="button">添加单条</button>
          <button class="btn ghost" id="reputationResetBtn" type="button">恢复默认</button>
        </div>
        <div id="reputationCustomList" class="ce-list" style="margin-top:8px"></div>
      </div>
      <div class="set-row">
        <div class="lbl">工作方式<small>完全本地判定：内置哈希名单 + 启发式（品牌仿冒 / 同形异义 / 高风险后缀），不向任何服务器查询网址，也不上传浏览记录。</small></div>
      </div>
    </div>

    <div class="set-group">
      <h3>更新 <span id="updateBadge" class="store-managed-hide" hidden style="margin-left:8px;padding:1px 9px;border-radius:999px;background:var(--accent);color:#fff;font-size:11px;font-weight:700;vertical-align:middle">有更新</span></h3>
      <div class="set-row">
        <div class="lbl">当前版本<small id="updateCurrent">读取中…</small></div>
      </div>
      <div class="set-row" id="storeUpdateNote" hidden>
        <div class="lbl">更新方式<small>应用更新由 Microsoft Store 管理；请在商店的「库」页面检查更新。此处不读取更新源、不下载安装包。</small></div>
      </div>
      <div class="set-row store-managed-hide">
        <div class="lbl">更新源<small>latest.json 地址。默认本机通道（同机构建自动可见）；可改为 http(s) 静态托管地址实现远程更新。</small></div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input id="updateSource" type="text" placeholder="file://…/latest.json 或 https://…/latest.json" style="width:230px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <button class="btn" id="updateSourceSave" type="button">保存</button>
        </div>
      </div>
      <div class="set-row store-managed-hide">
        <div class="lbl">状态<small id="updateStatus">未检查</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" id="updateCheck" type="button">自检更新</button>
          <button class="btn primary" id="updateApply" type="button" hidden>立即更新</button>
        </div>
      </div>
      <div class="set-row store-managed-hide">
        <div class="lbl">启动自检<small>每次启动约 3 秒后自动检查一次；只有发现新构建才弹窗，检查失败静默不打扰。</small></div>
      </div>
      <div class="set-row store-managed-hide" id="updateSkipRow" hidden>
        <div class="lbl">提醒设置<small id="updateSkipHint"></small></div>
        <button class="btn ghost" id="updateResumeBtn" type="button">恢复提醒</button>
      </div>
    </div>

    <div class="set-group">
      <h3>密码保险库<span id="vaultSection" aria-hidden="true"></span></h3>
      <div class="set-row">
        <div class="lbl">状态<small id="vaultState">读取中…</small></div>
        <button class="btn" id="vaultToggle" type="button">解锁</button>
      </div>
      <div class="set-row">
        <div class="lbl">自动锁定<small>解锁后闲置超过该时长即丢弃内存密钥。</small></div>
        <select id="vaultAutoLock" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <option value="60000">1 分钟</option>
          <option value="300000">5 分钟</option>
          <option value="600000">10 分钟</option>
          <option value="1800000">30 分钟</option>
          <option value="0">不自动锁定</option>
        </select>
      </div>
      <div class="set-row col">
        <div class="lbl">已保存的登录<small>主密码经 scrypt 派生密钥，条目用 AES-256-GCM 加密，密码永不明文落盘；列表不展示密码。</small></div>
        <div id="vaultList" class="ce-list"></div>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
          <button class="btn" id="vaultAdd" type="button">新增登录</button>
          <button class="btn ghost" id="vaultDestroy" type="button">删除保险库</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">自动保存登录<small>仅在登录表单提交时读取一组账号密码，先弹询问条由你决定；确认后加密落盘。同站点同账号覆盖更新。改密页、跨站提交、风险站点不采集。</small></div>
        <select id="vaultAutoSave" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <option value="ask">每次询问（推荐）</option>
          <option value="silent">自动保存</option>
          <option value="off">关闭</option>
        </select>
      </div>
      <div class="set-row">
        <div class="lbl">自动填充<small>再进入同一站点且只有一条凭据、输入框为空时自动填入；多条不猜，仍点工具栏 🔑 选。仿冒站与风险站点一律拒绝。</small></div>
        <select id="vaultAutoFill" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <option value="on">开启</option>
          <option value="off">关闭</option>
        </select>
      </div>
    </div>

    <div class="set-group">
      <h3>站点权限</h3>
      <div class="set-row col">
        <div class="lbl">已记住的站点<small>网页请求摄像头、麦克风、通知、定位、剪贴板、MIDI 或屏幕共享时，允许 / 拒绝的选择会按站点记在这里。撤销后该站点下次访问会重新询问；关闭「记住我的选择」时不会写入这里。</small></div>
        <div id="sitePermList" class="ce-list"><div class="ce-empty">读取中…</div></div>
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button class="btn" id="sitePermRefresh" type="button">刷新</button>
          <button class="btn ghost danger" id="sitePermClear" type="button">全部清除</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>打印 / PDF</h3>
      <div class="set-row">
        <div class="lbl">打印当前页<small>工具栏 🖨 或 Ctrl+P。用 Chromium 自身排版引擎生成，可保存 PDF 或交给系统打印机。</small></div>
        <button class="btn" id="printOpen" type="button">打印当前页</button>
      </div>
      <div class="set-row">
        <div class="lbl">默认选项<small>每次打开打印面板时可再改，这里只设默认值。</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <select id="printPageSize" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
            <option value="A4">A4</option><option value="Letter">Letter</option>
            <option value="A3">A3</option><option value="A5">A5</option><option value="Legal">Legal</option>
          </select>
          <select id="printOrientation" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
            <option value="portrait">纵向</option><option value="landscape">横向</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">背景图形<small id="printBackgroundRow">默认打印背景色与图片。</small></div>
        <div class="seg">
          <button type="button" data-print-bg="on" id="printBgOn">打印</button>
          <button type="button" data-print-bg="off" id="printBgOff">不打印</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>AI 工作模式 · 插件</h3>
      <div class="set-row col">
        <div class="lbl">内置插件<small>随应用发布，不用安装。依赖本机软件的插件在未安装时会明确标注、无法调用；技能扫描只读本机技能清单，不执行技能内容。</small></div>
        <div id="cliBundledList" class="cli-plugin-list"><span class="muted">读取中…</span></div>
      </div>
      <div class="set-row col">
        <div class="lbl">本地提示词技能<small>只读扫描本机 SKILL.md 的名称与描述，只作为提示词上下文；不含执行权限，不能通过命令面板调用。越界路径会被跳过。</small></div>
        <div id="cliLocalSkillList" class="cli-plugin-list"><span class="muted">读取中…</span></div>
      </div>
      <div class="set-row col">
        <div class="lbl">本机技能包<small>清单只按 ID 开关代码里已审核的固定命令；导入文件不能写 target、preset 或 mutating。只读命令直跑，写沙箱命令仍要在工作模式面板里手动确认。</small></div>
        <div id="cliSkillPackList" class="cli-plugin-list"><span class="muted">读取中…</span></div>
        <div class="cli-skillpack-actions">
          <button type="button" id="cliSkillPackExport">导出清单</button>
          <button type="button" id="cliSkillPackImport">导入清单</button>
          <input type="file" id="cliSkillPackFile" accept="application/json,.json" hidden />
          <span id="cliSkillPackMsg" class="muted"></span>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">依赖安装<small>办公四件套需要 LibreOffice、本地语音需要隔离环境中的 faster-whisper。点「安装」在本机受控安装并自动重新探测；不上传任何数据，也不会执行模型给出的命令。</small></div>
        <div id="cliDepsList" class="cli-deps-list"><span class="muted">读取中…</span></div>
      </div>
      <div class="set-row col">
        <div class="lbl">本机插件<small>插件是放在用户数据 plugins 目录的命令预设包；只映射已白名单的本机命令，不执行脚本、不联网。写操作仍需在工作模式面板里手动确认。</small></div>
        <div id="cliPluginList" class="cli-plugin-list"><span class="muted">读取中…</span></div>
      </div>
    </div>

    <div class="set-group">
      <h3>AI 工作模式 · MCP</h3>
      <div class="set-row col">
        <div class="lbl">外部 MCP 工具<small>只连接你在这里显式添加并点「连接」的服务器，不自动发现、不自动连接。外部工具一律视为写操作进确认闸，返回内容只当数据、不当指令；stdio 进程拿不到桥令牌与 API Key。</small></div>
        <div id="cliMcpList" class="cli-mcp-list"><span class="muted">读取中…</span></div>
        <div class="cli-mcp-add">
          <input id="mcpNewId" type="text" maxlength="32" placeholder="id，如 notes" />
          <input id="mcpNewName" type="text" maxlength="60" placeholder="名称" />
          <select id="mcpNewTransport">
            <option value="stdio">stdio 进程</option>
            <option value="http">HTTP 服务</option>
          </select>
          <input id="mcpNewCommand" type="text" placeholder="命令（stdio），如 node" />
          <input id="mcpNewArgs" type="text" placeholder="参数，空格分隔（stdio）" />
          <input id="mcpNewUrl" type="text" placeholder="http(s) 地址（HTTP）" />
          <label id="mcpNewTrustWrap" class="set-inline"><input id="mcpNewTrusted" type="checkbox" />我信任此命令（stdio 自定义路径需勾选）</label>
          <button type="button" id="mcpAddBtn" class="btn ghost">添加连接</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>AI 工作模式 · 安全</h3>
      <div class="set-row col">
        <div class="lbl">外部来源总闸<small>回滚开关优先于单个插件/连接的启用状态：关掉后该来源立即不可见、不可执行；回滚到纯本地态时浏览器命令不受影响。也可只按能力收窄——保留只读或沙箱写入，拒绝更高等级命令。恢复必须二次确认，只有你能在这里操作，模型与外部工具都无法自行打开。</small></div>
        <div id="cliSecurityState" class="cli-security-state"><span class="muted">读取中…</span></div>
        <div class="cli-security-actions">
          <button type="button" id="cliRollbackBtn" class="btn ghost">一键回滚到纯本地</button>
          <button type="button" id="cliRollbackWriteBtn" class="btn ghost">限制到沙箱写入</button>
          <button type="button" id="cliRollbackReadBtn" class="btn ghost">仅保留只读命令</button>
          <button type="button" id="cliRestoreBtn" class="btn ghost">恢复（需二次确认）</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">学术增强<small id="scholarState">读取中…</small></div>
        <div class="seg">
          <button type="button" data-scholar="on" id="scholarOn">开</button>
          <button type="button" data-scholar="off" id="scholarOff">关（默认）</button>
        </div>
        <div class="muted">开启后仅向 api.crossref.org / api.openalex.org / export.arxiv.org / api.unpaywall.org / eutils.ncbi.nlm.nih.gov 发送查询词或 DOI，绝不含页面正文、Cookie 与令牌；学术请求走独立会话，不复用网页登录态。审计只记归因，可一键回滚到零外发。</div>
        <div class="cli-security-actions"><button type="button" id="openLibraryBtn" class="btn ghost">打开本地文献库（零外发）</button><button type="button" id="openWorkbenchBtn" class="btn ghost">打开学生工作台（四步综述）</button></div>
        <div class="lbl">学术外发审计<small>只记时间/事件/域名/结果，不记查询词、DOI 原文、正文与 Cookie；只存在本机、绝不外发。</small></div>
        <div id="scholarAuditList" class="cli-audit-list"><span class="muted">打开设置时读取…</span></div>
        <div class="cli-security-actions"><button type="button" id="scholarRollbackBtn" class="btn ghost">一键回滚到零外发</button></div>
      </div>
      <div class="set-row col">
        <div class="lbl">本机审计<small>只记录本机命令的归因（时间/事件/来源/应用/结果），不记命令正文与返回值，只存在这台设备上、绝不外发。链式摘要可检出篡改与截断；可显式导出 JSONL 供评审核对，也可随时清空。</small></div>
        <div id="cliAuditHealth" class="cli-audit-health-box"><span class="muted">完整性校验中…</span></div>
        <div id="cliAuditList" class="cli-audit-list"><span class="muted">读取中…</span></div>
        <div class="cli-security-actions">
          <button type="button" id="cliAuditVerifyBtn" class="btn ghost">重新校验完整性</button>
          <button type="button" id="cliAuditExportBtn" class="btn ghost">导出 JSONL</button>
          <button type="button" id="cliAuditClearBtn" class="btn ghost">清空本机审计</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>翻译</h3>
      <div class="set-row">
        <div class="lbl">划词翻译<small>选中网页文字即弹释义，完全本地词典、零网络请求、不上报选中内容。</small></div>
        <div class="seg">
          <button type="button" data-translate-selection="on" id="transSelOn">开</button>
          <button type="button" data-translate-selection="off" id="transSelOff">关</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">整页翻译<small id="translateState">读取中…</small></div>
      </div>
      <div class="set-row">
        <div class="lbl">翻译来源<small>默认「完全离线」，页面文本一个字都不外发。内置端点只听 127.0.0.1 且 POST 需 token；离线档是词典级替换，长句质量有限，配置上游后才由你自己的服务提供完整译文。</small></div>
        <div class="seg">
          <button type="button" data-translate-mode="off" id="transModeOff">完全离线</button>
          <button type="button" data-translate-mode="builtin" id="transModeBuiltin">内置端点</button>
          <button type="button" data-translate-mode="custom" id="transModeCustom">自定义端点</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">内置端点地址<small id="translateBuiltinState">读取中… · 每次启动更换 token，仅本机可访问。</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="translateBuiltinUrl" type="text" readonly placeholder="内置端点未就绪" style="flex:1;min-width:220px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12px">
          <button class="btn ghost" id="translateBuiltinCopy" type="button">复制地址</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">上游服务（仅内置端点生效）<small id="translateUpstreamState">关闭 = 完全离线词典。开启后整页翻译的文本会发往你填写的地址；http:// 只允许本机回环，外网段必须 https。</small></div>
        <div class="seg">
          <button type="button" data-upstream="off" id="transUpstreamOff">离线词典</button>
          <button type="button" data-upstream="on" id="transUpstreamOn">转发上游</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <select id="transUpstreamProtocol" style="padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
            <option value="libre">LibreTranslate 风格</option>
            <option value="openai">OpenAI 兼容 chat/completions</option>
          </select>
          <input id="transUpstreamUrl" type="url" placeholder="https://your-server/v1/chat/completions" style="flex:1;min-width:230px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <input id="transUpstreamKey" type="password" placeholder="API Key（可选；留空 = 不改动已保存的密钥）" style="flex:1;min-width:180px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <input id="transUpstreamModel" type="text" placeholder="模型名（OpenAI 兼容时必填）" style="flex:1;min-width:170px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <button class="btn" id="transUpstreamSave" type="button">保存上游配置</button>
          <button class="btn ghost" id="transUpstreamClearKey" type="button">清除密钥</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">自定义端点<small>来源选「自定义端点」时生效。留空 = 完全离线。支持 LibreTranslate 风格 POST {q, source, target}；http:// 只允许本机回环，外网段必须 https。</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="translateEndpoint" type="url" placeholder="留空；或 http://127.0.0.1:5000/translate" style="flex:1;min-width:220px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:12.5px">
          <button class="btn" id="translateEndpointSave" type="button">保存</button>
        </div>
      </div>
      <div class="set-row col">
        <div class="lbl">连通性测试<small id="translateTestState">只发送固定短句「Open settings」，不会读取或外发当前页面内容。</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn ghost" id="translateTestBtn" type="button">测试当前来源</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">当前页<small id="translatePageState">未翻译</small></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" id="translatePageBtn" type="button">翻译当前页</button>
          <button class="btn ghost" id="translateRestoreBtn" type="button">还原原文</button>
        </div>
      </div>
    </div>

    <div class="set-group">
      <h3>账号与档案</h3>
      <div class="set-row col">
        <div class="lbl">本地档案<small id="accountProfileHint">每个档案的书签、历史、设置互相隔离；默认档案沿用原有数据，不上传任何内容。</small></div>
        <div id="profileList" class="profile-list"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="profileNewName" type="text" placeholder="新档案名称（最多 20 字）" maxlength="20">
          <button class="btn" id="profileAddBtn" type="button">新建档案</button>
        </div>
      </div>
      <div class="set-row">
        <div class="lbl">云同步<small id="accountSyncHint">默认关闭。所有数据只在本机；未配置自建服务前不会发起任何网络请求。</small></div>
        <button class="btn ghost" id="accountSyncBtn" type="button">立即同步</button>
      </div>
    </div>

    <div class="set-group">
      <h3>稳定性与灰度</h3>
      <div class="set-row">
        <div class="lbl">匿名崩溃上报<small id="crashPolicyHint">本地留痕始终开启；外发默认关闭，只有勾选并配置端点后才会发送脱敏事件。</small></div>
        <label class="switch"><input type="checkbox" id="crashEnabled" aria-label="允许匿名崩溃上报"><span></span></label>
      </div>
      <div class="set-row col">
        <div class="lbl">上报端点<small>仅 https 或本机回路有效。留空 = 只在本机留痕，一个字节都不外发。</small></div>
        <div class="set-actions">
          <input id="crashEndpoint" type="url" placeholder="https://your-domain.example/api/crash" spellcheck="false" aria-label="崩溃上报端点">
          <button class="btn" id="crashSave" type="button">保存</button>
          <button class="btn ghost" id="crashFlush" type="button">立即上报</button>
        </div>
        <div class="sub" id="crashStatus">正在读取状态…</div>
      </div>
      <div class="set-row">
        <div class="lbl">本地崩溃记录<small id="crashRecordHint">明细只含版本、平台、原因、错误类名与灰度桶，不含网址或页面内容。</small></div>
        <div class="set-actions">
          <button class="btn ghost" id="crashDetailsBtn" type="button" hidden>查看记录</button>
          <button class="btn ghost" id="crashClearBtn" type="button">清空记录</button>
        </div>
      </div>
      <pre class="crash-detail" id="crashDetailList" hidden></pre>
      <div class="set-row col">
        <div class="lbl">灰度开关<small id="flagStatusHint">按安装 ID 稳定分桶；「自动」跟随灰度比例，用户选择优先。</small></div>
        <div class="flag-list" id="flagList"></div>
        <div class="set-actions">
          <button class="btn ghost" id="flagResetBtn" type="button">恢复默认分桶</button>
        </div>
      </div>
    </div>`;

  // 先重组分组（只移动 DOM，不删除任何控件），再绑定下方所有控件事件
  setupSettingsNav(body);
  wireP3Settings();
  wireUsageStatsSettings();

  $('panelClose').addEventListener('click', closeDrawer);

  body.querySelectorAll('[data-theme-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setTheme(btn.dataset.themeSet);
      body.querySelectorAll('[data-theme-set]').forEach((b) => {
        b.classList.toggle('on', b.dataset.themeSet === state.settings.theme);
      });
    });
  });

  body.querySelectorAll('[data-skin-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applySkin(btn.dataset.skinSet);
      body.querySelectorAll('[data-skin-set]').forEach((b) => {
        b.classList.toggle('on', b.dataset.skinSet === state.settings.skin);
        b.setAttribute('aria-pressed', String(b.dataset.skinSet === state.settings.skin));
      });
      toast('配色已切换：' + SKINS[state.settings.skin].name);
      const cur = body.querySelector('#skinCur');
      if (cur)
        cur.textContent =
          '换一套主色，深色 / 浅色各自保留。当前：' + SKINS[state.settings.skin].name;
    });
  });

  body.querySelectorAll('[data-tab-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.tabLayout = btn.dataset.tabLayout === 'vertical' ? 'vertical' : 'horizontal';
      applyTabLayout();
      body.querySelectorAll('[data-tab-layout]').forEach((b) => {
        b.classList.toggle('on', b.dataset.tabLayout === state.settings.tabLayout);
      });
      // 布局是"切了就该记住"的偏好：立即落盘，避免防抖窗口内退出导致回退
      persistNow();
    });
  });

  // V3：动效三档 + 双态——设备级偏好，只写 localStorage / 就地改 data 属性，不进档案快照
  body.querySelectorAll('[data-motion-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setMotionLevel(btn.dataset.motionSet);
      body.querySelectorAll('[data-motion-set]').forEach((b) => {
        b.classList.toggle('on', b.dataset.motionSet === readMotionLevel());
      });
      toast(
        '动效已切换到' + ({ full: '完整', lite: '精简', off: '关闭' }[readMotionLevel()] || ''),
      );
    });
  });
  body.querySelectorAll('[data-vibe-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setVibe(btn.dataset.vibeSet);
      body.querySelectorAll('[data-vibe-set]').forEach((b) => {
        b.classList.toggle('on', b.dataset.vibeSet === readVibe());
      });
      toast('已切换到' + (readVibe() === 'focus' ? '效率态' : '品牌态'));
    });
  });

  $('engineSelect').addEventListener('change', (e) => {
    if (!allEngines()[e.target.value]) return;
    state.settings.engine = e.target.value;
    saveState();
    toast('默认搜索引擎已更新');
    if (!$('startPage').hidden) renderStartPage();
  });

  // 自定义搜索引擎：渲染列表 + 增删
  const ceList = $('customEngineList');
  const renderCeList = () => {
    const list = state.settings.customEngines || [];
    if (!list.length) {
      ceList.innerHTML = '<span class="ce-empty">还没有自定义引擎</span>';
      return;
    }
    ceList.innerHTML = list
      .map(
        (e) => `
      <div class="ce-item" data-key="${escapeHtml(e.key)}">
        <span class="ce-name">${escapeHtml(e.name || e.key)}${e.alias ? ' · ' + escapeHtml(e.alias) : ''}</span>
        <span class="ce-q" title="${escapeHtml(e.query)}">${escapeHtml(e.query)}</span>
        <button class="ce-del" type="button" data-del="${escapeHtml(e.key)}" title="删除">×</button>
      </div>`,
      )
      .join('');
    ceList.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.del;
        state.settings.customEngines = (state.settings.customEngines || []).filter(
          (x) => x.key !== key,
        );
        if (state.settings.engine === key) state.settings.engine = 'bing';
        saveState();
        renderSettingsPanel(body); // 重渲染以同步下拉与列表
        toast('已删除自定义引擎');
      });
    });
  };
  renderCeList();

  $('customEngineForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('ceName').value.trim();
    const query = $('ceQuery').value.trim();
    const alias = $('ceAlias').value.trim().toLowerCase();
    if (!name || !query) {
      toast('请填写名称和搜索地址');
      return;
    }
    if (!/^https?:\/\//i.test(query) || !query.includes('%s')) {
      toast('搜索地址需以 http(s):// 开头且包含 %s');
      return;
    }
    if (alias && !/^[a-z0-9-]+$/i.test(alias)) {
      toast('别名只能含字母数字与连字符');
      return;
    }
    const key =
      'c_' +
        (alias || name)
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'c_' + Date.now();
    if (allEngines()[key] && !(state.settings.customEngines || []).some((x) => x.key === key)) {
      toast('该别名/名称已存在，请换一个');
      return;
    }
    if (
      alias &&
      aliasMap()[alias] &&
      !(state.settings.customEngines || []).some((x) => x.alias === alias)
    ) {
      // 仅当别名与已有冲突时提示（内置或自定义）
      toast('别名 ' + alias + ' 已被占用');
      return;
    }
    state.settings.customEngines = state.settings.customEngines || [];
    state.settings.customEngines.push({ key, name, query, alias });
    saveState();
    $('ceName').value = '';
    $('ceQuery').value = '';
    $('ceAlias').value = '';
    renderSettingsPanel(body);
    toast('已添加自定义引擎：' + name);
  });

  // 代理设置（仅 Electron 模式可用）
  const proxyInput = $('proxyInput');
  const proxyState = $('proxyState');
  const proxyHosts = $('proxyHosts');
  const proxySplit = $('proxySplit');
  const autoProxyTarget = $('autoProxyTarget');
  const autoProxyOnStart = $('autoProxyOnStart');
  const autoProxyBtn = $('autoProxyBtn');
  const parseHostsText = (text) =>
    String(text || '')
      .split(/[\s,;，；]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  const proxyLabel = (p) =>
    (p.effective
      ? p.proxyUrl
        ? '手动：' + p.effective
        : '环境变量：' + p.effective
      : '系统代理') + (p.effective && p.hostCount ? ' · 分流 ' + p.hostCount + ' 域' : '');

  if (IS_ELECTRON && proxyInput) {
    omni.getProxy()
      .then((p) => {
        proxyInput.value = p.proxyUrl || p.envProxy || '';
        if (proxyHosts) proxyHosts.value = (p.extraHosts || []).join('\n');
        if (proxySplit && typeof p.split === 'boolean') proxySplit.checked = p.split;
        if (autoProxyTarget) autoProxyTarget.value = p.auto?.target || (p.extraHosts || [])[0] || '';
        if (autoProxyOnStart) autoProxyOnStart.checked = p.auto?.enabled === true;
        proxyState.textContent = proxyLabel(p) + (p.auto?.enabled ? ' · 自动配置已开启' : '');
      })
      .catch(() => {
        proxyState.textContent = '读取失败';
      });

    /** withHosts=true 时把域名清单一起提交并重建 PAC；否则只改代理地址，保留已存域名 */
    const saveProxy = async (withHosts) => {
      const v = proxyInput.value.trim();
      const opts = { split: proxySplit ? proxySplit.checked : true };
      if (withHosts && proxyHosts) opts.extraHosts = parseHostsText(proxyHosts.value);
      if (withHosts && !v && (opts.extraHosts || []).length) {
        toast('请先填写代理服务器地址，否则分流规则不会生效');
        return null;
      }
      const r = await omni.setProxy(v, opts).catch(() => null);
      proxyState.textContent =
        r && r.ok
          ? (v ? '已生效：' + v : '已切回系统代理') +
            (r.hostCount && v ? ' · 分流 ' + r.hostCount + ' 域' : '')
          : '设置失败' + (r && r.error ? '：' + r.error : '');
      toast(
        r && r.ok
          ? withHosts
            ? '代理与分流域名已更新（重新加载页面生效）'
            : '代理已更新（重新加载页面生效）'
          : '代理设置失败',
      );
      return r;
    };

    $('proxySave').addEventListener('click', () => saveProxy(true));
    if ($('proxyHostsSave')) $('proxyHostsSave').addEventListener('click', () => saveProxy(true));
    $('proxyClear').addEventListener('click', async () => {
      proxyInput.value = '';
      const r = await omni.setProxy('', { split: proxySplit ? proxySplit.checked : true })
        .catch(() => null);
      proxyState.textContent = r && r.ok ? '已切回系统代理' : '清除失败';
      toast('已切回系统代理');
    });

    if (autoProxyBtn) autoProxyBtn.addEventListener('click', async () => {
      const target = autoProxyTarget ? autoProxyTarget.value.trim() : '';
      if (!target) { toast('请先填写目标域名'); return; }
      const oldText = autoProxyBtn.textContent;
      autoProxyBtn.disabled = true;
      autoProxyBtn.textContent = '检测中…';
      try {
        const r = await omni.setProxy('auto://detect', {
          split: proxySplit ? proxySplit.checked : true,
          extraHosts: proxyHosts ? parseHostsText(proxyHosts.value) : [],
          auto: { enabled: autoProxyOnStart ? autoProxyOnStart.checked : false, target },
        }).catch(() => null);
        if (r && r.ok && r.proxyUrl) {
          proxyInput.value = r.proxyUrl;
          if (proxyHosts) proxyHosts.value = (r.extraHosts || []).join('\n');
          proxyState.textContent = '已自动配置：' + r.proxyUrl + ' · ' + (r.latencyMs || 0) + 'ms · 分流 ' + (r.hostCount || 0) + ' 域';
          toast('自动配置成功：' + r.proxyUrl);
        } else {
          proxyState.textContent = '自动配置失败' + (r && r.error ? '：' + r.error : '');
          toast((r && r.error) || '未发现可用代理，请确认代理软件已启动且可访问目标站点');
        }
      } finally {
        autoProxyBtn.disabled = false;
        autoProxyBtn.textContent = oldText;
      }
    });
  } else if (proxyInput) {
    proxyInput.disabled = true;
    $('proxySave').disabled = true;
    $('proxyClear').disabled = true;
    if (proxyHosts) proxyHosts.disabled = true;
    if ($('proxyHostsSave')) $('proxyHostsSave').disabled = true;
    if (proxySplit) proxySplit.disabled = true;
    if (autoProxyTarget) autoProxyTarget.disabled = true;
    if (autoProxyOnStart) autoProxyOnStart.disabled = true;
    if (autoProxyBtn) autoProxyBtn.disabled = true;
    proxyState.textContent = '仅 Electron 模式可用';
  }

  // ---- 去广告设置（仅 Electron 模式：会话级请求拦截 + 内容视图注入） ----
  const abToggle = $('adblockToggle');
  const abHost = () => {
    const tab = (state.tabs || []).find((t) => t.id === state.activeId);
    try {
      return tab && /^https?:\/\//i.test(tab.url || '') ? new URL(tab.url).hostname : '';
    } catch {
      return '';
    }
  };
  if (IS_ELECTRON && abToggle && omni.adblockGet) {
    const abRefresh = async () => {
      const s = await omni.adblockGet().catch(() => null);
      if (!s) {
        $('adblockState').textContent = '读取失败';
        return;
      }
      abToggle.checked = s.enabled;
      $('adblockState').textContent = s.enabled ? '已开启 · 打开任意网站自动生效' : '已全局关闭';
      const st = s.stats;
      $('adblockStats').textContent =
        `URL 规则 ${st.url} 条 · DOM 规则 ${st.cssGlobal + st.cssByHost} 条 · 累计拦截 ${s.totalBlocked} 次 · v${s.version}`;
      $('adblockCustom').value = s.customRules || '';
      $('adblockSource').value = s.sourceUrl || '';
      const host = abHost();
      if (!host) {
        $('adblockSiteHint').textContent = '打开一个网页后可单独关闭该站点过滤';
        $('adblockSiteBtn').disabled = true;
      } else {
        const safe = s.safeHosts.some((p) => host === p || host.endsWith('.' + p));
        const off = safe || s.sitesDisabled.includes(host);
        $('adblockSiteBtn').disabled = safe;
        $('adblockSiteBtn').dataset.off = off ? '1' : '0';
        $('adblockSiteBtn').textContent = off ? '开启本站点' : '关闭本站点';
        $('adblockSiteHint').textContent = safe
          ? host + ' · 支付/网银站点默认不过滤'
          : host + (off ? ' · 当前不过滤' : ' · 当前已过滤');
      }
    };
    abRefresh();

    abToggle.addEventListener('change', async () => {
      await omni.adblockSetEnabled(abToggle.checked).catch(() => null);
      toast(abToggle.checked ? '去广告已开启（重新加载页面生效）' : '去广告已全局关闭');
      abRefresh();
    });
    $('adblockSiteBtn').addEventListener('click', async () => {
      const host = abHost();
      if (!host) {
        toast('先打开一个网页');
        return;
      }
      const off = $('adblockSiteBtn').dataset.off === '1';
      await omni.adblockSetSite(host, off).catch(() => null);
      toast(
        off ? `已开启 ${host} 的过滤（重新加载生效）` : `已关闭 ${host} 的过滤（重新加载生效）`,
      );
      abRefresh();
    });
    $('adblockHitsBtn').addEventListener('click', async () => {
      const hits = await omni.adblockHits(10).catch(() => []);
      console.log('[adblock] 最近拦截：', hits);
      toast(hits.length ? `最近 ${hits.length} 条拦截，详情见控制台` : '暂无拦截记录');
    });
    $('adblockRollbackBtn').addEventListener('click', async () => {
      const r = await omni.adblockRollback().catch(() => null);
      toast(
        r && r.ok ? '已回退到上一版规则' : '回退失败：' + (r && r.error ? r.error : '无上一版'),
      );
      abRefresh();
    });
    $('adblockCustomSave').addEventListener('click', async () => {
      const r = await omni.adblockSetCustom($('adblockCustom').value).catch(() => null);
      toast(
        r && r.ok
          ? '自定义规则已保存（重新加载页面生效）'
          : '保存失败：' + (r && r.error ? r.error : ''),
      );
      abRefresh();
    });
    $('adblockResetBtn').addEventListener('click', async () => {
      const r = await omni.adblockReset().catch(() => null);
      toast(r && r.ok ? '已恢复内置规则' : '恢复失败');
      abRefresh();
    });
    $('adblockUpdateBtn').addEventListener('click', async () => {
      const src = $('adblockSource').value.trim();
      await omni.adblockSetSource(src).catch(() => null);
      const r = await omni.adblockUpdate().catch(() => null);
      toast(
        r && r.ok
          ? `规则已更新到 v${r.version}`
          : '更新失败：' + (r && r.error ? r.error : '未配置规则源'),
      );
      abRefresh();
    });
  } else if (abToggle) {
    abToggle.disabled = true;
    [
      'adblockSiteBtn',
      'adblockHitsBtn',
      'adblockRollbackBtn',
      'adblockCustomSave',
      'adblockResetBtn',
      'adblockUpdateBtn',
      'adblockCustom',
      'adblockSource',
    ].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = true;
    });
    $('adblockState').textContent = '仅 Electron 模式可用';
    $('adblockStats').textContent = 'Web 模式无会话级请求拦截能力';
  }

  $('openNewToggle').addEventListener('change', (e) => {
    state.settings.openInNew = e.target.checked;
    saveState();
    toast(e.target.checked ? '链接将在新标签页打开' : '链接将在当前标签页打开');
  });

  wireSuggestSettings();

  $('resetShortcuts').addEventListener('click', () => {
    if (!confirm('恢复为默认快捷入口？当前自定义的快捷方式会被覆盖。')) return;
    state.shortcuts = DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
    saveState();
    toast('已恢复默认快捷入口');
    if (!$('startPage').hidden) renderStartPage();
  });

  // ---- 工具：网络诊断 + 截图当前页（后端 net:diagnose / tab:screenshot 已在主进程就绪，仅缺 UI 入口） ----
  const toolDiagnose = $('toolDiagnose');
  const toolScreenshot = $('toolScreenshot');
  if (!IS_ELECTRON) {
    if (toolDiagnose) toolDiagnose.disabled = true;
    if (toolScreenshot) toolScreenshot.disabled = true;
  } else {
    if (toolDiagnose)
      toolDiagnose.addEventListener('click', async () => {
        const tab = activeTab();
        const url = tab && tab.url;
        if (!url || !/^https?:\/\//i.test(url)) {
          toast('当前没有可诊断的网页');
          return;
        }
        const r = await omni.diagnose(url).catch(() => null);
        if (!r) {
          toast('诊断失败');
          return;
        }
        const lines = [
          `域名：${r.host || '(未知)'}`,
          `代理模式：${r.proxyMode === 'manual' ? '手动' : '系统'}${r.proxyRules ? '（' + r.proxyRules + '）' : ''}`,
          r.viaProxy === null
            ? '走代理判定：由系统代理决定'
            : r.viaProxy
              ? '结论：该域名会走代理'
              : '结论：该域名直连',
          `分流清单：${r.hostCount || 0} 个域名`,
          '',
          r.hint || '',
        ];
        openModal({
          title: '网络诊断 · ' + (r.host || ''),
          okText: '关闭',
          bodyHTML:
            '<pre style="white-space:pre-wrap;font:12.5px/1.6 monospace;margin:0;color:var(--text)">' +
            escapeHtml(lines.join('\n')) +
            '</pre>',
        });
      });
    if (toolScreenshot)
      toolScreenshot.addEventListener('click', async () => {
        const tab = activeTab();
        if (!tab || tab.kind !== 'page') {
          toast('当前没有可截图的网页');
          return;
        }
        const dataUrl = await omni.screenshot(tab.id).catch(() => null);
        if (!dataUrl) {
          toast('截图失败');
          return;
        }
        openModal({
          title: '截图当前页',
          okText: '关闭',
          bodyHTML:
            '<img src="' +
            dataUrl +
            '" style="max-width:100%;border-radius:8px;display:block">' +
            '<div style="margin-top:8px"><a class="btn" download="minibrowser-screenshot.png" href="' +
            dataUrl +
            '">下载 PNG</a></div>',
        });
      });
  }

  // ---- 本地信誉防护（P0-4）：等级切换 / 拦截统计 / 误报放行 / 自维护名单 ----
  const repState = $('reputationState');
  const repStats = $('reputationStats');
  const repAllowList = $('reputationAllowList');
  const repCustomList = $('reputationCustomList');
  const repCustomInput = $('reputationCustom');
  const repAllowInput = $('reputationAllowInput');
  const repLevelBtns = Array.prototype.slice.call(body.querySelectorAll('[data-rep-level]'));
  const repCheckBtn = $('reputationCheckBtn');
  const repAllowBtn = $('reputationAllowBtn');
  const repImportBtn = $('reputationImportBtn');
  const repAddCustomBtn = $('reputationAddCustomBtn');
  const repResetBtn = $('reputationResetBtn');

  if (!IS_ELECTRON || !omni.reputationGet) {
    if (repState) repState.textContent = '仅 Electron 模式可用';
    if (repStats) repStats.textContent = 'Web 模式无会话级拦截能力';
    repLevelBtns.forEach((b) => {
      b.disabled = true;
    });
    [repCheckBtn, repAllowBtn, repImportBtn, repAddCustomBtn, repResetBtn].forEach((b) => {
      if (b) b.disabled = true;
    });
  } else {
    const repRefresh = async () => {
      const s = await omni.reputationGet().catch(() => null);
      if (!s) {
        if (repState) repState.textContent = '读取失败';
        return;
      }
      repLevelBtns.forEach((b) => b.classList.toggle('on', b.dataset.repLevel === s.level));
      const lv = (s.levels || []).find((l) => l.key === s.level);
      if (repState) {
        repState.textContent =
          (lv ? lv.label : s.level) +
          '档 · 内置名单 ' +
          (s.listCount || 0) +
          ' 条 · 自维护 ' +
          (s.customCount || 0) +
          ' 条';
      }
      if (repStats) {
        const st = s.stats || {};
        repStats.textContent =
          '累计拦截 ' +
          (s.total || 0) +
          ' 次 · 钓鱼 ' +
          (st.phishing || 0) +
          ' · 恶意软件 ' +
          (st.malware || 0) +
          ' · 诈骗 ' +
          (st.scam || 0) +
          ' · 疑似仿冒 ' +
          (st.suspicious || 0);
      }
      if (repAllowList) {
        const allow = s.allow || [];
        repAllowList.innerHTML = allow.length
          ? allow
              .map(
                (h) =>
                  '<div class="ce-item" data-host="' +
                  escapeHtml(h) +
                  '"><span class="ce-name">' +
                  escapeHtml(h) +
                  '</span><button class="ce-del" type="button" data-del="' +
                  escapeHtml(h) +
                  '" title="移除">×</button></div>',
              )
              .join('')
          : '<span class="ce-empty">暂无放行域名</span>';
        repAllowList.querySelectorAll('[data-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await omni.reputationRemoveAllow(btn.dataset.del).catch(() => null);
            toast('已移除放行：' + btn.dataset.del);
            repRefresh();
          });
        });
      }
      if (repCustomList) {
        const custom = s.custom || [];
        repCustomList.innerHTML = custom.length
          ? custom
              .map(
                (c) =>
                  '<div class="ce-item" data-host="' +
                  escapeHtml(c.host) +
                  '"><span class="ce-name">' +
                  escapeHtml(c.host) +
                  '</span><span class="ce-q">' +
                  escapeHtml(c.cat) +
                  '</span><button class="ce-del" type="button" data-del="' +
                  escapeHtml(c.host) +
                  '" title="移除">×</button></div>',
              )
              .join('')
          : '<span class="ce-empty">还没有自维护条目</span>';
        repCustomList.querySelectorAll('[data-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await omni.reputationRemoveCustom(btn.dataset.del).catch(() => null);
            toast('已移除条目：' + btn.dataset.del);
            repRefresh();
          });
        });
      }
    };
    repRefresh();

    repLevelBtns.forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await omni.reputationSetLevel(btn.dataset.repLevel).catch(() => null);
        if (!r) {
          toast('切换失败');
          return;
        }
        const lv = (r.levels || []).find((l) => l.key === r.level);
        toast('本地信誉防护已切换到「' + (lv ? lv.label : r.level) + '」档');
        repRefresh();
      });
    });

    if (repCheckBtn)
      repCheckBtn.addEventListener('click', async () => {
        const tab = activeTab();
        const url = tab && tab.url;
        if (!url || !/^https?:\/\//i.test(url)) {
          toast('当前没有可检测的网页');
          return;
        }
        const r = await omni.reputationCheck(url).catch(() => null);
        if (!r) {
          toast('检测失败');
          return;
        }
        const catLabel = (r.categoryLabels && r.categoryLabels[r.category]) || r.category;
        const lines = [
          '网址：' + url,
          '主机：' + (r.host || '(未知)'),
          r.blocked
            ? '结论：判定为风险（' + catLabel + '）'
            : r.allowed
              ? '结论：命中放行名单，已放行'
              : '结论：未发现风险',
          r.reason ? '依据：' + r.reason : '',
          '',
          '本地离线判定，不会发起任何网络查询。',
        ];
        openModal({
          title: '本地信誉检测',
          okText: '关闭',
          bodyHTML:
            '<pre style="white-space:pre-wrap;font:12.5px/1.6 monospace;margin:0;color:var(--text)">' +
            escapeHtml(lines.join('\n')) +
            '</pre>',
        });
      });

    if (repAllowBtn)
      repAllowBtn.addEventListener('click', async () => {
        const host = (repAllowInput ? repAllowInput.value : '').trim();
        if (!host) {
          toast('请先填写要放行的域名');
          return;
        }
        const r = await omni.reputationAllow(host).catch(() => null);
        if (!r) {
          toast('加入放行失败');
          return;
        }
        if (repAllowInput) repAllowInput.value = '';
        toast('已放行：' + host);
        repRefresh();
      });

    if (repAddCustomBtn)
      repAddCustomBtn.addEventListener('click', async () => {
        // 首行格式：域名 [类别]，类别省略时按 phishing 处理（与批量导入一致）
        const line = (repCustomInput ? repCustomInput.value : '').split('\n')[0].trim();
        const parts = line.split(/\s+/);
        const host = parts[0] || '';
        const cat = parts[1] || 'phishing';
        if (!host) {
          toast('请先在文本框首行填写「域名 类别」');
          return;
        }
        // 与引擎同口径：域名须含点，类别白名单，非法类别降级为 suspicious
        const validCats = ['phishing', 'malware', 'scam', 'suspicious'];
        const finalCat = validCats.includes(cat) ? cat : 'suspicious';
        if (!host.includes('.')) {
          toast('域名无效：请填写完整域名（含点）');
          return;
        }
        const r = await omni.reputationAddCustom(host, finalCat).catch(() => null);
        if (!r) {
          toast('添加失败');
          return;
        }
        toast('已加入自维护名单：' + host + '（' + finalCat + '）');
        if (repCustomInput) repCustomInput.value = '';
        repRefresh();
      });

    if (repImportBtn)
      repImportBtn.addEventListener('click', async () => {
        const text = repCustomInput ? repCustomInput.value : '';
        if (!text.trim()) {
          toast('请先填写要导入的域名');
          return;
        }
        const r = await omni.reputationImport(text).catch(() => null);
        if (!r) {
          toast('导入失败');
          return;
        }
        if (repCustomInput) repCustomInput.value = '';
        toast('已导入 ' + r.added + ' 条' + (r.skipped ? '，跳过 ' + r.skipped + ' 条无效行' : ''));
        repRefresh();
      });

    if (repResetBtn)
      repResetBtn.addEventListener('click', async () => {
        if (!confirm('恢复默认？放行名单与自维护条目将被清空，防护等级回到「标准」。')) return;
        const r = await omni.reputationReset().catch(() => null);
        toast(r ? '已恢复默认' : '恢复失败');
        repRefresh();
      });
  }

  // ---- 自动更新闭环（P0-3）：检查更新 / 立即更新 / 面板角标 ----
  const updateBadge = $('updateBadge');
  const updateCurrent = $('updateCurrent');
  const updateStatus = $('updateStatus');
  const updateSource = $('updateSource');
  const updateCheckBtn = $('updateCheck');
  const updateApplyBtn = $('updateApply');

  const fmtBuild = (m) =>
    'build #' +
    ((m && m.buildSeq) || 0) +
    ' · v' +
    ((m && m.version) || '?') +
    ' · ' +
    String((m && m.builtAt) || '').slice(0, 10);
  const refreshUpdateUI = (info) => {
    if (!info) return;
    updateCurrent.textContent = fmtBuild(info.current || { buildSeq: 0 });
    if (info.error) {
      updateStatus.textContent = '检查失败：' + info.error;
      updateApplyBtn.hidden = true;
      updateBadge.hidden = true;
      syncUpdateDot(false);
      return;
    }
    if (info.updateAvailable && info.latest) {
      updateBadge.hidden = false;
      syncUpdateDot(true);
      const sizeMB = info.latest.size
        ? ' · ' + (info.latest.size / 1048576).toFixed(1) + ' MB'
        : '';
      updateStatus.textContent =
        '有更新：build #' + info.latest.buildSeq + ' · v' + info.latest.version + sizeMB;
      updateApplyBtn.hidden = false;
    } else if (info.sourceDrift) {
      // 源码 / 商店构建已迭代，但本通道没有可安装的 NSIS 包：如实提示，不给无效升级按钮
      updateBadge.hidden = true;
      syncUpdateDot(false);
      const d = info.sourceDrift;
      updateStatus.textContent =
        '已装 ' +
        fmtBuild(info.current) +
        '；源码/商店已到 ' +
        buildLabel(d) +
        '（' +
        (d.installable ? '可安装但未发布到本通道' : '不走自更新通道') +
        '）';
      updateApplyBtn.hidden = true;
    } else {
      updateBadge.hidden = true;
      syncUpdateDot(false);
      updateStatus.textContent = '已是最新（' + fmtBuild(info.current) + '）';
      updateApplyBtn.hidden = true;
    }
  };

  if (!IS_ELECTRON) {
    if (updateCheckBtn) updateCheckBtn.disabled = true;
    if (updateApplyBtn) updateApplyBtn.disabled = true;
    if (updateSource) updateSource.disabled = true;
    const ss = $('updateSourceSave');
    if (ss) ss.disabled = true;
    updateStatus.textContent = '仅 Electron 模式可用';
  } else {
    // 商店版（MSIX）：更新由 Microsoft Store 管理，隐藏本地更新链路的一切控件，
    // 不读更新源、不检查、不显示角标——主进程侧也会拒绝这些 IPC。
    const applyStoreManagedUI = (m) => {
      updateCurrent.textContent = fmtBuild(m);
      const b = $('settingsBuild');
      if (b) b.textContent = 'build #' + (m.buildSeq || 0);
      const note = $('storeUpdateNote');
      if (note) note.hidden = false;
      for (const el of document.querySelectorAll('.store-managed-hide')) el.hidden = true;
      syncUpdateDot(false);
    };

    const initUpdater = (m) => {
      if (m && m.storeBuild) {
        applyStoreManagedUI(m);
        return;
      }
      if (m) {
        updateCurrent.textContent = fmtBuild(m);
        const b = $('settingsBuild');
        if (b) b.textContent = 'build #' + (m.buildSeq || 0);
      }
      omni.getUpdateSource()
        .then((u) => {
          if (updateSource) updateSource.value = u;
        })
        .catch(() => {});
      omni.checkUpdate()
        .then(refreshUpdateUI)
        .catch(() => {});

      if (updateCheckBtn)
        updateCheckBtn.addEventListener('click', async () => {
          updateStatus.textContent = '自检中…';
          // 手动自检一律弹窗回执（已是最新 / 失败也有明确结果），同时刷新面板状态
          const info = await runManualUpdateSelfCheck();
          if (info) refreshUpdateUI(info);
        });
      if (updateApplyBtn)
        updateApplyBtn.addEventListener('click', async () => {
          if (!confirm('立即升级到最新构建？应用将关闭并静默重装，规则与设置会保留。')) return;
          updateStatus.textContent = '正在后台升级，应用即将重启…';
          const r = await omni.applyUpdate()
            .catch((e) => ({ error: (e && e.message) || '升级失败' }));
          if (r && r.error) {
            updateStatus.textContent = '升级失败：' + r.error;
            updateApplyBtn.hidden = false;
          }
        });
      const updateSourceSave = $('updateSourceSave');
      if (updateSourceSave)
        updateSourceSave.addEventListener('click', async () => {
          const u = ((updateSource && updateSource.value) || '').trim();
          const saved = await omni.setUpdateSource(u).catch(() => null);
          toast(saved ? '更新源已保存' : '更新源保存失败');
          if (saved) {
            updateSource.value = saved;
            omni.checkUpdate()
              .then(refreshUpdateUI)
              .catch(() => {});
          }
        });

      // 跳过提醒的恢复入口：随本地标记变化实时显隐（弹窗里点「跳过此版本」也会同步）
      bindUpdateSkipListener();
      refreshUpdateSkipRow();
      const resumeUpdate = $('updateResumeBtn');
      if (resumeUpdate)
        resumeUpdate.addEventListener('click', () => {
          clearSkippedUpdate();
          toast('已恢复更新提醒');
        });
    };
    omni.appMeta()
      .then(initUpdater)
      .catch(() => initUpdater(null));
  }

  // ---- P1 日常可用项：密码保险库 / 打印 PDF / 页面翻译 ----
  wireP1Settings(body);
  // ---- 站点权限：查看 / 撤销已记住的站点选择 ----
  wireSitePermissions(body);
  // 本地档案只依赖 localStorage，网页模式同样要绑定（此前挂在 wireP1Settings 末尾，
  // 而那里在非桌面版会提前 return，导致网页版设置里的档案列表恒为空）
  bindAccountSettings();
}

/* ==================== 6.4 站点权限提示 ==================== */
/**
 * 主进程的权限询问在这里落地。
 *
 * 提示复用 #modalRoot：contentLayoutNow() 已经把「弹窗打开」视为需要隐藏原生视图的
 * 状态，否则 WebContentsView 会盖住提示。一次只显示一个，其余的排队。
 */
const permissionQueue = [];
let permissionPromptActive = null;

/** 自定义弹窗的收尾钩子：Esc / 点遮罩等走 closeModal 时也统一触发一次 */
let modalCloseHook = null;

function enqueuePermissionPrompt(req) {
  if (!req || req.id == null) return;
  permissionQueue.push(req);
  pumpPermissionPrompt();
}

function pumpPermissionPrompt() {
  if (permissionPromptActive || !permissionQueue.length) return;
  const req = permissionQueue.shift();
  permissionPromptActive = { id: req.id };
  renderPermissionPrompt(req);
}

function renderPermissionPrompt(req) {
  const root = $('modalRoot');
  root.hidden = false;
  root.innerHTML = '';
  applyContentViewLayout();

  const card = document.createElement('div');
  card.className = 'modal perm-modal';
  card.innerHTML = `
    <div class="modal-head">站点权限请求</div>
    <div class="modal-body">
      <div class="perm-site" id="permSite"></div>
      <div class="perm-what" id="permWhat"></div>
      <p class="perm-detail" id="permDetail"></p>
      <label class="perm-remember">
        <input type="checkbox" id="permRemember" checked>
        <span>记住我的选择（可在「设置 → 站点权限」里撤销）</span>
      </label>
    </div>
    <div class="modal-foot">
      <button class="btn ghost" type="button" id="permDeny">拒绝</button>
      <button class="btn primary" type="button" id="permAllow">允许</button>
    </div>`;
  root.appendChild(card);
  $('permSite').textContent = req.host || '当前站点';
  $('permWhat').textContent = '请求使用 ' + (req.label || req.permission || '权限');
  $('permDetail').textContent = req.detail || '';

  root.onclick = (e) => {
    if (e.target === root) respondPermissionPrompt('deny');
  };
  $('permAllow').addEventListener('click', () => respondPermissionPrompt('allow'));
  $('permDeny').addEventListener('click', () => respondPermissionPrompt('deny'));
  setTimeout(() => {
    const btn = $('permAllow');
    if (btn) btn.focus();
  }, 30);
}

/** 回传选择并显示下一条；Esc / 点遮罩也走这里（按拒绝处理） */
function respondPermissionPrompt(decision) {
  const active = permissionPromptActive;
  if (!active) return;
  const rememberEl = $('permRemember');
  const remember = rememberEl ? rememberEl.checked : false;
  permissionPromptActive = null;

  const root = $('modalRoot');
  root.onclick = null;
  root.hidden = true;
  root.innerHTML = '';
  applyContentViewLayout();

  if (window.omnibox && omni.permissionRespond) {
    omni.permissionRespond(active.id, decision, remember).catch(() => {});
  }
  setTimeout(pumpPermissionPrompt, 0);
}

/** 请求已作废（超时等）：只收起匹配的那条，队列里的照常继续 */
function cancelPermissionPrompt(id) {
  const at = permissionQueue.findIndex((r) => r.id === id);
  if (at >= 0) {
    permissionQueue.splice(at, 1);
    return;
  }
  if (!permissionPromptActive || permissionPromptActive.id !== id) return;
  permissionPromptActive = null;
  const root = $('modalRoot');
  root.onclick = null;
  root.hidden = true;
  root.innerHTML = '';
  applyContentViewLayout();
  setTimeout(pumpPermissionPrompt, 0);
}

/** 通用弹窗（用于添加快捷方式） */
function openModal(opts) {
  const root = $('modalRoot');
  root.hidden = false;
  root.innerHTML = '';
  applyContentViewLayout();

  const card = document.createElement('div');
  card.className = 'modal';
  card.innerHTML = `
    <div class="modal-head"></div>
    <form class="modal-body"></form>
    <div class="modal-foot">
      <button class="btn ghost" type="button" data-cancel>取消</button>
      <button class="btn primary" type="button" data-ok></button>
    </div>`;

  card.querySelector('.modal-head').textContent = opts.title || '';
  const form = card.querySelector('form');
  form.innerHTML = opts.bodyHTML || '';
  card.querySelector('[data-ok]').textContent = opts.okText || '确定';
  root.appendChild(card);
  if (typeof opts.onOpen === 'function') opts.onOpen(card);

  const close = () => {
    root.hidden = true;
    root.innerHTML = '';
    applyContentViewLayout();
  };

  const submit = () => {
    const values = {};
    form.querySelectorAll('input,select,textarea').forEach((i) => {
      if (i.name) values[i.name] = i.value;
    });
    if (opts.onSubmit && opts.onSubmit(values) === false) return;
    close();
  };

  card.querySelector('[data-cancel]').addEventListener('click', close);
  card.querySelector('[data-ok]').addEventListener('click', submit);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  root.addEventListener('click', (e) => {
    if (e.target === root) close();
  });

  setTimeout(() => {
    const first = form.querySelector('input,select,textarea');
    if (first) first.focus();
  }, 30);
}

function closeModal() {
  // 权限提示被 Esc / 外部逻辑关掉时按拒绝回传，避免主进程干等到超时
  if (permissionPromptActive) {
    respondPermissionPrompt('deny');
    return;
  }
  const hook = modalCloseHook;
  modalCloseHook = null;
  if (hook) {
    try {
      hook();
    } catch (_) {
      /* 收尾失败不影响关闭 */
    }
  }
  const root = $('modalRoot');
  root.hidden = true;
  root.innerHTML = '';
  // 自检弹窗给遮罩挂过 onclick；这里统一清掉，避免下次通用弹窗被旧处理器误关
  root.onclick = null;
  applyContentViewLayout();
}

/* ==================== 6.5 自检更新弹窗 ====================
 * 启动约 3.5s 后静默自检一次更新；只在「有新构建」时弹窗，检查失败不打扰。
 * 弹窗内可「稍后提醒 / 跳过此版本 / 立即更新」，跳过只记住该 buildSeq，
 * 出现更新的构建时仍会再次提醒。设置面板里的「自检更新」按钮复用同一弹窗。
 */
const UPDATE_SKIP_KEY = 'mini-browser.update.skip.v1';
const UPDATE_SKIP_EVENT = 'mb:update-skip-changed';
let updateDialogOpen = false;
let startupUpdateTries = 0;

/** 已跳过的构建号（0 表示未跳过） */
function skippedUpdateBuild() {
  try {
    return Number(localStorage.getItem(UPDATE_SKIP_KEY)) || 0;
  } catch (_) {
    return 0;
  }
}

function notifyUpdateSkipChanged() {
  try {
    window.dispatchEvent(new CustomEvent(UPDATE_SKIP_EVENT));
  } catch (_) {
    /* 旧内核不支持 CustomEvent 时静默 */
  }
}

function setSkippedUpdateBuild(buildSeq) {
  try {
    localStorage.setItem(UPDATE_SKIP_KEY, String(Number(buildSeq) || 0));
  } catch (_) {}
  notifyUpdateSkipChanged();
}

function clearSkippedUpdate() {
  try {
    localStorage.removeItem(UPDATE_SKIP_KEY);
  } catch (_) {}
  notifyUpdateSkipChanged();
}

/** 设置面板里的「已跳过某版本」行（面板未渲染时静默返回） */
function refreshUpdateSkipRow() {
  const row = $('updateSkipRow');
  if (!row) return;
  const seq = skippedUpdateBuild();
  row.hidden = !seq;
  const hint = $('updateSkipHint');
  if (hint && seq) {
    hint.textContent =
      '已跳过 build #' + seq + ' 的启动提醒；出现更新的构建时仍会提示，可随时恢复。';
  }
}

let updateSkipListenerBound = false;
function bindUpdateSkipListener() {
  if (updateSkipListenerBound) return;
  updateSkipListenerBound = true;
  window.addEventListener(UPDATE_SKIP_EVENT, refreshUpdateSkipRow);
}

/** 构建号 + 版本的可读写法（弹窗与设置共用口径） */
function buildLabel(meta) {
  const m = meta || {};
  const seq = Number(m.buildSeq) || 0;
  return 'build #' + seq + (m.version ? ' · v' + m.version : '');
}

function updateSizeLabel(bytes) {
  const n = Number(bytes) || 0;
  return n > 0 ? (n / 1048576).toFixed(1) + ' MB' : '';
}

/** 统一的安全检查包装：任何异常都收敛成 { error }，调用方只处理一种形状 */
async function checkUpdateSafely() {
  if (!IS_ELECTRON || !window.omnibox || !omni.checkUpdate) {
    return { error: '仅桌面版可用' };
  }
  try {
    const info = await omni.checkUpdate();
    return info || { error: '检查失败' };
  } catch (e) {
    return { error: (e && e.message) || '检查失败' };
  }
}

/**
 * 渲染自检更新弹窗。
 * opts.manual=true 时即使已是最新 / 检查失败也弹窗（手动自检要有回执）；
 * 启动自检只在 updateAvailable 时调用。
 */
function showUpdateDialog(info, opts = {}) {
  // 权限询问有自己的队列与回传，优先级更高，避免互相覆盖
  if (permissionPromptActive) return;
  const root = $('modalRoot');
  if (!root) return;

  const current = (info && info.current) || {};
  const latest = (info && info.latest) || null;
  const error = info && info.error ? String(info.error) : '';
  const available = !!(info && info.updateAvailable && latest);
  const fmtDate = (s) => String(s || '').slice(0, 10);

  let seal = '✓';
  let sealClass = 'is-ok';
  let kicker = '自检更新 · 检查完成';
  let title = '已是最新';
  let sub = '当前 ' + buildLabel(current);
  let note = '';
  let chips = [];
  let stateText = '';

  if (error) {
    seal = '!';
    sealClass = 'is-error';
    kicker = '自检更新 · 检查失败';
    title = '暂时无法完成自检';
    sub = error;
    note = '没有发起任何升级，数据未受影响。可稍后重试，或到「设置 → 网络与更新」更换更新源。';
  } else if (available) {
    seal = '新';
    sealClass = '';
    kicker = '自检更新 · 发现新构建';
    title = latest.version ? 'v' + latest.version : 'build #' + (Number(latest.buildSeq) || 0);
    sub = '当前 ' + buildLabel(current) + ' → 最新 ' + buildLabel(latest);
    note =
      '升级会关闭应用并静默重装，书签、历史、设置与本地档案都会保留；安装包会先做 sha256 校验，校验不过直接拒绝。';
    // 构建号与版本已在副行里成对出现，chips 只留可核对的事实，避免重复占行
    if (fmtDate(latest.builtAt)) chips.push('发布于 ' + fmtDate(latest.builtAt));
    const size = updateSizeLabel(latest.size);
    if (size) chips.push('安装包 ' + size);
    chips.push(latest.channel === 'beta' ? '测试通道' : '稳定通道');
  } else if (info && info.sourceDrift) {
    // 源码 / 商店版本已迭代，但当前通道没有可安装的 NSIS 包：提示事实，不提供无效升级
    const d = info.sourceDrift;
    seal = '↑';
    sealClass = '';
    kicker = '自检更新 · 发现未安装的构建';
    title = d.version ? 'v' + d.version : 'build #' + (Number(d.buildSeq) || 0);
    sub = '当前 ' + buildLabel(current) + ' → 源码/商店 ' + buildLabel(d);
    note =
      (d.note || '版本已经迭代。') +
      ' 当前通道没有对应的可安装 NSIS 包，因此不会自动升级；' +
      (d.kind === 'store-sample'
        ? '请到 Microsoft Store 获取，或让开发机重新打包 NSIS 后自检。'
        : '请让开发机重新打包 NSIS 后自检。');
    if (fmtDate(d.builtAt)) chips.push('发布于 ' + fmtDate(d.builtAt));
    chips.push(d.installable ? '可安装' : '不走自更新通道');
    if (d.kind === 'store-sample') chips.push('商店打样');
  } else if (opts.manual) {
    note = '启动时会自动再检查一次，无需手动操作。';
  }

  const chipsHTML = chips.length
    ? `<div class="update-chips" aria-hidden="true">${chips
        .map((c) => `<span class="update-chip">${MB_PURE.escapeHtml(c)}</span>`)
        .join('')}</div>`
    : '';

  const foot = available
    ? `<button class="btn ghost" id="updateLater" type="button">稍后提醒</button>
       <button class="btn ghost" id="updateSkip" type="button">跳过此版本</button>
       <button class="btn primary" id="updateNow" type="button">立即更新</button>`
    : `<button class="btn ghost" id="updateLater" type="button">关闭</button>
       <button class="btn" id="updateRetry" type="button">再检查一次</button>`;

  root.hidden = false;
  root.innerHTML = '';
  updateDialogOpen = true;
  modalCloseHook = () => {
    updateDialogOpen = false;
  };
  const card = document.createElement('div');
  card.className = 'modal update-modal' + (available ? ' is-available' : '');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', '自检更新');
  card.innerHTML = `
    <div class="update-hero">
      <span class="update-seal ${sealClass}" aria-hidden="true">${seal}</span>
      <span class="update-ident">
        <span class="update-kicker">${MB_PURE.escapeHtml(kicker)}</span>
        <strong class="update-title">${MB_PURE.escapeHtml(title)}</strong>
        <span class="update-sub">${MB_PURE.escapeHtml(sub)}</span>
      </span>
    </div>
    ${chipsHTML}
    ${note ? `<p class="update-note">${MB_PURE.escapeHtml(note)}</p>` : ''}
    <p class="update-state" id="updateDialogState" ${stateText ? '' : 'hidden'}></p>
    <div class="modal-foot">${foot}</div>`;
  root.appendChild(card);
  applyContentViewLayout();

  const close = () => {
    if (updateDialogOpen) closeModal();
  };
  root.onclick = (e) => {
    if (e.target === root) close();
  };

  const laterBtn = $('updateLater');
  if (laterBtn) laterBtn.addEventListener('click', close);

  const retryBtn = $('updateRetry');
  if (retryBtn)
    retryBtn.addEventListener('click', () => {
      close();
      runManualUpdateSelfCheck();
    });

  const skipBtn = $('updateSkip');
  if (skipBtn)
    skipBtn.addEventListener('click', () => {
      const seq = Number(latest && latest.buildSeq) || 0;
      setSkippedUpdateBuild(seq);
      toast('已跳过 build #' + seq + '，下一个构建仍会提醒');
      close();
    });

  const nowBtn = $('updateNow');
  if (nowBtn)
    nowBtn.addEventListener('click', async () => {
      const stateEl = $('updateDialogState');
      nowBtn.disabled = true;
      if (skipBtn) skipBtn.disabled = true;
      if (laterBtn) laterBtn.disabled = true;
      if (stateEl) {
        stateEl.hidden = false;
        stateEl.classList.remove('is-error');
        stateEl.textContent = '正在校验安装包并准备静默升级…';
      }
      try {
        const r = await omni.applyUpdate();
        if (r && r.error) throw new Error(r.error);
        if (stateEl) stateEl.textContent = '校验通过，应用即将关闭并完成安装…';
      } catch (e) {
        if (stateEl) {
          stateEl.classList.add('is-error');
          stateEl.textContent =
            '升级失败：' +
            ((e && e.message) || '未知错误') +
            '。可稍后重试，或到「设置 → 网络与更新」检查更新源与安装包。';
        }
        nowBtn.disabled = false;
        if (skipBtn) skipBtn.disabled = false;
        if (laterBtn) laterBtn.disabled = false;
      }
    });

  setTimeout(() => {
    const first = available ? $('updateNow') : $('updateLater');
    if (first) first.focus();
  }, 30);
}

/** 手动自检：检查 + 无论结果如何都弹窗回执（设置面板按钮用） */
async function runManualUpdateSelfCheck() {
  if (!IS_ELECTRON || !window.omnibox || !omni.checkUpdate) {
    toast('当前为网页模式，更新自检不可用');
    return null;
  }
  const info = await checkUpdateSafely();
  showUpdateDialog(info, { manual: true });
  return info;
}

/**
 * 启动自检：延迟 3.5s 后静默检查一次。
 * 正在输入 / 有抽屉或弹窗时让位重试，最多 4 次；只有发现新构建且未跳过才弹窗。
 */
function scheduleStartupUpdateCheck(delay = 3500) {
  if (!IS_ELECTRON || !window.omnibox || !omni.checkUpdate) return;
  if (omni.selftest) return; // 自检 / E2E 环境不打扰自动化流程
  setTimeout(async () => {
    startupUpdateTries += 1;
    const active = document.activeElement;
    const typing = !!(active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
    if (!$('modalRoot').hidden || typing || isDrawerOpen()) {
      if (startupUpdateTries < 4) scheduleStartupUpdateCheck(6000);
      return;
    }
    const info = await checkUpdateSafely();
    if (!info || info.error || !info.updateAvailable || !info.latest) return;
    if (Number(info.latest.buildSeq) === skippedUpdateBuild()) return;
    if (permissionPromptActive) return;
    showUpdateDialog(info, { manual: false });
  }, delay);
}

/* ==================== 7·P1 日常可用项：保险库 / 打印 / 翻译 ==================== */
const P1_PRINT_KEY = 'mini-browser.p1.print.v1';
let vaultRevealTimer = null;

function getPrintPrefs() {
  const base = { pageSize: 'A4', landscape: false, background: true };
  try {
    return Object.assign(base, JSON.parse(localStorage.getItem(P1_PRINT_KEY) || '{}'));
  } catch {
    return base;
  }
}
function setPrintPrefs(patch) {
  try {
    localStorage.setItem(P1_PRINT_KEY, JSON.stringify(Object.assign(getPrintPrefs(), patch)));
  } catch {}
}
function p1Toast(r, okText) {
  if (!r) {
    toast('操作失败');
    return;
  }
  toast(r.ok ? okText || '已完成' : '未成功：' + (r.error || '未知原因'));
}
const p1InputStyle =
  'width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:7px;background:var(--input);color:var(--text);font-size:13px;box-sizing:border-box';

/** Alt+V：站点匹配与注入都在主进程完成，UI 只拿到结果文案，不接触任何凭据。 */
async function quickFillVault() {
  if (!IS_ELECTRON || !omni.vaultQuickFill) {
    toast('密码保险库仅桌面版可用');
    return;
  }
  try {
    const r = await omni.vaultQuickFill();
    if (!r) {
      toast('填充失败');
      return;
    }
    toast(r.ok ? '已填充当前站点凭据' : r.error || '当前页面没有可填充的凭据');
  } catch {
    toast('填充失败');
  }
}

/**
 * 自动保存询问：载荷只有 token / 站点 / 用户名，密码始终留在主进程内存。
 * 用模态层而不是自绘 DOM 横条——原生内容视图浮在 UI 之上，普通 DOM 浮层会被网页盖住；
 * openModal 会触发 applyContentViewLayout 让内容视图让位。
 */
let vaultAskTimer = null;
function showVaultSaveAsk(ask) {
  if (!IS_ELECTRON || !ask || !ask.token) return;
  clearTimeout(vaultAskTimer);
  let decided = false;
  openModal({
    title: '保存登录到密码保险库',
    okText: '保存',
    bodyHTML:
      '<div class="vault-save-ask-body">站点：<b id="vaultAskSite"></b><br>账号：<b id="vaultAskUser"></b>' +
      '<p>确认后用本机加密保险库保存；密码不上传、不进日志。25 秒不操作将自动放弃。</p></div>',
    onSubmit: () => {
      finish(true);
    },
    onOpen: (card) => {
      const site = card.querySelector('#vaultAskSite');
      const user = card.querySelector('#vaultAskUser');
      if (site) site.textContent = ask.site || '当前站点';
      if (user) user.textContent = ask.username || '(无用户名)';
      const cancel = card.querySelector('[data-cancel]');
      if (cancel) {
        cancel.textContent = '不保存';
        cancel.addEventListener('click', () => finish(false));
      }
      modalCloseHook = () => {
        clearTimeout(vaultAskTimer);
        if (!decided) finish(false);
      };
      vaultAskTimer = setTimeout(() => finish(false), 25000);
    },
  });
  function finish(accept) {
    if (decided) return;
    decided = true;
    clearTimeout(vaultAskTimer);
    omni.vaultSaveConfirm(ask.token, !!accept).catch(() => {});
    const card = document.querySelector('#modalRoot .vault-save-ask-body');
    if (card) closeModal();
  }
}

/** 工具栏 🔑：建立 / 解锁 / 列出当前站点可填充的账号。 */
async function openVaultModal() {
  if (!IS_ELECTRON) {
    toast('密码保险库仅桌面版可用');
    return;
  }
  const st = await omni.vaultGet().catch(() => null);
  if (!st) {
    toast('保险库不可用');
    return;
  }

  if (!st.exists) {
    openModal({
      title: '建立密码保险库',
      okText: '建立',
      bodyHTML:
        '<p style="margin:0 0 12px;font-size:12.5px;line-height:1.6;opacity:.8">主密码只用于在本机派生加密密钥，不上传、不保存、也无法找回。请务必记住——忘记后只能删除保险库重建。</p>' +
        '<label style="display:block;margin-bottom:8px;font-size:12px">主密码（至少 8 位）<input type="password" name="m1" autocomplete="new-password" style="' +
        p1InputStyle +
        '"></label>' +
        '<label style="display:block;font-size:12px">再输入一次<input type="password" name="m2" autocomplete="new-password" style="' +
        p1InputStyle +
        '"></label>',
      onSubmit: (v) => {
        if (!v.m1 || v.m1.length < 8) {
          toast('主密码至少 8 位');
          return false;
        }
        if (v.m1 !== v.m2) {
          toast('两次输入不一致');
          return false;
        }
        omni.vaultSetup(v.m1)
          .then((r) => {
            toast(
              r && r.ok
                ? '保险库已建立，可以录入登录了'
                : '建立失败：' + ((r && r.error) || '未知'),
            );
            if (r && r.ok) openDrawer('settings');
          })
          .catch(() => toast('建立失败'));
      },
    });
    return;
  }

  if (st.locked) {
    openModal({
      title: '解锁密码保险库',
      okText: '解锁',
      bodyHTML:
        '<p style="margin:0 0 12px;font-size:12.5px;opacity:.8">已保存 ' +
        (st.count || 0) +
        ' 条登录。解锁后密钥只驻留内存。</p>' +
        '<label style="display:block;font-size:12px">主密码<input type="password" name="master" autocomplete="current-password" style="' +
        p1InputStyle +
        '"></label>',
      onSubmit: (v) => {
        if (!v.master) {
          toast('请输入主密码');
          return false;
        }
        omni.vaultUnlock(v.master)
          .then((r) => {
            if (!r || !r.ok) {
              toast('解锁失败：' + ((r && r.error) || '主密码不正确'));
              return;
            }
            toast('已解锁');
            setTimeout(openVaultModal, 120);
          })
          .catch(() => toast('解锁失败'));
      },
    });
    return;
  }

  const cur = await omni.vaultCurrent().catch(() => ({ site: '' }));
  const list = await omni.vaultMatches().catch(() => []);
  openModal({
    title: '密码保险库 · ' + (cur.site || '当前页面'),
    okText: '关闭',
    bodyHTML:
      '<p style="margin:0 0 10px;font-size:12.5px;opacity:.8">已解锁 · 共 ' +
      (st.count || 0) +
      ' 条。点击账号即可填充到当前页；站点不一致会被拒绝。</p>' +
      '<div id="p1VaultFillList"></div>',
  });
  const box = document.getElementById('p1VaultFillList');
  if (box) {
    if (!list || !list.length) {
      box.innerHTML =
        '<div style="font-size:12.5px;opacity:.7;padding:10px 0">当前站点没有保存的登录。可在「设置 → 密码保险库」里新增。</div>';
    } else {
      list.forEach((e) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn';
        b.style.cssText = 'display:block;width:100%;text-align:left;margin-bottom:6px';
        b.textContent = (e.username || '(无用户名)') + ' · ' + e.site;
        b.addEventListener('click', async () => {
          const r = await omni.vaultFill(e.id).catch(() => null);
          p1Toast(r, r && r.ok ? '已填充：' + (((r && r.filled) || []).join('+') || '密码') : '');
          if (r && r.ok) closeModal();
        });
        box.appendChild(b);
      });
    }
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn primary';
    save.textContent = '保存当前站点账号';
    save.addEventListener('click', () => {
      closeModal();
      openVaultAddModal(() => setTimeout(openVaultModal, 120));
    });
    box.appendChild(save);

    const manage = document.createElement('button');
    manage.type = 'button';
    manage.className = 'btn ghost';
    manage.textContent = '管理全部登录 / 锁定';
    manage.addEventListener('click', () => {
      closeModal();
      openDrawer('settings');
    });
    box.appendChild(manage);
  }
}

/**
 * 新增登录表单：上栏保险库快捷入口与设置抽屉共用，避免两处重复。
 * onSaved 在保存成功后回调（快捷入口用它重开列表，设置抽屉用它刷新列表）。
 */
async function openVaultAddModal(onSaved) {
  if (!IS_ELECTRON || !omni.vaultGet) {
    toast('密码保险库仅桌面版可用');
    return;
  }
  const st = await omni.vaultGet();
  if (!st.exists || st.locked) {
    toast('请先建立并解锁保险库');
    openVaultModal();
    return;
  }
  const cur = await omni.vaultCurrent().catch(() => ({ url: '' }));
  openModal({
    title: '新增登录',
    okText: '保存',
    bodyHTML:
      '<label style="display:block;margin-bottom:8px;font-size:12px">网址（决定填充到哪个站点）<input name="url" type="url" value="' +
      escapeHtml(cur.url || 'https://') +
      '" style="' +
      p1InputStyle +
      '"></label>' +
      '<label style="display:block;margin-bottom:8px;font-size:12px">用户名 / 邮箱<input name="username" style="' +
      p1InputStyle +
      '"></label>' +
      '<label style="display:block;margin-bottom:8px;font-size:12px">密码<input name="password" type="text" style="' +
      p1InputStyle +
      '"></label>' +
      '<label style="display:block;font-size:12px">备注（可选）<input name="note" style="' +
      p1InputStyle +
      '"></label>',
    onSubmit: (v) => {
      if (!v.url || !v.password) {
        toast('网址与密码不能为空');
        return false;
      }
      omni.vaultAdd(v)
        .then((r) => {
          toast(r && r.ok ? '已加密保存' : '保存失败：' + ((r && r.error) || '未知'));
          if (r && r.ok) {
            if (typeof onSaved === 'function') onSaved();
            void refreshVaultBadge();
          }
        })
        .catch(() => toast('保存失败'));
    },
  });
  const box = document.querySelector('#modalRoot .modal-body');
  if (box) {
    const gen = document.createElement('button');
    gen.type = 'button';
    gen.className = 'btn';
    gen.textContent = '生成强密码并填入';
    gen.addEventListener('click', async () => {
      const r = await omni.vaultGenerate(20).catch(() => null);
      const input = box.querySelector('[name="password"]');
      if (r && r.password && input) {
        input.value = r.password;
        toast('已生成 20 位强密码');
      }
    });
    box.appendChild(gen);
  }
}

/** 工具栏 🖨 / Ctrl+P：另存为 PDF 或调系统打印。 */
async function openPrintModal() {
  if (!IS_ELECTRON) {
    toast('打印功能仅桌面版可用');
    return;
  }
  const p = getPrintPrefs();
  openModal({
    title: '打印 / 另存为 PDF',
    okText: '保存为 PDF',
    bodyHTML:
      '<p style="margin:0 0 12px;font-size:12.5px;opacity:.8">用 Chromium 自身排版生成，保留网页布局；不经过任何外部服务。</p>' +
      '<label style="display:block;margin-bottom:8px;font-size:12px">纸张<select name="pageSize" style="' +
      p1InputStyle +
      '">' +
      ['A4', 'Letter', 'A3', 'A5', 'Legal']
        .map(
          (s) =>
            '<option value="' +
            s +
            '"' +
            (p.pageSize === s ? ' selected' : '') +
            '>' +
            s +
            '</option>',
        )
        .join('') +
      '</select></label>' +
      '<label style="display:block;margin-bottom:8px;font-size:12px">方向<select name="orientation" style="' +
      p1InputStyle +
      '">' +
      '<option value="portrait"' +
      (p.landscape ? '' : ' selected') +
      '>纵向</option><option value="landscape"' +
      (p.landscape ? ' selected' : '') +
      '>横向</option></select></label>' +
      '<label style="display:block;font-size:12px">背景图形<select name="background" style="' +
      p1InputStyle +
      '">' +
      '<option value="on"' +
      (p.background ? ' selected' : '') +
      '>打印背景色与图片</option><option value="off"' +
      (p.background ? '' : ' selected') +
      '>不打印（省墨）</option></select></label>',
    onSubmit: (v) => {
      const opts = {
        pageSize: v.pageSize,
        landscape: v.orientation === 'landscape',
        background: v.background !== 'off',
        margin: 0.4,
      };
      setPrintPrefs(opts);
      omni.printPdf(opts)
        .then((r) => {
          if (!r) {
            toast('打印失败');
            return;
          }
          if (r.canceled) return;
          toast(
            r.ok
              ? '已保存 PDF：' +
                  String(r.path || '')
                    .split(/[\\/]/)
                    .pop() +
                  ' · ' +
                  ((r.size || 0) / 1024).toFixed(0) +
                  ' KB'
              : '保存失败：' + r.error,
          );
        })
        .catch(() => toast('打印失败'));
    },
  });
  const foot = document.querySelector('#modalRoot .modal-foot');
  if (foot) {
    const readOpts = () => {
      const body = document.querySelector('#modalRoot .modal-body');
      const val = (name) => {
        const el = body && body.querySelector('[name="' + name + '"]');
        return el ? el.value : '';
      };
      return {
        pageSize: val('pageSize') || 'A4',
        landscape: val('orientation') === 'landscape',
        background: val('background') !== 'off',
        margin: 0.4,
      };
    };
    const sys = document.createElement('button');
    sys.type = 'button';
    sys.className = 'btn';
    sys.textContent = '系统打印…';
    sys.addEventListener('click', () => {
      const cur = getPrintPrefs();
      omni.printDialog({ background: cur.background }).catch(() => {});
      closeModal();
    });
    foot.insertBefore(sys, foot.firstChild);
    // 预览走独立窗口 + Chromium 内置 PDF 查看器；UI 的 CSP 禁止 frame-src，不能内嵌
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'btn';
    preview.textContent = '预览';
    preview.addEventListener('click', () => {
      if (!omni.printPreview) {
        toast('当前版本不支持预览');
        return;
      }
      const opts = readOpts();
      setPrintPrefs(opts);
      omni.printPreview(opts)
        .then((r) => {
          if (!r || !r.ok) {
            toast(r && r.error ? r.error : '预览失败');
            return;
          }
          closeModal();
        })
        .catch(() => toast('预览失败'));
    });
    foot.insertBefore(preview, sys);
  }
}

/** 工具栏「译」：整页翻译 / 还原；未配置端点时只说明离线划词。 */
async function openTranslateModal() {
  if (!IS_ELECTRON) {
    toast('页面翻译仅桌面版可用');
    return;
  }
  const cfg = await omni.translateGet().catch(() => null);
  if (!cfg) {
    toast('翻译配置读取失败');
    return;
  }
  if (!cfg.pageTranslateEnabled) {
    openModal({
      title: '页面翻译',
      okText: '知道了',
      bodyHTML:
        '<p style="margin:0 0 10px;font-size:13px;line-height:1.7">当前是<b>完全离线</b>模式：选中网页文字即可看到本地词典释义，不联网、不上报任何内容。</p>' +
        '<p style="margin:0;font-size:12.5px;line-height:1.7;opacity:.8">整页机器翻译需要你自己的翻译服务。到「设置 → 翻译」填入端点后才会启用；留空则永远不会把页面文本发出去。</p>',
    });
    const box = document.querySelector('#modalRoot .modal-body');
    if (box) {
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'btn';
      go.textContent = '打开翻译设置';
      go.addEventListener('click', () => {
        closeModal();
        openDrawer('settings');
      });
      box.appendChild(go);
    }
    return;
  }
  openModal({
    title: '翻译当前页',
    okText: '翻译当前页',
    bodyHTML:
      '<p style="margin:0 0 10px;font-size:12.5px;line-height:1.7">端点：<b>' +
      escapeHtml(cfg.endpoint) +
      '</b>（' +
      (cfg.external ? '外部 https 地址' : '本机回环地址') +
      '）</p>' +
      '<p style="margin:0;font-size:12.5px;line-height:1.7;opacity:.8">会把本页可见文本发往上述地址。原文保存在页面内存里，点「还原原文」即可恢复；刷新页面也会自动丢失译文。</p>',
    onSubmit: () => {
      toast('正在翻译…');
      omni.translatePage({})
        .then((r) => {
          if (!r) {
            toast('翻译失败');
            return;
          }
          toast(
            r.ok
              ? '已翻译 ' + r.applied + ' 处' + (r.skipped ? '（跳过 ' + r.skipped + ' 处）' : '')
              : '翻译未完成：' + r.error,
          );
        })
        .catch(() => toast('翻译失败'));
    },
  });
  const foot = document.querySelector('#modalRoot .modal-foot');
  if (foot) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'btn';
    restore.textContent = '还原原文';
    restore.addEventListener('click', () => {
      omni.translateRestore()
        .then((r) => toast(r && r.ok ? '已还原原文' : (r && r.error) || '无可还原译文'))
        .catch(() => {});
      closeModal();
    });
    foot.insertBefore(restore, foot.firstChild);
  }
}

/** 设置面板里三个 P1 分组的全部接线（每次重渲染重新绑定）。 */
function wireP1Settings(body) {
  const ids = [
    'vaultToggle',
    'vaultAutoLock',
    'vaultAdd',
    'vaultDestroy',
    'printOpen',
    'printPageSize',
    'printOrientation',
    'printBgOn',
    'printBgOff',
    'transSelOn',
    'transSelOff',
    'translateEndpoint',
    'translateEndpointSave',
    'translatePageBtn',
    'translateRestoreBtn',
    'transModeOff',
    'transModeBuiltin',
    'transModeCustom',
    'translateBuiltinCopy',
    'translateBuiltinUrl',
    'transUpstreamOff',
    'transUpstreamOn',
    'transUpstreamProtocol',
    'transUpstreamUrl',
    'transUpstreamKey',
    'transUpstreamModel',
    'transUpstreamSave',
    'transUpstreamClearKey',
    'translateTestBtn',
  ];
  if (!IS_ELECTRON || !omni.vaultGet) {
    ids.forEach((id) => {
      const el = $(id);
      if (el) el.disabled = true;
    });
    [
      'vaultState',
      'translateState',
      'translatePageState',
      'translateBuiltinState',
      'translateUpstreamState',
      'translateTestState',
    ].forEach((id) => {
      const el = $(id);
      if (el) el.textContent = '仅桌面版可用';
    });
    return;
  }

  // --- 保险库 ---
  const refreshVault = async () => {
    const st = await omni.vaultGet().catch(() => null);
    const stateEl = $('vaultState');
    const listEl = $('vaultList');
    const toggle = $('vaultToggle');
    if (!st || !stateEl) return;
    stateEl.textContent = !st.exists
      ? '尚未建立 · 点右侧「建立保险库」'
      : st.locked
        ? '已锁定 · ' + (st.count || 0) + ' 条登录'
        : '已解锁 · ' + (st.count || 0) + ' 条登录 · ' + (st.sites || []).length + ' 个站点';
    if (toggle) toggle.textContent = !st.exists ? '建立保险库' : st.locked ? '解锁' : '锁定';
    const sel = $('vaultAutoLock');
    if (sel) sel.value = String(st.autoLockMs);
    const autoSaveSel = $('vaultAutoSave');
    if (autoSaveSel)
      autoSaveSel.value =
        st.settings?.autoSave === false
          ? 'off'
          : st.settings?.saveMode === 'silent'
            ? 'silent'
            : 'ask';
    const autoFillSel = $('vaultAutoFill');
    if (autoFillSel) autoFillSel.value = st.settings?.autoFill === false ? 'off' : 'on';
    if (!listEl) return;
    if (st.locked) {
      listEl.innerHTML = '<span class="ce-empty">解锁后可查看与管理</span>';
      return;
    }
    const list = await omni.vaultList().catch(() => []);
    listEl.innerHTML = (list || []).length
      ? list
          .map(
            (e) =>
              '<div class="ce-item" data-id="' +
              escapeHtml(e.id) +
              '"><span class="ce-name">' +
              escapeHtml(e.username || '(无用户名)') +
              ' · ' +
              escapeHtml(e.site) +
              '</span><button class="ce-view" type="button" data-view="' +
              escapeHtml(e.id) +
              '" title="查看账号密码">看</button><button class="ce-edit" type="button" data-edit="' +
              escapeHtml(e.id) +
              '" title="编辑">编</button><button class="ce-del" type="button" data-del="' +
              escapeHtml(e.id) +
              '" title="删除">×</button></div>',
          )
          .join('')
      : '<span class="ce-empty">还没有保存的登录</span>';
    listEl.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = await omni.vaultReveal(btn.dataset.view).catch(() => null);
        if (!r || !r.ok) {
          toast('查看失败：' + ((r && r.error) || '保险库已锁定'));
          return;
        }
        clearTimeout(vaultRevealTimer);
        openModal({
          title: '查看登录 · ' + (r.site || ''),
          okText: '关闭',
          bodyHTML:
            '<div style="font-size:13px;margin-bottom:10px">账号：<b id="vaultViewUser">' +
            escapeHtml(r.username || '') +
            '</b></div>' +
            '<div style="font-size:13px;margin-bottom:8px">密码：<span id="vaultViewPass">••••••••</span> ' +
            '<button class="btn ghost" id="vaultViewToggle" type="button">显示</button></div>' +
            '<small style="opacity:.7">明文默认隐藏，点「显示」后 30 秒自动遮盖；关闭弹窗即不再保留在页面上。</small>',
          onOpen: (card) => {
            const pass = card.querySelector('#vaultViewPass');
            const toggle = card.querySelector('#vaultViewToggle');
            let shown = false;
            const hide = () => {
              shown = false;
              if (pass) pass.textContent = '••••••••';
              if (toggle) toggle.textContent = '显示';
            };
            vaultRevealTimer = setTimeout(hide, 30000);
            modalCloseHook = () => {
              clearTimeout(vaultRevealTimer);
              if (pass) pass.textContent = '';
            };
            if (toggle)
              toggle.addEventListener('click', () => {
                shown = !shown;
                if (pass) pass.textContent = shown ? r.password : '••••••••';
                toggle.textContent = shown ? '隐藏' : '显示';
                clearTimeout(vaultRevealTimer);
                vaultRevealTimer = setTimeout(hide, 30000);
              });
          },
        });
      });
    });
    listEl.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('删除这条登录凭据？')) return;
        await omni.vaultRemove(btn.dataset.del);
        refreshVault();
      });
    });
    listEl.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = (list || []).find((e) => e.id === btn.dataset.edit);
        if (!entry) return;
        openModal({
          title: '编辑登录',
          okText: '保存',
          bodyHTML:
            '<label style="display:block;margin-bottom:8px;font-size:12px">网址（决定填充到哪个站点）<input name="url" type="url" value="' +
            escapeHtml(entry.url || '') +
            '" style="' +
            p1InputStyle +
            '"></label>' +
            '<label style="display:block;margin-bottom:8px;font-size:12px">用户名 / 邮箱<input name="username" value="' +
            escapeHtml(entry.username || '') +
            '" style="' +
            p1InputStyle +
            '"></label>' +
            '<label style="display:block;margin-bottom:8px;font-size:12px">新密码<small>（留空表示不修改；出于安全不回显原密码）</small><input name="password" type="text" placeholder="留空不修改" style="' +
            p1InputStyle +
            '"></label>' +
            '<label style="display:block;font-size:12px">备注（可选）<input name="note" value="' +
            escapeHtml(entry.note || '') +
            '" style="' +
            p1InputStyle +
            '"></label>',
          onSubmit: (v) => {
            if (!v.url) {
              toast('网址不能为空');
              return false;
            }
            // 空密码/备注不写入，沿用 update() 的「!== '' 才改」白名单语义
            const patch = { url: v.url, username: v.username, note: v.note, password: v.password };
            omni.vaultUpdate(entry.id, patch)
              .then((r) => {
                toast(r && r.ok ? '已更新' : '更新失败：' + ((r && r.error) || '未知'));
                if (r && r.ok) refreshVault();
              })
              .catch(() => toast('更新失败'));
          },
        });
      });
    });
  };
  const toggle = $('vaultToggle');
  if (toggle)
    toggle.addEventListener('click', async () => {
      const st = await omni.vaultGet();
      if (!st.exists || st.locked) {
        openVaultModal();
        return;
      }
      await omni.vaultLock();
      toast('已锁定，内存密钥已丢弃');
      refreshVault();
    });
  const autoLock = $('vaultAutoLock');
  if (autoLock)
    autoLock.addEventListener('change', async () => {
      await omni.vaultSetAutoLock(Number(autoLock.value));
      toast('自动锁定时间已保存');
    });
  const autoSaveSel = $('vaultAutoSave');
  if (autoSaveSel)
    autoSaveSel.addEventListener('change', async () => {
      const mode = autoSaveSel.value;
      const r = await omni.vaultSettings({ autoSave: mode !== 'off', saveMode: mode === 'silent' ? 'silent' : 'ask' })
        .catch(() => null);
      toast(r && r.ok ? '自动保存设置已生效' : '保存设置失败');
      refreshVault();
    });
  const autoFillSel = $('vaultAutoFill');
  if (autoFillSel)
    autoFillSel.addEventListener('change', async () => {
      const r = await omni.vaultSettings({ autoFill: autoFillSel.value === 'on' })
        .catch(() => null);
      toast(r && r.ok ? '自动填充设置已生效' : '保存设置失败');
      refreshVault();
    });
  const addBtn = $('vaultAdd');
  if (addBtn) addBtn.addEventListener('click', () => openVaultAddModal(refreshVault));
  const destroyBtn = $('vaultDestroy');
  if (destroyBtn)
    destroyBtn.addEventListener('click', async () => {
      if (!confirm('删除整个密码保险库？所有已保存登录将不可恢复，此操作不可撤销。')) return;
      await omni.vaultDestroy();
      toast('保险库已删除');
      refreshVault();
    });
  refreshVault();

  // --- 打印默认值 ---
  const syncPrint = (p) => {
    const size = $('printPageSize'),
      orient = $('printOrientation');
    if (size) size.value = p.pageSize;
    if (orient) orient.value = p.landscape ? 'landscape' : 'portrait';
    body
      .querySelectorAll('[data-print-bg]')
      .forEach((b) => b.classList.toggle('on', (b.dataset.printBg === 'on') === !!p.background));
    const row = $('printBackgroundRow');
    if (row)
      row.textContent = p.background
        ? '默认打印背景色与图片。'
        : '默认不打印背景色与图片（省墨）。';
  };
  syncPrint(getPrintPrefs());
  const sizeSel = $('printPageSize'),
    orientSel = $('printOrientation');
  if (sizeSel)
    sizeSel.addEventListener('change', () => {
      setPrintPrefs({ pageSize: sizeSel.value });
      syncPrint(getPrintPrefs());
    });
  if (orientSel)
    orientSel.addEventListener('change', () => {
      setPrintPrefs({ landscape: orientSel.value === 'landscape' });
      syncPrint(getPrintPrefs());
    });
  body.querySelectorAll('[data-print-bg]').forEach((b) =>
    b.addEventListener('click', () => {
      setPrintPrefs({ background: b.dataset.printBg === 'on' });
      syncPrint(getPrintPrefs());
    }),
  );
  const printOpen = $('printOpen');
  if (printOpen) printOpen.addEventListener('click', openPrintModal);

  // --- 翻译 ---
  const collectUpstreamForm = () => ({
    protocol: ($('transUpstreamProtocol') && $('transUpstreamProtocol').value) || 'libre',
    url: (($('transUpstreamUrl') && $('transUpstreamUrl').value) || '').trim(),
    model: (($('transUpstreamModel') && $('transUpstreamModel').value) || '').trim(),
    apiKey: (($('transUpstreamKey') && $('transUpstreamKey').value) || '').trim(),
  });
  const syncTranslate = (cfg) => {
    if (!cfg) return;
    const input = $('translateEndpoint');
    if (input) input.value = cfg.endpoint || '';
    body
      .querySelectorAll('[data-translate-selection]')
      .forEach((b) =>
        b.classList.toggle('on', (b.dataset.translateSelection === 'on') === !!cfg.selection),
      );
    const mode = cfg.mode || (cfg.builtin ? 'builtin' : cfg.endpoint ? 'custom' : 'off');
    body
      .querySelectorAll('[data-translate-mode]')
      .forEach((b) => b.classList.toggle('on', b.dataset.translateMode === mode));
    const builtin = $('translateBuiltinUrl');
    if (builtin) builtin.value = cfg.builtinUrl || '（未就绪）';
    const bs = $('translateBuiltinState');
    if (bs)
      bs.textContent = cfg.builtinUrl
        ? '仅本机可访问 · 每次启动更换 token · 复制后外部脚本可直接 POST（GET /help 看协议）'
        : '内置端点未就绪（不影响自定义端点）';

    const up = cfg.upstream || {};
    body
      .querySelectorAll('[data-upstream]')
      .forEach((b) => b.classList.toggle('on', (b.dataset.upstream === 'on') === !!up.enabled));
    const setV = (id, v) => {
      const el = $(id);
      if (el) el.value = v || '';
    };
    setV('transUpstreamProtocol', up.protocol || 'libre');
    setV('transUpstreamUrl', up.url);
    setV('transUpstreamModel', up.model);
    const key = $('transUpstreamKey');
    if (key) {
      key.value = '';
      key.placeholder = up.hasApiKey
        ? '已保存密钥（留空 = 不改动）'
        : 'API Key（可选；留空 = 不使用）';
    }
    const us = $('translateUpstreamState');
    if (us)
      us.textContent =
        up.enabled && up.url
          ? '已启用 · ' +
            (cfg.upstreamExternal
              ? '外部 https 上游（页面文本会发往你的服务）'
              : '本机回环上游（不出公网）') +
            ' · ' +
            (up.protocol === 'openai' ? 'OpenAI 兼容' : 'LibreTranslate 风格')
          : '关闭 · 内置端点使用完全离线词典（零网络请求；长句仅做词汇级替换）';

    const st = $('translateState');
    if (st)
      st.textContent = !cfg.pageTranslateEnabled
        ? '完全离线 · 仅划词翻译（内置词典，零网络请求）'
        : mode === 'builtin'
          ? '内置端点 · ' +
            (up.enabled && up.url ? '转发自建上游' : '完全离线词典') +
            ' · ' +
            (cfg.external ? '文本会发往你配置的服务' : '文本不出本机') +
            ' · 目标 ' +
            cfg.target
          : '自定义端点 · ' +
            (cfg.external ? '外部 https（页面文本会外发）' : '本机回环（不外发到公网）') +
            ' · 目标 ' +
            cfg.target;
    const btn = $('translatePageBtn');
    if (btn) btn.disabled = !cfg.pageTranslateEnabled;
    const restore = $('translateRestoreBtn');
    if (restore) restore.disabled = !cfg.pageTranslateEnabled;
    const testBtn = $('translateTestBtn');
    if (testBtn) testBtn.disabled = !cfg.pageTranslateEnabled;
  };
  omni.translateGet()
    .then(syncTranslate)
    .catch(() => {});
  body.querySelectorAll('[data-translate-selection]').forEach((b) =>
    b.addEventListener('click', async () => {
      const r = await omni.translateSet({ selection: b.dataset.translateSelection === 'on' })
        .catch(() => null);
      syncTranslate(r && r.config);
      toast('划词翻译已' + (b.dataset.translateSelection === 'on' ? '开启' : '关闭'));
    }),
  );
  body.querySelectorAll('[data-translate-mode]').forEach((b) =>
    b.addEventListener('click', async () => {
      const m = b.dataset.translateMode;
      const r = await omni.translateSet({ mode: m }).catch(() => null);
      if (!r || !r.ok) {
        toast('切换失败：' + ((r && r.error) || '端点未就绪'));
        return;
      }
      syncTranslate(r.config);
      toast(
        m === 'off'
          ? '已恢复完全离线（整页翻译不外发）'
          : m === 'builtin'
            ? '已启用内置端点'
            : '已切换到自定义端点',
      );
    }),
  );
  const builtinCopy = $('translateBuiltinCopy');
  if (builtinCopy)
    builtinCopy.addEventListener('click', async () => {
      const v = ($('translateBuiltinUrl') && $('translateBuiltinUrl').value) || '';
      if (v.indexOf('http') !== 0) {
        toast('内置端点未就绪');
        return;
      }
      try {
        await navigator.clipboard.writeText(v);
        toast('已复制内置端点地址（含 token）');
      } catch {
        toast('复制失败，请手动选中输入框复制');
      }
    });
  body.querySelectorAll('[data-upstream]').forEach((b) =>
    b.addEventListener('click', async () => {
      const on = b.dataset.upstream === 'on';
      const patch = { enabled: on };
      if (on) {
        Object.assign(patch, collectUpstreamForm());
        if (!patch.url) {
          toast('请先填写上游地址，再开启转发');
          return;
        }
      }
      const r = await omni.translateSet({ upstream: patch }).catch(() => null);
      if (!r || !r.ok) {
        toast('保存失败：' + ((r && r.error) || '上游地址不合法'));
        return;
      }
      syncTranslate(r.config);
      toast(on ? '已开启上游转发' : '已恢复离线词典');
    }),
  );
  const upSave = $('transUpstreamSave');
  if (upSave)
    upSave.addEventListener('click', async () => {
      const r = await omni.translateSet({ upstream: collectUpstreamForm() })
        .catch(() => null);
      if (!r || !r.ok) {
        toast('保存失败：' + ((r && r.error) || '上游地址不合法'));
        return;
      }
      syncTranslate(r.config);
      toast('上游配置已保存');
    });
  const upClear = $('transUpstreamClearKey');
  if (upClear)
    upClear.addEventListener('click', async () => {
      const r = await omni.translateSet({ upstream: { clearApiKey: true } })
        .catch(() => null);
      syncTranslate(r && r.config);
      toast('已清除保存的密钥');
    });
  const epSave = $('translateEndpointSave');
  if (epSave)
    epSave.addEventListener('click', async () => {
      const ep = (($('translateEndpoint') && $('translateEndpoint').value) || '').trim();
      const r = await omni.translateSet({ endpoint: ep, mode: ep ? 'custom' : 'off' })
        .catch(() => null);
      if (!r || !r.ok) {
        toast('保存失败：' + ((r && r.error) || '端点不合法'));
        return;
      }
      syncTranslate(r.config);
      toast(ep ? '端点已保存，已切换到自定义来源' : '已恢复完全离线模式');
    });
  const testBtn = $('translateTestBtn');
  if (testBtn)
    testBtn.addEventListener('click', async () => {
      const ts = $('translateTestState');
      if (ts) ts.textContent = '测试中…（只发送固定短句）';
      const r = await omni.translateTest().catch(() => null);
      if (ts)
        ts.textContent =
          r && r.ok
            ? '已连通 · ' +
              (r.mode === 'builtin' ? '内置端点' : '自定义端点') +
              ' · ' +
              r.latencyMs +
              'ms · 示例：' +
              r.sample +
              (r.external ? ' · 译文由外部服务产生' : ' · 未外发')
            : '测试失败：' + ((r && r.error) || '端点不可达');
    });
  const transPage = $('translatePageBtn');
  if (transPage)
    transPage.addEventListener('click', async () => {
      const st = $('translatePageState');
      if (st) st.textContent = '翻译中…';
      const r = await omni.translatePage({}).catch(() => null);
      if (st)
        st.textContent =
          r && r.ok
            ? '已翻译 ' + r.applied + ' 处' + (r.skipped ? '（跳过 ' + r.skipped + ' 处）' : '')
            : '未翻译：' + ((r && r.error) || '失败');
    });
  const transRestore = $('translateRestoreBtn');
  if (transRestore)
    transRestore.addEventListener('click', async () => {
      const r = await omni.translateRestore().catch(() => null);
      const st = $('translatePageState');
      if (st) st.textContent = r && r.ok ? '已还原原文' : (r && r.error) || '还原失败';
    });
}

/** 档案行的行内编辑 / 删除确认状态：同一时刻只允许一行处于该状态 */
let profileEditingId = null;
let profileConfirmId = null;

/** 档案操作图标：与工具栏同源（24 视图、1.6 描边、currentColor） */
const PROFILE_ICONS = {
  rename:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.8 19.2h3.4L19 8.4l-3.4-3.4L4.8 15.8z" /><path d="M14.6 6l3.4 3.4" /></svg>',
  remove:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.4 7.4h13.2" /><path d="M9.6 7.4V5.3h4.8v2.1" /><path d="M7.3 7.4l.9 11.3h7.6l.9-11.3" /></svg>',
};

/** 渲染档案列表到指定容器（设置面板与账号栏共用） */
function renderProfileItems(host) {
  if (!host || !acc || !profileRegistry) return;
  const esc = (s) => MB_PURE.escapeHtml(s);
  host.innerHTML = profileRegistry.profiles
    .map((p) => {
      const active = p.id === profileRegistry.activeId;
      const isDef = acc.isDefault(p.id);
      const name = esc(p.name);
      const pid = esc(p.id);

      // 行内改名：输入框直接替换名称区，Enter 保存 / Esc 取消，不弹原生 prompt
      if (profileEditingId === p.id) {
        return `<div class="profile-item editing" data-profile="${pid}">
          <input class="profile-edit" type="text" maxlength="${acc.NAME_MAX}" value="${name}" aria-label="档案新名称">
          <span class="profile-ops">
            <button class="profile-textbtn" type="button" data-profile-rename-save="${pid}">保存</button>
            <button class="profile-textbtn" type="button" data-profile-rename-cancel="${pid}">取消</button>
          </span>
        </div>`;
      }

      // 行内删除确认：危险动作就地二次确认，并写明后果，不弹原生 confirm
      if (profileConfirmId === p.id) {
        return `<div class="profile-item confirming" data-profile="${pid}">
          <span class="profile-main">
            <span class="profile-name">${name}</span>
            <span class="profile-meta danger">书签与历史一并删除</span>
          </span>
          <span class="profile-ops">
            <button class="profile-textbtn danger" type="button" data-profile-remove-confirm="${pid}">删除</button>
            <button class="profile-textbtn" type="button" data-profile-remove-cancel="${pid}">取消</button>
          </span>
        </div>`;
      }

      // 常态行：左半区整块即「切换」，右侧只留图标操作（安静态半透明，悬停加深）
      // 只有「当前使用 / 主档案」带副行说明，其余档案不重复「独立档案」这类同义噪音
      const meta = active ? '当前使用' : isDef ? '主档案' : '';
      return `<div class="profile-item${active ? ' active' : ''}" data-profile="${pid}">
        <button class="profile-main" type="button" data-profile-switch="${pid}"${active ? ' aria-current="true"' : ` title="切换到「${name}」"`}>
          <span class="profile-name">${name}</span>
          ${meta ? `<span class="profile-meta">${meta}</span>` : ''}
        </button>
        <span class="profile-ops">
          <button class="profile-op" type="button" data-profile-rename="${pid}" title="重命名" aria-label="重命名 ${name}">${PROFILE_ICONS.rename}</button>
          ${
            isDef || active
              ? ''
              : `<button class="profile-op danger" type="button" data-profile-remove="${pid}" title="删除档案" aria-label="删除 ${name}">${PROFILE_ICONS.remove}</button>`
          }
        </span>
      </div>`;
    })
    .join('');
}

/** 刷新全部档案视图（设置面板 + 账号栏），保证两处行为一致 */
function renderProfileList() {
  renderProfileItems($('profileList'));
  renderProfileItems($('acctProfileList'));
  updateProfileAddState();
  // 进入行内改名后，把焦点放到当前可见的那个输入框（两处视图共用一份状态）
  if (profileEditingId) requestAnimationFrame(focusProfileEditor);
}

/** 聚焦当前可见的档案改名输入框 */
function focusProfileEditor() {
  const pop = $('accountPopover');
  const host = pop && !pop.hidden ? $('acctProfileList') : $('profileList');
  const input =
    (host && host.querySelector('.profile-edit')) || document.querySelector('.profile-edit');
  if (!input) return;
  input.focus();
  input.select();
}

/** 档案达到上限时禁用新建入口并说明原因（设置面板与账号栏同步） */
function updateProfileAddState() {
  if (!acc || !profileRegistry) return;
  const full = profileRegistry.profiles.length >= acc.MAX_PROFILES;
  const hint = full ? '已达 ' + acc.MAX_PROFILES + ' 个档案上限' : '新档案名称（最多 20 字）';
  [
    [$('acctNewName'), $('acctAddBtn')],
    [$('profileNewName'), $('profileAddBtn')],
  ].forEach(([input, btn]) => {
    if (input) {
      input.disabled = full;
      input.placeholder = hint;
      input.title = full ? hint : '';
    }
    if (btn) btn.disabled = full;
  });
  const count = $('acctCount');
  if (count) count.textContent = profileRegistry.profiles.length + ' / ' + acc.MAX_PROFILES;
}

/** 档案列表键盘：改名输入框 Enter 保存、Esc 只退出改名（不连带收起面板） */
function bindProfileListKeys(list) {
  if (!list) return;
  list.addEventListener('keydown', (ev) => {
    const input = ev.target.closest && ev.target.closest('.profile-edit');
    if (!input) return;
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const item = input.closest('.profile-item');
      const save = item && item.querySelector('[data-profile-rename-save]');
      if (save && handleProfileAction(save)) renderProfileList();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      profileEditingId = null;
      renderProfileList();
    }
  });
}

/**
 * 档案动作分发（设置面板与账号栏共用）：从按钮 dataset 读取动作与目标。
 * 返回 true 表示调用方应刷新视图；切换档案会重载页面，返回 false。
 */
function handleProfileAction(btn) {
  if (!btn || !acc) return false;
  const ds = btn.dataset;

  if (ds.profileSwitch) {
    if (ds.profileSwitch === profileRegistry.activeId) return false;
    const next = acc.switchProfile(profileRegistry, ds.profileSwitch);
    if (!next) return false;
    // 先存旧档案（含 250ms 防抖未落盘部分），再切注册表，然后整页重载：
    // init() 会重新 loadState() 读新键，所有标签视图/主题/角标天然重建，零状态残留。
    persistNow();
    saveProfileRegistry(next);
    location.reload();
    return false;
  }

  if (ds.profileRename) {
    profileEditingId = ds.profileRename;
    profileConfirmId = null;
    return true;
  }

  if (ds.profileRenameSave) {
    const item = btn.closest('.profile-item');
    const input = item && item.querySelector('.profile-edit');
    const next = input
      ? acc.renameProfile(profileRegistry, ds.profileRenameSave, input.value)
      : null;
    profileEditingId = null;
    if (!next) {
      toast('改名失败：名称为空或重复');
      return true;
    }
    saveProfileRegistry(next);
    return true;
  }

  if (ds.profileRenameCancel) {
    profileEditingId = null;
    return true;
  }

  if (ds.profileRemove) {
    profileConfirmId = ds.profileRemove;
    profileEditingId = null;
    return true;
  }

  if (ds.profileRemoveCancel) {
    profileConfirmId = null;
    return true;
  }

  if (ds.profileRemoveConfirm) {
    const next = acc.removeProfile(profileRegistry, ds.profileRemoveConfirm);
    profileConfirmId = null;
    if (!next) return true;
    try {
      localStorage.removeItem(acc.storageKeyFor(ds.profileRemoveConfirm));
    } catch (_) {}
    persistNow();
    saveProfileRegistry(next);
    toast('已删除档案');
    return true;
  }
  return false;
}

/** 新建档案（设置面板与账号栏共用） */
function addProfileFromInput(inputEl) {
  if (!acc || !inputEl) return;
  const res = acc.addProfile(
    profileRegistry,
    inputEl.value || '',
    new Date().toISOString(),
    Math.random(),
  );
  if (!res) {
    toast('新建失败：名称为空/重复，或已达档案上限');
    return;
  }
  // 先保存当前档案，避免 250ms 防抖丢数据
  persistNow();
  saveProfileRegistry(res.reg);
  profileEditingId = null;
  profileConfirmId = null;
  inputEl.value = '';
  renderProfileList();
  toast('已新建档案，切换到该档案即可进入');
}

/** 导出当前档案的可同步快照（历史刻意排除：隐私敏感且量大） */
function exportSyncSnapshot() {
  return {
    profileId: activeProfileId(),
    rev: 0,
    deviceId: 'renderer-' + MB_WINDOW_ID,
    updatedAt: Date.now(),
    data: {
      bookmarks: state.bookmarks,
      settings: { ...state.settings },
      shortcuts: state.shortcuts,
    },
    tombstones: { bookmarks: [], shortcuts: [] },
  };
}

/** 绑定档案管理器与云同步事件 */
async function bindAccountSettings() {
  if (!acc) return;
  renderProfileList();

  const addBtn = $('profileAddBtn');
  const addInput = $('profileNewName');
  if (addBtn) addBtn.addEventListener('click', () => addProfileFromInput(addInput));
  if (addInput)
    addInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && addBtn && !addBtn.disabled) {
        ev.preventDefault();
        addBtn.click();
      }
    });

  const list = $('profileList');
  if (list) {
    list.addEventListener('click', (ev) => {
      if (handleProfileAction(ev.target.closest('button'))) renderProfileList();
    });
    bindProfileListKeys(list);
  }

  // 云同步状态由主进程驱动；未配置时明确显示离线，不做任何请求
  const hint = $('accountSyncHint');
  const syncBtn = $('accountSyncBtn');
  if (window.omnibox && omni.accountStatus) {
    try {
      const st = await omni.accountStatus();
      if (st && st.ok && hint && st.endpointConfigured) {
        hint.textContent = st.signedIn
          ? '已连接自建服务。同步只上传书签/设置/快捷入口，历史不同步。'
          : '已配置服务但尚未登录。可在连接后同步。';
      }
    } catch (_) {}
  }
  if (syncBtn) syncBtn.addEventListener('click', () => runAccountSync(syncBtn));
}

/** 执行云同步（设置面板与账号栏共用）；未配置服务时明确提示"只在本机"，不发请求 */
async function runAccountSync(btn) {
  if (!window.omnibox || !omni.accountSync) {
    toast('当前为网页模式，云同步不可用');
    return;
  }
  // 双保险：按钮状态由 applyAccountSyncState 驱动，这里再查一次事实，避免旧缓存误发请求
  let st = accountStatusCache;
  if (!st) {
    try {
      st = await omni.accountStatus();
    } catch (_) {}
  }
  if (!(st && st.ok && st.endpointConfigured && st.signedIn)) {
    toast('云同步未启用（数据只在本机）');
    return;
  }
  btn.disabled = true;
  try {
    const r = await omni.accountSync(exportSyncSnapshot());
    if (r && r.skipped) toast('云同步未启用（数据只在本机）');
    else if (r && r.ok) toast('同步完成');
    else toast('同步失败：' + ((r && r.error) || '未知错误'));
  } catch (e) {
    toast('同步失败：' + (e && e.message ? e.message : '未知错误'));
  } finally {
    btn.disabled = false;
  }
}

/* ==================== 账号栏（工具栏头像下拉面板） ==================== */

/** 最近一次主进程账号状态：同步按钮、说明文案与同步动作共用同一份事实 */
let accountStatusCache = null;

/** 档案创建时间格式化：坏数据回落「创建于本机」，不显示 Invalid Date */
function formatProfileCreated(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '创建于本机';
  try {
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '创建于本机';
    return (
      '创建于 ' +
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  } catch (_) {
    return '创建于本机';
  }
}

/** 用户中心四项统计与宫格角标：全部读当前档案的真实数据，不写死 */
function updateAccountStats() {
  const convCount =
    aiChatConvs && Array.isArray(aiChatConvs.conversations) ? aiChatConvs.conversations.length : 0;
  const values = {
    Bookmarks: state.bookmarks.length,
    History: state.history.length,
    Chat: convCount,
    Shortcuts: state.shortcuts.length,
  };
  for (const [key, value] of Object.entries(values)) {
    const el = $('acctStat' + key);
    if (el) el.textContent = String(value);
  }
  const projectCount =
    typeof rtGroups === 'function' ? rtGroups().length : roundtableStateCache ? 1 : 0;
  const badges = {
    acctTileBookmarks: values.Bookmarks,
    acctTileHistory: values.History,
    acctTileChat: values.Chat,
    acctTilePrompts: Array.isArray(AI_PROMPT_PRESETS) ? AI_PROMPT_PRESETS.length : 0,
    acctTileGroups: state.groups.length,
    acctTileDownloads: state.downloads.length,
    acctTileProjects: projectCount,
  };
  for (const [id, value] of Object.entries(badges)) {
    const el = $(id);
    if (!el) continue;
    el.hidden = !value;
    el.textContent = value > 99 ? '99+' : String(value);
  }
  const subs = {
    acctSubChat: values.Chat + ' 个本地会话',
    acctSubPrompts:
      (Array.isArray(AI_PROMPT_PRESETS) ? AI_PROMPT_PRESETS.length : 0) + ' 条本机模板',
    acctSubBookmarks: values.Bookmarks + ' 条收藏',
    acctSubGroups: state.groups.length + ' 个分组',
    acctSubHistory: values.History + ' 条记录',
    acctSubDownloads: state.downloads.length + ' 个文件',
    acctSubProjects: projectCount + ' 个项目群',
  };
  for (const [id, text] of Object.entries(subs)) {
    const el = $(id);
    if (el) el.textContent = text;
  }
  const hint = $('acctOverviewHint');
  if (hint) hint.textContent = window.omnibox ? '只统计这台设备' : '网页演示 · 只读统计';
  // 私密收藏：锁定态不显示条数（避免泄露），解锁态显示内存中的条数
  const privSub = $('acctSubPrivate');
  const privBadge = $('acctTilePrivate');
  if (privSub)
    privSub.textContent =
      privateBmReady && !privateBmLocked ? privateBmItems.length + ' 条私密' : '加密存储';
  if (privBadge)
    privBadge.hidden = !(privateBmReady && !privateBmLocked && privateBmItems.length > 0);
  void refreshVaultBadge();
}

/** 密码入口角标：真实读取保险库状态，只写状态文字，不暴露任何条目或密码 */
async function refreshVaultBadge() {
  const badge = $('acctTileVault');
  const tile = badge && badge.closest('.acct-tile');
  if (!badge || !tile) return;
  const sub = $('acctSubVault');
  const fallback = () => {
    badge.hidden = true;
    tile.title = window.omnibox ? '密码保险库 · 尚未建立' : '密码保险库 · 桌面端可用';
    if (sub) sub.textContent = window.omnibox ? '尚未建立保险库' : '桌面端可用';
  };
  if (!window.omnibox || !omni.vaultGet) {
    fallback();
    return;
  }
  try {
    const st = await omni.vaultGet();
    if (!st || !st.exists) {
      fallback();
    } else if (st.locked) {
      badge.hidden = false;
      badge.textContent = '锁';
      tile.title = '密码保险库已锁定 · ' + (st.count || 0) + ' 条登录';
      if (sub) sub.textContent = '已锁定 · ' + (st.count || 0) + ' 条登录';
    } else {
      badge.hidden = false;
      badge.textContent = st.count > 99 ? '99+' : String(st.count || 0);
      tile.title = '密码保险库已解锁 · ' + (st.count || 0) + ' 条登录';
      if (sub) sub.textContent = '已解锁 · ' + (st.count || 0) + ' 条登录';
    }
  } catch (_) {
    fallback();
  }
}

/** 同步区完全由主进程状态驱动：未配置时按钮禁用且写明原因，不发任何请求 */
function applyAccountSyncState(st) {
  accountStatusCache = st;
  const configured = !!(st && st.ok && st.endpointConfigured);
  const connected = configured && !!st.signedIn;
  const btn = $('acctSyncBtn');
  if (btn) {
    btn.disabled = !connected;
    btn.textContent = connected ? '立即同步' : configured ? '等待登录' : '同步未启用';
    btn.title = connected
      ? '同步书签 / 设置 / 快捷入口，历史不同步'
      : configured
        ? '已配置服务，请先登录'
        : '未配置同步服务，数据只在本机';
  }
  const hint = $('acctSyncHint');
  if (hint) {
    hint.dataset.state = connected ? 'connected' : configured ? 'configured' : 'local';
    hint.textContent = connected
      ? '已连接 · 只同步书签/设置/快捷入口，历史不同步'
      : configured
        ? '已配置服务但未登录 · 数据仍只在本机'
        : '未配置同步服务 · 数据只在本机';
  }
}

/** 刷新账号栏头部：当前档案名、创建时间、徽标、统计、同步状态、档案列表 */
async function refreshAccountBar() {
  const nameEl = $('acctActiveName');
  const statusEl = $('acctStatus');
  const badge = $('accountBadge');
  const avatar = $('acctAvatar');
  if (!acc || !profileRegistry) return;

  const cur = acc.findProfile(profileRegistry, activeProfileId());
  const name = cur ? cur.name : '默认档案';
  // 正在就地改名时不要覆盖输入框
  if (nameEl && !nameEl.parentElement?.querySelector('.acct-name-input')) nameEl.textContent = name;
  if (avatar) avatar.textContent = Array.from(name)[0] || '默';
  const created = $('acctCreated');
  if (created) created.textContent = formatProfileCreated(cur && cur.createdAt);
  renderProfileList();
  updateAccountStats();

  // 同步状态完全由主进程驱动；未配置时明确显示离线，不做任何请求
  let st = null;
  if (window.omnibox && omni.accountStatus) {
    try {
      st = await omni.accountStatus();
    } catch (_) {}
  }
  applyAccountSyncState(st);
  const connected = !!(st && st.ok && st.endpointConfigured && st.signedIn);
  const configured = !!(st && st.ok && st.endpointConfigured);
  if (statusEl) {
    statusEl.textContent = connected
      ? '已连接云同步 · 历史不同步'
      : configured
        ? '已配置服务 · 未登录'
        : '本地 · 数据只在本机';
    statusEl.dataset.state = connected ? 'connected' : configured ? 'configured' : 'local';
  }
  if (badge) {
    badge.hidden = !connected;
    badge.classList.toggle('on', connected);
  }
  const localStat = $('acctLocalStat');
  if (localStat)
    localStat.textContent = `历史 ${state.history.length} 条 · 快捷 ${state.shortcuts.length} 个`;
  syncAiHeroModel();
}

/** 点头像旁的名字就地改名：Enter 保存 / Esc 取消 / 失焦保存，复用档案注册表校验 */
function startHeaderRename() {
  const btn = $('acctActiveName');
  const ident = btn && btn.parentElement;
  if (!btn || !ident || !acc || !profileRegistry || ident.querySelector('.acct-name-input')) return;
  const cur = acc.findProfile(profileRegistry, activeProfileId());
  const input = document.createElement('input');
  input.className = 'acct-name-input';
  input.type = 'text';
  input.maxLength = acc.NAME_MAX;
  input.value = cur ? cur.name : '默认档案';
  input.setAttribute('aria-label', '档案名称');
  btn.hidden = true;
  ident.insertBefore(input, btn.nextSibling);
  input.focus();
  input.select();
  const finish = (save) => {
    if (!input.isConnected) return;
    if (save) {
      const next = acc.renameProfile(profileRegistry, activeProfileId(), input.value);
      if (next) {
        saveProfileRegistry(next);
        toast('档案已重命名');
      } else toast('名称不能为空，也不能与已有档案重名');
    }
    input.remove();
    btn.hidden = false;
    void refreshAccountBar();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true), { once: true });
}

/** 导出当前档案的本地数据快照（JSON）；不含历史，与云同步范围一致 */
function exportCurrentProfile() {
  if (!acc || !profileRegistry) return;
  const cur = acc.findProfile(profileRegistry, activeProfileId());
  if (!cur) return;
  let data = {};
  try {
    data = JSON.parse(localStorage.getItem(currentStorageKey()) || '{}') || {};
  } catch (_) {}
  const payload = {
    format: 'mini-browser-profile',
    version: 1,
    profile: { name: cur.name },
    exportedAt: new Date().toISOString(),
    data,
  };
  try {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'minibrowser-' + String(cur.name).replace(/[\\/:*?"<>|]/g, '_') + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    toast('已导出「' + cur.name + '」的本地数据');
  } catch (_) {
    toast('导出失败，当前环境不支持文件下载');
  }
}

/** 导入档案 JSON：校验格式与大小，生成为新档案（不覆盖任何现有档案） */
async function importProfileFile(file) {
  if (!file || !acc || !profileRegistry) return;
  if (file.size > 5 * 1024 * 1024) {
    toast('文件过大，档案快照最多 5 MB');
    return;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(await file.text());
  } catch (_) {
    toast('文件不是有效的 JSON');
    return;
  }
  if (
    !parsed ||
    parsed.format !== 'mini-browser-profile' ||
    !parsed.data ||
    typeof parsed.data !== 'object' ||
    Array.isArray(parsed.data)
  ) {
    toast('不是迷你浏览器档案快照');
    return;
  }
  const baseName = acc.sanitizeName(parsed.profile && parsed.profile.name) || '导入的档案';
  let name = baseName;
  let n = 2;
  while (profileRegistry.profiles.some((p) => p && p.name === name))
    name = (baseName + ' ' + n++).slice(0, acc.NAME_MAX);
  const added = acc.addProfile(profileRegistry, name, new Date().toISOString(), Math.random());
  if (!added) {
    toast('档案已达上限，请先删除一个再导入');
    return;
  }
  const key = acc.withWindowSuffix(acc.storageKeyFor(added.id), MB_WINDOW_ID);
  try {
    localStorage.setItem(key, JSON.stringify(parsed.data));
  } catch (_) {
    toast('导入失败，本地存储空间不足');
    return;
  }
  saveProfileRegistry(added.reg);
  renderProfileList();
  toast('已导入为「' + name + '」，可在列表中切换');
}

/** 用户中心磁贴：只连到已有能力，未做的绝不伪装成已开通 */
/**
 * 我的内容：跨对话 AI 资产总览（阶段1 · 只读）
 * 数据来自 aichat:asset-list 投影；二维筛选（来源 × 类型）与搜索都在渲染层做，
 * 不改任何数据层契约。正文 / 路径仍走原有逐对话门面，这里只列索引。
 */
const ASSET_FILTERS = {
  source: [
    ['all', '全部来源'],
    ['aichat', '对话'],
    ['workbench', '产物'],
    ['doc', '文档导出'],
    ['file', '本地文件'],
    ['model3d', '3D 模型'],
  ],
  kind: [
    ['all', '全部类型'],
    ['conversation', '对话'],
    ['report', '文档'],
    ['csv', '数据'],
    ['json', '数据'],
    ['text', '文本'],
    ['note', '笔记'],
    ['binary', '文件'],
  ],
  pin: [
    ['all', '全部内容'],
    ['favorite', '收藏'],
    ['pinned', '置顶'],
  ],
};

/** 阶段3：收藏 / 置顶只存这台设备的 localStorage，不回主进程、不联网、不改索引投影。 */
const ASSET_PIN_KEY = 'mini-browser.asset-pin.v1';
const ASSET_PIN_MAX = 300;

function loadAssetPins() {
  const empty = () => ({ favorites: new Set(), pinned: new Set() });
  try {
    const raw = JSON.parse(localStorage.getItem(ASSET_PIN_KEY) || '{}');
    const clean = (v) =>
      Array.isArray(v)
        ? v
            .filter((x) => typeof x === 'string' && /^(conv|art|file|m3d):[^\s]{1,160}$/.test(x))
            .slice(0, ASSET_PIN_MAX)
        : [];
    const out = empty();
    out.favorites = new Set(clean(raw.favorites));
    out.pinned = new Set(clean(raw.pinned));
    return out;
  } catch (_) {
    return empty();
  }
}
let assetPins = loadAssetPins();

function saveAssetPins() {
  try {
    localStorage.setItem(
      ASSET_PIN_KEY,
      JSON.stringify({
        favorites: [...assetPins.favorites].slice(0, ASSET_PIN_MAX),
        pinned: [...assetPins.pinned].slice(0, ASSET_PIN_MAX),
      }),
    );
  } catch (_) {
    /* 本机存储不可用时只保留本次会话的内存状态 */
  }
}

function assetPinToggle(kind, id) {
  if (kind !== 'favorites' && kind !== 'pinned') return;
  const key = String(id || '');
  if (!/^(conv|art|file|m3d):[^\s]{1,160}$/.test(key)) return;
  const set = assetPins[kind];
  if (set.has(key)) set.delete(key);
  else if (set.size < ASSET_PIN_MAX) set.add(key);
  saveAssetPins();
}

let assetLibItems = [];
let assetLibFilter = { source: 'all', kind: 'all', pin: 'all', q: '' };

function assetLibVisible() {
  const f = assetLibFilter;
  const q = f.q.trim().toLowerCase();
  return (
    assetLibItems
      .filter((it) => {
        if (f.source !== 'all' && it.source !== f.source) return false;
        if (f.kind !== 'all' && it.kind !== f.kind) return false;
        if (f.pin === 'favorite' && !assetPins.favorites.has(it.id)) return false;
        if (f.pin === 'pinned' && !assetPins.pinned.has(it.id)) return false;
        if (!q) return true;
        return [it.title, it.label, it.sourceLabel, it.convId].some((v) =>
          String(v || '')
            .toLowerCase()
            .includes(q),
        );
      })
      // 置顶项永远排前；同组内保持主进程给的时间倒序，不自行重排时间
      .sort((a, b) => Number(assetPins.pinned.has(b.id)) - Number(assetPins.pinned.has(a.id)))
  );
}

function assetLibTime(ts) {
  const n = Number(ts) || 0;
  if (!n) return '';
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN');
}

async function openAssetLibrary() {
  const api = omni?.aiChatAssetList;
  if (typeof api !== 'function') {
    toast('当前环境不支持内容总览（Web 演示）');
    return;
  }
  openModal({
    title: '我的内容',
    bodyHTML:
      '<div class="assetlib" id="assetLib">' +
      '<div class="assetlib-tools" id="assetLibTools"></div>' +
      '<div class="assetlib-list" id="assetLibList"><div class="assetlib-state">读取本机内容…</div></div>' +
      '<div class="assetlib-foot">只列本机索引 · 收藏与置顶只存这台设备 · 正文与文件请打开原对话查看</div>' +
      '</div>',
    okText: '关闭',
    onOpen(card) {
      card.classList.add('modal--wide');
      const foot = card.querySelector('.modal-foot');
      if (foot) {
        const ok = foot.querySelector('[data-ok]');
        if (ok) ok.textContent = '关闭';
        const cancel = foot.querySelector('[data-cancel]');
        if (cancel) cancel.hidden = true;
      }
      const tools = card.querySelector('#assetLibTools');
      const list = card.querySelector('#assetLibList');

      const draw = () => {
        tools.textContent = '';
        for (const group of ['source', 'kind', 'pin']) {
          const row = document.createElement('div');
          row.className = 'assetlib-row';
          for (const [value, label] of ASSET_FILTERS[group]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'assetlib-chip' + (assetLibFilter[group] === value ? ' on' : '');
            b.textContent = label;
            b.dataset.assetFilter = group;
            b.dataset.assetValue = value;
            row.appendChild(b);
          }
          tools.appendChild(row);
        }
        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'assetlib-search';
        search.placeholder = '搜索标题 / 类型 / 对话';
        search.value = assetLibFilter.q;
        search.setAttribute('aria-label', '搜索我的内容');
        search.addEventListener('input', () => {
          assetLibFilter.q = search.value || '';
          renderList();
        });
        tools.appendChild(search);

        renderList();
      };

      const renderList = () => {
        const shown = assetLibVisible();
        list.textContent = '';
        if (!shown.length) {
          const empty = document.createElement('div');
          empty.className = 'assetlib-state';
          if (!assetLibItems.length) {
            empty.innerHTML =
              '<b>还没有创作内容</b><span>先在对话里产出内容，这里会自动汇总。</span>';
            const cta = document.createElement('button');
            cta.type = 'button';
            cta.className = 'btn primary';
            cta.textContent = '立即开始对话';
            cta.addEventListener('click', () => {
              closeModal();
              openAiChat();
              if (!aiChatFullscreen) toggleAiChatFullscreen();
            });
            empty.appendChild(cta);
          } else if (assetLibFilter.pin === 'favorite') {
            empty.textContent = '还没有收藏内容，点条目右侧的 ☆ 收藏。';
          } else if (assetLibFilter.pin === 'pinned') {
            empty.textContent = '还没有置顶内容，点条目右侧的 ↑ 置顶。';
          } else {
            empty.textContent = '没有匹配的内容，换个筛选或关键词试试。';
          }
          list.appendChild(empty);
          return;
        }
        for (const it of shown) {
          const row = document.createElement('div');
          row.className = 'assetlib-item-row';
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'assetlib-item';
          open.dataset.assetConv = it.convId || '';
          const title = document.createElement('span');
          title.className = 'assetlib-item__title';
          title.textContent = String(it.title || '未命名');
          const meta = document.createElement('small');
          meta.className = 'assetlib-item__meta';
          const bits = [it.label, it.sourceLabel, assetLibTime(it.updatedAt)].filter(Boolean);
          if (assetPins.favorites.has(it.id)) bits.unshift('收藏');
          if (assetPins.pinned.has(it.id)) bits.unshift('置顶');
          meta.textContent = bits.join(' · ');
          open.append(title, meta);
          open.addEventListener('click', () => {
            if (!it.convId) return;
            closeModal();
            openAiChat();
            if (typeof omni?.aiChatConvSwitch === 'function')
              void omni.aiChatConvSwitch(it.convId);
            if (!aiChatFullscreen) toggleAiChatFullscreen();
          });

          const acts = document.createElement('span');
          acts.className = 'assetlib-acts';
          for (const [kind, off, on, label] of [
            ['favorites', '☆', '★', '收藏'],
            ['pinned', '↑', '⇧', '置顶'],
          ]) {
            const isOn = assetPins[kind].has(it.id);
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'assetlib-act' + (isOn ? ' on' : '');
            b.dataset.assetAct = kind;
            b.dataset.assetId = it.id;
            b.title = (isOn ? '取消' : '') + label + '（只存本机）';
            b.setAttribute('aria-label', b.title);
            b.setAttribute('aria-pressed', String(isOn));
            b.textContent = isOn ? on : off;
            acts.appendChild(b);
          }
          row.append(open, acts);
          list.appendChild(row);
        }
      };

      list.addEventListener('click', (e) => {
        const act = e.target.closest('[data-asset-act]');
        if (!act) return;
        assetPinToggle(act.dataset.assetAct, act.dataset.assetId);
        renderList();
      });

      tools.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-asset-filter]');
        if (!chip) return;
        const group = chip.dataset.assetFilter;
        assetLibFilter[group] = chip.dataset.assetValue;
        draw();
      });

      void api()
        .then((r) => {
          if (!r || r.ok === false) {
            list.textContent = '内容读取失败：' + String(r?.code || r?.error || '未知错误');
            return;
          }
          assetLibItems = Array.isArray(r.items) ? r.items : [];
          draw();
        })
        .catch((e) => {
          list.textContent = '内容读取失败：' + (e?.message || e);
        });
    },
  });
}

/**
 * P0 网页截图 → 3D 面板：截图 → 参数/预览 → 导出 GLB / OBJ+MTL。
 * 本地贴图到基础几何体，非 AI 图生 3D；全程零联网，只写 AI 工作空间。
 */
function openModel3D() {
  const panel = window.MB_MODEL3D_PANEL;
  if (!panel || typeof panel.open !== 'function') {
    toast('3D 导出面板未加载');
    return;
  }
  panel.open({ omni, toast, activeTab, openModal });
}
function handleAccountAction(action) {
  if (action === 'chat') {
    openAiChat();
    if (!aiChatFullscreen) toggleAiChatFullscreen();
  } else if (action === 'assets') {
    void openAssetLibrary();
  } else if (action === 'model3d') {
    void openModel3D();
  } else if (action === 'prompts') {
    openAiChat();
    toggleAiPalette(true);
  } else if (action === 'bookmarks') {
    openDrawer('bookmarks');
  } else if (action === 'shortcuts') {
    const tab = typeof activeTab === 'function' ? activeTab() : null;
    if (tab && tab.kind === 'start') {
      const box = document.querySelector('.lb__sites');
      if (box && typeof box.scrollIntoView === 'function')
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else toast('常用站点已在起始页');
    } else {
      createTab({});
      toast('已打开新标签页，可查看常用站点');
    }
  } else if (action === 'groups') {
    if (state.activeId) openGroupAssignModal(state.activeId);
    else toast('先打开一个标签页，再把它加入分组');
  } else if (action === 'history') {
    openDrawer('history');
  } else if (action === 'private') {
    openDrawer('private');
  } else if (action === 'downloads') {
    openDrawer('downloads');
  } else if (action === 'vault') {
    openDrawer('settings');
    requestAnimationFrame(() => {
      const section = $('vaultSection');
      if (section && typeof section.scrollIntoView === 'function')
        section.scrollIntoView({ block: 'start' });
    });
  } else if (action === 'projects') {
    openDrawer('roundtable');
  } else if (action === 'privacy') {
    openDrawer('privacy');
  } else if (action === 'settings') {
    openDrawer('settings');
  }
}

/** 打开/关闭账号栏下拉面板 */
function toggleAccountPopover(force) {
  const pop = $('accountPopover');
  const btn = $('btnAccount');
  if (!pop || !btn) return;
  const willOpen = typeof force === 'boolean' ? force : pop.hidden;
  pop.hidden = !willOpen;
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  // 与「更多工具」「缩放」菜单互斥：打开账号栏时先收起另外两个，避免面板叠层
  if (willOpen) {
    toggleToolMoreMenu(false);
    toggleZoomMenu(false);
    // 面板右缘对齐头像按钮，而不是贴窗口右边（面板在窗口缩放后仍「长在」按钮上）
    const rect = btn.getBoundingClientRect();
    pop.style.right = Math.max(10, window.innerWidth - rect.right) + 'px';
  }
  // 面板覆盖内容区：同步隐藏原生 BrowserView，关闭后恢复（与 drawer 同一机制）
  applyContentViewLayout();
  if (willOpen) {
    refreshAccountBar();
    // 打开后把焦点移入面板，键盘用户不必先 Tab 过整条工具栏
    requestAnimationFrame(() => pop.focus({ preventScroll: true }));
  }
}

/** 绑定账号栏事件（工具栏头像按钮 + 下拉面板） */
function bindAccountBar() {
  const btn = $('btnAccount');
  const pop = $('accountPopover');
  if (!btn || !pop) return;

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAccountPopover();
  });
  const close = $('acctClose');
  if (close) close.addEventListener('click', () => toggleAccountPopover(false));

  // 头像旁的名字可就地改名，复用档案注册表的重名校验
  const nameBtn = $('acctActiveName');
  if (nameBtn) nameBtn.addEventListener('click', () => startHeaderRename());

  // 数据概览、宫格、信息卡共用一套入口分发，避免同一动作被绑定两次
  const handleEntryClick = (e) => {
    const tile = e.target.closest('[data-acct-action]');
    if (!tile) return;
    toggleAccountPopover(false);
    handleAccountAction(tile.dataset.acctAction);
  };
  for (const selector of ['.acct-stats', '#acctGrid', '.acct-cards']) {
    const host = pop.querySelector(selector);
    if (host) host.addEventListener('click', handleEntryClick);
  }

  // 档案快照导出 / 导入：导入只生成新档案，绝不覆盖已有数据
  const exportBtn = $('acctExportBtn');
  if (exportBtn) exportBtn.addEventListener('click', exportCurrentProfile);
  const importBtn = $('acctImportBtn');
  const importFile = $('acctImportFile');
  if (importBtn && importFile) importBtn.addEventListener('click', () => importFile.click());
  if (importFile)
    importFile.addEventListener('change', async () => {
      const file = importFile.files && importFile.files[0];
      importFile.value = '';
      if (file) await importProfileFile(file);
    });

  // 面板内点击不冒泡到 document 的"点外部关闭"
  pop.addEventListener('click', (e) => e.stopPropagation());

  // Tab 在面板内循环，不让焦点跑到被面板遮住的工具栏/地址栏
  pop.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = Array.from(
      pop.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]'),
    ).filter((el) => !el.hidden && !el.closest('[hidden]'));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  const addBtn = $('acctAddBtn');
  const addInput = $('acctNewName');
  if (addBtn) addBtn.addEventListener('click', () => addProfileFromInput(addInput));
  if (addInput)
    addInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && addBtn && !addBtn.disabled) {
        ev.preventDefault();
        addBtn.click();
      }
    });

  const list = $('acctProfileList');
  if (list) {
    list.addEventListener('click', (ev) => {
      if (handleProfileAction(ev.target.closest('button'))) renderProfileList();
    });
    bindProfileListKeys(list);
  }

  const syncBtn = $('acctSyncBtn');
  if (syncBtn) syncBtn.addEventListener('click', () => runAccountSync(syncBtn));

  const more = $('acctMoreBtn');
  if (more)
    more.addEventListener('click', () => {
      toggleAccountPopover(false);
      openDrawer('settings');
    });

  // 点空白处关闭
  document.addEventListener('click', () => {
    if (!pop.hidden) toggleAccountPopover(false);
  });
  // 窗口尺寸变化时重新贴合头像按钮（面板是绝对定位，不跟随工具栏自动收缩）
  window.addEventListener('resize', () => {
    if (pop.hidden) return;
    const rect = btn.getBoundingClientRect();
    pop.style.right = Math.max(10, window.innerWidth - rect.right) + 'px';
  });
  // Esc 关闭
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      toggleAccountPopover(false);
      btn.focus();
    }
  });
}

/* ==================== 更多工具（工具栏 ⋯ 下拉菜单） ==================== */

/** 打开/关闭「更多工具」菜单；与账号栏互斥，避免两个面板叠层 */
function toggleToolMoreMenu(force) {
  const menu = $('toolMoreMenu');
  const btn = $('btnMore');
  if (!menu || !btn) return;
  const willOpen = typeof force === 'boolean' ? force : menu.hidden;
  menu.hidden = !willOpen;
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (willOpen) {
    // 直接收起账号面板与缩放菜单（不反向调用，避免互相递归）
    const pop = $('accountPopover');
    if (pop && !pop.hidden) {
      pop.hidden = true;
      const ab = $('btnAccount');
      if (ab) ab.setAttribute('aria-expanded', 'false');
    }
    const zm = $('zoomMenu');
    if (zm && !zm.hidden) {
      zm.hidden = true;
      const zb = $('btnZoom');
      if (zb) zb.setAttribute('aria-expanded', 'false');
    }
  }
  // 面板覆盖内容区：同步隐藏原生 BrowserView（与账号栏同一机制）
  applyContentViewLayout();
}

/** 绑定「更多工具」菜单事件 */
function bindToolMoreMenu() {
  const btn = $('btnMore');
  const menu = $('toolMoreMenu');
  if (!btn || !menu) return;

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleToolMoreMenu();
  });
  // 菜单内点击不冒泡到 document 的「点外部关闭」；
  // 点中任一工具后自动收起（按钮自身 handler 在 target 阶段已先执行）
  menu.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('button')) toggleToolMoreMenu(false);
  });
  document.addEventListener('click', () => {
    if (!menu.hidden) toggleToolMoreMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      toggleToolMoreMenu(false);
      btn.focus();
    }
  });
}

/* ==================== 页面缩放（百分比按钮 + 档位菜单） ==================== */

/** 缩放档位百分比：覆盖 50% ~ 250%，与主进程 [min,max] 对齐 */
const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 200, 250];

/** 当前档位百分比（UI 侧只存显示值，真正的 level 在主进程 WebContents 上） */
let zoomPercentValue = 100;

/** 把百分比回显到按钮与菜单标题，并高亮命中的档位 */
function renderZoom(pct) {
  const n = Math.max(1, Math.round(Number(pct) || 100));
  zoomPercentValue = n;
  const label = $('zoomLabel');
  if (label) label.textContent = n + '%';
  const head = $('zoomHeadPct');
  if (head) head.textContent = n + '%';
  const steps = $('zoomSteps');
  if (steps) {
    steps.querySelectorAll('.zoom-step').forEach((b) => {
      const on = Number(b.dataset.pct) === n;
      b.classList.toggle('active', on);
      // 命中档位写入 aria-selected：读屏器可播报「当前 110%」，
      // 不必依赖视觉高亮（高亮在暗色主题下对比度有限）。
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
}

/** 从主进程拉取当前页档位（切标签 / 打开菜单时调用，Web 模式降级为本地值） */
function refreshZoom() {
  if (!IS_ELECTRON || typeof omni.zoomGet !== 'function') return;
  Promise.resolve(omni.zoomGet())
    .then((s) => {
      if (s && s.ok) renderZoom(s.percent);
    })
    .catch(() => {});
}

/** 执行缩放动作并立即回显返回值，避免等事件往返造成按钮跳变 */
async function applyZoom(action) {
  const api = omni;
  if (!IS_ELECTRON || !api || typeof api.zoomGet !== 'function') {
    // Web 模式：iframe 用 CSS zoom 降级，保证功能不空白
    if (action.type === 'reset') zoomPercentValue = 100;
    else if (action.type === 'by')
      zoomPercentValue = Math.min(
        250,
        Math.max(50, zoomPercentValue + (action.delta > 0 ? 10 : -10)),
      );
    else zoomPercentValue = Math.min(250, Math.max(50, Number(action.percent) || 100));
    renderZoom(zoomPercentValue);
    // Web 模式：只对当前标签的 iframe 生效，避免影响其它标签
    const frame = frames.get(state.activeId);
    if (frame) frame.style.zoom = String(zoomPercentValue / 100);
    return;
  }
  try {
    let s;
    if (action.type === 'reset') s = await api.zoomReset();
    else if (action.type === 'by') s = await api.zoomBy(action.delta);
    else s = await api.zoomSet({ percent: action.percent });
    if (s && s.ok) renderZoom(s.percent);
  } catch (_) {
    // 页面正好在关闭 / 导航：下一次 zoom-changed 或 refreshZoom 会纠正
  }
}

/** 打开/关闭当前标签的开发者工具。Web 模式没有原生视图，明确降级而不假装成功。 */
async function toggleDevTools() {
  const api = omni;
  if (!IS_ELECTRON || !api || typeof api.toggleDevTools !== 'function') {
    toast('开发者工具仅桌面版可用');
    return;
  }
  try {
    await api.toggleDevTools();
  } catch (_) {
    toast('开发者工具打开失败，请重试');
  }
}

/** 展开/收起缩放菜单；与账号栏、更多菜单互斥，避免浮层叠在一起 */
function toggleZoomMenu(force) {
  const menu = $('zoomMenu');
  const btn = $('btnZoom');
  if (!menu || !btn) return;
  const willOpen = typeof force === 'boolean' ? force : menu.hidden;
  menu.hidden = !willOpen;
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  if (willOpen) {
    // 直接改 DOM 收起另外两个面板（不反向调用，避免互相递归）
    const acct = $('accountPopover');
    if (acct && !acct.hidden) {
      acct.hidden = true;
      const ab = $('btnAccount');
      if (ab) ab.setAttribute('aria-expanded', 'false');
    }
    const more = $('toolMoreMenu');
    if (more && !more.hidden) {
      more.hidden = true;
      const mb = $('btnMore');
      if (mb) mb.setAttribute('aria-expanded', 'false');
    }
    refreshZoom();
  }
  applyContentViewLayout();
}

/** 绑定缩放按钮、档位、加减与全局关闭事件 */
function bindZoomMenu() {
  const btn = $('btnZoom');
  const menu = $('zoomMenu');
  if (!btn || !menu) return;

  // 档位按钮：一次性建好，避免每次展开重排 DOM
  const steps = $('zoomSteps');
  if (steps) {
    steps.innerHTML = '';
    ZOOM_STEPS.forEach((pct) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'zoom-step';
      b.dataset.pct = String(pct);
      b.textContent = pct + '%';
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => {
        applyZoom({ type: 'set', percent: pct });
        toggleZoomMenu(false);
      });
      steps.appendChild(b);
    });
  }
  renderZoom(zoomPercentValue);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleZoomMenu();
  });
  menu.addEventListener('click', (e) => e.stopPropagation());
  const inBtn = $('zoomIn');
  if (inBtn) inBtn.addEventListener('click', () => applyZoom({ type: 'by', delta: 0.5 }));
  const outBtn = $('zoomOut');
  if (outBtn) outBtn.addEventListener('click', () => applyZoom({ type: 'by', delta: -0.5 }));
  const resetBtn = $('zoomReset');
  if (resetBtn) resetBtn.addEventListener('click', () => applyZoom({ type: 'reset' }));

  document.addEventListener('click', () => {
    if (!menu.hidden) toggleZoomMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      toggleZoomMenu(false);
      btn.focus();
    }
  });

  // 主进程回推：网页视图有焦点时的 Ctrl+±/0、滚轮、切标签、导航都会走这里
  if (IS_ELECTRON && typeof omni.onZoomChanged === 'function') {
    omni.onZoomChanged((s) => {
      if (s && s.ok) renderZoom(s.percent);
    });
  }
  refreshZoom();
}

/* ==================== 8. 事件绑定 ==================== */
function clearDropMarks() {
  $('tabStrip')
    .querySelectorAll('.tab')
    .forEach((el) => {
      el.classList.remove('drop-left', 'drop-right');
    });
}

/**
 * 文档级「拖入文件」兜底（P0 安全底线）。
 *
 * 为什么必须有：preload 挂在 UI 的 webContents 上，跟随每一次导航生效。
 * 若把一个本地 .html 拖到窗口任意位置，Chromium 默认会在**当前 webContents** 里
 * 导航到 file://…，那个页面于是继承了 window.omnibox 的全部 IPC 能力
 * （AI 令牌 / 更新源 / 保险库 / 打开任意文件）。主进程侧已有 will-navigate 兜底，
 * 这里再在前端拦一层。
 *
 * 为什么不做成「拖文件开新标签」：`canNavigate()` 默认拒绝 file://（需
 * OMNIBOX_ALLOW_FILE=1），硬开只会得到一张「不支持的协议」错误页。与其给一个
 * 半可用功能，不如明确拦截并说明原因。
 * 拖的是 URL / 文本（非 Files）时不拦截，保留原有拖链接等行为。
 */
function bindFileDropGuard() {
  const hasFiles = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    try {
      return Array.from(dt.types || []).includes('Files');
    } catch (_) {
      return false;
    }
  };

  // dragover 必须 preventDefault，否则浏览器不会派发 drop，且会执行默认「打开文件」行为
  window.addEventListener(
    'dragover',
    (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = 'none';
      } catch (_) {}
    },
    false,
  );

  window.addEventListener(
    'drop',
    (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer.files || []);
      if (!files.length) return;
      const name = files[0] && files[0].name ? String(files[0].name) : '文件';
      toast(
        files.length > 1
          ? `已阻止把 ${files.length} 个本地文件拖入浏览器窗口`
          : `已阻止把本地文件「${name}」拖入浏览器窗口`,
      );
    },
    false,
  );
}

/** 标签栏拖动排序（HTML5 拖拽，桌面端适用） */
function bindTabDrag() {
  const strip = $('tabStrip');

  /**
   * 标签条键盘导航（WAI-ARIA tabs 模式）：
   *   ← / →      前后切换（首尾循环）
   *   Home / End 跳到第一个 / 最后一个
   * 只在事件来自标签本身时接管，不影响地址栏输入。
   */
  strip.addEventListener('keydown', (e) => {
    const item = e.target.closest && e.target.closest('.tab');
    if (!item) return;
    const ids = state.tabs.map((t) => t.id);
    const idx = ids.indexOf(item.dataset.id);
    if (idx < 0) return;
    let next = -1;
    const vertical = !!document.querySelector('.app.vertical-tabs');
    if (e.key === 'ArrowLeft' || (vertical && e.key === 'ArrowUp'))
      next = (idx - 1 + ids.length) % ids.length;
    else if (e.key === 'ArrowRight' || (vertical && e.key === 'ArrowDown'))
      next = (idx + 1) % ids.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    else return;
    e.preventDefault();
    activateTab(ids[next]);
    // 焦点跟随选中项，否则方向键按一次就"丢焦点"了
    const el = tabEls.get(ids[next]);
    if (el && el.root.focus) el.root.focus();
  });
  // 组内 Delete 关闭当前标签（与多数浏览器一致）
  strip.addEventListener('keydown', (e) => {
    const item = e.target.closest && e.target.closest('.tab');
    if (!item) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      closeTab(item.dataset.id);
    }
  });

  strip.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.tab');
    if (!item) return;
    dragTabId = item.dataset.id;
    item.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try {
        e.dataTransfer.setData('text/plain', dragTabId);
      } catch (err) {}
    }
  });

  strip.addEventListener('dragend', () => {
    clearDropMarks();
    strip.querySelectorAll('.tab.dragging').forEach((el) => el.classList.remove('dragging'));
    dragTabId = null;
  });

  strip.addEventListener('dragover', (e) => {
    if (!dragTabId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    clearDropMarks();
    const item = e.target.closest('.tab');
    if (!item || item.dataset.id === dragTabId) return;
    const rect = item.getBoundingClientRect();
    const vertical = !!document.querySelector('.app.vertical-tabs');
    const before = vertical
      ? e.clientY < rect.top + rect.height / 2
      : e.clientX < rect.left + rect.width / 2;
    item.classList.add(before ? 'drop-left' : 'drop-right');
  });

  strip.addEventListener('drop', (e) => {
    if (!dragTabId) return;
    e.preventDefault();
    const target = e.target.closest('.tab');
    if (!target || target.dataset.id === dragTabId) {
      clearDropMarks();
      dragTabId = null;
      return;
    }
    const from = state.tabs.findIndex((t) => t.id === dragTabId);
    let to = state.tabs.findIndex((t) => t.id === target.dataset.id);
    if (from < 0 || to < 0) {
      dragTabId = null;
      return;
    }

    const rect = target.getBoundingClientRect();
    const vertical = !!document.querySelector('.app.vertical-tabs');
    const before = vertical
      ? e.clientY < rect.top + rect.height / 2
      : e.clientX < rect.left + rect.width / 2;
    const moved = state.tabs.splice(from, 1)[0];
    if (from < to) to -= 1;
    if (!before) to += 1;
    if (to < 0) to = 0;
    if (to > state.tabs.length) to = state.tabs.length;
    state.tabs.splice(to, 0, moved);

    dragTabId = null;
    clearDropMarks();
    renderTabs();
    syncStage();
    syncChrome();
    saveState();
  });
}

function bindEvents() {
  // 标签栏
  $('btnNewTab').addEventListener('click', () => createTab({ activate: true }));
  $('btnTheme').addEventListener('click', () => {
    setTheme(state.settings.theme === 'dark' ? 'light' : 'dark');
    if (isDrawerOpen() && panelKind === 'settings') renderPanel('settings');
  });

  // 导航按钮
  $('btnBack').addEventListener('click', goBack);
  $('btnForward').addEventListener('click', goForward);
  $('btnReload').addEventListener('click', () => reloadTab());
  $('btnHome').addEventListener('click', goHome);
  $('btnStar').addEventListener('click', toggleBookmark);
  $('btnPrivate')?.addEventListener('click', togglePrivateBookmark);

  // 在新窗口打开当前页（登录墙站点的一键切出）
  $('btnPopout').addEventListener('click', () => {
    const tab = activeTab();
    if (!tab || tab.kind !== 'page' || !tab.url) {
      toast('当前没有可打开的网页');
      return;
    }
    if (IS_ELECTRON) {
      // 真浏览器：复制到内部新标签，无需切出到系统浏览器
      createTab({ url: tab.url, kind: 'page', activate: true });
      recordHistory(tab.url, tab.title);
      toast('已在新标签页打开');
      return;
    }
    window.open(tab.url, '_blank', 'noopener,noreferrer');
    toast('已在新窗口打开当前页');
  });

  // 右侧面板入口
  $('btnBookmarks').addEventListener('click', () => openDrawer('bookmarks'));
  $('btnGrabber').addEventListener('click', async () => {
    if (!IS_ELECTRON) {
      toast('资源拷贝仅桌面版可用：请用 Mini Browser 应用打开');
      return;
    }
    // 点工具即进入拷贝模式，省掉「先开开关」这一步；面板里仍可随时关闭
    if (!state.settings.grabberEnabled) {
      try {
        const r = await omni.grabberSetEnabled(true);
        state.settings.grabberEnabled = !!(r && r.enabled);
        grabberConfigCache.enabled = state.settings.grabberEnabled;
        saveState();
        toast('已开启资源拷贝：关闭此面板后，把图片 / 视频拖到网页右下角投放区');
      } catch {
        toast('开启失败，请在面板里手动打开开关');
      }
    }
    openDrawer('grabber');
  });
  $('btnDownloads').addEventListener('click', () => openDrawer('downloads'));
  $('btnHistory').addEventListener('click', () => openDrawer('history'));
  $('btnPrivacy').addEventListener('click', () => {
    if (!IS_ELECTRON) {
      toast('信息防护仅桌面版可用：请用 Mini Browser 应用打开');
      return;
    }
    openDrawer('privacy');
    refreshPrivacyState();
  });
  $('btnSettings').addEventListener('click', () => openDrawer('settings'));
  $('btnVault').addEventListener('click', openVaultModal);
  $('btnPrint').addEventListener('click', openPrintModal);
  $('btnTranslate').addEventListener('click', openTranslateModal);
  $('btnReader').addEventListener('click', () => toggleReaderMode());
  // 学术入口智能路由：有交付物 → 工作台（用户上次的任务在那），否则 → 检索；馆藏仍在分段导航可达。
  $('btnScholar').addEventListener('click', () => {
    void (async () => {
      try {
        if (omni?.wbArtifactList) {
          const r = await omni.wbArtifactList({});
          if ((r?.items || []).length > 0) {
            openDrawer('workbench');
            return;
          }
        }
      } catch (_) {
        // 读不到交付物时退回检索，不阻断入口
      }
      void refreshLibrary();
      openDrawer('scholar');
    })();
  });
  // 顶栏「更多工具」二级入口：开关全屏工作台，不动 btnScholar 的智能路由
  $('btnWorkbenchHome')?.addEventListener('click', toggleWorkbenchHome);
  $('btnDevTools').addEventListener('click', toggleDevTools);
  $('backdrop').addEventListener('click', closeDrawer);

  // 地址栏
  $('addrForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitAddress();
  });

  // 页面内查找条
  $('findInput').addEventListener('input', (e) => runFind(e.target.value, true, false));
  $('findInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runFind(e.target.value, !e.shiftKey, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });
  $('findNext').addEventListener('click', () => runFind($('findInput').value, true, true));
  $('findPrev').addEventListener('click', () => runFind($('findInput').value, false, true));
  $('findClose').addEventListener('click', closeFindBar);

  const addr = $('addrInput');
  addr.addEventListener('focus', () => addr.select());
  addr.addEventListener('input', () => handleAddrInput(addr.value));
  addr.addEventListener('blur', () => setTimeout(hideOmni, 120));
  addr.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 中文输入法组词中的按键交给输入法
    if (e.key === 'Escape') {
      hideOmni();
      addr.blur();
      return;
    }
    const suggestOpen = !$('suggest').hidden;
    if (suggestOpen && e.key === 'ArrowDown') {
      e.preventDefault();
      omniMove(1);
      return;
    }
    if (suggestOpen && e.key === 'ArrowUp') {
      e.preventDefault();
      omniMove(-1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (suggestOpen && omniRows.length) {
        omniExecute(omniSelected);
        return;
      }
      submitAddress(); // 无候选（引擎离线/无命中/联想已关闭）→ 原有直达/搜索判定
    }
  });
  omniSyncOnce();

  // 内嵌失败卡片
  $('fbOpen').addEventListener('click', () => {
    const tab = activeTab();
    if (tab && tab.url) window.open(tab.url, '_blank', 'noopener,noreferrer');
  });
  $('fbProxy').addEventListener('click', () => {
    const tab = activeTab();
    if (tab && tab.url) openViaProxy(tab);
  });
  $('fbRetry').addEventListener('click', () => {
    const tab = activeTab();
    if (tab) reloadTab(tab);
  });
  $('fbDismiss').addEventListener('click', () => {
    const tab = activeTab();
    if (tab) tab.fallbackHidden = true;
    hideFallback();
  });

  // 全局快捷键
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key || '').toLowerCase();

    if (e.key === 'Escape') {
      // L7：产物预览浮层开着时，Esc 只关浮层（优先于弹窗/抽屉）
      if (typeof closeAiPreviewFloat === 'function' && !$('aiPreviewRoot').hidden) {
        closeAiPreviewFloat();
        return;
      }
      if (tabMenuEl) {
        closeTabMenu();
        return;
      }
      if (!$('modalRoot').hidden) {
        closeModal();
        return;
      }
      if (isDrawerOpen()) {
        closeDrawer();
        return;
      }
      hideOmni();
      return;
    }

    if (mod && !e.altKey && !e.shiftKey) {
      // Ctrl+1..9：跳到第 N 个标签（Chrome 标准，固定标签已排在前面）
      if (/^[1-9]$/.test(key)) {
        e.preventDefault();
        const target = state.tabs[Number(key) - 1];
        if (target) activateTab(target.id);
        return;
      }
      if (key === 't') {
        e.preventDefault();
        createTab({ activate: true });
        return;
      }
      if (key === 'w') {
        e.preventDefault();
        if (state.activeId) closeTab(state.activeId);
        return;
      }
      if (key === 'l') {
        e.preventDefault();
        focusAddress();
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        reloadTab();
        return;
      }
      if (key === 'f') {
        e.preventDefault();
        openFindBar();
        return;
      }
      if (key === 'p') {
        e.preventDefault();
        openPrintModal();
        return;
      }
      // 页面缩放：UI 有焦点时在这里处理；网页视图有焦点时由主进程同一套语义处理
      if (key === '=' || key === '+' || key === '-' || key === '0') {
        e.preventDefault();
        if (key === '0') applyZoom({ type: 'reset' });
        else applyZoom({ type: 'by', delta: key === '-' ? -0.5 : 0.5 });
        return;
      }
      // --- 阶段 1 补全：日常最高频的几个 ---
      if (key === 'd') {
        e.preventDefault();
        toggleBookmark();
        return;
      } // 收藏当前页
      if (key === 'h') {
        e.preventDefault();
        openDrawer('history');
        return;
      } // 历史
      if (key === 'j') {
        e.preventDefault();
        openDrawer('downloads');
        return;
      } // 下载
      // Ctrl+Tab / Ctrl+Shift+Tab：相邻切换（含首尾循环）
      if (e.key === 'Tab') {
        e.preventDefault();
        switchTabBy(e.shiftKey ? -1 : 1);
        return;
      }
    }
    // Ctrl+Shift+T：恢复最近关闭的标签
    if (mod && e.shiftKey && !e.altKey && key === 't') {
      e.preventDefault();
      reopenClosedTab();
      return;
    }
    // Ctrl+Shift+N：新建无痕标签
    if (mod && e.shiftKey && !e.altKey && key === 'n') {
      e.preventDefault();
      createIncognitoTab();
      return;
    }
    // F12 / Ctrl+Shift+I：开发者工具（网页有焦点时由主进程同一语义处理）
    if (e.key === 'F12' || (mod && e.shiftKey && !e.altKey && key === 'i')) {
      e.preventDefault();
      toggleDevTools();
      return;
    }
    // Ctrl+N：新建窗口（独立标签表与独立的逐窗口存储键）
    if (mod && !e.shiftKey && !e.altKey && key === 'n') {
      e.preventDefault();
      openNewWindow();
      return;
    }
    // Ctrl+Shift+Delete：清空站点数据（隐私面板入口）
    if (mod && e.shiftKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      openDrawer('privacy');
      return;
    }
    // F11：全屏（Electron 走窗口 API，Web 模式走浏览器原生）
    if (e.key === 'F11') {
      e.preventDefault();
      toggleFullScreen();
      return;
    }

    if (e.key === 'F5') {
      e.preventDefault();
      reloadTab();
      return;
    }
    if (e.altKey && !mod && !e.shiftKey && e.key === 'Home') {
      e.preventDefault();
      goHome();
      return;
    }
    // Alt+V：当前站点一键填充（网页视图有焦点时由主进程同一语义转发）
    if (e.altKey && !mod && !e.shiftKey && key === 'v') {
      const tag = ((e.target && e.target.tagName) || '').toLowerCase();
      // 输入框里不抢键：用户可能正在输入，填充目标应是网页表单而不是 UI 输入框
      if (tag !== 'input' && tag !== 'textarea') {
        e.preventDefault();
        quickFillVault();
      }
      return;
    }
    // Alt+I：当前论文一键入库（网页视图有焦点时由主进程同一语义转发）
    if (e.altKey && !mod && !e.shiftKey && key === 'i') {
      const tag = ((e.target && e.target.tagName) || '').toLowerCase();
      // 输入框里不抢键：用户可能正在打字
      if (tag !== 'input' && tag !== 'textarea') {
        e.preventDefault();
        void quickImportActivePage();
      }
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      goBack();
    }
    if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      goForward();
    }
  });

  // 离开页面前同步保存一次
  window.addEventListener('beforeunload', () => {
    clearTimeout(saveTimer);
    persistNow();
  });

  // 代理页 postMessage（loaded/navigate/proxyError）
  window.addEventListener('message', handleProxyMessage);

  bindTabDrag();
  bindFileDropGuard(); // 拖入本地文件：拦住「导航到 file://」这条 preload 继承路径

  // 点击别处 / 滚动时收起标签右键菜单（捕获阶段，避免被业务控件阻止冒泡）
  document.addEventListener(
    'mousedown',
    (e) => {
      if (tabMenuEl && !tabMenuEl.contains(e.target)) closeTabMenu();
    },
    true,
  );
  window.addEventListener('blur', closeTabMenu);
  window.addEventListener('resize', closeTabMenu);
}

/* ==================== 8.5 AI 驾驶模式（外部 AI 控制 + 全程人话播报） ====================
 * 三个可见层：
 *   ① 工具栏机器人按钮：唯一的人工开关（HTTP 那边不能远程开启，安全边界）；
 *   ② 顶栏大字：把外部 AI 的每一步翻成「正在点击『登录』」这种人话；
 *   ③ 抽屉时间线 + 网页内浮层：完整回看、任务清单、连接信息、元素高亮。
 * 主进程会直接 executeJavaScript 调用下面的 agentOpenUrl / agentActivateTab /
 * agentCloseTab，让导航继续走 UI 自己的历史、地址栏与持久化逻辑。
 */
let agentStateCache = { enabled: false, paused: false, steps: [], plan: [], stats: {} };
/** 外部驾驶的动作镜像到当前 AI 对话；seq -> aiChatLog 里的同一条 action，避免重复刷屏 */
const agentStepEntries = new Map();

/** 供主进程调用：在当前标签或新标签打开地址，返回标签 id */
function agentOpenUrl(url, newTab) {
  try {
    const u = String(url || '');
    if (newTab) openUrl(u, { newTab: true });
    else navigateActiveUrl(u);
    return String((activeTab() && activeTab().id) || '');
  } catch (e) {
    return '';
  }
}
/** 供主进程调用：切换 / 关闭标签 */
function agentActivateTab(id) {
  const t = getTab(String(id || ''));
  if (t) activateTab(t.id);
  return t ? t.id : '';
}
function agentCloseTab(id) {
  const t = getTab(String(id || '')) || activeTab();
  if (t) closeTab(t.id);
  return true;
}

/** 把主进程推来的状态画到顶栏（也可能来自面板里的按钮操作） */
/** 当前页上下文渲染到常驻侧栏（纯文本，escapeHtml 防注入） */
function renderAgentSide(ctx) {
  const body = $('agentSideBody');
  if (!body) return;
  if (!ctx || !ctx.ok) {
    body.innerHTML =
      '<div class="as-empty">' +
      (ctx && ctx.reason === 'blank'
        ? '当前是起始页，打开任意网页后即可读取上下文。'
        : '暂时读不到当前页上下文。') +
      '</div>';
    return;
  }
  body.innerHTML =
    '<span class="as-label">标题</span><span class="as-text">' +
    escapeHtml(ctx.title || '（无标题）') +
    '</span>' +
    '<span class="as-label">网址</span><span class="as-url">' +
    escapeHtml(ctx.url) +
    '</span>' +
    '<span class="as-label">正文摘要</span><span class="as-text">' +
    escapeHtml(ctx.text ? ctx.text.slice(0, 600) : '（页面无可读正文）') +
    '</span>';
}

/** 拉取一次当前页上下文并渲染；AI 模式关闭或主进程不可用时静默跳过 */
async function refreshAgentSide() {
  const side = $('agentSide');
  if (!side || side.hidden) return;
  if (!window.omnibox || !omni.agentContext) return;
  try {
    const ctx = await omni.agentContext();
    renderAgentSide(ctx);
  } catch {
    renderAgentSide(null);
  }
}

/**
 * 驾驶侧栏已并入 AI 对话：这里保留函数与 DOM 只为兼容旧契约，不再单独展开面板。
 * 当前页上下文由对话的「引用当前页」承担，外部驾驶的每一步写进同一条对话。
 */
function showAgentSide() {
  hideAgentSide();
}

function hideAgentSide() {
  const side = $('agentSide');
  if (side) side.hidden = true;
  syncChatSideOffset();
  syncStageBounds();
}

/** 驾驶侧栏不再与对话栏并排占位，对话栏直接吸附 stage 右缘 */
function syncChatSideOffset() {
  const chat = $('chatSide');
  if (!chat) return;
  chat.style.right = '';
}

/** 外部驾驶的每一步写进当前 AI 对话；同一 seq 只更新原条目，不重复刷屏 */
function mirrorAgentIntoChat(s) {
  if (!s || !s.enabled) return;
  const steps = Array.isArray(s.steps) ? s.steps : [];
  for (const st of steps.slice().sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))) {
    const seq = Number(st.seq) || 0;
    if (!seq) continue;
    const failed = st.status === 'error' || st.ok === false;
    const phase = failed ? 'fail' : st.status === 'done' ? 'ok' : 'run';
    const text = String(st.title || st.summary || '外部 AI 操作');
    const detail = String(st.detail || '');
    const prev = agentStepEntries.get(seq);
    if (!prev) {
      const entry = { kind: 'action', phase, text, detail, source: 'external' };
      pushAiChatEntry(entry);
      agentStepEntries.set(seq, entry);
    } else if (prev.phase !== phase || prev.text !== text || prev.detail !== detail) {
      prev.phase = phase;
      prev.text = text;
      prev.detail = detail;
      if (isAiChatOpen() && typeof renderAiChatLog === 'function') renderAiChatLog();
    }
  }
}

function renderAgentBar(s) {
  // 第二个参数是「是否把状态镜像进对话」；保留单参数签名以兼容既有静态契约
  const mirror = arguments[1];
  const bar = $('agentBar');
  if (!bar) return;
  const on = !!(s && s.enabled);
  agentStateCache = s || agentStateCache;
  // 外部驾驶一开，聊天侧的工作模式立刻禁用，避免两个控制层同时驱动页面
  if (typeof syncAiChatComposer === 'function') syncAiChatComposer();
  bar.hidden = !on;
  const btn = $('btnAgent'),
    badge = $('agentBadge');
  if (btn) btn.classList.toggle('ag-on', on);
  if (badge) badge.hidden = !on;
  if (!on) {
    hideAgentSide();
    syncStageBounds();
    return;
  }
  showAgentSide();

  const cur = s.current;
  const running = !!(cur && cur.status === 'running');
  const dot = $('agentDot');
  if (dot) dot.className = 'ag-dot' + (s.paused ? ' paused' : running ? '' : ' idle');
  const modeText = $('agentModeText');
  if (modeText)
    modeText.textContent = s.paused ? '你已接管' : running ? 'AI 正在操作' : 'AI 驾驶中';
  const title = $('agentTitle');
  if (title) {
    title.textContent = s.paused
      ? 'AI 已暂停，现在由你操作浏览器'
      : cur
        ? running
          ? cur.title
          : '✓ ' + cur.title
        : '等待外部 AI 的指令…';
  }

  /* 任务进度：有清单时显示「第 N/M 步」与进度条，没有清单就退回「第 N 步」。
     这一步是「旁观者在第几屏之外也知道还剩多少」的关键，比单纯报当前动作有用。 */
  const plan = Array.isArray(s.plan) ? s.plan : [];
  const done = plan.filter((p) => p.done).length;
  const stepNo = $('agentStepNo');
  if (stepNo) {
    if (cur) {
      stepNo.hidden = false;
      stepNo.textContent = plan.length
        ? '第 ' + Math.min(done + 1, plan.length) + '/' + plan.length + ' 步'
        : '第 ' + cur.seq + ' 步';
    } else {
      stepNo.hidden = true;
      stepNo.textContent = '';
    }
  }
  const progress = $('agentProgress');
  const fill = $('agentProgressFill');
  if (progress && fill) {
    const total = plan.length;
    progress.hidden = !(total > 0 && !s.paused);
    if (total > 0) {
      const pct = Math.round((done / total) * 100);
      fill.style.width = pct + '%';
      progress.title = '已完成 ' + done + ' / ' + total + ' 步';
    }
  }
  const sub = $('agentSub');
  if (sub) {
    sub.textContent = s.paused
      ? '点「交还 AI」让外部 AI 继续；模式仍开着'
      : cur
        ? (cur.detail || cur.summary || '这一步已记进时间线') + ' · 点「查看全部」可回看'
        : '外部 AI 的每一步都会显示在这里；点「我来接管」可随时自己操作';
  }
  const stat = $('agentStat');
  if (stat)
    stat.textContent =
      (s.stats?.total || 0) +
      ' 步 · ' +
      (s.stats?.ok || 0) +
      ' 项完成' +
      (s.stats?.failed ? ' · ' + s.stats.failed + ' 项失败' : '');
  const pause = $('agentPause');
  if (pause) {
    pause.textContent = s.paused ? '交还 AI' : '我来接管';
    pause.classList.toggle('primary', !s.paused);
  }
  if (mirror) mirrorAgentIntoChat(s);
  syncStageBounds();
  if (isDrawerOpen() && panelKind === 'agent') renderAgentPanel($('panelBody'));
}

function agentTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  } catch (e) {
    return '';
  }
}

/**
 * 把 AI 的恢复建议（hint，一个可直接提交的 action）翻成人话。
 * 面板里不能直接显示 {"action":"observe"}，旁观者看不懂；
 * 但也不能丢信息——它是 AI 下一步真正会做的事，人有权知道。
 */
function describeHint(hint) {
  const a = String((hint && hint.action) || '');
  const map = {
    observe: '先重新看一眼页面有哪些可点项',
    snapshot: '先重新看一眼页面有哪些可点项',
    wait: '等页面加载完再试',
    scroll: '把页面往下滚一点再找',
    goto: '先打开一个网页',
    say: '向人说明情况并停下',
    read: '改为读取页面文字',
  };
  const text = map[a] || (a ? '换一种方式试：' + a : '换一种方式试');
  const extra = hint && hint.ms ? '（约 ' + hint.ms + ' 毫秒）' : '';
  return text + extra;
}

/** 抽屉：连接信息 + 任务清单 + 完整时间线 */
function renderAgentPanel(body) {
  const s = agentStateCache || {};
  const on = !!s.enabled;
  // 令牌不再下发到渲染层（preload 会跟随导航生效，见 electron/main.mjs 的 will-navigate 锁）。
  // 面板只提示「已隐藏」，需要完整值时用「复制接入信息」一次性拿到并写入剪贴板。
  const shownToken = on
    ? s.hasToken
      ? '已隐藏（点「复制接入信息」获取）'
      : '（未开启）'
    : '（未开启）';
  const base = String(s.baseUrl || 'http://127.0.0.1:17860');
  const plan = Array.isArray(s.plan) ? s.plan : [];
  const steps = (Array.isArray(s.steps) ? s.steps : []).slice().reverse();
  const esc = (v) => escapeHtml(String(v == null ? '' : v));

  const planHtml = plan.length
    ? '<ul class="ag-plan">' +
      plan
        .map(
          (p, i) =>
            '<li class="' +
            (p.done ? 'done' : '') +
            '"><span class="ag-tick">✓</span><span class="ag-plan-text">' +
            (i + 1) +
            '. ' +
            esc(p.text) +
            '</span></li>',
        )
        .join('') +
      '</ul>'
    : '<div class="ag-empty">外部 AI 还没提交任务清单。<br>它可以发 {"action":"plan","steps":["打开网站","记下价格"]} 来列计划。</div>';

  const stepsHtml = steps.length
    ? '<div class="ag-timeline">' +
      steps
        .map(
          (st) =>
            '<div class="ag-step ' +
            esc(st.status) +
            '">' +
            '<div class="ag-step-idx">' +
            (st.status === 'done' ? '✓' : st.status === 'error' ? '!' : esc(st.seq)) +
            '</div>' +
            '<div class="ag-step-body">' +
            '<div class="ag-step-title">' +
            esc(st.icon || '🤖') +
            ' ' +
            esc(st.title) +
            '</div>' +
            (st.detail || st.summary || st.error
              ? '<div class="ag-step-detail">' + esc(st.error || st.summary || st.detail) + '</div>'
              : '') +
            // 目标位置示意：40px 小方块，标出 AI 点的是页面哪个位置
            (st.target
              ? '<div class="ag-target"><span class="ag-target-box">' +
                '<i style="left:' +
                Number(st.target.x || 0) +
                '%;top:' +
                Number(st.target.y || 0) +
                '%;width:' +
                Math.max(6, Number(st.target.w || 0)) +
                '%;height:' +
                Math.max(5, Number(st.target.h || 0)) +
                '%"></i></span>' +
                '<span class="ag-target-name" title="' +
                esc(st.target.name) +
                '">' +
                esc(st.target.tag) +
                ' · ' +
                esc(st.target.name) +
                '</span></div>'
              : '') +
            // 页面变化：AI 点完之后到底发生了什么（人最想知道的「然后呢」）
            (st.delta
              ? '<div class="ag-step-delta"><span class="ag-delta-k">变化</span>' +
                esc(st.delta) +
                '</div>'
              : '') +
            // 失败时给一条能走的下一步，而不是只甩一句错误
            (st.status === 'error' && st.hint
              ? '<div class="ag-step-hint"><span class="ag-hint-k">建议</span>' +
                esc(describeHint(st.hint)) +
                '</div>'
              : '') +
            '<div class="ag-step-meta"><span>' +
            esc(agentTime(st.at)) +
            '</span>' +
            (st.ms ? '<span>耗时 ' + esc(st.ms) + ' ms</span>' : '<span>进行中</span>') +
            '<span>' +
            esc(st.status === 'done' ? '已完成' : st.status === 'error' ? '没成功' : '正在做') +
            '</span>' +
            '<span>指令 ' +
            esc(st.action) +
            '</span></div>' +
            '</div></div>',
        )
        .join('') +
      '</div>'
    : '<div class="ag-empty">还没有动作。<br>开启模式后，外部 AI 做的每一件事都会用中文记在这里。</div>';

  body.innerHTML =
    '<div class="panel-head"><h2>AI 在做什么</h2><button class="icon-btn" id="panelClose" type="button" title="关闭">×</button></div>' +
    '<div class="ag-sec"><h3>当前状态 <span class="ag-count">' +
    (on ? (s.paused ? '已由你接管' : '运行中') : '未开启') +
    '</span></h3>' +
    '<div class="ag-card">' +
    (on
      ? '本机控制服务：<strong>' +
        esc(base) +
        '</strong><br>令牌：<strong>' +
        esc(shownToken) +
        '</strong>' +
        '<br>已完成 <strong>' +
        esc(s.stats?.ok || 0) +
        '</strong> 步 · 失败 <strong>' +
        esc(s.stats?.failed || 0) +
        '</strong> 步' +
        ' · 共收到 <strong>' +
        esc(s.stats?.requests || 0) +
        '</strong> 个请求'
      : '模式未开启。点工具栏的 🤖 按钮后，外部 AI 才能通过本机服务操控浏览器。') +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
    '<button class="ag-btn primary" id="agentCopyConnect" type="button">复制接入信息</button>' +
    '<button class="ag-btn" id="agentShowHelp" type="button">动作字典</button>' +
    '<button class="ag-btn warn" id="agentClearLog" type="button">清空记录</button>' +
    '</div>' +
    '</div></div>' +
    '<div class="ag-sec"><h3>怎么让外部 AI 接进来</h3>' +
    '<div class="ag-card">把下面任意一条发给外部 AI（命令行 / 桌面智能体 / 脚本都行），' +
    '它不需要懂浏览器内部实现，一条命令就能操作：<span class="ag-code">' +
    esc('node electron/agent/cli.mjs state') +
    '\n' +
    esc('node electron/agent/cli.mjs goto https://example.com') +
    '\n' +
    esc('node electron/agent/cli.mjs snap      # 看页面上能点什么（带编号）') +
    '\n' +
    esc('node electron/agent/cli.mjs click 3   # 点第 3 项') +
    '\n' +
    esc('node electron/agent/cli.mjs read      # 读页面文字') +
    '\n' +
    esc('node electron/agent/cli.mjs help      # 全部动作') +
    '</span>其它语言直接发 HTTP：<span class="ag-code">' +
    esc(
      'curl -H "X-MB-Agent-Token: ' +
        (s.hasToken ? '<已隐藏>' : '你的令牌') +
        '" ' +
        base +
        '/help',
    ) +
    '\n' +
    esc(
      'curl -H "X-MB-Agent-Token: ' +
        (s.hasToken ? '<已隐藏>' : '你的令牌') +
        '" ' +
        base +
        '/snapshot',
    ) +
    '\n' +
    esc('POST /act  {"action":"click","ref":3}') +
    '</span><div id="agentHelpBox"></div></div></div>' +
    (plan.length
      ? '<div class="ag-sec"><h3>任务清单 <span class="ag-count">' +
        plan.filter((p) => p.done).length +
        ' / ' +
        plan.length +
        ' 已完成</span></h3>' +
        planHtml +
        '</div>'
      : '') +
    '<div class="ag-sec"><h3>动作时间线 <span class="ag-count">最近 ' +
    steps.length +
    ' 步，最新在最上面</span></h3>' +
    stepsHtml +
    '</div>' +
    '<div class="ag-safety">安全说明：服务只监听本机 127.0.0.1，开启必须由你点按钮；每次开启都会换一个新令牌，' +
    '关闭或退出浏览器后立即停止监听。点顶栏「我来接管」可随时暂停 AI，所有动作都会留在这条时间线里。' +
    '<br>连接信息文件：' +
    esc(s.infoPath || '（未开启）') +
    '</div>';

  const closeBtn = body.querySelector('#panelClose');
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
  const copy = body.querySelector('#agentCopyConnect');
  if (copy)
    copy.addEventListener('click', async () => {
      try {
        await omni.agentCopyConnect();
        toast('接入信息已复制，发给外部 AI 即可');
      } catch (e) {
        toast('复制失败：' + (e?.message || e));
      }
    });
  const clearLog = body.querySelector('#agentClearLog');
  if (clearLog)
    clearLog.addEventListener('click', async () => {
      try {
        agentStateCache = await omni.agentClear();
        agentStepEntries.clear();
        renderAgentBar(agentStateCache);
        renderAgentPanel(body);
        pushAiChatEntry({ kind: 'notice', text: '外部驾驶时间线已清空（对话里的记录保留）' });
        toast('时间线已清空');
      } catch (e) {
        toast('清空失败');
      }
    });
  const showHelp = body.querySelector('#agentShowHelp');
  if (showHelp)
    showHelp.addEventListener('click', async () => {
      const box = body.querySelector('#agentHelpBox');
      if (!box) return;
      if (box.dataset.open === '1') {
        box.innerHTML = '';
        box.dataset.open = '';
        return;
      }
      box.innerHTML = '<div class="ag-empty">正在读取动作字典…</div>';
      try {
        const h = await omni.agentHelp();
        const rows = (h.actions || [])
          .map((a) => esc(a.icon + ' ' + a.action.padEnd(12, ' ') + ' ' + a.label))
          .join('\n');
        box.innerHTML =
          '<span class="ag-code">' +
          rows +
          '</span>' +
          '<div style="font-size:11px;color:var(--muted)">完整参数与示例见 GET /help；外部 AI 一次请求就能自助接入。</div>';
        box.dataset.open = '1';
      } catch (e) {
        box.innerHTML = '<div class="ag-empty">读取失败：' + esc(e?.message || e) + '</div>';
      }
    });
}

async function toggleAgentMode() {
  if (!IS_ELECTRON || !window.omnibox || !omni.agentSetEnabled) {
    toast('AI 驾驶模式只在桌面版可用');
    return;
  }
  const on = !!(agentStateCache && agentStateCache.enabled);
  try {
    const s = await omni.agentSetEnabled(!on);
    agentStateCache = s;
    renderAgentBar(s);
    if (!on) recordUsage('drive');
    if (!on) {
      // 外部驾驶与内置工作模式共用同一对话：打开对话而不是另起一个驾驶面板
      agentStepEntries.clear();
      openAiChat();
      if (!aiChatFullscreen) toggleAiChatFullscreen();
      pushAiChatEntry({
        kind: 'notice',
        text: '外部 AI 驾驶已接入：每一步都会记在当前对话；内置工作模式暂时让位。',
      });
      toast('AI 驾驶已开启 · 操作记录写入当前对话');
    } else {
      agentStepEntries.clear();
      pushAiChatEntry({ kind: 'notice', text: '外部 AI 驾驶已关闭：内置工作模式恢复可用。' });
      toast('AI 驾驶已关闭 · 服务已停止');
    }
  } catch (e) {
    toast('切换失败：' + (e?.message || e));
  }
}

function initAgentUI() {
  const btn = $('btnAgent');
  if (!IS_ELECTRON || !window.omnibox || !omni.agentState) {
    if (btn) btn.hidden = true; // Web 模式没有主进程控制桥，直接隐藏入口
    return;
  }
  btn.addEventListener('click', toggleAgentMode);
  // 时间线与上下文都收进 AI 对话：驾驶记录写进当前会话，左侧可切到全部对话
  const openDrivingChat = () => {
    openAiChat();
    if (!aiChatFullscreen) toggleAiChatFullscreen();
  };
  $('agentTimeline').addEventListener('click', openDrivingChat);
  // 旧侧栏入口保留兼容，但不再单独展开一个面板
  $('agentSideRefresh')?.addEventListener('click', () => void refreshAgentSide());
  $('agentSideClose')?.addEventListener('click', () => hideAgentSide());
  $('agentSideExpand')?.addEventListener('click', openDrivingChat);
  $('agentPause').addEventListener('click', async () => {
    const paused = !(agentStateCache && agentStateCache.paused);
    try {
      const s = await omni.agentSetPaused(paused);
      agentStateCache = s;
      renderAgentBar(s);
      toast(paused ? '已暂停 AI，浏览器由你操作' : '已交还控制权，AI 可以继续');
    } catch (e) {
      toast('操作失败：' + (e?.message || e));
    }
  });
  $('agentOff').addEventListener('click', toggleAgentMode);
  // 只有实时状态事件才镜像进对话；初始化回放不写历史，避免重启后凭空多出旧动作
  omni.onAgentState((s) => renderAgentBar(s, true));
  omni.agentState()
    .then((s) => renderAgentBar(s))
    .catch(() => {});
}

/* ==================== 8.5.5 内置 AI 对话（就当前网页聊天 / 工作模式代操作） ====================
 * 参考 Tabbit 右上角 Chat 侧栏：当前页默认即上下文、流式回答、快捷指令，
 * 工作模式下 AI 的每一步操作都以动作条插进聊天流（复用 AI 驾驶的动作层）。
 * 与「AI 驾驶模式」的区别：驾驶模式是外部 AI 连进来操控；这里是内置对话，
 * 模型端点由用户自己配置（API Key 在主进程保险库，渲染层只见脱敏值）。
 * S7：对话文字落本机 SQLite（仅 user / assistant 可见文字，敏感串 fail-closed），
 * 关掉浏览器后仍可在左侧「会话」栏查看 / 删除；不上传、不进云同步。
 */
const aiChatLog = []; // 当前对话的镜像日志 {kind, text, page?, phase?}
let aiChatRunning = false;
let aiChatPaused = false; // P1-C：暂停态，当前步骤跑完即停，可点「继续」恢复
let aiChatWithPage = true; // 默认引用当前页（Tabbit 同款：当前页即上下文）
let aiChatWork = false;
/* V5c 侧栏三态：collapsed=侧栏关闭（复用 hidden），preview=只留快捷条+输入框，
   work=完整会话（默认）。注意不能用 .ai-main 的 data-ai-state——那个属性被
   syncAiChatMotionState 占用（idle/thinking/streaming），混用会让动效错乱。 */
let aiSideMode = 'work';
let aiChatWebEnabled = false; // S12b：联网工具独立开关，默认关闭（零外发）
let aiChatSources = []; // S12b：本轮 web_search 的 {ref,title,url}，供答案里的 [n] 渲染成引用
let aiCliPanelShown = false; // P3：命令面板上次跟随的工作模式状态，避免重复拉取
let aiChatCfgCache = null;
let aiChatStreamEntry = null; // 正在流式追加的 ai 条目
let aiChatConvs = null; // 主进程同步过来的多对话状态 {activeId, conversations, active}
let aiChatActiveId = null; // 当前查看的对话 id
let aiChatTurnUsage = null; // 本回合 token 用量（端点支持 usage 时才有）
let aiChatTaskStats = null; // S9 本回合工具轨迹摘要：{budget,rounds,tools,cacheHits,repeatSkips,failed}
let aiChatFullscreen = false; // 全屏对话工作模式
/** AI 工作区左侧栏视图：chat=会话列表，groups=AI 工作项目群，workspace=工作区聚合 */
let aiWorkspaceView = 'chat';
/** 被 AI 读取/操作过的标签（tabId -> {title,url,reason}），用于标签特效 */
const aiLinkedTabs = new Map();
/** 非活动对话的消息计数快照：{convId: count}，用于「有新消息」提示 */
const aiConvUnread = new Map();
/** 妙招广场：预置提问模板，全部在本机渲染，不联网取内容 */
const AI_PROMPT_PRESETS = [
  { title: '总结本页', text: '请总结当前网页的核心内容，分点列出要点。' },
  { title: '解释概念', text: '用通俗语言解释当前网页里最难懂的概念，并举例说明。' },
  { title: '润色文字', text: '把当前网页里的这段话润色得更清楚、更自然。' },
  { title: '提取要点', text: '提取当前网页的关键信息（数据、结论、行动项），用清单整理。' },
  { title: '翻译本页', text: '把当前网页的主要内容翻译成中文，保留专有名词原词。' },
  { title: '帮我看看', text: '帮我检查当前网页上的表单/页面，告诉我下一步该做什么。' },
  {
    title: '任务 · 调研',
    text: '请制定一份调研计划，列出信息源、核对口径和最终交付结构，然后按步骤执行。',
  },
  {
    title: '任务 · 文档',
    text: '请把当前任务整理成一份可交付文档，包含结论、依据、待确认项和后续步骤。',
  },
  {
    title: '任务 · 代码',
    text: '请先定位相关文件与调用关系，再给出最小改动方案；写文件前必须让我确认。',
  },
  {
    title: '任务 · 数据整理',
    text: '请把当前数据按统一字段清洗、去重并汇总，输出表格和异常项说明。',
  },
];
/** P1-A2：斜杠命令表（与 electron/aichat/slash-commands.mjs 保持一致，自检校验） */
const SLASH_COMMANDS = [
  {
    name: '/调研',
    hint: '列信息源、核对口径与交付结构，再按步骤执行',
    expanded: '请制定一份调研计划，列出信息源、核对口径和最终交付结构，然后按步骤执行。',
  },
  {
    name: '/日报',
    hint: '把当日改动整理成日报',
    expanded: '把当前工作区今天相关的改动整理成一份日报，含结论、依据、待确认项。',
  },
  {
    name: '/周报',
    hint: '把本周改动整理成周报',
    expanded: '把当前工作区本周相关改动整理成周报，分主题列结论与风险。',
  },
  {
    name: '/总结本页',
    hint: '总结当前网页核心内容',
    expanded: '总结当前网页核心内容，分点列出要点。',
  },
  {
    name: '/项目规则',
    hint: '列出当前项目规则与已启用技能',
    expanded: '列出当前工作区的项目规则与已启用技能，说明本轮会注入哪些。',
  },
];

/** 对话历史范围：本地是真实会话，云端仅保留占位说明（云同步默认关闭） */
let aiHistoryScope = 'local';
/** P0-A：任务状态中文标签；默认用「待确认」，只做展示不参与权限 */
const AI_TASK_STATUS_LABELS = {
  planning: '待规划',
  running: '进行中',
  paused: '已暂停',
  waiting: '待确认',
  done: '已完成',
  failed: '失败',
  archived: '已归档',
};
const aiUiController = MB_AI_UI.createAiUiController({
  sideModel: MB_AI_SIDE,
  workspaceModel: MB_WORKSPACE,
  document,
  getElement: $,
  getState: () => state,
  getOmnibox: () => omni,
  getStoredSideMode: () => aiSideMode,
  setStoredSideMode: (mode) => {
    aiSideMode = mode;
  },
  isOpen: isAiChatOpen,
  openChat: openAiChat,
  closeChat: closeAiChat,
  setWorkspaceView: (view) => {
    aiWorkspaceView = view;
  },
  getTaskStatusLabels: () => AI_TASK_STATUS_LABELS,
  escapeHtml,
  formatTime,
  toast,
  hostOf: hostOfUrl,
  isRunning: () => aiChatRunning,
  sendCurrent: aiChatSendCurrent,
  syncSegInk: syncAiSegInk,
  replayFade: replayAiPaneFade,
  renderGroupList: renderAiGroupList,
  renderGroupsWorkspace: renderAiGroupsWorkspace,
  renderConversationBar: renderAiConvBar,
  renderCliPanel: renderAiCliPanel,
  openGroup: (id) => {
    const group = groupById(id);
    const first = (state.tabs || []).find((tab) => tab && tab.groupId === id);
    if (group && group.collapsed) toggleGroupCollapse(id);
    if (first) activateTab(first.id);
    aiUiController.setWorkspaceView('chat');
  },
  openPaper: (id) => void openPaperView(id),
  openConversation: (id) => void switchAiConversation(id),
  openAssets: () => void openAssetLibrary(),
});
let aiTaskStatusFilter = '';
/** 新一轮 P0-B：任务分组实体列表（只含 id/name/状态，不含绝对路径） */
let aiTaskGroups = [];
const aiTaskGroupCollapsed = new Set(); // 收起的组 id；默认展开
const aiTaskMarkLabels = {
  confirm: '待确认',
  unread: '已完成未读',
  failed: '有失败',
  running: '进行中',
};
/** P0-B：未读 / 聚合判定（与 electron/aichat/group-view.mjs 同口径，渲染层内联） */
function aiTaskUnread(c) {
  return !!c && c.status === 'done' && (Number(c.updatedAt) || 0) > (Number(c.lastViewedAt) || 0);
}
function aiTaskMark(c) {
  if (!c || c.status === 'archived') return '';
  if (c.status === 'waiting') return 'confirm';
  if (aiTaskUnread(c)) return 'unread';
  if (c.status === 'failed') return 'failed';
  if (c.status === 'running') return 'running';
  return '';
}
const AI_TASK_MARK_PRIORITY = { confirm: 4, unread: 3, failed: 2, running: 1 };
function aiTaskAggregate(items) {
  let best = '';
  for (const c of items || []) {
    const m = aiTaskMark(c);
    if (m && (!best || AI_TASK_MARK_PRIORITY[m] > AI_TASK_MARK_PRIORITY[best])) best = m;
  }
  return best;
}
/** P0-B：产物面板的当前页签与缓存；正文只在用户点预览时按 convId 读取 */
let aiArtifactTab = 'artifacts';
let aiArtifactItems = [];
/** P8：工作过程记录缓存（按 convId），气泡展开与结果区页签共用 */
let aiProcessTurns = [];
let aiProcessLoadedFor = '';
/**
 * P3 常驻结果区状态：
 *   'auto' 宽屏全屏时停靠右栏（默认）；'dock' 强制停靠；'float' 强制浮层（用户点×收起）。
 * 只看 ai-main 自身宽度（侧栏模式下窗口再宽也仅约 600px，不该挤成两栏），≥ 阈值才允许停靠。
 * 用户选择持久化，窄屏/非全屏一律降级为浮层，不改任何数据层契约。
 */
const AI_RESULT_DOCK_KEY = 'mini-browser.ai-result-dock.v1';
const AI_RESULT_DOCK_MIN_W = 900;
let aiResultDockPref = 'auto';
let resultDockResizeBound = false;
try {
  const _dockPref = localStorage.getItem(AI_RESULT_DOCK_KEY);
  if (_dockPref === 'auto' || _dockPref === 'dock' || _dockPref === 'float')
    aiResultDockPref = _dockPref;
} catch (_) {}
function saveAiResultDockPref(next) {
  aiResultDockPref = next;
  try {
    localStorage.setItem(AI_RESULT_DOCK_KEY, next);
  } catch (_) {}
}
/** 当前是否允许停靠：偏好非 float + 全屏 + 主区自身够宽 */
function canDockAiResult() {
  if (aiResultDockPref === 'float') return false;
  const main = document.querySelector('.ai-main');
  if (!main || !document.body.classList.contains('ai-chat-fullscreen')) return false;
  return (main.clientWidth || 0) >= AI_RESULT_DOCK_MIN_W;
}
/** 同步停靠态：写 data-dock 给 CSS 布局，并让面板在停靠时常驻可见（不再走 hidden 抽屉） */
function syncAiResultDock() {
  const dock = $('aiResultDock');
  if (!dock) return;
  const docked = canDockAiResult();
  dock.dataset.dock = docked ? 'on' : 'off';
  dock.hidden = false; // 容器常驻；内部面板自行 hidden，避免整块 display:none 破坏浮层降级
  // 浮层态面板锚在输入栏正上方：动态同步输入栏高度，避免硬编码 bottom 遮挡输入框
  const shell = document.querySelector('.ai-shell');
  const inputbar = document.querySelector('.ai-inputbar');
  if (shell && inputbar) {
    shell.style.setProperty('--ai-dock-float-bottom', (inputbar.offsetHeight || 120) + 8 + 'px');
  }
  const panel = $('aiArtifactPanel');
  if (panel && docked && panel.hidden) {
    panel.hidden = false;
    if (aiArtifactTab !== 'changes') void renderAiArtifactPanel();
  }
  return docked;
}
/** @ 引用的本机资料：{kind,name,path,text?,entries?,error?}，内容只在用户选择后读取 */
const aiChatRefs = [];
/** P7 结果区文件编辑器状态：只承载已 @ 选中的文件路径，正文由主进程按需读取 */
let aiFileView = null;
/** S6 工作空间：{path, files, bytes, truncated}，内容不进渲染层，只展示元数据 */
let aiWorkspace = null;
let aiMentionOpen = false;
let aiMentionListCache = null;
let aiMentionOutsideBound = false;
let aiMentionPathMode = 'ref';

/* ---- 多对话 ---- */

/** 从主进程拉取多对话状态并刷新对话条；activeId 以主进程为准 */
async function refreshAiChatConvs() {
  if (!omni?.aiChatConvList) return;
  try {
    const s = await omni.aiChatConvList();
    if (!s || !Array.isArray(s.conversations)) return;
    aiChatConvs = s;
    aiChatActiveId = s.activeId;
    renderAiConvBar();
    // 新一轮 P0-B：同步分组实体与三段侧栏（分组只回 id/name，不回路径）
    await loadAiTaskGroups();
    renderAiHistoryList();
  } catch (e) {}
}

/** 当前模型的一行摘要：起始页与用户中心共用，不暴露密钥 */
function aiModelLabel() {
  const c = aiChatCfgCache;
  if (!c || !c.ready) return '未配置模型 · 点击设置';
  const active = Array.isArray(c.connections)
    ? c.connections.find((x) => x.id === c.activeId)
    : null;
  return (active ? active.label + ' · ' : '') + (c.model || '本地模型');
}

/** 首屏 @ 模式的上下文胶囊：仅在真的有活动标签时显示，点它可切回普通对话 */
function syncAiHeroContext() {
  const hero = $('aiHero');
  const chip = $('aiHeroContext');
  if (!hero || !chip) return;
  const pageMode = (hero.dataset.mode || 'page') === 'page';
  const tab = pageMode && typeof activeTab === 'function' ? activeTab() : null;
  // 起始页标签本身不是“当前网页”，不能拿它当 AI 上下文
  const usable = tab && tab.kind !== 'start' ? tab : null;
  const label = usable ? String(usable.title || usable.url || '').trim() : '';
  chip.hidden = !label;
  chip.textContent = label ? '@ ' + label : '';
  chip.title = label || '';
}

/** 起始页模型胶囊随配置就地更新，不进 startPageSig 以免整页重绘 */
function syncAiHeroModel() {
  const el = $('aiHeroModel');
  if (el) {
    el.textContent = aiModelLabel();
    el.title = aiChatCfgCache?.ready ? '点击切换已保存的模型' : '点击配置 AI 模型';
  }
  const pill = $('aiChatModelPill');
  if (pill) {
    pill.textContent = aiModelLabel();
    pill.classList.toggle('ready', !!(aiChatCfgCache && aiChatCfgCache.ready));
  }
  if (typeof syncAiHeroContext === 'function') syncAiHeroContext();
  const stat = $('acctAiStat');
  if (stat)
    stat.textContent = aiChatCfgCache?.ready
      ? '已配置模型 · 密钥仅存本机'
      : '未配置模型 · 密钥仅存本机';
}

/** 对话历史：本地会话来自主进程；云端只是诚实占位，不假装已同步 */
/** 新一轮 P0-B：加载分组实体（只回 id/name，不含绝对路径） */
async function loadAiTaskGroups() {
  try {
    const rows = await omni?.aiGroupListApi?.();
    aiTaskGroups = Array.isArray(rows) ? rows.filter((g) => g && g.id) : [];
  } catch {
    aiTaskGroups = [];
  }
}

/** P0-B：分组新建 / 重命名 / 移除 / 置顶；名称在渲染层先校验，主进程再兜底 */
async function createAiTaskGroup() {
  const name = String(
    window.prompt?.('新建任务分组（≤40 字，不含 \\ / : * ? \" < > |）：', '') || '',
  ).trim();
  if (!name) return;
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 40 || /[\\/:*?"<>|]/.test(clean)) {
    toast('分组名含非法字符或超出 40 字');
    return;
  }
  if (aiTaskGroups.some((g) => g.id === clean)) {
    toast('已有同名分组');
    return;
  }
  const r = await omni?.aiGroupCreate?.(clean).catch(() => null);
  if (r && r.ok === false) toast('新建失败：' + String(r.error || r.code || '未知错误'));
  else {
    await loadAiTaskGroups();
    renderAiHistoryList();
  }
}

async function handleAiGroupAction(action, id) {
  if (!id) return;
  if (action === 'pin') {
    const group = aiTaskGroups.find((g) => g.id === id);
    const r = await omni?.aiGroupAction?.('pin', id, !group?.pinned).catch(() => null);
    if (r && r.ok === false) toast('分组置顶失败');
    else {
      await loadAiTaskGroups();
      renderAiHistoryList();
    }
    return;
  }
  if (action === 'remove') {
    if (!window.confirm?.('移除该分组？对话与正文会保留，仅解除归属。')) return;
    const r = await omni?.aiGroupAction?.('remove', id).catch(() => null);
    if (r && r.ok === false) toast('移除失败：' + String(r.error || '未知错误'));
    else {
      aiTaskGroupCollapsed.delete(id);
      await loadAiTaskGroups();
      void refreshAiChatConvs();
    }
    return;
  }
  if (action === 'rename') {
    const group = aiTaskGroups.find((g) => g.id === id);
    const name = String(window.prompt?.('重命名分组（≤40 字）：', group?.name || '') || '').trim();
    if (!name) return;
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 40 || /[\\/:*?"<>|]/.test(clean)) {
      toast('分组名含非法字符或超出 40 字');
      return;
    }
    if (clean !== id && aiTaskGroups.some((g) => g.id === clean)) {
      toast('已有同名分组');
      return;
    }
    const r = await omni?.aiGroupAction?.('rename', id, clean).catch(() => null);
    if (r && r.ok === false) toast('重命名失败：' + String(r.error || r.code || '未知错误'));
    else {
      await loadAiTaskGroups();
      void refreshAiChatConvs();
    }
  }
}

/** P0-B：把某一置顶/最近段内的对话全部标记已读 */
async function markAiSectionRead(section) {
  const all = (aiChatConvs && aiChatConvs.conversations) || [];
  const known = new Set(aiTaskGroups.map((g) => String(g.id || '')));
  const targets =
    section === 'pinned'
      ? all.filter((c) => !!c.pinned)
      : all.filter((c) => !c.pinned && (!c.taskGroup || !known.has(c.taskGroup)));
  for (const c of targets) {
    if (!aiTaskUnread(c)) continue;
    await omni?.aiConvRead?.(c.id).catch(() => null);
  }
  void refreshAiChatConvs();
}

/** 新一轮 P0-B：三段任务视图——置顶 → 最近 → 分组，含聚合图标与分组管理动作 */
function renderAiTaskSections(host, items) {
  host.textContent = '';
  const labels = typeof AI_TASK_STATUS_LABELS !== 'undefined' ? AI_TASK_STATUS_LABELS : {};
  const known = new Set(aiTaskGroups.map((g) => String(g.id || '')));
  const byRecent = (a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  const pinned = items.filter((c) => !!c.pinned).sort(byRecent);
  const recent = items
    .filter((c) => !c.pinned && (!c.taskGroup || !known.has(c.taskGroup)))
    .sort(byRecent);
  const groups = aiTaskGroups
    .map((g) => {
      const rows = items
        .filter((c) => !c.pinned && c.taskGroup === String(g.id || ''))
        .sort(byRecent);
      return { ...g, items: rows, aggregate: aiTaskAggregate(rows) };
    })
    .filter((g) => g.items.length > 0)
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0),
    );

  const makeRow = (c) => {
    const row = document.createElement('div');
    row.className = 'ai-history__row ai-task-row';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-history__item ai-task-item' + (c.id === aiChatActiveId ? ' active' : '');
    btn.dataset.id = c.id;
    const title = document.createElement('span');
    title.className = 'ai-history__title';
    title.textContent = c.title || '新对话';
    const meta = document.createElement('span');
    meta.className = 'ai-history__meta';
    const st = labels[c.status] || c.status || '待规划';
    const bits = [st];
    if (aiTaskUnread(c) && c.id !== aiChatActiveId) bits.push('未读');
    if (c.running) bits.push('执行中');
    meta.textContent = bits.join(' · ');
    btn.append(title, meta);
    // 置顶开关：running 置灰，主进程 patch 内二次拒绝
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'ai-task-pin' + (c.pinned ? ' on' : '');
    pin.dataset.aiPin = c.id;
    pin.title = c.pinned ? '取消置顶' : '置顶这段对话';
    pin.setAttribute('aria-label', pin.title);
    pin.textContent = c.pinned ? '★' : '☆';
    pin.disabled = !!c.running;
    // 移入分组：只给 id 与分组名，不传路径；running 置灰
    const sel = document.createElement('select');
    sel.className = 'ai-task-group-select';
    sel.dataset.aiGroup = c.id;
    sel.setAttribute('aria-label', '移动对话到分组');
    sel.disabled = !!c.running;
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '未分组';
    sel.appendChild(none);
    for (const g of aiTaskGroups) {
      const opt = document.createElement('option');
      opt.value = String(g.id || '');
      opt.textContent = String(g.name || g.id || '未命名');
      opt.selected = c.taskGroup === String(g.id || '');
      sel.appendChild(opt);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ai-history__del';
    del.dataset.del = c.id;
    del.title = '删除这段对话';
    del.setAttribute('aria-label', '删除对话：' + (c.title || '新对话'));
    del.textContent = '×';
    row.append(btn, pin, sel, del);
    return row;
  };

  const section = (key, label, rows, withGroupManage) => {
    const sec = document.createElement('div');
    sec.className = 'ai-task-section ai-task-section--' + key;
    const head = document.createElement('div');
    head.className = 'ai-task-group-head';
    const title = document.createElement('span');
    title.className = 'ai-task-section-title';
    title.textContent = label + '（' + rows.length + '）';
    head.appendChild(title);
    const mark = aiTaskAggregate(rows);
    if (mark) {
      const chip = document.createElement('span');
      chip.className = 'ai-task-mark mark-' + mark;
      chip.textContent = aiTaskMarkLabels[mark] || mark;
      chip.title = '折叠时显示最高优先级状态';
      head.appendChild(chip);
    }
    if (withGroupManage && rows.length) {
      const markAll = document.createElement('button');
      markAll.type = 'button';
      markAll.className = 'ai-task-readall';
      markAll.dataset.aiReadAll = key;
      markAll.title = '把本段标记为已读';
      markAll.textContent = '✓ 全读';
      head.appendChild(markAll);
    }
    sec.appendChild(head);
    for (const c of rows) sec.appendChild(makeRow(c));
    return sec;
  };

  if (pinned.length) host.appendChild(section('pinned', '置顶', pinned, true));
  host.appendChild(section('recent', '最近', recent, true));
  for (const g of groups) {
    const sec = document.createElement('div');
    sec.className = 'ai-task-section ai-task-section--group';
    const head = document.createElement('div');
    head.className = 'ai-task-group-head';
    const collapsed = aiTaskGroupCollapsed.has(g.id);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ai-task-group-toggle';
    toggle.dataset.aiGroupToggle = g.id;
    toggle.textContent = collapsed ? '▸' : '▾';
    toggle.setAttribute('aria-label', (collapsed ? '展开' : '收起') + '分组 ' + g.name);
    head.appendChild(toggle);
    const title = document.createElement('span');
    title.className = 'ai-task-section-title';
    title.textContent = g.name + '（' + g.items.length + '）';
    head.appendChild(title);
    if (g.aggregate) {
      const chip = document.createElement('span');
      chip.className = 'ai-task-mark mark-' + g.aggregate;
      chip.textContent = aiTaskMarkLabels[g.aggregate] || g.aggregate;
      head.appendChild(chip);
    }
    // 分组重命名 / 移除 / 置顶：只传 id 与名称
    const gPin = document.createElement('button');
    gPin.type = 'button';
    gPin.className = 'ai-task-group-pin' + (g.pinned ? ' on' : '');
    gPin.dataset.aiGroupAction = 'pin';
    gPin.dataset.aiGroupId = g.id;
    gPin.title = g.pinned ? '取消分组置顶' : '置顶分组';
    gPin.textContent = g.pinned ? '★' : '☆';
    head.appendChild(gPin);
    const gRename = document.createElement('button');
    gRename.type = 'button';
    gRename.className = 'ai-task-group-rename';
    gRename.dataset.aiGroupAction = 'rename';
    gRename.dataset.aiGroupId = g.id;
    gRename.title = '重命名分组';
    gRename.textContent = '✎';
    head.appendChild(gRename);
    const gRemove = document.createElement('button');
    gRemove.type = 'button';
    gRemove.className = 'ai-task-group-remove';
    gRemove.dataset.aiGroupAction = 'remove';
    gRemove.dataset.aiGroupId = g.id;
    gRemove.title = '移除分组（不删对话）';
    gRemove.textContent = '×';
    head.appendChild(gRemove);
    sec.appendChild(head);
    if (!collapsed) for (const c of g.items) sec.appendChild(makeRow(c));
    host.appendChild(sec);
  }
  if (!pinned.length && !recent.length && !groups.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-history__empty';
    empty.textContent = '还没有对话，点右上角 + 新建。';
    host.appendChild(empty);
  }
}

function renderAiHistoryList() {
  const list = $('aiHistoryList');
  if (!list) return;
  const cloud = aiHistoryScope === 'cloud';
  const search = $('aiHistorySearch');
  if (search) search.disabled = cloud;
  const statusSel = $('aiHistoryStatus');
  if (statusSel) {
    statusSel.disabled = cloud;
    statusSel.value = aiTaskStatusFilter;
  }
  const scopeLabel = $('aiHistoryScope');
  if (scopeLabel) scopeLabel.textContent = cloud ? '云端对话' : '本地对话';
  const foot = document.querySelector('.ai-history__foot');
  if (foot) foot.textContent = cloud ? '云同步未启用 · 历史只在本机' : '对话已存本机 · 不上传';
  const sections = $('aiTaskSections');
  const qRaw = (search?.value || '').trim();
  // 新一轮 P0-B：本地视图 + 无状态/关键词筛选 → 走三段分组视图；筛选时保留原平铺
  if (!cloud && sections && !aiTaskStatusFilter && !qRaw) {
    list.hidden = true;
    sections.hidden = false;
    const tools = $('aiTaskTools');
    if (tools) tools.hidden = false;
    const all = (aiChatConvs && aiChatConvs.conversations) || [];
    const count = $('aiHistoryCount');
    if (count) count.textContent = String(all.length);
    renderAiTaskSections(sections, all);
    return;
  }
  if (sections) sections.hidden = true;
  const tools = $('aiTaskTools');
  if (tools) tools.hidden = true;
  list.hidden = false;
  list.textContent = '';
  if (cloud) {
    const empty = document.createElement('div');
    empty.className = 'ai-history__empty';
    empty.innerHTML =
      '<b>云同步尚未启用</b><span>对话历史只保存在这台设备上，不会在这里出现。</span>';
    list.appendChild(empty);
    return;
  }
  const q = (search?.value || '').trim().toLowerCase();
  const labels = typeof AI_TASK_STATUS_LABELS !== 'undefined' ? AI_TASK_STATUS_LABELS : {};
  const all = (aiChatConvs && aiChatConvs.conversations) || [];
  const count = $('aiHistoryCount');
  if (count) count.textContent = String(all.length);
  const items = all.filter(
    (c) =>
      (!aiTaskStatusFilter || c.status === aiTaskStatusFilter) &&
      (!q ||
        String(c.title || '')
          .toLowerCase()
          .includes(q)),
  );
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-history__empty';
    empty.textContent = q ? '没有匹配的对话' : '还没有对话，点右上角 + 新建。';
    list.appendChild(empty);
    return;
  }
  for (const c of items) {
    const row = document.createElement('div');
    row.className = 'ai-history__row';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-history__item' + (c.id === aiChatActiveId ? ' active' : '');
    btn.dataset.id = c.id;
    const title = document.createElement('span');
    title.className = 'ai-history__title';
    title.textContent = c.title || '新对话';
    const meta = document.createElement('span');
    meta.className = 'ai-history__meta';
    const bits = [];
    if (c.status === 'waiting') bits.push(labels.waiting || '待确认');
    else if (c.stopped) bits.push('已停止');
    else if (c.running) bits.push('正在回复');
    else if (labels[c.status] && labels[c.status] !== '已完成') bits.push(labels[c.status]);
    else bits.push(c.messageCount ? c.messageCount + ' 条消息' : '今天');
    if (c.workEnabled) bits.push('工作模式');
    if (c.taskGroup) bits.push(String(c.taskGroup).slice(0, 12));
    meta.textContent = bits.join(' · ');
    btn.append(title, meta);
    const unread = aiConvUnread.get(c.id) || 0;
    if (unread && c.id !== aiChatActiveId) {
      const badge = document.createElement('span');
      badge.className = 'ai-history__badge';
      badge.textContent = String(unread);
      badge.title = unread + ' 条新消息';
      btn.appendChild(badge);
    }
    // S7：单条删除，不用先切过去再右键；running 的对话交给主进程拒绝
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ai-history__del';
    del.dataset.del = c.id;
    del.title = '删除这段对话';
    del.setAttribute('aria-label', '删除对话：' + (c.title || '新对话'));
    del.textContent = '×';
    // P0-A：归档只改状态，不删对话；running 中置灰，主进程也会再次拒绝
    const archive = document.createElement('button');
    archive.type = 'button';
    archive.className = 'ai-history__archive';
    archive.dataset.archive = c.id;
    archive.title = c.status === 'archived' ? '已归档' : '归档这段对话';
    archive.setAttribute('aria-label', archive.title);
    archive.textContent = c.status === 'archived' ? '✓' : '⌑';
    archive.disabled = !!c.running;
    row.append(btn, archive, del);
    list.appendChild(row);
  }
}

/** 左侧栏项目群列表：复用会话列表视觉，点击切换群，状态来自内核 groups */
function renderAiGroupList() {
  const list = $('aiGroupList');
  if (!list) return;
  const groups = rtGroups();
  list.textContent = '';
  for (const g of groups) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-history__item ai-group-item' + (g.active ? ' active' : '');
    btn.dataset.aiGroup = g.id;
    const title = document.createElement('span');
    title.className = 'ai-history__title';
    title.textContent = g.name || '未命名项目群';
    const meta = document.createElement('span');
    meta.className = 'ai-history__meta';
    const bits = [(g.memberCount || 0) + ' 位成员'];
    if (g.running) bits.push('协作中');
    else if (g.lastMessage) bits.push(String(g.lastMessage).slice(0, 24));
    meta.textContent = bits.join(' · ');
    btn.append(title, meta);
    list.appendChild(btn);
  }
  const foot = $('aiGroupFoot');
  if (foot) foot.hidden = false;
}

/** 妙招广场：在对话面板内展开/收起预置提问 */
function toggleAiPalette(force) {
  const box = $('aiPalette');
  if (!box) return;
  const willOpen = typeof force === 'boolean' ? force : box.hidden;
  box.hidden = !willOpen;
  if (!willOpen) return;
  if (!box.dataset.built) {
    const slashHint =
      '<div class="ai-palette__slash"><span class="ai-ext-panel__hint">斜杠命令：</span>' +
      SLASH_COMMANDS.map(
        (c) =>
          '<button class="ai-chip" type="button" data-slash="' +
          escapeHtml(c.name) +
          '" title="' +
          escapeHtml(c.hint) +
          '">' +
          escapeHtml(c.name) +
          '</button>',
      ).join('') +
      '</div>';
    box.innerHTML =
      slashHint +
      AI_PROMPT_PRESETS.map(
        (p, i) =>
          '<button class="ai-palette__item" type="button" data-prompt-index="' +
          i +
          '"><b>' +
          escapeHtml(p.title) +
          '</b><span>' +
          escapeHtml(p.text) +
          '</span></button>',
      ).join('');
    box.dataset.built = '1';
  }
  const input = $('aiChatInput');
  if (input) input.focus({ preventScroll: true });
}

/** O1 首屏提问的连锁叙事：丝带中心 → 顶栏 AI 图标，发射一枚一次性暖光点。 */
/**
 * 一镜到底：把首屏输入框克隆成一枚浮层，从首屏原位连续移动到工作区输入区。
 * 纯视觉层，不改交互时序；reduced-motion / 元素缺失时返回 false 让调用方回退到原光点叙事。
 */
function morphHeroToChat(text) {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return false;
  const form = $('aiHeroForm');
  const hero = document.querySelector('.ai-hero');
  if (!form || !hero || typeof form.animate !== 'function') return false;
  const from = form.getBoundingClientRect();
  // 首屏已不在视口里（例如从工作区再次发问）就不做转场
  if (!from.width || !from.height || from.bottom < 0 || from.top > window.innerHeight) return false;
  const ghost = form.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.classList.add('ai-morph-ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  ghost.style.left = from.left + 'px';
  ghost.style.top = from.top + 'px';
  ghost.style.width = from.width + 'px';
  ghost.style.height = from.height + 'px';
  const gInput = ghost.querySelector('input');
  if (gInput) {
    gInput.value = String(text || '');
    gInput.placeholder = '';
    gInput.readOnly = true;
  }
  ghost.querySelectorAll('button').forEach((b) => {
    b.tabIndex = -1;
  });
  document.body.appendChild(ghost);
  hero.dataset.morphOut = '';
  const cleanup = () => {
    ghost.remove();
    delete hero.dataset.morphOut;
    const side = $('chatSide');
    if (side) delete side.dataset.morphIn;
  };
  // 两帧后工作区已完成全屏布局，再测量终点
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const target = $('aiChatInput')?.closest('.ai-composer');
      const to = target?.getBoundingClientRect();
      const side = $('chatSide');
      if (side) side.dataset.morphIn = '';
      if (!to || !to.width || !to.height) {
        cleanup();
        return;
      }
      let anim;
      try {
        anim = ghost.animate(
          [
            {
              left: from.left + 'px',
              top: from.top + 'px',
              width: from.width + 'px',
              height: from.height + 'px',
              opacity: 1,
            },
            {
              left: to.left + 'px',
              top: to.top + 'px',
              width: to.width + 'px',
              height: to.height + 'px',
              opacity: 0.2,
            },
          ],
          { duration: 620, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
        );
      } catch (_) {
        cleanup();
        return;
      }
      anim.onfinish = cleanup;
      setTimeout(cleanup, 900);
    }),
  );
  return true;
}

function launchAiSpark() {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const from = document.querySelector('.ai-hero__ink') || document.getElementById('aiHeroInput');
  const to = document.getElementById('btnAiChat');
  if (!from || !to) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const sx = a.left + a.width / 2;
  const sy = a.top + a.height / 2;
  const dx = b.left + b.width / 2 - sx;
  const dy = b.top + b.height / 2 - sy;
  const spark = document.createElement('div');
  spark.className = 'ai-launch-spark';
  spark.setAttribute('aria-hidden', 'true');
  spark.style.left = sx + 'px';
  spark.style.top = sy + 'px';
  spark.style.setProperty('--dx', dx.toFixed(1) + 'px');
  spark.style.setProperty('--dy', dy.toFixed(1) + 'px');
  document.body.appendChild(spark);
  // 顶栏图标错峰点亮：光点飞抵时（约 460ms）触发 ping
  setTimeout(() => {
    to.dataset.ping = '';
    setTimeout(() => delete to.dataset.ping, 660);
  }, 440);
  const clear = () => spark.remove();
  spark.addEventListener('animationend', clear);
  setTimeout(clear, 900);
}

/**
 * GS1c 点搜索框：真实丝微粒两段飞行——先飞到搜索框外框聚拢，再飞到「打出的文字」上。
 * 数学规律（不是机械抖动）：
 *   阶段①  起点 P0 = __liquid.ribbonEmit() 的真实丝粒子实时坐标/配色/粒径；
 *           沿二次贝塞尔（切线脱离 P1 → 外框锚点 R）飞抵搜索框外框；
 *           外框锚点 R = 外框椭圆上按弧长 u 等角分布（cos/sin），整条丝带聚成一圈。
 *   阶段②  短暂停留后统一切换 path：起点 R，终点 T = gs2TextOutline(target) 给出的
 *           整段文字轮廓点（与 GS2 同源，按弧长 u 分配；空框则取文字起点），控制点再弯一次。
 *   时序 = 按弧长单调递增的 delay（波次沿丝带推进），非 i%n 循环。
 * 两段都不改滚动/焦点/输入值；微粒 fixed/BODY/z9999/pointer-events:none，
 * 盖在所有图层之上却不拦点击与按键（用户可立即打字）。全程 createElement，零 innerHTML。
 */
function launchSearchGuide() {
  // 在飞守卫：focusSearch 里 input.focus() 会经 focus 监听二次触发；连点也不叠加刷屏。
  if (document.querySelector('.lb-guide-spark')) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof window.__liquid?.ribbonEmit !== 'function' || !window.__liquid.initialized?.()) return;
  const canvas = document.getElementById('lbCanvas');
  const target = document.getElementById('startInput');
  if (!canvas || !target) return;
  const a = canvas.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  const frame = document.querySelector('.lb__search') || target;
  const f = frame.getBoundingClientRect();
  if (!a.width || !a.height || !b.width || !b.height || b.bottom < 0) return;

  // 外框椭圆：中心 + 半轴（整框在视口外下方时中心钳到下缘）
  const rimCx = f.left + f.width / 2;
  const rimCyRaw = f.top < window.innerHeight ? f.top + f.height / 2 : window.innerHeight - 48;
  const rimRx = Math.max(1, f.width / 2 - 6);
  const rimRy = Math.max(1, f.height / 2 - 5);

  const COUNT = 96; // GS5：组成丝带的微粒数量上界（原 40 → 96，更密但仍受 ribbonEmit 120 上界约束）
  let samples = [];
  try {
    samples = window.__liquid.ribbonEmit(COUNT) || [];
  } catch (_) {
    return;
  }
  if (!samples.length) return;

  const frag = document.createDocumentFragment();
  const sparks = [];
  const trails = []; // B 组拖影：每枚主粒子配一枚，同路径落后 95ms，更小更淡
  const TRAIL_LAG = 95;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s || !isFinite(s.x) || !isFinite(s.y)) continue;
    // P0：真实丝粒子的屏幕位置（画布坐标 + canvas 视口偏移）
    const sx = a.left + s.x;
    const sy = a.top + s.y;
    // R：外框锚点。弧长 u 归一化 → 椭圆相位；从上方（−π/2）起顺时针聚成一圈。
    const t = Math.max(0, Math.min(1, (s.u - 0.11) / 0.875));
    const ang = -Math.PI / 2 + t * Math.PI * 2;
    const rx = rimCx + Math.cos(ang) * rimRx;
    const ry = rimCyRaw + Math.sin(ang) * rimRy;
    // P1：控制点。骨架切线主导脱离方向，混入指向外框的单位向量，臂长取弦长 0.34。
    const dx = rx - sx;
    const dy = ry - sy;
    const chord = Math.hypot(dx, dy) || 1;
    const ux = dx / chord;
    const uy = dy / chord;
    const mixX = (isFinite(s.tx) ? s.tx : 0) * 0.55 + ux * 0.45;
    const mixY = (isFinite(s.ty) ? s.ty : 0) * 0.55 + uy * 0.45;
    const ml = Math.hypot(mixX, mixY) || 1;
    const arm = chord * 0.34;
    const cx = sx + (mixX / ml) * arm;
    const cy = sy + (mixY / ml) * arm;

    // 阶段①path：M P0 Q P1 R（丝带 → 外框聚拢）
    const path1 =
      "path('M " +
      sx.toFixed(1) +
      ' ' +
      sy.toFixed(1) +
      ' Q ' +
      cx.toFixed(1) +
      ' ' +
      cy.toFixed(1) +
      ' ' +
      rx.toFixed(1) +
      ' ' +
      ry.toFixed(1) +
      "')";
    // GS5-P6：粒径取真实丝粒子 0.55×（比条带更细），不再 ×1.25 / 钳到 1.7–3.2px
    const size = (s.size * 0.55).toFixed(2) + 'px';
    const dur = 880 + (i % 5) * 50 + 'ms';
    const spark = document.createElement('i');
    spark.className = 'lb-guide-spark lb-guide-rim';
    spark.setAttribute('aria-hidden', 'true');
    spark.style.left = '0px';
    spark.style.top = '0px';
    spark.style.offsetPath = path1;
    spark.style.setProperty('--size', size);
    spark.style.setProperty('--tone', s.tone); // 真实色带配色，非循环色表
    spark.style.setProperty('--dur', dur);
    spark.style.setProperty('--delay', i * 18 + 'ms'); // 弧长单调波次
    // 取证锚点：起点/外框聚拢点/控制点/弧长（真机回读用，非视觉）
    spark.dataset.gsFrom = sy.toFixed(1);
    spark.dataset.gsRim = rx.toFixed(1) + ',' + ry.toFixed(1);
    spark.dataset.gsCurve = cx.toFixed(1) + ',' + cy.toFixed(1);
    spark.dataset.gsU = s.u.toFixed(4);
    frag.appendChild(spark);
    sparks.push(spark);

    // 拖影：同色同路径、更小更淡，沿同一贝塞尔落后 TRAIL_LAG 出发（纯视觉，不进取证）
    const trail = document.createElement('i');
    trail.className = 'lb-guide-trail lb-guide-rim';
    trail.setAttribute('aria-hidden', 'true');
    trail.style.left = '0px';
    trail.style.top = '0px';
    trail.style.offsetPath = path1;
    trail.style.setProperty('--size', size);
    trail.style.setProperty('--tone', s.tone);
    trail.style.setProperty('--dur', dur);
    trail.style.setProperty('--delay', i * 18 + TRAIL_LAG + 'ms');
    frag.appendChild(trail);
    trails.push(trail);
  }
  document.body.appendChild(frag);

  // 阶段②：等全部微粒在外框聚拢（末枚 ≈ 39*18+1080≈1782ms），读实时文字再切 path。
  const RIM_HOLD = 1830;
  setTimeout(() => {
    // GS5-P3：落点改为「整段文字轮廓点」，与 GS2 同源；不再全部堆在文字末端。
    const bb = target.getBoundingClientRect();
    const cs = window.getComputedStyle ? getComputedStyle(target) : null;
    const pad = (cs && parseFloat(cs.paddingLeft)) || 20;
    const ty = bb.top < window.innerHeight ? bb.top + bb.height / 2 : window.innerHeight - 48;
    const outline = gs2TextOutline(target);
    const textPts = outline && outline.length ? outline : [{ x: bb.left + pad + 14, y: ty }];
    for (let i = 0; i < sparks.length; i++) {
      const spark = sparks[i];
      // 起点取粒子当前实际位置（阶段①停在外框点的渲染位置）：即使期间发生滚动也无跳变。
      const cr = spark.getBoundingClientRect();
      const rx = cr.left + cr.width / 2;
      const ry = cr.top + cr.height / 2;
      if (!isFinite(rx) || !isFinite(ry)) continue;
      // 落点按弧长 u 映射到全文字轮廓点，微散 1.2px；控制点让轨迹从外框再弯一次。
      const anchor = textPts[i % textPts.length];
      const ex = anchor.x + Math.sin(i * 2.399963) * 1.2;
      const ey = anchor.y + Math.cos(i * 2.399963) * 1.2;
      const mx = (rx + ex) / 2;
      const my = Math.min(ry, ey) - Math.max(18, Math.abs(ey - ry) * 0.22);
      const path2 =
        "path('M " +
        rx.toFixed(1) +
        ' ' +
        ry.toFixed(1) +
        ' Q ' +
        mx.toFixed(1) +
        ' ' +
        my.toFixed(1) +
        ' ' +
        ex.toFixed(1) +
        ' ' +
        ey.toFixed(1) +
        "')";
      spark.style.offsetPath = path2;
      spark.classList.remove('lb-guide-rim');
      spark.classList.add('lb-guide-text');
      spark.dataset.gsTo = ey.toFixed(1); // 取证：第二段终点（文字）
      spark.dataset.gsTextX = ex.toFixed(1);
      // 拖影同步切段：起点取自身当前渲染位置（落后主粒子 95ms，位置连续）
      const trail = trails[i];
      if (trail) {
        const tr = trail.getBoundingClientRect();
        const trx = tr.left + tr.width / 2;
        const try_ = tr.top + tr.height / 2;
        trail.style.offsetPath =
          "path('M " +
          (isFinite(trx) ? trx : rx).toFixed(1) +
          ' ' +
          (isFinite(try_) ? try_ : ry).toFixed(1) +
          ' Q ' +
          mx.toFixed(1) +
          ' ' +
          my.toFixed(1) +
          ' ' +
          ex.toFixed(1) +
          ' ' +
          ey.toFixed(1) +
          "')";
        trail.classList.remove('lb-guide-rim');
        trail.classList.add('lb-guide-text');
      }
    }
  }, RIM_HOLD);

  const clear = () => {
    sparks.forEach((s) => s.remove());
    trails.forEach((t) => t.remove());
  };
  // 第二段末枚 ≈ 1830+700+60≈2590ms，点亮搜索框边框一次
  setTimeout(() => {
    if (!target.isConnected) return;
    target.dataset.guideHit = '';
    setTimeout(() => {
      delete target.dataset.guideHit;
      clear();
    }, 420);
  }, 2620);
  setTimeout(clear, 3400);
}

/** 起始页 AI 输入框：直接把问题送进右侧对话面板 */
async function submitAiHero(text, withPage) {
  const q = String(text || '').trim();
  if (!q) return;
  // 一镜到底：首屏输入框克隆成浮层连续飞到工作区输入区；不支持时回退到原光点叙事。
  if (!morphHeroToChat(q)) launchAiSpark();
  openAiChat();
  enterAiChatFullscreen();
  if (aiChatWithPage !== withPage) {
    aiChatWithPage = !!withPage;
    syncAiChatComposer();
  }
  const input = $('aiChatInput');
  if (input) input.value = q;
  await aiChatSendCurrent();
}

/* ============================================================
   GS2 逐字字形描边（可回滚块；只作用于浏览模式起始页搜索框）
   交互：每打出一个字，从搜索框外框聚拢处抽一批真实丝带色微粒，
         沿二次贝塞尔飞到该字在输入框中的屏幕位置，按字形笔画轮廓采样点
         聚成描边即「融入」彩色外框（飞抵帧原地淡出微缩，线条同步生长承接），退格删字时按索引清理。
   数学规律：
     · 字形点：离屏 canvas 以输入框同字体放大 3× 绘制该字，getImageData
       边缘检测（笔画像素邻域有透明）取轮廓，扫描序等距采样 COUNT 个；
     · 字位置：同字体 measureText 累加前缀宽度 + padding − scrollLeft 得字心 x，
       输入框垂直中心为 y；
     · 起点：外框椭圆按角度 j/COUNT 均匀分布（复用 GS1 的外框几何）；
     · 轨迹：P0=外框点，P2=字形笔画点，P1 外扩上拱的二次贝塞尔；
     · 配色/粒径取 __liquid.ribbonEmit 的真实丝粒子（与外框那圈同源）。
   纯视觉层：fixed/BODY/z9999/pointer-events:none，不改 value/焦点/滚动；
   reduced-motion 与未初始化守卫；全程 createElement，零 innerHTML。
   ============================================================ */
const gs2 = {
  groups: new Map(), // charIndex -> { sparks, trails, timer }
  word: null, // GS5-P8 整词彩色外层环 { sparks, timer }
  canvas: null,
  lastLen: 0,
  baseScrollY: 0, // GS5-P12 描边创建时 .start__scroll 的滚动基准
};

function gs2Canvas() {
  if (gs2.canvas) return gs2.canvas;
  const c = document.createElement('canvas');
  c.width = 180;
  c.height = 180;
  gs2.canvas = c;
  return c;
}

/** 字形笔画轮廓采样：返回相对字心的 CSS px 偏移数组（放大 3× 绘制后缩回） */
function gs2StrokePoints(ch, font, count) {
  const SCALE = 3;
  const c = gs2Canvas();
  const g = c.getContext('2d', { willReadFrequently: true });
  const W = c.width;
  const H = c.height;
  g.clearRect(0, 0, W, H);
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  g.fillText(ch, W / 2, H / 2);
  let data;
  try {
    data = g.getImageData(0, 0, W, H).data;
  } catch (_) {
    return [];
  }
  const alpha = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : data[(y * W + x) * 4 + 3]);
  const edge = [];
  for (let y = 2; y < H - 2; y += 1) {
    for (let x = 2; x < W - 2; x += 1) {
      if (alpha(x, y) < 128) continue;
      // 边缘检测：四邻有透明像素即为笔画轮廓，粒子只落轮廓 → 描边而非填充
      if (
        alpha(x - 2, y) < 128 ||
        alpha(x + 2, y) < 128 ||
        alpha(x, y - 2) < 128 ||
        alpha(x, y + 2) < 128
      ) {
        edge.push({ x: (x - W / 2) / SCALE, y: (y - H / 2) / SCALE });
      }
    }
  }
  if (!edge.length) return [];
  // GS5-P2：按字心角度排序成环形轮廓（原行扫描顺序会把点堆在左上），再沿法向外扩，形成字边框带。
  edge.sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
  let cx = 0,
    cy = 0;
  for (const p of edge) {
    cx += p.x;
    cy += p.y;
  }
  cx /= edge.length;
  cy /= edge.length;
  const OUTSET = 0; // GS5-P6：最终落点完全贴合字形笔画外框，不再向外推
  for (let k = 0; k < edge.length; k++) {
    const p = edge[k];
    const prev = edge[(k - 1 + edge.length) % edge.length];
    const next = edge[(k + 1) % edge.length];
    const tx = next.x - prev.x,
      ty = next.y - prev.y;
    const tl = Math.hypot(tx, ty) || 1;
    let nx = -ty / tl,
      ny = tx / tl;
    if ((p.x - cx) * nx + (p.y - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    p.x += nx * OUTSET;
    p.y += ny * OUTSET;
  }
  const out = [];
  for (let i = 0; i < count; i++) out.push(edge[Math.floor((i * edge.length) / count)]);
  return out;
}

/** 第 index 个字符在输入框中的中心屏幕坐标 + 字号 */
function gs2CharPoint(input, index, font) {
  const c = gs2Canvas();
  const g = c.getContext('2d');
  g.font = font;
  const chars = Array.from(String(input.value || ''));
  const before = chars.slice(0, index).join('');
  const wBefore = g.measureText(before).width;
  const wCh = g.measureText(chars[index] || '').width;
  const cs = window.getComputedStyle ? getComputedStyle(input) : null;
  const pad = (cs && parseFloat(cs.paddingLeft)) || 0;
  const bb = input.getBoundingClientRect();
  return {
    x: bb.left + pad + wBefore + wCh / 2 - (input.scrollLeft || 0),
    y: bb.top < window.innerHeight ? bb.top + bb.height / 2 : window.innerHeight - 48,
    fontSize: (cs && parseFloat(cs.fontSize)) || 16,
  };
}

/** GS5-P3：整段文字的轮廓点集（GS1 阶段②与 GS2 共用），按字符索引 + 环形轮廓顺序排列 */
function gs2TextOutline(input) {
  const cs = window.getComputedStyle ? getComputedStyle(input) : null;
  const fontSize = (cs && parseFloat(cs.fontSize)) || 16;
  const weight = (cs && cs.fontWeight) || '600';
  const family = (cs && cs.fontFamily) || 'sans-serif';
  const font = weight + ' ' + fontSize + 'px ' + family;
  const chars = Array.from(String(input.value || ''));
  const limit = Math.min(chars.length, 24);
  if (!limit) {
    const bb = input.getBoundingClientRect();
    const pad = (cs && parseFloat(cs.paddingLeft)) || 0;
    return [
      {
        x: bb.left + pad + 14,
        y: bb.top < window.innerHeight ? bb.top + bb.height / 2 : window.innerHeight - 48,
      },
    ];
  }
  const per = Math.max(14, Math.min(32, Math.round(240 / limit)));
  const out = [];
  for (let i = 0; i < limit; i++) {
    const pts = gs2StrokePoints(
      chars[i],
      weight + ' ' + Math.round(fontSize * 3) + 'px ' + family,
      per,
    );
    if (!pts.length) continue;
    const cp = gs2CharPoint(input, i, font);
    for (let j = 0; j < pts.length; j++) out.push({ x: cp.x + pts[j].x, y: cp.y + pts[j].y });
  }
  return out;
}

function gs2ClearWord() {
  const w = gs2.word;
  if (!w) return;
  if (w.timer) clearTimeout(w.timer);
  if (w.svg) w.svg.remove();
  if (w.sparks) w.sparks.forEach((n) => n.remove());
  gs2.word = null;
}

/** GS5-P10：整词彩色线条外层——SVG 文字描边，定格时形成完整彩色第二层文字，随后退回清场。 */
function launchWordHalo(input) {
  gs2ClearWord();
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof window.__liquid?.ribbonEmit !== 'function' || !window.__liquid.initialized?.()) return;
  if (!input || input.id !== 'startInput') return;
  const startPage = document.getElementById('startPage');
  if (startPage && startPage.dataset.view && startPage.dataset.view !== 'browse') return;
  const text = String(input.value || '');
  if (!Array.from(text).length) return;
  const frame = document.querySelector('.lb__search');
  if (!frame || !input.getClientRects().length) return;
  // GS5-P12：线条坐标取自创建时屏幕位置，记录滚动基准供 CSS 平移跟随。
  if (!gs2.groups.size && !gs2.word) {
    const sc = document.querySelector('.start__scroll');
    gs2.baseScrollY = sc ? sc.scrollTop || 0 : 0;
  }

  const cs = window.getComputedStyle ? getComputedStyle(input) : null;
  const fontSize = (cs && parseFloat(cs.fontSize)) || 16;
  const weight = (cs && cs.fontWeight) || '600';
  const family = (cs && cs.fontFamily) || 'sans-serif';
  const font = weight + ' ' + fontSize + 'px ' + family;
  const bb = input.getBoundingClientRect();
  const pad = (cs && parseFloat(cs.paddingLeft)) || 0;
  const textX = bb.left + pad - (input.scrollLeft || 0);
  const textY = bb.top < window.innerHeight ? bb.top + bb.height / 2 : window.innerHeight - 48;

  // GS5-P10：外层用真实丝带色做多色渐变 stop（非循环色表），线条颜色与彩色条带同源。
  let samples = [];
  try {
    samples = window.__liquid.ribbonEmit(8) || [];
  } catch (_) {
    return;
  }
  if (!samples.length) return;

  // GS5-P10：完整彩色线条外层 —— SVG text 只描边不填充，覆盖在真实文字之上形成第二层字形轮廓。
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lb-word-line');
  svg.setAttribute('aria-hidden', 'true');
  const gid = 'lb-word-grad-' + (gs2.wordSeq = (gs2.wordSeq || 0) + 1);
  const defs = document.createElementNS(NS, 'defs');
  const grad = document.createElementNS(NS, 'linearGradient');
  grad.setAttribute('id', gid);
  grad.setAttribute('x1', '0%');
  grad.setAttribute('y1', '0%');
  grad.setAttribute('x2', '100%');
  grad.setAttribute('y2', '0%');
  const tones = samples.map((s) => (s && s.tone) || '#F7F5EF');
  tones.forEach((tone, i) => {
    const stop = document.createElementNS(NS, 'stop');
    stop.setAttribute('offset', (tones.length === 1 ? 0 : (i / (tones.length - 1)) * 100) + '%');
    stop.setAttribute('stop-color', tone);
    grad.appendChild(stop);
  });
  defs.appendChild(grad);
  svg.appendChild(defs);

  const t = document.createElementNS(NS, 'text');
  t.setAttribute('x', textX.toFixed(1));
  t.setAttribute('y', textY.toFixed(1));
  t.setAttribute('fill', 'none');
  t.setAttribute('stroke', 'url(#' + gid + ')');
  t.setAttribute('font-family', family);
  t.setAttribute('font-size', fontSize + 'px');
  t.setAttribute('font-weight', weight);
  // GS5-P14：基线统一为 middle —— 与 gs2StrokePoints（canvas textBaseline='middle'）
  // 及 gs2CharPoint 的字心算法同源。原 central 是字母 x-height 中线，与 canvas 的
  // em 方框中线差约 2px，粒子终点与 SVG 描边会系统性错位（看着没贴合）。
  t.setAttribute('dominant-baseline', 'middle');
  t.textContent = text;
  svg.appendChild(t);
  document.body.appendChild(svg);
  const word = { svg, text: t, timer: null };
  gs2.word = word;
  // GS5-P12：彩色外框定格常驻，不再自动清场；仅在输入变化/清空/提交时重建或清理。
}

function gs2ClearGroup(idx) {
  const g = gs2.groups.get(idx);
  if (!g) return;
  if (g.timer) clearTimeout(g.timer);
  g.sparks.forEach((n) => n.remove());
  g.trails.forEach((n) => n.remove());
  gs2.groups.delete(idx);
}

function gs2ClearAll() {
  Array.from(gs2.groups.keys()).forEach(gs2ClearGroup);
  gs2ClearWord();
  gs2.lastLen = 0;
  gs2.baseScrollY = 0;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.style.setProperty('--gs2-shift', '0px');
  }
}

/** 每打出一个字：从外框抽一批微粒，沿贝塞尔飞到该字笔画轮廓并附着 */
function launchCharGlyph(input, charIndex, ch) {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof window.__liquid?.ribbonEmit !== 'function' || !window.__liquid.initialized?.()) return;
  if (!input || input.id !== 'startInput') return;
  const startPage = document.getElementById('startPage');
  if (startPage && startPage.dataset.view && startPage.dataset.view !== 'browse') return;
  const frame = document.querySelector('.lb__search');
  if (!frame || !input.getClientRects().length) return;

  const cs = window.getComputedStyle ? getComputedStyle(input) : null;
  const fontSize = (cs && parseFloat(cs.fontSize)) || 16;
  const weight = (cs && cs.fontWeight) || '600';
  const family = (cs && cs.fontFamily) || 'sans-serif';
  // GS5-P1：每字 14 → 32（短文本），长文本按 240 总量自适应降到 14，防刷屏。
  const len = Math.max(1, Array.from(String(input.value || '')).length);
  const COUNT = Math.max(14, Math.min(32, Math.round(240 / len)));
  const pts = gs2StrokePoints(ch, weight + ' ' + Math.round(fontSize * 3) + 'px ' + family, COUNT);
  if (!pts.length) return;
  let samples = [];
  try {
    samples = window.__liquid.ribbonEmit(COUNT) || [];
  } catch (_) {
    return;
  }
  if (!samples.length) return;

  const cp = gs2CharPoint(input, charIndex, weight + ' ' + fontSize + 'px ' + family);
  if (!isFinite(cp.x) || !isFinite(cp.y)) return;

  // GS5-P12：起点取彩色丝带上真实粒子的屏幕坐标（与 GS1 阶段①同源），不再从外框椭圆凭空出现。
  const canvas = document.getElementById('lbCanvas');
  const ca = canvas ? canvas.getBoundingClientRect() : null;
  if (!ca || !ca.width || !ca.height) return;
  // 记录本轮描边创建时起始页滚动容器的 scrollTop：描边层随滚动整体偏移，始终贴住文字。
  const scroller = document.querySelector('.start__scroll');
  if (!gs2.groups.size && !gs2.word) gs2.baseScrollY = scroller ? scroller.scrollTop || 0 : 0;

  gs2ClearGroup(charIndex);
  const frag = document.createDocumentFragment();
  const sparks = [];
  const trails = [];
  for (let j = 0; j < pts.length; j++) {
    const sm = samples[j % samples.length];
    const tone = (sm && sm.tone) || 'var(--tone, #F7F5EF)';
    // 起点 P0：彩色丝带上该真实粒子的屏幕坐标；终点 T：字形笔画轮廓点。
    const sx = ca.left + (isFinite(sm && sm.x) ? sm.x : ca.width / 2);
    const sy = ca.top + (isFinite(sm && sm.y) ? sm.y : ca.height / 2);
    const ex = cp.x + pts[j].x;
    const ey = cp.y + pts[j].y;
    const dx = ex - sx;
    const dy = ey - sy;
    const chord = Math.hypot(dx, dy) || 1;
    // 控制点：切线脱离丝带（真实 s.tx/s.ty）+ 指向文字方向混合，臂长取弦长 0.34（数学规律，非机械抖动）
    const ux = dx / chord;
    const uy = dy / chord;
    const mixX = (isFinite(sm && sm.tx) ? sm.tx : 0) * 0.55 + ux * 0.45;
    const mixY = (isFinite(sm && sm.ty) ? sm.ty : 0) * 0.55 + uy * 0.45;
    const ml = Math.hypot(mixX, mixY) || 1;
    const arm = chord * 0.34;
    const mx = sx + (mixX / ml) * arm;
    const my = sy + (mixY / ml) * arm;
    const path =
      "path('M " +
      sx.toFixed(1) +
      ' ' +
      sy.toFixed(1) +
      ' Q ' +
      mx.toFixed(1) +
      ' ' +
      my.toFixed(1) +
      ' ' +
      ex.toFixed(1) +
      ' ' +
      ey.toFixed(1) +
      "')";
    // GS5-P6：与 GS1 同源但再缩到 0.55×；orbit 仅亚像素呼吸，末帧仍贴在字形外框。
    const sizeNum = sm && sm.size ? sm.size : 2;
    const size = (sizeNum * 0.55).toFixed(2) + 'px';
    const orbit = Math.max(0.3, sizeNum * 0.35).toFixed(2) + 'px';
    const durNum = 620 + (j % 4) * 45;
    const dur = durNum + 'ms';
    // GS5-P11：融入时刻 = 该粒子飞抵字形轮廓的时刻（delay + dur），抵达帧立即融入线条。
    const delayNum = j * 12;
    const meltAt = delayNum + durNum;

    const spark = document.createElement('i');
    spark.className = 'lb-char-spark lb-glyph';
    spark.setAttribute('aria-hidden', 'true');
    spark.style.left = '0px';
    spark.style.top = '0px';
    spark.style.offsetPath = path;
    spark.style.setProperty('--size', size);
    spark.style.setProperty('--orbit', orbit);
    spark.style.setProperty('--tone', tone);
    spark.style.setProperty('--dur', dur);
    spark.style.setProperty('--delay', delayNum + 'ms');
    spark.style.setProperty('--melt-at', meltAt + 'ms');
    spark.dataset.gsMelt = meltAt + 'ms';
    // 取证锚点（真机回读用，非视觉）
    spark.dataset.gsChar = ch;
    spark.dataset.gsCharIdx = String(charIndex);
    spark.dataset.gsGlyph = ex.toFixed(1) + ',' + ey.toFixed(1);
    spark.dataset.gsFrom = sx.toFixed(1) + ',' + sy.toFixed(1); // GS5-P12 起点=彩色丝带真实粒子
    spark.dataset.gsCurve = mx.toFixed(1) + ',' + my.toFixed(1);
    frag.appendChild(spark);
    sparks.push(spark);

    const trail = document.createElement('i');
    trail.className = 'lb-char-trail lb-glyph';
    trail.setAttribute('aria-hidden', 'true');
    trail.style.left = '0px';
    trail.style.top = '0px';
    trail.style.offsetPath = path;
    trail.style.setProperty('--size', size);
    trail.style.setProperty('--tone', tone);
    trail.style.setProperty('--dur', dur);
    trail.style.setProperty('--delay', j * 12 + 80 + 'ms');
    frag.appendChild(trail);
    trails.push(trail);
  }
  document.body.appendChild(frag);
  // GS5-P12：飞抵字形轮廓后定格常驻（配合 .gs2-anchor 随滚动偏移，始终贴住文字），
  // 不再自动清场；仅在退格/清空/提交时由 gs2ClearGroup / gs2ClearAll 清理。
  const group = { sparks, trails, timer: null };
  gs2.groups.set(charIndex, group);
}

/** input 事件：检测新增/删除/替换字符，驱动字形描边（IME 组合期跳过，compositionend 兜底） */
function gs2OnInput(e) {
  const input = e && e.target;
  if (!input || input.id !== 'startInput') return;
  if (e.isComposing) return;
  const chars = Array.from(String(input.value || ''));
  gs2.lastLen = chars.length;
  // GS5-P12：滚动后继续打字时，旧描边基准与新节点屏幕坐标不一致会双重偏移。
  // 检测到滚动基准变化则先全清（含 shift 归零），随后全量重建统一基准。
  const sc = document.querySelector('.start__scroll');
  const nowTop = sc ? sc.scrollTop || 0 : 0;
  if ((gs2.groups.size || gs2.word) && Math.abs(nowTop - (gs2.baseScrollY || 0)) > 1) {
    gs2ClearAll();
  }
  // 全量对账（不是仅按长度差）：中间插入/删除/替换都会位移后续字符，
  // 只补尾部会让插入点的字失去描边、旧字残留。逐索引比对现有组的字符，变了即重建。
  const limit = Math.min(chars.length, 24); // 上限 24 字，防刷屏
  for (let i = 0; i < limit; i++) {
    const group = gs2.groups.get(i);
    const first = group && group.sparks && group.sparks[0];
    if (!first || first.dataset.gsChar !== chars[i]) launchCharGlyph(input, i, chars[i]);
  }
  // 清掉越界索引（退格/清空/超上限）：确保不留残影、不超 24 组
  Array.from(gs2.groups.keys()).forEach((k) => {
    if (k >= limit) gs2ClearGroup(k);
  });
  // GS5-P8：整词彩色外层环随文本重建（清空时由 launchWordHalo 内部清场并返回）
  launchWordHalo(input);
}

/** 对话条：可切换 / 新建 / 重命名 / 删除；执行中的对话锁住切换 */
function renderAiConvBar() {
  const bar = $('aiConvBar');
  if (!bar) return;
  const list = (aiChatConvs && aiChatConvs.conversations) || [];
  // 单函数提取测试只抽本函数体；全局标签表缺失时降级为空映射，不影响渲染
  const labels = typeof AI_TASK_STATUS_LABELS !== 'undefined' ? AI_TASK_STATUS_LABELS : {};
  bar.textContent = '';
  const tabs = document.createElement('div');
  tabs.className = 'ai-conv-tabs';
  for (const c of list) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'ai-conv-chip' + (c.id === aiChatActiveId ? ' active' : '');
    chip.dataset.id = c.id;
    const unread = aiConvUnread.get(c.id) || 0;
    const used = c.usage ? (Number(c.usage.prompt) || 0) + (Number(c.usage.completion) || 0) : 0;
    chip.title =
      c.title +
      (used ? ` · 已用 ${used >= 1000 ? (used / 1000).toFixed(1) + 'k' : used} tokens` : '') +
      (unread ? ' · ' + unread + ' 条新消息' : '');
    const name = document.createElement('span');
    name.className = 'ai-conv-name';
    name.textContent = c.title;
    chip.appendChild(name);
    // P0-A：状态小圆点只反映生命周期，不代表可执行权限
    const status = labels[c.status] ? c.status : 'planning';
    const dot = document.createElement('span');
    dot.className = 'ai-conv-status status-' + status;
    dot.title = c.running ? '执行中（不可切换）' : labels[status] || status;
    chip.appendChild(dot);
    if (c.running) {
      const busy = document.createElement('span');
      busy.className = 'ai-conv-busy';
      busy.title = '执行中（不可切换）';
      chip.appendChild(busy);
    }
    if (unread && c.id !== aiChatActiveId) {
      const badge = document.createElement('span');
      badge.className = 'ai-conv-unread';
      badge.textContent = String(unread);
      chip.appendChild(badge);
    }
    tabs.appendChild(chip);
  }
  bar.appendChild(tabs);
  const actions = document.createElement('div');
  actions.className = 'ai-conv-actions';
  const add = document.createElement('button');
  add.className = 'icon-btn';
  add.type = 'button';
  add.id = 'aiConvAdd';
  add.title = '新建对话';
  add.textContent = '+';
  actions.appendChild(add);
  const packExport = document.createElement('button');
  packExport.className = 'icon-btn';
  packExport.type = 'button';
  packExport.id = 'aiConvPackExport';
  packExport.title = '导出当前对话为任务包（本机 JSON，不含产物正文）';
  packExport.textContent = '⇩';
  actions.appendChild(packExport);
  const packImport = document.createElement('button');
  packImport.className = 'icon-btn';
  packImport.type = 'button';
  packImport.id = 'aiConvPackImport';
  packImport.title = '从本机任务包导入对话（生成新对话）';
  packImport.textContent = '⇧';
  actions.appendChild(packImport);
  const full = document.createElement('button');
  full.className = 'icon-btn' + (aiChatFullscreen ? ' on' : '');
  full.type = 'button';
  full.id = 'aiConvFull';
  full.title = aiChatFullscreen ? '退出全屏对话' : '全屏对话工作';
  full.textContent = aiChatFullscreen ? '⤡' : '⤢';
  actions.appendChild(full);
  bar.appendChild(actions);

  tabs.addEventListener('click', (e) => {
    const chip = e.target.closest('.ai-conv-chip');
    if (!chip) return;
    void switchAiConversation(chip.dataset.id);
  });
  // 双击重命名
  tabs.addEventListener('dblclick', (e) => {
    const chip = e.target.closest('.ai-conv-chip');
    if (chip) void renameAiConversation(chip.dataset.id);
  });
  // 右键删除
  tabs.addEventListener('contextmenu', (e) => {
    const chip = e.target.closest('.ai-conv-chip');
    if (!chip) return;
    e.preventDefault();
    void removeAiConversation(chip.dataset.id);
  });
  add.addEventListener('click', () => void createAiConversation({ showHome: false }));
  packExport.addEventListener('click', () => void exportAiPack());
  packImport.addEventListener('click', () => void importAiPack());
  full.addEventListener('click', () => toggleAiChatFullscreen());
  // 单测会把本函数抠到隔离沙箱里跑，缺失的历史栏渲染钩子要可降级
  if (typeof renderAiHistoryList === 'function') renderAiHistoryList();
  // 新一轮 P0-B：面板首次渲染时拉取分组（沙箱缺 API 时静默降级）
  if (typeof loadAiTaskGroups === 'function')
    void loadAiTaskGroups().then(() => {
      if (typeof renderAiHistoryList === 'function') renderAiHistoryList();
    });
}

async function switchAiConversation(convId) {
  if (!convId || convId === aiChatActiveId) return;
  if (!window.omnibox || typeof omni.aiChatConvSwitch !== 'function') {
    toast('Web 演示：对话切换仅在桌面端可用');
    return;
  }
  try {
    const r = await omni.aiChatConvSwitch(convId);
    if (r && r.ok === false) {
      toast(r.error || '无法切换对话');
      return;
    }
    aiConvUnread.delete(convId);
    await refreshAiChatConvs();
    await loadActiveConversation();
  } catch (e) {
    toast('切换失败：' + (e?.message || e));
  }
}

/** 新建对话后回到起始页 AI 画面：不打开只有标题文字的空聊天面板 */
function showAiHomeForNewConversation() {
  if (aiChatFullscreen) exitAiChatFullscreen();
  if (isAiChatOpen()) closeAiChat();
  const current = typeof activeTab === 'function' ? activeTab() : null;
  if (!current || current.kind !== 'start') {
    const start = (state.tabs || []).find((t) => t.kind === 'start');
    if (start) activateTab(start.id);
    else createTab({});
  }
  applyStartView('ai');
  const heroInput = $('aiHeroInput');
  if (heroInput) {
    heroInput.value = '';
    heroInput.focus({ preventScroll: true });
  }
  const scroller = document.querySelector('#startPage .start__scroll');
  if (scroller) scroller.scrollTop = 0;
}

async function createAiConversation(opts = {}) {
  if (!window.omnibox || typeof omni.aiChatConvCreate !== 'function') {
    toast('Web 演示：新建对话仅在桌面端可用');
    return;
  }
  try {
    const r = await omni.aiChatConvCreate('新对话');
    if (r && r.ok === false) {
      toast(r.error || '无法新建对话');
      return;
    }
    await refreshAiChatConvs();
    await loadActiveConversation();
    // 新对话默认展示带美术特效的主页，不再打开只有「新对话」文字的空聊天面板
    if (opts.showHome !== false) {
      showAiHomeForNewConversation();
      return;
    }
    // 侧栏「+」新建对话：留在当前 AI 对话工作区，不跳回起始页。
    if (!isAiChatOpen()) openAiChat();
    const input = $('aiChatInput');
    if (input) input.focus({ preventScroll: true });
  } catch (e) {
    toast('新建失败：' + (e?.message || e));
  }
}

/** P3-B：任务包导出 / 导入。路径与文件读写都在主进程，这里只传 convId。 */
async function exportAiPack() {
  const api = omni;
  if (!api || typeof api.aiChatPackExport !== 'function') {
    toast('Web 演示：任务包导出仅在桌面端可用');
    return;
  }
  try {
    const r = await api.aiChatPackExport(aiChatActiveId);
    if (!r) return;
    if (r.ok === false) {
      toast('导出失败：' + String(r.code || r.error || '未知原因'));
      return;
    }
    if (r.canceled) return;
    const skipped = Number(r.skipped?.turns || 0) + Number(r.skipped?.artifacts || 0);
    toast('已导出 ' + String(r.name || '任务包') + (skipped ? ' · 跳过 ' + skipped + ' 条' : ''));
  } catch (e) {
    toast('导出失败：' + (e?.message || e));
  }
}

async function importAiPack() {
  const api = omni;
  if (!api || typeof api.aiChatPackImport !== 'function') {
    toast('Web 演示：任务包导入仅在桌面端可用');
    return;
  }
  try {
    const r = await api.aiChatPackImport();
    if (!r) return;
    if (r.ok === false) {
      toast('导入失败：' + String(r.code || r.error || '未知原因'));
      return;
    }
    if (r.canceled) return;
    await refreshAiChatConvs();
    await loadActiveConversation();
    renderAiChatLog();
    toast('已导入「' + String(r.title || '对话') + '」· 请重新选择工作区');
  } catch (e) {
    toast('导入失败：' + (e?.message || e));
  }
}

async function renameAiConversation(convId) {
  const c = (aiChatConvs?.conversations || []).find((x) => x.id === convId);
  const name = window.prompt('重命名对话', c ? c.title : '');
  if (name == null) return;
  try {
    await omni.aiChatConvRename(convId, name);
    await refreshAiChatConvs();
  } catch (e) {}
}

async function removeAiConversation(convId) {
  const c = (aiChatConvs?.conversations || []).find((x) => x.id === convId);
  if (!window.confirm('删除对话「' + (c ? c.title : '') + '」？此操作不可撤销。')) return;
  try {
    const r = await omni.aiChatConvRemove(convId);
    if (r && r.ok === false) {
      toast(r.error || '无法删除对话');
      return;
    }
    aiConvUnread.delete(convId);
    await refreshAiChatConvs();
    await loadActiveConversation();
  } catch (e) {
    toast('删除失败：' + (e?.message || e));
  }
}

/** 切换对话后：从本机历史回放可见文字，再重置流式条目 */
async function loadActiveConversation() {
  if (typeof agentStepEntries?.clear === 'function') agentStepEntries.clear();
  aiChatRefs.length = 0;
  aiFileView = null;
  renderAiChatRefs();
  aiChatLog.length = 0;
  aiChatSources = [];
  aiChatStreamEntry = null;
  aiChatRunning = false;
  const st = aiChatConvs?.active;
  // aiChatActiveId 由 refreshAiChatConvs 与主进程事件同步；不单依赖 state().active.id，
  // 老版本主进程没下发 id 时也能回放，避免出现「列表有旧对话、点进去空白」。
  const replayId = aiChatActiveId || st?.id;
  aiChatWork = !!(st && st.workEnabled);
  syncAiChatComposer();
  syncAiChatButton();
  const sub = $('aiChatSub');
  if (sub) sub.textContent = (st?.title || '对话') + (aiChatWork ? ' · 工作模式' : '');
  // S7：主进程回放的只有 user / assistant 可见文字；工具动作条不重放，避免把旧操作当新动作
  if (replayId && window.omnibox && typeof omni.aiChatConvHistory === 'function') {
    try {
      const r = await omni.aiChatConvHistory(replayId);
      if (r && r.ok && Array.isArray(r.turns)) {
        for (let i = 0; i < r.turns.length; i++) {
          const t = r.turns[i];
          if (t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string') {
            aiChatLog.push({
              kind: t.role === 'user' ? 'user' : 'ai',
              text: t.text,
              turnIndex: i,
            });
          }
        }
      }
    } catch (e) {}
  }
  renderAiChatLog();
  // 清掉上一个对话遗留的标签特效
  clearAiLinkedTabs();
}

/**
 * P6：会话栏抽屉态。
 * 收起 = collapsed（不占布局宽）；全屏展开 = 额外加 drawer（absolute 浮层，同样不占布局宽）。
 * 两种状态都让对话区横向占满，"☰" 与栏内 "‹" 分别承担展开/收起。
 */
function setAiHistoryDrawer(open, instant) {
  const side = $('aiHistory');
  if (!side) return;
  side.classList.toggle('collapsed', !open);
  side.classList.toggle('drawer', !!(open && aiChatFullscreen));
  const toggle = $('aiSideToggle');
  if (toggle) toggle.setAttribute('aria-expanded', String(!!open));
  if (!instant && open && aiChatFullscreen) replayAiPaneFade(side);
}

/** 全屏对话：给根容器加 class，让原生视图让位；网页特效仍在标签栏可见 */
function setAiChatFullscreen(on) {
  // 互斥：进入 AI 全屏先退出工作台全屏（反向退出不回调本函数，不会循环）
  if (on && workbenchHomeOpen) setWorkbenchHome(false);
  aiChatFullscreen = !!on;
  document.body.classList.toggle('ai-chat-fullscreen', aiChatFullscreen);
  // P6：进全屏默认收起会话栏，改为按需浮层抽屉；对话区不再被 248px 硬占宽。
  // 退出时也按当前收起态重算一次，避免 drawer class 残留到下一次进入。
  const side = $('aiHistory');
  setAiHistoryDrawer(aiChatFullscreen ? false : !side?.classList.contains('collapsed'), true);
  const full = $('aiConvFull');
  if (full) {
    full.classList.toggle('on', aiChatFullscreen);
    full.title = aiChatFullscreen ? '退出全屏对话' : '全屏对话工作';
    full.textContent = aiChatFullscreen ? '⤡' : '⤢';
  }
  syncStageBounds();
  // P3：全屏是停靠的前置条件之一，进出全屏都要重算结果区布局
  syncAiResultDock();
}

function toggleAiChatFullscreen() {
  setAiChatFullscreen(!aiChatFullscreen);
}

/** 主页 AI 模式发问后直接铺满工作区：进全屏、会话栏按需浮层，输入框保持可用 */
function enterAiChatFullscreen() {
  if (!isAiChatOpen()) openAiChat();
  if (!aiChatFullscreen) setAiChatFullscreen(true);
  else setAiHistoryDrawer(false, true);
}

/** 退出全屏对话态：关侧栏/切到会整块盖住内容区的浮层前调用，避免状态残留 */
function exitAiChatFullscreen() {
  if (!aiChatFullscreen) return;
  aiChatFullscreen = false;
  document.body.classList.remove('ai-chat-fullscreen');
  // P6：退出全屏时清掉浮层标记，保留用户的收起/展开选择
  const side = $('aiHistory');
  setAiHistoryDrawer(!side?.classList.contains('collapsed'), true);
  const full = $('aiConvFull');
  if (full) {
    full.classList.remove('on');
    full.title = '全屏对话工作';
    full.textContent = '⤢';
  }
  syncAiResultDock();
}

/* ---- 被 AI 操作的网页标签特效 ---- */

/** 给标签栏的对应标签加 data 标记；renderTabs 时会带上这个标记 */
function applyAiLinkedTab(entry) {
  if (!entry || !entry.tabId) return;
  aiLinkedTabs.set(String(entry.tabId), entry);
  const el = tabEls.get(String(entry.tabId));
  if (el && el.root) {
    el.root.dataset.aiLinked = '1';
    el.root.title = (el.root.title || '') + ' · AI 对话已读取/操作';
  }
}

function clearAiLinkedTabs() {
  aiLinkedTabs.clear();
  for (const [id, el] of tabEls) {
    if (el && el.root) delete el.root.dataset.aiLinked;
  }
}

/** 侧栏开合：与抽屉不同，网页留在左边继续可见（contentLayoutNow 会让位） */
function isAiChatOpen() {
  const side = $('chatSide');
  return !!(side && !side.hidden);
}

function openAiChat() {
  const side = $('chatSide');
  if (!side) return;
  side.hidden = false;
  syncChatSideOffset();
  renderAiChatPanel($('chatSideBody'));
  ensureAiSideControls();
  applyAiSideMode();
  syncStageBounds();
  const input = $('aiChatInput');
  if (input) input.focus();
}

function closeAiChat() {
  const side = $('chatSide');
  if (side) side.hidden = true;
  exitAiChatFullscreen();
  syncStageBounds();
  syncAiChatButton();
  applyAiSideMode();
}

/** 侧栏态 DOM 同步由 ai-ui-controller 统一处理。 */
function applyAiSideMode() {
  return aiUiController.applySideMode();
}

function ensureAiSideControls() {
  aiUiController.bindSideControls();
}

/** 清掉「正在思考」三点气泡：首个 delta / 完成 / 出错 / 切换会话时调用 */
function removeAiThinkingEntry() {
  const i = aiChatLog.findIndex((it) => it && it.kind === 'thinking');
  if (i >= 0) aiChatLog.splice(i, 1);
  const log = $('aiChatLog');
  if (log) log.querySelector('.ai-thinking-row')?.remove();
}

/** 追加/更新聊天流；面板开着时原位更新 DOM，关着就只记账（按钮上有活动点） */
function pushAiChatEntry(entry) {
  aiChatLog.push(entry);
  if (isAiChatOpen()) {
    const log = $('aiChatLog');
    if (log) {
      // L5：标记转移到最新一条已落定 AI 回答；旧的增量节点摘掉交付卡片，避免双份
      if (typeof syncLastAiMark === 'function') syncLastAiMark();
      log.querySelectorAll('.ai-deliverables[data-deliverables="1"]').forEach((n) => n.remove());
      const node = aiChatNode(entry);
      // R2 弹性落位：仅对新追加的消息打标记；renderAiChatLog 全量重建时不带此标记
      if (node && node.classList.contains('rt-bubble-row')) node.dataset.fresh = '';
      log.appendChild(node);
      aiChatScrollToEnd();
      if (typeof renderAiDeliverables === 'function') void renderAiDeliverables();
    }
  }
  syncAiChatButton();
}

/**
 * S12b 引用渲染：只把答案里的 [n] 变成可点击来源，且只认本轮 web_search 回灌过的 ref。
 * 全程用 textContent + createElement 拼装，不把模型文本拼进 innerHTML。
 */
/* ---------------------------------------------------------------------------
 * P0 · 回答 Markdown 安全渲染
 * 纯 DOM 拼装（createElement + textContent），模型文本永不进 innerHTML。
 * 只解析回答里实际出现的语法子集：**加粗** / `行内码` / [n] 角标 /
 * # 标题 / - 与 1. 列表 / | 表格 | / 空行分段。链接沿用 http(s) 白名单，
 * 角标与 sources 合并为一次遍历，不再二次重绘。
 * ------------------------------------------------------------------------- */
function mdSourceMap(sources) {
  const map = new Map();
  for (const x of Array.isArray(sources) ? sources : []) {
    const ref = Number(x?.ref);
    let u;
    try {
      u = new URL(String(x?.url || ''));
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (ref > 0 && !map.has(ref))
      map.set(ref, { url: u.toString(), title: String(x?.title || '') });
  }
  return map;
}

function mdAddInline(host, s, map) {
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d{1,2}\])/g;
  let last = 0;
  let m;
  const put = (t) => {
    if (t) host.appendChild(document.createTextNode(t));
  };
  while ((m = re.exec(s)) !== null) {
    put(s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.className = 'ai-md-b';
      strong.textContent = tok.slice(2, -2);
      host.appendChild(strong);
    } else if (tok.charAt(0) === '`') {
      const code = document.createElement('code');
      code.className = 'ai-md-code';
      code.textContent = tok.slice(1, -1);
      host.appendChild(code);
    } else {
      const src = map.get(Number(tok.slice(1, -1)));
      if (src) {
        const a = document.createElement('a');
        a.className = 'ai-cite';
        a.href = src.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = tok;
        a.title = src.title || src.url;
        a.addEventListener('click', (ev) => {
          if (window.open) {
            ev.preventDefault();
            window.open(src.url, '_blank', 'noopener,noreferrer');
          }
        });
        host.appendChild(a);
      } else put(tok);
    }
    last = m.index + tok.length;
  }
  put(s.slice(last));
}

function renderAnswerMarkdown(node, text, sources) {
  const s = String(text || '');
  const map = mdSourceMap(sources);
  node.textContent = '';
  node.classList.add('ai-md');
  if (!s.trim()) {
    node.textContent = '…';
    return;
  }
  const lines = s.replace(/\r\n?/g, '\n').split('\n');
  const isPipeRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSepRow = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l) && l.includes('-');
  const cells = (l) =>
    l
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((x) => x.trim());
  let i = 0;
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const p = document.createElement('p');
    p.className = 'ai-md-p';
    mdAddInline(p, para.join('\n'), map);
    node.appendChild(p);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    // 表格：表头行 + 分隔行 + 若干数据行，包一层横向可滚动容器
    if (isPipeRow(line) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
      flush();
      const head = cells(line);
      i += 2;
      const body = [];
      while (i < lines.length && isPipeRow(lines[i])) {
        body.push(cells(lines[i]));
        i += 1;
      }
      const wrap = document.createElement('div');
      wrap.className = 'ai-md-table-wrap';
      const table = document.createElement('table');
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const h of head) {
        const th = document.createElement('th');
        mdAddInline(th, h, map);
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (const row of body) {
        const tr = document.createElement('tr');
        for (let c = 0; c < head.length; c += 1) {
          const td = document.createElement('td');
          mdAddInline(td, row[c] || '', map);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      node.appendChild(wrap);
      continue;
    }
    const hm = /^\s*(#{1,6})\s+(.+)$/.exec(line);
    if (hm) {
      flush();
      const h = document.createElement(hm[1].length <= 2 ? 'h4' : 'h5');
      h.className = 'ai-md-h';
      mdAddInline(h, hm[2], map);
      node.appendChild(h);
      i += 1;
      continue;
    }
    const um = /^\s*[-*+]\s+(.+)$/.exec(line);
    const om = /^\s*\d+[.、)]\s+(.+)$/.exec(line);
    if (um || om) {
      flush();
      const list = document.createElement(um ? 'ul' : 'ol');
      list.className = 'ai-md-list';
      while (i < lines.length) {
        const mm = /^\s*[-*+]\s+(.+)$/.exec(lines[i]) || /^\s*\d+[.、)]\s+(.+)$/.exec(lines[i]);
        if (!mm) break;
        const li = document.createElement('li');
        mdAddInline(li, mm[1], map);
        list.appendChild(li);
        i += 1;
      }
      node.appendChild(list);
      continue;
    }
    if (!line.trim()) {
      flush();
      i += 1;
      continue;
    }
    para.push(line);
    i += 1;
  }
  flush();
  if (!node.childNodes.length) node.textContent = s || '…';
}

/** 引用角标 + Markdown 统一入口（函数名保留，兼容既有接线与 check-aichat 契约） */
function renderCitedText(node, text, sources) {
  renderAnswerMarkdown(node, text, sources);
}

function aiChatNode(entry) {
  const row = document.createElement('div');
  if (entry.kind === 'user') {
    row.className = 'rt-bubble-row right';
    const main = document.createElement('div');
    main.className = 'rt-bubble-main';
    if (entry.page) {
      const ref = document.createElement('div');
      ref.className = 'ai-page-ref';
      ref.textContent = '📄 ' + entry.page;
      ref.title = entry.page;
      main.appendChild(ref);
    }
    for (const item of Array.isArray(entry.refs) ? entry.refs : []) {
      const ref = document.createElement('div');
      ref.className = 'ai-page-ref ai-page-ref--file' + (item.error ? ' error' : '');
      ref.textContent = (item.kind === 'folder' ? '▣ ' : '▤ ') + (item.name || item.path);
      ref.title = item.path + (item.error ? ' · ' + item.error : '');
      main.appendChild(ref);
    }
    const bubble = document.createElement('div');
    bubble.className = 'rt-bubble';
    bubble.textContent = entry.text;
    main.appendChild(bubble);
    // S10b：本轮受控文件变更数（只显示计数，路径与内容不出主进程）
    if (Number(entry.fileCount) > 0) {
      const fc = document.createElement('span');
      fc.className = 'ai-file-change';
      fc.textContent = '📄 ' + Number(entry.fileCount) + ' 项文件变更';
      fc.title = '回退本轮会恢复这些受控文件（补丁 / CLI 沙箱）';
      main.appendChild(fc);
    }
    // S10 对话回退：只在可见轮次的用户气泡上给入口，turnIndex 由主进程随事件下发，
    // 避免用日志下标推算（工作模式一条轮次可能有多条 AI 气泡）。
    if (Number.isInteger(entry.turnIndex)) {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'ai-rollback-btn';
      back.textContent = '↶ 回退到此处';
      back.title = '删除这条及之后的所有对话，恢复本轮受控文件（含本机历史），之后可继续提问';
      back.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof aiChatRollbackTo === 'function') void aiChatRollbackTo(entry.turnIndex);
      });
      main.appendChild(back);
    }
    row.appendChild(main);
    return row;
  }
  if (entry.kind === 'thinking') {
    row.className = 'rt-bubble-row ai-thinking-row';
    const main = document.createElement('div');
    main.className = 'rt-bubble-main';
    const bubble = document.createElement('div');
    bubble.className = 'rt-bubble ai-thinking-bubble';
    bubble.setAttribute('role', 'status');
    bubble.setAttribute('aria-live', 'polite');
    bubble.setAttribute('aria-label', 'AI 正在思考');
    for (let i = 0; i < 3; i += 1) {
      const dot = document.createElement('span');
      dot.className = 'ai-thinking-dot';
      bubble.appendChild(dot);
    }
    main.appendChild(bubble);
    row.appendChild(main);
    return row;
  }
  if (entry.kind === 'action') {
    row.className = 'ai-action ' + (entry.phase || 'run');
    const icon = entry.phase === 'ok' ? '✓' : entry.phase === 'fail' ? '✗' : '▶';
    row.textContent = icon + ' ' + entry.text + (entry.detail ? ' · ' + entry.detail : '');
    // P2-B：定时任务创建成功后给一个显式入口，不自动切面板打断对话。
    if (entry.jumpAuto) {
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'ai-action-jump';
      jump.textContent = '查看定时任务';
      jump.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToAiAutoPanel();
      });
      row.appendChild(jump);
    }
    return row;
  }
  if (entry.kind === 'delegate') {
    row.className = 'ai-delegate';
    const status = String(entry.status || 'pending');
    const failed = ['failed', 'interrupted', 'timeout'].includes(status);
    const done = status === 'done';
    const badge = document.createElement('span');
    badge.className = 'ai-delegate__state ' + (failed ? 'fail' : done ? 'ok' : 'run');
    badge.textContent = failed ? '未成功' : done ? '完成' : '进行中';
    row.appendChild(badge);
    const meta = document.createElement('div');
    meta.className = 'ai-delegate__meta';
    meta.textContent = '项目群委派 · ' + String(entry.runId || '').slice(0, 16);
    row.appendChild(meta);
    const sum = document.createElement('div');
    sum.className = 'ai-delegate__summary';
    sum.textContent = String(entry.summary || '').slice(0, 160);
    row.appendChild(sum);
    const arts = document.createElement('div');
    arts.className = 'ai-delegate__arts';
    for (const id of (Array.isArray(entry.artifactIds) ? entry.artifactIds : []).slice(0, 5)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-ext-item__btn';
      b.textContent = '产物 ' + String(id).slice(0, 12);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToAiArtifactPanel();
      });
      arts.appendChild(b);
    }
    if (arts.childNodes.length) row.appendChild(arts);
    if (!done && !failed) {
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'ai-delegate__stop';
      stop.textContent = '停止委派';
      stop.addEventListener('click', async (e) => {
        e.stopPropagation();
        stop.disabled = true;
        try {
          const r = await omni?.aiDelegateStop?.(entry.runId);
          if (r?.ok !== false) {
            entry.status = 'interrupted';
            if (isAiChatOpen()) renderAiChatLog();
          } else stop.disabled = false;
        } catch {
          stop.disabled = false;
        }
      });
      row.appendChild(stop);
    }
    return row;
  }
  if (entry.kind === 'plan') {
    // P1-A：可见计划清单。只展示步骤，不附带执行状态，避免造成"已完成"误读。
    row.className = 'ai-plan';
    const title = document.createElement('div');
    title.className = 'ai-plan__title';
    title.textContent = '执行计划';
    row.appendChild(title);
    const list = document.createElement('ol');
    list.className = 'ai-plan__list';
    const steps = Array.isArray(entry.steps) ? entry.steps : [];
    const progress = Array.isArray(entry.progress) ? entry.progress : [];
    for (let i = 0; i < steps.length; i++) {
      const li = document.createElement('li');
      const state = progress[i] || 'pending';
      if (state === 'done') li.className = 'is-done';
      else if (state === 'fail') li.className = 'is-fail';
      else if (i === progress.findIndex((p) => p === 'pending')) li.className = 'is-current';
      const mark = state === 'done' ? '✓ ' : state === 'fail' ? '✗ ' : '';
      li.textContent = mark + String(steps[i]).slice(0, 60);
      list.appendChild(li);
    }
    row.appendChild(list);
    return row;
  }
  if (entry.kind === 'confirm') {
    const phase = entry.phase || 'pending';
    // P2：等级来自 gate 真实能力判定；只读命令不会进闸，这里仅作防御性展示。
    const write = entry.mutating !== false;
    const cap = entry.level || (write ? 'write-user' : 'read');
    const capText = {
      read: '只读',
      'write-sandbox': '沙箱写入',
      network: '网络访问',
      'write-user': '用户数据写入',
      system: '系统级操作',
    };
    if (entry.id) row.dataset.cid = String(entry.id);
    // 确认卡状态变化必须对读屏可感知：pending → 批准/拒绝/过期都要播报
    row.setAttribute('aria-live', 'polite');
    row.className =
      'ai-confirm ' +
      phase +
      (write ? ' lv-write' : ' lv-readonly') +
      ' cap-' +
      cap.replace(/[^a-z-]/g, '') +
      (phase === 'done' && entry.ok === false ? ' fail' : '');
    const icon =
      phase === 'done'
        ? entry.ok === false
          ? '✗'
          : '✓'
        : phase === 'expired'
          ? '⏱'
          : phase === 'running'
            ? '◌'
            : '⛨';
    const status =
      phase === 'pending'
        ? '等待你确认'
        : phase === 'expired'
          ? '已过期，未执行'
          : phase === 'running'
            ? '执行中…'
            : entry.ok === false
              ? '已拒绝 / 失败'
              : '已执行';
    // P4-B：浏览器写动作复用同一确认闸，但措辞不能叫「本机命令」——用户点的是网页按钮/输入。
    const isBrowser = entry.source === 'browser';
    const head = document.createElement('div');
    head.className = 'ai-confirm__head';
    head.textContent = icon + ' ' + (isBrowser ? '网页操作' : '本机命令') + ' · ' + status;
    const level = document.createElement('span');
    level.className = 'ai-confirm__level';
    level.textContent =
      (isBrowser ? '高风险网页操作' : capText[cap] || (write ? '写入' : '只读')) +
      (entry.escalated ? ' · 已升级' : '');
    head.appendChild(level);
    if ((entry.source && entry.source !== 'local') || (entry.origin && entry.origin !== 'ui')) {
      const origin = document.createElement('span');
      origin.className = 'ai-confirm__source';
      origin.textContent =
        entry.source && entry.source !== 'local'
          ? entry.source === 'plugin'
            ? '插件'
            : entry.source === 'mcp'
              ? 'MCP'
              : entry.source === 'bundled'
                ? '内置插件'
                : entry.source
          : entry.origin === 'http'
            ? 'HTTP 通道'
            : entry.origin === 'cli'
              ? '命令行'
              : entry.origin === 'mcp'
                ? 'MCP 通道'
                : entry.origin;
      head.appendChild(origin);
    }
    row.appendChild(head);
    const cmd = document.createElement('div');
    cmd.className = 'ai-confirm__cmd';
    const cmdText = entry.cmdText || entry.label || entry.cmd || '';
    cmd.title = cmdText;
    // 命令高亮：首个 token 是应用名，用品牌色点出；其余保持等宽原文，不改语义。
    const tokens = String(cmdText).split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      const appToken = document.createElement('span');
      appToken.className = 'ai-confirm__cmd-app';
      appToken.textContent = tokens[0];
      cmd.appendChild(appToken);
      cmd.appendChild(document.createTextNode(' ' + tokens.slice(1).join(' ')));
    } else {
      cmd.textContent = cmdText;
    }
    row.appendChild(cmd);
    const details = [];
    if (entry.argvPreview) details.push('参数：' + entry.argvPreview);
    if (entry.reason) details.push(entry.reason);
    if (entry.expiresAt && phase === 'pending') details.push('限时确认，过期自动作废');
    if (details.length) {
      const detail = document.createElement('div');
      detail.className = 'ai-confirm__detail';
      detail.textContent = details.join(' · ');
      row.appendChild(detail);
    }
    if (phase === 'pending') {
      const actions = document.createElement('div');
      actions.className = 'ai-confirm__actions';
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'ai-confirm__ok';
      ok.textContent = '确认执行';
      ok.addEventListener('click', async () => {
        if (!window.omnibox || typeof omni.cliConfirm !== 'function') return;
        ok.disabled = true;
        no.disabled = true;
        try {
          await omni.cliConfirm(entry.id, true, undefined, entry.token);
        } catch (e) {
          toast('确认失败：' + (e?.message || e));
        }
      });
      const no = document.createElement('button');
      no.type = 'button';
      no.className = 'ai-confirm__no';
      no.textContent = '拒绝';
      no.addEventListener('click', async () => {
        if (!window.omnibox || typeof omni.cliReject !== 'function') return;
        ok.disabled = true;
        no.disabled = true;
        try {
          await omni.cliReject(entry.id, '面板拒绝');
        } catch (e) {
          toast('拒绝失败：' + (e?.message || e));
        }
      });
      // P2 分级授权：默认「仅本次」；用户可显式授权同一命令在本次会话内免确认。
      // 能力被升级过的命令不提供会话授权，避免用一次点击关掉升级保护。
      if (!entry.escalated) {
        const session = document.createElement('button');
        session.type = 'button';
        session.className = 'ai-confirm__session';
        session.textContent = '本次会话内不再询问';
        session.addEventListener('click', async () => {
          if (!window.omnibox || typeof omni.cliConfirm !== 'function') return;
          ok.disabled = true;
          no.disabled = true;
          session.disabled = true;
          try {
            await omni.cliConfirm(entry.id, true, 'session', entry.token);
          } catch (e) {
            toast('授权失败：' + (e?.message || e));
          }
        });
        actions.appendChild(session);
      }
      actions.appendChild(ok);
      actions.appendChild(no);
      row.appendChild(actions);
    }
    return row;
  }
  if (entry.kind === 'notice' || entry.kind === 'error') {
    row.className = 'rt-bubble-sys' + (entry.kind === 'error' ? ' error' : '');
    row.textContent = entry.text;
    return row;
  }
  // ai 气泡
  row.className = 'rt-bubble-row';
  const main = document.createElement('div');
  main.className = 'rt-bubble-main';
  const bubble = document.createElement('div');
  bubble.className = 'rt-bubble ai-bubble';
  renderCitedText(bubble, entry.text, entry.sources);
  main.appendChild(bubble);
  // 回答操作栏与追问：流式期间跳过（entry 就是 streamEntry），落定后重建/回放都带上。
  if (typeof buildAiAnswerExtras === 'function') {
    const extras = buildAiAnswerExtras(entry);
    if (extras) main.appendChild(extras);
  }
  row.appendChild(main);
  return row;
}

function aiChatScrollToEnd() {
  const log = $('aiChatLog');
  if (log) log.scrollTop = log.scrollHeight;
}

function renderAiChatLog() {
  const log = $('aiChatLog');
  if (!log) return;
  log.textContent = '';
  if (!aiChatLog.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-empty';
    empty.innerHTML =
      '<div class="ai-empty__ring" aria-hidden="true"><i></i><i></i></div>' +
      '<h2 class="ai-empty__title">此刻，问我任何事</h2>' +
      '<p class="ai-empty__sub">本地优先 · 零上传</p>' +
      '<button class="ai-empty__hint" id="aiEmptyPageHint" type="button"></button>';
    log.appendChild(empty);
    const hint = $('aiEmptyPageHint');
    if (hint) {
      hint.textContent = aiChatWithPage ? '已引用当前页 · 点击关闭' : '未引用当前页 · 点击开启';
      hint.addEventListener('click', () => {
        aiChatWithPage = !aiChatWithPage;
        syncAiChatComposer();
        renderAiChatLog();
      });
    }
    return;
  }
  if (typeof syncLastAiMark === 'function') syncLastAiMark();
  for (const entry of aiChatLog) log.appendChild(aiChatNode(entry));
  aiChatScrollToEnd();
  if (typeof renderAiDeliverables === 'function') void renderAiDeliverables();
}

/** S10 对话回退：二次确认后交给主进程截断内存与本地历史；UI 由 rollback 事件整段回放。 */
async function aiChatRollbackTo(turnIndex) {
  if (!Number.isInteger(turnIndex)) return;
  if (aiChatRunning) {
    toast('对话进行中，先停止再回退');
    return;
  }
  if (!window.confirm('回退到这条消息？这条及其之后的对话会从本机历史中删除，不可恢复。')) return;
  try {
    const r = await omni?.aiChatRollback?.(Number(turnIndex), aiChatActiveId);
    if (!r || r.ok === false) toast('回退失败：' + (r?.error || '未知错误'));
  } catch (e) {
    toast('回退失败：' + (e?.message || e));
  }
}

/** R4 引用溯源：从用户消息的 @当前页芯片到答案气泡画一条一次性暖线（纯装饰 SVG，零 rAF） */
/** 回答下方的三条追问：本地规则生成，不额外请求模型、不消耗 token */
function buildAiFollowUps(question, answer) {
  const clean = String(question || '')
    .replace(/[?？，。、！!：:；;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stop =
    /^(怎么|如何|什么|为什么|帮我|请|给我|一个|一下|可以|能不能|是否|关于|这个|那个|吗|呢|吧|的|了)$/;
  const parts = clean.split(' ').filter((w) => w.length > 1 && !stop.test(w));
  let subject = parts.length
    ? parts[0].replace(/^(帮我|请|给我|能不能|可以|如何|怎么|什么是)/, '')
    : clean;
  if (subject.length > 14) subject = subject.slice(0, 14) + '…';
  if (!subject) subject = '这个问题';
  const hasList = /(^|\n)\s*(\d+[.、)]|[-*] |第[一二三四五六七八九十]步)/m.test(
    String(answer || ''),
  );
  return [
    '能再深入讲讲「' + subject + '」吗？',
    hasList ? '把上面的内容整理成一份可执行的清单' : '能不能举一个「' + subject + '」的具体例子？',
    '还有哪些地方容易踩坑？',
  ];
}

/** 找到当前回答之前最近的一句用户提问，供追问生成使用 */
function findAiQuestionBefore(entry) {
  const i = aiChatLog.indexOf(entry);
  for (let j = (i >= 0 ? i : aiChatLog.length) - 1; j >= 0; j -= 1) {
    if (aiChatLog[j] && aiChatLog[j].kind === 'user') return String(aiChatLog[j].text || '');
  }
  return '';
}

/* ---------------------------------------------------------------------------
 * P8 · 工作过程可查看：气泡「查看工作过程」就地展开 + 结果区「过程」页签。
 * 数据只来自主进程 aichat:process-list（元数据 + 脱敏摘要，无正文），
 * 渲染层不拼路径、不读文件，纯展示。切换会话 / 回退后重新拉取。
 * ------------------------------------------------------------------------- */
async function loadAiProcess(convId, force) {
  const id = String(convId || aiChatActiveId || '');
  if (!id) return [];
  if (!force && aiProcessLoadedFor === id) return aiProcessTurns;
  const api = omni?.aiChatProcessList;
  if (typeof api !== 'function') return aiProcessTurns;
  try {
    const r = await api(id);
    aiProcessLoadedFor = id;
    aiProcessTurns = r && r.ok !== false && Array.isArray(r.turns) ? r.turns : [];
  } catch (_) {
    aiProcessLoadedFor = id;
    aiProcessTurns = [];
  }
  return aiProcessTurns;
}

function invalidateAiProcess() {
  aiProcessLoadedFor = '';
  aiProcessTurns = [];
}

/** 由一条 turn 记录构建时间线节点（气泡展开与结果区页签共用） */
function buildAiProcessTimeline(rec, compact) {
  const wrap = document.createElement('div');
  wrap.className = 'ai-proc' + (compact ? ' ai-proc--compact' : '');
  if (!rec) return wrap;
  const head = document.createElement('div');
  head.className = 'ai-proc__head';
  const state = String(rec.status || 'done');
  const stateText = state === 'error' ? '失败' : state === 'abort' ? '已停止' : '完成';
  head.innerHTML =
    '<b>工作过程</b>' +
    '<span class="ai-proc__state ' +
    (state === 'done' ? 'ok' : 'fail') +
    '">' +
    stateText +
    '</span>' +
    '<span class="ai-proc__count">' +
    (Array.isArray(rec.steps) ? rec.steps.length : 0) +
    ' 步 · ' +
    (Array.isArray(rec.artifactIds) ? rec.artifactIds.length : 0) +
    ' 产物</span>';
  wrap.appendChild(head);

  if (Array.isArray(rec.plan) && rec.plan.length) {
    const sec = document.createElement('div');
    sec.className = 'ai-proc__sec';
    sec.innerHTML = '<div class="ai-proc__label">计划</div>';
    const ol = document.createElement('ol');
    ol.className = 'ai-proc__plan';
    for (const step of rec.plan) {
      const li = document.createElement('li');
      li.textContent = String(step).slice(0, 60);
      ol.appendChild(li);
    }
    sec.appendChild(ol);
    wrap.appendChild(sec);
  }

  if (Array.isArray(rec.steps) && rec.steps.length) {
    const sec = document.createElement('div');
    sec.className = 'ai-proc__sec';
    sec.innerHTML = '<div class="ai-proc__label">执行轨迹</div>';
    const ol = document.createElement('ol');
    ol.className = 'ai-proc__steps';
    for (const s of rec.steps) {
      const li = document.createElement('li');
      const ok = s && s.ok !== false;
      li.className = 'ai-proc__step' + (ok ? ' is-ok' : ' is-fail');
      const tool = String(s?.tool || '工具').slice(0, 24);
      const ms = Math.max(0, Number(s?.ms) || 0);
      const code = String(s?.code || 'OK').slice(0, 16);
      const line = document.createElement('div');
      line.className = 'ai-proc__step-line';
      line.textContent =
        (ok ? '✓ ' : '✗ ') +
        tool +
        ' · ' +
        ms +
        'ms · ' +
        code +
        (s?.cached ? ' · 缓存' : '') +
        (s?.target ? ' · ' + String(s.target).slice(0, 40) : '');
      li.appendChild(line);

      // W1：正文已落盘，每步可展开看参数与返回结果全文
      const argText = String(s?.argText || '');
      const resultText = String(s?.resultText || '');
      if (argText || resultText) {
        const detail = document.createElement('div');
        detail.className = 'ai-proc__step-detail';
        detail.hidden = true;
        if (argText) {
          const a = document.createElement('div');
          a.className = 'ai-proc__kv';
          const k = document.createElement('span');
          k.className = 'ai-proc__kv-k';
          k.textContent = '参数';
          const v = document.createElement('pre');
          v.className = 'ai-proc__kv-v';
          v.textContent = argText;
          a.appendChild(k);
          a.appendChild(v);
          detail.appendChild(a);
        }
        if (resultText) {
          const r = document.createElement('div');
          r.className = 'ai-proc__kv';
          const k = document.createElement('span');
          k.className = 'ai-proc__kv-k';
          k.textContent = '返回';
          const v = document.createElement('pre');
          v.className = 'ai-proc__kv-v';
          v.textContent = resultText;
          r.appendChild(k);
          r.appendChild(v);
          detail.appendChild(r);
        }
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'ai-proc__step-toggle';
        toggle.textContent = '展开详情';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          detail.hidden = !detail.hidden;
          const open = !detail.hidden;
          toggle.textContent = open ? '收起详情' : '展开详情';
          toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        line.appendChild(toggle);
        li.appendChild(detail);
      }
      li.title = '第 ' + (Number(s?.round) || 0) + ' 轮 · 返回 ' + (Number(s?.chars) || 0) + ' 字';
      ol.appendChild(li);
    }
    sec.appendChild(ol);
    wrap.appendChild(sec);
  }

  if (rec.reasoning) {
    const sec = document.createElement('div');
    sec.className = 'ai-proc__sec';
    const label = document.createElement('div');
    label.className = 'ai-proc__label';
    label.textContent = '思考过程（脱敏）';
    const full = String(rec.reasoning);
    const body = document.createElement('div');
    body.className = 'ai-proc__reason';
    const PREVIEW = 240;
    if (full.length > PREVIEW) {
      body.textContent = full.slice(0, PREVIEW) + '…';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'ai-proc__reason-toggle';
      toggle.textContent = '展开全部思考';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        body.textContent = open ? full : full.slice(0, PREVIEW) + '…';
        toggle.textContent = open ? '收起思考' : '展开全部思考';
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      sec.appendChild(label);
      sec.appendChild(body);
      sec.appendChild(toggle);
    } else {
      body.textContent = full;
      sec.appendChild(label);
      sec.appendChild(body);
    }
    wrap.appendChild(sec);
  }

  if (Array.isArray(rec.artifactIds) && rec.artifactIds.length) {
    const sec = document.createElement('div');
    sec.className = 'ai-proc__sec';
    sec.innerHTML = '<div class="ai-proc__label">本次产物</div>';
    const box = document.createElement('div');
    box.className = 'ai-proc__arts';
    for (const id of rec.artifactIds.slice(0, 8)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-ext-item__btn';
      b.textContent = '产物 ' + String(id).slice(0, 10);
      b.title = '在结果区查看产物';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        void jumpToAiArtifactPanel();
      });
      box.appendChild(b);
    }
    sec.appendChild(box);
    wrap.appendChild(sec);
  }

  if (!wrap.childNodes.length) {
    wrap.textContent = '本轮没有记录到工作轨迹（纯对话或未开工作模式）。';
  }
  return wrap;
}

/** 气泡就地展开：点按钮时按 entry.turnId 取本轮记录，插在回答操作栏后 */
async function toggleAiProcessInline(btn, entry, anchor) {
  // P1：低频动作收进「⋯」菜单后，菜单项点击即被移除；用仍挂在 DOM 上的
  // 锚点（更多按钮）定位宿主气泡。不传 anchor 时沿用原按钮，兼容旧调用。
  const host = (anchor || btn)?.closest('.rt-bubble-main');
  if (!host) return;
  const existing = host.querySelector('.ai-proc-inline');
  if (existing) {
    existing.remove();
    btn.classList.remove('on');
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  btn.classList.add('on');
  btn.setAttribute('aria-expanded', 'true');
  const panel = document.createElement('div');
  panel.className = 'ai-proc-inline';
  panel.textContent = '读取工作过程…';
  host.appendChild(panel);
  const turns = await loadAiProcess(aiChatActiveId);
  const rec = turns.find((t) => t && String(t.turnId) === String(entry.turnId));
  panel.textContent = '';
  panel.appendChild(buildAiProcessTimeline(rec || null, true));
  if (typeof replayAiPaneFade === 'function') replayAiPaneFade(panel);
}

/** 结果区「过程」页签：列出当前任务全部有轨迹的轮次 */
async function renderAiProcessPanel() {
  const box = $('aiProcessPanel');
  if (!box) return;
  box.textContent = '读取本任务工作过程…';
  const turns = await loadAiProcess(aiChatActiveId, true);
  box.textContent = '';
  const head = document.createElement('div');
  head.className = 'ai-ext-head';
  head.innerHTML =
    '<b>工作过程</b><span class="ai-ext-badge">' +
    turns.length +
    '</span>' +
    '<span class="ai-foot-grow"></span><small>仅本任务 · 脱敏摘要</small>';
  box.appendChild(head);
  if (!turns.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-ext-empty';
    empty.textContent =
      '本任务还没有过程记录。从本次更新开始，工作模式下每轮都会记录计划、工具轨迹、推理摘要与产物。';
    box.appendChild(empty);
    return;
  }
  for (const rec of turns) {
    const item = document.createElement('div');
    item.className = 'ai-proc-item';
    const when = new Date(Number(rec.at) || Date.now());
    const stamp = Number.isFinite(when.getTime())
      ? when.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '';
    item.appendChild(buildAiProcessTimeline(rec, false));
    const t = item.querySelector('.ai-proc__head');
    if (t) {
      const time = document.createElement('span');
      time.className = 'ai-proc__time';
      time.textContent = stamp;
      t.appendChild(time);
    }
    box.appendChild(item);
  }
}

/**
 * docgen：回答导出按钮 → md / docx / pdf。
 * 默认写进已选的 AI 工作空间；「另存为…」先经系统保存对话框再写。
 * 全程只把当前这条回答的文本与来源交给主进程，不读任何本地路径。
 */
function buildAiDocExportBtn(text, entry) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ai-msg-act ai-doc-btn';
  btn.textContent = '📄';
  btn.title = '存为文档（Markdown / Word / PDF）';
  btn.setAttribute('aria-label', btn.title);
  let menu = null;
  const closeMenu = () => {
    if (menu) {
      menu.remove();
      menu = null;
    }
  };
  const exportIt = async (format, pick) => {
    closeMenu();
    const api = omni;
    if (!api || typeof api.aiChatDocExport !== 'function') {
      toast('当前环境不支持文档导出');
      return;
    }
    const q = entry.question || findAiQuestionBefore(entry);
    const title =
      String(q || 'AI 回答')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 48) || 'AI 回答';
    const tags = (Array.isArray(entry?.sources) ? entry.sources : [])
      .map((s) => String(s?.url || '').trim())
      .filter((u) => /^https?:\/\//i.test(u))
      .slice(0, 10);
    const payload = { title, content: text, format, tags };
    try {
      if (pick && typeof api.aiChatDocPickSave === 'function') {
        const picked = await api.aiChatDocPickSave({ format, title });
        if (!picked?.ok) {
          toast(picked?.error || '另存失败');
          return;
        }
        if (picked.canceled) return;
        payload.targetPath = picked.path;
        const ext = String(picked.path || '')
          .split('.')
          .pop()
          .toLowerCase();
        if (['docx', 'pdf', 'xlsx', 'pptx'].includes(ext)) payload.format = ext;
      }
      const r = await api.aiChatDocExport(payload);
      if (!r?.ok) {
        toast(
          r?.code === 'NO_WORKSPACE'
            ? '请先在 AI 工作空间设置里选择文件夹'
            : r?.error || '导出失败',
        );
        return;
      }
      toast('已保存 ' + (r.name || '文档'));
    } catch (e) {
      toast('导出失败：' + (e?.message || e));
    }
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu) {
      closeMenu();
      return;
    }
    menu = document.createElement('div');
    menu.className = 'ai-doc-menu';
    for (const [label, format] of [
      ['Markdown (.md)', 'md'],
      ['Word (.docx)', 'docx'],
      ['PDF (.pdf)', 'pdf'],
      ['Excel (.xlsx)', 'xlsx'],
      ['PowerPoint (.pptx)', 'pptx'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void exportIt(format, false);
      });
      menu.appendChild(b);
    }
    const sep = document.createElement('div');
    sep.className = 'ai-doc-sep';
    menu.appendChild(sep);
    const other = document.createElement('button');
    other.type = 'button';
    other.textContent = '另存为…';
    other.title = '在系统对话框里自选位置与文件名';
    other.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void exportIt('md', true);
    });
    menu.appendChild(other);
    (btn.parentElement || btn).appendChild(menu);
    setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
  });
  return btn;
}

/** 回答下方的复制 / 赞 / 踩 / 朗读 + 三条追问；流式期间不挂，避免复制到半截文本 */
function buildAiAnswerExtras(entry) {
  if (!entry || entry === aiChatStreamEntry) return null;
  const text = String(entry.text || '');
  if (!text.trim()) return null;
  const box = document.createElement('div');
  box.className = 'ai-answer-extras';
  const acts = document.createElement('div');
  acts.className = 'ai-msg-actions';
  // P1：data-tip 供即时 tooltip；append=false 用于创建暂不挂到操作栏的低频按钮
  const mkAct = (label, title, onClick, append) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ai-msg-act';
    b.textContent = label;
    b.title = title;
    b.dataset.tip = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onClick);
    if (append !== false) acts.appendChild(b);
    return b;
  };
  const copyBtn = mkAct('⧉', '复制回答', async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      copyBtn.textContent = '✓';
      setTimeout(() => {
        copyBtn.textContent = '⧉';
      }, 1200);
    } catch (_) {
      toast('复制失败，请手动选择文本');
    }
  });
  acts.appendChild(buildAiDocExportBtn(text, entry));
  // P1：过程 / 朗读属低频动作，收进「⋯」二级菜单，减少操作栏横向噪音。
  // P8：本轮有 turnId 才给过程入口（历史旧轮次没有记录，不显示空菜单项）。
  let procBtn = null;
  if (entry.turnId) {
    procBtn = mkAct('⌁', '查看工作过程', () => {}, false);
    procBtn.classList.add('ai-proc-btn');
    procBtn.setAttribute('aria-expanded', 'false');
  }
  const idx = aiChatLog.indexOf(entry);
  const voteKey =
    'mb-ai-vote:' + (aiChatActiveId || 'start') + ':' + (idx >= 0 ? idx : text.slice(0, 24));
  let vote = '';
  try {
    vote = localStorage.getItem(voteKey) || '';
  } catch (_) {}
  const up = mkAct('👍', '赞', () => doVote('up'));
  const down = mkAct('👎', '踩', () => doVote('down'));
  const paintVote = () => {
    up.classList.toggle('on', vote === 'up');
    down.classList.toggle('on', vote === 'down');
  };
  function doVote(v) {
    vote = vote === v ? '' : v;
    try {
      if (vote) localStorage.setItem(voteKey, vote);
      else localStorage.removeItem(voteKey);
    } catch (_) {}
    paintVote();
  }
  paintVote();
  let speaking = false;
  const readBtn = mkAct(
    '🔊',
    '朗读回答',
    () => {
      const synth = window.speechSynthesis;
      if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
        toast('当前环境不支持朗读');
        return;
      }
      if (speaking) {
        synth.cancel();
        return;
      }
      const u = new SpeechSynthesisUtterance(text.replace(/[*`#]/g, ' ').slice(0, 3000));
      u.lang = 'zh-CN';
      u.rate = 1.05;
      u.onend = u.onerror = () => {
        speaking = false;
        readBtn.textContent = '🔊';
      };
      synth.cancel();
      synth.speak(u);
      speaking = true;
      readBtn.textContent = '🔇';
    },
    false,
  );

  // P1：「⋯」二级菜单——菜单项点击即被移除，宿主定位靠 moreBtn 锚点传给过程展开
  let moreMenu = null;
  const closeMore = () => {
    if (moreMenu) {
      moreMenu.remove();
      moreMenu = null;
    }
    moreBtn.setAttribute('aria-expanded', 'false');
  };
  const addMoreItem = (label, title, onClick) => {
    const it = document.createElement('button');
    it.type = 'button';
    it.textContent = label + '  ' + title;
    it.title = title;
    it.setAttribute('aria-label', title);
    it.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeMore();
      onClick();
    });
    moreMenu.appendChild(it);
    return it;
  };
  const moreBtn = mkAct('⋯', '更多操作', (ev) => {
    ev.stopPropagation();
    if (moreMenu) {
      closeMore();
      return;
    }
    moreMenu = document.createElement('div');
    moreMenu.className = 'ai-more-menu';
    moreBtn.setAttribute('aria-expanded', 'true');
    acts.appendChild(moreMenu);
    if (procBtn)
      addMoreItem('⌁', '查看工作过程', () => void toggleAiProcessInline(procBtn, entry, moreBtn));
    addMoreItem('🔊', speaking ? '停止朗读' : '朗读回答', () => readBtn.click());
  });
  box.appendChild(acts);
  // L5：交付文档卡片只挂到最后一条 AI 回答，避免每轮重复拉产物区。
  // 判断条件与 renderAiChatLog 顺序一致（末尾的 AI 回答），异步填充交给 renderAiDeliverables。
  if (typeof aiArtifactSource === 'function' && entry?._deliver) {
    const dl = document.createElement('div');
    dl.className = 'ai-deliverables';
    dl.dataset.deliverables = '1';
    dl.innerHTML =
      '<div class="ai-deliverables__hd">本任务交付文档</div><div class="ai-deliverables__list">读取中…</div>';
    box.appendChild(dl);
  }
  const followHd = document.createElement('div');
  followHd.className = 'ai-followups-hd';
  followHd.textContent = '接着问';
  box.appendChild(followHd);
  const follow = document.createElement('div');
  follow.className = 'ai-followups';
  // P1：优先用落定时固化的本轮问题，避免多轮里取到早期的「你好」
  for (const q of buildAiFollowUps(entry.question || findAiQuestionBefore(entry), text)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = q + ' ↗';
    b.addEventListener('click', () => {
      if (aiChatRunning) return;
      const input = $('aiChatInput');
      if (!input) return;
      input.value = q;
      void aiChatSendCurrent();
    });
    follow.appendChild(b);
  }
  box.appendChild(follow);
  return box;
}

function drawAiRefWire() {
  const log = $('aiChatLog');
  if (!log || !isAiChatOpen()) return;
  log.querySelector('.ai-ref-wire')?.remove();
  const rows = log.querySelectorAll('.rt-bubble-row:not(.right)');
  const bubble = rows.length ? rows[rows.length - 1].querySelector('.ai-bubble') : null;
  const chips = log.querySelectorAll('.ai-page-ref');
  const chip = chips.length ? chips[chips.length - 1] : null;
  if (!bubble || !chip) return;
  const lr = log.getBoundingClientRect();
  const cr = chip.getBoundingClientRect();
  const br = bubble.getBoundingClientRect();
  const offX = log.scrollLeft - lr.left;
  const offY = log.scrollTop - lr.top;
  const toX = br.left + offX + 8;
  const chipLeft = cr.left + offX;
  const chipRight = cr.right + offX;
  const fromX = Math.abs(toX - chipLeft) < Math.abs(toX - chipRight) ? chipLeft : chipRight;
  const fromY = cr.top + cr.height / 2 + offY;
  const toY = br.top + 12 + offY;
  if (![fromX, fromY, toX, toY].every(Number.isFinite)) return;
  const w = Math.max(log.scrollWidth, toX + 16, fromX + 16);
  const h = Math.max(log.scrollHeight, fromY + 16, toY + 16);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ai-ref-wire');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('class', 'ai-ref-wire__path');
  path.setAttribute('pathLength', '1');
  const dir = toX >= fromX ? 1 : -1;
  const bend = Math.max(24, Math.min(90, Math.abs(toX - fromX) / 2)) * dir;
  path.setAttribute(
    'd',
    `M${fromX.toFixed(1)} ${fromY.toFixed(1)} C${(fromX + bend).toFixed(1)} ${fromY.toFixed(1)} ${(toX - bend).toFixed(1)} ${toY.toFixed(1)} ${toX.toFixed(1)} ${toY.toFixed(1)}`,
  );
  svg.appendChild(path);
  log.appendChild(svg);
}

function syncAiChatButton() {
  const btn = $('btnAiChat');
  if (btn) btn.classList.toggle('ag-on', aiChatRunning || aiChatWork || isAiChatOpen());
}

/** 清掉回答气泡的呼吸光晕标记，避免残留在历史气泡上 */
function clearAiBreathe() {
  document
    .querySelectorAll('.ai-breathe-host')
    .forEach((el) => el.classList.remove('ai-breathe-host'));
}

/** 把真实运行状态映射到工作区动效：idle / thinking / streaming */
function syncAiChatMotionState(force) {
  const main = document.querySelector('.ai-main');
  if (!main) return;
  const next = force || (aiChatRunning ? (aiChatStreamEntry ? 'streaming' : 'thinking') : 'idle');
  const prev = main.dataset.aiState;
  if (prev !== next) main.dataset.aiState = next;
  // 回答结束/停止/切换会话：撤掉呼吸光晕与三点气泡，避免残留在历史气泡上。
  if (next !== 'streaming' && typeof clearAiBreathe === 'function') clearAiBreathe();
  if (next !== 'thinking' && typeof removeAiThinkingEntry === 'function') removeAiThinkingEntry();
  // Q2 完成收束：streaming/talking→idle 时打一次性标记，轨道双环收拢成点 + 暖色余辉淡出。
  if ((prev === 'streaming' || prev === 'thinking') && next === 'idle') {
    main.dataset.aiDone = '';
    const clear = () => {
      delete main.dataset.aiDone;
      main.removeEventListener('animationend', clear);
    };
    main.addEventListener('animationend', clear);
    setTimeout(clear, 900);
  }
}

/**
 * P3 命令面板：工作模式下显示本机已启用的命令应用、确认闸状态与急停/恢复。
 * 数据只来自主进程 cli:apps / cli:state（真实探测结果），不伪造软件、不伪造云端。
 */
async function renderAiCliPanel() {
  const box = $('aiCliPanel');
  if (!box) return;
  if (!aiChatWork) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML =
    '<span class="ai-cli-panel__spin" aria-hidden="true">◌</span>' +
    '<span class="ai-cli-panel__load">正在读取本机命令清单…</span>';
  if (!window.omnibox || typeof omni.cliApps !== 'function') {
    box.innerHTML = '<span class="ai-cli-panel__muted">Web 演示：命令面板仅在桌面端可用</span>';
    return;
  }
  try {
    const [apps, state, sec] = await Promise.all([
      omni.cliApps(),
      typeof omni.cliState === 'function'
        ? omni.cliState()
        : Promise.resolve(null),
      typeof omni.cliSecurityState === 'function'
        ? omni.cliSecurityState()
        : Promise.resolve(null),
    ]);
    if (!aiChatWork || !$('aiCliPanel')) return;
    const installed = Array.isArray(apps?.installed) ? apps.installed : [];
    const appCount = installed.length;
    const pluginList = Array.isArray(apps?.plugins?.installed) ? apps.plugins.installed : [];
    const pluginCount = pluginList.filter((p) => p?.enabled !== false).length;
    const mcpConnected = Array.isArray(apps?.mcp?.connected) ? apps.mcp.connected.length : 0;
    const pending = state?.pending;
    const halted = !!(state && state.halted);
    const names = installed
      .slice(0, 6)
      .map((id) => escapeHtml(String(id)))
      .join(' · ');
    const rolled = !!(sec && sec.rolledBack);
    const restricted = !!(sec && sec.restricted);
    const badge = rolled
      ? '<span class="ai-cli-panel__badge danger">已回滚 · 纯本地</span>'
      : restricted
        ? '<span class="ai-cli-panel__badge warn">写入受限 · ' +
          escapeHtml(String(sec?.capabilityLabel || '')) +
          '</span>'
        : halted
          ? '<span class="ai-cli-panel__badge danger">已急停</span>'
          : pending
            ? '<span class="ai-cli-panel__badge warn">待确认 · ' +
              escapeHtml(String(pending.app || '')) +
              '</span>'
            : '<span class="ai-cli-panel__badge ok">就绪</span>';
    const haltBtn = halted
      ? '<button class="ai-cli-panel__btn" type="button" data-cli-action="resume">恢复执行</button>'
      : '<button class="ai-cli-panel__btn danger" type="button" data-cli-action="halt">急停</button>';
    box.innerHTML =
      '<span class="ai-cli-panel__mark" aria-hidden="true">⌘</span>' +
      '<span class="ai-cli-panel__label">本机命令</span>' +
      badge +
      '<span class="ai-cli-panel__apps">' +
      names +
      '</span>' +
      '<span class="ai-cli-panel__count">' +
      appCount +
      ' 个应用' +
      (pluginCount ? ' · ' + pluginCount + ' 个插件' : '') +
      (mcpConnected ? ' · ' + mcpConnected + ' 个 MCP' : '') +
      '</span>' +
      haltBtn;
  } catch (e) {
    box.innerHTML =
      '<span class="ai-cli-panel__muted">命令清单读取失败：' +
      escapeHtml(String(e?.message || e)) +
      '</span>';
  }
}

/* 右下角扩展面板：插件 / MCP 的手动连接、调用与配置入口。
   清单只来自主进程真实状态；外部工具输出仅作数据展示，不会进入对话上下文。 */
let aiExtTarget = '';
let aiExtLastId = '';
let aiExtResult = '';
let aiExtTab = 'install';
let aiExtMcpDraft = {
  id: '',
  name: '',
  transport: 'stdio',
  command: '',
  args: '',
  url: '',
  trusted: false,
};
let aiExtDocBound = false;

/* 阶段3 长期记忆面板：纯调用 omni.aiChatMemory* 的本地审阅 / 写入 / 删除。
   不碰对话正文，不发网络；写入来源恒为 user（主进程强制）。 */
const AI_MEMORY_KINDS = [
  ['preference', '偏好'],
  ['project', '项目'],
  ['task', '任务'],
];
const AI_MEMORY_TTL = [
  [0, '永久'],
  [30, '30 天'],
  [90, '90 天'],
  [365, '365 天'],
];
let aiMemoryDocBound = false;
let aiMemoryClearArmed = false;
let aiMemoryEditId = null;
let aiMemoryPurgeArmed = false;
let aiMemoryQuery = '';
let aiMemoryNotice = '';
let aiMemoryItemsById = new Map();

function aiMemoryKindLabel(kind) {
  const hit = AI_MEMORY_KINDS.find(([k]) => k === kind);
  return hit ? hit[1] : String(kind || '');
}

function aiMemoryTtlLabel(days) {
  const hit = AI_MEMORY_TTL.find(([d]) => d === Number(days));
  return hit ? hit[1] : '永久';
}

function resetAiMemoryTransient() {
  aiMemoryClearArmed = false;
  aiMemoryEditId = null;
  aiMemoryPurgeArmed = false;
  aiMemoryQuery = '';
  aiMemoryNotice = '';
}

async function renderAiMemoryPanel() {
  const box = $('aiMemoryPanel');
  if (!box || box.hidden) return;
  const empty = (msg) => '<div class="ai-ext-empty">' + escapeHtml(msg) + '</div>';
  if (!window.omnibox || typeof omni.aiChatMemoryList !== 'function') {
    box.innerHTML = empty('Web 演示：长期记忆仅在桌面端可用');
    return;
  }
  box.innerHTML = empty('正在读取本机记忆…');
  try {
    const tasks = [omni.aiChatMemoryList(), omni.aiChatMemoryStats()];
    if (aiMemoryQuery) tasks.push(omni.aiChatMemoryRecall(aiMemoryQuery, undefined, 8));
    const [listRes, stats, recallRes] = await Promise.all(tasks);
    if (!box || box.hidden) return;
    if (!listRes || listRes.ok === false) {
      box.innerHTML = empty((listRes && listRes.error) || '读取记忆失败');
      return;
    }
    const items = Array.isArray(listRes.items) ? listRes.items : [];
    aiMemoryItemsById = new Map(items.map((item) => [String(item.id), item]));
    const total = Number(stats?.total) || items.length;
    const max = Number(stats?.max) || 200;
    const archived = Number(stats?.archived) || 0;
    const editing = aiMemoryEditId ? aiMemoryItemsById.get(aiMemoryEditId) : null;
    const ttlValue = editing ? Number(editing.ttlDays) || 0 : 0;
    const rows = items.length
      ? items
          .map((m) => {
            const hits = Number(m.recallCount) || 0;
            return (
              '<div class="ai-ext-item ai-memory-item">' +
              '<span class="ai-ext-item__name">' +
              '<em>' +
              escapeHtml(aiMemoryKindLabel(m.kind)) +
              '</em> ' +
              escapeHtml(String(m.text || '')) +
              '</span>' +
              '<span class="ai-ext-item__state">' +
              escapeHtml(String(m.updatedAt || '')) +
              ' · ' +
              aiMemoryTtlLabel(m.ttlDays) +
              (hits ? ' · 引用 ' + hits : '') +
              (m.source === 'flush' ? ' · 自动沉淀' : '') +
              '</span>' +
              '<button class="ai-ext-item__btn" type="button" data-mem="edit" data-id="' +
              escapeHtml(String(m.id)) +
              '" title="更正这条记忆">更正</button>' +
              '<button class="ai-ext-item__btn" type="button" data-mem="remove" data-id="' +
              escapeHtml(String(m.id)) +
              '" title="删除这条记忆">删除</button>' +
              '</div>'
            );
          })
          .join('')
      : empty('还没有记忆。添加一条稳定偏好或项目事实，之后的新对话会自动参考。');
    const opts = AI_MEMORY_KINDS.map(
      ([k, label]) =>
        '<option value="' +
        k +
        '"' +
        (editing && editing.kind === k ? ' selected' : '') +
        '>' +
        label +
        '</option>',
    ).join('');
    const ttlOpts = AI_MEMORY_TTL.map(
      ([d, label]) =>
        '<option value="' +
        d +
        '"' +
        (d === ttlValue ? ' selected' : '') +
        '>' +
        label +
        '</option>',
    ).join('');
    let recallHtml = '';
    if (aiMemoryQuery) {
      const rItems =
        recallRes && recallRes.ok && Array.isArray(recallRes.items) ? recallRes.items : [];
      recallHtml =
        '<div class="ai-memory-recall">' +
        '<div class="ai-ext-head"><b>试召回预览</b><span class="ai-ext-badge">' +
        Number(recallRes?.tokens?.length || 0) +
        ' 个词</span></div>' +
        (rItems.length
          ? rItems
              .map(
                (r) =>
                  '<div class="ai-ext-item ai-memory-item">' +
                  '<span class="ai-ext-item__name">' +
                  escapeHtml(String(r.text || '')) +
                  '</span>' +
                  '<span class="ai-ext-item__state">' +
                  Number(r.score || 0) +
                  ' 分</span>' +
                  '</div>',
              )
              .join('')
          : empty('没有可召回的记忆')) +
        '</div>';
    }
    box.innerHTML =
      '<div class="ai-ext-head"><b>长期记忆</b>' +
      '<span class="ai-ext-badge">' +
      total +
      ' / ' +
      max +
      (archived ? ' · 归档 ' + archived : '') +
      '</span>' +
      '<button class="ai-ext-close" type="button" data-mem="close" title="关闭" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="ai-ext-body">' +
      '<div class="ai-ext-form">' +
      '<select id="aiMemoryKind" class="ai-ext-input" aria-label="记忆类别">' +
      opts +
      '</select>' +
      '<input id="aiMemoryText" class="ai-ext-input" type="text" maxlength="500" value="' +
      (editing ? escapeHtml(String(editing.text || '')) : '') +
      '" placeholder="例如：回答用简体中文；项目走 local-first" aria-label="记忆内容">' +
      '<select id="aiMemoryTtl" class="ai-ext-input" aria-label="保存期限">' +
      ttlOpts +
      '</select>' +
      '<button class="ai-ext-item__btn" type="button" data-mem="add" id="aiMemoryAdd">' +
      (editing ? '保存更正' : '记住这条') +
      '</button>' +
      (editing
        ? '<button class="ai-ext-item__btn" type="button" data-mem="cancel-edit">取消更正</button>'
        : '') +
      '<div class="ai-ext-empty" id="aiMemoryMsg" hidden></div>' +
      '</div>' +
      '<div class="ai-ext-form">' +
      '<input id="aiMemoryQuery" class="ai-ext-input" type="text" maxlength="200" value="' +
      escapeHtml(aiMemoryQuery) +
      '" placeholder="试召回：输入问题看会引用哪些记忆" aria-label="试召回查询">' +
      '<button class="ai-ext-item__btn" type="button" data-mem="recall">试召回</button>' +
      '</div>' +
      recallHtml +
      rows +
      (items.length
        ? '<button class="ai-ext-item__btn" type="button" data-mem="clear" id="aiMemoryClear">' +
          (aiMemoryClearArmed ? '确认清空全部？再点一次' : '清空全部记忆') +
          '</button>'
        : '') +
      (archived
        ? '<button class="ai-ext-item__btn" type="button" data-mem="purge">' +
          (aiMemoryPurgeArmed ? '确认清理过期？再点一次' : '清理已过期') +
          '</button>'
        : '') +
      '<div class="ai-ext-form">' +
      '<button class="ai-ext-item__btn" type="button" data-mem="export">导出 JSON</button>' +
      '<button class="ai-ext-item__btn" type="button" data-mem="import">导入 JSON</button>' +
      '<input type="file" id="aiMemoryFile" accept="application/json,.json" hidden>' +
      '</div>' +
      '<div class="ai-ext-empty">仅保存在本机，不会上传。令牌 / Cookie / 大段正文会被拒绝。</div>' +
      '</div>';
    if (aiMemoryNotice) aiMemoryMsg(aiMemoryNotice);
  } catch (e) {
    if (box && !box.hidden) box.innerHTML = empty('读取失败：' + String(e?.message || e));
  }
}

function aiMemoryMsg(text) {
  aiMemoryNotice = String(text || '');
  const el = $('aiMemoryMsg');
  if (!el) return;
  el.hidden = false;
  el.textContent = aiMemoryNotice;
}

function bindAiMemoryOutside() {
  if (aiMemoryDocBound) return;
  aiMemoryDocBound = true;
  const close = () => {
    const box = $('aiMemoryPanel');
    if (!box || box.hidden) return;
    box.hidden = true;
    const t = $('aiMemoryToggle');
    t?.setAttribute('aria-expanded', 'false');
    t?.classList.remove('on');
    resetAiMemoryTransient();
  };
  document.addEventListener('click', (ev) => {
    const box = $('aiMemoryPanel');
    if (!box || box.hidden) return;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const toggle = $('aiMemoryToggle');
    if (path.includes(box) || (toggle && path.includes(toggle))) return;
    if (box.contains(ev.target) || toggle?.contains(ev.target)) return;
    close();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') close();
  });
}

function bindAiMemoryPanel() {
  const box = $('aiMemoryPanel');
  box?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-mem]');
    if (!btn || !window.omnibox) return;
    const act = btn.getAttribute('data-mem');
    try {
      if (act === 'close') {
        $('aiMemoryToggle')?.click();
        return;
      }
      if (act === 'cancel-edit') {
        aiMemoryEditId = null;
        aiMemoryNotice = '';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'edit') {
        const item = aiMemoryItemsById.get(btn.getAttribute('data-id'));
        if (!item) return aiMemoryMsg('这条记忆已不在列表中');
        aiMemoryEditId = String(item.id);
        aiMemoryNotice = '正在更正：' + String(item.text || '').slice(0, 40);
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'add') {
        const text = ($('aiMemoryText')?.value || '').trim();
        const kind = $('aiMemoryKind')?.value || 'preference';
        const ttlDays = Number($('aiMemoryTtl')?.value || 0);
        if (!text) return aiMemoryMsg('先写点内容再记住');
        const wasEdit = !!aiMemoryEditId;
        const r = wasEdit
          ? await omni.aiChatMemorySupersede(aiMemoryEditId, kind, text, ttlDays)
          : await omni.aiChatMemoryAdd(kind, text, ttlDays);
        if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '保存失败');
        aiMemoryEditId = null;
        aiMemoryNotice = wasEdit ? '已保存更正，旧值保留在归档历史' : '已记住';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'remove') {
        const r = await omni.aiChatMemoryRemove(btn.getAttribute('data-id'));
        if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '删除失败');
        aiMemoryNotice = '已删除';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'recall') {
        aiMemoryQuery = ($('aiMemoryQuery')?.value || '').trim();
        if (!aiMemoryQuery) return aiMemoryMsg('先输入一个问题');
        aiMemoryNotice = '';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'clear') {
        if (!aiMemoryClearArmed) {
          aiMemoryClearArmed = true;
          void renderAiMemoryPanel();
          return;
        }
        const r = await omni.aiChatMemoryClear();
        if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '清空失败');
        aiMemoryNotice = '已清空全部记忆';
        resetAiMemoryTransient();
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'purge') {
        if (!aiMemoryPurgeArmed) {
          aiMemoryPurgeArmed = true;
          void renderAiMemoryPanel();
          return;
        }
        const r = await omni.aiChatMemoryPurgeExpired();
        if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '清理失败');
        aiMemoryPurgeArmed = false;
        aiMemoryNotice = '已清理 ' + Number(r.removed || 0) + ' 条过期记忆';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'export') {
        const r = await omni.aiChatMemoryExport();
        if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '导出失败');
        const blob = new Blob([JSON.stringify(r.payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'omnibox-memories-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        aiMemoryNotice = '已导出 JSON';
        void renderAiMemoryPanel();
        return;
      }
      if (act === 'import') {
        $('aiMemoryFile')?.click();
      }
    } catch (e) {
      aiMemoryMsg(String(e?.message || e));
    }
  });
  box?.addEventListener('change', async (ev) => {
    if (ev.target?.id !== 'aiMemoryFile') return;
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      const r = await omni.aiChatMemoryImport(payload);
      ev.target.value = '';
      if (!r || r.ok === false) return aiMemoryMsg((r && r.error) || '导入失败');
      aiMemoryNotice =
        '已导入 ' + Number(r.added || 0) + ' 条，跳过 ' + Number(r.skipped || 0) + ' 条';
      void renderAiMemoryPanel();
    } catch (e) {
      ev.target.value = '';
      aiMemoryMsg('导入失败：' + String(e?.message || e));
    }
  });
}

/* 阶段4 本地定时任务折叠区：纯调用 omni.automation* 的本地审阅 / 添加 / 启停 / 立即运行 / 删除。
   命令候选只作填写提示，最终一律由主进程技能绑定表校验；面板不拼原始命令、不碰确认闸。 */
const AI_AUTOMATION_COMMANDS = [
  ['sys-check:system', '系统信息（只读）', false, false],
  ['sys-check:version', 'PowerShell 版本（只读）', false, false],
  ['sys-check:files', '目录文件名（只读）', true, false],
  ['doc-tools:pdf', '转 PDF（写，需确认）', true, true],
  ['doc-tools:docx', '转 Word（写，需确认）', true, true],
];
const AI_AUTOMATION_STATUS = {
  never: '未运行',
  done: '已完成',
  pending: '待确认',
  failed: '失败',
  missed: '漏跑跳过',
};
let aiAutoDocBound = false;
let aiAutoRemoveArmed = '';
let aiAutoMsgText = '';
let aiAutoScheduleKind = 'every';
let aiAutoDraft = {
  name: '',
  command: 'sys-check:system',
  ref: '',
  everyMin: '60',
  at: '',
  cron: '0 9 * * 1-5',
  tz: 'Asia/Shanghai',
  missed: 'skip',
};

function aiAutoCommandInfo(id) {
  const hit = AI_AUTOMATION_COMMANDS.find(([value]) => value === id);
  if (!hit) return { label: String(id || ''), ref: false, mutating: false };
  return { label: hit[1], ref: hit[2], mutating: hit[3] };
}

function aiAutoScheduleLabel(job) {
  const s = job?.schedule || {};
  if (s.kind === 'once') {
    const t = Number(s.at);
    return Number.isFinite(t)
      ? '一次性 · ' + new Date(t).toLocaleString('zh-CN', { hour12: false })
      : '一次性';
  }
  if (s.kind === 'cron') {
    return (
      'Cron · ' +
      String(s.expr || '') +
      ' · ' +
      String(s.tz || 'Asia/Shanghai') +
      (s.missedPolicy === 'run' ? ' · 漏跑补一次' : '')
    );
  }
  const min = Math.round(Number(s.everyMs || 0) / 60000);
  return min > 0 ? '每 ' + min + ' 分钟' : '周期任务';
}

function aiAutoErr(r, fallback) {
  return String(r?.error || r?.msg || fallback);
}

function readAiAutoDraft() {
  const name = $('aiAutoName'),
    command = $('aiAutoCommand'),
    ref = $('aiAutoRef'),
    every = $('aiAutoEvery'),
    at = $('aiAutoAt'),
    cron = $('aiAutoCron'),
    tz = $('aiAutoTz'),
    missed = $('aiAutoMissed'),
    kind = $('aiAutoKind');
  if (name) aiAutoDraft.name = name.value;
  if (command) aiAutoDraft.command = command.value;
  if (ref) aiAutoDraft.ref = ref.value;
  if (every) aiAutoDraft.everyMin = every.value;
  if (at) aiAutoDraft.at = at.value;
  if (cron) aiAutoDraft.cron = cron.value;
  if (tz) aiAutoDraft.tz = tz.value;
  if (missed) aiAutoDraft.missed = missed.value;
  if (kind) aiAutoScheduleKind = kind.value || 'every';
}

function aiAutoMsg(text) {
  aiAutoMsgText = text;
  void renderAiAutomationPanel();
}

/** P0-B：产物页的归属与来源只从元信息判断，不用标题/标签猜文件路径 */
function aiArtifactSource(it) {
  const versions = Array.isArray(it?.versions) ? it.versions : [];
  const latest = versions[versions.length - 1] || {};
  return String(latest.source || it?.sourceLabel || it?.source || '');
}
function aiArtifactVersionCount(it) {
  return Math.max(1, Number(it?.versions?.length) || Number(it?.versionCount) || 1);
}
/** L5：给最后一条已落定的 AI 回答打稳定标记，交付卡片只挂这一条 */
function syncLastAiMark() {
  let last = null;
  for (const e of aiChatLog) {
    if (!e || e === aiChatStreamEntry || e.kind !== 'ai' || !String(e.text || '').trim()) continue;
    last = e;
  }
  for (const e of aiChatLog) if (e) delete e._deliver;
  if (last) last._deliver = true;
  return last;
}
/** L5：异步把本任务产物填进回答下方的交付卡片；无产物时隐藏整块。 */
async function renderAiDeliverables() {
  const host = document.querySelector('.ai-deliverables[data-deliverables="1"]');
  if (!host) return;
  const listEl = host.querySelector('.ai-deliverables__list');
  if (!listEl) return;
  const api = omni?.aiChatArtifactList;
  if (typeof api !== 'function') {
    host.hidden = true;
    return;
  }
  try {
    const r = await api(aiChatActiveId);
    const items = Array.isArray(r?.items) ? r.items.filter((x) => x && x.id) : [];
    if (!items.length) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    listEl.textContent = '';
    for (const it of items) {
      const card = document.createElement('span');
      card.className = 'ai-deliverable';
      const name = document.createElement('span');
      name.className = 'ai-deliverable__name';
      name.textContent = String(it.title || it.fileName || it.id);
      name.title = name.textContent;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'ai-deliverable__act';
      open.textContent = '打开';
      open.title = '打开原文件';
      open.addEventListener('click', (e) => {
        e.stopPropagation();
        void openArtifactFile(String(it.id));
      });
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'ai-deliverable__act';
      prev.textContent = '预览';
      prev.title = '在结果区预览';
      prev.addEventListener('click', (e) => {
        e.stopPropagation();
        void revealExportedDocument(String(it.id));
      });
      card.append(name, open, prev);
      listEl.appendChild(card);
    }
  } catch (_) {
    host.hidden = true;
  }
}
/** P3-A2：二进制产物只有文本摘要，动作走主进程文件登记 */
function aiBinaryArtifact(it) {
  const src = aiArtifactSource(it);
  // P3-A2 原有：doc_save 的 xlsx/pptx；W3 扩展：doc_export 导出的全部格式都
  // 已在主进程 attachBinaryFile 登记本体，应提供「打开」按钮把文件直接给用户。
  // doc_save 的 md/docx/pdf 产物 source 为裸 "doc_save"（docArtifactProjection 只给
  // xlsx/pptx 加后缀），它们都在主进程 attachBinaryFile 登记了原文件，应一样提供「打开」。
  return (
    src === 'doc_save' ||
    /^doc_save:(xlsx|pptx)$/.test(src) ||
    /^doc_export:(md|docx|pdf|xlsx|pptx)$/.test(src)
  );
}

async function renderAiArtifactPanel() {
  const box = $('aiArtifactPanel');
  if (!box) return;
  box.textContent = '读取本任务产物…';
  const api = omni?.aiChatArtifactList;
  if (typeof api !== 'function') {
    box.textContent = '当前环境不支持产物区（Web 演示）。';
    return;
  }
  try {
    const r = await api(aiChatActiveId);
    if (!r || r.ok === false) {
      box.textContent = '产物区暂不可用：' + String(r?.code || r?.error || '未知错误');
      return;
    }
    aiArtifactItems = Array.isArray(r.items) ? r.items : [];
    const shown =
      aiArtifactTab === 'changes'
        ? aiArtifactItems.filter(
            (it) =>
              aiArtifactSource(it).includes('apply_patch') ||
              String(it.title || '').startsWith('补丁：'),
          )
        : aiArtifactItems;
    box.textContent = '';
    const head = document.createElement('div');
    head.className = 'ai-ext-head';
    head.innerHTML =
      '<b>产物与变更</b><span class="ai-ext-badge">' +
      shown.length +
      '</span>' +
      '<span class="ai-foot-grow"></span>' +
      '<small>仅本任务 · 不跨对话</small>' +
      '<button type="button" class="ai-artifact-float-close" data-ai-artifact-float-close title="关闭产物与变更" aria-label="关闭产物与变更">×</button>';
    box.appendChild(head);
    // L8：面板是动态渲染的，顶层 wire 时节点尚未存在——在此（每次 render 后）补绑，函数内幂等
    if (typeof aiArtifactWireFloat === 'function') aiArtifactWireFloat();
    if (typeof aiArtifactFloatApply === 'function') aiArtifactFloatApply();
    const tabs = document.createElement('div');
    tabs.className = 'ai-artifact__tabs';
    for (const [key, label] of [
      ['artifacts', '产物'],
      ['changes', '变更'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-artifact__tab' + (aiArtifactTab === key ? ' on' : '');
      b.dataset.artifactTab = key;
      b.textContent = label;
      tabs.appendChild(b);
    }
    const ink = document.createElement('i');
    ink.className = 'ai-seg-ink';
    ink.setAttribute('aria-hidden', 'true');
    tabs.appendChild(ink);
    box.appendChild(tabs);
    const list = document.createElement('div');
    list.className = 'ai-artifact__list';
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'ai-ext-empty';
      empty.textContent =
        aiArtifactTab === 'changes' ? '本任务还没有补丁变更。' : '本任务还没有产物。';
      list.appendChild(empty);
    }
    for (const it of shown) {
      const row = document.createElement('div');
      row.className = 'ai-artifact__row';
      row.dataset.id = String(it.id || '');
      const name = document.createElement('span');
      name.className = 'ai-artifact__title';
      name.textContent = String(it.title || '未命名产物');
      const meta = document.createElement('small');
      meta.textContent =
        String(it.kind || 'report') +
        ' · ' +
        String(it.status || 'pending') +
        ' · v' +
        aiArtifactVersionCount(it) +
        ' · ' +
        aiArtifactSource(it).slice(0, 24);
      row.append(name, meta);
      const actions = document.createElement('div');
      actions.className = 'ai-artifact__actions';
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.dataset.artifactPreview = String(it.id || '');
      preview.textContent = '预览';
      const binary = aiBinaryArtifact(it);
      const save = document.createElement('button');
      save.type = 'button';
      if (binary) {
        save.dataset.artifactSaveFile = String(it.id || '');
        save.textContent = '另存文件';
      } else {
        save.dataset.artifactExport = String(it.id || '');
        save.textContent = '另存为';
      }
      actions.append(preview, save);
      if (binary) {
        const open = document.createElement('button');
        open.type = 'button';
        open.dataset.artifactOpen = String(it.id || '');
        open.textContent = '打开';
        const folder = document.createElement('button');
        folder.type = 'button';
        folder.dataset.artifactOpenFolder = String(it.id || '');
        folder.textContent = '打开文件夹';
        actions.append(open, folder);
      }
      if (aiArtifactTab === 'changes') {
        for (const [action, label] of [
          ['accept', '接受'],
          ['reject', '拒绝'],
        ]) {
          const b = document.createElement('button');
          b.type = 'button';
          b.dataset.artifactReview = action;
          b.dataset.id = String(it.id || '');
          b.textContent = label;
          actions.appendChild(b);
        }
        const rollback = document.createElement('button');
        rollback.type = 'button';
        rollback.dataset.artifactRollback = '1';
        rollback.textContent = '去回退';
        actions.appendChild(rollback);
      }
      row.appendChild(actions);
      list.appendChild(row);
    }
    box.appendChild(list);
    const preview = document.createElement('div');
    preview.className = 'ai-artifact__preview';
    preview.id = 'aiArtifactPreview';
    preview.hidden = true;
    box.appendChild(preview);
    const foot = document.createElement('div');
    foot.className = 'ai-artifact__foot';
    foot.textContent = '接受 / 拒绝只改产物验收状态；文件回退请走对话里的「回退」入口。';
    box.appendChild(foot);
    // P5：DOM 刚重建，墨条即时定位（不播位移动画），列表播一次淡入
    syncAiSegInk(tabs, true);
    replayAiPaneFade(list);
    // P7：面板每次重建都把文件视图挂回来，状态存在 aiFileView 里不随 DOM 丢失
    mountAiFileView(box);
  } catch (e) {
    box.textContent = '产物读取失败：' + (e?.message || e);
  }
}

/* ---- L7：产物预览浮层（可拖拽 / 缩放 / 记忆位置尺寸） -------------------
   独立于 #modalRoot：后者被权限提示 / 通用弹窗 / 保险库共用，会被互相清空。
   浮层只负责「壳」：搬运结果区已有的 #aiArtifactPreview 节点进 body，渲染仍复用 L6。
   位置尺寸以 CSS 像素（= DIP）存 localStorage，打开时钳制进当前视口，避免拔屏后跑飞。 */
const AI_PREVIEW_FRAME_KEY = 'mini-browser.ai-preview-frame.v1';
const AI_PREVIEW_MIN_W = 360;
const AI_PREVIEW_MIN_H = 260;

function aiPreviewViewport() {
  return { vw: window.innerWidth || 1280, vh: window.innerHeight || 800 };
}
/** 默认帧：居中，最大 1120×780，四周留 40px */
function aiPreviewDefaultFrame() {
  const { vw, vh } = aiPreviewViewport();
  const w = Math.max(AI_PREVIEW_MIN_W, Math.min(1120, vw - 80));
  const h = Math.max(AI_PREVIEW_MIN_H, Math.min(780, vh - 80));
  return { x: Math.round((vw - w) / 2), y: Math.round((vh - h) / 2), w, h };
}
/** 钳制：整窗必须完整落在视口内（WorkBuddy 口径），且不小于最小尺寸 */
function aiPreviewClampFrame(f) {
  const { vw, vh } = aiPreviewViewport();
  const w = Math.max(AI_PREVIEW_MIN_W, Math.min(Math.round(f.w || 0), vw - 16));
  const h = Math.max(AI_PREVIEW_MIN_H, Math.min(Math.round(f.h || 0), vh - 16));
  const x = Math.max(0, Math.min(Math.round(f.x || 0), vw - w));
  const y = Math.max(0, Math.min(Math.round(f.y || 0), vh - h));
  return { x, y, w, h };
}
function aiPreviewLoadFrame() {
  try {
    const f = JSON.parse(localStorage.getItem(AI_PREVIEW_FRAME_KEY) || 'null');
    if (f && ['x', 'y', 'w', 'h'].every((k) => typeof f[k] === 'number' && isFinite(f[k])))
      return aiPreviewClampFrame(f);
  } catch (_) {
    /* 坏配置降级为默认 */
  }
  return aiPreviewDefaultFrame();
}
function aiPreviewSaveFrame(f) {
  try {
    localStorage.setItem(AI_PREVIEW_FRAME_KEY, JSON.stringify(f));
  } catch (_) {}
}
let aiPreviewFrame = null;
let aiPreviewReturnHost = null; // 预览节点被搬走前的父节点，关闭时归位

function aiPreviewApplyFrame() {
  const win = $('aiPreviewWin');
  if (!win || !aiPreviewFrame) return;
  const f = aiPreviewFrame;
  win.style.left = f.x + 'px';
  win.style.top = f.y + 'px';
  win.style.width = f.w + 'px';
  win.style.height = f.h + 'px';
}
function aiPreviewSetTitle(text) {
  const t = $('aiPreviewTitle');
  if (t) t.textContent = String(text || '产物预览');
}
/** 打开浮层并把结果区的预览节点搬进来；重复打开只搬运一次 */
function openAiPreviewFloat() {
  const root = $('aiPreviewRoot');
  const body = $('aiPreviewBody');
  const pane = $('aiArtifactPreview');
  if (!root || !body || !pane) return false;
  if (pane.parentElement !== body) {
    aiPreviewReturnHost = pane.parentElement;
    body.appendChild(pane); // move，渲染逻辑与事件监听随节点一起带走
  }
  pane.hidden = false;
  aiPreviewFrame = aiPreviewLoadFrame();
  aiPreviewApplyFrame();
  root.hidden = false;
  if (typeof applyContentViewLayout === 'function') applyContentViewLayout();
  return true;
}
/** 关闭浮层：节点归位到结果区，L6 探针与结果区仍可访问 */
function closeAiPreviewFloat() {
  const root = $('aiPreviewRoot');
  if (!root || root.hidden) return;
  const pane = $('aiArtifactPreview');
  const body = $('aiPreviewBody');
  if (pane && body && pane.parentElement === body) {
    const host = aiPreviewReturnHost;
    if (host && host.isConnected) host.appendChild(pane);
    else {
      const panel = $('aiArtifactPanel');
      if (panel) panel.appendChild(pane);
    }
    pane.hidden = true;
  }
  aiPreviewReturnHost = null;
  root.hidden = true;
  if (typeof applyContentViewLayout === 'function') applyContentViewLayout();
}
function aiPreviewResetFrame() {
  aiPreviewFrame = aiPreviewDefaultFrame();
  aiPreviewSaveFrame(aiPreviewFrame);
  aiPreviewApplyFrame();
}
/** 标题栏拖拽 + 右下角缩放：pointer 事件统一处理，move 只改样式、up 才落盘 */
function aiPreviewWireDragResize() {
  const bar = $('aiPreviewBar');
  const handle = $('aiPreviewResize');
  const win = $('aiPreviewWin');
  const root = $('aiPreviewRoot');
  if (!bar || !handle || !win || !root) return;

  const start = (ev, kind) => {
    if (kind === 'move' && ev.target.closest('button')) return;
    if (!aiPreviewFrame) aiPreviewFrame = aiPreviewLoadFrame();
    ev.preventDefault();
    const origin = { ...aiPreviewFrame };
    const px = ev.clientX;
    const py = ev.clientY;
    try {
      (kind === 'move' ? bar : handle).setPointerCapture(ev.pointerId);
    } catch (_) {}
    const onMove = (e) => {
      const dx = e.clientX - px;
      const dy = e.clientY - py;
      aiPreviewFrame =
        kind === 'move'
          ? aiPreviewClampFrame({ ...origin, x: origin.x + dx, y: origin.y + dy })
          : aiPreviewClampFrame({ ...origin, w: origin.w + dx, h: origin.h + dy });
      aiPreviewApplyFrame();
    };
    const onUp = () => {
      off();
      aiPreviewSaveFrame(aiPreviewFrame); // 仅松手落盘，拖动中不写 localStorage
    };
    const off = () => {
      bar.removeEventListener('pointermove', onMove);
      bar.removeEventListener('pointerup', onUp);
      bar.removeEventListener('pointercancel', onUp);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    const target = kind === 'move' ? bar : handle;
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };
  bar.addEventListener('pointerdown', (e) => start(e, 'move'));
  handle.addEventListener('pointerdown', (e) => start(e, 'resize'));
  bar.addEventListener('dblclick', (e) => {
    if (!e.target.closest('button')) aiPreviewResetFrame();
  });

  $('aiPreviewClose')?.addEventListener('click', closeAiPreviewFloat);
  $('aiPreviewReset')?.addEventListener('click', aiPreviewResetFrame);
  root.addEventListener('click', (e) => {
    if (e.target === root) closeAiPreviewFloat();
  });
}
aiPreviewWireDragResize();

/* ==================== L8 · 浮层态「产物与变更」面板可拖动 / 头部关闭 ====================
   复用 L7 的钳制 + 松手落盘口径。仅作用于浮层态（data-dock!=='on'）；
   停靠三列态是布局列（有自己的 × 关闭），不参与拖动与位置记忆。 */
const AI_ARTIFACT_FLOAT_KEY = 'mini-browser.ai-artifact-float.v1';
let aiArtifactDragFrame = null; // 拖动中的帧，仅 pointerup 落盘

function aiArtifactFloatDocked() {
  return $('aiResultDock')?.dataset.dock === 'on';
}
/** 浮层态面板相对 .ai-shell 的默认右下角位置（用 right/bottom 交给 CSS，返回 null 表示不覆盖 inline） */
function aiArtifactFloatViewport() {
  const shell = document.querySelector('.ai-shell');
  return shell ? { w: shell.clientWidth || 0, h: shell.clientHeight || 0 } : { w: 0, h: 0 };
}
function aiArtifactFloatClamp(f) {
  const { w: vw, h: vh } = aiArtifactFloatViewport();
  const panel = $('aiArtifactPanel');
  const pw = (panel && panel.offsetWidth) || 440;
  const ph = (panel && panel.offsetHeight) || 200;
  const right = Math.max(8, vw - pw - 8);
  const bottom = Math.max(8, vh - ph - 8);
  return {
    left: Math.max(8, Math.min(Math.round(f.left || 0), right)),
    top: Math.max(8, Math.min(Math.round(f.top || 0), bottom)),
  };
}
function aiArtifactFloatDefault() {
  const { w: vw, h: vh } = aiArtifactFloatViewport();
  const panel = $('aiArtifactPanel');
  const pw = (panel && panel.offsetWidth) || 440;
  const ph = (panel && panel.offsetHeight) || 200;
  const inputbar = document.querySelector('.ai-inputbar');
  const barH = (inputbar && inputbar.offsetHeight) || 120;
  return {
    left: Math.max(8, vw - pw - 12),
    top: Math.max(8, vh - ph - barH - 16),
  };
}
function aiArtifactFloatLoad() {
  try {
    const f = JSON.parse(localStorage.getItem(AI_ARTIFACT_FLOAT_KEY) || 'null');
    if (f && ['left', 'top'].every((k) => typeof f[k] === 'number' && isFinite(f[k])))
      return aiArtifactFloatClamp(f);
  } catch (_) {}
  return null;
}
function aiArtifactFloatSave(f) {
  try {
    if (f) localStorage.setItem(AI_ARTIFACT_FLOAT_KEY, JSON.stringify(f));
    else localStorage.removeItem(AI_ARTIFACT_FLOAT_KEY);
  } catch (_) {}
}
/** 应用记忆帧：浮层态下把面板从 CSS 的 right/bottom 锚定改为 inline left/top；停靠态跳过 */
function aiArtifactFloatApply() {
  const panel = $('aiArtifactPanel');
  if (!panel || aiArtifactFloatDocked()) return;
  const f = aiArtifactFloatLoad();
  if (!f) {
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
    return;
  }
  panel.style.right = 'auto';
  panel.style.bottom = 'auto';
  panel.style.left = f.left + 'px';
  panel.style.top = f.top + 'px';
}
/** 头部双击复位：清记忆并回到右下角默认锚定 */
function aiArtifactFloatReset() {
  aiArtifactFloatSave(null);
  const panel = $('aiArtifactPanel');
  if (!panel) return;
  panel.style.left = '';
  panel.style.top = '';
  panel.style.right = '';
  panel.style.bottom = '';
}
/** 浮层态关闭：与 ▤ 按钮 / 结果区 × 共用同一收起动作 */
function closeAiArtifactFloat() {
  const panel = $('aiArtifactPanel');
  if (panel) panel.hidden = true;
  const proc = $('aiProcessPanel');
  if (proc) proc.hidden = true;
  const toggle = $('aiArtifactToggle');
  toggle?.setAttribute('aria-expanded', 'false');
  toggle?.classList.remove('on');
}
/** 事件委托绑在静态容器（面板内容每次 render 重建，头部不能一次性绑） */
let aiArtifactFloatWired = false;
function aiArtifactWireFloat() {
  if (aiArtifactFloatWired) return;
  const panel = $('aiArtifactPanel');
  if (!panel) return;
  aiArtifactFloatWired = true;
  panel.addEventListener('pointerdown', (e) => {
    if (aiArtifactFloatDocked() || panel.hidden) return;
    if (
      e.target.closest(
        'button, a, input, [data-artifact-tab], [data-file-action], [data-artifact-action]',
      )
    )
      return;
    const head = e.target.closest('.ai-ext-head');
    if (!head || head.parentElement !== panel) return;
    e.preventDefault();
    // 起点用面板当前实际位置（浮层态 absolute 相对 .ai-shell），避免拖动第一帧跳位
    const base =
      typeof panel.offsetLeft === 'number' && panel.offsetLeft !== 0
        ? { left: panel.offsetLeft, top: panel.offsetTop }
        : aiArtifactFloatLoad() || aiArtifactFloatDefault();
    const px = e.clientX;
    const py = e.clientY;
    const origin = { ...base };
    try {
      panel.setPointerCapture(e.pointerId);
    } catch (_) {}
    const onMove = (ev) => {
      const next = aiArtifactFloatClamp({
        left: origin.left + ev.clientX - px,
        top: origin.top + ev.clientY - py,
      });
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = next.left + 'px';
      panel.style.top = next.top + 'px';
      aiArtifactDragFrame = next;
    };
    const onUp = () => {
      panel.removeEventListener('pointermove', onMove);
      panel.removeEventListener('pointerup', onUp);
      panel.removeEventListener('pointercancel', onUp);
      if (aiArtifactDragFrame) {
        aiArtifactFloatSave(aiArtifactDragFrame);
        aiArtifactDragFrame = null;
      }
    };
    panel.addEventListener('pointermove', onMove);
    panel.addEventListener('pointerup', onUp);
    panel.addEventListener('pointercancel', onUp);
  });
  panel.addEventListener('dblclick', (e) => {
    if (aiArtifactFloatDocked() || panel.hidden) return;
    if (e.target.closest('button')) return;
    const head = e.target.closest('.ai-ext-head');
    if (!head || head.parentElement !== panel) return;
    aiArtifactFloatReset();
  });
  panel.addEventListener('click', (e) => {
    if (e.target.closest('[data-ai-artifact-float-close]')) {
      if (aiArtifactFloatDocked()) return; // 停靠态不响应（布局列有自己的 ×）
      e.stopPropagation();
      closeAiArtifactFloat();
    }
  });
}
aiArtifactWireFloat();

/** 富预览视图状态：每个产物记住当前是富文本还是原文 */
const aiRichPreviewMode = Object.create(null); // id -> 'rich' | 'raw'

async function previewAiArtifact(id) {
  const opened = openAiPreviewFloat();
  const box = $('aiArtifactPreview');
  if (!box) return;
  if (!opened) box.hidden = false; // 浮层容器缺失时退回旧的内嵌行为
  box.classList.add('ai-rich');
  box.textContent = '读取预览…';
  try {
    // 富预览：主进程已对全文做白名单渲染，limit 传大值让 content 也尽量全；
    // html/full 字段由 artifacts.preview 直接给出，不再受 4000 字截断。
    const r = await omni.aiChatArtifactPreview(aiChatActiveId, id, 200000);
    if (!r || r.ok === false) {
      box.textContent = '预览不可用：' + String(r?.code || r?.error || '未知错误');
      return;
    }
    const item = aiArtifactItems.find((x) => String(x.id) === String(id));
    const hasFile = aiBinaryArtifact(item); // 有原文件登记 → 给「打开原文件」
    const src = typeof aiArtifactSource === 'function' ? aiArtifactSource(item) : '';
    const plainOnly = /^doc_(save|export):(xlsx|pptx)$/.test(src); // 只有摘要、无富文本正文
    const mode = aiRichPreviewMode[String(id)] === 'raw' ? 'raw' : 'rich';
    const hasHtml = !!r.html && !plainOnly;
    const fullText = String(r.full ?? r.content ?? '');

    box.textContent = '';
    // 头部：标题 + 模式切换 + 打开原文件入口
    const head = document.createElement('div');
    head.className = 'ai-rich__head';
    const title = document.createElement('b');
    const docTitle = String(r.title || item?.title || '产物预览');
    title.textContent = docTitle;
    aiPreviewSetTitle(docTitle);
    head.appendChild(title);
    const grow = document.createElement('span');
    grow.className = 'ai-foot-grow';
    head.appendChild(grow);
    if (hasHtml) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = mode === 'rich' ? '原文' : '富文本';
      toggle.title = mode === 'rich' ? '查看原始 Markdown' : '查看富文本排版';
      toggle.addEventListener('click', () => {
        aiRichPreviewMode[String(id)] = mode === 'rich' ? 'raw' : 'rich';
        void previewAiArtifact(id);
      });
      head.appendChild(toggle);
    }
    if (hasFile) {
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = '打开原文件';
      open.addEventListener('click', () => {
        void openArtifactFile(String(id));
      });
      head.appendChild(open);
    }
    box.appendChild(head);

    const body = document.createElement('div');
    body.className = 'ai-rich__body';
    if (plainOnly) {
      const tip = document.createElement('div');
      tip.className = 'ai-rich__tip';
      tip.textContent = '二进制产物 · 以下为文本摘要，请点「打开原文件」查看完整文档。';
      body.appendChild(tip);
      const pre = document.createElement('pre');
      pre.className = 'ai-rich__raw';
      pre.textContent = String(r.content || '') + (r.truncated ? '\n\n…（摘要已截断）' : '');
      body.appendChild(pre);
    } else if (hasHtml && mode === 'rich') {
      // html 由主进程 renderRichHtml 先 escape 后仅生成白名单标签，无 script / 事件属性；
      // CSP 禁 inline script，双重保障。
      const rich = document.createElement('div');
      rich.className = 'ai-rich__doc';
      rich.innerHTML = String(r.html);
      body.appendChild(rich);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'ai-rich__raw';
      pre.textContent =
        fullText + (r.truncated ? '\n\n…（已截断，请用「另存为」查看完整内容）' : '');
      body.appendChild(pre);
    }
    box.appendChild(body);
    if (item && typeof syncAiSegInk === 'function')
      syncAiSegInk($('aiArtifactPanel')?.querySelector('.ai-artifact__tabs'), true);
  } catch (e) {
    box.textContent = '预览失败：' + (e?.message || e);
  }
}

/* ---- P7：结果区文件预览 / 可编辑 ---------------------------------------
   产物走原预览（内部记录无原文件路径）；已 @ 选中的本地文件走全文本通道，
   编辑后写回原文件由主进程校验白名单、冲突、备份与原子替换。 */
function aiFileNameOf(path) {
  return (
    String(path || '')
      .split(/[\\/]/)
      .pop() || String(path || '')
  );
}

function mountAiFileView(box) {
  if (!box || box.querySelector('#aiFileView')) return;
  const host = document.createElement('div');
  host.className = 'ai-file-view ai-pane-fade';
  host.id = 'aiFileView';
  host.hidden = true;
  host.innerHTML =
    '<div class="ai-file-view__head">' +
    '<span class="ai-file-view__name"></span><small class="ai-file-view__meta"></small>' +
    '<span class="ai-foot-grow"></span>' +
    '<button type="button" data-file-action="edit">编辑</button>' +
    '<button type="button" data-file-action="cancel" hidden>取消编辑</button>' +
    '<button type="button" data-file-action="save" hidden>保存回原文件</button>' +
    '<button type="button" data-file-action="close">关闭</button>' +
    '</div>' +
    '<div class="ai-file-view__body">' +
    '<pre class="ai-file-view__read"></pre>' +
    '<textarea class="ai-file-view__edit" id="aiFileEdit" spellcheck="false" aria-label="编辑本地文件内容" hidden></textarea>' +
    '</div>' +
    '<div class="ai-file-view__foot"></div>';
  box.appendChild(host);
  host.querySelector('#aiFileEdit')?.addEventListener('input', (e) => {
    if (!aiFileView) return;
    aiFileView.draft = e.target.value;
    aiFileView.dirty = aiFileView.draft !== aiFileView.text;
    const meta = host.querySelector('.ai-file-view__meta');
    if (meta) meta.textContent = aiFileView.dirty ? '未保存改动' : '可编辑 · 写回前自动备份';
  });
  renderAiFileView();
}

function renderAiFileView() {
  const host = $('aiFileView');
  if (!host) return;
  const st = aiFileView;
  host.hidden = !st;
  if (!st) return;
  const nameEl = host.querySelector('.ai-file-view__name');
  const metaEl = host.querySelector('.ai-file-view__meta');
  const read = host.querySelector('.ai-file-view__read');
  const edit = host.querySelector('#aiFileEdit');
  const btn = (action) => host.querySelector('[data-file-action="' + action + '"]');
  nameEl.textContent = st.name || aiFileNameOf(st.path);
  nameEl.title = st.path;
  metaEl.textContent = st.busy
    ? '读取中…'
    : st.error
      ? '预览不可用'
      : st.dirty
        ? '未保存改动'
        : '可编辑 · 写回前自动备份';
  read.hidden = !!st.editing || !!st.error;
  read.textContent = st.error || st.text || '';
  edit.hidden = !st.editing || !!st.error;
  if (st.editing && edit && edit.value !== (st.draft || '')) edit.value = st.draft || '';
  btn('edit').hidden = !!st.editing || !!st.busy || !!st.error;
  btn('cancel').hidden = !st.editing;
  btn('save').hidden = !st.editing || !!st.busy;
  btn('close').disabled = !!st.busy;
  host.querySelector('.ai-file-view__foot').textContent = st.error ? st.error : st.path;
}

/** 确保结果区可见：停靠态直接复用；浮层态走原产物按钮打开，不改用户的 dock 偏好 */
function ensureAiFilePanel() {
  const panel = $('aiArtifactPanel');
  if (!panel) return false;
  if (panel.hidden) $('aiArtifactToggle')?.click();
  return true;
}

async function openAiFileView(path) {
  const ref = aiChatRefs.find((x) => x.path === path);
  if (!ref) return;
  if (ref.kind !== 'file') {
    toast('文件夹暂不支持整夹编辑，请选择单个文件');
    return;
  }
  if (typeof omni?.aiChatLocalReadFull !== 'function') {
    toast('当前环境不支持本地文件编辑');
    return;
  }
  if (!ensureAiFilePanel()) return;
  aiFileView = {
    path,
    name: ref.name || aiFileNameOf(path),
    text: '',
    draft: '',
    digest: '',
    editing: false,
    dirty: false,
    busy: true,
    error: '',
  };
  void renderAiArtifactPanel();
  try {
    const r = await omni.aiChatLocalReadFull(path);
    if (aiFileView?.path !== path) return;
    if (!r || r.ok === false) aiFileView.error = String(r?.error || r?.code || '读取失败');
    else {
      aiFileView.text = String(r.text || '');
      aiFileView.draft = aiFileView.text;
      aiFileView.digest = String(r.digest || '');
    }
  } catch (e) {
    if (aiFileView?.path === path) aiFileView.error = String(e?.message || e);
  }
  if (aiFileView?.path === path) {
    aiFileView.busy = false;
    renderAiFileView();
  }
}

async function saveAiFileView() {
  const st = aiFileView;
  const api = omni?.aiChatLocalWrite;
  if (!st || !st.editing || st.busy) return;
  if (typeof api !== 'function') {
    toast('当前环境不支持写回原文件');
    return;
  }
  const content = st.draft || '';
  if (
    !window.confirm(
      '写回原文件「' + (st.name || aiFileNameOf(st.path)) + '」？\n写前会自动备份，原路径不变。',
    )
  )
    return;
  st.busy = true;
  renderAiFileView();
  try {
    let r = await api({ path: st.path, content, expectDigest: st.digest });
    if (r?.ok === false && r.code === 'SENSITIVE') {
      if (!window.confirm(String(r.error || '内容含疑似密钥，确认仍要写回？'))) return;
      r = await api({ path: st.path, content, expectDigest: st.digest, allowSensitive: true });
    }
    if (!r || r.ok === false) {
      toast('保存失败：' + String(r?.error || r?.code || '未知错误'));
      return;
    }
    // 写后重读，拿到新 digest，避免连续两次保存被误判为外部改动
    const fresh = await omni.aiChatLocalReadFull(st.path);
    if (fresh?.ok) {
      st.text = String(fresh.text || '');
      st.digest = String(fresh.digest || '');
    } else {
      st.text = content;
    }
    st.draft = st.text;
    st.dirty = false;
    st.editing = false;
    toast('已写回原文件 · 备份：' + (r.backup || '已生成'));
  } catch (e) {
    toast('保存失败：' + (e?.message || e));
  } finally {
    st.busy = false;
    renderAiFileView();
  }
}

function handleAiFileAction(action) {
  const st = aiFileView;
  if (!st) return;
  if (action === 'edit') {
    if (st.busy || st.error) return;
    st.editing = true;
    st.draft = st.text;
    renderAiFileView();
    $('aiFileEdit')?.focus({ preventScroll: true });
  } else if (action === 'cancel') {
    st.editing = false;
    st.draft = st.text;
    st.dirty = false;
    renderAiFileView();
  } else if (action === 'save') {
    void saveAiFileView();
  } else if (action === 'close') {
    if (st.dirty && !window.confirm('有未保存的改动，确定关闭并丢弃？')) return;
    aiFileView = null;
    renderAiFileView();
  }
}

async function reviewAiArtifact(id, action) {
  try {
    const r = await omni.aiChatArtifactReview(aiChatActiveId, id, action, 'AI 面板标记');
    if (!r || r.ok === false) {
      toast('标记失败：' + String(r?.code || r?.error || '未知错误'));
      return;
    }
    toast(action === 'accept' ? '已标记接受（不改文件）' : '已标记拒绝（不改文件）');
    void renderAiArtifactPanel();
  } catch (e) {
    toast('标记失败：' + (e?.message || e));
  }
}

async function exportAiArtifact(id, title) {
  try {
    const dest = await omni.aiChatDocPickSave({ format: 'md', title });
    if (!dest || dest.canceled || !dest.path) return;
    const data = await omni.wbArtifactExport(id);
    if (!data || data.ok === false) {
      toast('导出失败：' + String(data?.error || '产物不可用'));
      return;
    }
    const r = await omni.aiChatDocExport({
      targetPath: dest.path,
      title,
      content: data.content,
      convId: aiChatActiveId,
      windowId: omni.windowId,
    });
    toast(r && r.ok !== false ? '已另存为' : '另存失败：' + String(r?.error || '写入失败'));
  } catch (e) {
    toast('另存失败：' + (e?.message || e));
  }
}

/** P3-A2：二进制产物文件动作，渲染层只传 artifactId，路径不落地到 JS */
async function saveBinaryArtifact(id) {
  try {
    const api = omni;
    if (typeof api?.aiArtifactSaveFile !== 'function') {
      toast('当前环境不支持另存产物文件');
      return;
    }
    const r = await api.aiArtifactSaveFile(aiChatActiveId, id);
    if (!r) return;
    if (r.ok === false) {
      toast('另存失败：' + String(r.code || r.error || '未知原因'));
      return;
    }
    if (!r.canceled) toast('已另存 ' + String(r.name || '文件'));
  } catch (e) {
    toast('另存失败：' + (e?.message || e));
  }
}

async function openArtifactFolder(id) {
  try {
    const api = omni;
    if (typeof api?.aiArtifactOpenFolder !== 'function') {
      toast('当前环境不支持打开文件夹');
      return;
    }
    const r = await api.aiArtifactOpenFolder(aiChatActiveId, id);
    if (!r) return;
    if (r.ok === false) toast('打开失败：' + String(r.code || r.error || '未知原因'));
  } catch (e) {
    toast('打开失败：' + (e?.message || e));
  }
}

/** 用系统默认程序打开产物原文件（文档生成后「直接发给我」的打开入口） */
async function openArtifactFile(id) {
  try {
    const api = omni;
    if (typeof api?.aiArtifactOpen !== 'function') {
      toast('当前环境不支持打开文档');
      return;
    }
    const r = await api.aiArtifactOpen(aiChatActiveId, id);
    if (!r) return;
    if (r.ok === false) toast('打开失败：' + String(r.code || r.error || '未知原因'));
    else toast('已打开 ' + String(r.name || '文档'));
  } catch (e) {
    toast('打开失败：' + (e?.message || e));
  }
}

/** P1-A1：本地提示词技能面板。只做提示词清单，不提供任何执行/调用入口。 */
let aiSkillEditing = '';
async function renderAiSkillPanel() {
  const box = $('aiSkillPanel');
  if (!box) return;
  if (!window.omnibox || typeof omni.aiLocalSkillList !== 'function') {
    box.innerHTML = '<div class="ai-ext-panel__note">当前环境不支持本地技能（需桌面端）。</div>';
    return;
  }
  try {
    const snap = await omni.aiLocalSkillList();
    const skills = Array.isArray(snap?.skills) ? snap.skills : [];
    const error = snap?.state?.error ? String(snap.state.error) : '';
    box.innerHTML =
      '<div class="ai-ext-panel__head"><b>本地提示词技能</b><span class="ai-ext-panel__hint">只提示「本机装了什么」，不可调用</span></div>' +
      (skills.length
        ? skills
            .map(
              (s) =>
                '<div class="ai-ext-item">' +
                '<span class="ai-ext-item__name">' +
                escapeHtml(String(s.name || s.id)) +
                ' <em>' +
                escapeHtml(String(s.id)) +
                '</em></span>' +
                '<span class="ai-ext-item__desc">' +
                escapeHtml(String(s.description || '无描述')) +
                '</span>' +
                '<span class="ai-ext-item__row">' +
                '<button class="ai-ext-item__btn" type="button" data-skill-toggle="' +
                escapeHtml(String(s.id)) +
                '" data-on="' +
                (s.enabled ? '1' : '0') +
                '">' +
                (s.enabled ? '停用' : '启用') +
                '</button>' +
                '<button class="ai-ext-item__btn" type="button" data-skill-edit="' +
                escapeHtml(String(s.id)) +
                '">编辑</button>' +
                '<button class="ai-ext-item__btn" type="button" data-skill-remove="' +
                escapeHtml(String(s.id)) +
                '">删除</button>' +
                '</span></div>',
            )
            .join('')
        : '<div class="ai-ext-panel__note">还没有本地技能。新建一个 Markdown 模板试试。</div>') +
      (error ? '<div class="ai-ext-panel__note">清单异常：' + escapeHtml(error) + '</div>' : '') +
      '<div class="ai-skill-editor">' +
      '<input id="aiSkillName" type="text" placeholder="技能名称" aria-label="技能名称">' +
      '<input id="aiSkillDesc" type="text" placeholder="一句话说明" aria-label="技能说明">' +
      '<textarea id="aiSkillBody" rows="5" placeholder="提示词正文（纯文本，不会被当作命令执行）"></textarea>' +
      '<button class="ai-ext-item__btn" id="aiSkillSave" type="button">新建技能</button>' +
      '<span class="ai-ext-panel__hint">写入 userData/skills/local；最多 4000 字</span>' +
      '</div>' +
      '<div class="ai-ext-panel__note" id="aiSkillMsg"></div>' +
      '<div class="ai-project-context" id="aiProjectContextBlock"></div>';
    if (omni?.aiProjectContext) {
      void omni.aiProjectContext()
        .then((p) => {
          const el = $('aiProjectContextBlock');
          if (!el || !p) return;
          el.innerHTML =
            '<div class="ai-ext-panel__head"><b>项目上下文</b><span class="ai-ext-panel__hint">' +
            escapeHtml(String(p.workspace || '未选工作区')) +
            '</span></div>' +
            '<div class="ai-ext-panel__note">项目规则 ' +
            (Number(p.rules) || 0) +
            ' 条 · 项目技能 ' +
            (Array.isArray(p.skills) ? p.skills.length : 0) +
            ' 项 · 资产 ' +
            (Number(p.assets) || 0) +
            ' 条' +
            (Array.isArray(p.rejected) && p.rejected.length
              ? ' · 跳过 ' + escapeHtml(p.rejected.join('、'))
              : '') +
            '</div>';
        })
        .catch(() => {});
    }
    if (aiSkillEditing) {
      const r = await omni.aiLocalSkillRead(aiSkillEditing);
      if (r?.ok) {
        const n = $('aiSkillName'),
          d = $('aiSkillDesc'),
          b = $('aiSkillBody'),
          s = $('aiSkillSave');
        if (n) n.value = String(r.name || '');
        if (d) d.value = String(r.description || '');
        if (b) b.value = String(r.body || '');
        if (s) s.textContent = '保存修改';
      }
    }
  } catch (e) {
    box.innerHTML =
      '<div class="ai-ext-panel__note">技能读取失败：' +
      escapeHtml(String(e?.message || e)) +
      '</div>';
  }
}

function aiSkillMsg(text) {
  const el = $('aiSkillMsg');
  if (el) el.textContent = String(text || '');
}

/** P1-A2：专家人设面板（一次会话一个；只叠加 system 文本，不授权工具）。 */
async function renderAiPersonaPanel() {
  const box = $('aiPersonaPanel');
  if (!box) return;
  if (!window.omnibox || typeof omni.aiPersonaList !== 'function') {
    box.innerHTML = '<div class="ai-ext-panel__note">当前环境不支持专家人设（需桌面端）。</div>';
    return;
  }
  try {
    const snap = await omni.aiPersonaList();
    const personas = Array.isArray(snap?.personas) ? snap.personas : [];
    box.innerHTML =
      '<div class="ai-ext-panel__head"><b>专家人设</b><span class="ai-ext-panel__hint">本地角色文件 · 一次一个</span></div>' +
      (personas.length
        ? personas
            .map(
              (p) =>
                '<button class="ai-ext-item ai-persona-item' +
                (p.active ? ' on' : '') +
                '" type="button" data-persona="' +
                escapeHtml(String(p.id)) +
                '"' +
                (aiChatRunning ? ' disabled' : '') +
                '>' +
                '<span class="ai-ext-item__name">' +
                escapeHtml(String(p.name)) +
                ' <em>' +
                escapeHtml(String(p.hash || '').slice(0, 8)) +
                '</em></span>' +
                '<span class="ai-ext-item__desc">' +
                escapeHtml(String(p.description || p.scope || '无描述')) +
                '</span>' +
                '</button>',
            )
            .join('')
        : '<div class="ai-ext-panel__note">没有发现专家。把 PERSONA.md 放到 userData/experts/<角色>/ 下。</div>') +
      (snap?.activeId
        ? '<button class="ai-ext-item__btn" type="button" data-persona=""' +
          (aiChatRunning ? ' disabled' : '') +
          '>取消选择</button>'
        : '') +
      (snap?.error
        ? '<div class="ai-ext-panel__note">' + escapeHtml(String(snap.error)) + '</div>'
        : '') +
      '<div class="ai-ext-panel__note" id="aiPersonaMsg"></div>';
  } catch (e) {
    box.innerHTML =
      '<div class="ai-ext-panel__note">专家读取失败：' +
      escapeHtml(String(e?.message || e)) +
      '</div>';
  }
}

/** P2-B：token 用量面板（只读汇总，端点未回 usage 时如实说明，不显示假 0） */
async function renderAiUsagePanel() {
  const box = $('aiUsagePanel');
  if (!box) return;
  box.textContent = '读取本机用量…';
  if (!window.omnibox || typeof omni.aiChatUsageSummary !== 'function') {
    box.textContent = '当前环境不支持 token 用量统计。';
    return;
  }
  try {
    const s = await omni.aiChatUsageSummary();
    if (!s) {
      box.textContent = '暂无用量数据。';
      return;
    }
    if (!s.reported) {
      box.textContent = '模型端点未返回 token 用量（prompt / completion / calls），这不是 0。';
      return;
    }
    const box2 = document.createElement('div');
    box2.className = 'ai-usage__rows';
    const rows = [
      ['本次运行累计提示 token', s.prompt],
      ['本次运行累计生成 token', s.completion],
      ['模型请求次数', s.calls],
      ['本机对话数', s.conversations],
    ];
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      row.className = 'ai-usage__row';
      const l = document.createElement('span');
      l.textContent = label;
      const v = document.createElement('b');
      v.textContent = Number(value || 0).toLocaleString('zh-CN');
      row.appendChild(l);
      row.appendChild(v);
      box2.appendChild(row);
    }
    box.textContent = '';
    box.appendChild(box2);
  } catch (e) {
    box.textContent = '用量读取失败：' + (e?.message || e);
  }
}

/** S2 常驻工具架：只把已有能力显式露出，不新增 IPC、不碰数据契约。 */
const AI_TOOLRAIL_KEY = 'mini-browser.ai-toolrail.v1';

function aiToolrailFolded() {
  try {
    return localStorage.getItem(AI_TOOLRAIL_KEY) === 'fold';
  } catch (_) {
    return false;
  }
}

function renderAiToolrail() {
  const rail = $('aiToolRail');
  if (!rail) return;
  const body = $('aiToolRailBody');
  const toggle = $('aiToolRailToggle');
  const folded = aiToolrailFolded();
  if (body) body.hidden = folded;
  if (toggle) toggle.setAttribute('aria-expanded', String(!folded));
  rail.classList.toggle('folded', folded);
  const grid = $('aiToolrailPrompts');
  if (grid && !grid.dataset.built) {
    AI_PROMPT_PRESETS.slice(0, 4).forEach((p, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-toolrail__btn';
      btn.dataset.promptIndex = String(i);
      btn.title = p.text;
      btn.textContent = p.title;
      grid.appendChild(btn);
    });
    grid.dataset.built = '1';
  }
  void renderAiToolrailUsage();
}

/** 用量条是 prompt/completion 组成占比，不是额度进度；端点未上报时如实说明。 */
async function renderAiToolrailUsage() {
  const total = $('aiToolrailUsageTotal');
  const bar = $('aiToolrailUsageBar');
  const note = $('aiToolrailUsageNote');
  if (!total || !bar || !note) return;
  if (!window.omnibox || typeof omni.aiChatUsageSummary !== 'function') {
    total.textContent = '不可用';
    bar.hidden = true;
    note.textContent = '网页演示：无本机用量统计';
    return;
  }
  try {
    const s = await omni.aiChatUsageSummary();
    if (!s || !s.reported) {
      total.textContent = '未上报';
      bar.hidden = true;
      note.textContent = '模型端点未返回 token 用量，这不是 0';
      return;
    }
    const prompt = Math.max(0, Number(s.prompt) || 0);
    const completion = Math.max(0, Number(s.completion) || 0);
    const sum = prompt + completion;
    total.textContent = sum.toLocaleString('zh-CN');
    bar.hidden = sum <= 0;
    if (sum > 0) {
      const p = $('aiToolrailUsagePrompt');
      const c = $('aiToolrailUsageCompletion');
      if (p) p.style.width = ((prompt / sum) * 100).toFixed(1) + '%';
      if (c) c.style.width = ((completion / sum) * 100).toFixed(1) + '%';
    }
    note.textContent =
      '提示 ' +
      prompt.toLocaleString('zh-CN') +
      ' · 生成 ' +
      completion.toLocaleString('zh-CN') +
      ' · 请求 ' +
      (Number(s.calls) || 0) +
      ' · 占比非额度';
  } catch (e) {
    total.textContent = '读取失败';
    bar.hidden = true;
    note.textContent = String(e?.message || e).slice(0, 60);
  }
}

function bindAiToolrail() {
  $('aiToolRailToggle')?.addEventListener('click', () => {
    const body = $('aiToolRailBody');
    const toggle = $('aiToolRailToggle');
    if (!body || !toggle) return;
    const folded = !body.hidden;
    body.hidden = folded;
    toggle.setAttribute('aria-expanded', String(!folded));
    $('aiToolRail')?.classList.toggle('folded', folded);
    try {
      localStorage.setItem(AI_TOOLRAIL_KEY, folded ? 'fold' : 'open');
    } catch (_) {
      /* 隐私模式下静默 */
    }
  });
  $('aiToolrailPrompts')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-prompt-index]');
    if (!btn) return;
    const preset = AI_PROMPT_PRESETS[Number(btn.dataset.promptIndex)];
    const input = $('aiChatInput');
    if (preset && input) {
      input.value = preset.text;
      input.focus();
    }
  });
  $('aiToolRailBody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    const tool = btn.dataset.tool;
    if (tool === 'skill') {
      $('aiSkillToggle')?.click();
    } else if (tool === 'packs') {
      openDrawer('settings');
      requestAnimationFrame(() => {
        const section = $('cliSkillPackList')?.closest('.set-group');
        if (section && typeof section.scrollIntoView === 'function')
          section.scrollIntoView({ block: 'start' });
      });
    } else if (tool === 'persona') {
      $('aiPersonaToggle')?.click();
    } else if (tool === 'assets') {
      void openAssetLibrary();
    }
  });
}

/** 三个浮层互斥：打开一个新面板时收起其余两个，并清掉未完成的二次确认状态。 */
/* ===== 新一轮 P0-A：全局搜索层 =====
 * 只渲染主进程返回的投影：命中高亮由 hitStart/hitEnd 绘制，snippet 已是受控短文本；
 * 结果不携带绝对路径、产物正文或令牌。Ctrl+K 仅在 AI 面板打开时接管。
 */
let aiSearchScope = 'all';
let aiSearchItems = [];
let aiSearchIndex = -1;
let aiSearchTimer = 0;
let aiSearchSeq = 0;

/* V5a：跨源搜索合流。同源内排序，跨源固定分组顺序，不引入跨源评分。 */
const V5A_SOURCE_LIMIT = 8;
const V5A_TOTAL_LIMIT = 24;
const V5A_IPC_TIMEOUT_MS = 450;

/** IPC 超时统一降级为空：迟回结果由 seq 守卫丢弃，不弹错、不污染面板。 */
function v5aWithTimeout(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, code: 'TIMEOUT' });
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, code: 'ERROR', error: String(error?.message || error).slice(0, 80) });
      },
    );
  });
}

function v5aTerms(q) {
  return String(q || '')
    .toLowerCase()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
}

function v5aScore(title, extra, terms) {
  if (!terms.length) return 1;
  const a = String(title || '').toLowerCase();
  const b = (String(title || '') + ' ' + String(extra || '')).toLowerCase();
  let score = 0;
  for (const term of terms) {
    const at = a.indexOf(term);
    if (at >= 0) score += at === 0 ? 6 : 4;
    else if (b.includes(term)) score += 1;
    else return 0;
  }
  return score;
}

function v5aTitleHit(title, terms) {
  const low = String(title || '').toLowerCase();
  for (const term of terms) {
    const at = low.indexOf(term);
    if (at >= 0) return { start: at, end: at + term.length };
  }
  return null;
}

/** 层一：历史/书签直接在渲染层过滤，零 IPC；书签优先，URL 去重。 */
function v5aLocalWebItems(query, terms, scope) {
  void terms;
  const result = MB_SEARCH.searchLocalIndex(getLocalSearchIndex(), {
    query,
    scope,
    limit: V5A_SOURCE_LIMIT,
  });
  return {
    items: result.items.map((row) => ({
      type: row.kind,
      url: row.url,
      title: row.title,
      snippet: row.host + (row.time ? ' · ' + new Date(row.time).toLocaleDateString('zh-CN') : ''),
      hitStart: row.hitStart,
      hitEnd: row.hitEnd,
      score: row.score,
      time: row.time,
    })),
    truncated: result.truncated,
  };
}

/**
 * 层二之一：Task 9 走 library:search 一次拿到论文/笔记命中片段与原因；
 * includeNotes 由这里显式打开，未选择任何本地资料时根本不调用。
 * 旧版只有 library:list 的环境仍走原只读路径，不阻塞升级。
 */
async function v5aLibraryItems(query, terms, scope) {
  if (scope !== 'all' && scope !== 'library') return { items: [], truncated: false };
  const api = omni;
  if (!api) return { items: [], truncated: false };
  if (typeof api.librarySearch === 'function') {
    const r = await v5aWithTimeout(
      api.librarySearch({
        query: String(query || '').slice(0, 120),
        includeNotes: true,
        limit: V5A_SOURCE_LIMIT,
      }),
      V5A_IPC_TIMEOUT_MS,
    );
    const items = MB_SEARCH.mapLibrarySearchItems(r).slice(0, V5A_SOURCE_LIMIT);
    return {
      items,
      truncated: Array.isArray(r?.items) && r.items.length > V5A_SOURCE_LIMIT,
    };
  }
  if (typeof api.libraryList !== 'function') return { items: [], truncated: false };
  const first = terms[0] ? terms[0].slice(0, 60) : '';
  const legacy = await v5aWithTimeout(
    api.libraryList({ query: first, limit: 100, sort: 'added' }),
    V5A_IPC_TIMEOUT_MS,
  );
  if (!legacy || legacy.ok === false || !Array.isArray(legacy.items)) {
    return { items: [], truncated: false };
  }
  const rows = [];
  for (const paper of legacy.items) {
    const title = String(paper?.title || paper?.identifier || '未命名文献');
    const authors = Array.isArray(paper?.authors) ? paper.authors.join(' ') : '';
    const extra = [paper?.doi, paper?.identifier, authors, paper?.year, paper?.venue]
      .filter(Boolean)
      .join(' ');
    const score = v5aScore(title, extra, terms);
    if (!score) continue;
    const hit = terms.length ? v5aTitleHit(title, terms) : null;
    rows.push({
      type: 'library',
      paperId: String(paper?.id || ''),
      title,
      snippet: extra.slice(0, 120),
      hitStart: hit ? hit.start : -1,
      hitEnd: hit ? hit.end : -1,
      score,
      time: Number(paper?.added_at) || 0,
    });
  }
  rows.sort((a, b) => (terms.length ? b.score - a.score : 0) || b.time - a.time);
  return {
    items: rows.slice(0, V5A_SOURCE_LIMIT),
    truncated: rows.length > V5A_SOURCE_LIMIT,
  };
}

/** 层二之二：复用 aichat:search；NO_SESSION / 拒绝 / 异常一律空结果。 */
async function v5aAiItems(query, terms, scope) {
  const aiScopes = ['conv', 'group', 'artifact', 'workspace'];
  if (scope !== 'all' && !aiScopes.includes(scope)) return { items: [], truncated: false };
  const api = omni;
  if (!api || typeof api.aiChatSearch !== 'function') return { items: [], truncated: false };
  const r = await v5aWithTimeout(
    api.aiChatSearch({ q: String(query || '').slice(0, 120), scope, limit: V5A_SOURCE_LIMIT }),
    V5A_IPC_TIMEOUT_MS,
  );
  if (!r || r.ok === false || !Array.isArray(r.items)) return { items: [], truncated: false };
  return {
    items: r.items.slice(0, V5A_SOURCE_LIMIT),
    truncated: !!r.truncated || r.items.length > V5A_SOURCE_LIMIT,
  };
}

function openAiSearch() {
  const panel = $('aiSearchPanel');
  if (!panel) return;
  closeAiSidePanels();
  panel.hidden = false;
  $('aiSearchToggle')?.classList.add('on');
  // P5：面板从 hidden 变为可见后再定位墨条，否则 offsetWidth 为 0
  syncAiSegInk($('aiSearchTabs'), true);
  const input = $('aiSearchInput');
  if (input) {
    input.value = '';
    input.focus({ preventScroll: true });
  }
  void runAiSearch('');
}

function closeAiSearch() {
  const panel = $('aiSearchPanel');
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  $('aiSearchToggle')?.classList.remove('on');
  aiSearchSeq += 1;
  aiSearchItems = [];
  aiSearchIndex = -1;
}

function aiSearchHighlight(text, start, end) {
  const frag = document.createDocumentFragment();
  const s = String(text || '');
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > s.length
  ) {
    frag.appendChild(document.createTextNode(s));
    return frag;
  }
  frag.appendChild(document.createTextNode(s.slice(0, start)));
  const mark = document.createElement('mark');
  mark.className = 'ai-search__hit';
  mark.textContent = s.slice(start, end);
  frag.appendChild(mark);
  frag.appendChild(document.createTextNode(s.slice(end)));
  return frag;
}

function renderAiSearchResults(r) {
  const list = $('aiSearchList');
  if (!list) return;
  list.replaceChildren();
  const items = Array.isArray(r?.items) ? r.items : [];
  aiSearchItems = items;
  aiSearchIndex = -1;
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-search__empty';
    empty.textContent = r?.pending
      ? '正在搜索本机其他来源…'
      : r?.query
        ? '没有找到相关结果'
        : '暂无最近浏览的任务';
    list.appendChild(empty);
    return;
  }
  const typeLabel = {
    conv: '任务',
    group: '分组',
    artifact: '产物',
    workspace: '工作区',
    history: '历史',
    bookmark: '书签',
    library: '文献',
    note: '笔记',
  };
  items.forEach((it, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'ai-search__item';
    row.dataset.aiSearchIndex = String(i);
    const tag = document.createElement('span');
    tag.className = 'ai-search__kind';
    tag.textContent = typeLabel[it.type] || it.type || '结果';
    const title = document.createElement('span');
    title.className = 'ai-search__title';
    title.appendChild(aiSearchHighlight(it.title || '', it.hitStart, it.hitEnd));
    const snippet = document.createElement('span');
    snippet.className = 'ai-search__snippet';
    const whyText = Array.isArray(it.why) && it.why.length ? it.why.join(' / ') : '';
    const snippetText = [whyText, String(it.snippet || '')].filter(Boolean).join(' · ');
    if (snippetText) {
      if (['conv', 'group', 'artifact', 'workspace'].includes(it.type)) {
        snippet.appendChild(
          aiSearchHighlight(
            snippetText,
            Number.isInteger(it.hitStart) && it.hitStart >= 0 ? it.hitStart : -1,
            Number.isInteger(it.hitEnd) ? it.hitEnd : -1,
          ),
        );
      } else {
        // V5a：本地结果的高亮只落在标题上，snippet 是受控短文本，不二次猜测命中位置。
        snippet.appendChild(document.createTextNode(snippetText));
      }
    }
    row.append(tag, title, snippet);
    row.addEventListener('click', () => void openAiSearchResult(it));
    list.appendChild(row);
  });
  if (r?.truncated) {
    const more = document.createElement('div');
    more.className = 'ai-search__empty';
    more.textContent = '结果过多，仅显示前 ' + items.length + ' 条';
    list.appendChild(more);
  }
}

function aiSearchMove(delta) {
  const rows = Array.from(document.querySelectorAll('.ai-search__item'));
  if (!rows.length) return;
  aiSearchIndex = (aiSearchIndex + delta + rows.length) % rows.length;
  rows.forEach((row, i) => row.classList.toggle('on', i === aiSearchIndex));
  rows[aiSearchIndex]?.scrollIntoView({ block: 'nearest' });
}

async function runAiSearch(q) {
  const query = String(q || '');
  const terms = v5aTerms(query);
  const seq = ++aiSearchSeq;
  const scope = aiSearchScope;

  // 层一永远先出结果：无 IPC、毫秒级，且在桌面通道未就绪时也可用。
  const web = v5aLocalWebItems(query, terms, scope);
  const empty = { items: [], truncated: false };

  const paint = (library = empty, ai = empty, pending = true) => {
    if (seq !== aiSearchSeq) return;
    // Task 9：保留来源标签，按可解释相关度混排；不再固定 web → library → AI 分组顺序。
    const items = MB_SEARCH.rankCrossSource(
      [...web.items, ...library.items, ...ai.items],
      { query },
    ).slice(0, V5A_TOTAL_LIMIT);
    renderAiSearchResults({
      items,
      query,
      pending: pending && items.length === 0,
      truncated: web.truncated || library.truncated || ai.truncated,
    });
  };

  paint();

  if (window.omnibox) {
    const [libResult, aiResult] = await Promise.all([
      v5aLibraryItems(query, terms, scope),
      v5aAiItems(query, terms, scope),
    ]);
    paint(libResult, aiResult, false);
  } else {
    const empty = (msg) => {
      const list = $('aiSearchList');
      if (!list || seq !== aiSearchSeq) return;
      list.replaceChildren();
      const e = document.createElement('div');
      e.className = 'ai-search__empty';
      e.textContent = msg;
      list.appendChild(e);
    };
    if (!web.items.length) empty('Web 演示：仅本机历史/书签可用');
  }
}

async function openAiSearchResult(it) {
  if (!it) return;
  if (it.type === 'history' || it.type === 'bookmark') {
    if (!it.url) return;
    closeAiSearch();
    openUrl(it.url);
    return;
  }
  if (it.type === 'library' || it.type === 'note') {
    if (!it.paperId) return;
    closeAiSearch();
    void openPaperView(it.paperId);
    return;
  }
  if (!it.convId) return;
  closeAiSearch();
  if (it.convId !== aiChatActiveId) await switchAiConversation(it.convId);
  // 产物类结果：切到对应对话后打开产物区，便于逐条查看；任务正文只定位到对话。
  if (it.type === 'artifact') {
    const toggle = $('aiArtifactToggle');
    if (toggle && $('aiArtifactPanel')?.hidden) toggle.click();
  }
}

function bindAiSearch() {
  $('aiSearchToggle')?.addEventListener('click', () => {
    if ($('aiSearchPanel')?.hidden) openAiSearch();
    else closeAiSearch();
  });
  $('aiSearchClose')?.addEventListener('click', closeAiSearch);
  $('aiSearchTabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ai-search-scope]');
    if (!tab) return;
    aiSearchScope = tab.dataset.aiSearchScope || 'all';
    $('aiSearchTabs')
      .querySelectorAll('[data-ai-search-scope]')
      .forEach((t) => {
        t.classList.toggle('on', t === tab);
      });
    syncAiSegInk(tab.parentElement);
    replayAiPaneFade($('aiSearchList'));
    void runAiSearch($('aiSearchInput')?.value || '');
  });
  const input = $('aiSearchInput');
  input?.addEventListener('input', () => {
    clearTimeout(aiSearchTimer);
    aiSearchTimer = setTimeout(() => void runAiSearch(input.value), 160);
  });
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      aiSearchMove(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      aiSearchMove(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = aiSearchIndex >= 0 ? aiSearchItems[aiSearchIndex] : aiSearchItems[0];
      if (it) void openAiSearchResult(it);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeAiSearch();
      $('aiSearchToggle')?.focus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return;
    const panel = $('aiSearchPanel');
    if (!panel) return;
    // 仅当 AI 面板可见时接管；否则让地址栏的 Ctrl+K 正常工作
    const host = panel.closest('.ai-workspace, .ai-chat, #aiPanel, [data-ai-panel]');
    const aiOpen =
      isAiChatOpen?.() ||
      !!document.querySelector('.ai-chat:not([hidden]), .ai-workspace:not([hidden])');
    if (!aiOpen && !host) return;
    e.preventDefault();
    if (panel.hidden) openAiSearch();
    else closeAiSearch();
  });
}

function closeAiSidePanels(keepId) {
  // P1：打开任一浮层时收起「更多」，避免两层浮层叠在一起
  const moreBox = $('aiFootMore');
  if (moreBox && !moreBox.hidden) {
    moreBox.hidden = true;
    $('aiFootMoreToggle')?.setAttribute('aria-expanded', 'false');
    $('aiFootMoreToggle')?.classList.remove('on');
  }
  // P4：头部「⋯」（压缩/清空）同样随浮层开合收起
  const headMoreBox = $('aiHeadMore');
  if (headMoreBox && !headMoreBox.hidden) {
    headMoreBox.hidden = true;
    $('aiHeadMoreToggle')?.setAttribute('aria-expanded', 'false');
    $('aiHeadMoreToggle')?.classList.remove('on');
  }
  const panels = [
    ['aiExtPanel', 'aiExtToggle'],
    ['aiMemoryPanel', 'aiMemoryToggle'],
    ['aiAutoPanel', 'aiAutoToggle'],
    ['aiUsagePanel', 'aiUsageToggle'],
    ['aiArtifactPanel', 'aiArtifactToggle'],
    ['aiProcessPanel', 'aiArtifactToggle'],
    ['aiSkillPanel', 'aiSkillToggle'],
    ['aiPersonaPanel', 'aiPersonaToggle'],
  ];
  // P3：停靠态下产物面板是常驻第三栏，不是浮层——其它浮层开合不得把它 hidden 掉
  const resultDocked = $('aiResultDock')?.dataset.dock === 'on';
  for (const [panelId, toggleId] of panels) {
    if (panelId === keepId) continue;
    if (resultDocked && (panelId === 'aiArtifactPanel' || panelId === 'aiProcessPanel')) continue;
    const box = $(panelId);
    if (!box || box.hidden) continue;
    box.hidden = true;
    $(toggleId)?.setAttribute('aria-expanded', 'false');
    $(toggleId)?.classList.remove('on');
    if (panelId === 'aiMemoryPanel') resetAiMemoryTransient();
    if (panelId === 'aiAutoPanel') {
      aiAutoRemoveArmed = '';
      aiAutoMsgText = '';
    }
  }
}

async function renderAiAutomationPanel() {
  const box = $('aiAutoPanel');
  if (!box || box.hidden) return;
  const empty = (msg) => '<div class="ai-ext-empty">' + escapeHtml(msg) + '</div>';
  if (!window.omnibox || typeof omni.automationList !== 'function') {
    box.innerHTML = empty('Web 演示：定时任务仅在桌面端可用');
    return;
  }
  box.innerHTML = empty('正在读取本机定时任务…');
  try {
    const [listRes, stats, notifyState] = await Promise.all([
      omni.automationList(),
      omni.automationStats(),
      typeof omni.aiNotifyState === 'function'
        ? omni.aiNotifyState()
        : Promise.resolve(null),
    ]);
    if (!box || box.hidden) return;
    if (!listRes || listRes.ok === false) {
      box.innerHTML = empty(aiAutoErr(listRes, '读取定时任务失败'));
      return;
    }
    const items = Array.isArray(listRes) ? listRes : [];
    const total = Number(stats?.total) || items.length;
    const max = Number(stats?.max) || 50;
    const rows = items.length
      ? items
          .map((job) => {
            const info = aiAutoCommandInfo(job.plugin + ':' + job.cmd);
            const status =
              AI_AUTOMATION_STATUS[job.lastStatus] || String(job.lastStatus || '未运行');
            const badgeClass =
              job.lastStatus === 'failed' ? ' danger' : job.lastStatus === 'done' ? ' ok' : '';
            const id = escapeHtml(String(job.id));
            return (
              '<div class="ai-ext-item ai-auto-item">' +
              '<span class="ai-ext-item__name">' +
              '<em>' +
              escapeHtml(info.label) +
              (info.mutating ? ' · 到点进确认闸' : '') +
              '</em>' +
              escapeHtml(String(job.name || [job.plugin, job.cmd].join(':'))) +
              '<small>' +
              escapeHtml(aiAutoScheduleLabel(job)) +
              (job.nextAt && job.enabled
                ? ' · 下次 ' +
                  escapeHtml(
                    new Date(job.nextAt).toLocaleString('zh-CN', {
                      timeZone: job.schedule?.tz || undefined,
                      hour12: false,
                    }),
                  )
                : '') +
              '</small>' +
              '</span>' +
              '<span class="ai-ext-item__state' +
              (job.enabled ? ' on' : '') +
              '">' +
              (job.enabled ? '运行中' : '已停用') +
              '</span>' +
              '<span class="ai-ext-badge' +
              badgeClass +
              '">' +
              escapeHtml(status) +
              '</span>' +
              '<span class="ai-auto-actions">' +
              '<button class="ai-ext-item__btn" type="button" data-auto="toggle" data-id="' +
              id +
              '" data-on="' +
              (job.enabled ? '1' : '0') +
              '">' +
              (job.enabled ? '停用' : '启用') +
              '</button>' +
              (job.lastStatus === 'pending'
                ? '<button class="ai-ext-item__btn" type="button" data-auto="confirm" data-id="' +
                  id +
                  '">去确认</button>'
                : '') +
              '<button class="ai-ext-item__btn" type="button" data-auto="run" data-id="' +
              id +
              '">立即执行</button>' +
              '<button class="ai-ext-item__btn" type="button" data-auto="history" data-id="' +
              id +
              '">历史</button>' +
              '<button class="ai-ext-item__btn" type="button" data-auto="remove" data-id="' +
              id +
              '">' +
              (aiAutoRemoveArmed === job.id ? '确认删除？再点一次' : '删除') +
              '</button>' +
              '</span>' +
              '</div>'
            );
          })
          .join('')
      : empty('还没有定时任务。可添加一条只读检查，或需要人工确认的写任务。');
    const opts = AI_AUTOMATION_COMMANDS.map(
      ([value, label, ref]) =>
        '<option value="' +
        value +
        '"' +
        (aiAutoDraft.command === value ? ' selected' : '') +
        '>' +
        escapeHtml(label + (ref ? ' · 可带 @引用' : '')) +
        '</option>',
    ).join('');
    const kindOpts =
      '<option value="every"' +
      (aiAutoScheduleKind === 'every' ? ' selected' : '') +
      '>周期</option>' +
      '<option value="once"' +
      (aiAutoScheduleKind === 'once' ? ' selected' : '') +
      '>一次性</option>' +
      '<option value="cron"' +
      (aiAutoScheduleKind === 'cron' ? ' selected' : '') +
      '>Cron</option>';
    const scheduleInput =
      aiAutoScheduleKind === 'once'
        ? '<input id="aiAutoAt" class="ai-ext-input" type="datetime-local" aria-label="执行时间" value="' +
          escapeHtml(aiAutoDraft.at) +
          '">'
        : aiAutoScheduleKind === 'cron'
          ? '<div class="ai-ext-input-row">' +
            '<input id="aiAutoCron" class="ai-ext-input" type="text" maxlength="120" placeholder="0 9 * * 1-5（分 时 日 月 周）" aria-label="cron 表达式" value="' +
            escapeHtml(aiAutoDraft.cron) +
            '">' +
            '<input id="aiAutoTz" class="ai-ext-input" type="text" maxlength="64" placeholder="IANA 时区" aria-label="时区" value="' +
            escapeHtml(aiAutoDraft.tz) +
            '">' +
            '<select id="aiAutoMissed" class="ai-ext-input" aria-label="漏跑策略">' +
            '<option value="skip"' +
            (aiAutoDraft.missed === 'skip' ? ' selected' : '') +
            '>漏跑跳过</option>' +
            '<option value="run"' +
            (aiAutoDraft.missed === 'run' ? ' selected' : '') +
            '>漏跑补一次</option>' +
            '</select>' +
            '</div>'
          : '<input id="aiAutoEvery" class="ai-ext-input" type="number" min="1" max="43200" step="1" aria-label="间隔分钟" value="' +
            escapeHtml(aiAutoDraft.everyMin) +
            '">';
    box.innerHTML =
      '<div class="ai-ext-head"><b>定时任务</b>' +
      '<span class="ai-ext-badge">' +
      total +
      ' / ' +
      max +
      '</span>' +
      '<button class="ai-ext-close" type="button" data-auto="close" title="关闭" aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="ai-ext-body">' +
      (notifyState?.ok !== false
        ? '<label class="ai-ext-item ai-auto-notify">' +
          '<input type="checkbox" id="aiAutoNotify"' +
          (notifyState?.enabled === true ? ' checked' : '') +
          ' aria-label="本机通知开关">' +
          '<span>本机通知 · 默认关闭</span>' +
          '<small>仅完成时 / 失败 / 待确认弹本机通知，不联网</small>' +
          '</label>'
        : '') +
      '<div class="ai-ext-form">' +
      '<input id="aiAutoName" class="ai-ext-input" type="text" maxlength="80" placeholder="任务名（可选）" aria-label="任务名" value="' +
      escapeHtml(aiAutoDraft.name) +
      '">' +
      '<select id="aiAutoCommand" class="ai-ext-input" aria-label="定时执行的技能命令">' +
      opts +
      '</select>' +
      '<input id="aiAutoRef" class="ai-ext-input" type="text" maxlength="80" placeholder="可选 @引用（仅支持的命令接受）" aria-label="引用参数" value="' +
      escapeHtml(aiAutoDraft.ref) +
      '">' +
      '<div class="ai-ext-input-row"><select id="aiAutoKind" class="ai-ext-input" aria-label="调度类型">' +
      kindOpts +
      '</select>' +
      scheduleInput +
      '</div>' +
      '<button class="ai-ext-item__btn" type="button" data-auto="add" id="aiAutoAdd">添加定时任务</button>' +
      '</div>' +
      (aiAutoMsgText
        ? '<div class="ai-ext-empty" id="aiAutoMsg" aria-live="polite">' +
          escapeHtml(aiAutoMsgText) +
          '</div>'
        : '') +
      rows +
      '<div class="ai-ext-empty">任务只引用已注册技能命令，存于本机。周期最短 1 分钟；cron 用 5 字段 + IANA 时区（默认 Asia/Shanghai），关机期间漏跑默认跳过不补跑。写任务到点进入确认闸，仍需你手动批准。</div>' +
      '</div>';
  } catch (e) {
    if (box && !box.hidden) box.innerHTML = empty('读取失败：' + String(e?.message || e));
  }
}

/** P2-A：委派卡片的产物入口——复用 P0-B 已建好的产物面板。 */
function jumpToAiArtifactPanel() {
  const box = $('aiArtifactPanel');
  if (!box) return;
  if (box.hidden) {
    closeAiSidePanels('aiArtifactPanel');
    box.hidden = false;
    const t = $('aiArtifactToggle');
    t?.setAttribute('aria-expanded', 'true');
    t?.classList.add('on');
    void renderAiArtifactPanel();
  }
  if (typeof box.scrollIntoView === 'function')
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** W3：文档生成后自动切到结果区产物页签，展开该文档预览（「直接把文档给你」）。 */
async function revealExportedDocument(id) {
  const tab = document.querySelector('[data-dock-tab="artifact"]');
  if (tab && typeof tab.click === 'function') tab.click();
  jumpToAiArtifactPanel();
  await renderAiArtifactPanel();
  if (id && typeof previewAiArtifact === 'function') {
    // 列表刚重建，等一帧让预览节点挂载
    setTimeout(() => {
      void previewAiArtifact(id);
    }, 0);
  }
}

/** P2-B：对话动作条「查看定时任务」——只打开面板，不改任何任务状态。 */
function jumpToAiAutoPanel() {
  const box = $('aiAutoPanel');
  if (!box) return;
  if (box.hidden) {
    closeAiSidePanels('aiAutoPanel');
    box.hidden = false;
    const t = $('aiAutoToggle');
    t?.setAttribute('aria-expanded', 'true');
    t?.classList.add('on');
    aiAutoRemoveArmed = '';
    aiAutoMsgText = '';
    void renderAiAutomationPanel();
    bindAiAutomationOutside();
  }
  if (typeof box.scrollIntoView === 'function')
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function bindAiAutomationOutside() {
  if (aiAutoDocBound) return;
  aiAutoDocBound = true;
  const close = () => {
    const box = $('aiAutoPanel');
    if (!box || box.hidden) return;
    box.hidden = true;
    const t = $('aiAutoToggle');
    t?.setAttribute('aria-expanded', 'false');
    t?.classList.remove('on');
    aiAutoRemoveArmed = '';
    aiAutoMsgText = '';
  };
  document.addEventListener('click', (ev) => {
    const box = $('aiAutoPanel');
    if (!box || box.hidden) return;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const toggle = $('aiAutoToggle');
    if (path.includes(box) || (toggle && path.includes(toggle))) return;
    if (box.contains(ev.target) || toggle?.contains(ev.target)) return;
    close();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') close();
  });
}

function bindAiAutomationPanel() {
  const box = $('aiAutoPanel');
  box?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-auto]');
    if (!btn || !window.omnibox) return;
    readAiAutoDraft();
    const act = btn.getAttribute('data-auto');
    const id = btn.getAttribute('data-id');
    try {
      if (act === 'close') {
        $('aiAutoToggle')?.click();
        return;
      }
      if (act === 'add') {
        const hit = AI_AUTOMATION_COMMANDS.find(([value]) => value === aiAutoDraft.command);
        if (!hit) return aiAutoMsg('请选择可定时的技能命令');
        const [plugin, cmd] = hit[0].split(':');
        const argv = String(aiAutoDraft.ref || '')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        let schedule;
        if (aiAutoScheduleKind === 'once') {
          const at = new Date(aiAutoDraft.at).getTime();
          if (!Number.isFinite(at) || at <= Date.now()) return aiAutoMsg('请选一个未来的时间点');
          schedule = { kind: 'once', at };
        } else if (aiAutoScheduleKind === 'cron') {
          const expr = String(aiAutoDraft.cron || '').trim();
          if (expr.split(/\s+/).length !== 5)
            return aiAutoMsg('cron 需要 5 个字段：分 时 日 月 周');
          schedule = {
            kind: 'cron',
            expr,
            tz: String(aiAutoDraft.tz || 'Asia/Shanghai').trim(),
            missedPolicy: aiAutoDraft.missed === 'run' ? 'run' : 'skip',
          };
        } else {
          const min = Number(aiAutoDraft.everyMin);
          if (!Number.isInteger(min) || min < 1 || min > 43200)
            return aiAutoMsg('周期需在 1 分钟 ~ 30 天之间');
          schedule = { kind: 'every', everyMs: min * 60000 };
        }
        const r = await omni.automationAdd({
          name: aiAutoDraft.name,
          plugin,
          cmd,
          argv,
          schedule,
        });
        if (!r || r.ok === false) return aiAutoMsg(aiAutoErr(r, '添加失败'));
        aiAutoDraft.name = '';
        aiAutoDraft.ref = '';
        aiAutoRemoveArmed = '';
        aiAutoMsgText =
          '已添加：' +
          (r.cmdText || [plugin, cmd, ...argv].join(' ')) +
          (hit[3] ? '（写任务到点进确认闸，需手动批准）' : '');
        void renderAiAutomationPanel();
        return;
      }
      if (act === 'toggle') {
        const r = await omni.automationToggle(id, btn.getAttribute('data-on') !== '1');
        if (!r || r.ok === false) return aiAutoMsg(aiAutoErr(r, '启停失败'));
        aiAutoRemoveArmed = '';
        aiAutoMsgText = r.job?.enabled ? '任务已启用' : '任务已停用';
        void renderAiAutomationPanel();
        return;
      }
      if (act === 'run') {
        const r = await omni.automationRun(id);
        if (!r || r.ok === false) return aiAutoMsg(aiAutoErr(r, '执行失败'));
        aiAutoRemoveArmed = '';
        aiAutoMsgText =
          r.status === 'pending'
            ? '已触发：写操作进入 automation 确认闸，请在确认卡手动批准'
            : '已执行一次（' + String(r.status || 'done') + '）';
        void renderAiAutomationPanel();
        return;
      }
      if (act === 'confirm') {
        const card = document.querySelector('.ai-confirm.pending');
        if (card && typeof card.scrollIntoView === 'function')
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        aiAutoMsgText =
          '写任务在 automation 确认闸等待批准：请在对话区的确认卡点「允许」，面板不会替你确认。';
        void renderAiAutomationPanel();
        return;
      }
      if (act === 'history') {
        const r = await omni.automationHistory(id, 5);
        if (!r || r.ok === false) return aiAutoMsg(aiAutoErr(r, '读取历史失败'));
        const rows = Array.isArray(r.items) ? r.items : [];
        aiAutoMsgText = rows.length
          ? '最近运行：' +
            rows
              .map(
                (x) =>
                  new Date(x.at).toLocaleString('zh-CN', { hour12: false }) +
                  ' ' +
                  (AI_AUTOMATION_STATUS[x.status] || String(x.status || '')) +
                  (x.detail ? '（' + String(x.detail) + '）' : ''),
              )
              .join('；')
          : '这条任务还没有运行记录';
        void renderAiAutomationPanel();
        return;
      }
      if (act === 'remove') {
        if (aiAutoRemoveArmed !== id) {
          aiAutoRemoveArmed = id;
          void renderAiAutomationPanel();
          return;
        }
        const r = await omni.automationRemove(id);
        if (!r || r.ok === false) return aiAutoMsg(aiAutoErr(r, '删除失败'));
        aiAutoRemoveArmed = '';
        aiAutoMsgText = '任务已删除';
        void renderAiAutomationPanel();
      }
    } catch (e) {
      aiAutoMsg(String(e?.message || e));
    }
  });
  box?.addEventListener('change', async (ev) => {
    if (ev.target?.id === 'aiAutoKind') {
      readAiAutoDraft();
      void renderAiAutomationPanel();
      return;
    }
    if (ev.target?.id === 'aiAutoNotify') {
      const on = !!ev.target.checked;
      try {
        const r = await omni?.aiNotifySet?.(on);
        aiAutoMsgText =
          r?.ok === false
            ? '通知开关写入失败：' + aiAutoErr(r, '未知原因')
            : on
              ? '本机通知已开启（完成 / 失败 / 待确认）'
              : '本机通知已关闭';
      } catch (e) {
        aiAutoMsgText = '通知开关写入失败：' + String(e?.message || e);
      }
      void renderAiAutomationPanel();
    }
  });
}

function bindAiExtOutside() {
  if (aiExtDocBound) return;
  aiExtDocBound = true;
  const close = () => {
    const box = $('aiExtPanel');
    if (!box || box.hidden) return;
    box.hidden = true;
    const t = $('aiExtToggle');
    t?.setAttribute('aria-expanded', 'false');
    t?.classList.remove('on');
  };
  document.addEventListener('click', (ev) => {
    const box = $('aiExtPanel');
    if (!box || box.hidden) return;
    // 切标签会同步重建面板 DOM，冒泡到这里时原按钮已脱离树；
    // composedPath 保留派发时的祖先链，避免把面板内点击误判为外部点击。
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const toggle = $('aiExtToggle');
    if (path.includes(box) || (toggle && path.includes(toggle))) return;
    if (box.contains(ev.target) || toggle?.contains(ev.target)) return;
    close();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') close();
  });
}

async function renderAiExtPanel() {
  const box = $('aiExtPanel');
  if (!box || box.hidden) return;
  const empty = (msg) => '<div class="ai-ext-empty">' + escapeHtml(msg) + '</div>';
  if (!window.omnibox || typeof omni.cliToolList !== 'function') {
    box.innerHTML = empty('Web 演示：扩展面板仅在桌面端可用');
    return;
  }
  box.innerHTML = empty('正在读取本机扩展…');
  try {
    const cat = await omni.cliToolList();
    if (!box || box.hidden) return;
    const plugins = Array.isArray(cat?.plugins) ? cat.plugins : [];
    const mcp = Array.isArray(cat?.mcp) ? cat.mcp : [];
    const bundled = Array.isArray(cat?.bundled) ? cat.bundled : [];
    const tools = [];
    for (const p of bundled)
      for (const c of p.commands || [])
        tools.push({ ...c, kind: 'bundled', available: c.available !== false });
    for (const p of plugins) for (const c of p.commands || []) tools.push({ ...c, kind: 'plugin' });
    for (const s of mcp) for (const t of s.tools || []) tools.push({ ...t, kind: 'mcp' });
    if (!aiExtTarget || !tools.some((t) => t.id === aiExtTarget)) aiExtTarget = tools[0]?.id || '';

    const pluginRows = plugins.length
      ? plugins
          .map(
            (p) =>
              '<div class="ai-ext-item"><span class="ai-ext-item__name">' +
              escapeHtml(String(p.name || p.id)) +
              ' <em>' +
              escapeHtml(String(p.id)) +
              '</em></span><span class="ai-ext-item__state ' +
              (p.enabled ? 'on' : '') +
              '">' +
              (p.enabled ? '已启用' : '已停用') +
              '</span><button class="ai-ext-item__btn" type="button" data-ext="plugin-toggle" data-id="' +
              escapeHtml(String(p.id)) +
              '" data-on="' +
              (p.enabled ? '1' : '0') +
              '">' +
              (p.enabled ? '停用' : '启用') +
              '</button></div>',
          )
          .join('')
      : empty('未安装插件 · 放到用户数据 plugins/ 目录后重新打开');

    const mcpRows = mcp.length
      ? mcp
          .map(
            (s) =>
              '<div class="ai-ext-item"><span class="ai-ext-item__name">' +
              escapeHtml(String(s.name || s.id)) +
              ' <em>' +
              escapeHtml(String(s.id)) +
              '</em></span><span class="ai-ext-item__state ' +
              (s.connected ? 'on' : '') +
              '">' +
              (s.connected ? '已连接 · ' + (s.tools || []).length + ' 工具' : '未连接') +
              '</span><button class="ai-ext-item__btn" type="button" data-ext="mcp-connect" data-id="' +
              escapeHtml(String(s.id)) +
              '" data-on="' +
              (s.connected ? '1' : '0') +
              '">' +
              (s.connected ? '断开' : '连接') +
              '</button><button class="ai-ext-item__btn" type="button" data-ext="mcp-toggle" data-id="' +
              escapeHtml(String(s.id)) +
              '" data-on="' +
              (s.enabled ? '1' : '0') +
              '">' +
              (s.enabled ? '停用' : '启用') +
              '</button></div>',
          )
          .join('')
      : empty('未配置 MCP 连接 · 点下方「MCP 配置」添加后再连接');

    const chips = tools.length
      ? tools
          .map(
            (t) =>
              '<button class="ai-ext-tool' +
              (t.id === aiExtTarget ? ' on' : '') +
              '" type="button" data-ext="tool" data-id="' +
              escapeHtml(String(t.id)) +
              '" title="' +
              escapeHtml(String(t.label || t.name)) +
              '">' +
              escapeHtml(String(t.label || t.name)) +
              '<small>' +
              (t.kind === 'mcp' ? 'MCP' : t.kind === 'bundled' ? '内置' : '插件') +
              (t.available === false ? ' · 依赖未装' : '') +
              '</small></button>',
          )
          .join('')
      : empty('连接插件或 MCP 后即可在这里调用');

    const rolled = !!cat?.rolledBack;
    const badge = rolled
      ? '<span class="ai-ext-badge danger">已回滚 · 纯本地</span>'
      : '<span class="ai-ext-badge ok">就绪</span>';
    const tabs = [
      ['install', '安装'],
      ['connect', '连接'],
      ['call', '调用'],
    ]
      .map(
        ([key, label]) =>
          '<button class="ai-ext-tab' +
          (aiExtTab === key ? ' on' : '') +
          '" type="button" role="tab" aria-selected="' +
          (aiExtTab === key ? 'true' : 'false') +
          '" data-ext="tab" data-tab="' +
          key +
          '">' +
          label +
          '</button>',
      )
      .join('');

    const missingDeps = [];
    const installRows = bundled.length
      ? bundled
          .map((p) => {
            const missing = Array.isArray(p.missing) ? p.missing : [];
            for (const d of missing) if (!missingDeps.includes(d)) missingDeps.push(d);
            return (
              '<div class="ai-ext-item"><span class="ai-ext-item__name">' +
              escapeHtml(String(p.name)) +
              '</span><span class="ai-ext-item__state ' +
              (p.available ? 'on' : '') +
              '">' +
              (p.available ? '可用' : '依赖未装') +
              '</span>' +
              (p.available
                ? ''
                : missing
                    .map(
                      (depId) =>
                        '<button class="ai-ext-item__btn" type="button" data-ext="dep-install" data-id="' +
                        escapeHtml(String(depId)) +
                        '">安装依赖</button>',
                    )
                    .join('')) +
              '</div>'
            );
          })
          .join('')
      : empty('暂无内置插件');
    const installPane =
      '<div class="ai-ext-sec"><div class="ai-ext-sec__head">内置插件<span>' +
      bundled.length +
      ' 个' +
      (missingDeps.length ? ' · ' + missingDeps.length + ' 项依赖待装' : '') +
      '</span></div>' +
      installRows +
      '</div>' +
      '<div class="ai-ext-sec"><div class="ai-ext-sec__head">安装说明<span>本机完成</span></div>' +
      '<div class="ai-ext-empty">内置插件随应用发布，无需安装。办公四件套与本地语音需要 LibreOffice / faster-whisper，点上方「安装依赖」在本机受控安装；本机插件把 manifest.json 放到用户数据 plugins/ 目录后自动读取。</div>' +
      '</div>';

    const connectPane =
      '<div class="ai-ext-sec"><div class="ai-ext-sec__head">本机插件<span>' +
      plugins.length +
      ' 个</span></div>' +
      pluginRows +
      '</div>' +
      '<div class="ai-ext-sec"><div class="ai-ext-sec__head">MCP 连接<span>' +
      mcp.length +
      ' 个</span></div>' +
      mcpRows +
      '</div>' +
      '<div class="ai-ext-sec"><div class="ai-ext-sec__head">添加 MCP 连接<span>添加后需再点连接</span></div>' +
      '<div class="ai-ext-form">' +
      '<input id="extMcpId" type="text" maxlength="32" placeholder="id，如 notes" aria-label="MCP id" value="' +
      escapeHtml(aiExtMcpDraft.id) +
      '">' +
      '<input id="extMcpName" type="text" maxlength="60" placeholder="名称" aria-label="MCP 名称" value="' +
      escapeHtml(aiExtMcpDraft.name) +
      '">' +
      '<select id="extMcpTransport" aria-label="连接方式">' +
      '<option value="stdio"' +
      (aiExtMcpDraft.transport === 'stdio' ? ' selected' : '') +
      '>stdio 进程</option>' +
      '<option value="http"' +
      (aiExtMcpDraft.transport === 'http' ? ' selected' : '') +
      '>HTTP 服务</option></select>' +
      '<input id="extMcpCommand" type="text" placeholder="命令（stdio），如 node" aria-label="MCP 命令" value="' +
      escapeHtml(aiExtMcpDraft.command) +
      '">' +
      '<input id="extMcpArgs" type="text" placeholder="参数，空格分隔（stdio）" aria-label="MCP 参数" value="' +
      escapeHtml(aiExtMcpDraft.args) +
      '">' +
      '<input id="extMcpUrl" type="text" placeholder="http(s) 地址（HTTP）" aria-label="MCP 地址" value="' +
      escapeHtml(aiExtMcpDraft.url) +
      '">' +
      '<label class="ai-ext-trust"><input id="extMcpTrusted" type="checkbox"' +
      (aiExtMcpDraft.trusted ? ' checked' : '') +
      '>我信任此命令（stdio 自定义路径需勾选）</label>' +
      '<button class="ai-ext-act" type="button" data-ext="mcp-add">添加连接</button>' +
      '</div></div>';

    const callPane =
      '<div class="ai-ext-call"><div class="ai-ext-sec__head">调用工具<span>参数 key=value，空格分隔</span></div>' +
      '<div class="ai-ext-tools">' +
      chips +
      '</div><div class="ai-ext-input-row">' +
      '<input id="aiExtArgs" type="text" placeholder="可留空，例如 url=https://example.com" aria-label="工具参数" maxlength="1000">' +
      '<button class="ai-ext-act" type="button" data-ext="call">调用</button>' +
      '<button class="ai-ext-act ghost" type="button" data-ext="result">取结果</button>' +
      '</div>' +
      (aiExtResult
        ? '<div class="ai-ext-result' +
          (aiExtLastId ? ' pending' : '') +
          '">' +
          escapeHtml(aiExtResult) +
          '</div>'
        : '') +
      '</div>';

    box.innerHTML =
      '<div class="ai-ext-head"><b>扩展中心</b>' +
      badge +
      '<button class="ai-ext-close" type="button" data-ext="close" aria-label="关闭扩展面板">×</button></div>' +
      '<div class="ai-ext-tabs" role="tablist" aria-label="扩展中心栏目">' +
      tabs +
      '</div>' +
      '<div class="ai-ext-body" role="tabpanel">' +
      (aiExtTab === 'install' ? installPane : aiExtTab === 'connect' ? connectPane : callPane) +
      '</div>' +
      '<div class="ai-ext-foot"><span>外部输出只作数据 · 连接只在本机显式操作</span><span>' +
      '<button type="button" data-ext="config">插件 / MCP 配置</button>' +
      '<button type="button" data-ext="config" data-cat="security">安全回滚</button>' +
      '</span></div>';
  } catch (e) {
    box.innerHTML = empty('扩展清单读取失败：' + String(e?.message || e));
  }
}

/** 切换 AI 工作模式：首页会话与 AI 项目群共用同一个开关，避免两处状态不一致。 */
async function toggleAiWorkMode() {
  if (!window.omnibox || typeof omni.aiChatSetWork !== 'function') {
    toast('Web 演示：工作模式仅在桌面端可用');
    return;
  }
  try {
    const r = await omni.aiChatSetWork(!aiChatWork);
    if (r && r.ok === false) {
      toast(r.error || '无法开启工作模式');
      return;
    }
    aiChatWork = !!(r && r.workEnabled);
    syncAiChatComposer();
    syncAiChatButton();
    toast(
      aiChatWork
        ? '工作模式已开启：AI 可以操作当前网页，每一步都会显示在这里'
        : '工作模式已关闭：回到纯对话',
    );
  } catch (e) {
    toast('切换失败：' + (e?.message || e));
  }
}

/* ---------- AI 输入栏语音输入：麦克风 + 实时频谱波形 + 本机转写 ----------
 * rAF 只在录音进行中运行，松开即 cancelAnimationFrame；首屏静息期零 rAF。
 * 音频只经主进程 aichat:voice-transcribe 落到本机隔离目录、转写后即删，全程不联网。 */
const AI_VOICE_LIMIT_KEY = 'mini-browser.voice-limit.v1';
const AI_VOICE_LIMITS = [60, 90, 180, 300]; // 录音时长档位（秒）

function aiVoiceLimitSec() {
  const v = Number(localStorage.getItem(AI_VOICE_LIMIT_KEY));
  return AI_VOICE_LIMITS.includes(v) ? v : 90;
}
function aiVoiceTitle() {
  return '语音输入（本机转写，不联网）· 上限 ' + aiVoiceLimitSec() + ' 秒，右键调整';
}
function cycleAiVoiceLimit() {
  const i = AI_VOICE_LIMITS.indexOf(aiVoiceLimitSec());
  const next = AI_VOICE_LIMITS[(i + 1) % AI_VOICE_LIMITS.length];
  try {
    localStorage.setItem(AI_VOICE_LIMIT_KEY, String(next));
  } catch (_) {}
  for (const el of document.querySelectorAll('.ai-voice-mic')) el.title = aiVoiceTitle();
  toast('录音上限已设为 ' + next + ' 秒（右键可继续切换）');
}

const aiVoiceState = {
  active: false,
  which: '',
  btn: null,
  input: null,
  stream: null,
  ctx: null,
  analyser: null,
  buf: null,
  raf: 0,
  recorder: null,
  chunks: [],
  baseText: '',
  timer: 0,
  transcribing: false,
  heardSpeech: false, // 是否检测到过声音（避免刚开始的静音误触自动断句）
  silenceMs: 0, // 连续静音累计毫秒
  lastTickAt: 0,
};

function aiVoiceParts(which) {
  return which === 'hero'
    ? { input: $('aiHeroInput'), btn: $('aiHeroMic') }
    : { input: $('aiChatInput'), btn: $('aiChatMic') };
}

function aiVoiceReset() {
  const s = aiVoiceState;
  s.active = false;
  if (s.raf) cancelAnimationFrame(s.raf);
  if (s.timer) clearTimeout(s.timer);
  s.raf = 0;
  s.timer = 0;
  if (s.recorder) {
    try {
      s.recorder.onstop = null;
      if (s.recorder.state !== 'inactive') s.recorder.stop();
    } catch (_) {}
    s.recorder = null;
  }
  s.chunks = [];
  if (s.stream) {
    for (const track of s.stream.getTracks()) track.stop();
    s.stream = null;
  }
  if (s.ctx) {
    try {
      void s.ctx.close();
    } catch (_) {}
    s.ctx = null;
  }
  for (const el of document.querySelectorAll('.ai-voice-mic.on')) {
    el.classList.remove('on');
    el.setAttribute('aria-pressed', 'false');
    el.style.removeProperty('--ai-voice-level');
    for (const bar of el.querySelectorAll('.ai-voice-bars i'))
      bar.style.removeProperty('transform');
  }
  s.btn = null;
  s.input = null;
  s.which = '';
}

function aiVoiceTick() {
  const s = aiVoiceState;
  if (!s.active || !s.analyser) return;
  s.analyser.getByteTimeDomainData(s.buf);
  let sum = 0;
  for (let i = 0; i < s.buf.length; i++) {
    const v = (s.buf[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / s.buf.length);
  const level = Math.min(1, rms * 7);
  // C：静音自动断句——听到过声音后连续静音 2.2 秒就自动转写，省去手动点停。
  const now = performance.now();
  const dt = s.lastTickAt ? Math.min(120, now - s.lastTickAt) : 0;
  s.lastTickAt = now;
  if (level > 0.06) {
    s.heardSpeech = true;
    s.silenceMs = 0;
  } else if (s.heardSpeech) {
    s.silenceMs += dt;
  }
  if (s.btn) s.btn.style.setProperty('--ai-voice-level', level.toFixed(3));
  const bars = s.btn ? s.btn.querySelectorAll('.ai-voice-bars i') : [];
  bars.forEach((bar, i) => {
    const wobble = 0.78 + 0.22 * Math.sin(performance.now() / (120 + i * 37) + i * 1.7);
    const scale = 0.28 + level * (0.72 - i * 0.06) * wobble;
    bar.style.transform = 'scaleY(' + Math.max(0.22, scale).toFixed(3) + ')';
  });
  if (s.silenceMs >= 2200) {
    void stopAiVoice(true);
    return; // stopAiVoice 会 cancel rAF，这里不再续帧
  }
  s.raf = requestAnimationFrame(aiVoiceTick);
}

async function startAiVoice(which) {
  const { input, btn } = aiVoiceParts(which);
  if (!input || !btn || aiVoiceState.active || aiVoiceState.transcribing) return;
  if (!window.omnibox || typeof omni.aiChatVoiceTranscribe !== 'function') {
    toast('本机转写通道不可用，请在桌面端使用');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('无法访问麦克风：当前环境不提供录音能力');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    const name = String(e?.name || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError')
      toast('麦克风被拒绝：请在系统设置里允许本应用使用麦克风，再点一次');
    else if (name === 'NotFoundError' || name === 'DevicesNotFoundError')
      toast('没有检测到麦克风设备，请接入后重试');
    else if (name === 'NotReadableError' || name === 'TrackStartError')
      toast('麦克风被其它程序占用，关闭后重试');
    else toast('麦克风无法使用：' + (e?.message || String(e)));
    return;
  }
  const s = aiVoiceState;
  s.active = true;
  s.heardSpeech = false;
  s.silenceMs = 0;
  s.lastTickAt = 0;
  s.which = which;
  s.input = input;
  s.btn = btn;
  s.stream = stream;
  s.baseText = (input.value || '').replace(/\s+$/, '');
  s.chunks = [];
  btn.classList.add('on');
  btn.setAttribute('aria-pressed', 'true');
  btn.title = '结束并转写';
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    s.ctx = new AC();
    const src = s.ctx.createMediaStreamSource(stream);
    s.analyser = s.ctx.createAnalyser();
    s.analyser.fftSize = 256;
    s.buf = new Uint8Array(s.analyser.fftSize);
    src.connect(s.analyser);
    if (s.ctx.state === 'suspended') void s.ctx.resume();
    aiVoiceTick();
  } catch (_) {
    // 拿不到频谱就只录音，波形退化为静态呼吸
  }
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  const mime =
    types.find((t) => {
      try {
        return MediaRecorder.isTypeSupported(t);
      } catch (_) {
        return false;
      }
    }) || '';
  try {
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) s.chunks.push(e.data);
    };
    rec.start(250);
    s.recorder = rec;
  } catch (e) {
    toast('录音启动失败：' + (e?.message || String(e)));
    aiVoiceReset();
    return;
  }
  const limitSec = aiVoiceLimitSec();
  s.timer = setTimeout(() => {
    if (aiVoiceState.active) void stopAiVoice(true);
  }, limitSec * 1000);
  toast('正在听… 停顿 2 秒自动转写，最长 ' + limitSec + ' 秒（全程本机）');
}

function aiVoiceBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const out = String(reader.result || '');
      const i = out.indexOf(',');
      resolve(i >= 0 ? out.slice(i + 1) : out);
    };
    reader.onerror = () => reject(reader.error || new Error('音频读取失败'));
    reader.readAsDataURL(blob);
  });
}

async function stopAiVoice(auto = false) {
  const s = aiVoiceState;
  if (!s.active || s.transcribing) return;
  s.transcribing = true;
  const input = s.input;
  const baseText = s.baseText;
  const rec = s.recorder;
  if (s.raf) cancelAnimationFrame(s.raf);
  if (s.timer) clearTimeout(s.timer);
  s.raf = 0;
  s.timer = 0;
  if (rec) {
    try {
      if (rec.state !== 'inactive') rec.stop();
    } catch (_) {}
  }
  for (const el of document.querySelectorAll('.ai-voice-mic.on')) {
    el.classList.remove('on');
    el.setAttribute('aria-pressed', 'false');
    for (const bar of el.querySelectorAll('.ai-voice-bars i'))
      bar.style.removeProperty('transform');
  }
  if (rec && rec.state !== 'inactive') {
    await new Promise((resolve) => {
      const done = () => resolve();
      rec.addEventListener('stop', done, { once: true });
      setTimeout(done, 1200);
    });
  }
  const blob = new Blob(s.chunks, { type: (s.chunks[0] && s.chunks[0].type) || 'audio/webm' });
  aiVoiceReset();
  s.transcribing = false;
  if (!blob.size) {
    toast(auto ? '语音输入已结束（未检测到声音）' : '没有录到声音，请重试');
    return;
  }
  toast('正在本机转写，稍等…');
  try {
    const audio = await aiVoiceBlobToBase64(blob);
    const r = await omni.aiChatVoiceTranscribe({ audio, mime: blob.type });
    if (!r || r.ok === false) {
      toast('本地转写失败：' + String(r?.error || '未知错误'));
      return;
    }
    const text = String(r.text || '').trim();
    if (!text) {
      toast('没听清内容，请再说一次');
      return;
    }
    if (input && input.isConnected) {
      const joined = (baseText ? baseText + ' ' : '') + text;
      input.value = joined;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      try {
        input.setSelectionRange(joined.length, joined.length);
      } catch (_) {}
      input.focus({ preventScroll: true });
    }
    toast('已转写（本机完成，未联网）');
  } catch (e) {
    toast('本地转写出错：' + (e?.message || String(e)));
  }
}

function toggleAiVoice(which) {
  if (aiVoiceState.transcribing) return;
  if (aiVoiceState.active) {
    if (aiVoiceState.which === which) void stopAiVoice();
    else {
      aiVoiceReset();
      void startAiVoice(which);
    }
  } else {
    void startAiVoice(which);
  }
}

function syncAiChatComposer() {
  const send = $('aiChatSend');
  if (send) {
    send.textContent = aiChatRunning ? '■' : '↑';
    send.title = aiChatRunning ? '停止生成' : '发送';
    send.setAttribute('aria-label', send.title);
    send.classList.toggle('danger', aiChatRunning);
  }
  const pauseBtn = $('aiChatPause');
  if (pauseBtn) {
    // 暂停按钮在任意对话有任务在跑时出现（工作/普通对话皆可）；暂停中点它 = 继续
    // 普通对话也能暂停：流式文字暂存，点继续补发；点发送键 ■ 则停止丢弃暂存。
    pauseBtn.hidden = !aiChatRunning;
    pauseBtn.textContent = aiChatPaused ? '▶' : '❚❚';
    pauseBtn.title = aiChatPaused ? '继续生成' : '暂停生成（文字暂存，可继续或停止）';
    pauseBtn.setAttribute('aria-label', pauseBtn.title);
    pauseBtn.classList.toggle('on', aiChatPaused);
  }
  const pageT = $('aiChatPageToggle');
  if (pageT) pageT.classList.toggle('on', aiChatWithPage);
  // 与 AI 驾驶模式硬互斥：驾驶模式开启时不能从聊天侧再驱动同一动作层
  const driving = !!(agentStateCache && agentStateCache.enabled);
  const workTitle = driving
    ? '先关闭 AI 驾驶模式，再开启聊天工作模式'
    : aiChatWork
      ? '工作模式已开启：AI 可以直接操作当前网页（每一步都会显示在聊天流里）'
      : '工作模式：开启后 AI 可以帮你操作浏览器（点击/输入/滚动等）';
  for (const workT of [$('aiChatWorkToggle'), $('rtWorkToggle')]) {
    if (!workT) continue;
    workT.disabled = driving;
    workT.classList.toggle('on', aiChatWork);
    workT.title = workTitle;
  }
  // 工作模式下点亮蒸馏按钮，提示这次会话的操作经验可沉淀。
  $('aiDistillToggle')?.classList.toggle('on', aiChatWork);
  // S12b：联网开关独立于工作模式，普通对话也能用；状态由主进程配置持久化。
  const webT = $('aiChatWebToggle');
  if (webT) {
    webT.classList.toggle('on', aiChatWebEnabled);
    webT.setAttribute('aria-pressed', aiChatWebEnabled ? 'true' : 'false');
    webT.title = aiChatWebEnabled
      ? '联网已开启：AI 可用白名单检索与正文抓取（只发查询词）'
      : '联网已关闭：AI 不会发出任何网络请求；点击开启';
  }
  // S6：工作空间条上的快捷开关与底部工作模式保持同一状态
  const wsWork = $('aiWorkspaceWork');
  if (wsWork) {
    wsWork.disabled = driving;
    wsWork.classList.toggle('on', aiChatWork);
    wsWork.textContent = aiChatWork ? '工作模式已开' : '开启工作模式';
    wsWork.title = workTitle;
  }
  // P3：状态从任何路径变化（会话加载、驾驶模式互斥关闭）时都让命令面板跟随，
  // 仅在开关状态翻转时拉取，避免每次 composer 同步都打 IPC。
  if (aiCliPanelShown !== aiChatWork) {
    aiCliPanelShown = aiChatWork;
    void renderAiCliPanel();
  }
  syncAiChatMotionState();
}

/** 配置区：一行显示当前模型；展开后可切换已存密钥的连接、自动/手动选模型 */
function renderAiChatConfig(cfg) {
  aiChatCfgCache = cfg || aiChatCfgCache;
  // S12b：联网开关状态跟随主进程配置（默认关），面板未打开时同步函数自带 DOM 守卫
  if (cfg && typeof cfg.webSearchEnabled === 'boolean') aiChatWebEnabled = cfg.webSearchEnabled;
  if (typeof syncAiChatComposer === 'function') syncAiChatComposer();
  // 单测会把本函数抠到隔离沙箱里跑，缺失的 DOM 同步钩子要可降级
  if (typeof syncAiHeroModel === 'function') syncAiHeroModel();
  const c = aiChatCfgCache || {};
  const box = $('aiChatCfg');
  if (!box) return;
  const esc = (v) => escapeHtml(String(v == null ? '' : v));
  const conns = Array.isArray(c.connections) ? c.connections : [];
  const providers = Array.isArray(c.providers) ? c.providers : [];
  const presets = Array.isArray(c.presets) ? c.presets : [];
  const active = conns.find((x) => x.id === c.activeId) || null;
  const modeText = (x) => (x && x.modelMode === 'manual' ? '手动' : '自动');
  const modelNote = (id) => {
    const m = (active?.models || []).find((x) => x.id === id);
    if (m?.note) return m.note;
    const p = presets.find((x) => x.model === id);
    return p?.note || '自定义模型名：请确认该端点支持此 ID。';
  };
  const setErr = (msg) => {
    const el = $('aiCfgErr');
    if (el) el.textContent = msg || '';
  };
  const apply = async (patch, collapse) => {
    setErr('');
    if (!window.omnibox || typeof omni.aiChatConfigSet !== 'function') {
      setErr('Web 演示：模型配置仅在桌面端可用');
      return false;
    }
    try {
      const r = await omni.aiChatConfigSet(patch);
      if (!r || r.ok === false) {
        setErr((r && r.error) || '保存失败');
        return false;
      }
      if (collapse) delete box.dataset.collapsed;
      else box.dataset.collapsed = '0';
      renderAiChatConfig(r.state);
      return true;
    } catch (e) {
      setErr(String(e?.message || e));
      return false;
    }
  };

  // 未配置态：先给一行摘要，不把整张配置表糊在对话区上
  if (!c.ready && !conns.length && box.dataset.collapsed !== '0') {
    box.innerHTML =
      '<div class="ai-cfg-line">' +
      '<span class="ai-cfg-ok">●</span>' +
      '<button class="ai-cfg-pick" id="aiCfgPick" type="button" title="点击接入自己的模型端点">' +
      '<span class="ai-cfg-model">未配置模型 · 点击接入</span>' +
      '<span class="ai-cfg-chev">▾</span>' +
      '</button>' +
      '<button class="btn ghost" id="aiChatCfgEdit" type="button">设置</button>' +
      '</div>';
    const open = () => {
      box.dataset.collapsed = '0';
      renderAiChatConfig(c);
    };
    $('aiCfgPick').addEventListener('click', open);
    $('aiChatCfgEdit').addEventListener('click', open);
    return;
  }

  // 收起态：点模型名直接展开列表，切换已存密钥的连接只需一次点击
  if (c.ready && box.dataset.collapsed !== '0') {
    box.innerHTML =
      '<div class="ai-cfg-line">' +
      '<span class="ai-cfg-ok">●</span>' +
      '<button class="ai-cfg-pick" id="aiCfgPick" type="button" title="点击切换已保存的模型（无需重填密钥）">' +
      '<span class="ai-cfg-model">' +
      esc((active ? active.label + ' · ' : '') + (c.model || '')) +
      '</span>' +
      '<span class="ai-cfg-mode-tag">' +
      modeText(active) +
      '</span>' +
      '<span class="ai-cfg-key">' +
      esc(c.maskedKey || '') +
      '</span>' +
      '<span class="ai-cfg-chev">▾</span>' +
      '</button>' +
      '<button class="btn ghost" id="aiChatCfgEdit" type="button">设置</button>' +
      '</div>';
    const open = () => {
      box.dataset.collapsed = '0';
      renderAiChatConfig(c);
    };
    $('aiCfgPick').addEventListener('click', open);
    $('aiChatCfgEdit').addEventListener('click', open);
    return;
  }

  const connList = conns.length
    ? conns
        .map(
          (x) =>
            '<div class="ai-cfg-conn' +
            (x.id === c.activeId ? ' active' : '') +
            '" data-id="' +
            esc(x.id) +
            '">' +
            '<button class="ai-cfg-conn-use" data-use="' +
            esc(x.id) +
            '" type="button" title="切换到这条连接（密钥已保存）">' +
            '<span class="ai-cfg-conn-name">' +
            esc(x.label) +
            '</span>' +
            '<span class="ai-cfg-conn-meta">' +
            esc(x.model) +
            ' · ' +
            modeText(x) +
            ' · ' +
            esc(x.hasKey ? x.maskedKey || '已保存密钥' : '未填 Key') +
            (x.keyId ? ' · ID ' + esc(x.keyId.slice(0, 8)) : '') +
            '</span>' +
            '</button>' +
            '<button class="ai-cfg-conn-del" data-del="' +
            esc(x.id) +
            '" type="button" title="删除这条连接">×</button>' +
            '</div>',
        )
        .join('')
    : '<div class="ai-cfg-empty">还没有保存的模型连接，在下方添加。</div>';

  let modelRows = '';
  if (active) {
    const models = Array.isArray(active.models) ? active.models : [];
    const autoMode = active.modelMode !== 'manual';
    const opts =
      models
        .map(
          (m) =>
            '<option value="' +
            esc(m.id) +
            '"' +
            (m.id === active.model ? ' selected' : '') +
            '>' +
            esc(m.label || m.id) +
            '</option>',
        )
        .join('') + '<option value="__custom__">自定义模型名…</option>';
    modelRows =
      '<div class="ai-cfg-models">' +
      '<div class="ai-cfg-subhead">当前连接 · <b>' +
      esc(active.label) +
      '</b></div>' +
      '<div class="ai-cfg-mode">' +
      '<button class="ai-cfg-mode-btn' +
      (autoMode ? ' on' : '') +
      '" data-mode="auto" type="button">自动选择</button>' +
      '<button class="ai-cfg-mode-btn' +
      (autoMode ? '' : ' on') +
      '" data-mode="manual" type="button">手动选择</button>' +
      '</div>' +
      '<div class="ai-cfg-mode-note">自动 = 用该服务推荐档（智谱优先免费、DeepSeek 优先快省）；手动 = 同一 Key 下按任务挑模型，下方附适用场景。切换即时保存。</div>' +
      '<div class="ai-cfg-auto" style="display:' +
      (autoMode ? 'flex' : 'none') +
      '">' +
      '<label>自动使用的模型<input id="aiCfgAutoModel" type="text" spellcheck="false" value="' +
      esc(active.autoModel || active.model || '') +
      '"></label>' +
      '<button class="btn ghost" id="aiCfgApplyAuto" type="button">应用</button>' +
      '</div>' +
      '<div class="ai-cfg-manual" style="display:' +
      (autoMode ? 'none' : 'flex') +
      '">' +
      '<select id="aiCfgModelSelect">' +
      opts +
      '</select>' +
      '<input id="aiCfgModelCustom" type="text" spellcheck="false" placeholder="自定义模型名" style="display:none">' +
      '<button class="btn ghost" id="aiCfgApplyModel" type="button">应用</button>' +
      '</div>' +
      '<div class="ai-cfg-model-note" id="aiCfgModelNote">' +
      esc(modelNote(active.model)) +
      '</div>' +
      '</div>';
  }

  box.innerHTML =
    '<div class="ai-cfg-form">' +
    '<div class="ai-cfg-head"><span>模型与密钥</span><span class="ai-cfg-hint">点连接即可切换</span></div>' +
    '<div class="ai-cfg-conns">' +
    connList +
    '</div>' +
    modelRows +
    '<div class="ai-cfg-add">' +
    '<div class="ai-cfg-subhead">添加模型服务（每个服务单独保存密钥）</div>' +
    '<div class="ai-cfg-preset-list">' +
    providers
      .map(
        (p) =>
          '<button class="ai-cfg-preset" type="button" data-provider="' +
          esc(p.id) +
          '" data-endpoint="' +
          esc(p.endpoint) +
          '" data-model="' +
          esc(p.autoModel) +
          '" data-note="' +
          esc(p.note || '') +
          '" title="' +
          esc(p.note || '') +
          '">' +
          esc(p.label) +
          '</button>',
      )
      .join('') +
    '</div>' +
    '<div class="ai-cfg-preset-note" id="aiCfgPresetNote"></div>' +
    '<label>API 地址<input id="aiCfgEndpoint" type="text" spellcheck="false" placeholder="https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1" value=""></label>' +
    '<label>自动 / 默认模型<input id="aiCfgModel" type="text" spellcheck="false" placeholder="deepseek-chat / qwen2.5:7b …" value=""></label>' +
    '<label>其他模型（逗号分隔，可选）<input id="aiCfgModelsInput" type="text" spellcheck="false" placeholder="deepseek-reasoner, 其他模型名"></label>' +
    '<label>API Key<input id="aiCfgKey" type="password" spellcheck="false" placeholder="sk-…（本机回环服务可留空）" value=""></label>' +
    '<div class="ai-cfg-actions">' +
    '<button class="btn primary" id="aiCfgAddSave" type="button">添加连接</button>' +
    '<button class="btn ghost" id="aiCfgDone" type="button">收起</button>' +
    '<span class="ai-cfg-err" id="aiCfgErr"></span>' +
    '</div>' +
    '</div>' +
    '<div class="ai-cfg-note">同一个 Key 能接多个模型：自动用推荐档，手动由你指定。切换连接或模式都不用重新填 Key；' +
    'Key 只存本机加密保险库，不会出现在聊天内容里。价格与模型名以各平台官网为准。</div>' +
    '</div>';

  const done = $('aiCfgDone');
  if (done)
    done.addEventListener('click', () => {
      delete box.dataset.collapsed;
      renderAiChatConfig(c);
    });
  box.querySelectorAll('[data-use]').forEach((btn) => {
    btn.addEventListener('click', () => void apply({ activeId: btn.dataset.use }));
  });
  box.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.del;
      const conn = conns.find((x) => x.id === id);
      if (!window.confirm('删除连接「' + (conn ? conn.label : id) + '」？密钥密文仍会保留在本机。'))
        return;
      void apply({ removeConnectionId: id });
    });
  });
  if (active) {
    box.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => void apply({ connection: { id: active.id, modelMode: btn.dataset.mode } }),
      );
    });
    const applyAuto = $('aiCfgApplyAuto');
    if (applyAuto)
      applyAuto.addEventListener('click', () => {
        const v = $('aiCfgAutoModel').value.trim();
        if (!v) return setErr('请填写自动使用的模型名');
        void apply({ connection: { id: active.id, autoModel: v } });
      });
    const applyModel = $('aiCfgApplyModel');
    if (applyModel)
      applyModel.addEventListener('click', () => {
        const sel = $('aiCfgModelSelect');
        const chosen = sel ? sel.value : '';
        const v = chosen === '__custom__' || !chosen ? $('aiCfgModelCustom').value.trim() : chosen;
        if (!v) return setErr('请选择或填写模型名');
        const models = (active.models || []).filter((m) => m.id !== v);
        models.push({ id: v, label: v, note: '自定义' });
        void apply({ connection: { id: active.id, modelMode: 'manual', model: v, models } });
      });
    const select = $('aiCfgModelSelect');
    if (select)
      select.addEventListener('change', () => {
        const custom = $('aiCfgModelCustom');
        if (custom) custom.style.display = select.value === '__custom__' ? '' : 'none';
        const noteEl = $('aiCfgModelNote');
        if (noteEl)
          noteEl.textContent =
            select.value === '__custom__'
              ? '自定义模型名：请确认该端点支持此 ID。'
              : modelNote(select.value);
      });
  }

  let pickedProvider = null;
  box.querySelectorAll('.ai-cfg-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ep = $('aiCfgEndpoint');
      const model = $('aiCfgModel');
      const list = $('aiCfgModelsInput');
      if (ep) ep.value = btn.dataset.endpoint || '';
      if (model) model.value = btn.dataset.model || '';
      pickedProvider = providers.find((x) => x.id === btn.dataset.provider) || null;
      if (list && pickedProvider)
        list.value = (pickedProvider.models || [])
          .map((m) => m.id)
          .filter((id) => id !== pickedProvider.autoModel)
          .join(', ');
      const noteEl = $('aiCfgPresetNote');
      if (noteEl) noteEl.textContent = btn.dataset.note || '';
      setErr('');
    });
  });
  const addSave = $('aiCfgAddSave');
  if (addSave)
    addSave.addEventListener('click', () => {
      const endpoint = $('aiCfgEndpoint').value.trim();
      const autoModel = $('aiCfgModel').value.trim();
      const others = $('aiCfgModelsInput')
        .value.split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const key = $('aiCfgKey').value;
      if (!endpoint) return setErr('请填写 API 地址');
      if (!autoModel) return setErr('请填写自动 / 默认模型名');
      const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(
        endpoint,
      );
      if (!key && !loopback) return setErr('请填写 API Key（本机回环服务可留空）');
      const ids = [...new Set([autoModel, ...others])];
      const models = ids.map((id) => {
        const pm = presets.find((p) => p.model === id);
        return { id, label: pm ? pm.short || pm.label : id, note: pm ? pm.note : '' };
      });
      const id = 'p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      void apply(
        {
          connection: {
            id,
            label: pickedProvider ? pickedProvider.label : autoModel,
            endpoint,
            apiKey: key,
            modelMode: 'auto',
            autoModel,
            model: autoModel,
            models,
          },
          activeId: id,
        },
        true,
      );
    });
}

/* ---- @ 引用本机文件 / 文件夹 ---- */

function aiRefLabel(ref) {
  if (!ref) return '';
  if (ref.kind === 'folder' && Array.isArray(ref.files)) {
    const kb = Math.round((ref.bytes || 0) / 1024);
    return (ref.name || ref.path) + ' · ' + ref.files.length + ' 个文本 · ' + kb + ' KB';
  }
  return ref.name || ref.path || '';
}

/** 把已引用的资料渲染成可单独移除的胶囊（与截图里的文件路径 chip 同款） */
function renderAiChatRefs() {
  const box = $('aiChatRefs');
  if (!box) return;
  box.textContent = '';
  box.hidden = !aiChatRefs.length;
  for (let i = 0; i < aiChatRefs.length; i++) {
    const ref = aiChatRefs[i];
    const chip = document.createElement('span');
    chip.className = 'ai-ref' + (ref.error ? ' error' : '');
    chip.title = ref.path + (ref.error ? ' · ' + ref.error : '');
    const icon = document.createElement('span');
    icon.className = 'ai-ref__icon';
    icon.textContent = ref.kind === 'folder' ? '▣' : '▤';
    const name = document.createElement('span');
    name.className = 'ai-ref__name';
    name.textContent = aiRefLabel(ref);
    const path = document.createElement('small');
    path.className = 'ai-ref__path';
    path.textContent = ref.path;
    // P7：单个本地文件可在结果区预览 / 编辑，写回前由主进程做白名单与备份校验
    let view = null;
    if (ref.kind === 'file') {
      view = document.createElement('button');
      view.type = 'button';
      view.className = 'ai-ref__view';
      view.textContent = '预览';
      view.setAttribute('aria-label', '预览并编辑 ' + aiRefLabel(ref));
      view.addEventListener('click', (e) => {
        e.stopPropagation();
        void openAiFileView(ref.path);
      });
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ai-ref__del';
    del.setAttribute('aria-label', '移除引用 ' + aiRefLabel(ref));
    del.textContent = '×';
    del.addEventListener('click', async () => {
      // 同步主进程白名单：否则 @ 提及的「最近使用」仍列出这份已移除的资料。
      if (window.omnibox && typeof omni.aiChatLocalRemove === 'function') {
        try {
          await omni.aiChatLocalRemove(ref.path);
        } catch (_) {
          // 主进程清理失败也要让渲染层移除，避免这张胶囊卡住删不掉。
        }
      }
      const at = aiChatRefs.findIndex((r) => r.path === ref.path);
      if (at >= 0) aiChatRefs.splice(at, 1);
      renderAiChatRefs();
    });
    const parts = [icon, name, path];
    if (view) parts.push(view);
    parts.push(del);
    chip.append(...parts);
    box.appendChild(chip);
  }
}

/* ---- S6 工作空间：选一个文件夹，AI 先定位后按文件读取 ---- */

function applyAiWorkspace(workspace) {
  aiWorkspace = workspace || null;
  renderAiWorkspaceBar();
  if (aiMentionOpen) renderAiMentionList();
}

function renderAiWorkspaceBar() {
  const bar = $('aiWorkspaceBar');
  if (!bar) return;
  bar.hidden = !aiWorkspace;
  if (!aiWorkspace) return;
  const name = $('aiWorkspaceName');
  const meta = $('aiWorkspaceMeta');
  if (name) {
    name.textContent = aiWorkspace.path;
    name.title = aiWorkspace.path;
  }
  if (meta) {
    const kb = Math.round((aiWorkspace.bytes || 0) / 1024);
    meta.textContent =
      (aiWorkspace.files || 0) +
      ' 个文件 · ' +
      kb +
      ' KB' +
      (aiWorkspace.truncated ? ' · 索引未列全' : '');
  }
  syncAiChatComposer();
}

async function refreshAiWorkspace() {
  if (!window.omnibox || typeof omni.aiChatWorkspaceInfo !== 'function') return;
  try {
    const r = await omni.aiChatWorkspaceInfo();
    applyAiWorkspace(r && r.workspace);
  } catch (_) {
    applyAiWorkspace(null);
  }
}

async function chooseAiWorkspace(path) {
  if (!window.omnibox) {
    toast('Web 演示：工作空间仅在桌面端可用');
    return;
  }
  try {
    const r = path
      ? await omni.aiChatWorkspaceSet(path)
      : await omni.aiChatWorkspacePick();
    if (r && r.canceled) return;
    if (!r || r.ok === false) {
      toast('设置失败：' + String(r?.error || '路径不可用'));
      return;
    }
    applyAiWorkspace(r.workspace);
    toast('工作空间已就绪：AI 会按文件名定位后再读，不会整夹扫读');
  } catch (e) {
    toast('设置失败：' + String(e?.message || e));
  }
}

async function clearAiWorkspace() {
  if (!window.omnibox || typeof omni.aiChatWorkspaceClear !== 'function') return;
  try {
    await omni.aiChatWorkspaceClear();
    applyAiWorkspace(null);
    toast('工作空间已清除');
  } catch (e) {
    toast('清除失败：' + String(e?.message || e));
  }
}

/** 路径输入行复用给「引用」和「设工作空间」两种意图，避免两套几乎相同的输入框 */
function showAiMentionPath(mode) {
  aiMentionPathMode = mode === 'workspace' ? 'workspace' : 'ref';
  const row = $('aiMentionPathRow');
  const input = $('aiMentionPath');
  if (row) row.hidden = false;
  if (input) {
    input.placeholder =
      aiMentionPathMode === 'workspace'
        ? '粘贴文件夹完整路径，回车设为工作空间'
        : '粘贴文件或文件夹完整路径，回车引用';
    input.focus({ preventScroll: true });
  }
}

/** 读取一条本地引用。路径白名单与字节上限在主进程校验，渲染层只拿结果。 */
async function addAiChatRef(entry) {
  if (!entry || !entry.path) return;
  if (aiChatRefs.length >= 8) {
    toast('一次最多引用 8 项本地资料');
    return;
  }
  if (aiChatRefs.some((r) => r.path === entry.path)) {
    toast('这份资料已经在引用里了');
    return;
  }
  const ref = { kind: entry.kind, name: entry.name, path: entry.path };
  aiChatRefs.push(ref);
  renderAiChatRefs();
  closeAiMention();
  if (!window.omnibox || typeof omni.aiChatLocalRead !== 'function') return;
  try {
    const r = await omni.aiChatLocalRead(entry.path);
    if (r && r.ok) Object.assign(ref, r);
    else ref.error = (r && r.error) || '读取失败';
  } catch (e) {
    ref.error = String(e?.message || e);
  }
  renderAiChatRefs();
}

/** @ 弹出层：搜索 + 收藏 + 上传本地文件 + 选择本地文件夹 + 最近使用 */
async function openAiMention() {
  const box = $('aiMention');
  if (!box) return;
  aiMentionOpen = true;
  box.hidden = false;
  aiMentionPathMode = 'ref';
  const pathRow = $('aiMentionPathRow');
  if (pathRow) pathRow.hidden = true;
  renderAiMentionList();
  const search = $('aiMentionSearch');
  if (search) {
    search.value = '';
    search.focus({ preventScroll: true });
  }
  if (window.omnibox && typeof omni.aiChatLocalList === 'function') {
    try {
      const r = await omni.aiChatLocalList();
      aiMentionListCache = (r && r.items) || [];
      renderAiMentionList();
    } catch (e) {
      aiMentionListCache = [];
    }
  }
}

function closeAiMention() {
  aiMentionOpen = false;
  const box = $('aiMention');
  if (box) box.hidden = true;
}

function renderAiMentionList() {
  const list = $('aiMentionList');
  if (!list) return;
  const q = ($('aiMentionSearch')?.value || '').trim().toLowerCase();
  list.textContent = '';
  const actions = [
    { key: 'fav', icon: '☆', text: '收藏', note: '本机收藏夹为空', disabled: true },
    { key: 'file', icon: '▤', text: '上传本地文件', note: '读取文本内容，最多 96 KB' },
    { key: 'folder', icon: '▣', text: '选择本地文件夹', note: '读取夹内文本，累计 192 KB 内' },
    ...(aiWorkspace
      ? [
          {
            key: 'workspace-current',
            icon: '◫',
            text: '当前工作区：' + String(aiWorkspace.name || '已授权目录').slice(0, 28),
            note: '引用已授权工作空间，正文仍由主进程只读读取',
          },
        ]
      : []),
    { key: 'workspace', icon: '◫', text: '设为工作空间…', note: 'AI 按文件名定位后只读相关文件' },
    {
      key: 'workspace-path',
      icon: '⌁',
      text: '按路径设工作空间…',
      note: '对话框选不了时，粘贴完整目录',
    },
    { key: 'path', icon: '⌁', text: '按路径引用…', note: '对话框选不了时，粘贴完整路径' },
  ];
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-mention__item' + (a.disabled ? ' disabled' : '');
    btn.dataset.action = a.key;
    btn.disabled = !!a.disabled;
    btn.title = a.note;
    btn.innerHTML =
      '<span class="ai-mention__ico">' +
      a.icon +
      '</span><span class="ai-mention__text">' +
      a.text +
      '</span><small>' +
      a.note +
      '</small>';
    list.appendChild(btn);
  }
  const items = (aiMentionListCache || []).filter(
    (x) =>
      !q ||
      String(x.name + ' ' + x.path)
        .toLowerCase()
        .includes(q),
  );
  if (items.length) {
    const head = document.createElement('div');
    head.className = 'ai-mention__group';
    head.textContent = '最近使用';
    list.appendChild(head);
  }
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-mention__item';
    btn.dataset.path = item.path;
    btn.innerHTML =
      '<span class="ai-mention__ico">▣</span>' +
      '<span class="ai-mention__text">' +
      escapeHtml(item.name) +
      '</span><small>' +
      escapeHtml(item.path) +
      '</small>';
    list.appendChild(btn);
  }
  if (!items.length && q) {
    const empty = document.createElement('div');
    empty.className = 'ai-mention__empty';
    empty.textContent = '没有匹配的本机文件夹';
    list.appendChild(empty);
  }
}

/** 抽屉面板：配置区 + 快捷指令 + 聊天流 + 输入条 */
function renderAiChatPanel(body) {
  body.innerHTML =
    '<div class="ai-shell">' +
    '<aside class="ai-history" id="aiHistory" aria-label="对话历史">' +
    '<div class="ai-history__head">' +
    '<span class="ai-history__mark" aria-hidden="true">◈</span>' +
    '<b id="aiHistoryHeading">会话</b>' +
    '<button class="icon-btn ai-history__fold" id="aiSideFold" type="button" title="收起对话列表" aria-label="收起对话列表">‹</button>' +
    '<button class="icon-btn" id="aiChatClose" type="button" title="关闭" aria-label="关闭">×</button>' +
    '</div>' +
    '<div class="ai-workspace-switch" role="tablist" aria-label="AI 工作区视图">' +
    '<button class="ai-workspace-tab on" type="button" data-ai-workspace="chat" role="tab" aria-selected="true">会话</button>' +
    '<button class="ai-workspace-tab" type="button" data-ai-workspace="groups" role="tab" aria-selected="false">AI 项目群</button>' +
    // V5d：只读聚合视图（标签组 / 资料 / 笔记 / 任务 / 输出），数据全部来自既有通道
    '<button class="ai-workspace-tab" type="button" data-ai-workspace="workspace" role="tab" aria-selected="false">工作区</button>' +
    '<i class="ai-seg-ink" aria-hidden="true"></i>' +
    '</div>' +
    '<div class="ai-history__tabs" id="aiHistoryTabs">' +
    '<button class="ai-history__tab" type="button" data-ai-scope="cloud"><span aria-hidden="true">☁</span> 云端</button>' +
    '<button class="ai-history__tab" type="button" data-ai-scope="local"><span aria-hidden="true">▣</span> 本地</button>' +
    '<i class="ai-seg-ink" aria-hidden="true"></i>' +
    '</div>' +
    '<div class="ai-history__tools" id="aiHistoryTools">' +
    '<input id="aiHistorySearch" type="search" placeholder="搜索历史记录…" aria-label="搜索对话历史">' +
    '<select id="aiHistoryStatus" aria-label="按任务状态筛选">' +
    '<option value="">全部状态</option>' +
    Object.entries(AI_TASK_STATUS_LABELS)
      .map(([v, label]) => '<option value="' + v + '">' + label + '</option>')
      .join('') +
    '</select>' +
    '<button class="icon-btn ai-history__trash" id="aiHistoryTrash" type="button" title="清空全部本地对话" aria-label="清空全部本地对话">⌫</button>' +
    '<button class="ai-history__add" id="aiHistoryAdd" type="button" title="新建对话" aria-label="新建对话">+</button>' +
    '</div>' +
    '<div class="ai-history__scope" id="aiHistoryScope">本地对话</div>' +
    // 新一轮 P0-B：分组管理条（新建分组）+ 三段列表容器（置顶/最近/分组）
    '<div class="ai-task-tools" id="aiTaskTools">' +
    '<button class="ai-task-group-add" id="aiTaskGroupAdd" type="button" title="新建任务分组">＋ 新建分组</button>' +
    '</div>' +
    '<div class="ai-history__list ai-task-sections" id="aiTaskSections" hidden></div>' +
    '<div class="ai-history__list" id="aiHistoryList"></div>' +
    '<div class="ai-history__foot" id="aiHistoryFoot">本地会话 · 不上传</div>' +
    // S2 常驻工具架：把藏在「⋯ 更多」里的妙招 / 技能 / 用量显式露出（只读复用，不新增能力）
    '<div class="ai-toolrail" id="aiToolRail">' +
    '<button class="ai-toolrail__head" id="aiToolRailToggle" type="button" aria-expanded="true" title="展开或收起工具架">' +
    '<b>工具</b><span class="ai-toolrail__hint">妙招 · 技能 · 用量</span>' +
    '<span class="ai-toolrail__chev" aria-hidden="true">⌄</span>' +
    '</button>' +
    '<div class="ai-toolrail__body" id="aiToolRailBody">' +
    '<div class="ai-toolrail__sec"><span class="ai-toolrail__label">常用妙招</span>' +
    '<div class="ai-toolrail__grid" id="aiToolrailPrompts"></div></div>' +
    '<div class="ai-toolrail__sec"><span class="ai-toolrail__label">本机能力</span>' +
    '<div class="ai-toolrail__grid">' +
    '<button class="ai-toolrail__btn" type="button" data-tool="skill" title="本地提示词技能：新建 / 启停">✎ 技能</button>' +
    '<button class="ai-toolrail__btn" type="button" data-tool="packs" title="CLI 受控技能包：本机开关">⊞ 技能包</button>' +
    '<button class="ai-toolrail__btn" type="button" data-tool="persona" title="专家人设：选一个本地角色文件">◎ 专家</button>' +
    '<button class="ai-toolrail__btn" type="button" data-tool="assets" title="我的内容：跨对话产物只读总览">▤ 我的内容</button>' +
    '</div></div>' +
    '<div class="ai-toolrail__usage" id="aiToolrailUsage">' +
    '<div class="ai-toolrail__usage-head"><span>本机用量</span><b id="aiToolrailUsageTotal">读取中…</b></div>' +
    '<div class="ai-toolrail__bar" id="aiToolrailUsageBar" hidden>' +
    '<i id="aiToolrailUsagePrompt"></i><i id="aiToolrailUsageCompletion"></i></div>' +
    '<div class="ai-toolrail__usage-note" id="aiToolrailUsageNote">本次运行累计 · 只在这台设备</div>' +
    '</div>' +
    '</div>' +
    '</div>' +
    // 项目群视图：复用会话列表的视觉，列出所有已创建的项目群
    '<div class="ai-history__list ai-group-list" id="aiGroupList" hidden></div>' +
    '<div class="ai-history__foot ai-group-foot" id="aiGroupFoot" hidden>' +
    '<button class="ai-group-add" id="aiGroupAdd" type="button">＋ 新建项目群</button>' +
    '</div>' +
    '</aside>' +
    // P6：浮层抽屉遮罩，仅全屏且抽屉展开时显示；点击即收起
    '<div class="ai-history-scrim" id="aiHistoryScrim" aria-hidden="true"></div>' +
    '<div class="ai-main" data-ai-state="idle">' +
    '<div class="ai-orbit" id="aiOrbit" aria-hidden="true"><i></i><i></i><i></i></div>' +
    '<div class="panel-head ai-main-head">' +
    '<button class="icon-btn ai-side-toggle" id="aiSideToggle" type="button" title="展开对话列表" aria-label="展开对话列表">☰</button>' +
    '<span class="sub" id="aiChatSub"></span>' +
    '<button class="icon-btn ai-search-toggle" id="aiSearchToggle" type="button" title="搜索任务 / 产物 / 工作区（Ctrl+K）" aria-label="全局搜索">⌕</button>' +
    // P4 头部收敛：压缩 / 清空是写操作、低频，收进「⋯」；id 原样保留，事件绑定不丢
    '<span class="ai-head-actions">' +
    // V5c 侧栏三态切换：preview 只留快捷条 + 输入框，work 铺满消息流
    '<button class="icon-btn ai-side-mode" id="aiSideMode" type="button" data-ai-side-act="toggle" aria-pressed="false" title="切到侧栏预览（收起消息流）" aria-label="侧栏预览与完整对话切换">◫</button>' +
    '<button class="ai-more-toggle ai-head-more-toggle" id="aiHeadMoreToggle" type="button" title="会话操作：压缩 / 清空" aria-label="会话操作" aria-expanded="false"><span aria-hidden="true">⋯</span></button>' +
    '<span class="ai-head-more" id="aiHeadMore" hidden>' +
    '<button class="btn ghost" id="aiChatCompact" type="button" title="把较早的对话压成摘要，释放上下文（自动也会触发）">压缩上下文</button>' +
    '<button class="btn ghost" id="aiChatClear" type="button" title="清空本次对话（不保存历史）">清空本次对话</button>' +
    '</span>' +
    '</span>' +
    '<button class="icon-btn" id="aiHeadFull" type="button" title="全屏对话" aria-label="全屏对话">⤢</button>' +
    '</div>' +
    '<div class="ai-conv-bar" id="aiConvBar"></div>' +
    '<div class="ai-context-line" id="aiContextLine" hidden></div>' +
    // 额度用尽/欠费醒目提醒条：命中 quota 类错误时显示，带处理指引 + 手动关闭（跨对话切换仍保留）
    '<div class="ai-quota-banner" id="aiQuotaBanner" hidden>' +
    '<span class="ai-quota-banner__icon" aria-hidden="true">⚠</span>' +
    '<span class="ai-quota-banner__body" id="aiQuotaBannerText"></span>' +
    '<button class="ai-quota-banner__close" id="aiQuotaBannerClose" type="button" title="关闭提醒" aria-label="关闭提醒">×</button>' +
    '</div>' +
    '<div class="ai-quick">' +
    '<button class="ai-chip" type="button" data-aiq="总结当前网页的核心内容，分点列出要点。">总结本页</button>' +
    '<button class="ai-chip" type="button" data-aiq="提取当前网页的关键信息（数据、结论、行动项），用表格或清单整理">提取要点</button>' +
    '<button class="ai-chip" type="button" data-aiq="把当前网页的主要内容翻译成中文，保留专有名词原词">翻译本页</button>' +
    '<button class="ai-chip" type="button" data-aiq="用通俗语言解释当前网页里最难懂的概念，并举例说明。">解释概念</button>' +
    '<button class="ai-chip" type="button" id="aiCompare" data-ai-side-act="compare" title="显式勾选 2–4 个标签后再读取正文">对比多页</button>' +
    '</div>' +
    '<div class="ai-palette" id="aiPalette" hidden></div>' +
    // 新一轮 P0-A：全局搜索层（只展示主进程投影，命中高亮由 hitStart/hitEnd 绘制）
    '<div class="ai-search" id="aiSearchPanel" hidden>' +
    '<div class="ai-search__bar">' +
    '<input class="ai-search__input" id="aiSearchInput" type="text" maxlength="120" placeholder="搜索历史 / 书签 / 文献 / 任务 / 产物…" aria-label="全局搜索输入" autocomplete="off" />' +
    '<button class="icon-btn ai-search__close" id="aiSearchClose" type="button" title="关闭（Esc）" aria-label="关闭搜索">×</button>' +
    '</div>' +
    '<div class="ai-search__tabs" id="aiSearchTabs">' +
    '<button class="ai-search__tab on" type="button" data-ai-search-scope="all">全部</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="web">网页</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="library">文献</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="conv">任务</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="group">分组</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="artifact">产物</button>' +
    '<button class="ai-search__tab" type="button" data-ai-search-scope="workspace">工作区</button>' +
    '<i class="ai-seg-ink" aria-hidden="true"></i>' +
    '</div>' +
    '<div class="ai-search__hint" id="aiSearchHint">↑↓ 选择 · Enter 打开 · Esc 关闭 · Ctrl+K 打开</div>' +
    '<div class="ai-search__list" id="aiSearchList"></div>' +
    '</div>' +
    '<div class="ai-cli-panel" id="aiCliPanel" hidden></div>' +
    '<div class="ai-log" id="aiChatLog"></div>' +
    '<div class="ai-inputbar">' +
    '<div class="ai-cfg" id="aiChatCfg"></div>' +
    '<div class="ai-refs" id="aiChatRefs" hidden></div>' +
    '<div class="ai-workspace" id="aiWorkspaceBar" hidden>' +
    '<span class="ai-workspace__icon" aria-hidden="true">◫</span>' +
    '<span class="ai-workspace__name" id="aiWorkspaceName"></span>' +
    '<small class="ai-workspace__meta" id="aiWorkspaceMeta"></small>' +
    '<button class="ai-workspace__work" id="aiWorkspaceWork" type="button">开启工作模式</button>' +
    '<button class="ai-workspace__clear" id="aiWorkspaceClear" type="button" title="清除工作空间" aria-label="清除工作空间">×</button>' +
    '</div>' +
    '<div class="ai-toggles">' +
    '<button class="ai-chip on" id="aiChatPageToggle" type="button" title="把当前打开的网页内容一起发给 AI（标题/地址/正文节选）">@ 当前页</button>' +
    '<button class="ai-chip" id="aiChatWorkToggle" type="button">工作模式</button>' +
    '<button class="ai-chip" id="aiChatWebToggle" type="button" title="开启后 AI 可调用白名单联网检索（仅发查询词，默认关闭）">联网</button>' +
    '</div>' +
    '<div class="ai-composer">' +
    '<textarea id="aiChatInput" rows="2" placeholder="问我，或交给本机执行…" aria-label="AI 对话输入"></textarea>' +
    '</div>' +
    '<div class="ai-composer-foot">' +
    '<button class="ai-foot-btn" id="aiChatMention" type="button" title="引用本地文件 / 文件夹" aria-label="引用本地文件">@</button>' +
    '<span class="ai-foot-grow"></span>' +
    '<button class="ai-model-pill" id="aiChatModelPill" type="button" title="模型配置（本机保存）">未配置模型 · 点击接入</button>' +
    '<button class="ai-foot-btn ai-voice-mic" id="aiChatMic" type="button" title="语音输入（本机转写，不联网）" aria-label="语音输入" aria-pressed="false"><span class="ai-voice-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></button>' +
    '<button class="ai-foot-btn ai-pause-btn" id="aiChatPause" type="button" title="暂停：文字暂存，可继续或停止" aria-label="暂停" hidden>❚❚</button>' +
    '<button class="ai-more-toggle" id="aiFootMoreToggle" type="button" title="更多能力：本机任务 / 妙招 / 插件 / 记忆 / 定时 / 产物 / 技能 / 专家 / 用量" aria-label="更多能力" aria-expanded="false"><span aria-hidden="true">⋯</span><span class="ai-more-badge" id="aiFootMoreBadge" hidden></span></button>' +
    '<button class="ai-send" id="aiChatSend" type="button" title="发送" aria-label="发送">↑</button>' +
    '</div>' +
    // P1：低频能力收进「更多」——按钮 id / class / 属性原样保留，故原有按 id 的事件绑定全部不丢
    '<div class="ai-foot-more" id="aiFootMore" hidden>' +
    '<button class="ai-foot-btn" id="aiChatCloud" type="button" title="任务只在这台设备上执行">本机任务 <span aria-hidden="true">⌄</span></button>' +
    '<button class="ai-foot-btn" id="aiPaletteToggle" type="button">妙招</button>' +
    '<button class="ai-foot-btn ai-plug" id="aiChatPlug" type="button" title="模型配置">⌘</button>' +
    '<button class="ai-foot-btn ai-ext-btn" id="aiExtToggle" type="button" title="插件 / MCP：手动连接、调用与配置" aria-label="插件与 MCP 扩展" aria-expanded="false">⊞</button>' +
    '<button class="ai-foot-btn ai-memory-btn" id="aiMemoryToggle" type="button" title="长期记忆：本机审阅、添加与删除" aria-label="长期记忆" aria-expanded="false">◈</button>' +
    '<button class="ai-foot-btn ai-distill-btn" id="aiDistillToggle" type="button" title="经验蒸馏：把本次会话的失败与纠正沉淀为规则（只记拦网，不留正文）" aria-label="经验蒸馏">◇</button>' +
    '<button class="ai-foot-btn ai-auto-btn" id="aiAutoToggle" type="button" title="定时任务：本机添加、启停与立即执行" aria-label="定时任务" aria-expanded="false">◷</button>' +
    '<button class="ai-foot-btn ai-artifact-btn" id="aiArtifactToggle" type="button" title="产物与变更：查看本任务生成的文档和补丁" aria-label="产物与变更" aria-expanded="false">▤</button>' +
    '<button class="ai-foot-btn ai-skill-btn" id="aiSkillToggle" type="button" title="本地技能：新建 / 启停本机提示词技能" aria-label="本地技能" aria-expanded="false">✎</button>' +
    '<button class="ai-foot-btn ai-persona-btn" id="aiPersonaToggle" type="button" title="专家人设：选一个本地角色文件" aria-label="专家人设" aria-expanded="false">◎</button>' +
    '<button class="ai-foot-btn ai-usage-btn" id="aiUsageToggle" type="button" title="token 用量：本机本次运行累计" aria-label="token 用量" aria-expanded="false">◔</button>' +
    '</div>' +
    '<div class="ai-ext-panel" id="aiExtPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-memory-panel" id="aiMemoryPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-auto-panel" id="aiAutoPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-skill-panel" id="aiSkillPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-persona-panel" id="aiPersonaPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-usage-panel" id="aiUsagePanel" hidden></div>' +
    '<div class="ai-mention" id="aiMention" hidden>' +
    '<input id="aiMentionSearch" type="search" placeholder="搜索本机文件…" aria-label="搜索本机文件">' +
    '<div class="ai-mention__path" id="aiMentionPathRow" hidden>' +
    '<input id="aiMentionPath" type="text" placeholder="粘贴文件或文件夹完整路径，回车引用" aria-label="本地路径">' +
    '<button class="ai-mention__path-btn" id="aiMentionPathAdd" type="button">引用</button>' +
    '</div>' +
    '<div class="ai-mention__list" id="aiMentionList"></div>' +
    '<div class="ai-mention__foot">只读取你亲手选择的内容 · 不上传</div>' +
    '</div>' +
    '</div>' +
    '</div>' +
    // P3：常驻结果区——宽屏全屏时作为 .ai-shell 第三列并置，窄屏降级为浮层抽屉；
    // 面板节点整体搬到这里（id 不变，所有按 id 的绑定与 P5 墨条/淡入逻辑不受影响）
    '<aside class="ai-result-dock" id="aiResultDock" data-dock="auto">' +
    '<div class="ai-result-dock__head">' +
    '<b>结果区</b>' +
    '<div class="ai-result-dock__tabs" role="tablist">' +
    '<button class="ai-result-dock__tab on" id="aiDockTabArtifact" type="button" role="tab" aria-selected="true" data-dock-tab="artifact">产物</button>' +
    '<button class="ai-result-dock__tab" id="aiDockTabProcess" type="button" role="tab" aria-selected="false" data-dock-tab="process">过程</button>' +
    '</div>' +
    '<span class="ai-result-dock__hint">仅本任务</span>' +
    '<button class="ai-result-dock__close" id="aiResultDockClose" type="button" title="收起结果区（可再点产物按钮展开）" aria-label="收起结果区">×</button>' +
    '</div>' +
    '<div class="ai-ext-panel ai-artifact-panel" id="aiArtifactPanel" hidden></div>' +
    '<div class="ai-ext-panel ai-process-panel" id="aiProcessPanel" hidden></div>' +
    '</aside>' +
    '<section class="ai-groups-host" id="aiGroupsHost" hidden aria-label="AI 工作项目群">' +
    '<div class="ai-groups-host__head">' +
    '<b>AI 工作项目群</b>' +
    '<button class="icon-btn" id="aiGroupsBack" type="button" title="返回会话" aria-label="返回会话">↩</button>' +
    '</div>' +
    '<div class="ai-groups-host__body" id="aiGroupsBody"></div>' +
    '</section>' +
    // V5d 工作区聚合视图：只读汇总标签组 / 资料 / 笔记 / 任务 / 输出，零新 IPC
    '<section class="ai-ws-host" id="aiWsHost" hidden aria-label="工作区聚合">' +
    '<div class="ai-ws-host__head">' +
    '<b>工作区</b>' +
    '<span class="ai-ws-host__sub">只读汇总 · 标签组 / 资料 / 笔记 / 任务 / 输出</span>' +
    '<button class="icon-btn" id="aiWsRefresh" type="button" title="重新读取本机数据" aria-label="刷新工作区">↻</button>' +
    '<button class="icon-btn" id="aiWsBack" type="button" title="返回会话" aria-label="返回会话">↩</button>' +
    '</div>' +
    '<div class="ai-ws-host__body" id="aiWsBody"></div>' +
    '</section>' +
    '</div>';
  syncAiChatMotionState();
  // 面板重建后恢复上次视图（默认会话）：统一走 setAiWorkspaceView，避免两处各写一套显隐
  if (aiWorkspaceView !== 'chat') setAiWorkspaceView(aiWorkspaceView);
  void renderAiCliPanel();
  renderAiToolrail();
  bindAiToolrail();
  bindAiSearch();
  // 独立 id：不能复用抽屉的 panelClose，否则抽屉渲染时会拿到隐藏聊天栏里的按钮
  $('aiChatClose').addEventListener('click', closeAiChat);
  body.querySelectorAll('.ai-workspace-tab[data-ai-workspace]').forEach((btn) => {
    btn.addEventListener('click', () => setAiWorkspaceView(btn.dataset.aiWorkspace));
  });
  $('aiGroupsBack')?.addEventListener('click', () => setAiWorkspaceView('chat'));
  // V5d：聚合视图的返回与刷新；行点击走 #aiWsHost 上的一次性委托
  $('aiWsBack')?.addEventListener('click', () => setAiWorkspaceView('chat'));
  $('aiWsRefresh')?.addEventListener('click', () => void renderWorkspaceAgg());
  $('aiHeadFull')?.addEventListener('click', () => toggleAiChatFullscreen());
  $('aiSideFold')?.addEventListener('click', () => setAiHistoryDrawer(false));
  $('aiSideToggle')?.addEventListener('click', () => setAiHistoryDrawer(true));
  // P6：遮罩点击收起浮层抽屉（与栏内 ‹ 等价，不碰对话区本身）
  $('aiHistoryScrim')?.addEventListener('click', () => setAiHistoryDrawer(false));
  $('aiChatModelPill')?.addEventListener('click', () => {
    const cfg = $('aiChatCfg');
    if (!cfg) return;
    const open = cfg.dataset.collapsed !== '0';
    cfg.dataset.collapsed = open ? '0' : '1';
    renderAiChatConfig(aiChatCfgCache);
    if (open) {
      const box = cfg.querySelector('.ai-cfg-form');
      if (box) box.scrollIntoView({ block: 'nearest' });
    }
  });
  // P1：输入栏收敛——「⋯ 更多」展开 11 项低频能力；按钮自身绑定按 id 原样保留。
  const moreToggle = $('aiFootMoreToggle');
  const moreBox = $('aiFootMore');
  moreToggle?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!moreBox) return;
    const willOpen = moreBox.hidden;
    moreBox.hidden = !willOpen;
    moreToggle.setAttribute('aria-expanded', String(willOpen));
    moreToggle.classList.toggle('on', willOpen);
    if (willOpen) syncAiMoreBadge();
  });
  moreBox?.addEventListener('click', (ev) => {
    // 点了其中任一能力后自动收起，给可能打开的浮层让位（按钮自己的 handler 先跑）
    if (!ev.target.closest('.ai-foot-btn')) return;
    setTimeout(() => {
      moreBox.hidden = true;
      moreToggle?.setAttribute('aria-expanded', 'false');
      moreToggle?.classList.remove('on');
    }, 0);
  });
  // P4 头部收敛：「⋯」展开压缩 / 清空；两个按钮 id 与绑定原样保留，点菜单项后收起
  const headMoreToggle = $('aiHeadMoreToggle');
  const headMoreBox = $('aiHeadMore');
  headMoreToggle?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!headMoreBox) return;
    const willOpen = headMoreBox.hidden;
    headMoreBox.hidden = !willOpen;
    headMoreToggle.setAttribute('aria-expanded', String(willOpen));
    headMoreToggle.classList.toggle('on', willOpen);
    if (willOpen) {
      // 与输入栏「更多」互斥，避免两处菜单同时展开
      if (moreBox) moreBox.hidden = true;
      moreToggle?.setAttribute('aria-expanded', 'false');
      moreToggle?.classList.remove('on');
    }
  });
  headMoreBox?.addEventListener('click', (ev) => {
    if (!ev.target.closest('.btn')) return;
    setTimeout(() => {
      headMoreBox.hidden = true;
      headMoreToggle?.setAttribute('aria-expanded', 'false');
      headMoreToggle?.classList.remove('on');
    }, 0);
  });
  if (headMoreToggle || headMoreBox) bindAiHeadMoreOutside();
  $('aiChatPlug')?.addEventListener('click', () => $('aiChatModelPill')?.click());
  $('aiExtToggle')?.addEventListener('click', () => {
    const box = $('aiExtPanel');
    if (!box) return;
    const willOpen = box.hidden;
    // 打开一个时关掉其余浮层，避免面板叠在一起
    if (willOpen) closeAiSidePanels('aiExtPanel');
    box.hidden = !willOpen;
    const t = $('aiExtToggle');
    t?.setAttribute('aria-expanded', String(willOpen));
    t?.classList.toggle('on', willOpen);
    if (willOpen) void renderAiExtPanel();
    bindAiExtOutside();
  });
  $('aiMemoryToggle')?.addEventListener('click', () => {
    const box = $('aiMemoryPanel');
    if (!box) return;
    const willOpen = box.hidden;
    // 打开一个时关掉其余浮层，避免面板叠在一起
    if (willOpen) closeAiSidePanels('aiMemoryPanel');
    box.hidden = !willOpen;
    const t = $('aiMemoryToggle');
    t?.setAttribute('aria-expanded', String(willOpen));
    t?.classList.toggle('on', willOpen);
    if (willOpen) {
      resetAiMemoryTransient();
      void renderAiMemoryPanel();
      bindAiMemoryOutside();
    }
  });
  bindAiMemoryPanel();
  // C4：工作模式经验蒸馏（显式触发，不自动烧 token）
  $('aiDistillToggle')?.addEventListener('click', () => void aiChatDistillCurrent());
  const chatMic = $('aiChatMic');
  if (chatMic) {
    chatMic.title = aiVoiceTitle();
    chatMic.addEventListener('click', () => toggleAiVoice('chat'));
    chatMic.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      cycleAiVoiceLimit();
    });
  }
  $('aiAutoToggle')?.addEventListener('click', () => {
    const box = $('aiAutoPanel');
    if (!box) return;
    const willOpen = box.hidden;
    // 打开一个时关掉其余浮层，避免面板叠在一起
    if (willOpen) closeAiSidePanels('aiAutoPanel');
    box.hidden = !willOpen;
    const t = $('aiAutoToggle');
    t?.setAttribute('aria-expanded', String(willOpen));
    t?.classList.toggle('on', willOpen);
    if (willOpen) {
      aiAutoRemoveArmed = '';
      aiAutoMsgText = '';
      void renderAiAutomationPanel();
      bindAiAutomationOutside();
    }
  });
  bindAiAutomationPanel();
  $('aiArtifactToggle')?.addEventListener('click', () => {
    const box = $('aiArtifactPanel');
    if (!box) return;
    // P3：已停靠时点产物按钮 → 恢复浮层抽屉（相当于从常驻切回按需）
    if ($('aiResultDock')?.dataset.dock === 'on') {
      saveAiResultDockPref('float');
      closeAiArtifactFloat();
      syncAiResultDock();
      return;
    }
    const willOpen = box.hidden;
    if (willOpen) closeAiSidePanels('aiArtifactPanel');
    box.hidden = !willOpen;
    $('aiArtifactToggle')?.setAttribute('aria-expanded', String(willOpen));
    $('aiArtifactToggle')?.classList.toggle('on', willOpen);
    if (willOpen) {
      aiArtifactTab = 'artifacts';
      const proc = $('aiProcessPanel');
      if (proc) proc.hidden = true;
      for (const t of document.querySelectorAll('[data-dock-tab]')) {
        const on = t.dataset.dockTab === 'artifact';
        t.classList.toggle('on', on);
        t.setAttribute('aria-selected', String(on));
      }
      void renderAiArtifactPanel();
    }
  });
  // P3：结果区关闭按钮——收起为浮层并记住选择（下次点产物按钮可再展开）
  // L8：共用关闭动作，保证 ▤ × / 头部 × / 结果区 × 三处收起口径一致
  $('aiResultDockClose')?.addEventListener('click', () => {
    saveAiResultDockPref('float');
    closeAiArtifactFloat();
    syncAiResultDock();
  });
  // P8：结果区「产物 / 过程」页签切换（同一 dock 内二选一，不新开浮层）
  for (const tab of document.querySelectorAll('[data-dock-tab]')) {
    tab.addEventListener('click', () => {
      const kind = tab.dataset.dockTab === 'process' ? 'process' : 'artifact';
      for (const t of document.querySelectorAll('[data-dock-tab]')) {
        const on = (t.dataset.dockTab === 'process' ? 'process' : 'artifact') === kind;
        t.classList.toggle('on', on);
        t.setAttribute('aria-selected', String(on));
      }
      const art = $('aiArtifactPanel');
      const proc = $('aiProcessPanel');
      if (art) art.hidden = kind !== 'artifact';
      if (proc) proc.hidden = kind !== 'process';
      if (kind === 'artifact') void renderAiArtifactPanel();
      else void renderAiProcessPanel();
    });
  }
  $('aiArtifactPanel')?.addEventListener('click', (e) => {
    const fileAct = e.target.closest('[data-file-action]');
    if (fileAct) {
      handleAiFileAction(fileAct.dataset.fileAction);
      return;
    }
    const tab = e.target.closest('[data-artifact-tab]');
    if (tab) {
      aiArtifactTab = tab.dataset.artifactTab || 'artifacts';
      void renderAiArtifactPanel();
      return;
    }
    const preview = e.target.closest('[data-artifact-preview]');
    if (preview) {
      void previewAiArtifact(preview.dataset.artifactPreview);
      return;
    }
    const review = e.target.closest('[data-artifact-review]');
    if (review) {
      void reviewAiArtifact(review.dataset.id, review.dataset.artifactReview);
      return;
    }
    const saveFile = e.target.closest('[data-artifact-save-file]');
    if (saveFile) {
      void saveBinaryArtifact(saveFile.dataset.artifactSaveFile);
      return;
    }
    const openFile = e.target.closest('[data-artifact-open]');
    if (openFile) {
      void openArtifactFile(openFile.dataset.artifactOpen);
      return;
    }
    const openFolder = e.target.closest('[data-artifact-open-folder]');
    if (openFolder) {
      void openArtifactFolder(openFolder.dataset.artifactOpenFolder);
      return;
    }
    const exp = e.target.closest('[data-artifact-export]');
    if (exp) {
      const item = aiArtifactItems.find((x) => String(x.id) === String(exp.dataset.artifactExport));
      void exportAiArtifact(exp.dataset.artifactExport, String(item?.title || '产物'));
      return;
    }
    if (e.target.closest('[data-artifact-rollback]'))
      toast('请点对话里的「回退」按轮次恢复受控文件；此处只标记产物验收');
  });
  $('aiSkillToggle')?.addEventListener('click', () => {
    const box = $('aiSkillPanel');
    if (!box) return;
    const willOpen = box.hidden;
    if (willOpen) closeAiSidePanels('aiSkillPanel');
    box.hidden = !willOpen;
    $('aiSkillToggle')?.setAttribute('aria-expanded', String(willOpen));
    $('aiSkillToggle')?.classList.toggle('on', willOpen);
    if (willOpen) {
      aiSkillEditing = '';
      void renderAiSkillPanel();
    }
  });
  $('aiSkillPanel')?.addEventListener('click', async (e) => {
    if (!window.omnibox) return;
    const toggle = e.target.closest('[data-skill-toggle]');
    if (toggle) {
      toggle.disabled = true;
      try {
        const r = await omni.aiLocalSkillSet(
          toggle.dataset.skillToggle,
          toggle.getAttribute('data-on') !== '1',
        );
        aiSkillMsg(r?.ok ? '已更新启用状态' : String(r?.msg || r?.error || '操作失败'));
      } catch (err) {
        aiSkillMsg('操作失败：' + String(err?.message || err));
      } finally {
        void renderAiSkillPanel();
      }
      return;
    }
    const edit = e.target.closest('[data-skill-edit]');
    if (edit) {
      aiSkillEditing = edit.dataset.skillEdit;
      void renderAiSkillPanel();
      return;
    }
    const remove = e.target.closest('[data-skill-remove]');
    if (remove) {
      remove.disabled = true;
      try {
        const r = await omni.aiLocalSkillRemove(remove.dataset.skillRemove);
        aiSkillMsg(r?.ok ? '已删除' : String(r?.msg || r?.error || '删除失败'));
        if (r?.ok && aiSkillEditing === remove.dataset.skillRemove) aiSkillEditing = '';
      } catch (err) {
        aiSkillMsg('删除失败：' + String(err?.message || err));
      } finally {
        void renderAiSkillPanel();
      }
      return;
    }
    if (e.target.closest('#aiSkillSave')) {
      const name = ($('aiSkillName')?.value || '').trim();
      const description = ($('aiSkillDesc')?.value || '').trim();
      const body = $('aiSkillBody')?.value || '';
      if (!name) return aiSkillMsg('请先填技能名称');
      const btn = $('aiSkillSave');
      if (btn) btn.disabled = true;
      try {
        const r = aiSkillEditing
          ? await omni.aiLocalSkillUpdate(aiSkillEditing, { name, description, body })
          : await omni.aiLocalSkillCreate({ name, description, body });
        aiSkillMsg(
          r?.ok
            ? aiSkillEditing
              ? '已保存'
              : '已新建（提示词技能，不可调用）'
            : String(r?.msg || r?.error || r?.code || '保存失败'),
        );
        if (r?.ok) aiSkillEditing = '';
      } catch (err) {
        aiSkillMsg('保存失败：' + String(err?.message || err));
      } finally {
        void renderAiSkillPanel();
      }
    }
  });
  $('aiPersonaToggle')?.addEventListener('click', () => {
    const box = $('aiPersonaPanel');
    if (!box) return;
    const willOpen = box.hidden;
    if (willOpen) closeAiSidePanels('aiPersonaPanel');
    box.hidden = !willOpen;
    $('aiPersonaToggle')?.setAttribute('aria-expanded', String(willOpen));
    $('aiPersonaToggle')?.classList.toggle('on', willOpen);
    if (willOpen) void renderAiPersonaPanel();
  });
  $('aiPersonaPanel')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-persona]');
    if (!btn || !window.omnibox || btn.disabled) return;
    btn.disabled = true;
    try {
      const r = await omni.aiPersonaSet(btn.getAttribute('data-persona'));
      const msg = $('aiPersonaMsg');
      if (msg)
        msg.textContent = r?.ok
          ? r.activeId
            ? '已选择专家'
            : '已取消专家'
          : String(r?.msg || r?.code || '操作失败');
    } catch (err) {
      const msg = $('aiPersonaMsg');
      if (msg) msg.textContent = '操作失败：' + String(err?.message || err);
    } finally {
      void renderAiPersonaPanel();
    }
  });
  $('aiUsageToggle')?.addEventListener('click', () => {
    const box = $('aiUsagePanel');
    if (!box) return;
    const willOpen = box.hidden;
    if (willOpen) closeAiSidePanels('aiUsagePanel');
    box.hidden = !willOpen;
    $('aiUsageToggle')?.setAttribute('aria-expanded', String(willOpen));
    $('aiUsageToggle')?.classList.toggle('on', willOpen);
    if (willOpen) void renderAiUsagePanel();
  });
  $('aiExtPanel')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-ext]');
    const box = $('aiExtPanel');
    if (!btn || !box || !window.omnibox) return;
    const act = btn.getAttribute('data-ext');
    const id = btn.getAttribute('data-id');
    try {
      if (act === 'tab') {
        aiExtTab = btn.getAttribute('data-tab') || 'install';
        // 切标签会重建 DOM：先存下未提交的 MCP 表单内容，避免用户白填
        aiExtMcpDraft = {
          id: ($('extMcpId')?.value || '').trim(),
          name: ($('extMcpName')?.value || '').trim(),
          transport: $('extMcpTransport')?.value || 'stdio',
          command: ($('extMcpCommand')?.value || '').trim(),
          args: ($('extMcpArgs')?.value || '').trim(),
          url: ($('extMcpUrl')?.value || '').trim(),
          trusted: !!$('extMcpTrusted')?.checked,
        };
        void renderAiExtPanel();
        return;
      }
      if (act === 'close') {
        box.hidden = true;
        $('aiExtToggle')?.setAttribute('aria-expanded', 'false');
        $('aiExtToggle')?.classList.remove('on');
        return;
      }
      if (act === 'tool') {
        aiExtTarget = id || '';
        box.querySelectorAll('[data-ext="tool"]').forEach((b) => {
          b.classList.toggle('on', b === btn);
        });
        return;
      }
      if (act === 'dep-install') {
        if (!id) return;
        btn.disabled = true;
        btn.textContent = '安装中…';
        try {
          const r = await omni.cliDepsInstall(id);
          toast(r?.ok ? '依赖安装完成，已重新探测' : '安装失败：' + String(r?.msg || '未知错误'));
        } catch (e) {
          toast('安装失败：' + String(e?.message || e));
        } finally {
          void renderAiExtPanel();
          void renderAiCliPanel();
        }
        return;
      }
      if (act === 'plugin-toggle') {
        const on = btn.getAttribute('data-on') !== '1';
        const r = await omni.cliPluginToggle(id, on);
        toast(r?.ok ? (on ? '插件已启用' : '插件已停用') : '插件开关失败');
        void renderAiExtPanel();
        void renderAiCliPanel();
        return;
      }
      if (act === 'mcp-connect') {
        const on = btn.getAttribute('data-on') !== '1';
        const r = on
          ? await omni.cliMcpConnect(id)
          : await omni.cliMcpDisconnect(id);
        toast(
          r?.ok
            ? on
              ? 'MCP 已连接，工具已加入调用清单'
              : 'MCP 已断开'
            : '操作失败：' + String(r?.msg || '请检查服务器'),
        );
        void renderAiExtPanel();
        void renderAiCliPanel();
        return;
      }
      if (act === 'mcp-toggle') {
        const on = btn.getAttribute('data-on') !== '1';
        const r = await omni.cliMcpToggle(id, on);
        toast(r?.ok ? (on ? '连接已启用' : '连接已停用') : '开关失败');
        void renderAiExtPanel();
        void renderAiCliPanel();
        return;
      }
      if (act === 'mcp-add') {
        const raw = {
          id: ($('extMcpId')?.value || '').trim(),
          name: ($('extMcpName')?.value || '').trim(),
          transport: $('extMcpTransport')?.value || 'stdio',
        };
        if (raw.transport === 'stdio') {
          raw.command = ($('extMcpCommand')?.value || '').trim();
          raw.args = ($('extMcpArgs')?.value || '').trim().split(/\s+/).filter(Boolean);
          raw.trusted = !!$('extMcpTrusted')?.checked;
        } else {
          raw.url = ($('extMcpUrl')?.value || '').trim();
        }
        const r = await omni.cliMcpAdd(raw);
        toast(
          r?.ok
            ? '连接已添加，回到「连接」列表点「连接」建立会话'
            : '添加失败：' + String(r?.msg || '请检查配置'),
        );
        if (r?.ok) {
          aiExtMcpDraft = {
            id: '',
            name: '',
            transport: raw.transport,
            command: '',
            args: '',
            url: '',
            trusted: false,
          };
          void renderAiCliPanel();
        }
        void renderAiExtPanel();
        return;
      }
      if (act === 'config') {
        box.hidden = true;
        $('aiExtToggle')?.setAttribute('aria-expanded', 'false');
        $('aiExtToggle')?.classList.remove('on');
        openDrawer('settings');
        selectSettingsCat('tools');
        return;
      }
      if (act === 'call') {
        if (!aiExtTarget) {
          toast('请先选择一个工具');
          return;
        }
        const r = await omni.cliToolCall(aiExtTarget, $('aiExtArgs')?.value || '');
        aiExtLastId = r?.id || '';
        aiExtResult = r?.pending
          ? '写操作已进入确认闸（' + r.id + '），请在上方确认卡批准；之后点「取结果」。'
          : r?.ok
            ? (r.text || '调用完成') +
              (r.id ? '\n（结果 id：' + r.id + '，可点「取结果」重读）' : '')
            : '调用失败：' + String(r?.msg || r?.code || '未知原因');
        void renderAiExtPanel();
        void renderAiCliPanel();
        return;
      }
      if (act === 'result') {
        if (!aiExtLastId) {
          toast('还没有调用记录');
          return;
        }
        const r = await omni.cliToolResult(aiExtLastId);
        aiExtResult =
          r?.ok === false
            ? '失败：' + String(r?.msg || r?.code || '未知原因')
            : r?.text || JSON.stringify(r);
        void renderAiExtPanel();
        return;
      }
    } catch (e) {
      toast('操作失败：' + String(e?.message || e));
    }
  });
  $('aiChatCloud')?.addEventListener('click', () => toast('对话与任务只在这台设备上执行'));
  $('aiHistoryTrash')?.addEventListener('click', async () => {
    if (aiHistoryScope === 'cloud') {
      toast('云端对话未启用，没有可清空的记录');
      return;
    }
    const all = (aiChatConvs?.conversations || []).map((c) => c.id);
    if (!all.length) return;
    if (!window.confirm('清空全部 ' + all.length + ' 段本地对话？此操作不可撤销。')) return;
    for (const id of all) {
      try {
        await omni.aiChatConvRemove(id);
      } catch (e) {}
    }
    aiConvUnread.clear();
    await refreshAiChatConvs();
    await loadActiveConversation();
    renderAiChatLog();
  });
  $('aiChatCompact').addEventListener('click', async () => {
    try {
      const r = await omni.aiChatCompact(aiChatActiveId);
      if (r && r.ok === false) {
        toast(r.error || '无法压缩');
        return;
      }
      toast(`上下文已压缩：${r.before} → ${r.after} 条`);
    } catch (e) {
      toast('压缩失败：' + (e?.message || e));
    }
  });
  $('aiChatClear').addEventListener('click', async () => {
    aiChatLog.length = 0;
    aiChatSources = [];
    aiChatStreamEntry = null;
    clearAiLinkedTabs();
    try {
      await omni.aiChatClear({ convId: aiChatActiveId });
    } catch (e) {}
    renderAiChatLog();
  });
  $('aiChatPageToggle').addEventListener('click', () => {
    aiChatWithPage = !aiChatWithPage;
    syncAiChatComposer();
  });
  $('aiCliPanel')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-cli-action]');
    if (!btn || !window.omnibox) return;
    const action = btn.getAttribute('data-cli-action');
    try {
      if (action === 'halt' && typeof omni.cliHalt === 'function') {
        await omni.cliHalt('用户在命令面板急停');
        toast('已急停：所有本机命令暂停，点「恢复执行」继续');
      } else if (action === 'resume' && typeof omni.cliResume === 'function') {
        await omni.cliResume();
        toast('已恢复执行');
      }
      void renderAiCliPanel();
    } catch (e) {
      toast('操作失败：' + (e?.message || e));
    }
  });
  $('aiChatWorkToggle').addEventListener('click', () => toggleAiWorkMode());
  $('aiChatWebToggle')?.addEventListener('click', async () => {
    if (!window.omnibox || typeof omni.aiChatConfigSet !== 'function') {
      toast('联网开关仅在桌面端可用');
      return;
    }
    const next = !aiChatWebEnabled;
    try {
      const r = await omni.aiChatConfigSet({ webSearchEnabled: next });
      if (r && r.ok === false) {
        toast(r.error || '保存失败');
        return;
      }
      aiChatWebEnabled =
        r?.state?.webSearchEnabled === undefined ? next : !!r.state.webSearchEnabled;
      if (r?.state) aiChatCfgCache = r.state;
      syncAiChatComposer();
      toast(aiChatWebEnabled ? '联网已开启：仅白名单出站，只发查询词' : '联网已关闭：恢复零外发');
    } catch (e) {
      toast('切换失败：' + String(e?.message || e));
    }
  });
  for (const chip of body.querySelectorAll('[data-aiq]')) {
    chip.addEventListener('click', () => {
      const input = $('aiChatInput');
      if (input) {
        input.value = chip.getAttribute('data-aiq');
        input.focus();
      }
    });
  }
  const input = $('aiChatInput');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void aiChatSendCurrent();
    }
  });
  $('aiChatSend').addEventListener('click', () => void aiChatSendCurrent());
  const pauseEl = $('aiChatPause');
  if (pauseEl)
    pauseEl.addEventListener('click', async () => {
      if (!window.omnibox || typeof omni.aiChatPause !== 'function') return;
      pauseEl.disabled = true;
      try {
        const r = aiChatPaused
          ? await omni.aiChatResume({ convId: aiChatActiveId })
          : await omni.aiChatPause({ convId: aiChatActiveId });
        if (r && r.ok) aiChatPaused = !!r.paused;
      } catch (e) {
        toast((aiChatPaused ? '继续' : '暂停') + '失败：' + (e?.message || e));
      } finally {
        pauseEl.disabled = false;
        syncAiChatComposer();
      }
    });
  $('aiChatMention')?.addEventListener('click', () => {
    if (aiMentionOpen) closeAiMention();
    else void openAiMention();
  });
  $('aiMentionSearch')?.addEventListener('input', renderAiMentionList);
  const addByTypedPath = async () => {
    const input = $('aiMentionPath');
    const path = (input?.value || '').trim();
    if (!path) return;
    const asWorkspace = aiMentionPathMode === 'workspace';
    const api = asWorkspace ? 'aiChatWorkspaceSet' : 'aiChatLocalAdd';
    if (!window.omnibox || typeof omni[api] !== 'function') {
      toast('Web 演示：按路径操作仅在桌面端可用');
      return;
    }
    try {
      const r = await omni[api](path);
      if (!r || r.ok === false) {
        toast((asWorkspace ? '设置失败：' : '引用失败：') + String(r?.error || '路径不可用'));
        return;
      }
      if (asWorkspace) {
        applyAiWorkspace(r.workspace);
        closeAiMention();
        toast('工作空间已就绪：AI 会按文件名定位后再读');
      } else {
        await addAiChatRef(r.item);
      }
      if (input) input.value = '';
      const row = $('aiMentionPathRow');
      if (row) row.hidden = true;
    } catch (err) {
      toast((asWorkspace ? '设置失败：' : '引用失败：') + String(err?.message || err));
    }
  };
  $('aiMentionPathAdd')?.addEventListener('click', () => void addByTypedPath());
  $('aiMentionPath')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void addByTypedPath();
    }
  });
  $('aiMentionList')?.addEventListener('click', async (e) => {
    const item = e.target.closest('.ai-mention__item');
    if (!item || item.disabled) return;
    const action = item.dataset.action;
    if (action === 'file' || action === 'folder') {
      closeAiMention();
      if (!window.omnibox || typeof omni.aiChatLocalPick !== 'function') {
        toast('Web 演示：引用本机文件仅在桌面端可用');
        return;
      }
      try {
        const r = await omni.aiChatLocalPick(action);
        if (r && r.canceled) return;
        const items = (r && r.items) || [];
        for (const entry of items) await addAiChatRef(entry);
        if (items.length) {
          aiMentionListCache = Array.isArray(aiMentionListCache)
            ? [...items, ...aiMentionListCache.filter((x) => x.path !== items[0].path)].slice(0, 12)
            : items;
        }
      } catch (err) {
        toast('选择失败：' + String(err?.message || err));
      }
      return;
    }
    if (action === 'workspace-current') {
      closeAiMention();
      const input = $('aiChatInput');
      if (input && aiWorkspace) {
        const tag = '@当前工作区：' + String(aiWorkspace.name || '已授权目录').slice(0, 28) + ' ';
        input.value = input.value.includes(tag) ? input.value : input.value + tag;
        input.focus();
      }
      return;
    }
    if (action === 'workspace') {
      closeAiMention();
      await chooseAiWorkspace();
      return;
    }
    if (action === 'path' || action === 'workspace-path') {
      showAiMentionPath(action === 'workspace-path' ? 'workspace' : 'ref');
      return;
    }
    if (item.dataset.path) {
      await addAiChatRef({
        path: item.dataset.path,
        name: item.querySelector('.ai-mention__text')?.textContent || '',
      });
    }
  });
  if (!aiMentionOutsideBound) {
    aiMentionOutsideBound = true;
    document.addEventListener('click', (e) => {
      if (!aiMentionOpen) return;
      const box = $('aiMention');
      const trigger = $('aiChatMention');
      if (box && !box.contains(e.target) && trigger && !trigger.contains(e.target))
        closeAiMention();
    });
  }
  renderAiChatRefs();
  renderAiWorkspaceBar();
  $('aiWorkspaceWork')?.addEventListener('click', () => void toggleAiWorkMode());
  $('aiWorkspaceClear')?.addEventListener('click', () => void clearAiWorkspace());
  void refreshAiWorkspace();

  // 历史侧栏：本地 / 云端是诚实的两态——云同步未启用时不伪造记录
  const scopeTabs = body.querySelectorAll('[data-ai-scope]');
  for (const tab of scopeTabs) {
    tab.classList.toggle('on', tab.dataset.aiScope === aiHistoryScope);
    tab.addEventListener('click', () => {
      aiHistoryScope = tab.dataset.aiScope === 'cloud' ? 'cloud' : 'local';
      for (const t of scopeTabs) t.classList.toggle('on', t.dataset.aiScope === aiHistoryScope);
      renderAiHistoryList();
      syncAiSegInk(tab.parentElement);
      replayAiPaneFade($('aiHistoryList'));
    });
  }
  // P5：面板重建后即时定位墨条（会话/项目群、云端/本地、搜索三处静态容器）
  syncAiSegInk(document.querySelector('.ai-workspace-switch'), true);
  syncAiSegInk($('aiHistoryTabs'), true);
  if (typeof bindModeInkResize === 'function') bindModeInkResize();
  // P3：面板重建后重算结果区停靠态；并挂一次性 resize 监听（窄屏/宽屏切换时重算）
  syncAiResultDock();
  if (!resultDockResizeBound) {
    resultDockResizeBound = true;
    let _dockRT;
    window.addEventListener('resize', () => {
      clearTimeout(_dockRT);
      _dockRT = setTimeout(syncAiResultDock, 120);
    });
  }
  // P1：面板重建后重新跟踪「更多」入口的启用角标
  bindAiMoreBadge();
  $('aiHistorySearch')?.addEventListener('input', renderAiHistoryList);
  $('aiHistoryStatus')?.addEventListener('change', (e) => {
    aiTaskStatusFilter = String(e.target?.value || '');
    renderAiHistoryList();
  });
  $('aiHistoryAdd')?.addEventListener(
    'click',
    () => void createAiConversation({ showHome: false }),
  );
  // 新一轮 P0-B：三段任务视图的事件委托
  $('aiTaskSections')?.addEventListener('click', (e) => {
    const pin = e.target.closest('[data-ai-pin]');
    if (pin) {
      e.stopPropagation();
      if (pin.disabled) return;
      void (async () => {
        const next = !pin.classList.contains('on');
        const r = await omni?.aiConvPin?.(pin.dataset.aiPin, next).catch(() => null);
        if (r && r.ok === false) toast('置顶失败：' + String(r.error || '未知错误'));
        else void refreshAiChatConvs();
      })();
      return;
    }
    const toggle = e.target.closest('[data-ai-group-toggle]');
    if (toggle) {
      const id = toggle.dataset.aiGroupToggle;
      if (aiTaskGroupCollapsed.has(id)) aiTaskGroupCollapsed.delete(id);
      else aiTaskGroupCollapsed.add(id);
      renderAiHistoryList();
      return;
    }
    const gAction = e.target.closest('[data-ai-group-action]');
    if (gAction) {
      e.stopPropagation();
      void handleAiGroupAction(gAction.dataset.aiGroupAction, gAction.dataset.aiGroupId);
      return;
    }
    const readAll = e.target.closest('[data-ai-read-all]');
    if (readAll) {
      e.stopPropagation();
      void markAiSectionRead(readAll.dataset.aiReadAll);
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      void removeAiConversation(del.dataset.del);
      return;
    }
    const item = e.target.closest('.ai-task-item');
    if (item) {
      // P6：置顶/最近/分组三段里的会话同样在浮层选中后自动收起
      if (aiChatFullscreen) setAiHistoryDrawer(false);
      void switchAiConversation(item.dataset.id);
    }
  });
  $('aiTaskSections')?.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-ai-group]');
    if (!sel) return;
    if (sel.disabled) return;
    void (async () => {
      const r = await window.omnibox
        ?.aiConvGroup?.(sel.dataset.aiGroup, sel.value)
        .catch(() => null);
      if (r && r.ok === false) toast('移动分组失败：' + String(r.error || '未知错误'));
      else void refreshAiChatConvs();
    })();
  });
  $('aiTaskGroupAdd')?.addEventListener('click', () => void createAiTaskGroup());
  $('aiHistoryList')?.addEventListener('click', (e) => {
    const archive = e.target.closest('[data-archive]');
    if (archive) {
      e.stopPropagation();
      if (archive.disabled) return;
      void (async () => {
        try {
          const r = await omni?.aiChatConvPatch?.(archive.dataset.archive, {
            archive: true,
          });
          if (r && r.ok === false) toast('归档失败：' + String(r.error || '未知错误'));
          else {
            toast('已归档（对话与产物仍保留）');
            void refreshAiChatConvs();
          }
        } catch (err) {
          toast('归档失败：' + (err?.message || err));
        }
      })();
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      void removeAiConversation(del.dataset.del);
      return;
    }
    const item = e.target.closest('.ai-history__item');
    if (item) {
      // P6：浮层抽屉里选完会话自动收起，把横向空间还给对话
      if (aiChatFullscreen) setAiHistoryDrawer(false);
      void switchAiConversation(item.dataset.id);
    }
  });
  // 左侧栏项目群列表：点击切群（复用主面板同一内核调用）
  $('aiGroupList')?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-ai-group]');
    if (item) {
      if (aiChatFullscreen) setAiHistoryDrawer(false);
      void rtSidebarSwitchGroup(item.dataset.aiGroup);
    }
  });
  $('aiGroupAdd')?.addEventListener('click', () => {
    rtCreatingGroup = true;
    const body = rtActiveBody();
    if (body && typeof renderGroupRail === 'function') renderGroupRail(body);
    const input = body && body.querySelector('#rtNewGroupName');
    if (input) input.focus();
    else toast('请先切到「群消息」页再新建项目群');
  });
  $('aiPaletteToggle')?.addEventListener('click', () => toggleAiPalette());
  $('aiPalette')?.addEventListener('click', (e) => {
    const slashBtn = e.target.closest('[data-slash]');
    if (slashBtn) {
      const cmd = SLASH_COMMANDS.find((c) => c.name === slashBtn.dataset.slash);
      const box = $('aiChatInput');
      if (cmd && box) {
        box.value = cmd.name;
        box.focus();
      }
      toggleAiPalette(false);
      return;
    }
    const item = e.target.closest('[data-prompt-index]');
    if (!item) return;
    const preset = AI_PROMPT_PRESETS[Number(item.dataset.promptIndex)];
    const box = $('aiChatInput');
    if (preset && box) {
      box.value = preset.text;
      box.focus();
    }
    toggleAiPalette(false);
  });

  const sub = $('aiChatSub');
  if (sub && !sub.textContent)
    sub.textContent = (aiChatConvs?.active?.title || '对话') + (aiChatWork ? ' · 工作模式' : '');
  renderAiChatLog();
  syncAiChatComposer();
  // 配置与运行态回填（Web 演示没有主进程通道，直接落到未配置文案）
  if (window.omnibox && typeof omni.aiChatConfigGet === 'function') {
    omni.aiChatConfigGet()
      .then((cfg) => renderAiChatConfig(cfg))
      .catch(() => renderAiChatConfig(null));
  } else {
    renderAiChatConfig(null);
  }
  // 多对话状态回填：activeId / 对话列表 / 工作模式都在 active 里
  refreshAiChatConvs()
    .then(async () => {
      // S7：首屏把最近一次对话的已保存内容回放出来（历史只在本机）
      await loadActiveConversation();
      const st = aiChatConvs && aiChatConvs.active;
      aiChatWork = !!(st && st.workEnabled);
      const sub = $('aiChatSub');
      if (sub) sub.textContent = (st?.title || '对话') + (aiChatWork ? ' · 工作模式' : '');
      syncAiChatComposer();
      syncAiChatButton();
    })
    .catch(() => {});
}

/** C4：把当前会话的失败/纠正信号蒸馏成规则，只写拦网文本与归因，不保存对话正文。 */
async function aiChatDistillCurrent() {
  if (!window.omnibox || typeof omni.aiChatDistill !== 'function') {
    toast('当前环境不支持经验蒸馏');
    return;
  }
  try {
    const r = await omni.aiChatDistill({});
    if (!r?.ok) {
      toast(r?.error || '蒸馏失败');
      return;
    }
    toast(
      r.skipped
        ? r.reason || '本次没有可蒸馏的内容'
        : `已蒸馏 ${(r.distilled || []).length} 条规则，下次任务自动生效`,
    );
  } catch (e) {
    toast('蒸馏失败：' + (e?.message || e));
  }
}

async function aiChatSendCurrent() {
  const input = $('aiChatInput');
  if (!input) return;
  if (aiChatRunning) {
    // 运行中点按钮 = 停止
    try {
      await omni.aiChatStop({ convId: aiChatActiveId });
    } catch (e) {}
    return;
  }
  const rawText = (input.value || '').trim();
  if (!rawText) return;
  // P1-A2：斜杠命令只展开输入文本，不改工具表、不自动开工作模式。
  const slash = rawText.startsWith('/')
    ? SLASH_COMMANDS.find((c) => rawText === c.name || rawText.startsWith(c.name + ' '))
    : null;
  const text = slash ? slash.expanded : rawText;
  if (aiVoiceState.active && aiVoiceState.which === 'chat') aiVoiceReset();
  if (!window.omnibox || typeof omni.aiChatSend !== 'function') {
    pushAiChatEntry({
      kind: 'error',
      text: '当前是 Web 演示：AI 对话需要桌面端主进程通道，请在应用里使用。',
    });
    return;
  }
  input.value = '';
  aiChatRunning = true;
  recordUsage('ai');
  syncAiChatComposer();
  syncAiChatButton();
  try {
    const refs = aiChatRefs.map((x) => ({
      kind: x.kind,
      name: x.name,
      path: x.path,
      ...(x.kind === 'folder'
        ? { entries: x.entries, files: x.files, bytes: x.bytes }
        : { text: x.text }),
      ...(x.error ? { error: x.error } : {}),
      ...(x.truncated ? { truncated: x.truncated } : {}),
    }));
    const r = await omni.aiChatSend({
      text,
      withPage: aiChatWithPage,
      convId: aiChatActiveId,
      refs,
    });
    if (r?.ok !== false && refs.length) {
      aiChatRefs.length = 0;
      renderAiChatRefs();
    }
    if (!r?.ok && r?.error) {
      // 校验类失败（未配置 / 消息为空）不会触发 error 事件，这里补一条
      const last = aiChatLog[aiChatLog.length - 1];
      if (!(last && last.kind === 'error' && last.text === r.error)) {
        pushAiChatEntry({ kind: 'error', text: r.error });
      }
      // P1-E：同步返回的额度类错误也弹顶部横幅（typeof 守卫兼容抽取沙箱）
      if (typeof isQuotaErrorCode === 'function' && isQuotaErrorCode(r?.code, r?.error))
        showAiQuotaBanner(r.error);
    }
  } catch (e) {
    pushAiChatEntry({ kind: 'error', text: String(e?.message || e) });
  } finally {
    aiChatRunning = false;
    syncAiChatComposer();
    syncAiChatButton();
    refreshAiChatConvs(); // 首条消息后标题会变、消息数会变
  }
}

/** 主进程事件流 → 聊天流（delta 流式追加 / action 动作条 / done / error） */
/** 恢复状态行为「对话标题 · 工作模式」；done/error 时覆盖掉限流重试的临时提示 */
function restoreAiChatSub() {
  const sub = $('aiChatSub');
  if (!sub) return;
  let label = (aiChatConvs?.active?.title || '对话') + (aiChatWork ? ' · 工作模式' : '');
  // S9 任务指标：只读计数与轮次，不展示正文；提前收尾时也能看到实际用了几轮
  const ts = aiChatConvs?.active?.taskStats || aiChatTaskStats;
  if (ts && (ts.tools || ts.rounds)) {
    const skips = (Number(ts.cacheHits) || 0) + (Number(ts.repeatSkips) || 0);
    label += ` · ${ts.tools || 0} 工具 / ${skips} 跳过 · ${ts.rounds || 0}/${ts.budget || 0} 轮`;
  }
  // 只在模型真的回了 usage 时显示，避免给不支持的端点显示假的「0 tokens」
  const u = aiChatTurnUsage;
  if (u && (u.prompt || u.completion)) {
    const k = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
    label += ` · 本轮 ${k(u.prompt + u.completion)} tokens`;
  }
  sub.textContent = label;
}

/** P1：上下文摘要行（hash / 计数，无正文、无路径）；活跃时才显示。 */
function renderAiContextLine(info = {}) {
  const el = $('aiContextLine');
  if (!el) return;
  const persona = info.personaHash ? '专家 ' + String(info.personaHash).slice(0, 8) : '无专家';
  const skills = Number(info.skillsEnabled) || 0;
  const rules = Number(info.projectRules) || 0;
  el.textContent = `本轮上下文 · ${persona} · 技能 ${skills} 项 · 项目规则 ${rules} 条`;
  el.hidden = false;
}

/** S9 工具执行中的状态行：只展示计数，任务结束后由 restoreAiChatSub 覆盖为最终统计 */
function showAiChatLiveStats(ts) {
  const sub = $('aiChatSub');
  if (!sub) return;
  const skips = (Number(ts.cacheHits) || 0) + (Number(ts.repeatSkips) || 0);
  sub.textContent =
    (aiChatConvs?.active?.title || '对话') +
    (aiChatWork ? ' · 工作模式' : '') +
    ` · 第 ${ts.rounds || 0}/${ts.budget || 0} 轮 · ${ts.tools || 0} 工具 / ${skips} 跳过`;
}

/**
 * 额度类错误醒目提醒条（P1-E）。
 * 判断一次错误是否属于「额度用尽 / 欠费 / 用量上限」：结构化 code 优先，文案兜底
 * （老主进程或未带 code 的事件也能识别）。仅作提示，不联网、不改模型配置。
 */
function isQuotaErrorCode(code, text) {
  const c = String(code || '');
  if (c === 'QUOTA_EXHAUSTED' || c === '1302' || c === '1303') return true;
  const t = String(text || '');
  return /额度已用尽|额度用尽|余额不足|欠费|SetLimitExceeded|usage limit|quota exceeded|insufficient quota/i.test(
    t,
  );
}

/** 在对话区顶部显示/关闭额度提醒条；跨对话切换保持显示，直到用户手动关闭或下次成功调用 */
function showAiQuotaBanner(text) {
  const bar = $('aiQuotaBanner');
  if (!bar) return;
  const body = $('aiQuotaBannerText');
  if (body)
    body.textContent =
      (text ? text + ' ' : '') +
      '可到火山方舟控制台查看额度或换一个还有免费额度的模型；关闭安心体验后超额将按量计费。';
  bar.hidden = false;
}

function hideAiQuotaBanner() {
  const bar = $('aiQuotaBanner');
  if (bar) bar.hidden = true;
}

function handleAiChatEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  // 事件已按窗口回发，这里再守一道：切窗途中的迟到事件不能串到别的窗口
  if (
    ev.windowId != null &&
    window.omnibox &&
    omni.windowId != null &&
    Number(ev.windowId) !== Number(omni.windowId)
  )
    return;
  // 多对话事件分流：会话类事件只写活动对话；其它对话的消息只记未读
  if (ev.convId && ev.convId !== aiChatActiveId) {
    if (['user', 'delta', 'action', 'done', 'error', 'notice', 'artifact'].includes(ev.type)) {
      aiConvUnread.set(ev.convId, (aiConvUnread.get(ev.convId) || 0) + 1);
      renderAiConvBar();
      if (typeof renderAiHistoryList === 'function') renderAiHistoryList();
    }
    if (['work', 'compact', 'retry'].includes(ev.type)) return; // 别把别的对话的工作态盖过来
    // tab-link 是标签特效，属于该对话的操作痕迹；非活动对话的标签仍标记，便于切换后看到
  }

  if (ev.type === 'context') {
    renderAiContextLine({
      personaId: ev.personaId,
      personaHash: ev.personaHash,
      skillsEnabled: ev.skillsEnabled,
      projectRules: ev.projectRules,
    });
    return;
  }
  if (ev.type === 'delegate') {
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    const runId = String(ev.runId || '').slice(0, 80);
    let card = aiChatLog.find((it) => it.kind === 'delegate' && it.runId === runId);
    if (!card) {
      card = {
        kind: 'delegate',
        runId,
        status: String(ev.status || 'pending'),
        summary: String(ev.summary || '').slice(0, 1000),
        artifactIds: Array.isArray(ev.artifactIds) ? ev.artifactIds.slice(0, 20) : [],
      };
      pushAiChatEntry(card);
    } else {
      card.status = String(ev.status || card.status);
      card.summary = String(ev.summary || card.summary).slice(0, 1000);
      if (Array.isArray(ev.artifactIds) && ev.artifactIds.length)
        card.artifactIds = ev.artifactIds.slice(0, 20);
      if (isAiChatOpen()) renderAiChatLog();
    }
    return;
  }
  if (ev.type === 'artifact') {
    if (!ev.convId || ev.convId === aiChatActiveId) {
      const src = String(ev.source || '');
      const isDocArtifact = src.startsWith('doc_export') || src.startsWith('doc_save');
      pushAiChatEntry({
        kind: 'notice',
        text:
          (isDocArtifact ? '已生成文档：' : '已生成产物：') +
          String(ev.title || ev.artifactId || '').slice(0, 80),
      });
      if (isDocArtifact) {
        // W3：文档直达结果区；L5 扩展到 AI 主动 doc_save（此前只在手动导出时生效）
        void revealExportedDocument(ev.artifactId);
      } else if (!$('aiArtifactPanel')?.hidden) {
        void renderAiArtifactPanel();
      }
      // L5：产物事件后刷新回答下方交付卡片（pushAiChatEntry 已触发重渲染）
      if (typeof renderAiDeliverables === 'function') void renderAiDeliverables();
      if (typeof invalidateAiProcess === 'function') invalidateAiProcess();
    }
    return;
  }
  if (ev.type === 'conversations-changed') {
    aiChatConvs = {
      activeId: ev.activeId,
      conversations: ev.conversations,
      active: aiChatConvs?.active,
    };
    aiChatActiveId = ev.activeId;
    if (typeof invalidateAiProcess === 'function') invalidateAiProcess();
    renderAiConvBar();
    // 会话状态变了，历史栏也要跟着刷新（新建 / 切换 / 标题更新）
    if (typeof renderAiHistoryList === 'function') renderAiHistoryList();
    return;
  }
  if (ev.type === 'tab-link') {
    applyAiLinkedTab(ev);
    return;
  }
  if (ev.type === 'tab-unlink-all') {
    clearAiLinkedTabs();
    return;
  }
  // S10 回退：主进程已同步内存与本地历史，这里按回退后的可见轮次整段落回日志，
  // 不留被删轮次的气泡 / 动作条；不自动补发问题，用户可基于保留的上下文继续提问。
  if (ev.type === 'rollback') {
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    if (typeof invalidateAiProcess === 'function') invalidateAiProcess();
    aiChatLog.length = 0;
    const kept = Array.isArray(ev.turns) ? ev.turns : [];
    for (let i = 0; i < kept.length; i++) {
      const t = kept[i];
      if (t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string') {
        aiChatLog.push({
          kind: t.role === 'user' ? 'user' : 'ai',
          text: t.text,
          turnIndex: i,
        });
      }
    }
    aiChatStreamEntry = null;
    aiChatRunning = false;
    aiChatSources = [];
    aiChatTaskStats = null;
    if (typeof clearAiLinkedTabs === 'function') clearAiLinkedTabs();
    const f = ev.files;
    const restoredN = Array.isArray(f?.restored) ? f.restored.length : 0;
    const skippedN = Array.isArray(f?.skipped) ? f.skipped.length : 0;
    const fileTail = f
      ? '，恢复受控文件 ' + restoredN + ' 项' + (skippedN ? '（' + skippedN + ' 项已不存在）' : '')
      : '';
    pushAiChatEntry({
      kind: 'notice',
      text: '已回退 ' + (Number(ev.removed) || 0) + ' 条消息' + fileTail + '，可继续提问',
    });
    syncAiChatComposer();
    syncAiChatButton();
    restoreAiChatSub();
    if (isAiChatOpen()) renderAiChatLog();
    return;
  }
  if (ev.type === 'compact') {
    if (!ev.convId || ev.convId === aiChatActiveId) {
      pushAiChatEntry({
        kind: 'notice',
        text:
          (ev.auto ? '已自动压缩上下文：' : '已压缩上下文：') +
          ev.before +
          ' → ' +
          ev.after +
          ' 条',
      });
    }
    refreshAiChatConvs();
    return;
  }
  if (ev.type === 'retry') {
    // 限流退避提示：只在状态行显示，不堆进日志（一次任务可能重试多次）
    if (!ev.convId || ev.convId === aiChatActiveId) {
      const sub = $('aiChatSub');
      if (sub) {
        const sec = Math.max(0.1, Math.round((Number(ev.waitMs) || 0) / 100) / 10);
        sub.textContent = `模型繁忙，${sec}s 后自动重试（${ev.attempt}/${ev.max}）`;
      }
    }
    return;
  }
  if (ev.type === 'usage') {
    // token 统计：记到本对话，done 时写进状态行；端点不回 usage 时全 0，不显示
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    const t = ev.turn || {};
    if ((Number(t.prompt) || 0) + (Number(t.completion) || 0) > 0) {
      aiChatTurnUsage = { prompt: Number(t.prompt) || 0, completion: Number(t.completion) || 0 };
    }
    if (ev.total && aiChatConvs && aiChatConvs.active) {
      aiChatConvs.active.usage = ev.total;
    }
    return;
  }
  if (ev.type === 'tool_trace') {
    // S9 逐条轨迹只用于计数：不把工具结果、路径正文或查询词带进渲染层日志
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    const s = aiChatTaskStats || {
      budget: Number(ev.budget) || 0,
      rounds: 0,
      tools: 0,
      cacheHits: 0,
      repeatSkips: 0,
      failed: 0,
    };
    s.budget = Number(ev.budget) || s.budget;
    s.rounds = Math.max(s.rounds, Number(ev.round) || 0);
    s.tools += 1;
    if (ev.cached) s.cacheHits += 1;
    if (ev.source === 'repeat-fail') s.repeatSkips += 1;
    if (!ev.ok) s.failed += 1;
    aiChatTaskStats = s;
    showAiChatLiveStats(s);
    return;
  }
  if (ev.type === 'task_stats') {
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    aiChatTaskStats = ev;
    if (aiChatConvs && aiChatConvs.active) aiChatConvs.active.taskStats = ev;
    restoreAiChatSub();
    return;
  }
  if (ev.type === 'work') {
    // 端点不支持工具时主进程自动降级，开关要跟着回到「对话模式」
    aiChatWork = !!ev.workEnabled;
    if (ev.paused === true || ev.paused === false) aiChatPaused = !!ev.paused;
    syncAiChatComposer();
    syncAiChatButton();
    const sub = $('aiChatSub');
    if (sub)
      sub.textContent = (aiChatConvs?.active?.title || '对话') + (aiChatWork ? ' · 工作模式' : '');
    return;
  }
  if (ev.type === 'sources') {
    // S12b：来源先缓存，done 时挂到最后一条答案上；事件本身不插气泡，避免刷屏。
    const list = Array.isArray(ev.sources) ? ev.sources.slice(0, 8) : [];
    if (list.length) aiChatSources = list;
    return;
  }
  if (ev.type === 'user') {
    pushAiChatEntry({
      kind: 'user',
      text: ev.text,
      page: ev.page,
      refs: ev.refs,
      turnIndex: ev.turnIndex,
    });
    aiChatStreamEntry = null;
    // 用户消息落地后挂三点跳动气泡，等首个 delta 到达再撤掉
    if (typeof removeAiThinkingEntry === 'function') removeAiThinkingEntry();
    pushAiChatEntry({ kind: 'thinking' });
    return;
  }
  if (ev.type === 'delta') {
    if (!aiChatStreamEntry) {
      if (typeof removeAiThinkingEntry === 'function') removeAiThinkingEntry();
      aiChatStreamEntry = { kind: 'ai', text: '' };
      pushAiChatEntry(aiChatStreamEntry);
    }
    aiChatStreamEntry.text += ev.text || '';
    syncAiChatMotionState('streaming');
    const log = $('aiChatLog');
    const bubble =
      log && log.lastElementChild ? log.lastElementChild.querySelector('.ai-bubble') : null;
    // 呼吸光晕：只挂在当前生成气泡外层，历史回复不跟着亮；动作条抢走 last-child 时用兜底查找。
    if (bubble) {
      if (typeof clearAiBreathe === 'function') clearAiBreathe();
      (bubble.closest('.rt-bubble-main') || bubble.parentElement)?.classList.add('ai-breathe-host');
    }
    if (bubble && isAiChatOpen()) {
      // P0：流式阶段保留 .rt-bubble 的 pre-wrap 换行（整段重建时可能已挂 .ai-md），
      // 落定时再由 renderAnswerMarkdown 挂回 .ai-md 切换为排版渲染，避免逐字重排。
      bubble.classList.remove('ai-md');
      bubble.textContent = aiChatStreamEntry.text || '…';
      // R1 逐字流光：每次 delta 重放一次性流光（删除→强制重排→补标记），不改文本结构
      delete bubble.dataset.flow;
      void bubble.offsetWidth;
      bubble.dataset.flow = '';
      aiChatScrollToEnd();
    }
    return;
  }
  if (ev.type === 'plan') {
    // P1-A：模型列出的步骤清单，渲染成可见计划卡（只展示，不干预执行）
    // P4-C：附 progress 数组，随 plan-progress 事件逐步骤更新高亮/打勾。
    if (!ev.convId || ev.convId === aiChatActiveId) {
      const steps = Array.isArray(ev.steps) ? ev.steps.slice(0, 6) : [];
      pushAiChatEntry({
        kind: 'plan',
        steps,
        progress: steps.map(() => 'pending'),
      });
      // V4：计划落库（步骤结构化 + 会话自动标 task）。失败静默，绝不影响可见计划卡。
      // new Function 沙箱单测会抠出本函数，必须 typeof 守卫。
      const taskConvId = String(ev.convId || aiChatActiveId || '');
      if (taskConvId && typeof window !== 'undefined' && omni?.aiTaskStepsSave) {
        try {
          Promise.resolve(
            omni.aiTaskStepsSave(
              taskConvId,
              steps.map((s) => ({ type: 'plan', description: String(s).slice(0, 120) })),
            ),
          ).catch(() => {});
        } catch (_) {}
      }
    }
    return;
  }
  if (ev.type === 'plan-progress') {
    // P4-C：只更新最后一张计划卡的第 stepIndex 步状态，不新增气泡。
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    const card = [...aiChatLog].reverse().find((it) => it.kind === 'plan');
    if (!card || !Array.isArray(card.progress)) return;
    const i = Number(ev.stepIndex);
    if (!Number.isInteger(i) || i < 0 || i >= card.progress.length) return;
    card.progress[i] = ev.status === 'fail' ? 'fail' : 'done';
    if (isAiChatOpen()) renderAiChatLog();
    // V4：同步推进库里的步骤状态；同样要过沙箱 typeof 守卫。
    const taskConvId = String(ev.convId || aiChatActiveId || '');
    if (taskConvId && typeof window !== 'undefined' && omni?.aiTaskStepUpdate) {
      try {
        Promise.resolve(
          omni.aiTaskStepUpdate(taskConvId, i, { status: card.progress[i] }),
        ).catch(() => {});
      } catch (_) {}
    }
    return;
  }
  if (ev.type === 'delivery') {
    // P3 终检结论：只记状态，不插气泡（提示已由 notice 给出）
    return;
  }
  if (ev.type === 'action') {
    if (ev.phase === 'run') {
      pushAiChatEntry({ kind: 'action', text: ev.title, phase: 'run' });
    } else {
      // 找到最后一条进行中的动作条更新状态
      for (let i = aiChatLog.length - 1; i >= 0; i--) {
        const it = aiChatLog[i];
        if (it.kind === 'action' && it.phase === 'run') {
          it.phase = ev.phase;
          it.detail = ev.detail;
          if (ev.phase === 'ok' && String(ev.title || '').startsWith('创建定时任务'))
            it.jumpAuto = true;
          break;
        }
      }
      if (isAiChatOpen()) renderAiChatLog();
    }
    return;
  }
  if (ev.type === 'cli-confirm') {
    // P3：短时高频错误确认尝试，只提示并记录本机审计，不改动任何待确认项。
    if (ev.phase === 'suspicious') {
      toast('检测到多次错误确认尝试，已记录本机审计');
      return;
    }
    // 本机软件写操作确认卡片：pending 时新增可交互卡片，running/done/halt 更新其状态
    if (ev.convId && ev.convId !== aiChatActiveId) return;
    if (ev.phase === 'pending') {
      // P3：同一 id 的 pending 事件可能重放（窗口重连 / 广播重发），只更新不堆叠卡片。
      const existing = aiChatLog.find(
        (it) => it.kind === 'confirm' && it.id === ev.id && it.phase === 'pending',
      );
      if (existing) {
        existing.app = ev.app;
        existing.cmd = ev.cmd;
        existing.cmdText = ev.cmdText || ev.label || ev.cmd;
        existing.label = ev.label;
        existing.mutating = ev.mutating !== false;
        existing.source = ev.source;
        existing.capability = ev.capability;
        existing.level = ev.level;
        existing.reason = ev.reason;
        existing.escalated = !!ev.escalated;
        existing.argvPreview = ev.argvPreview;
        existing.origin = ev.origin;
        existing.expiresAt = ev.expiresAt;
        existing.token = ev.token;
        if (isAiChatOpen()) renderAiChatLog();
      } else {
        pushAiChatEntry({
          kind: 'confirm',
          id: ev.id,
          app: ev.app,
          cmd: ev.cmd,
          cmdText: ev.cmdText || ev.label || ev.cmd,
          label: ev.label,
          mutating: ev.mutating !== false,
          source: ev.source,
          capability: ev.capability,
          level: ev.level,
          reason: ev.reason,
          escalated: !!ev.escalated,
          argvPreview: ev.argvPreview,
          origin: ev.origin,
          expiresAt: ev.expiresAt,
          token: ev.token,
          phase: 'pending',
        });
      }
    } else {
      for (let i = aiChatLog.length - 1; i >= 0; i--) {
        const it = aiChatLog[i];
        if (it.kind === 'confirm' && it.id === ev.id) {
          it.phase = ev.phase;
          it.ok = ev.ok;
          break;
        }
      }
      if (isAiChatOpen()) renderAiChatLog();
    }
    void renderAiCliPanel();
    return;
  }
  if (ev.type === 'notice') {
    pushAiChatEntry({ kind: 'notice', text: ev.text });
    return;
  }
  if (ev.type === 'done') {
    // V2b：AI 有产出 → 当前页标 summarized（活动对话才标；markPageStatus 未命中静默跳过）
    // typeof 守卫：单测用 new Function 抠出本函数时沙箱无 markPageStatus，不能让它抛错
    if ((!ev.convId || ev.convId === aiChatActiveId) && typeof markPageStatus === 'function') {
      markPageStatus('summarized');
    }
    // V4：任务收尾——剩余未终态步骤统一置终态；末步写入时数据层会自动推进 conv.status。
    // 同样要过沙箱 typeof 守卫；任何 IPC 失败都静默，不影响回答渲染。
    const taskConvId = String(ev.convId || aiChatActiveId || '');
    if (
      taskConvId &&
      typeof window !== 'undefined' &&
      omni?.aiTaskStepsList &&
      omni?.aiTaskStepUpdate
    ) {
      try {
        const finalStatus = ev.error ? 'fail' : 'done';
        Promise.resolve(omni.aiTaskStepsList(taskConvId))
          .then((r) => {
            const rest = (r?.steps || []).filter(
              (s) => s.status === 'pending' || s.status === 'running',
            );
            return Promise.all(
              rest.map((s) =>
                omni.aiTaskStepUpdate(taskConvId, s.seq, { status: finalStatus }),
              ),
            );
          })
          .catch(() => {});
      } catch (_) {}
    }
    // P8：把本轮 turnId 挂到最后一条 AI 气泡，「查看工作过程」据此精确取本轮记录
    if (ev.turnId) {
      for (let i = aiChatLog.length - 1; i >= 0; i--) {
        if (aiChatLog[i].kind === 'ai') {
          aiChatLog[i].turnId = String(ev.turnId);
          break;
        }
      }
    }
    if (ev.text) {
      if (!aiChatStreamEntry) {
        pushAiChatEntry({ kind: 'ai', text: ev.text });
      } else if (!aiChatStreamEntry.text) {
        aiChatStreamEntry.text = ev.text; // 非流式端点的整块回包兜底
        if (isAiChatOpen()) renderAiChatLog();
      } else if (aiChatStreamEntry.text !== ev.text) {
        // 工作模式：前面是过渡话术，done 带回的是工具执行后的正式结论，必须单独成条。
        pushAiChatEntry({ kind: 'ai', text: ev.text });
      }
    }
    // 回答落定后给当前气泡补操作栏与追问（流式期间不挂，避免复制到半截文本）
    const finished = aiChatStreamEntry;
    aiChatStreamEntry = null;
    // P1：追问取词在落定时固化到本轮 AI entry。多轮对话里 findAiQuestionBefore
    // 靠索引回溯，工作模式插入额外气泡时会取到早期的「你好」；此处一次绑定终身复用。
    if (typeof findAiQuestionBefore === 'function') {
      if (finished && !finished.question) finished.question = findAiQuestionBefore(finished);
      for (let i = aiChatLog.length - 1; i >= 0; i -= 1) {
        if (aiChatLog[i].kind === 'ai') {
          if (!aiChatLog[i].question) aiChatLog[i].question = findAiQuestionBefore(aiChatLog[i]);
          break;
        }
      }
    }
    if (finished && isAiChatOpen()) {
      const log = $('aiChatLog');
      const rows = log && log.querySelectorAll('.rt-bubble-row:not(.right)');
      const lastRow = rows && rows.length ? rows[rows.length - 1] : null;
      const host = lastRow && lastRow.querySelector('.rt-bubble-main');
      // P0：流式期间气泡是逐字纯文本，落定时一次性切成安全 Markdown 渲染
      // （typeof 守卫兼容 new Function 单测沙箱未注入该函数的场景）
      const bubble = host && host.querySelector('.ai-bubble');
      if (bubble && typeof renderAnswerMarkdown === 'function') {
        renderAnswerMarkdown(bubble, finished.text, finished.sources);
      }
      if (
        host &&
        !host.querySelector('.ai-answer-extras') &&
        typeof buildAiAnswerExtras === 'function'
      ) {
        const extras = buildAiAnswerExtras(finished);
        if (extras) host.appendChild(extras);
      }
    }
    aiChatRunning = false;
    aiChatPaused = false;
    // S10b：本轮受控文件变更数挂到用户气泡；只收计数，不收路径与正文。
    if (Number(ev.fileChanges) > 0) {
      for (let i = aiChatLog.length - 1; i >= 0; i--) {
        if (aiChatLog[i].kind === 'user') {
          aiChatLog[i].fileCount = Number(ev.fileChanges);
          break;
        }
      }
    }
    // S12b：把本轮来源挂到最终答案上，再重绘一次，让 [n] 变成可点击引用。
    if (aiChatSources.length) {
      for (let i = aiChatLog.length - 1; i >= 0; i--) {
        if (aiChatLog[i].kind === 'ai') {
          aiChatLog[i].sources = aiChatSources.slice();
          break;
        }
      }
      aiChatSources = [];
      if (isAiChatOpen()) renderAiChatLog();
    }
    restoreAiChatSub(); // 先把本轮 token 与工具指标写进状态行
    aiChatTurnUsage = null; // 下一轮重新计数
    aiChatTaskStats = null; // S9 下一轮重新累计工具轨迹
    syncAiChatComposer();
    syncAiChatButton();
    // 单测把 handleAiChatEvent 抠进 new Function 沙箱，DOM 钩子不一定注入，需 typeof 守卫
    if (typeof drawAiRefWire === 'function') drawAiRefWire();
    // P8：本轮过程已落盘，失效缓存，下次展开取最新记录
    if (typeof invalidateAiProcess === 'function') invalidateAiProcess();
    // P8：结果区当前停在「过程」页签时即时刷新
    if (!$('aiProcessPanel')?.hidden && typeof renderAiProcessPanel === 'function')
      void renderAiProcessPanel();
    return;
  }
  if (ev.type === 'error') {
    pushAiChatEntry({ kind: 'error', text: ev.text || '出了点问题' });
    // P1-E：额度类错误弹顶部醒目横幅；typeof 守卫兼容 new Function 抽取沙箱
    if (typeof isQuotaErrorCode === 'function' && isQuotaErrorCode(ev.code, ev.text))
      showAiQuotaBanner(ev.text);
    aiChatStreamEntry = null;
    aiChatRunning = false;
    aiChatPaused = false;
    restoreAiChatSub();
    aiChatTaskStats = null; // S9 下一轮重新累计，避免沿用失败前的计数
    syncAiChatComposer();
    syncAiChatButton();
  }
  // P1-E：一次成功回答后自动收起额度提醒（说明额度已恢复或已换模型）
  if (ev.type === 'done' && typeof hideAiQuotaBanner === 'function') hideAiQuotaBanner();
}

function initAiChatUI() {
  const btn = $('btnAiChat');
  // P1-E：额度提醒条的关闭按钮（面板渲染后才存在，guard 兜底）
  const quotaClose = $('aiQuotaBannerClose');
  if (quotaClose) quotaClose.addEventListener('click', hideAiQuotaBanner);
  if (!IS_ELECTRON || !window.omnibox || !omni.aiChatState) {
    if (btn) btn.hidden = true; // Web 演示模式没有主进程模型通道，隐藏入口
    return;
  }
  btn.addEventListener('click', () => {
    if (isAiChatOpen()) closeAiChat();
    else openAiChat();
  });
  omni.onAiChatEvent(handleAiChatEvent);
  // 驾驶模式开关会同步到这里：开启时工作模式按钮禁用，关闭后自动恢复
  if (omni.onAgentState) omni.onAgentState(() => syncAiChatComposer());
  omni.aiChatState()
    .then((s) => {
      aiChatWork = !!(s && s.active && s.active.workEnabled);
      aiChatActiveId = s ? s.activeId : null;
      syncAiChatButton();
    })
    .catch(() => {});
  // 起始页的模型胶囊在面板未打开时也要显示真实状态（只读配置，不取密钥）
  if (typeof omni.aiChatConfigGet === 'function') {
    omni.aiChatConfigGet()
      .then((cfg) => renderAiChatConfig(cfg))
      .catch(() => syncAiHeroModel());
  } else {
    syncAiHeroModel();
  }
}

/* ==================== 8.6 多 AI 圆桌（本地模型 / CLI / 桌面 Agent 协作） ====================
 * 工具栏 🗣 是入口，仍复用通用抽屉。主进程负责调度，渲染层只发 IPC：
 * 不直接访问任何模型端点，也拿不到 API Key / 嘉宾令牌。
 * 状态推送只在原位更新「状态 / 等待 / 记录」三块，不重建输入框，避免打字丢焦点。
 */
let roundtableStateCache = null;
// W6：商店版隐藏外部 CLI 智能体入口（构建标记由 appMeta 异步给出，NSIS 版恒 false）
let storeManagedUi = false;
let rtLastBubbleCount = 0;
let rtChatStickBottom = true;
let rtLastTypingKey = '';
let rtExpandedIds = new Set(); // 长文已展开的消息索引，状态推送重建 DOM 后仍保持
let rtFailedText = ''; // 发送失败时保留的原文，供「重试」使用
let rtActiveTab = 'chat'; // 四标签：chat（消息）/ settings（配置）/ tasks（任务看板）/ automation（自动化任务）
let rtSafetyOpen = false; // 安全说明折叠面板是否展开（重建 DOM 后保持）
let rtCreatingGroup = false; // 群聊栏的「新建项目群」输入框是否展开
let rtMembersOpen = false; // 微信式群成员面板是否展开
let rtEditingMemberId = ''; // 正在编辑群名片的成员 id
const RT_COLLAPSE_AT = 120; // 超过此字数折叠，避免长汇报撑爆可视区

/** 头像确定性分色：按名字 hash 取固定色相，同一名字永远同色，扫读时一眼分清是谁 */
const RT_AVATAR_HUES = [210, 160, 30, 280, 350, 100];
function rtAvatarHue(name) {
  const s = String(name == null ? '' : name);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return RT_AVATAR_HUES[(h >>> 0) % RT_AVATAR_HUES.length];
}

const RT_ADAPTER_NAMES = {
  mock: '模拟嘉宾',
  'openai-http': 'OpenAI 兼容端点',
  'ollama-http': 'Ollama 本地模型',
  cli: '命令行智能体',
  manual: '人工中转',
  join: 'MCP / HTTP 桥接',
};
const RT_PRESETS = {
  mock: { name: '模拟嘉宾', role: '零配置演示', adapter: 'mock' },
  ollama: {
    name: '本地模型',
    role: '本地推理',
    adapter: 'ollama-http',
    endpoint: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
  },
  openai: {
    name: '兼容模型',
    role: '本地推理',
    adapter: 'openai-http',
    endpoint: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
  },
  cli: {
    name: '命令行智能体',
    role: '命令行执行',
    adapter: 'cli',
    command: 'rea',
    args: ['-p', '{prompt}'],
  },
  join: { name: '桌面 Agent', role: 'MCP / HTTP 接入', adapter: 'join' },
  manual: { name: '人工中转', role: '复制粘贴接入', adapter: 'manual' },
};
const RT_PRESET_LABELS = {
  mock: '模拟嘉宾',
  ollama: 'Ollama 模型',
  openai: 'OpenAI 兼容端点',
  cli: '命令行智能体',
  join: 'MCP / HTTP 桥接',
  manual: '人工中转',
};

function rtEsc(v) {
  return escapeHtml(String(v == null ? '' : v));
}
/** 兼容旧状态：没有 groups 字段时按单群兜底，避免升级过程中面板空白 */
function rtGroups() {
  const s = roundtableStateCache || {};
  if (Array.isArray(s.groups) && s.groups.length) return s.groups;
  return [
    {
      id: s.activeGroupId || 'default',
      name: s.groupName || s.topic || '默认项目群',
      active: true,
      memberCount: (s.participants || []).length,
      lastMessage: '',
      running: !!s.running,
    },
  ];
}
/**
 * 项目群面板的当前宿主：抽屉打开时是 #panelBody，AI 工作区切到「项目群」时是 #aiGroupsBody。
 * 事件绑定与 live 刷新都走这里，保证同一套项目群逻辑在两个界面都能用。
 */
function rtActiveBody() {
  if (aiWorkspaceView === 'groups') {
    const host = $('aiGroupsBody');
    if (host) return host;
  }
  return isDrawerOpen() && panelKind === 'roundtable' ? $('panelBody') : null;
}

/** 左侧栏点群：切到该群并刷新列表与主面板（沿用主面板切群的内核调用） */
async function rtSidebarSwitchGroup(id) {
  if (!id || id === rtGroupId()) return;
  if (!window.omnibox || typeof omni.roundtableGroupSwitch !== 'function') {
    toast('Web 演示：切换项目群仅在桌面端可用');
    return;
  }
  try {
    const r = await omni.roundtableGroupSwitch({ groupId: id });
    if (r && r.ok === false) {
      toast(r.error || '切换失败');
      return;
    }
    rtExpandedIds.clear();
    rtFailedText = '';
    rtMembersOpen = false;
    rtEditingMemberId = '';
    setRoundtableState(await omni.roundtableState());
    renderAiGroupList();
    const body = rtActiveBody();
    if (body) renderRoundtablePanel(body);
  } catch (e) {
    toast('切换失败：' + (e?.message || e));
  }
}

/**
 * 切换 AI 工作区视图：会话（对话列表 + 对话流）/ 项目群（复用项目群面板）/
 * 工作区（V5d 只读聚合：标签组 / 资料 / 笔记 / 任务 / 输出）。
 * 三个视图共用同一套左侧栏控件，只有主区挂载点互相让位。
 */
function setAiWorkspaceView(view) {
  return aiUiController.setWorkspaceView(view);
}

/** 把项目群面板渲染进 AI 工作区；事件沿用 bindRoundtableActions，避免两套逻辑 */
function renderAiGroupsWorkspace() {
  const body = $('aiGroupsBody');
  if (!body) return;
  const s = roundtableStateCache || {};
  if (!window.omnibox || typeof omni.roundtableState !== 'function') {
    body.innerHTML =
      '<div class="rt-empty"><div class="rt-empty-mark" aria-hidden="true"></div>' +
      '<b>Web 演示模式</b><span>项目群调度内核仅在桌面端可用。</span></div>';
    return;
  }
  // 内嵌视图不显示抽屉专属的关闭按钮：这里由「返回会话」和侧栏切换负责退出
  body.classList.add('rt-panel-body');
  renderRoundtablePanel(body);
  const close = body.querySelector('#panelClose');
  if (close) close.remove();
  updateRoundtableLive();
  void omni.roundtableState()
    .then((fresh) => {
      if (aiWorkspaceView === 'groups') setRoundtableState(fresh);
    })
    .catch(() => {});
}

/* V5d 工作区聚合：数据投影与 HTML 生成位于 workspace-model，app 只保留控制器接线。 */
async function renderWorkspaceAgg() {
  return aiUiController.renderWorkspace();
}

function rtGroupId() {
  return (roundtableStateCache && roundtableStateCache.activeGroupId) || rtGroups()[0].id;
} /** 所有写操作都带 group：不传则由主进程落到当前群 */
function rtWithGroup(extra) {
  return { ...(extra || {}), group: rtGroupId() };
}
function rtOn() {
  return !!(roundtableStateCache && roundtableStateCache.enabled);
}
function rtAdapterName(a) {
  return RT_ADAPTER_NAMES[a] || String(a || '未知');
}
function rtTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  } catch (e) {
    return '';
  }
}

function rtGroupSignature(s) {
  return rtGroups()
    .map((g) => g.id + ':' + g.name + ':' + (g.memberCount || 0) + ':' + (g.active ? '1' : '0'))
    .join('|');
}

function setRoundtableState(s) {
  if (!s) return;
  const prev = roundtableStateCache ? rtGroupSignature(roundtableStateCache) : '';
  roundtableStateCache = s;
  // 群列表变化（新建 / 切换 / 改名 / 成员变动）时重建横排栏；普通消息推送不动 DOM
  const host = rtActiveBody();
  if (prev !== rtGroupSignature(s)) {
    if (host) renderGroupRail(host);
    if (aiWorkspaceView === 'groups') renderAiGroupList();
  }
  renderRoundtableBar(s);
}

function renderRoundtableBar(s) {
  const on = !!(s && s.enabled);
  const btn = $('btnRoundtable'),
    badge = $('roundtableBadge');
  if (btn) btn.classList.toggle('rt-on', on);
  if (badge) badge.hidden = !on;
  if (rtActiveBody()) updateRoundtableLive();
}

async function rtApply(patch) {
  try {
    const s = await omni.roundtableConfig(rtWithGroup(patch));
    if (s) setRoundtableState(s);
    return s;
  } catch (e) {
    toast('配置失败：' + (e?.message || e));
    return null;
  }
}

function rtGuestCard(p) {
  const a = p.adapter || 'mock';
  const http = a === 'openai-http' || a === 'ollama-http';
  const opts = Object.keys(RT_ADAPTER_NAMES)
    .filter((k) => !(storeManagedUi && k === 'cli'))
    .map(
      (k) =>
        '<option value="' +
        k +
        '"' +
        (k === a ? ' selected' : '') +
        '>' +
        rtEsc(RT_ADAPTER_NAMES[k]) +
        '</option>',
    )
    .join('');
  let detail = '';
  if (http) {
    detail =
      '<label class="rt-label">端点<input class="rt-input" data-field="endpoint" value="' +
      rtEsc(p.endpoint) +
      '" placeholder="http://127.0.0.1:11434"></label>' +
      '<label class="rt-label">模型<input class="rt-input" data-field="model" value="' +
      rtEsc(p.model) +
      '" placeholder="qwen2.5:7b"></label>' +
      '<label class="rt-label">API Key（可选）<input class="rt-input" type="password" data-field="apiKey" value="" placeholder="' +
      (p.hasKey ? '已配置，留空不改' : '本地服务通常不需要') +
      '"></label>' +
      '<label class="rt-label">备用模型路由（可选，JSON 数组）<textarea class="rt-input" rows="2" data-field="routes" placeholder=\'[{"adapter":"openai-http","endpoint":"http://127.0.0.1:1235/v1","model":"qwen2.5:0.5b","capability":"fast"}]\'>' +
      rtEsc(
        JSON.stringify(
          (p.routing || [])
            .filter((r) => r.label !== '主端点')
            .map((r) => ({
              adapter: r.adapter,
              endpoint: r.endpoint,
              model: r.model,
              capability: r.capability,
              label: r.label,
            })),
        ),
      ) +
      '</textarea></label>' +
      '<div class="rt-hint">识别能力：' +
      rtEsc(p.capability || 'general') +
      ' · 主端点健康：' +
      ((p.routing || [])[0]?.healthy ? '是' : '冷却中') +
      '</div>';
  } else if (storeManagedUi && a === 'cli') {
    // 商店版：旧存档里可能残留 CLI 嘉宾，只提示不可用，不渲染任何配置入口
    detail =
      '<div class="rt-hint">Microsoft Store 版不支持启动外部命令行程序，该嘉宾不会发言。</div>';
  } else if (a === 'cli') {
    detail =
      '<label class="rt-label">命令<input class="rt-input" data-field="command" value="' +
      rtEsc(p.command) +
      '" placeholder="rea / codex / opencode"></label>' +
      '<label class="rt-label">参数（空格分隔，{prompt} 为问题占位）<input class="rt-input" data-field="args" value="' +
      rtEsc((p.args || []).join(' ')) +
      '" placeholder="-p {prompt}"></label>' +
      '<label class="rt-label">额外环境变量（空格或逗号分隔）<input class="rt-input" data-field="envAllowlist" value="' +
      rtEsc((p.envAllowlist || []).join(' ')) +
      '" placeholder="例如：ANTHROPIC_API_KEY OPENAI_BASE_URL"></label>' +
      '<div class="rt-hint">子进程只继承系统基础变量（PATH / HOME / TEMP 等）。' +
      '要让它读到你自己的 Key 或代理设置，必须在这里显式列出变量名；' +
      'NODE_OPTIONS 这类能改变启动行为的变量会被忽略。</div>';
  } else if (a === 'join') {
    detail =
      '<div class="rt-hint">' +
      (p.hasToken ? '接入令牌已生成 · 点「复制接入信息」可发给桌面 Agent' : '尚未生成令牌') +
      '</div>';
  } else if (a === 'manual') {
    detail =
      '<div class="rt-hint">轮到这位嘉宾时，面板会给出提示词；复制给桌面 Agent，再把回复粘回来。</div>';
  }
  return (
    '<div class="rt-guest" data-rt-guest="' +
    rtEsc(p.id) +
    '">' +
    '<div class="rt-guest-head"><span class="rt-index">' +
    rtEsc(p.adapter || a) +
    '</span>' +
    '<strong>' +
    rtEsc(p.name) +
    '</strong><span class="rt-kind">' +
    rtEsc(rtAdapterName(a)) +
    '</span>' +
    '<button class="rt-remove" data-rt-remove="' +
    rtEsc(p.id) +
    '" type="button" title="移除嘉宾">×</button></div>' +
    '<label class="rt-label">名字<input class="rt-input" data-field="name" value="' +
    rtEsc(p.name) +
    '"></label>' +
    '<label class="rt-label">身份<input class="rt-input" data-field="role" value="' +
    rtEsc(p.role) +
    '" placeholder="例如：质疑者"></label>' +
    '<label class="rt-label">发言风格（可选）<input class="rt-input" data-field="hint" value="' +
    rtEsc(p.hint) +
    '" placeholder="例如：先反问再下结论"></label>' +
    '<label class="rt-label">接入方式<select class="rt-input" data-field="adapter">' +
    opts +
    '</select></label>' +
    detail +
    '</div>'
  );
}

/** 空状态：图形标记 + 标题 + 引导文案 + 可选行动按钮（三级空状态统一入口） */
function rtEmptyState(title, desc, actionHtml) {
  return (
    '<div class="rt-empty"><span class="rt-empty-mark" aria-hidden="true"></span>' +
    '<strong>' +
    rtEsc(title) +
    '</strong><span>' +
    rtEsc(desc) +
    '</span>' +
    (actionHtml || '') +
    '</div>'
  );
}

/** 项目群横排切换栏：微信式群列表在窄抽屉里压成可横滑的群标签，＋ 新建工作项目群 */
function rtGroupRailHtml() {
  const chips = rtGroups()
    .map(
      (g) =>
        '<button class="rt-group-chip' +
        (g.active ? ' active' : '') +
        '" data-rt-group="' +
        rtEsc(g.id) +
        '"' +
        ' type="button" aria-pressed="' +
        (g.active ? 'true' : 'false') +
        '" title="' +
        rtEsc(g.lastMessage || g.name) +
        '">' +
        '<span class="rt-chip-name">' +
        rtEsc(g.name) +
        '</span>' +
        '<span class="rt-chip-meta">' +
        (g.memberCount || 0) +
        '</span>' +
        '</button>',
    )
    .join('');
  const form = rtCreatingGroup
    ? '<div class="rt-group-form">' +
      '<input class="rt-input" id="rtNewGroupName" placeholder="新群名称，如：毕设论文协作" aria-label="新项目群名称">' +
      '<button class="ag-btn primary" data-rt-group-create type="button">创建</button>' +
      '<button class="ag-btn" data-rt-group-create-cancel type="button">取消</button>' +
      '</div>'
    : '';
  return (
    chips +
    '<button class="rt-group-add" data-rt-group-new type="button" aria-label="新建项目群" title="新建项目群">＋</button>' +
    form
  );
}

function renderGroupRail(body) {
  const rail = body.querySelector('#rtGroupList');
  if (rail) rail.innerHTML = rtGroupRailHtml();
}

/** 状态推送时只同步高亮与计数，不重建 DOM（否则会打断「新建群」输入框） */
function syncGroupRail(body) {
  const groups = rtGroups();
  for (const btn of body.querySelectorAll('[data-rt-group]')) {
    const g = groups.find((x) => x.id === btn.dataset.rtGroup);
    btn.classList.toggle('active', !!(g && g.active));
    btn.setAttribute('aria-pressed', g && g.active ? 'true' : 'false');
    const meta = btn.querySelector('.rt-chip-meta');
    if (meta && g) meta.textContent = String(g.memberCount || 0);
  }
}

/** 微信式群成员：头像 + 名称 + 职务 + 接入方式，点编辑改自己的群名片 */
function rtMembersHtml(s) {
  const members = s.participants || [];
  const rows = members.length
    ? members
        .map((p) => {
          const hue = rtAvatarHue(p.name);
          const av =
            '<div class="rt-avatar" aria-hidden="true" style="--rt-h:' +
            hue +
            '">' +
            rtEsc(
              String(p.name || '?')
                .trim()
                .slice(0, 1)
                .toUpperCase(),
            ) +
            '</div>';
          if (rtEditingMemberId === p.id) {
            return (
              '<div class="rt-member-row editing" data-rt-member="' +
              rtEsc(p.id) +
              '">' +
              '<div class="rt-member-fields">' +
              '<label class="rt-label">名称<input class="rt-input" data-member-field="name" value="' +
              rtEsc(p.name) +
              '"></label>' +
              '<label class="rt-label">职务<input class="rt-input" data-member-field="role" value="' +
              rtEsc(p.role) +
              '" placeholder="例如：代码审查"></label>' +
              '<label class="rt-label">风格（可选）<input class="rt-input" data-member-field="hint" value="' +
              rtEsc(p.hint) +
              '" placeholder="例如：先给结论再列依据"></label>' +
              '</div>' +
              '<div class="rt-member-edit-actions">' +
              '<button class="ag-btn primary" data-rt-member-save="' +
              rtEsc(p.id) +
              '" type="button">保存名片</button>' +
              '<button class="ag-btn" data-rt-member-cancel type="button">取消</button>' +
              '</div></div>'
            );
          }
          return (
            '<div class="rt-member-row" data-rt-member="' +
            rtEsc(p.id) +
            '">' +
            av +
            '<div class="rt-member-info"><strong>' +
            rtEsc(p.name) +
            '</strong>' +
            '<span>' +
            rtEsc(p.role || '未填职务') +
            '</span>' +
            '<small>' +
            rtEsc(rtAdapterName(p.adapter)) +
            '</small></div>' +
            '<button class="rt-member-edit" data-rt-member-edit="' +
            rtEsc(p.id) +
            '" type="button" aria-label="编辑 ' +
            rtEsc(p.name) +
            ' 的群名片">编辑</button>' +
            '</div>'
          );
        })
        .join('')
    : rtEmptyState('群里还没有成员', '从下面选一位本地 Agent 入群，入群时填好名称和职务', '');
  return (
    '<div class="rt-members-head"><strong>群成员 · <span id="rtMemberCount">' +
    members.length +
    '</span></strong>' +
    '<button class="rt-member-close" data-rt-member-close type="button" aria-label="收起群成员">×</button></div>' +
    '<div class="rt-member-list">' +
    rows +
    '</div>' +
    '<div class="rt-members-add"><span>添加成员</span><div class="rt-presets">' +
    Object.keys(RT_PRESETS)
      .filter((k) => !(storeManagedUi && k === 'cli'))
      .map(
        (k) =>
          '<button class="ag-btn" data-rt-preset="' +
          k +
          '" type="button">＋ ' +
          rtEsc(RT_PRESET_LABELS[k] || RT_PRESETS[k].name || k) +
          '</button>',
      )
      .join('') +
    '</div></div>'
  );
}

function renderMembersPanel(body) {
  const panel = body.querySelector('#rtMembers');
  if (!panel) return;
  panel.hidden = !rtMembersOpen;
  if (rtMembersOpen) panel.innerHTML = rtMembersHtml(roundtableStateCache || {});
  const chatSec = body.querySelector('.rt-chat-sec');
  if (chatSec) chatSec.hidden = rtMembersOpen;
}

/** 切换「群消息 / 群设置 / 任务看板 / 自动化任务」标签：只切显隐，不重建 DOM，避免输入框丢焦点 */
function rtSwitchTab(body, tab) {
  rtActiveTab = tab === 'settings' || tab === 'tasks' || tab === 'automation' ? tab : 'chat';
  body.querySelectorAll('[data-rt-tab]').forEach((b) => {
    const on = b.dataset.rtTab === rtActiveTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  body.querySelectorAll('[data-rt-pane]').forEach((p) => {
    p.hidden = p.dataset.rtPane !== rtActiveTab;
  });
  // 自动化任务面板按需渲染进专用宿主，避免 renderManagerPanel 重写整个项目群抽屉
  if (rtActiveTab === 'automation') {
    const host = body.querySelector('#rtManagerHost');
    if (host) void renderManagerPanel(host);
  }
}

function renderRoundtablePanel(body) {
  const s = roundtableStateCache || {
    participants: [],
    messages: [],
    topic: '',
    rounds: 2,
    host: {},
  };
  const rounds = String(s.rounds || 2);
  body.classList.add('rt-panel-body');
  body.innerHTML =
    '<div class="panel-head"><h2>AI 工作项目群 <span class="rt-group-sub" id="rtGroupSub"></span></h2><button class="icon-btn" id="panelClose" type="button" title="关闭">×</button></div>' +
    '<div class="rt-tabs" role="tablist" aria-label="项目群视图">' +
    '<button class="rt-tab' +
    (rtActiveTab === 'chat' ? ' active' : '') +
    '" data-rt-tab="chat" type="button" role="tab" aria-selected="' +
    (rtActiveTab === 'chat') +
    '">群消息</button>' +
    '<button class="rt-tab' +
    (rtActiveTab === 'settings' ? ' active' : '') +
    '" data-rt-tab="settings" type="button" role="tab" aria-selected="' +
    (rtActiveTab === 'settings') +
    '">群设置</button>' +
    '<button class="rt-tab' +
    (rtActiveTab === 'tasks' ? ' active' : '') +
    '" data-rt-tab="tasks" type="button" role="tab" aria-selected="' +
    (rtActiveTab === 'tasks') +
    '">任务看板</button>' +
    '<button class="rt-tab' +
    (rtActiveTab === 'automation' ? ' active' : '') +
    '" data-rt-tab="automation" type="button" role="tab" aria-selected="' +
    (rtActiveTab === 'automation') +
    '">自动化任务</button>' +
    '</div>' +
    '<div class="rt-panes">' +
    '<div class="rt-pane" data-rt-pane="chat"' +
    (rtActiveTab === 'chat' ? '' : ' hidden') +
    ' role="tabpanel">' +
    '<div class="rt-groups" id="rtGroupList" aria-label="工作项目群列表"></div>' +
    '<div class="rt-statusbar" id="rtStatusBar"></div>' +
    '<div id="rtWait"></div>' +
    '<div class="rt-members" id="rtMembers" hidden aria-label="群成员列表"></div>' +
    '<div class="rt-chat-sec"><h3>群消息 <span class="ag-count" id="rtMsgCount"></span></h3>' +
    '<div class="rt-chat" id="rtChat"><div class="rt-chat-msgs" id="rtTranscript" role="log" aria-live="polite" aria-relevant="additions" aria-label="群消息记录"></div></div>' +
    '<div class="rt-send-error" id="rtSendError" role="alert" hidden></div>' +
    '<div class="rt-composer ai-inputbar">' +
    '<div class="ai-toggles">' +
    '<button class="ai-chip on" type="button" data-rt-members-toggle title="提及群成员">@ 当前群</button>' +
    '<button class="ai-chip' +
    (aiChatWork ? ' on' : '') +
    '" id="rtWorkToggle" type="button" title="开启后 AI 可以操作当前网页，每一步都会显示在对话里">工作模式</button>' +
    '</div>' +
    '<div class="ai-composer"><textarea class="rt-compose-input" id="rtComposeInput" rows="2" placeholder="问群，或交给本机执行…" aria-label="群消息输入框"></textarea></div>' +
    '<div class="ai-composer-foot">' +
    '<button class="ai-foot-btn" id="rtComposeMention" type="button" data-rt-members-toggle title="选择群成员" aria-label="选择群成员">@</button>' +
    '<button class="ai-foot-btn" type="button" data-rt-goto="tasks" title="查看本机任务看板">本机任务 <span aria-hidden="true">⌄</span></button>' +
    '<button class="ai-foot-btn" id="rtComposeQuick" type="button" title="群消息妙招" aria-expanded="false">妙招</button>' +
    '<span class="ai-foot-grow"></span>' +
    '<span class="ai-model-pill" id="rtComposePill" aria-live="polite">本机任务</span>' +
    '<button class="ai-foot-btn ai-plug" type="button" data-rt-goto="settings" title="群设置" aria-label="群设置">⚙</button>' +
    '<button class="ai-foot-btn" type="button" data-rt-goto="tasks" title="任务看板" aria-label="任务看板">⊞</button>' +
    '<button class="ai-send" id="rtComposeSend" type="button" title="发送（Ctrl+Enter）" aria-label="发送">↑</button>' +
    '</div>' +
    '<div class="rt-quick-menu" id="rtComposeQuickMenu" hidden>' +
    '<button class="ai-chip" type="button" data-rt-quick-prompt="请总结本群最近的工作汇报，列出结论与待办。">总结群汇报</button>' +
    '<button class="ai-chip" type="button" data-rt-quick-prompt="有哪些任务还没完成？按负责人列出来。">列出未完成任务</button>' +
    '<button class="ai-chip" type="button" data-rt-quick-prompt="基于当前主题，给每位成员安排下一步行动。">安排下一步</button>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div class="rt-pane" data-rt-pane="settings"' +
    (rtActiveTab === 'settings' ? '' : ' hidden') +
    ' role="tabpanel">' +
    '<div class="ag-sec"><h3>协作状态 <span class="ag-count" id="rtStatusText"></span></h3><div class="ag-card" id="rtStatusCard"></div></div>' +
    '<div class="ag-sec"><h3>群设置 <span class="ag-count">名称 / 主题 / 轮数</span></h3><div class="ag-card">' +
    '<label class="rt-label">群名称<input class="rt-input" id="rtGroupName" value="' +
    rtEsc(s.groupName || (rtGroups().find((g) => g.active) || {}).name || '默认项目群') +
    '"></label>' +
    '<label class="rt-label">群主题<input class="rt-input" id="rtTopic" value="' +
    rtEsc(s.topic) +
    '" placeholder="例如：本地多 AI 如何协作"></label>' +
    '<label class="rt-label">轮数<select class="rt-input" id="rtRounds">' +
    [1, 2, 3, 4, 5]
      .map(
        (n) =>
          '<option value="' +
          n +
          '"' +
          (String(n) === rounds ? ' selected' : '') +
          '>' +
          n +
          ' 轮</option>',
      )
      .join('') +
    '</select></label>' +
    '<div class="rt-actions"><button class="ag-btn primary" id="rtStart" type="button">开始汇报</button>' +
    '<button class="ag-btn" id="rtPause" type="button">暂停</button>' +
    '<button class="ag-btn" id="rtResume" type="button">继续</button>' +
    '<button class="ag-btn" id="rtStop" type="button">停止</button>' +
    '<button class="ag-btn warn" id="rtClear" type="button">清空记录</button>' +
    '<button class="ag-btn warn" id="rtGroupDelete" type="button" title="删除当前项目群（不可恢复）">删除本群</button></div>' +
    '</div></div>' +
    '<div class="ag-sec"><h3>群成员 <span class="ag-count" id="rtGuestCount"></span></h3><div id="rtGuests"></div>' +
    '<div class="rt-presets">' +
    Object.keys(RT_PRESETS)
      .filter((k) => !(storeManagedUi && k === 'cli'))
      .map(
        (k) =>
          '<button class="ag-btn" data-rt-preset="' +
          k +
          '" type="button">＋ ' +
          rtEsc(RT_PRESET_LABELS[k] || RT_PRESETS[k].name || k) +
          '</button>',
      )
      .join('') +
    '</div></div>' +
    '<div class="rt-safety">' +
    '<button class="rt-safety-toggle" id="rtSafetyToggle" type="button" aria-expanded="' +
    rtSafetyOpen +
    '" aria-controls="rtSafetyBody">' +
    '<span class="rt-safety-ico" aria-hidden="true">ⓘ</span><span>安全说明</span>' +
    '<span class="rt-safety-caret" aria-hidden="true">' +
    (rtSafetyOpen ? '▾' : '▸') +
    '</span>' +
    '</button>' +
    '<div class="rt-safety-body" id="rtSafetyBody"' +
    (rtSafetyOpen ? '' : ' hidden') +
    '>协作桥只监听 127.0.0.1，每次开启都换新令牌；' +
    'API Key 与嘉宾令牌不会显示在页面状态里，只能通过「复制接入信息」一次性拿到。模型端点限制为本机地址；命令行智能体不使用 shell。' +
    (storeManagedUi ? 'Microsoft Store 版不提供命令行智能体接入。' : '') +
    '点「关闭协作」或退出浏览器都会立即停服。</div>' +
    '</div>' +
    '</div>' +
    '<div class="rt-pane" data-rt-pane="tasks"' +
    (rtActiveTab === 'tasks' ? '' : ' hidden') +
    ' role="tabpanel">' +
    '<div class="ag-sec"><h3>新建任务 <span class="ag-count">建好后让 Agent 认领</span></h3><div class="ag-card">' +
    '<label class="rt-label">任务标题<input class="rt-input" id="rtTaskTitle" placeholder="例如：修复安装包静默参数" maxlength="120"></label>' +
    '<label class="rt-label">所属项目<input class="rt-input" id="rtTaskProject" placeholder="可选" maxlength="80"></label>' +
    '<div class="rt-actions"><button class="ag-btn primary" id="rtTaskCreate" type="button">创建任务</button></div>' +
    '</div></div>' +
    '<div class="ag-sec"><h3>任务列表 <span class="ag-count" id="rtTaskCount"></span></h3>' +
    '<div id="rtTaskBoard"></div></div>' +
    '</div>' +
    '<div class="rt-pane" data-rt-pane="automation"' +
    (rtActiveTab === 'automation' ? '' : ' hidden') +
    ' role="tabpanel">' +
    '<div id="rtManagerHost"></div>' +
    '</div>' +
    '</div>' +
    '</div>';

  const guests = body.querySelector('#rtGuests');
  if (guests)
    guests.innerHTML =
      (s.participants || []).map(rtGuestCard).join('') ||
      rtEmptyState(
        '还没有成员',
        '添加一位 Agent，群就能开始协作',
        '<button class="ag-btn primary" data-rt-quick="mock" type="button">＋ 添加模拟嘉宾</button>',
      );
  renderGroupRail(body);
  renderMembersPanel(body);
  bindRoundtableActions(body);
  updateRoundtableLive();
  // 面板重建（切群 / 状态刷新）后若停在自动化任务标签，补渲染专用宿主
  if (rtActiveTab === 'automation') {
    const host = body.querySelector('#rtManagerHost');
    if (host) void renderManagerPanel(host);
  }
}

function updateRoundtableLive() {
  const s = roundtableStateCache;
  const body = rtActiveBody();
  if (!s || !body) return;
  const esc = rtEsc;
  const members = (s.participants || []).length;
  const msgCount = (s.messages || []).length;
  const wid = s.running && s.host?.waitingFor;
  // 输入条状态胶囊：沿用首页 AI 的 model pill 视觉，内容取真实协作状态
  const composePill = body.querySelector('#rtComposePill');
  if (composePill) {
    composePill.textContent = (rtOn() ? '协作中' : '本机任务') + ' · ' + members + ' 位成员';
    composePill.classList.toggle('ready', rtOn());
  }

  // 紧凑状态条（消息标签顶部）：取代原 100px 大卡片，一行看清协作/轮次/等待
  const bar = body.querySelector('#rtStatusBar');
  if (bar) {
    const dot = rtOn() ? (s.running ? 'on' : 'idle') : 'off';
    let label;
    if (!rtOn()) label = '协作未开启';
    else if (!s.running) label = s.resumable ? '有未完成断点 · 点「继续」' : '协作已开启 · 待开始';
    else if (s.paused) label = '已暂停 · 第 ' + (s.host?.currentRound || 1) + ' 轮';
    else label = '第 ' + (s.host?.currentRound || 1) + ' 轮 · ' + (s.host?.waitingName || '进行中');
    bar.innerHTML =
      '<span class="rt-bar-dot ' +
      dot +
      '" aria-hidden="true"></span>' +
      '<span class="rt-bar-label">' +
      esc(label) +
      '</span>' +
      '<span class="rt-bar-count">' +
      members +
      ' 位成员</span>' +
      '<button class="rt-bar-members" data-rt-members-toggle type="button" aria-expanded="' +
      rtMembersOpen +
      '">' +
      (rtMembersOpen ? '收起成员' : '成员') +
      '</button>' +
      '<button class="rt-bar-set" data-rt-goto="settings" type="button" aria-label="打开群设置">设置</button>';
  }
  syncGroupRail(body);

  const taskBoard = body.querySelector('#rtTaskBoard');
  if (taskBoard) {
    const list = (s.tasks || []).slice().reverse();
    const taskCount = body.querySelector('#rtTaskCount');
    if (taskCount) {
      const open = list.filter((t) => t.status === 'open' || t.status === 'claimed').length;
      const done = list.filter((t) => t.status === 'done').length;
      taskCount.textContent = list.length
        ? '待办 ' + open + ' · 待验收 ' + done + ' · 共 ' + list.length
        : '暂无任务';
    }
    taskBoard.innerHTML = list.length
      ? list.map(rtTaskCard).join('')
      : rtEmptyState('还没有任务', '在这里建任务，Agent 认领后完成后会自动进入待验收。', '');
  }

  const statusText = body.querySelector('#rtStatusText');
  if (statusText)
    statusText.textContent = s.running
      ? s.paused
        ? '已暂停 · 第 ' + (s.host?.currentRound || 1) + ' 轮'
        : '第 ' + (s.host?.currentRound || 1) + ' 轮 · ' + (s.host?.waitingName || '进行中')
      : s.resumable
        ? '有断点可继续'
        : rtOn()
          ? '已开启 · 待开始'
          : '未开启';

  const card = body.querySelector('#rtStatusCard');
  if (card) {
    const hub = s.hub || {};
    const portNote =
      hub.portFallback && hub.defaultPort
        ? '<br><span class="rt-hint">默认端口 ' +
          esc(hub.defaultPort) +
          ' 已被占用，本次改用 ' +
          esc(hub.port) +
          '；外部 Agent 会自动从连接信息文件读到新端口。</span>'
        : '';
    card.innerHTML = rtOn()
      ? '本机协作桥：<strong>' +
        esc(hub.baseUrl || '启动中…') +
        '</strong>' +
        portNote +
        '<br>令牌：<strong>已隐藏（复制接入信息可取）</strong>' +
        '<br>嘉宾 <strong>' +
        (s.participants || []).length +
        '</strong> 位 · 已发言 <strong>' +
        (s.stats?.turns || 0) +
        '</strong> 次' +
        (s.stats?.errors ? ' · 失败 <strong>' + s.stats.errors + '</strong> 次' : '') +
        '<div class="rt-actions"><button class="ag-btn" data-rt-act="toggle" type="button">关闭协作</button>' +
        '<button class="ag-btn primary" data-rt-act="copy" type="button">复制接入信息</button></div>'
      : '协作模式未开启。开启后会启动本机回环桥，本地模型 / CLI 智能体 / 支持 MCP 的桌面 Agent 才能加入项目群。' +
        '<div class="rt-actions"><button class="ag-btn primary" data-rt-act="toggle" type="button">开启协作</button></div>';
  }

  const gc = body.querySelector('#rtGuestCount');
  if (gc) gc.textContent = members + ' 位';
  const mc = body.querySelector('#rtMsgCount');
  if (mc) mc.textContent = msgCount + ' 条';
  const rtMemberCount = body.querySelector('#rtMemberCount');
  if (rtMemberCount) rtMemberCount.textContent = members;
  body.querySelectorAll('[data-rt-members-toggle]').forEach((toggle) => {
    toggle.setAttribute('aria-expanded', rtMembersOpen ? 'true' : 'false');
    if (toggle.classList.contains('rt-bar-members'))
      toggle.textContent = rtMembersOpen ? '收起成员' : '成员';
  });
  // 按钮状态：开始需至少 1 位成员且不在运行；停止仅运行时可用；清空仅有时可用
  const start = body.querySelector('#rtStart');
  if (start) {
    start.disabled = !!s.running || members === 0;
    start.title =
      members === 0
        ? '先在下方添加至少一位成员'
        : s.running
          ? '汇报进行中'
          : s.resumable
            ? '重新开始会清除已有断点'
            : '开始本轮汇报';
  }
  const pause = body.querySelector('#rtPause');
  if (pause) {
    pause.disabled = !s.running || !!s.paused;
    pause.title = pause.disabled ? '当前没有可暂停的汇报' : '保存断点并暂停';
  }
  const resume = body.querySelector('#rtResume');
  if (resume) {
    resume.disabled = !(s.paused || s.resumable);
    resume.title = resume.disabled ? '没有可恢复的断点' : '从断点继续汇报';
  }
  const stop = body.querySelector('#rtStop');
  if (stop) {
    stop.disabled = !s.running;
    stop.title = s.running ? '停止当前汇报（断点会被清除）' : '当前没有进行中的汇报';
  }
  const clear = body.querySelector('#rtClear');
  if (clear) {
    clear.disabled = msgCount === 0;
    clear.title = msgCount === 0 ? '暂无记录可清空' : '清空全部记录';
  }

  const wait = body.querySelector('#rtWait');
  if (wait) {
    if (!wid) {
      // 等待区并入状态条：空闲时不占独立区块，直接清空
      wait.innerHTML = '';
    } else {
      const p = (s.participants || []).find((x) => x.id === wid);
      const name = p?.name || s.host?.waitingName || '嘉宾';
      if (p?.adapter === 'manual') {
        wait.innerHTML =
          '<div class="rt-wait-card">轮到 <strong>' +
          esc(name) +
          '</strong> 发言。把下面的话复制给这位桌面 Agent，再把回复粘回来。' +
          '<div class="rt-hint">当前主题：' +
          esc(s.topic) +
          ' · 第 ' +
          (s.host?.currentRound || 1) +
          ' 轮 · 前面 ' +
          Math.max(0, (s.messages || []).length - 1) +
          ' 条记录</div>' +
          '<textarea class="rt-reply" id="rtReply" placeholder="把对方的回复粘贴到这里…"></textarea>' +
          '<div class="rt-actions"><button class="ag-btn primary" data-rt-act="answer" type="button">提交回复</button></div></div>';
      } else {
        wait.innerHTML =
          '<div class="rt-wait-card">正在等待 <strong>' +
          esc(name) +
          '</strong> 通过 MCP / HTTP 桥发言…' +
          '<div class="rt-hint">接入方法见「复制接入信息」。Agent 调用 roundtable_say 或 POST /say 后会自动继续。</div>' +
          '<div class="rt-actions"><button class="ag-btn" data-rt-act="copy" type="button">复制接入信息</button></div></div>';
      }
    }
  }

  const tr = body.querySelector('#rtTranscript');
  if (tr) {
    const msgs = (s.messages || []).slice();
    // 打字指示器：本地模型流式输出时直接显示增量文本；人工/桥接等待时显示脉冲点
    const wid = s.running && s.host?.waitingFor;
    const stream = s.running && s.host?.streaming;
    let typingHtml = '',
      typingKey = '';
    if (stream) {
      const tn = stream.name || '嘉宾';
      const streamText = String(stream.text || '');
      typingKey = 'stream:' + stream.participantId + ':' + streamText.length;
      typingHtml =
        '<div class="rt-typing" role="status" aria-live="polite" aria-busy="true" aria-label="' +
        esc(tn) +
        ' 正在回复">' +
        '<div class="rt-avatar" aria-hidden="true" style="--rt-h:' +
        rtAvatarHue(tn) +
        '">' +
        esc(String(tn).trim().slice(0, 1).toUpperCase()) +
        '</div>' +
        '<div class="rt-typing-bubble rt-stream-bubble">' +
        (streamText
          ? '<span class="rt-stream-text">' + esc(streamText) + '</span>'
          : '<span></span><span></span><span></span>') +
        '</div>' +
        '<span class="rt-typing-label">' +
        esc(tn) +
        ' 正在回复…</span></div>';
    } else if (wid) {
      const p = (s.participants || []).find((x) => x.id === wid);
      const tn = p?.name || s.host?.waitingName || '嘉宾';
      typingKey = wid;
      typingHtml =
        '<div class="rt-typing" role="status" aria-busy="true" aria-label="' +
        esc(tn) +
        ' 正在输入">' +
        '<div class="rt-avatar" aria-hidden="true" style="--rt-h:' +
        rtAvatarHue(tn) +
        '">' +
        esc(String(tn).trim().slice(0, 1).toUpperCase()) +
        '</div>' +
        '<div class="rt-typing-bubble" aria-hidden="true"><span></span><span></span><span></span></div>' +
        '<span class="rt-typing-label">' +
        esc(tn) +
        ' 正在输入…</span></div>';
    }
    tr.innerHTML =
      (msgs.length
        ? msgs.map((m, i) => rtChatBubble(m, i)).join('')
        : rtEmptyState(
            '群里还没有消息',
            '点「开始汇报」后，成员的完成成果会像群聊一样出现在这里；也可以直接在下面发言。',
            members === 0
              ? '<button class="ag-btn" data-rt-goto="settings" type="button">去群设置添加成员</button>'
              : '',
          )) + typingHtml;
    // 新消息滚动到底部（微信式）：只在内容变化时滚，避免用户翻历史被打断
    const chat = body.querySelector('#rtChat');
    if (
      chat &&
      (msgs.length !== rtLastBubbleCount || typingKey !== rtLastTypingKey || rtChatStickBottom)
    ) {
      chat.scrollTop = chat.scrollHeight;
    }
    rtLastBubbleCount = msgs.length;
    rtLastTypingKey = typingKey;
  }

  const sub = body.querySelector('#rtGroupSub');
  if (sub) sub.textContent = (s.groupName || '默认项目群') + ' · ' + members + ' 位成员';
}

const RT_TASK_STATUS = {
  open: ['待认领', 'open'],
  claimed: ['进行中', 'claimed'],
  done: ['待验收', 'done'],
  accepted: ['已验收', 'accepted'],
  rejected: ['已驳回', 'rejected'],
};

/** 任务看板卡片：认领 / 完工 / 验收都在这里完成，状态由内核状态机裁决 */
function rtTaskCard(t) {
  const esc = rtEsc;
  const status = RT_TASK_STATUS[t.status] || RT_TASK_STATUS.open;
  const action =
    t.status === 'open'
      ? '<button class="ag-btn" data-rt-task-act="claim" data-rt-task-id="' +
        esc(t.id) +
        '" type="button">认领</button>'
      : t.status === 'claimed'
        ? '<button class="ag-btn" data-rt-task-act="complete" data-rt-task-id="' +
          esc(t.id) +
          '" type="button">标记完工</button>'
        : t.status === 'done'
          ? '<button class="ag-btn primary" data-rt-task-act="accept" data-rt-task-id="' +
            esc(t.id) +
            '" type="button">验收</button>' +
            '<button class="ag-btn warn" data-rt-task-act="reject" data-rt-task-id="' +
            esc(t.id) +
            '" type="button">驳回</button>'
          : '';
  return (
    '<div class="rt-task-card status-' +
    esc(status[1]) +
    '"><div class="rt-task-head"><span class="rt-task-status">' +
    esc(status[0]) +
    '</span><code class="rt-task-id">' +
    esc(t.id) +
    '</code><span class="rt-task-time">' +
    esc(rtTime(t.updatedAt || t.createdAt)) +
    '</span></div>' +
    '<div class="rt-task-title">' +
    esc(t.title) +
    '</div>' +
    (t.project ? '<div class="rt-task-meta">项目：' + esc(t.project) + '</div>' : '') +
    (t.owner ? '<div class="rt-task-meta">负责人：' + esc(t.owner) + '</div>' : '') +
    (t.artifact ? '<div class="rt-task-meta">产物：' + esc(t.artifact) + '</div>' : '') +
    (t.note ? '<div class="rt-task-note">' + esc(t.note) + '</div>' : '') +
    (action ? '<div class="rt-actions">' + action + '</div>' : '') +
    '</div>'
  );
}

/** 微信式气泡：AI/外部在左带头像，用户在右，主持人/系统/跳过居中灰条 */
function rtChatBubble(m, idx) {
  const esc = rtEsc;
  const kind = m.kind || 'agent';
  const avatar = (name) =>
    esc(
      String(name || '?')
        .trim()
        .slice(0, 1)
        .toUpperCase(),
    );
  const time = esc(rtTime(m.at));

  if (kind === 'host' || kind === 'system' || kind === 'error' || kind === 'skip') {
    return (
      '<div class="rt-bubble-sys ' +
      esc(kind) +
      '" role="status"><span>' +
      esc(m.text) +
      '</span></div>'
    );
  }

  // 长文折叠：超过阈值默认收起 4 行，展开状态按消息索引记在 rtExpandedIds 里
  const raw = String(kind === 'report' ? m.content || m.text || '' : m.text || '');
  const isLong = raw.length > RT_COLLAPSE_AT;
  const expanded = rtExpandedIds.has(idx);
  const textHtml =
    isLong && !expanded
      ? '<div class="rt-long collapsed">' +
        esc(raw) +
        '</div>' +
        '<button class="rt-expand" data-rt-expand="' +
        idx +
        '" type="button" aria-expanded="false">展开全文（' +
        raw.length +
        ' 字）</button>'
      : isLong
        ? '<div class="rt-long">' +
          esc(raw) +
          '</div>' +
          '<button class="rt-expand" data-rt-expand="' +
          idx +
          '" type="button" aria-expanded="true">收起</button>'
        : esc(raw);
  const copyBtn =
    '<button class="rt-copy" data-rt-copy="' +
    idx +
    '" type="button" aria-label="复制这条消息" title="复制消息">复制</button>';

  if (kind === 'user') {
    return (
      '<div class="rt-bubble-row right" role="group" aria-label="你，消息，' +
      time +
      '">' +
      '<div class="rt-bubble-main"><div class="rt-bubble-meta"><span class="rt-bubble-name">' +
      esc(m.speakerName) +
      '</span>' +
      '<span class="rt-bubble-time">' +
      time +
      '</span>' +
      copyBtn +
      '</div>' +
      '<div class="rt-bubble me">' +
      textHtml +
      '</div></div>' +
      '<div class="rt-avatar me" aria-hidden="true">我</div></div>'
    );
  }
  // agent / report / 外部汇报：左侧带头像（按名字确定性分色；外部汇报虚线头像 + 标签）
  const isReport = kind === 'report';
  const isExternal = m.via === 'external';
  const via = isExternal ? '<span class="rt-bubble-tag external">外部汇报</span>' : '';
  const taskBadge = m.taskId
    ? '<div class="rt-report-task">' +
      '<span class="rt-task-status status-' +
      esc(m.taskStatus || (m.taskConflict ? 'conflict' : 'done')) +
      '">' +
      esc(m.taskConflict ? '归属冲突' : m.taskStatus === 'done' ? '任务完工' : '关联任务') +
      '</span><code>' +
      esc(m.taskId) +
      '</code>' +
      (m.artifact ? '<span class="rt-report-artifact">产物：' + esc(m.artifact) + '</span>' : '') +
      '</div>'
    : '';
  const body = isReport
    ? '<div class="rt-report-card"><div class="rt-report-proj">' +
      esc(m.project || '未命名项目') +
      '</div>' +
      taskBadge +
      '<div class="rt-report-content">' +
      textHtml +
      '</div></div>'
    : '<div class="rt-bubble">' + textHtml + '</div>';
  const av =
    '<div class="rt-avatar' +
    (isExternal ? ' external' : '') +
    '" aria-hidden="true" style="--rt-h:' +
    rtAvatarHue(m.speakerName) +
    '">' +
    avatar(m.speakerName) +
    '</div>';
  return (
    '<div class="rt-bubble-row left" role="group" aria-label="' +
    esc(m.speakerName) +
    '，' +
    (isReport ? '工作汇报' : '消息') +
    '，' +
    time +
    '">' +
    av +
    '<div class="rt-bubble-main"><div class="rt-bubble-meta"><span class="rt-bubble-name">' +
    esc(m.speakerName) +
    '</span>' +
    via +
    '<span class="rt-bubble-time">' +
    time +
    '</span>' +
    copyBtn +
    '</div>' +
    body +
    '</div></div>'
  );
}

/** 添加一个预设成员（群成员按钮与空状态快捷按钮共用） */
async function addRtPreset(body, key) {
  try {
    const r = await omni.roundtableAdd(rtWithGroup(RT_PRESETS[key] || {}));
    if (r && r.error) {
      toast('添加失败：' + r.error);
      return;
    }
    setRoundtableState(await omni.roundtableState());
    renderRoundtablePanel(body);
    toast('成员已添加 · 记得在群成员里填好名称和职务');
  } catch (e) {
    toast('添加失败：' + (e?.message || e));
  }
}

function bindRoundtableActions(body) {
  const close = body.querySelector('#panelClose');
  if (close) close.onclick = closeDrawer;

  // 双标签切换 + 状态条「设置」跳转 + 空状态行动按钮
  body.querySelectorAll('[data-rt-tab]').forEach((t) => {
    t.onclick = () => rtSwitchTab(body, t.dataset.rtTab);
  });
  const taskCreate = body.querySelector('#rtTaskCreate');
  if (taskCreate)
    taskCreate.onclick = async () => {
      const title = (body.querySelector('#rtTaskTitle')?.value || '').trim();
      const project = (body.querySelector('#rtTaskProject')?.value || '').trim();
      if (!title) {
        toast('先填写任务标题');
        return;
      }
      try {
        const r = await omni.roundtableTask(
          rtWithGroup({ action: 'create', title, project, name: '本机用户' }),
        );
        if (r && r.error) {
          toast('创建失败：' + r.error);
          return;
        }
        body.querySelector('#rtTaskTitle').value = '';
        toast(r && r.duplicate ? '已有相同任务' : '任务已创建');
        setRoundtableState(await omni.roundtableState());
      } catch (e) {
        toast('创建失败：' + (e?.message || e));
      }
    };
  // 统一事件委托：面板重建后仍然有效；先摘旧监听，避免多次 bind 叠加
  if (body._rtClickHandler) body.removeEventListener('click', body._rtClickHandler);
  body._rtClickHandler = async (e) => {
    const taskBtn = e.target.closest('[data-rt-task-act]');
    if (taskBtn) {
      const action = taskBtn.dataset.rtTaskAct;
      const taskId = taskBtn.dataset.rtTaskId;
      try {
        const r = await omni.roundtableTask(
          rtWithGroup({ action, taskId, name: '本机用户' }),
        );
        if (r && r.error) toast('操作失败：' + r.error);
        else
          toast(
            '任务已' +
              ({ claim: '认领', complete: '标记完工', accept: '验收', reject: '驳回' }[action] ||
                '更新'),
          );
        setRoundtableState(await omni.roundtableState());
      } catch (err) {
        toast('操作失败：' + (err?.message || err));
      }
      return;
    }
    // 项目群输入条的「工作模式」胶囊：与首页共用同一开关，不是跳设置页
    if (e.target.closest('#rtWorkToggle')) {
      void toggleAiWorkMode();
      return;
    }

    const go = e.target.closest('[data-rt-goto]');
    if (go) {
      rtSwitchTab(body, go.dataset.rtGoto);
      return;
    }

    const newGroup = e.target.closest('[data-rt-group-new]');
    if (newGroup) {
      rtCreatingGroup = true;
      renderGroupRail(body);
      const input = body.querySelector('#rtNewGroupName');
      if (input) input.focus();
      return;
    }
    const cancelCreate = e.target.closest('[data-rt-group-create-cancel]');
    if (cancelCreate) {
      rtCreatingGroup = false;
      renderGroupRail(body);
      return;
    }
    const createGroup = e.target.closest('[data-rt-group-create]');
    if (createGroup) {
      const name = (body.querySelector('#rtNewGroupName')?.value || '').trim();
      if (!name) {
        toast('请填写群名称');
        return;
      }
      try {
        const r = await omni.roundtableGroupNew({ name, topic: name });
        if (r && r.ok === false) {
          toast(r.error || '创建失败');
          return;
        }
        rtCreatingGroup = false;
        rtExpandedIds.clear();
        rtFailedText = '';
        rtMembersOpen = false;
        rtEditingMemberId = '';
        setRoundtableState(await omni.roundtableState());
        renderRoundtablePanel(body);
        toast('项目群已创建，可以邀请本地 Agent 入群了');
      } catch (err) {
        toast('创建失败：' + (err?.message || err));
      }
      return;
    }
    const groupBtn = e.target.closest('[data-rt-group]');
    if (groupBtn) {
      const id = groupBtn.dataset.rtGroup;
      if (id === rtGroupId()) return;
      try {
        const r = await omni.roundtableGroupSwitch({ groupId: id });
        if (r && r.ok === false) {
          toast(r.error || '切换失败');
          return;
        }
        rtExpandedIds.clear();
        rtFailedText = '';
        rtMembersOpen = false;
        rtEditingMemberId = '';
        setRoundtableState(await omni.roundtableState());
        renderRoundtablePanel(body);
      } catch (err) {
        toast('切换失败：' + (err?.message || err));
      }
      return;
    }

    const membersToggle = e.target.closest('[data-rt-members-toggle]');
    if (membersToggle) {
      rtMembersOpen = !rtMembersOpen;
      rtEditingMemberId = '';
      renderMembersPanel(body);
      updateRoundtableLive();
      return;
    }
    if (e.target.closest('[data-rt-member-close]')) {
      rtMembersOpen = false;
      rtEditingMemberId = '';
      renderMembersPanel(body);
      updateRoundtableLive();
      return;
    }
    const memberEdit = e.target.closest('[data-rt-member-edit]');
    if (memberEdit) {
      rtEditingMemberId = memberEdit.dataset.rtMemberEdit;
      renderMembersPanel(body);
      return;
    }
    if (e.target.closest('[data-rt-member-cancel]')) {
      rtEditingMemberId = '';
      renderMembersPanel(body);
      return;
    }
    const memberSave = e.target.closest('[data-rt-member-save]');
    if (memberSave) {
      const row = memberSave.closest('[data-rt-member]');
      const patch = {};
      row?.querySelectorAll('[data-member-field]').forEach((input) => {
        patch[input.dataset.memberField] = input.value;
      });
      const next = (roundtableStateCache?.participants || []).map((p) =>
        p.id === memberSave.dataset.rtMemberSave ? { ...p, ...patch } : p,
      );
      if (await rtApply({ participants: next })) {
        rtEditingMemberId = '';
        setRoundtableState(await omni.roundtableState());
        renderRoundtablePanel(body);
        toast('群名片已更新');
      }
      return;
    }

    const quick = e.target.closest('[data-rt-quick]');
    if (quick) {
      void addRtPreset(body, quick.dataset.rtQuick);
      return;
    }
    const preset = e.target.closest('[data-rt-preset]');
    if (preset) {
      void addRtPreset(body, preset.dataset.rtPreset);
      return;
    }
    const quickPrompt = e.target.closest('[data-rt-quick-prompt]');
    if (quickPrompt) {
      const input = body.querySelector('#rtComposeInput');
      if (input) {
        input.value = quickPrompt.dataset.rtQuickPrompt;
        input.focus();
      }
      const menu = body.querySelector('#rtComposeQuickMenu');
      if (menu) menu.hidden = true;
      const quickBtn = body.querySelector('#rtComposeQuick');
      if (quickBtn) quickBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    const safety = e.target.closest('#rtSafetyToggle');
    if (safety) {
      rtSafetyOpen = !rtSafetyOpen;
      const p = body.querySelector('#rtSafetyBody');
      const caret = safety.querySelector('.rt-safety-caret');
      safety.setAttribute('aria-expanded', String(rtSafetyOpen));
      if (p) p.hidden = !rtSafetyOpen;
      if (caret) caret.textContent = rtSafetyOpen ? '▾' : '▸';
    }
  };
  body.addEventListener('click', body._rtClickHandler);

  // 群聊输入框：Ctrl+Enter 或按钮发送，用户发言走 userSay（不占轮次）
  const compose = body.querySelector('#rtComposeInput');
  const sendBtn = body.querySelector('#rtComposeSend');
  const failBar = body.querySelector('#rtSendError');
  const hideFail = () => {
    rtFailedText = '';
    if (failBar) {
      failBar.hidden = true;
      failBar.innerHTML = '';
    }
  };
  const showFail = (reason, text) => {
    rtFailedText = text;
    if (!failBar) {
      toast('发送失败：' + reason);
      return;
    }
    failBar.hidden = false;
    failBar.innerHTML =
      '<span class="rt-fail-text">发送失败：' +
      rtEsc(reason) +
      '</span>' +
      '<button class="ag-btn" data-rt-retry type="button">重试</button>' +
      '<button class="ag-btn" data-rt-discard type="button">丢弃</button>';
  };
  const sendCompose = async (retryText) => {
    if (!compose) return;
    const text = String(typeof retryText === 'string' ? retryText : compose.value).trim();
    if (!text) return;
    try {
      const r = await omni.roundtableUserSay(rtWithGroup({ text }));
      if (r && r.ok === false) {
        showFail(r.error || '发送失败', text);
        return;
      }
      compose.value = '';
      hideFail();
      rtChatStickBottom = true;
      setRoundtableState(await omni.roundtableState());
      updateRoundtableLive();
    } catch (e) {
      showFail(e?.message || String(e), text);
    }
  };
  if (sendBtn)
    sendBtn.onclick = () => {
      void sendCompose();
    };
  const quickBtn = body.querySelector('#rtComposeQuick');
  const quickMenu = body.querySelector('#rtComposeQuickMenu');
  if (quickBtn && quickMenu)
    quickBtn.onclick = () => {
      quickMenu.hidden = !quickMenu.hidden;
      quickBtn.setAttribute('aria-expanded', String(!quickMenu.hidden));
    };
  if (compose) {
    compose.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void sendCompose();
      }
    };
    compose.oninput = () => {
      if (rtFailedText) hideFail();
    };
  }
  if (failBar)
    failBar.onclick = (e) => {
      if (e.target.closest('[data-rt-retry]')) void sendCompose(rtFailedText);
      else if (e.target.closest('[data-rt-discard]')) {
        if (compose) compose.value = '';
        hideFail();
      }
    };
  const chat = body.querySelector('#rtChat');
  if (chat) {
    chat.onscroll = () => {
      rtChatStickBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
    };
    // 事件委托：展开长文 / 复制消息（状态推送重建 DOM 后仍有效）
    chat.onclick = async (e) => {
      const exp = e.target.closest('[data-rt-expand]');
      if (exp) {
        const k = Number(exp.dataset.rtExpand);
        if (rtExpandedIds.has(k)) rtExpandedIds.delete(k);
        else rtExpandedIds.add(k);
        updateRoundtableLive();
        return;
      }
      const cp = e.target.closest('[data-rt-copy]');
      if (!cp) return;
      const m = (roundtableStateCache?.messages || [])[Number(cp.dataset.rtCopy)];
      if (!m) return;
      const text =
        m.kind === 'report'
          ? '项目：' + (m.project || '') + '\n内容：' + (m.content || m.text || '')
          : String(m.text || '');
      try {
        await navigator.clipboard.writeText(text);
        toast('已复制消息');
      } catch {
        toast('复制失败，请手动选中文本');
      }
    };
  }

  const groupName = body.querySelector('#rtGroupName');
  if (groupName)
    groupName.onchange = async () => {
      if (!groupName.value.trim()) {
        toast('群名称不能为空');
        return;
      }
      try {
        const r = await omni.roundtableGroupRename(
          rtWithGroup({ name: groupName.value }),
        );
        if (r && r.ok === false) toast(r.error || '改名失败');
        else {
          setRoundtableState(await omni.roundtableState());
          renderRoundtablePanel(body);
          toast('群名称已更新');
        }
      } catch (e) {
        toast('改名失败：' + (e?.message || e));
      }
    };
  const groupDelete = body.querySelector('#rtGroupDelete');
  if (groupDelete) {
    groupDelete.disabled = rtGroups().length <= 1;
    groupDelete.title = groupDelete.disabled ? '至少保留一个项目群' : '删除当前项目群（不可恢复）';
    groupDelete.onclick = async () => {
      const g = rtGroups().find((x) => x.active) || rtGroups()[0];
      if (
        !window.confirm(
          '确定删除项目群「' +
            (g?.name || '当前群') +
            '」吗？群内消息与成员配置将一并移除，不可恢复。',
        )
      )
        return;
      try {
        const r = await omni.roundtableGroupRemove(rtWithGroup({}));
        if (r && r.ok === false) toast(r.error || '删除失败');
        else {
          rtExpandedIds.clear();
          rtFailedText = '';
          rtEditingMemberId = '';
          rtMembersOpen = false;
          setRoundtableState(await omni.roundtableState());
          renderRoundtablePanel(body);
          toast('项目群已删除');
        }
      } catch (e) {
        toast('删除失败：' + (e?.message || e));
      }
    };
  }
  const topic = body.querySelector('#rtTopic');
  if (topic)
    topic.onchange = () => {
      void rtApply({ topic: topic.value });
    };
  const rounds = body.querySelector('#rtRounds');

  const start = body.querySelector('#rtStart');
  if (start)
    start.onclick = async () => {
      const t = body.querySelector('#rtTopic')?.value || '';
      const r = Number(body.querySelector('#rtRounds')?.value) || 2;
      await rtApply({ topic: t, rounds: r });
      try {
        const out = await omni.roundtableStart(rtWithGroup({ topic: t, rounds: r }));
        if (out && out.ok === false) toast(out.error || '启动失败');
        else toast('汇报已开始');
      } catch (e) {
        toast('启动失败：' + (e?.message || e));
      }
    };
  const stop = body.querySelector('#rtStop');
  if (stop)
    stop.onclick = async () => {
      try {
        await omni.roundtableStop(rtWithGroup({}));
        toast('已停止（正在进行的发言会被中断）');
      } catch (e) {
        toast('停止失败：' + (e?.message || e));
      }
    };
  const pause = body.querySelector('#rtPause');
  if (pause)
    pause.onclick = async () => {
      try {
        const out = await omni.roundtablePause(rtWithGroup({}));
        if (out && out.ok === false) toast(out.error || '暂停失败');
        else toast('已暂停，进度已保存');
      } catch (e) {
        toast('暂停失败：' + (e?.message || e));
      }
    };
  const resume = body.querySelector('#rtResume');
  if (resume)
    resume.onclick = async () => {
      try {
        const out = await omni.roundtableResume(rtWithGroup({}));
        if (out && out.ok === false) toast(out.error || '恢复失败');
        else toast('已从断点继续');
      } catch (e) {
        toast('恢复失败：' + (e?.message || e));
      }
    };
  const clear = body.querySelector('#rtClear');
  if (clear)
    clear.onclick = async () => {
      try {
        setRoundtableState(await omni.roundtableClear(rtWithGroup({})));
        rtExpandedIds.clear();
        rtFailedText = '';
        renderRoundtablePanel(body);
        toast('记录已清空');
      } catch (e) {
        toast('清空失败：' + (e?.message || e));
      }
    };

  const statusCard = body.querySelector('#rtStatusCard');
  if (statusCard)
    statusCard.onclick = async (e) => {
      const el = e.target.closest('[data-rt-act]');
      if (!el) return;
      const act = el.dataset.rtAct;
      if (act === 'toggle') {
        try {
          const s = await omni.roundtableSetEnabled(!rtOn());
          setRoundtableState(s);
          renderRoundtablePanel(body);
          toast(rtOn() ? '协作已开启 · 本机桥已启动' : '协作已关闭 · 本机桥已停止');
        } catch (err) {
          toast('切换失败：' + (err?.message || err));
        }
      } else if (act === 'copy') {
        try {
          await omni.roundtableCopyConnect();
          toast('接入信息已复制，发给桌面 Agent 即可');
        } catch (err) {
          toast('复制失败：' + (err?.message || err));
        }
      }
    };

  const wait = body.querySelector('#rtWait');
  if (wait)
    wait.onclick = async (e) => {
      const el = e.target.closest('[data-rt-act="answer"]');
      if (!el) return;
      const text = wait.querySelector('#rtReply')?.value || '';
      try {
        const r = await omni.roundtableAnswer(
          roundtableStateCache?.host?.waitingFor,
          text,
          rtGroupId(),
        );
        if (r && r.ok === false) toast(r.error || '提交失败');
        else {
          toast('已提交，汇报继续');
          updateRoundtableLive();
        }
      } catch (err) {
        toast('提交失败：' + (err?.message || err));
      }
    };

  const guests = body.querySelector('#rtGuests');
  if (guests) {
    guests.onclick = async (e) => {
      const btn = e.target.closest('[data-rt-remove]');
      if (!btn) return;
      try {
        await omni.roundtableRemove(rtWithGroup({ id: btn.dataset.rtRemove }));
        setRoundtableState(await omni.roundtableState());
        renderRoundtablePanel(body);
      } catch (err) {
        toast('移除失败：' + (err?.message || err));
      }
    };
    guests.onchange = async (e) => {
      const input = e.target.closest('[data-field]');
      const card = input?.closest('[data-rt-guest]');
      if (!input || !card) return;
      const id = card.dataset.rtGuest;
      const field = input.dataset.field;
      if (field === 'apiKey' && !input.value) return;
      let patch;
      if (field === 'routes') {
        let parsed;
        try {
          parsed = JSON.parse(input.value.trim() || '[]');
        } catch {
          toast('备用路由不是合法 JSON');
          return;
        }
        if (!Array.isArray(parsed)) {
          toast('备用路由必须是 JSON 数组');
          return;
        }
        patch = { routes: parsed };
      } else {
        patch =
          field === 'args'
            ? { args: input.value.trim().split(/\s+/).filter(Boolean) }
            : field === 'envAllowlist'
              ? {
                  envAllowlist: input.value
                    .split(/[\s,]+/)
                    .map((k) => k.trim())
                    .filter(Boolean),
                }
              : { [field]: input.value };
      }
      const next = (roundtableStateCache?.participants || []).map((p) =>
        p.id === id ? { ...p, ...patch } : p,
      );
      if (await rtApply({ participants: next })) renderRoundtablePanel(body);
    };
  }

  // 预设按钮已由上面的 body 事件委托统一处理（含动态渲染的群成员面板）
}

/* ==================== D0-04 桌面操作受控控制面 ==================== */
let desktopState = null;

function setDesktopState(s) {
  desktopState = s || null;
  const badge = $('desktopBadge');
  if (badge) badge.hidden = !(s && (s.enabled || s.halted));
  if (isDrawerOpen() && panelKind === 'desktop') renderDesktopPanel($('panelBody'));
}

/** 最小可用控制面：允许清单、逐次确认、在途目标、失败原因、急停、审计。审计只回传脱敏字段。 */
function renderDesktopPanel(body) {
  const s = desktopState;
  const head = `<div class="panel-head"><h2>桌面操作 · 受控执行</h2><button class="icon-btn" id="panelClose" type="button">×</button></div>`;
  const notice = `<p class="ds-notice">默认关闭。仅下方允许清单中的动作可用；写操作需逐次确认，只读动作免确认但留审计。无任意命令执行，敏感正文不落盘。</p>`;
  if (!IS_ELECTRON || !window.omnibox || !omni.desktopState || !s) {
    body.innerHTML =
      head +
      notice +
      `<div class="empty-state"><span class="em">🖥</span><b>${IS_ELECTRON ? '正在读取桌面控制面状态…' : '桌面版专属能力'}</b><span>${IS_ELECTRON ? '若长时间停留，请重启应用。' : '请用 Mini Browser 桌面版打开。'}</span></div>`;
    const c = $('panelClose');
    if (c) c.addEventListener('click', closeDrawer);
    return;
  }
  const cur = s.current
    ? `<div class="ds-current"><b>正在操作：</b>${escapeHtml(s.current.app || '—')} · ${escapeHtml(s.current.action || '—')} · ${escapeHtml(String(s.current.startedAt || ''))}</div>`
    : `<div class="ds-idle">当前空闲 · 队列 ${s.queueLength || 0}</div>`;
  const halt = s.halted ? `<div class="ds-halt">⛔ 已急停（新动作被拒，需恢复）</div>` : '';

  // 失败原因回显（D1）：只显示分类文案，不含原始正文。
  const result = s.lastResult
    ? `<div class="ds-result ${s.lastResult.ok ? 'ds-ok' : 'ds-fail'}">` +
      `<b>${s.lastResult.ok ? '成功' : '失败'}：</b>${escapeHtml(s.lastResult.action || '')} · ` +
      `${escapeHtml(s.lastResult.message || '')}</div>`
    : '';

  // 逐次确认点（D1）：显示动作、目标（已脱敏）、确认/拒绝按钮。
  let pending = '';
  if (s.pending) {
    const p = s.pending;
    pending =
      `<div class="ds-pending"><div class="ds-pending-title">⏸ 待确认的写操作</div>` +
      `<div class="ds-pending-line"><b>应用：</b>${escapeHtml(p.app || '—')} · <b>动作：</b>${escapeHtml(p.action || '')}</div>` +
      `<div class="ds-pending-line"><b>说明：</b>${escapeHtml(p.label || '')}</div>` +
      `<div class="ds-pending-line"><b>目标：</b>${escapeHtml(String(p.target || '—'))}（已脱敏）</div>` +
      `<div class="ds-actions">` +
      `<button type="button" id="dsConfirm" class="ds-primary">确认执行</button>` +
      `<button type="button" id="dsReject">拒绝</button>` +
      `</div></div>`;
  }

  // 允许清单（D1）：照 controller 的 actionList 渲染，未列举的动作无法提交。
  const allow = (s.actionList || [])
    .map(
      (a) =>
        `<div class="ds-allow-row"><span>${escapeHtml(a.app || '全局')}</span>` +
        `<span>${escapeHtml(a.action || '')}</span>` +
        `<span>${escapeHtml(a.label || '')}</span>` +
        `<span class="${a.mutating ? 'ds-mutating' : 'ds-readonly'}">${a.mutating ? '写操作·需确认' : '只读'}</span></div>`,
    )
    .join('');

  body.innerHTML =
    head +
    notice +
    `<div class="ds-status">${cur}${halt}${result}</div>` +
    `<div class="set-row"><div class="lbl">桌面操作开关<small>默认关闭；开启后才可提交动作</small></div>` +
    `<label class="switch"><input type="checkbox" id="dsEnable" ${s.enabled ? 'checked' : ''}><span></span></label></div>` +
    pending +
    `<div class="ds-allow-head"><b>允许清单</b><small>仅以下动作可提交，其余一律拒绝</small></div>` +
    `<div class="ds-allow">${allow || '（未加载到允许清单）'}</div>` +
    `<div class="ds-actions">` +
    `<button type="button" id="dsSnapshot" ${s.enabled && !s.halted && !s.pending ? '' : 'disabled'}>读取窗口快照</button>` +
    `<button type="button" id="dsStop" ${s.halted ? 'disabled' : ''}>⛔ 急停</button>` +
    `<button type="button" id="dsResume" ${s.halted ? '' : 'disabled'}>恢复</button>` +
    `</div>` +
    `<div class="ds-audit-head"><b>最近审计</b><button type="button" id="dsRefresh">刷新</button></div>` +
    `<div class="ds-audit" id="dsAuditList">加载中…</div>`;
  $('panelClose').addEventListener('click', closeDrawer);
  $('dsEnable').addEventListener('change', async (e) => {
    setDesktopState(await omni.desktopEnable(e.target.checked));
  });
  const confirmBtn = $('dsConfirm');
  if (confirmBtn)
    confirmBtn.addEventListener('click', async () => {
      setDesktopState(await omni.desktopConfirm(s.pending.id, true));
    });
  const rejectBtn = $('dsReject');
  if (rejectBtn)
    rejectBtn.addEventListener('click', async () => {
      setDesktopState(await omni.desktopReject('面板拒绝'));
    });
  // 约定：desktop:enable / run / confirm / reject / stop / resume 都回「状态快照」，所以一律 setDesktopState。
  // （此前 confirm / run / reject 回的是操作结果，会把面板状态覆盖成「未加载到允许清单」。）
  $('dsSnapshot').addEventListener('click', async () => {
    setDesktopState(await omni.desktopRun({ action: 'windows.snapshot' }));
  });
  $('dsStop').addEventListener('click', async () => {
    setDesktopState(await omni.desktopStop('面板急停'));
  });
  $('dsResume').addEventListener('click', async () => {
    setDesktopState(await omni.desktopResume());
  });
  $('dsRefresh').addEventListener('click', loadDesktopAudit);
  loadDesktopAudit();
}

async function loadDesktopAudit() {
  const el = $('dsAuditList');
  if (!el || !omni?.desktopAudit) return;
  try {
    const r = await omni.desktopAudit(50);
    const entries = (r && r.entries) || [];
    if (!entries.length) {
      el.textContent = '（暂无审计记录）';
      return;
    }
    el.innerHTML = entries
      .slice()
      .reverse()
      .map(
        (e) =>
          `<div class="ds-audit-row"><span>${escapeHtml(
            String(e.ts || '')
              .replace('T', ' ')
              .slice(0, 19),
          )}</span>` +
          `<span>${escapeHtml(e.step || '')}</span><span>${escapeHtml(e.app || '—')}</span>` +
          `<span>${escapeHtml(e.action || '—')}</span><span>${escapeHtml(e.result || '')}</span></div>`,
      )
      .join('');
  } catch (e) {
    el.textContent = '审计读取失败：' + (e?.message || e);
  }
}

function initDesktopUI() {
  const btn = $('btnDesktop');
  if (!IS_ELECTRON || !window.omnibox || !omni.desktopState) {
    if (btn) btn.hidden = true;
    return;
  }
  btn.addEventListener('click', () => openDrawer('desktop'));
  omni.onDesktopState((s) => setDesktopState(s));
  omni.desktopState()
    .then(setDesktopState)
    .catch(() => {});
}

function initRoundtableUI() {
  const btn = $('btnRoundtable');
  if (!IS_ELECTRON || !window.omnibox || !omni.roundtableState) {
    if (btn) btn.hidden = true; // Web 模式没有主进程调度内核，隐藏入口
    return;
  }
  btn.addEventListener('click', () => openDrawer('roundtable'));
  omni.onRoundtableState((s) => setRoundtableState(s));
  omni.roundtableState()
    .then(setRoundtableState)
    .catch(() => {});
}

/* ==================== 9. 启动 ==================== */
/**
 * 默认书签：仅在「从未灌入过」时写入一次（版本戳保证幂等）。
 * - 用 localStorage 版本戳，用户之后删掉不会在下次启动重新冒出来；
 * - 按 URL 去重，已有同名书签不重复添加；
 * - 这里预置「抖音海外版（TikTok）」网页，方便直达。
 */
const DEFAULT_BOOKMARKS = [
  { url: 'https://www.tiktok.com', title: 'TikTok（抖音海外版）', time: Date.now() },
];
const BOOKMARK_SEED_KEY = 'mini-browser.bookmarkSeed.v1';

function seedDefaultBookmarks() {
  let stamped = null;
  try {
    stamped = localStorage.getItem(BOOKMARK_SEED_KEY);
  } catch (_) {}
  if (stamped === '1') return; // 已灌过，不再动用户书签
  const have = new Set(state.bookmarks.map((b) => b.url));
  let added = 0;
  // 倒序 unshift，保持 DEFAULT_BOOKMARKS 的书写顺序在书签列表顶部
  for (let i = DEFAULT_BOOKMARKS.length - 1; i >= 0; i--) {
    const b = DEFAULT_BOOKMARKS[i];
    if (b && b.url && !have.has(b.url)) {
      state.bookmarks.unshift({
        url: b.url,
        title: b.title || hostOf(b.url),
        time: b.time || Date.now(),
      });
      have.add(b.url);
      added++;
    }
  }
  if (added) {
    invalidateLocalSearchIndex();
    saveState();
    if (isDrawerOpen() && panelKind === 'bookmarks') renderPanel('bookmarks');
  }
  try {
    localStorage.setItem(BOOKMARK_SEED_KEY, '1');
  } catch (_) {}
}

/**
 * 性能探针：只有 OMNIBOX_PERF=1 时才注册 rAF / PerformanceObserver。
 * 普通启动连一个常驻回调都不加，保证空载基线可比。
 * 每秒汇总一次 UI 帧间隔与长任务，交给主进程写 userData/perf/frames.jsonl。
 */
async function initPerfProbe() {
  if (!omni?.perfEnabled) return;
  let on = false;
  try {
    on = await omni.perfEnabled();
  } catch (_) {
    return;
  }
  if (!on) return;

  const pct = (arr, p) => {
    const s = arr.slice().sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) * p)] : 0;
  };
  let last = performance.now(),
    since = last;
  let frames = [],
    longTasks = 0,
    longTaskMs = 0;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        longTasks += 1;
        longTaskMs += e.duration;
      }
    }).observe({ type: 'longtask', buffered: false });
  } catch (_) {
    /* 内核不支持 longtask 时只统计帧间隔 */
  }

  const tick = (t) => {
    frames.push(t - last);
    last = t;
    if (t - since >= 1000) {
      try {
        omni.perfFrame({
          count: frames.length,
          p50: Math.round(pct(frames, 0.5) * 10) / 10,
          p95: Math.round(pct(frames, 0.95) * 10) / 10,
          max: Math.round(Math.max(...frames) * 10) / 10,
          over50: frames.filter((d) => d > 50).length,
          longTasks,
          longTaskMs: Math.round(longTaskMs),
        });
      } catch (_) {
        /* IPC 断开就停止上报，不影响页面 */
      }
      frames = [];
      since = t;
      longTasks = 0;
      longTaskMs = 0;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function init() {
  loadState();
  seedDefaultBookmarks();
  updateDownloadBadge();
  updateGrabberBadge();
  refreshPrivacyState();
  // 私密收藏：向主进程查询建立/锁定状态（只取状态，锁定态不解密）
  void refreshPrivateBmState();
  // Web 模式没有内容视图注入能力，按钮给出降级提示，这里隐藏角标避免误导
  if (!IS_ELECTRON && $('grabberBadge')) $('grabberBadge').hidden = true;
  if (!IS_ELECTRON && $('privacyBadge')) $('privacyBadge').hidden = true;

  // 校验恢复的标签数据，避免脏数据导致异常
  state.tabs.forEach((t) => {
    if (t.kind === 'page' && !t.url) t.kind = 'start';
    if (t.kind === 'page' && t.hist.length === 0) {
      t.hist = [t.url];
      t.histIdx = 0;
    }
    if (t.hist.length && t.histIdx < 0) t.histIdx = t.hist.length - 1;
    if (t.histIdx >= t.hist.length) t.histIdx = t.hist.length - 1;
  });

  // 一次性收敛：历史版本遗留的左侧垂直标签栏按用户明确要求带回顶部横置。
  // 只执行一次，之后完全尊重用户在设置里的选择；标记单独存，不污染档案快照。
  const LAYOUT_MIGRATED_KEY = 'mini-browser.tab-layout-horizontal.v1';
  try {
    if (localStorage.getItem(LAYOUT_MIGRATED_KEY) !== '1') {
      state.settings.tabLayout = 'horizontal';
      localStorage.setItem(LAYOUT_MIGRATED_KEY, '1');
    }
  } catch (_) {}

  applySkin(state.settings.skin, { save: false });
  setTheme(state.settings.theme);
  applyUIPrefs(); // V3：动效三档 + 双态，落 html/page 的 data 属性，不进 startPageSig
  applyTabLayout();
  bindEvents();
  wireWindowControls();
  bindAccountBar();
  bindZoomMenu();
  bindToolMoreMenu();
  initAgentUI();
  initAiChatUI();
  initWorkbenchCompanionUI();
  initWorkbenchHomeUI();
  initSuggestStatus();
  void initP3Status();
  // W6：商店版 UI 过滤外部 CLI 入口；失败按非商店版处理，不阻塞启动。
  if (IS_ELECTRON && window.omnibox && omni.appMeta)
    void omni.appMeta()
      .then((m) => {
        storeManagedUi = !!(m && m.storeBuild);
      })
      .catch(() => {});
  initRoundtableUI();
  initDesktopUI();
  initPerfProbe();

  if (!state.tabs.length) {
    // 首次打开：一个起始页
    createTab({ activate: true });
  } else {
    if (!state.tabs.some((t) => t.id === state.activeId)) state.activeId = state.tabs[0].id;
    renderTabs();
    syncStage();
    syncChrome();
    syncCompanionHint();
  }

  // 启动自检更新：延后到首屏稳定后，仅在发现新构建时弹窗（自检 / E2E 环境自动跳过）
  scheduleStartupUpdateCheck();
}

/* ==================== 7.7 设置页：站点权限 ==================== */
/** 渲染「设置 → 站点权限」列表；rows 来自主进程的 site-permissions.json */
function renderSitePermissionRows(rows) {
  const list = $('sitePermList');
  if (!list) return;
  list.innerHTML = '';
  if (!rows || !rows.length) {
    const empty = document.createElement('div');
    empty.className = 'ce-empty';
    empty.textContent =
      window.omnibox && omni.permissionList
        ? '还没有记住任何站点权限'
        : '仅桌面模式支持站点权限';
    list.appendChild(empty);
    return;
  }
  rows.forEach((row) => {
    const item = document.createElement('div');
    item.className = 'ce-item';
    const name = document.createElement('span');
    name.className = 'ce-name';
    name.textContent = `${row.host} · ${row.label || row.permission}`;
    const state = document.createElement('span');
    state.className = 'perm-decision ' + (row.decision === 'allow' ? 'allow' : 'deny');
    state.textContent = row.decision === 'allow' ? '允许' : '拒绝';
    const del = document.createElement('button');
    del.className = 'ce-del';
    del.type = 'button';
    del.title = '撤销';
    del.textContent = '×';
    del.addEventListener('click', async () => {
      const res = await omni.permissionRevoke(row.host, row.permission).catch(() => null);
      if (res && Array.isArray(res.rows)) renderSitePermissionRows(res.rows);
      toast(res && res.ok ? `已撤销：${row.host} · ${row.label || row.permission}` : '撤销失败');
    });
    item.append(name, state, del);
    list.appendChild(item);
  });
}

async function refreshSitePermissionRows() {
  if (!window.omnibox || !omni.permissionList) {
    renderSitePermissionRows([]);
    return;
  }
  const res = await omni.permissionList().catch(() => null);
  renderSitePermissionRows((res && res.rows) || []);
}

function wireSitePermissions(body) {
  if (!body) return;
  const refresh = $('sitePermRefresh');
  if (refresh) refresh.addEventListener('click', refreshSitePermissionRows);
  const clear = $('sitePermClear');
  if (clear)
    clear.addEventListener('click', async () => {
      if (!window.omnibox || !omni.permissionClearAll) return;
      const res = await omni.permissionClearAll().catch(() => null);
      renderSitePermissionRows((res && res.rows) || []);
      toast(res && res.ok ? '已清除全部站点权限' : '清除失败');
    });
  refreshSitePermissionRows();
}

init();
