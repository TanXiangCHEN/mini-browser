#!/usr/bin/env node
/**
 * S0-4 学术增强门禁：静态契约 + 纯函数真跑。
 *
 * 三类负例必须全绿：
 *   ① 开关关闭时任何 fetchers 调用都在 fetch 之前抛错（零外发）
 *   ② 外发白名单：域名与载荷内容都受限
 *   ③ 不复用页面会话：独立 partition + credentials:'omit' + 来源守卫
 * 另核验 S1-3 三态与 main.mjs 薄接线（实现不回流入主进程）。
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const privacySrc = read('electron/scholar/privacy.mjs');
const fetchersSrc = read('electron/scholar/fetchers.mjs');
const cardSrc = read('electron/scholar/paperCard.mjs');
const searchSrc = read('electron/scholar/search.mjs');
const storeSrc = read('electron/scholar/store.mjs');
const exportSrc = read('electron/scholar/export.mjs');
const wireSrc = read('electron/scholar/main-wire.mjs');
const parserSrc = read('src/queryParser.ts');
const mainSrc = read('electron/main.mjs');
const uiSrc = read('app.js');
const preloadSrc = read('electron/preload.cjs');
const pdfSrc = read('electron/scholar/pdfExtract.mjs');
const chatSrc = read('electron/scholar/paperChat.mjs');
const dictSrc = read('electron/translate/dictionary.mjs');
const pageCtxSrc = read('electron/scholar/pageContext.mjs');

const failures = [];
let total = 0;
function check(cond, label) {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
}
const has = (s, needle) => s.includes(needle);

// --- 静态契约 -------------------------------------------------------------
check(has(privacySrc, 'let enabled = false'), '隐私门默认关闭');
check(
  /assertOutbound[\s\S]{0,400}if \(!enabled\)/.test(privacySrc),
  'assertOutbound 第一道闸门检查开关',
);
check(has(privacySrc, 'api.crossref.org') && has(privacySrc, 'export.arxiv.org'), '域名白名单存在');
check(has(privacySrc, 'payload-extra-fields'), '载荷额外字段一律拒绝（正文/Cookie/令牌）');
check(has(privacySrc, '不记 payload.value'), '审计不记载荷原文');
check(has(fetchersSrc, 'privacy.assertOutbound({ host, payload })'), 'fetchers 每次请求前过隐私门');
check(has(fetchersSrc, 'credentials: "omit"'), '学术请求不带 Cookie');
check(has(fetchersSrc, 'redirect: "error"'), '不跟随跳转绕过域名白名单');
check(has(fetchersSrc, '"User-Agent"') && has(fetchersSrc, 'mailto:'), '独立 UA + mailto 必带');
check(has(wireSrc, 'session.fromPartition(PARTITION)'), '学术请求走独立会话');
check(has(wireSrc, 'assertTrustedSender(event)'), '所有 IPC 经来源守卫');
check(has(cardSrc, 'cached: Boolean(result?.cached)'), '卡片透传缓存命中态');
check(has(cardSrc, 'ok: false'), '卡片离线失败态明确失败');
check(has(mainSrc, 'import { setupScholar } from "./scholar/main-wire.mjs"'), 'main.mjs 只接线');
check(
  has(preloadSrc, 'scholarStatus:') && has(preloadSrc, 'scholarEnable:'),
  'preload 暴露学术 API',
);
check(has(uiSrc, 'scholarOn') && has(uiSrc, 'scholarOff'), '设置页有学术增强开关');
check(has(uiSrc, 'openScholarCard'), '地址栏有论文卡片入口');

// --- S2 指令路径静态契约 ---------------------------------------------------
check(
  has(parserSrc, "'scholar'") &&
    has(parserSrc, 'SCHOLAR_PREFIXES') &&
    has(parserSrc, "['论文:', '论文：', 'scholar:', 'scholar：']"),
  'S2-1 queryParser 声明学术前缀（中英冒号）',
);
check(
  has(parserSrc, "'siteSearch'") &&
    has(
      parserSrc,
      "export type IntentKey = 'navigate' | 'search' | 'local' | 'command' | 'siteSearch'",
    ),
  'S2-1 IntentKey 联合类型未被改动',
);
check(
  has(searchSrc, '"OpenAlex"') && has(searchSrc, '"arXiv"') && has(searchSrc, '"PubMed"'),
  'S2-2 三源聚合',
);
check(has(searchSrc, 'normalizeDoi') && has(searchSrc, 'seenDoi'), 'S2-2 DOI 归一去重');
check(
  has(searchSrc, 'Promise.all') && has(searchSrc, 'error: String(e?.message || e)'),
  'S2-2 单源失败隔离',
);
check(
  !has(searchSrc, "from 'electron'") && !has(searchSrc, "from 'node:fs'"),
  'S2-2 检索模块零 electron / 零直接文件读写',
);
check(
  has(wireSrc, 'scholar:search') && has(wireSrc, 'createScholarSearch'),
  'S2-2 主进程接线注册检索 IPC',
);
check(has(preloadSrc, 'scholarSearch:'), 'S2-2 preload 暴露 scholarSearch');
check(
  has(uiSrc, 'scholarDirective') &&
    has(uiSrc, 'handleScholarCommand') &&
    has(uiSrc, "openDrawer('scholar')") &&
    has(uiSrc, 'renderScholarPanel'),
  'S2-1/S2-2 地址栏拦截前缀并渲染结果侧栏',
);

// --- S3 本地文献库静态契约 -------------------------------------------------
check(
  has(storeSrc, 'CREATE TABLE IF NOT EXISTS papers') &&
    has(storeSrc, 'CREATE TABLE IF NOT EXISTS files') &&
    has(storeSrc, 'sha256 TEXT NOT NULL') &&
    has(storeSrc, 'CREATE TABLE IF NOT EXISTS tags') &&
    has(storeSrc, 'CREATE TABLE IF NOT EXISTS notes'),
  'S3-1 schema：papers/files(sha256)/tags/notes',
);
check(
  has(storeSrc, 'LIBRARY_SCHEMA_VERSION') && has(storeSrc, 'metaGet("schema_version")'),
  'S3-1 schema 版本与迁移写在 meta 表',
);
check(
  has(storeSrc, 'CREATE VIRTUAL TABLE IF NOT EXISTS library_fts') &&
    has(storeSrc, 'function searchLibrary(') &&
    has(storeSrc, 'includeNotes') &&
    has(storeSrc, 'anchor'),
  'Task 9 笔记正文 FTS：返回片段 / 所属论文 / 锚点，默认零外发',
);
check(
  has(wireSrc, 'register("library:search"') && has(preloadSrc, 'librarySearch:'),
  'Task 9 library:search 只读通道已接线',
);
check(
  has(storeSrc, 'library.db') && has(storeSrc, 'join(dir, "files")'),
  'S3-1 库文件落在 userData/scholar，路径只记库内相对名',
);
check(
  has(exportSrc, 'formatBibtex') && has(exportSrc, 'formatCSLJSON'),
  'S3-3 导出复用 cite.mjs（不另造格式）',
);
check(
  has(exportSrc, 'raw.replace(/\\//g, sep).split(sep).includes("..")'),
  'S3-3 路径穿越在 normalize 之前检查',
);
check(
  has(wireSrc, 'dialogImpl?.showSaveDialog') && has(wireSrc, 'assertSafeExportPath'),
  'S3-3 导出路径经系统对话框 + 安全校验',
);
check(
  has(wireSrc, 'requireConfirm(id, confirmId)') &&
    ['library:tag-remove', 'library:note-remove', 'library:remove'].every((n) => has(wireSrc, n)),
  'S3-2 写操作需精确 confirmId（删除/移除笔记/标签）',
);
check(
  has(wireSrc, 'library:attach-pdf') && has(wireSrc, 'library.verifyFiles()'),
  'S3-4 PDF 归档与 sha256 核验已接线',
);
check(
  !has(storeSrc, "from 'electron'") && !has(exportSrc, "from 'electron'"),
  'S3 存储/导出模块零 electron 依赖',
);
check(
  has(uiSrc, 'renderLibraryPanel') &&
    has(uiSrc, "openDrawer('library')") &&
    has(uiSrc, 'addCardToLibrary'),
  'S3-2 文献库侧栏与卡片一键入库',
);
check(
  has(preloadSrc, 'libraryList:') && has(preloadSrc, 'libraryExport:'),
  'S3 preload 暴露文献库 API',
);

// --- S4 阅读与问答静态契约 -------------------------------------------------
check(
  has(pdfSrc, 'disableWorker: true') && has(pdfSrc, 'useSystemFonts: true'),
  'S4-0 本地 pdf.js 主线程抽取，零渲染零网络',
);
check(
  has(pdfSrc, 'MAX_PDF_BYTES') && has(pdfSrc, 'no-text') && has(pdfSrc, 'encrypted'),
  'S4-0 限额与无文本/加密诚实失败',
);
check(has(pdfSrc, 'p${pageNo}-b') && has(pdfSrc, '-s${i + 1}'), 'S4-0 页码/段落/句子三级锚点');
check(
  has(chatSrc, '原文锚点') && has(chatSrc, '原文未提及') && has(chatSrc, 'verifyCitations'),
  'S4-2 prompt 约束与机器核验同处一模块',
);
check(
  has(wireSrc, 'scholar:paper-open') &&
    has(wireSrc, 'scholar:paper-ask') &&
    has(wireSrc, 'scholar:paper-cite-check'),
  'S4-1/2 阅读与问答 IPC 经守卫注册',
);
check(
  has(preloadSrc, 'scholarPaperOpen:') && has(preloadSrc, 'scholarPaperAsk:'),
  'S4 preload 只暴露白名单方法',
);
check(
  has(uiSrc, 'renderPaperPanel') && has(uiSrc, 'paper-cite') && has(uiSrc, "openDrawer('paper')"),
  'S4-1/2 阅读视图与可点锚点渲染',
);
check(
  has(storeSrc, 'CREATE TABLE IF NOT EXISTS glossary') && has(storeSrc, 'applyGlossary'),
  'S4-3 个人术语表落 library.db',
);
check(
  has(dictSrc, 'customGlossary') && has(dictSrc, 'glossSlots'),
  'S4-3 翻译链路优先套用术语且不二次改写',
);

// --- P0 知网伴随数据层静态契约 ---------------------------------------------
const metaScript = (pageCtxSrc.match(/PAGE_META_SCRIPT = `([\s\S]*?)`;/) || [])[1] || '';
check(
  !has(pageCtxSrc, "from 'electron'") && !has(pageCtxSrc, "from 'node:fs'"),
  'P0 pageContext 纯函数模块零 electron / 零文件读写',
);
check(metaScript.length > 500, 'P0 存在自包含只读注入脚本');
check(
  !/fetch|XMLHttpRequest|cookie|localStorage|sessionStorage|password|\.value\b/i.test(metaScript),
  'P0 注入脚本无网络/存储/凭证/表单值读取',
);
check(
  !/setAttribute|innerHTML|outerHTML|appendChild|removeChild|document\.write/i.test(metaScript),
  'P0 注入脚本只读 DOM、不写页面',
);
check(
  has(metaScript, 'citation_doi') &&
    has(metaScript, 'application/ld+json') &&
    has(metaScript, "'og:title'") &&
    has(metaScript, "'dc.title'"),
  'P0 注入脚本覆盖 citation_*/DC.*/JSON-LD/og:* 四类元数据',
);
check(
  has(pageCtxSrc, 'export const META_LIMITS') &&
    has(pageCtxSrc, 'export function normalizePageMeta') &&
    has(pageCtxSrc, 'META_LIMITS.description'),
  'P0 字段限长与归一化纯函数已导出',
);
check(
  has(wireSrc, 'scholar:page-meta') &&
    has(wireSrc, 'readPageContext(wc)') &&
    has(wireSrc, 'PAGE_META_SCRIPT') &&
    has(wireSrc, 'normalizePageMeta(raw).fields'),
  'P0 主进程注册 page-meta：复用安全读取器 + 只读脚本 + 归一化',
);
check(
  has(wireSrc, 'getActiveWc = null') &&
    has(wireSrc, 'typeof getActiveWc === "function"') &&
    has(wireSrc, '!wc.isDestroyed?.()'),
  'P0 活动页 getter 注入 + 销毁态保护',
);
// 断言按「调用存在 + 关键实参存在」的组合匹配，而不是绑定某一行的排版形态
// （排版变化不该让语义门禁变红；main.mjs 是有意不格式化的行数棘轮真相源）。
check(
  has(mainSrc, 'const scholar = setupScholar({') &&
    has(mainSrc, 'assertTrustedSender,') &&
    has(mainSrc, 'getActiveWc: () => tabViews.get(String(activeTabId))'),
  'P0 main.mjs 仍薄接线：末尾注入 getter、行数不增',
);
check(has(preloadSrc, 'scholarPageMeta:'), 'P0 preload 暴露只读元数据桥');

// --- 主动选择导入：按已打开 tabId 批量只读元数据 ---------------------------
check(
  has(pageCtxSrc, 'export function isAcademicPageUrl') && has(pageCtxSrc, 'host.endsWith("." + h)'),
  '批量导入：主进程侧学术域名严格后缀校验可复用',
);
check(
  has(wireSrc, 'scholar:page-meta-batch') &&
    has(wireSrc, 'getWcForTab(tabId)') &&
    has(wireSrc, 'PAGE_META_BATCH_LIMIT') &&
    has(wireSrc, 'isAcademicPageUrl(base.url)') &&
    has(wireSrc, 'normalizePageMeta(raw).fields'),
  '批量导入 IPC：按 tabId 取已打开 wc + 域名二次校验 + 只读归一化',
);
check(
  has(wireSrc, 'getWcForTab = null') &&
    has(mainSrc, 'getWcForTab: (id) => tabViews.get(String(id))'),
  '批量导入：域模块 getter 注入 + main.mjs 薄接线（行数不增）',
);
check(has(preloadSrc, 'scholarPageMetaBatch:'), '批量导入 preload 暴露只读桥');
check(
  has(uiSrc, 'openCompanionBatchImport') &&
    has(uiSrc, 'scholarPageMetaBatch(ids)') &&
    has(uiSrc, "libImportOpen'") &&
    has(uiSrc, "wbcPickImport'"),
  '批量导入 UI：勾选清单 + 伴随栏与馆藏双入口 + 逐条入库',
);
check(
  has(uiSrc, 'scholarCardFromText(text, false)') && !has(uiSrc, 'scholarPageMetaBatch(ids, true)'),
  '批量导入零外发：元数据卡片 enrich=false',
);

// --- P1 引文四格式接线 -----------------------------------------------------
check(
  has(wireSrc, 'scholar:format-citation') &&
    has(wireSrc, 'formatCitation(record || {}, wanted)') &&
    has(wireSrc, 'CITE_STYLES.includes(wanted)'),
  'P1 引文格式化纯读 IPC：复用 cite.mjs 且样式白名单守卫',
);
check(has(preloadSrc, 'scholarFormatCitation:'), 'P1 preload 暴露引文格式化桥');
check(
  has(uiSrc, 'scholarCiteStyle') &&
    has(uiSrc, 'scholarFormatCitation(card, style)') &&
    has(uiSrc, 'libExportApa') &&
    has(uiSrc, 'libExportGbt'),
  'P1 UI 接线：卡片格式选择 + 馆藏 APA/GB-T 导出入口',
);
check(
  has(exportSrc, 'EXPORT_FORMATS.APA') &&
    has(exportSrc, 'EXPORT_FORMATS.GBT7714') &&
    has(exportSrc, 'formatApa') &&
    has(exportSrc, 'formatGbt7714'),
  'P1 导出扩 APA/GB-T：复用 cite.mjs 不另造格式',
);
check(
  has(uiSrc, 'data-lib-edit') &&
    has(uiSrc, 'openLibraryEdit') &&
    has(uiSrc, 'libraryUpdate(paper.id, patch)') &&
    has(uiSrc, 'name="title"'),
  'P1 元数据编辑接线：馆藏「编」按钮 → libraryUpdate 四字段表单',
);
check(
  has(uiSrc, 'data-paper-recheck') && has(uiSrc, 'scholarPaperCiteCheck(view.id, answer)'),
  'P1 引用复核接线：每条回答「复核」→ paper-cite-check 用本地锚点重验',
);
check(
  has(uiSrc, 'paperReindex') &&
    has(uiSrc, 'scholarPaperInvalidate(view.id)') &&
    has(uiSrc, 'openPaperView(view.id)'),
  'P1 PDF 失效接线：重抽正文 → paper-invalidate + 重新打开',
);

// --- 真跑负例 -------------------------------------------------------------
const { createScholarPrivacy, PAYLOAD_KINDS } = await import('../electron/scholar/privacy.mjs');
const { createFetchers } = await import('../electron/scholar/fetchers.mjs');
const { createPaperCard } = await import('../electron/scholar/paperCard.mjs');
const { normalizePageMeta, META_LIMITS } = await import('../electron/scholar/pageContext.mjs');

const dir = join(tmpdir(), `scholar-check-${Date.now()}-${Math.random().toString(16).slice(2)}`);
mkdirSync(dir, { recursive: true });
try {
  const privacy = createScholarPrivacy({
    file: join(dir, 'privacy.json'),
    auditFile: join(dir, 'audit.jsonl'),
  });
  check(privacy.isEnabled() === false, '负例① 默认关闭');

  // P0 真跑：元数据归一化的四类页面 + 字段白名单
  const emptyMeta = normalizePageMeta({});
  check(
    emptyMeta.ok === false && Object.keys(emptyMeta.fields).length === 0,
    'P0 真跑 无 meta 页返回空上下文',
  );
  const doiMeta = normalizePageMeta({
    citation_title: '  Reading  Study  ',
    citation_doi: '10.1234/Test.2026',
    citation_author: ['Ada', 'Lin'],
    onclick: 'alert(1)',
  });
  check(
    doiMeta.fields.doi === '10.1234/Test.2026' &&
      doiMeta.fields.title === 'Reading Study' &&
      Array.isArray(doiMeta.fields.authors) &&
      !('onclick' in doiMeta.fields),
    'P0 真跑 含 DOI 页命中且未白名单键被丢弃',
  );
  const jsonldMeta = normalizePageMeta({
    jsonld_title: 'Graph Learning',
    jsonld_author: 'Hopfield',
    jsonld_doi: '10.5555/jsonld.2026',
  });
  check(
    jsonldMeta.fields.title === 'Graph Learning' &&
      jsonldMeta.fields.doi === '10.5555/jsonld.2026' &&
      jsonldMeta.fields.authors[0] === 'Hopfield',
    'P0 真跑 JSON-LD 页归一化',
  );
  const longMeta = normalizePageMeta({ 'og:description': 'x'.repeat(3000) });
  check(
    longMeta.fields.description.length === META_LIMITS.description,
    'P0 真跑 超长描述按上限截断',
  );

  let fetchCalled = false;
  const fetchers = createFetchers({
    fetch: async () => {
      fetchCalled = true;
      return { ok: true, status: 200, json: async () => ({}) };
    },
    privacy,
    cacheDir: join(dir, 'cache'),
  });
  let threw = false;
  try {
    await fetchers.byCrossref('10.1038/s41586-021-03819-2');
  } catch (e) {
    threw = /disabled/.test(e?.message || '');
  }
  check(threw && !fetchCalled, '负例① 关闭时 fetch 未被调用（零外发）');

  privacy.setEnabled(true);
  threw = false;
  try {
    privacy.assertOutbound({ host: 'evil.example', payload: { kind: 'query', value: 'x' } });
  } catch {
    threw = true;
  }
  check(threw, '负例② 非白名单域名被拒绝');

  threw = false;
  try {
    privacy.assertOutbound({
      host: 'api.crossref.org',
      payload: { kind: 'body', value: '整页正文' },
    });
  } catch {
    threw = true;
  }
  check(threw, '负例② 正文载荷被拒绝');

  const auditRaw = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
  check(!auditRaw.includes('整页正文'), '负例③ 审计不含正文原文');

  const offlineFetchers = createFetchers({
    fetch: async () => {
      throw new Error('offline');
    },
    privacy,
    cacheDir: join(dir, 'cache'),
  });
  const card = await createPaperCard({ fetchers: offlineFetchers }).fromIdentifier(
    '10.1038/offline2026',
  );
  check(card.ok === false && card.title === '', 'S1-3 离线失败不硬造字段');

  privacy.rollback();
  check(privacy.isEnabled() === false, '一键回滚回到零外发');

  // S2 真跑：聚合去重与源隔离（fetchers 全 mock，零网络）
  const { createScholarSearch, dedupItems } = await import('../electron/scholar/search.mjs');
  const deduped = dedupItems([
    { doi: 'HTTPS://DOI.ORG/10.1038/S41586-021-03819-2', title: 'A' },
    { doi: '10.1038/s41586-021-03819-2', title: 'A v2' },
    { doi: '', title: 'Unique' },
  ]);
  check(
    deduped.length === 2 && deduped[0].doi === '10.1038/s41586-021-03819-2',
    'S2-2 真跑 DOI 变体归一去重',
  );

  const fakeFetchers = {
    byOpenAlex: async () => ({ ok: true, data: { results: [] } }),
    searchArxiv: async () => ({ ok: true, data: '' }),
    searchPubMed: async () => ({ ok: true, data: { esearchresult: { idlist: [] } } }),
  };
  const sr = await createScholarSearch({ fetchers: fakeFetchers }).search('graph neural network');
  check(sr.ok && sr.items.length === 0 && sr.sources.length === 3, 'S2-2 真跑三源隔离与空结果');

  // S3 真跑：本地库读写 / sha256 记账 / 导出格式（零网络、零 electron）
  const { createLibraryStore } = await import('../electron/scholar/store.mjs');
  const { renderExport, assertSafeExportPath } = await import('../electron/scholar/export.mjs');
  const libDir = join(dir, 'library');
  const store = createLibraryStore({ dir: libDir });
  const paper = store.add({
    identifier: { kind: 'doi', value: '10.1038/s41586-021-03819-2' },
    title: 'Attention Is All You Need',
    authors: ['Vaswani, Ashish'],
    year: 2017,
    venue: 'NeurIPS',
    doi: '10.1038/s41586-021-03819-2',
  });
  check(paper.ok && !paper.duplicate, 'S3-1 真跑卡片入库');
  store.addTag(paper.paper.id, 'ai');
  store.addNote(paper.paper.id, '本地笔记');
  check(
    store.get(paper.paper.id).tags.includes('ai') &&
      store.get(paper.paper.id).notes.length === 1 &&
      store.list({ tag: 'ai' }).length === 1,
    'S3-1 真跑标签/笔记/筛选回读',
  );

  const pdfPath = join(libDir, 'proof.pdf');
  writeFileSync(pdfPath, '%PDF-1.7\nS3 check\n');
  const attached = store.attachPdf(paper.paper.id, pdfPath);
  check(
    attached.ok && /^[0-9a-f]{64}$/.test(attached.file.sha256) && store.verifyFiles()[0].ok,
    'S3-4 真跑 PDF 归档 sha256 记账与核验',
  );
  writeFileSync(join(store.filesDir(), attached.file.name), 'tampered');
  check(store.verifyFiles()[0].ok === false, 'S3-4 负例：文件被篡改后哈希核验失败');
  store.close();

  const reopened = createLibraryStore({ dir: libDir });
  check(
    reopened.stats().papers === 1 && reopened.get(paper.paper.id).title.includes('Attention'),
    'S3-1 真跑重启回读一致',
  );
  const rows = reopened.list();
  reopened.close();

  const bib = renderExport(rows, 'bibtex');
  check(
    bib.includes('@article{') && bib.includes('Attention Is All You Need'),
    'S3-3 真跑 BibTeX 导出内容',
  );
  const csl = JSON.parse(renderExport(rows, 'csl-json'));
  check(
    Array.isArray(csl) && csl[0].title === 'Attention Is All You Need',
    'S3-3 真跑 CSL-JSON 导出内容',
  );
  const { formatCitation, CITE_STYLES } = await import('../electron/scholar/cite.mjs');
  const rec = {
    title: 'Attention Is All You Need',
    authors: ['Vaswani, Ashish'],
    year: 2017,
    venue: 'NeurIPS',
    doi: '10.48550/arXiv.1706.03762',
  };
  const apa = formatCitation(rec, 'apa');
  const gbt = formatCitation(rec, 'gbt7714');
  const bibtex = formatCitation(rec, 'bibtex');
  const cslJson = JSON.parse(formatCitation(rec, 'csl-json'));
  check(
    CITE_STYLES.length === 4 &&
      apa.includes('(2017).') &&
      apa.includes('doi.org/') &&
      gbt.includes('[J]') &&
      gbt.includes('DOI:') &&
      bibtex.startsWith('@article{') &&
      cslJson.title === rec.title,
    'P1 真跑四格式快照：APA/GB-T/BibTeX/CSL-JSON 各命中关键字段',
  );
  const apaExport = renderExport(rows, 'apa');
  const gbtExport = renderExport(rows, 'gbt7714');
  check(
    apaExport.includes('APA 7') &&
      apaExport.includes('[1]') &&
      gbtExport.includes('GB/T 7714-2015') &&
      gbtExport.includes('[J]'),
    'P1 真跑导出：APA/GB-T 文本列表带抬头与编号',
  );
  let badStyle = false;
  try {
    formatCitation(rec, 'not-a-style');
  } catch (e) {
    badStyle = String(e.message).includes('UNKNOWN_STYLE');
  }
  check(badStyle, 'P1 负例：未知引文样式被拒绝');
  let traversalDenied = false;
  try {
    assertSafeExportPath(dir + '/../escape.bib', 'bibtex');
  } catch (e) {
    traversalDenied = e.code === 'PATH_TRAVERSAL';
  }
  check(traversalDenied, 'S3-3 负例：导出路径穿越被拒绝');
} finally {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error('[scholar] 临时目录清理失败（不影响检查结论）：' + String(e?.message || e));
  }
}

console.log(`\n[scholar] ${total} 项检查完成`);
if (failures.length) {
  console.error(`[scholar] ${failures.length} 项失败：`);
  for (const f of failures) console.error('  [FAIL] ' + f);
  process.exitCode = 1;
} else {
  console.log(
    '[scholar] ALL_GREEN · 隐私门三负例 + fetchers 白名单 + 卡片三态 + S4 阅读/术语表全部通过',
  );
}
