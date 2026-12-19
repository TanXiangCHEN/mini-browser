/**
 * 宣传站 0.1.195 真机补拍 · Electron 子进程
 *
 * 口径：真实 Electron 加载 0.1.195 渲染层（index.html + app.js + app.css + preload.cjs），
 * 所有 IPC 返回样例数据（不经 DOM 注入伪造界面）；截图由 webContents.capturePage 取真实合成帧。
 * 产物：原始 PNG → .screenshots/site-v195/；JPEG(q82) → site/assets/shots/v195/。
 *
 * 镜头：S1 文献库 / S2 论文阅读·页边批注 / S3 配色主题面板 /
 *       S4 首页本地搜索下拉 / S5 工作模式确认卡 / S6 工作区聚合。浅色、深色各一张。
 */
import { BrowserWindow, app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = process.env.V195_ROOT;
const RAW = process.env.V195_RAW;
const JPG = process.env.V195_JPG;
const ONLY = String(process.env.V195_ONLY || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const log = (m) => console.log('[v195-shot] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 样例数据（IPC 层返回；不写用户真实数据，也不进 DOM 伪造）            */
/* ------------------------------------------------------------------ */
const now = Date.now();
const H = 3600 * 1000;
const D = 24 * H;

const LIB_ITEMS = [
  {
    id: 'paper-1',
    title: 'Local-First Retrieval: A Three-Way Recall Architecture for Desktop Omnibox Search',
    authors: ['林知远', '周予安', '陈默'],
    year: 2025,
    venue: '检索技术通讯',
    tags: ['三路召回', '检索评估'],
    notes: [{ id: 'n1', anchor: 'p2-b3-s1', text: '三路召回共享同一排序器，权重靠留出集与噪声基线标定。' }],
    files: [{ name: 'local-first-retrieval.pdf' }],
    noteCount: 1,
    added_at: now - 30 * D,
    updated_at: now - 2 * H,
  },
  {
    id: 'paper-2',
    title: '锚点约束下的学术问答引用核验方法',
    authors: ['周予安', '苏晚'],
    year: 2026,
    venue: '数字图书馆论坛',
    tags: ['锚点问答', '引用核验'],
    notes: [
      { id: 'n1', anchor: 'p1-b2-s1', text: '答案里的每个结论都要能回指到原文句级锚点。' },
      { id: 'n2', anchor: 'p2-b1-s1', text: '核验失败时显式标「未标注原文锚点」，不伪装有据。' },
    ],
    files: [{ name: 'anchor-qa-citation.pdf' }],
    noteCount: 2,
    added_at: now - 21 * D,
    updated_at: now - 5 * H,
  },
  {
    id: 'paper-3',
    title: '留出集回归门禁在个人检索系统中的实践',
    authors: ['陈默', '林知远'],
    year: 2026,
    venue: '检索技术通讯',
    tags: ['检索评估', '回归门禁'],
    notes: [{ id: 'n1', anchor: 'p1-b1-s1', text: '六份留出集守住不同口径的红线，改权重必须全绿。' }],
    files: [],
    noteCount: 1,
    added_at: now - 14 * D,
    updated_at: now - 9 * H,
  },
  {
    id: 'paper-4',
    title: '检索评估的置信区间估计：小样本下的稳健口径',
    authors: ['苏晚'],
    year: 2025,
    venue: '信息计量与评价',
    tags: ['检索评估', '统计口径'],
    notes: [{ id: 'n1', anchor: 'p2-b2-s1', text: '单金标口径未命中记 0，与多级相关性不可直接比较。' }],
    files: [{ name: 'ci-small-sample.pdf' }],
    noteCount: 1,
    added_at: now - 9 * D,
    updated_at: now - 1 * D,
  },
  {
    id: 'paper-5',
    title: 'Desktop Omnibox Intent Classification with Conservative Heuristics',
    authors: ['林知远', '苏晚'],
    year: 2025,
    venue: '本地优先工作坊',
    tags: ['意图分流', '保守启发式'],
    notes: [],
    files: [],
    noteCount: 0,
    added_at: now - 5 * D,
    updated_at: now - 3 * D,
  },
  {
    id: 'paper-6',
    title: '离线优先的凭据与历史存储设计',
    authors: ['陈默'],
    year: 2024,
    venue: '软件工程实践',
    tags: ['本地优先', '凭据保险库'],
    notes: [{ id: 'n1', anchor: 'p1-b3-s1', text: '令牌用 DPAPI / AES-256-GCM 加密落盘，渲染层没有读取接口。' }],
    files: [{ name: 'offline-first-vault.pdf' }],
    noteCount: 1,
    added_at: now - 2 * D,
    updated_at: now - 20 * H,
  },
];

function libStats() {
  const tags = new Set();
  let notes = 0;
  let files = 0;
  for (const p of LIB_ITEMS) {
    (p.tags || []).forEach((t) => tags.add(t));
    notes += (p.notes || []).length;
    files += (p.files || []).length;
  }
  return { papers: LIB_ITEMS.length, tags: tags.size, notes, files };
}

function libraryList(arg = {}) {
  const q = String(arg.query || '').trim().toLowerCase();
  const tag = String(arg.tag || '').trim().toLowerCase();
  let items = LIB_ITEMS.slice();
  if (q) {
    items = items.filter((p) =>
      [p.title, p.venue, ...(p.authors || []), ...(p.tags || [])].some((s) =>
        String(s || '').toLowerCase().includes(q),
      ),
    );
  }
  if (tag) items = items.filter((p) => (p.tags || []).some((t) => t.toLowerCase() === tag));
  const offset = Number(arg.offset) || 0;
  const limit = Number(arg.limit) || 20;
  return { ok: true, items: items.slice(offset, offset + limit), total: items.length, stats: libStats() };
}

const PAPER_1_OPEN = {
  ok: true,
  id: 'paper-1',
  title: 'Local-First Retrieval: A Three-Way Recall Architecture for Desktop Omnibox Search',
  stats: { pages: 2, anchors: 9, truncated: false },
  pages: [
    {
      page: 1,
      blocks: [
        { id: 'p1-b1-s1', text: '摘要：桌面浏览器的地址栏同时承担导航、搜索与问答三种入口。传统实现把分流交给远程服务，既增加延迟，也让输入离开本机。' },
        { id: 'p1-b2-s1', text: '本文提出一种本地优先的三路召回架构：拼音、全文与向量三路各自召回候选，再交由同一个排序器统一打分。' },
        { id: 'p1-b3-s1', text: '三路权重不靠人工设定，而是由六份留出集与噪声基线共同标定，任何一路的改动都必须通过回归门禁。' },
      ],
    },
    {
      page: 2,
      blocks: [
        { id: 'p2-b1-s1', text: '在地址栏查询集上，554 条查询的 nDCG@10 为 0.9981，进程内检索 p95 延迟为 27.15 毫秒。' },
        { id: 'p2-b2-s1', text: '第六留出集包含 160 条短查询，nDCG@10 为 0.9971，Top-1 命中率为 0.9922。' },
        { id: 'p2-b3-s1', text: '三路召回共享同一排序器，权重靠留出集标定；消融实验显示，去掉任意一路都会让短查询的 Top-1 下降。' },
        { id: 'p2-b4-s1', text: '局限：评测语料以中文短查询为主，跨语言查询与多模态结果尚未纳入本轮口径。' },
      ],
    },
  ],
  notes: [
    { anchor: 'p2-b3-s1', text: '排序器统一打分，是三路召回与三路独立融合的关键差别。' },
    { anchor: 'p1-b2-s1', text: '三路召回的定义记这里。' },
  ],
  qa: [
    {
      question: '三路召回是怎么融合的？',
      answer:
        '拼音、全文与向量三路先各自召回候选，再交给同一个排序器统一打分[p1-b2-s1]；三路权重由六份留出集与噪声基线标定，任何一路改动都要过回归门禁[p1-b3-s1]，论文也强调三路共享同一排序器[p2-b3-s1]。',
      citations: { ok: true, valid: 3, total: 3 },
    },
    {
      question: '这篇论文的评测口径和局限是什么？',
      answer:
        '地址栏查询集共 554 条，nDCG@10 为 0.9981；第六留出集 160 条短查询，Top-1 为 0.9922。局限是语料以中文短查询为主。',
      citations: { unanchored: true },
    },
  ],
};

const CONVS = [
  { id: 'c1', title: '把报名表填好并提交', status: 'waiting', messageCount: 4, taskGroup: '网页操作', tags: [], workspaceName: '', lastViewedAt: now - 40 * 60 * 1000, updatedAt: now - 40 * 60 * 1000 },
  { id: 'c2', title: '把这篇论文存进文献库', status: 'done', messageCount: 6, taskGroup: '文献库', tags: [], workspaceName: '检索评估', lastViewedAt: now - 3 * H, updatedAt: now - 3 * H },
  { id: 'c3', title: '整理近 7 天阅读笔记并导出综述', status: 'running', messageCount: 8, taskGroup: '综述', tags: [], workspaceName: '文献库', lastViewedAt: now - 5 * H, updatedAt: now - 5 * H },
  { id: 'c4', title: '用驾驶模式整理对比两页的差异', status: 'done', messageCount: 3, taskGroup: '驾驶模式', tags: [], workspaceName: '', lastViewedAt: now - 1 * D, updatedAt: now - 1 * D },
  { id: 'c5', title: '检索评估留出集怎么划分', status: 'done', messageCount: 5, taskGroup: '检索评估', tags: [], workspaceName: '检索评估', lastViewedAt: now - 2 * D, updatedAt: now - 2 * D },
];
const convState = () => ({
  ok: true,
  activeId: 'c1',
  active: { id: 'c1', title: CONVS[0].title, workEnabled: false },
  conversations: CONVS,
});

const ASSETS = [
  { id: 'a1', title: '检索评估综述 · 初稿', source: 'workbench', label: '工作台产物', sourceLabel: '工作台', updatedAt: now - 2 * H },
  { id: 'a2', title: '文献综述导出.docx', source: 'doc', label: '文档导出', sourceLabel: '文档', updatedAt: now - 6 * H },
  { id: 'a3', title: '周报草稿（会话内）', source: 'chat', label: '对话', sourceLabel: '对话', updatedAt: now - 8 * H },
];

/* ------------------------------------------------------------------ */
/* IPC stubs                                                           */
/* ------------------------------------------------------------------ */
const deny = { ok: false, error: 'untrusted sender' };
const assertTrustedSender = (event) => {
  const url = String(event?.senderFrame?.url || '');
  return url.startsWith('file://') && url.endsWith('index.html') ? { ok: true } : deny;
};
const registerUiHandler = (name, fn) => {
  ipcMain.handle(name, (event, ...args) => (assertTrustedSender(event).ok ? fn(event, ...args) : deny));
};

function registerStubs(meta) {
  for (const name of ['aichat:config-get', 'aichat:usage-summary', 'memory:list', 'skills:list', 'aichat:memory-list']) {
    registerUiHandler(name, () => ({ ok: true, connections: [], items: [] }));
  }
  registerUiHandler('app:meta', () => meta);
  registerUiHandler('update:source-get', () => '');
  registerUiHandler('update:check', () => ({ ok: false, error: 'offline' }));
  registerUiHandler('window:state', () => ({ ok: true, maximized: false }));
  registerUiHandler('zoom:get', () => ({ ok: true, level: 0, percent: 100 }));
  registerUiHandler('download:list', () => ({ ok: true, items: [] }));
  registerUiHandler('privacy:get', () => ({ ok: true, enabled: false, stats: {} }));
  registerUiHandler('flags:status', () => ({ ok: true, flags: [] }));
  registerUiHandler('crash:status', () => ({ ok: true }));
  registerUiHandler('perf:enabled', () => false);
  registerUiHandler('suggest:status', () => ({ ok: true, enabled: false, hasEndpoint: false, endpoint: '' }));
  registerUiHandler('suggest:query', () => ({ ok: true, items: [] }));
  registerUiHandler('cli:state', () => ({ ok: true, connections: [], items: [] }));
  registerUiHandler('cli:confirm', () => ({ ok: true }));
  registerUiHandler('cli:reject', () => ({ ok: true }));
  registerUiHandler('agent:state', () => ({ ok: true, running: false, clients: [] }));
  registerUiHandler('roundtable:state', () => ({ ok: true, enabled: false, groups: [], participants: [] }));
  registerUiHandler('roundtable:groups', () => ({ ok: true, groups: [] }));
  registerUiHandler('desktop:state', () => ({ ok: true, enabled: false, apps: [] }));
  // 设置面板渲染时会顺带读这些状态：给安全默认值，避免未注册通道的噪声报错
  registerUiHandler('grabber:get-config', () => ({ ok: true, enabled: false, dir: '', types: [] }));
  registerUiHandler('private-bm:state', () => ({ ok: true, items: [] }));
  registerUiHandler('automation:list', () => ({ ok: true, jobs: [] }));
  registerUiHandler('stats:status', () => ({ ok: true }));
  registerUiHandler('proxy:get', () => ({ ok: true, mode: 'system' }));
  registerUiHandler('adblock:get', () => ({ ok: true, enabled: false }));
  registerUiHandler('reputation:get', () => ({ ok: true }));
  registerUiHandler('vault:get', () => ({ ok: true, items: [] }));
  registerUiHandler('translate:get', () => ({ ok: true }));
  registerUiHandler('permission:list', () => ({ ok: true, items: [] }));
  registerUiHandler('account:status', () => ({ ok: true, loggedIn: false }));
  for (const name of [
    'cli:bundled-list',
    'cli:local-skills-list',
    'cli:skillpacks-list',
    'cli:plugins',
    'cli:mcp-list',
    'cli:audit',
  ]) {
    registerUiHandler(name, () => ({ ok: true, items: [] }));
  }
  for (const name of ['cli:deps-state', 'cli:security-state', 'cli:audit-verify', 'cli:audit-stats', 'scholar:status', 'scholar:audit']) {
    registerUiHandler(name, () => ({ ok: true }));
  }
  for (const name of ['private-bm:list', 'scholar:glossary-list', 'vault:list', 'task:steps-list']) {
    registerUiHandler(name, () => ({ ok: true, items: [] }));
  }
  registerUiHandler('aichat:workspace-info', () => ({ ok: true, tabs: [], notes: [], tasks: [], outputs: [] }));

  registerUiHandler('aichat:state', convState);
  registerUiHandler('aichat:conv-list', convState);
  registerUiHandler('aichat:list', convState);
  registerUiHandler('aichat:conv-history', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:conv-switch', () => ({ ok: true, activeId: 'c1' }));
  registerUiHandler('aichat:conv-read', () => ({ ok: true }));
  registerUiHandler('aichat:conv-pin', () => ({ ok: true }));
  registerUiHandler('aichat:conv-group', () => ({ ok: true }));
  registerUiHandler('aichat:group-list', () => []);
  registerUiHandler('aichat:group-create', () => ({ ok: true }));
  registerUiHandler('aichat:group-action', () => ({ ok: true }));
  registerUiHandler('aichat:artifact-list', () => ({ ok: true, items: [] }));
  registerUiHandler('aichat:process-list', () => ({ ok: true, turns: [] }));
  registerUiHandler('aichat:asset-list', () => ({ ok: true, items: ASSETS }));
  registerUiHandler('aichat:search', (_e, arg = {}) => {
    const q = String(arg.q || '').trim().toLowerCase();
    const items = CONVS.filter((c) => !q || c.title.toLowerCase().includes(q)).map((c) => ({
      type: 'conv',
      convId: c.id,
      title: c.title,
    }));
    return { ok: true, items, total: items.length };
  });

  registerUiHandler('library:list', (_e, arg) => libraryList(arg || {}));
  registerUiHandler('scholar:paper-open', (_e, arg) => {
    const id = String(arg?.id || '');
    if (id === 'paper-1') return PAPER_1_OPEN;
    return { ok: false, message: '这篇文献还没有挂载本地 PDF（演示数据仅 paper-1 可读）。' };
  });
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */
async function main() {
  fs.mkdirSync(RAW, { recursive: true });
  fs.mkdirSync(JPG, { recursive: true });
  const metaPath = path.join(ROOT, 'electron', 'version-meta.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    frame: false,
    show: true,
    backgroundColor: '#0b0e13',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
      additionalArguments: ['--mb-window-id=01'],
    },
  });
  registerStubs(meta);

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) log('renderer[' + level + '] ' + String(message).slice(0, 240));
  });

  await win.loadURL(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await Promise.race([
    win.webContents.executeJavaScript(
      'new Promise((r) => { if (document.readyState === "complete") r(true); else window.addEventListener("load", () => r(true), {once:true}); })',
    ),
    sleep(6000),
  ]);
  await sleep(2600); // 粒子场初始化 + appMeta

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const envInfo = await js('({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, ow: outerWidth, oh: outerHeight })');
  log('env ' + JSON.stringify(envInfo) + ' contentSize=' + JSON.stringify(win.getContentSize()));
  // 屏幕逻辑宽度小于 1440（本机 1250×795 DIP，窗口被钳制）：用缩放把 CSS 视口还原到 1440 宽，
  // 这样布局断点与真实 1440×900 桌面一致；高度多出的部分在截图时按 16:10 裁掉。
  if (envInfo.iw !== 1440) {
    win.webContents.setZoomFactor(envInfo.iw / 1440);
    await sleep(600);
    const after = await js('({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio })');
    log('zoom=' + win.webContents.getZoomFactor().toFixed(4) + ' → viewport ' + after.iw + '×' + after.ih);
  }
  const send = (ev) => win.webContents.send('omnibox:aichat-event', ev);
  const setTheme = async (t) => {
    await js(
      `(() => { try { setTheme(${JSON.stringify(t)}); } catch (e) { document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}); } return document.documentElement.getAttribute('data-theme'); })()`,
    );
    await sleep(900);
  };
  const reset = async () => {
    await js(`(() => {
      try { closeDrawer(); } catch (e) {}
      try { closeAiChat(); } catch (e) {}
      try { if (typeof setAiWorkspaceView === 'function') setAiWorkspaceView('chat'); } catch (e) {}
      try { const inp = document.querySelector('#startInput'); if (inp) { inp.value = ''; inp.blur(); } } catch (e) {}
      try { const loc = document.querySelector('#lbLocal'); if (loc) { loc.hidden = true; loc.innerHTML = ''; } } catch (e) {}
      try { const sc = document.querySelector('#startPage .start__scroll'); if (sc) sc.scrollTop = 0; } catch (e) {}
      try { document.querySelectorAll('.ai-confirm').forEach((el) => el.remove()); } catch (e) {}
      return true;
    })()`);
    await sleep(350);
  };

  const snap = async (id, theme, rawOnly = false) => {
    let img = null;
    for (let i = 0; i < 8; i++) {
      try {
        img = await win.webContents.capturePage();
        if (img && !img.isEmpty()) break;
      } catch (e) {
        log('capturePage 第 ' + (i + 1) + ' 次失败：' + e.message);
      }
      img = null;
      await sleep(450);
    }
    if (!img) throw new Error('capturePage 连续失败：' + id + '/' + theme);
    // 统一输出 1440×900（16:10）：先按 16:10 居中裁掉多余高度，再等比缩到 1440×900
    const raw = img.getSize();
    const targetH = Math.round((raw.width * 900) / 1440);
    let out = img;
    if (targetH < raw.height) {
      out = img.crop({ x: 0, y: Math.round((raw.height - targetH) / 2), width: raw.width, height: targetH });
    }
    out = out.resize({ width: 1440, height: 900, quality: 'best' });
    const name = `v195-${id}-${theme}`;
    const size = out.getSize();
    fs.writeFileSync(path.join(RAW, name + '.png'), out.toPNG());
    if (!rawOnly) fs.writeFileSync(path.join(JPG, name + '.jpg'), out.toJPEG(82));
    log(`截图 ${name} 原始 ${raw.width}x${raw.height} → 输出 ${size.width}x${size.height}${rawOnly ? '（仅存 RAW）' : ''}`);
    return { name, width: size.width, height: size.height };
  };

  /* -------------------------- 镜头定义 -------------------------- */
  const SHOTS = [
    {
      id: 'version',
      title: '版本痕迹（设置头部 · 仅 RAW）',
      rawOnly: true,
      prepare: async () => {
        await js(`(() => { openDrawer('settings'); return true; })()`);
        await sleep(900);
        await js(`(() => { const pb = document.querySelector('#panelBody'); if (pb) pb.scrollTop = 0; return true; })()`);
        await sleep(350);
      },
      verify: async () =>
        js(`(() => {
          const head = document.querySelector('#drawer .panel-head');
          const hr = head ? head.getBoundingClientRect() : null;
          return { headTop: hr ? Math.round(hr.top) : null, headText: head ? head.textContent.replace(/\\s+/g, ' ').trim() : '', build: document.querySelector('#settingsBuild')?.textContent || '' };
        })()`),
    },
    {
      id: 'library',
      title: 'S1 文献库',
      shipDark: false, // 深色下原生 select 渲染为白底（应用现状），不投放深色版，仅留 RAW
      prepare: async () => {
        await js(`(async () => { await refreshLibrary(); openDrawer('library'); return true; })()`);
        await sleep(700);
      },
      verify: async () =>
        js(`(() => {
          const cards = [...document.querySelectorAll('#drawer .sw-card')];
          const head = document.querySelector('#drawer .sw-hero h3');
          const meta = document.querySelector('#drawer .sw-hero p');
          return { drawerOpen: !document.querySelector('#drawer').hidden, title: head ? head.textContent : '', meta: meta ? meta.textContent : '', cards: cards.length,
            first: cards[0] ? cards[0].querySelector('.sw-title')?.textContent : '', readBtns: document.querySelectorAll('#drawer [data-lib-read]').length };
        })()`),
    },
    {
      id: 'paper',
      title: 'S2 论文阅读 · 页边批注',
      shipDark: false, // 深色下锚点/复核按钮为浅色原生底（应用现状），不投放深色版，仅留 RAW
      prepare: async () => {
        await js(`(async () => { await openPaperView('paper-1'); return true; })()`);
        await sleep(800);
        // 让「页边批注」区出现在可视范围：滚动抽屉到问答区
        await js(`(() => { const el = document.querySelector('#paperAnswers'); if (el) el.scrollIntoView({ block: 'start' }); return true; })()`);
        await sleep(450);
      },
      verify: async () =>
        js(`(() => {
          const qa = [...document.querySelectorAll('#drawer .paper-qa')];
          return { drawerOpen: !document.querySelector('#drawer').hidden, title: document.querySelector('#drawer .sw-hero h3')?.textContent || '',
            qa: qa.length, verifyTexts: [...document.querySelectorAll('#drawer .paper-verify')].map((e) => e.textContent.trim().slice(0, 40)),
            cites: document.querySelectorAll('#drawer .paper-cite').length, pages: document.querySelectorAll('#drawer .paper-page').length };
        })()`),
    },
    {
      id: 'themes',
      title: 'S3 配色主题面板',
      prepare: async () => {
        await js(`(() => { openDrawer('settings'); return true; })()`);
        await sleep(700);
        // 让配色主题网格落在可视区，同时把面板头（设置 · build #195）留在顶部
        await js(`(() => {
          const seg = document.querySelector('.skin-seg');
          const pb = document.querySelector('#panelBody');
          if (!seg || !pb) return false;
          const segTop = seg.getBoundingClientRect().top - pb.getBoundingClientRect().top + pb.scrollTop;
          pb.scrollTop = Math.max(0, segTop - 156);
          return true;
        })()`);
        await sleep(450);
      },
      verify: async () =>
        js(`(() => {
          const seg = document.querySelector('.skin-seg');
          const r = seg ? seg.getBoundingClientRect() : null;
          const head = document.querySelector('#drawer .panel-head');
          const hr = head ? head.getBoundingClientRect() : null;
          return { drawerOpen: !document.querySelector('#drawer').hidden, build: document.querySelector('#settingsBuild')?.textContent || '',
            headTop: hr ? Math.round(hr.top) : null, headText: head ? head.textContent.replace(/\\s+/g, ' ').trim().slice(0, 40) : '',
            skinButtons: seg ? seg.querySelectorAll('button').length : 0,
            segTop: r ? Math.round(r.top) : -1, segBottom: r ? Math.round(r.bottom) : -1, viewport: innerHeight,
            names: seg ? [...seg.querySelectorAll('button')].slice(0, 4).map((b) => b.textContent.trim()) : [] };
        })()`),
    },
    {
      id: 'localsearch',
      title: 'S4 首页本地搜索下拉',
      prepare: async () => {
        await js(`(() => {
          state.bookmarks = [
            { url: 'https://zhuanlan.zhihu.com/p/192837465', title: '检索评估指标 nDCG@10 入门 - 知乎', time: Date.now() - 3 * 86400000 },
            { url: 'https://book.douban.com/review/15926374/', title: '信息检索导论 · 读书笔记 - 豆瓣', time: Date.now() - 9 * 86400000 },
          ];
          state.history = [
            { url: 'https://www.cnblogs.com/ir-notes/p/18672031', title: '检索评估 · 评测方法与口径', time: Date.now() - 2 * 3600000, status: 'reading' },
            { url: 'https://segmentfault.com/a/1190000045123456', title: '三路召回：拼音、全文与向量', time: Date.now() - 5 * 3600000, status: 'summarized' },
            { url: 'https://juejin.cn/post/7451234567890123456', title: '留出集回归门禁实践笔记', time: Date.now() - 26 * 3600000, status: 'unread' },
          ];
          // 0.1.195 起始页默认落在 AI 模式：先切到浏览模式并重绘（HUD 的书签/历史读数同步更新）
          try { applyStartView('browse', false); } catch (e) {}
          try { renderStartPage(); } catch (e) {}
          return true;
        })()`);
        await sleep(1100);
        await js(`(() => {
          const inp = document.querySelector('#startInput');
          if (!inp) return 'no-input';
          inp.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inp, '检索');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await sleep(1000);
      },
      verify: async () =>
        js(`(() => {
          const box = document.querySelector('#lbLocal');
          const rows = box ? [...box.querySelectorAll('.lb__rec')] : [];
          const r = box ? box.getBoundingClientRect() : null;
          const view = document.querySelector('#startPage')?.dataset.view || '';
          return { view, hidden: box ? box.hidden : null, rows: rows.length, boxTop: r ? Math.round(r.top) : -1, boxBottom: r ? Math.round(r.bottom) : -1, viewportH: innerHeight,
            texts: rows.map((r2) => (r2.querySelector('.rr-t')?.textContent || '') + ' · ' + (r2.querySelector('.rr-u')?.textContent || '')),
            kind: document.querySelector('#startKind')?.textContent || '', input: document.querySelector('#startInput')?.value || '' };
        })()`),
    },
    {
      id: 'confirm',
      title: 'S5 工作模式确认卡',
      prepare: async () => {
        await js(`(() => { aiChatLog.length = 0; if (typeof renderAiChatLog === 'function') renderAiChatLog(); openAiChat(); return true; })()`);
        await sleep(450);
        send({ type: 'user', convId: 'c1', text: '帮我把这个页面的报名表填好并提交' });
        send({
          type: 'done',
          convId: 'c1',
          turnId: 't-v195',
          text: '已读取当前页并填好三项：姓名、学校、联系方式。最后一步是点击「提交报名表」，这是写操作，会向网站发送数据，需要你确认后我才会执行。',
        });
        await sleep(350);
        send({
          type: 'cli-confirm',
          phase: 'pending',
          id: 'v195-browser-1',
          app: 'browser',
          cmd: 'click',
          cmdText: '点击「提交报名表」按钮（第 3 步 / 共 3 步）',
          label: '浏览器点击（命中「提交报名表」）',
          source: 'browser',
          mutating: true,
          capability: 'write-user',
          level: 'write-user',
          reason: '写操作 · 会向网站发送数据，需你确认后才执行',
          token: 'tok-v195',
          origin: 'ui',
        });
        await sleep(600);
      },
      verify: async () =>
        js(`(() => {
          const cards = [...document.querySelectorAll('.ai-confirm')];
          const c = cards[0];
          return { aiOpen: !document.querySelector('#chatSide').hidden, cards: cards.length,
            head: c ? c.querySelector('.ai-confirm__head')?.textContent || '' : '',
            level: c ? c.querySelector('.ai-confirm__level')?.textContent || '' : '',
            cmd: c ? c.querySelector('.ai-confirm__cmd')?.textContent || '' : '',
            detail: c ? c.querySelector('.ai-confirm__detail')?.textContent || '' : '',
            ok: !!c?.querySelector('.ai-confirm__ok'), no: !!c?.querySelector('.ai-confirm__no') };
        })()`),
    },
    {
      id: 'workspace',
      title: 'S6 工作区聚合五桶',
      prepare: async () => {
        await js(`(() => {
          const C = (typeof GROUP_COLORS !== 'undefined' && GROUP_COLORS.length) ? GROUP_COLORS : ['#4da3ff', '#ff8a3d', '#2ee6b6'];
          state.groups = [
            { id: 'g1', name: '检索评估', color: C[0], collapsed: false },
            { id: 'g2', name: '文献库导出', color: C[1], collapsed: false },
            { id: 'g3', name: '驾驶模式调研', color: C[2], collapsed: false },
          ];
          state.tabs = [
            { id: 't1', title: '检索评估 · 评测方法与口径', groupId: 'g1' },
            { id: 't2', title: '三路召回设计笔记', groupId: 'g1' },
            { id: 't3', title: '留出集回归门禁', groupId: 'g1' },
            { id: 't4', title: '文献库 BibTeX 导出', groupId: 'g2' },
            { id: 't5', title: '驾驶模式确认闸', groupId: 'g3' },
          ];
          openAiChat();
          return true;
        })()`);
        await sleep(450);
        await js(`(() => { setAiWorkspaceView('workspace'); return true; })()`);
        await sleep(900);
      },
      verify: async () =>
        js(`(() => {
          const host = document.querySelector('#aiWsHost');
          return { aiOpen: !document.querySelector('#chatSide').hidden, hostVisible: host ? !host.hidden : false,
            sections: host ? [...host.querySelectorAll('.ws-agg__sec')].map((s) => ({ k: s.dataset.wsSec, rows: s.querySelectorAll('.ws-agg__rows .lb__rec').length })) : [],
            sum: host ? host.querySelector('.ws-agg__sum')?.textContent || '' : '' };
        })()`),
    },
  ];

  const shots = SHOTS.filter((s) => !ONLY.length || ONLY.includes(s.id));
  const manifestShots = [];
  for (const shot of shots) {
    log('—— ' + shot.title + ' ——');
    await reset();
    await setTheme('light');
    await shot.prepare();
    const vLight = await shot.verify();
    const light = await snap(shot.id, 'light', shot.rawOnly === true);
    await setTheme('dark');
    const vDark = await shot.verify();
    const dark = await snap(shot.id, 'dark', shot.rawOnly === true || shot.shipDark === false);
    log('回读 ' + shot.id + '：' + JSON.stringify(vLight));
    manifestShots.push({ id: shot.id, title: shot.title, light, dark, verify: vLight, verifyDark: vDark });
  }
  await reset();

  const sha = (rel) => createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
  const manifest = {
    version: meta.version,
    buildSeq: meta.buildSeq,
    builtAt: meta.builtAt,
    capturedAt: new Date().toISOString(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    window: { width: 1440, height: 900, contentSize: true },
    renderer: {
      'index.html': sha('index.html'),
      'app.js': sha('app.js'),
      'app.css': sha('app.css'),
      'electron/preload.cjs': sha('electron/preload.cjs'),
      'electron/version-meta.json': sha('electron/version-meta.json'),
    },
    shots: manifestShots,
  };
  fs.writeFileSync(path.join(RAW, 'manifest.json'), JSON.stringify(manifest, null, 2));
  log('完成：' + manifestShots.length + ' 个镜头（浅/深各一张），manifest → ' + path.join(RAW, 'manifest.json'));
  app.quit();
}

app.whenReady().then(() =>
  main().catch((e) => {
    console.error('[v195-shot] 失败：' + (e?.stack || e));
    app.quit();
    process.exitCode = 1;
  }),
);
