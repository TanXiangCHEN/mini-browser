/**
 * S4-0 PDF 文本抽取：本地 vendor pdf.js（见 MiniBrowser-方向决策-S4-0-PDF文本抽取-20261201.md）。
 *
 * 纪律：
 * - 不联网、不渲染、不碰页面会话；输入只有用户亲手选中的本地 PDF；
 * - pdf.js 与 fs 全注入，默认实现用同目录 vendor/ 的预编译文件，不依赖 node_modules；
 * - 抽出带页码/段落/句子锚点的文本，供 S4-2 句级引用与 S6-2 核验脚本机器检查；
 * - 三态诚实：成功 / 无文本（扫描版）/ 加密或损坏，绝不把空文本当成功。
 */

import { readFileSync as nodeReadFileSync, statSync as nodeStatSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MAX_PDF_BYTES = 60 * 1024 * 1024;
export const MAX_PAGES = 120;
export const MAX_ANCHORS = 4000;
export const MAX_TEXT_CHARS = 1_200_000;

const DEFAULT_FS = {
  readFileSync: nodeReadFileSync,
  statSync: nodeStatSync,
};

/** 只在真正抽取时才动态 import，避免启动期加载 3 MB vendor 拖慢冷启动 */
async function defaultLoadPdfjs() {
  const mod = await import(new URL("./vendor/pdf.mjs", import.meta.url).href);
  return mod;
}

/** 稳定的句子级锚点：p3-b2-s1 = 第 3 页第 2 段第 1 句 */
function splitSentences(text) {
  const out = [];
  const re = /[^.!?。！？]+[.!?。！？]*\s*/g;
  let m;
  while ((m = re.exec(text))) {
    const s = m[0].trim();
    if (s) out.push(s);
  }
  return out.length ? out : text.trim() ? [text.trim()] : [];
}

/**
 * 把 pdf.js 的 textContent items 按 y 坐标聚成行、再把相邻行聚成段落块。
 * transform[5] 是基线 y（PDF 坐标自下而上），同 y 视为同一行。
 */
function groupBlocks(items, pageNo, lineTolerance = 3, blockGap = 9) {
  const lines = [];
  for (const it of items) {
    const str = typeof it?.str === "string" ? it.str : "";
    if (!str.trim()) continue;
    const y = Number(it?.transform?.[5]) || 0;
    const x = Number(it?.transform?.[4]) || 0;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - y) <= lineTolerance) {
      last.parts.push({ x, str });
    } else {
      lines.push({ y, parts: [{ x, str }] });
    }
  }
  lines.sort((a, b) => b.y - a.y);

  const blocks = [];
  let current = null;
  let prevY = null;
  for (const line of lines) {
    const text = line.parts
      .sort((a, b) => a.x - b.x)
      .map((p) => p.str)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    if (!current || (prevY !== null && prevY - line.y > blockGap)) {
      current = { id: `p${pageNo}-b${blocks.length + 1}`, page: pageNo, lines: [] };
      blocks.push(current);
    }
    current.lines.push(text);
    prevY = line.y;
  }
  return blocks.map((b) => ({ ...b, text: b.lines.join(" ") }));
}

/**
 * @param {object} deps
 * @param {Function} [deps.loadPdfjs] 动态导入 pdf.js 的工厂（测试可注入）
 * @param {object} [deps.fs]          fs 注入（测试可注入内存实现）
 * @param {Function} [deps.log]       日志
 */
export function createPdfExtractor({
  loadPdfjs = defaultLoadPdfjs,
  fs = DEFAULT_FS,
  log = () => {},
} = {}) {
  /** 抽取本地 PDF；返回 { ok, pages, anchors, text, stats } 或 { ok:false, reason, message } */
  async function extract(filePath, { maxPages = MAX_PAGES } = {}) {
    const path = typeof filePath === "string" ? filePath : "";
    if (!path) return { ok: false, reason: "no-path", message: "没有指定 PDF 文件" };
    try {
      const st = fs.statSync(path);
      if (!st.isFile()) return { ok: false, reason: "not-file", message: "这不是一个文件" };
      if (st.size > MAX_PDF_BYTES)
        return { ok: false, reason: "too-large", message: "PDF 超过 60 MB，暂不支持" };
      if (st.size < 8) return { ok: false, reason: "invalid", message: "PDF 文件太小或已损坏" };
    } catch (e) {
      return { ok: false, reason: "not-found", message: "找不到该 PDF（可能已被移动或删除）" };
    }

    let pdfjs;
    try {
      pdfjs = await loadPdfjs();
    } catch (e) {
      log("[scholar] pdf.js 加载失败：" + (e?.message || e));
      return { ok: false, reason: "engine-missing", message: "本地 PDF 解析引擎加载失败" };
    }

    let doc;
    try {
      const data = new Uint8Array(fs.readFileSync(path));
      doc = await pdfjs.getDocument({
        data,
        disableWorker: true,
        isEvalSupported: false,
        useSystemFonts: true,
      }).promise;
    } catch (e) {
      const msg = String(e?.message || e);
      const locked = /password|encrypt/i.test(msg);
      return {
        ok: false,
        reason: locked ? "encrypted" : "invalid",
        message: locked
          ? "这份 PDF 已加密，需要密码，不能在本地抽取"
          : "PDF 解析失败，文件可能已损坏",
      };
    }

    try {
      const pageCount = Math.min(doc.numPages, Math.max(1, Number(maxPages) || MAX_PAGES));
      const pages = [];
      const anchors = [];
      let chars = 0;
      let truncated = doc.numPages > pageCount;

      for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
        const page = await doc.getPage(pageNo);
        const tc = await page.getTextContent();
        const blocks = groupBlocks(tc.items || [], pageNo);
        const outBlocks = [];
        for (const b of blocks) {
          if (anchors.length >= MAX_ANCHORS || chars >= MAX_TEXT_CHARS) {
            truncated = true;
            break;
          }
          const sentences = splitSentences(b.text);
          const items = sentences.map((s, i) => ({
            id: `${b.id}-s${i + 1}`,
            page: pageNo,
            block: b.id,
            text: s,
          }));
          chars += items.reduce((n, x) => n + x.text.length, 0);
          outBlocks.push({
            id: b.id,
            page: pageNo,
            text: b.text,
            sentences: items.map((x) => x.id),
          });
          anchors.push(...items);
        }
        pages.push({ page: pageNo, blocks: outBlocks });
        if (truncated) break;
      }

      if (!anchors.length) {
        return {
          ok: false,
          reason: "no-text",
          message: "这份 PDF 没有可提取的文字（可能是扫描件或纯图片），请换文字版 PDF",
        };
      }

      const text = anchors.map((a) => `[${a.id}] ${a.text}`).join("\n");
      return {
        ok: true,
        pages,
        anchors,
        text,
        stats: {
          pages: pages.length,
          totalPages: doc.numPages,
          blocks: pages.reduce((n, p) => n + p.blocks.length, 0),
          anchors: anchors.length,
          chars,
          truncated,
        },
      };
    } finally {
      await doc.destroy().catch(() => {});
    }
  }

  /**
   * 把锚点打成适合塞进对话上下文的块，每块都带锚点前缀，便于模型逐句引用。
   * 不拼接、不改写句子，宁可多块也不制造原文没有的内容。
   */
  function chunk(extracted, { maxChars = 1800 } = {}) {
    if (!extracted?.ok || !Array.isArray(extracted.anchors)) return [];
    const limit = Math.max(200, Number(maxChars) || 1800);
    const out = [];
    let cur = [];
    let size = 0;
    for (const a of extracted.anchors) {
      const piece = `[${a.id}] ${a.text}\n`;
      if (cur.length && size + piece.length > limit) {
        out.push({ index: out.length, text: cur.join("") });
        cur = [];
        size = 0;
      }
      cur.push(piece);
      size += piece.length;
    }
    if (cur.length) out.push({ index: out.length, text: cur.join("") });
    return out;
  }

  return { extract, chunk };
}

/** 供 UI 展示的失败原因（与 reader/humanize 同风格） */
export function humanizePdfError(reason) {
  switch (reason) {
    case "no-text":
      return "这份 PDF 没有可提取的文字（可能是扫描件或纯图片），请换文字版 PDF";
    case "encrypted":
      return "这份 PDF 已加密，本地无法抽取文字";
    case "too-large":
      return "PDF 超过 60 MB，暂不支持";
    case "engine-missing":
      return "本地 PDF 解析引擎未随安装包落地";
    case "not-found":
      return "找不到该 PDF（可能已被移动或删除）";
    default:
      return "PDF 暂时无法读取，请检查文件是否完好";
  }
}

// 让打包后的安装版能定位 vendor（供自检断言与文档引用）
export const VENDOR_FILE = fileURLToPath(new URL("./vendor/pdf.mjs", import.meta.url));
export const VENDOR_WORKER_FILE = fileURLToPath(
  new URL("./vendor/pdf.worker.mjs", import.meta.url),
);
