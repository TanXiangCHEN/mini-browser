/**
 * S 线学术能力主进程接线（S0-2/3/4 + S1-3/4）。
 *
 * 为什么单独成模块：main.mjs 受 S0-1 棘轮预算约束，所有学术实现
 * （隐私门、fetchers、paperCard）都在 electron/scholar/ 域模块里，
 * 这里只做「独立会话 fetch 注入 + IPC 注册」，主进程只留两行调用。
 *
 * 红线：
 * - 隐私门默认关，fetch 前强制 assertOutbound；
 * - 学术请求用独立 session，绝不复用页面 session，credentials:'omit'；
 * - 所有 IPC 经 assertTrustedSender；写操作（开关 / 回滚）显式登记。
 */

import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { dialog, session } from "electron";
import { createScholarPrivacy } from "./privacy.mjs";
import { createFetchers, DEFAULT_MAILTO } from "./fetchers.mjs";
import { createPaperCard } from "./paperCard.mjs";
import { formatCitation, CITE_STYLES } from "./cite.mjs";
import { readPageContext } from "../agent/context.mjs";
import { PAGE_META_SCRIPT, normalizePageMeta, isAcademicPageUrl } from "./pageContext.mjs";
import { createScholarSearch } from "./search.mjs";
import { createLibraryStore } from "./store.mjs";
import { createPdfExtractor } from "./pdfExtract.mjs";
import { createPaperChat } from "./paperChat.mjs";
import {
  renderExport,
  parseBibtex,
  defaultFileName,
  saveDialogFilters,
  assertSafeExportPath,
} from "./export.mjs";

const DENY = { ok: false, error: "untrusted sender" };
const PARTITION = "persist:mini-browser-scholar";
/** 主动选择导入：单次最多读取的已打开学术标签数，防止一次扫过多页面。 */
const PAGE_META_BATCH_LIMIT = 20;

export function setupScholar({
  ipcMain,
  app,
  proc = process,
  assertTrustedSender = null,
  fetchImpl = null,
  getWindow = null,
  dialogImpl = dialog,
  aiChat = null,
  getActiveWc = null,
  getWcForTab = null,
} = {}) {
  if (!ipcMain || !app) throw new Error("scholar: 缺少 ipcMain / app");
  const userData = app.getPath("userData");
  const privacy = createScholarPrivacy({
    file: join(userData, "scholar", "privacy.json"),
    auditFile: join(userData, "scholar", "audit.jsonl"),
    log: (line) => console.warn(line),
  });

  // 独立 session：与页面 session 隔离，cookie / 登录态都不共享。
  // Electron 规定 session.fromPartition 只能在 app.ready 之后调用，而 setupScholar
  // 在模块加载期就执行；因此惰性取，真正发请求时才解析。
  let scholarSession = null;
  const getSession = () => {
    if (!scholarSession) scholarSession = session.fromPartition(PARTITION);
    return scholarSession;
  };
  const independentFetch =
    typeof fetchImpl === "function" ? fetchImpl : (url, opts) => getSession().fetch(url, opts);

  const fetchers = createFetchers({
    fetch: independentFetch,
    privacy,
    cacheDir: join(userData, "scholar", "cache"),
    mailto: proc.env?.OMNIBOX_SCHOLAR_MAILTO || DEFAULT_MAILTO,
  });
  const paperCard = createPaperCard({ fetchers });
  const scholarSearch = createScholarSearch({ fetchers });

  // S3 文献库：纯本地 SQLite，零网络；所有读写 IPC 都走下面的 register 守卫。
  // 文献库 SQLite 惰性打开：首次真正用到文献库/术语表时才建库，避免启动时同步建表与重建索引。
  let libraryStore = null;
  const ensureLibrary = () => {
    if (!libraryStore) libraryStore = createLibraryStore({ dir: join(userData, "scholar") });
    return libraryStore;
  };
  // 惰性代理：首次真正访问文献库方法时才建库，同时保留 library.xxx() 调用形态。
  const library = new Proxy(
    {},
    {
      get(_t, prop) {
        const store = ensureLibrary();
        const value = store[prop];
        return typeof value === "function" ? value.bind(store) : value;
      },
    },
  );

  // S4-0/2：PDF 抽取与论文问答。抽取结果按文献 id 缓存在进程内，避免每问一句重解一遍 PDF。
  const extractor = createPdfExtractor();
  const paperChat = createPaperChat({
    // 模型端点/密钥只在主进程内部读取，绝不进渲染层；aichat 尚未注册时零行为
    getSecrets: () => (aiChat?.config ? aiChat.config.secrets() : null),
  });
  /** paperId -> { extract, chunks }；换 PDF / 重装 / 文件变动后重建 */
  const paperCache = new Map();
  async function loadPaper(id) {
    const key = String(id || "");
    if (paperCache.has(key)) return paperCache.get(key);
    const paper = library.get(key);
    if (!paper) return { ok: false, error: "文献不存在" };
    const pdf = (paper.files || [])[0];
    if (!pdf) return { ok: false, error: "这篇文献还没有归档 PDF，请先点「档」选择本地 PDF" };
    const info = library.fileInfo(pdf.name);
    if (!info) return { ok: false, error: "PDF 文件已不在库中" };
    const result = await extractor.extract(info.path);
    if (!result.ok) return result;
    const entry = { extract: result, chunks: extractor.chunk(result), paper };
    paperCache.set(key, entry);
    return { ok: true, ...entry };
  }

  /** 写操作确认闸：删除/移除笔记必须带精确 id，杜绝误触与越权批量删除。 */
  const requireConfirm = (id, confirmId) => {
    if (id !== confirmId || typeof id !== "string" || !id)
      return { ok: false, code: "CONFIRM_REQUIRED", error: "需要针对该条目的显式确认" };
    return null;
  };

  const trusted = (event) =>
    typeof assertTrustedSender === "function" ? assertTrustedSender(event) : { ok: true };
  const register = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict = trusted(event);
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: e?.message || String(e), code: e?.code || null };
      }
    });
  };

  /**
   * S1-2 专用：划词由内容视图 preload 发起，必须显式 allowContent。
   * 放行面仅限这一条 IPC，且仍走同一个 assertTrustedSender（非本浏览器标签一律拒绝）。
   */
  const registerContent = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict =
        typeof assertTrustedSender === "function"
          ? assertTrustedSender(event, { allowContent: true })
          : { ok: true };
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: e?.message || String(e), code: e?.code || null };
      }
    });
  };

  // 知网伴随 P0：只读当前页元数据。复用 agent/context 的安全读取器拿
  // title/url/正文（≤8000 字，不读表单/凭证），再注入只读脚本取文献 meta；
  // 任何异常都退化为空字段，绝不抛错、绝不外发。
  register("scholar:page-meta", async () => {
    const wc = typeof getActiveWc === "function" ? getActiveWc() : null;
    const base = await readPageContext(wc);
    let fields = {};
    if (wc && typeof wc.executeJavaScript === "function" && !wc.isDestroyed?.()) {
      try {
        const raw = await wc.executeJavaScript(PAGE_META_SCRIPT);
        fields = normalizePageMeta(raw).fields;
      } catch {
        fields = {};
      }
    }
    return {
      ok: base.ok,
      title: base.title,
      url: base.url,
      text: base.text,
      fields,
    };
  });

  // 主动选择导入：按 tabId 列表读「用户已经打开的」学术页元数据。
  // 红线与单页一致：只从 tabViews 取已存在的 wc，按 URL 再校验学术域名，
  // 注入同一只读脚本、字段白名单 + 限长、销毁态跳过；不导航、不抓站、不外发。
  // 渲染层拿到的只是纯数据；入库仍走 library:add 单独确认，不在这里写库。
  register("scholar:page-meta-batch", async ({ tabIds } = {}) => {
    const ids = Array.isArray(tabIds) ? tabIds.slice(0, PAGE_META_BATCH_LIMIT) : [];
    const items = [];
    for (const tabId of ids) {
      if (!getWcForTab || typeof getWcForTab !== "function") break;
      const wc = getWcForTab(tabId);
      const base = await readPageContext(wc);
      // 二次校验：不是学术页 / 已销毁 / 读不到 URL 的，一律跳过，不返回任何字段
      if (!base.ok || !isAcademicPageUrl(base.url)) {
        items.push({ tabId, ok: false, reason: "skipped" });
        continue;
      }
      let fields = {};
      if (typeof wc.executeJavaScript === "function" && !wc.isDestroyed?.()) {
        try {
          const raw = await wc.executeJavaScript(PAGE_META_SCRIPT);
          fields = normalizePageMeta(raw).fields;
        } catch {
          fields = {};
        }
      }
      items.push({
        tabId,
        ok: true,
        title: base.title,
        url: base.url,
        fields,
      });
    }
    return { ok: true, items };
  });

  // P1 引文四格式：纯读 IPC，只调 cite.mjs 纯函数，不读文件/不发网络/不落状态
  register("scholar:format-citation", ({ record, style } = {}) => {
    const wanted = String(style || "apa");
    if (!CITE_STYLES.includes(wanted))
      return { ok: false, code: "UNKNOWN_STYLE", styles: CITE_STYLES };
    try {
      return { ok: true, styles: CITE_STYLES, text: formatCitation(record || {}, wanted) };
    } catch (e) {
      return { ok: false, code: "FORMAT_FAILED", error: String(e?.message || e) };
    }
  });

  register("scholar:status", () => privacy.status());
  register("scholar:enable", ({ enabled }) => privacy.setEnabled(enabled === true));
  register("scholar:rollback", () => privacy.rollback());
  register("scholar:audit", ({ limit }) => ({ ok: true, events: privacy.auditList(limit ?? 20) }));
  register("scholar:card", async ({ identifier, enrich }) => {
    const card = await paperCard.fromIdentifier(identifier);
    return enrich && card?.ok ? paperCard.enrichOa(card) : card;
  });
  register("scholar:card-from-text", async ({ text, enrich }) => {
    const card = await paperCard.fromText(text);
    if (!card) return { ok: false, error: "no-identifier" };
    return enrich ? paperCard.enrichOa(card) : card;
  });
  // S1-2：只接受已提取的标识符 + 来源页 URL，限长；取数仍走 fetchers 的隐私门。
  // 绝不接收整段正文，也不在这里开关隐私门。
  registerContent("scholar:card-from-selection", async ({ identifier, url } = {}) => {
    const value = String(identifier || "")
      .trim()
      .slice(0, 200);
    if (!value) return { ok: false, code: "NO_IDENTIFIER" };
    const card = await paperCard.fromText(value);
    if (!card?.ok) return { ok: false, code: "CARD_FAILED", error: card?.error || "no-identifier" };
    return { ok: true, card, sourcePage: String(url || "").slice(0, 2000) };
  });
  // C1：limit/offset 透传到检索层，UI 的「加载更多」才有真实分页
  register("scholar:search", async ({ query, limit, offset } = {}) =>
    scholarSearch.search(query, {
      limit: Math.max(1, Math.min(50, Number(limit) || 15)),
      offset: Math.max(0, Math.min(200, Number(offset) || 0)),
    }),
  );

  // --- S3 本地文献库 ------------------------------------------------------
  // C3：排序 / 分页 / 总数一起返回，UI 才能显示「第 x–y 条 / 共 n 条」
  register("library:list", ({ query, tag, limit, offset, sort } = {}) => ({
    ok: true,
    items: library.list({ query, tag, limit, offset, sort }),
    total: library.count({ query, tag }),
    stats: library.stats(),
  }));
  // Task 9：只读本地全文检索。笔记默认不进条件，includeNotes 由 UI 显式开启。
  register("library:search", ({ query, includeNotes, limit } = {}) =>
    library.searchLibrary({ query, includeNotes: includeNotes === true, limit }),
  );
  register("library:add", ({ card, tags }) => {
    if (!card || typeof card !== "object") return { ok: false, code: "INVALID_CARD" };
    return library.add({ ...card, tags: Array.isArray(tags) ? tags : [] });
  });
  register("library:update", ({ id, patch }) => library.update(id, patch));
  register("library:tag-add", ({ id, tag }) => library.addTag(id, tag));
  register("library:tag-remove", ({ id, tag, confirmId }) => {
    const denied = requireConfirm(id, confirmId);
    return denied || library.removeTag(id, tag);
  });
  register("library:note-add", ({ id, text, anchor } = {}) => library.addNote(id, text, anchor));
  // C3：从 Zotero/EndNote 导出的 .bib 迁入；重复标识符幂等，逐类计数
  register("library:import-bib", async () => {
    const picked = await dialogImpl?.showOpenDialog?.(
      typeof getWindow === "function" ? getWindow() || undefined : undefined,
      {
        title: "导入 BibTeX",
        properties: ["openFile"],
        filters: [{ name: "BibTeX 文献库", extensions: ["bib", "bibtex"] }],
      },
    );
    if (!picked || picked.canceled || !picked.filePaths?.[0]) return { ok: false, canceled: true };
    const raw = readFileSync(picked.filePaths[0], "utf8");
    if (raw.length > 5 * 1024 * 1024) return { ok: false, error: "文件超过 5MB 上限" };
    const cards = parseBibtex(raw);
    if (!cards.length) return { ok: false, error: "未解析到可导入条目" };
    let added = 0;
    let duplicate = 0;
    let failed = 0;
    for (const card of cards) {
      try {
        const r = library.add(card);
        if (!r?.ok) failed += 1;
        else if (r.duplicate) duplicate += 1;
        else added += 1;
      } catch (_) {
        failed += 1;
      }
    }
    return { ok: true, total: cards.length, added, duplicate, failed };
  });
  register("library:duplicates", () => ({ ok: true, groups: library.duplicates() }));
  // C3：合并是破坏性写操作，要求 confirmId 与主记录一致（与删除同纪律）
  register("library:merge", ({ primaryId, duplicateIds, confirmId } = {}) => {
    const denied = requireConfirm(primaryId, confirmId);
    return denied || library.merge(primaryId, duplicateIds);
  });
  register("library:note-remove", ({ id, noteId, confirmId }) => {
    const denied = requireConfirm(id, confirmId);
    return denied || library.removeNote(id, noteId);
  });
  register("library:remove", ({ id, confirmId }) => {
    const denied = requireConfirm(id, confirmId);
    return denied || library.remove(id);
  });
  register("library:verify-files", () => ({ ok: true, files: library.verifyFiles() }));
  /** S3-4：用户手动选本地 PDF，复制入库并记 sha256；非 OA 不代下载。 */
  register("library:attach-pdf", ({ id }) => {
    const picked = dialogImpl?.showOpenDialog?.(
      typeof getWindow === "function" ? getWindow() || undefined : undefined,
      {
        title: "归档本地 PDF",
        properties: ["openFile"],
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      },
    );
    return Promise.resolve(picked).then((result) => {
      if (!result || result.canceled || !result.filePaths?.[0])
        return { ok: false, canceled: true };
      return library.attachPdf(id, result.filePaths[0]);
    });
  });
  /** S3-3：导出 .bib / .json；路径经系统对话框选择 + assertSafeExportPath 双重校验。 */
  register("library:export", async ({ format, ids }) => {
    const rows =
      Array.isArray(ids) && ids.length
        ? ids.map((id) => library.get(id)).filter(Boolean)
        : library.list({ limit: 500 });
    if (!rows.length) return { ok: false, code: "EMPTY_LIBRARY" };
    const content = renderExport(rows, format);
    if (!content) return { ok: false, code: "EMPTY_EXPORT" };
    const picked = await dialogImpl?.showSaveDialog?.(
      typeof getWindow === "function" ? getWindow() || undefined : undefined,
      {
        title: "导出文献库",
        defaultPath: defaultFileName(format),
        filters: saveDialogFilters(format),
      },
    );
    if (!picked || picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    const safe = assertSafeExportPath(picked.filePath, format);
    writeFileSync(safe, content, "utf8");
    return { ok: true, path: safe, count: rows.length };
  });

  // --- S4 阅读与问答 -------------------------------------------------------
  /** S4-1：打开论文阅读视图——只返锚点与统计，正文不整坨塞 IPC（渲染层按需取段落） */
  register("scholar:paper-open", async ({ id } = {}) => {
    const p = await loadPaper(id);
    if (!p.ok) return p;
    return {
      ok: true,
      id: String(id),
      title: p.paper.title,
      pages: p.extract.pages,
      anchors: p.extract.anchors,
      stats: p.extract.stats,
      text: p.extract.text,
      // C4：重开阅读视图回填历史问答与锚点笔记
      qa: library.qaList(id),
      notes: p.paper.notes || [],
    };
  });
  /** S4-2：一句一问，答案必须带原文锚点；核验不通过时 warned=true 由 UI 显式提醒 */
  register("scholar:paper-ask", async ({ id, question, history } = {}) => {
    const p = await loadPaper(id);
    if (!p.ok) return p;
    const result = await paperChat.ask({
      question,
      chunks: p.chunks,
      anchors: p.extract.anchors,
      history,
    });
    // C4：成功的问答落本地库；失败不写，避免把空答案存成历史
    if (result?.ok && result.answer) {
      library.qaAdd(id, {
        question,
        answer: result.answer,
        citations: result.citations || {},
      });
    }
    return result;
  });
  /** S6-2：对任意回答机器核验锚点，脚本与 UI 共用同一实现 */
  register("scholar:paper-cite-check", async ({ id, answer } = {}) => {
    const p = await loadPaper(id);
    if (!p.ok) return p;
    return {
      ok: true,
      verdict: paperChat.verify(
        answer,
        p.extract.anchors.map((a) => a.id),
      ),
    };
  });
  /** PDF 归档变动后清缓存，避免读到旧抽取结果 */
  register("scholar:paper-invalidate", ({ id } = {}) => {
    paperCache.delete(String(id || ""));
    return { ok: true };
  });

  /** S4-3 个人术语表：纯本地，写操作不改变翻译端点行为（只影响本地词典分支） */
  register("scholar:glossary-list", () => ({ ok: true, items: library.glossaryList() }));
  register("scholar:glossary-add", ({ term, translation }) =>
    library.glossaryAdd(term, translation),
  );
  register("scholar:glossary-remove", ({ term }) => library.glossaryRemove(term));

  console.log(
    `[scholar] 已启用 · 学术外发 ${privacy.isEnabled() ? "已授权" : "关闭（零外发）"} · 独立会话 ${PARTITION}`,
  );
  return {
    privacy,
    fetchers,
    paperCard,
    scholarSearch,
    get library() {
      return library;
    },
    extractor,
    paperChat,
    paperCache,
    get session() {
      return scholarSession;
    },
    status: () => privacy.status(),
  };
}
