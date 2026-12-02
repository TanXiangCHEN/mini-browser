/**
 * S3-3 引文导出互操作（纯函数）。
 *
 * 纪律：
 * - 复用 cite.mjs 的 BibTeX / CSL-JSON 输出，不在本模块另造格式；
 * - 与 Zotero 只走 .bib / .json 文件级交换，不接任何云同步；
 * - 路径安全：只接受绝对路径、固定扩展名、无 .. 穿越、无控制字符；
 * - 本模块不写文件、不 import electron；对话框与落盘由 main-wire 注入。
 */

import { isAbsolute, basename, extname, normalize, resolve, sep } from "node:path";
import { formatBibtex, formatCSLJSON, formatApa, formatGbt7714 } from "./cite.mjs";

export const EXPORT_FORMATS = Object.freeze({
  BIBTEX: "bibtex",
  CSL_JSON: "csl-json",
  APA: "apa",
  GBT7714: "gbt7714",
});
const EXT_BY_FORMAT = Object.freeze({
  bibtex: ".bib",
  "csl-json": ".json",
  apa: ".txt",
  gbt7714: ".txt",
});
const DEFAULT_NAME = Object.freeze({
  bibtex: "mini-browser-library.bib",
  "csl-json": "mini-browser-library.json",
  apa: "mini-browser-library-apa.txt",
  gbt7714: "mini-browser-library-gbt7714.txt",
});

/** 把 store 的 paper（authors 是字符串数组）转成 cite.mjs 期望的记录形状。 */
function toRecord(paper = {}) {
  return {
    title: paper.title,
    authors: Array.isArray(paper.authors) ? paper.authors : [],
    year: paper.year ?? "",
    venue: paper.venue,
    volume: paper.volume,
    issue: paper.issue,
    pages: paper.pages,
    doi: paper.doi,
    url: paper.url,
  };
}

/** 生成导出内容；空库返回空字符串（不写文件）。 */
export function renderExport(papers = [], format = EXPORT_FORMATS.BIBTEX) {
  const rows = Array.isArray(papers) ? papers.filter(Boolean) : [];
  if (format === EXPORT_FORMATS.BIBTEX) {
    const header = "% Mini Browser 本地文献库导出 · BibTeX\n% 共 " + rows.length + " 条\n\n";
    return rows.length
      ? header + rows.map((p) => formatBibtex(toRecord(p))).join("\n\n") + "\n"
      : "";
  }
  if (format === EXPORT_FORMATS.CSL_JSON) {
    return rows.length
      ? JSON.stringify(
          rows.map((p) => formatCSLJSON(toRecord(p))),
          null,
          2,
        ) + "\n"
      : "";
  }
  if (format === EXPORT_FORMATS.APA || format === EXPORT_FORMATS.GBT7714) {
    if (!rows.length) return "";
    const label = format === EXPORT_FORMATS.APA ? "APA 7" : "GB/T 7714-2015";
    const fn = format === EXPORT_FORMATS.APA ? formatApa : formatGbt7714;
    return (
      "% Mini Browser 本地文献库导出 · " +
      label +
      "\n% 共 " +
      rows.length +
      " 条\n\n" +
      rows.map((p, i) => "[" + (i + 1) + "] " + fn(toRecord(p))).join("\n") +
      "\n"
    );
  }
  throw new Error("UNKNOWN_EXPORT_FORMAT: " + format);
}

/** 默认文件名（仅文件名，不含路径），Zotero 可直接识别扩展名。 */
export function defaultFileName(format = EXPORT_FORMATS.BIBTEX) {
  if (!EXT_BY_FORMAT[format]) throw new Error("UNKNOWN_EXPORT_FORMAT: " + format);
  return DEFAULT_NAME[format];
}

/** 保存对话框的文件类型过滤器。 */
export function saveDialogFilters(format = EXPORT_FORMATS.BIBTEX) {
  if (format === EXPORT_FORMATS.BIBTEX) return [{ name: "BibTeX 文献库", extensions: ["bib"] }];
  if (format === EXPORT_FORMATS.CSL_JSON)
    return [{ name: "CSL-JSON 文献库", extensions: ["json"] }];
  if (format === EXPORT_FORMATS.APA || format === EXPORT_FORMATS.GBT7714)
    return [{ name: "引文列表（文本）", extensions: ["txt"] }];
  throw new Error("UNKNOWN_EXPORT_FORMAT: " + format);
}

const BIB_SKIP_TYPES = new Set(["comment", "string", "preamble"]);

/** 只按顶层逗号切字段，保留 {} 内与引号内的逗号。 */
function splitBibFields(body) {
  const parts = [];
  let depth = 0;
  let inQuote = false;
  let cur = "";
  for (const ch of body) {
    if (ch === '"' && depth === 0) inQuote = !inQuote;
    if (!inQuote) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      else if (ch === "," && depth === 0) {
        parts.push(cur);
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function bibValue(raw) {
  let value = String(raw ?? "").trim();
  if (
    (value.startsWith("{") && value.endsWith("}")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    value = value.slice(1, -1);
  }
  return value.replace(/[{}]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * C3：最小 BibTeX 解析（只读文本，不联网）。
 * 支持常见 @article/@book/@inproceedings 等；不做 TeX 宏展开，
 * 字段缺失就留空，标识符优先 DOI，其次用引用键兜底。
 */
export function parseBibtex(text) {
  const src = String(text ?? "");
  const out = [];
  let i = 0;
  while (out.length < 500) {
    const at = src.indexOf("@", i);
    if (at < 0) break;
    const brace = src.indexOf("{", at);
    if (brace < 0) break;
    let depth = 0;
    let end = -1;
    for (let j = brace; j < src.length; j += 1) {
      if (src[j] === "{") depth += 1;
      else if (src[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) break;
    const type = src
      .slice(at + 1, brace)
      .trim()
      .toLowerCase();
    const body = src.slice(brace + 1, end);
    i = end + 1;
    if (!/^[a-z]+$/.test(type) || BIB_SKIP_TYPES.has(type)) continue;

    const fields = Object.create(null);
    let key = "";
    for (const part of splitBibFields(body)) {
      const eq = part.indexOf("=");
      if (eq < 0) {
        if (!key) key = part.trim();
        continue;
      }
      const name = part.slice(0, eq).trim().toLowerCase();
      if (name) fields[name] = part.slice(eq + 1);
    }
    const doi = bibValue(fields.doi)
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
      .trim();
    const title = bibValue(fields.title);
    if (!title && !doi && !key) continue;
    const year = Number(String(bibValue(fields.year)).match(/\d{4}/)?.[0]) || null;
    out.push({
      identifier: doi
        ? { kind: "doi", value: doi }
        : { kind: "bibtex", value: (key || title || "bib-" + out.length).slice(0, 256) },
      title,
      authors: bibValue(fields.author)
        .split(/\s+and\s+/i)
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 30),
      year,
      venue: bibValue(fields.journal || fields.booktitle || fields.publisher || fields.school),
      doi,
      url: bibValue(fields.url),
      source: "BibTeX 导入",
    });
  }
  return out;
}

/**
 * 导出路径校验：必须是绝对路径、扩展名匹配、无 .. 穿越、无控制字符。
 * 系统对话框给的 filePath 走这里；渲染层若有 savePath 也必须过这一关。
 */
export function assertSafeExportPath(target, format = EXPORT_FORMATS.BIBTEX) {
  const ext = EXT_BY_FORMAT[format];
  if (!ext) throw Object.assign(new Error("UNKNOWN_EXPORT_FORMAT"), { code: "BAD_FORMAT" });
  if (typeof target !== "string" || !target.trim())
    throw Object.assign(new Error("empty export path"), { code: "EMPTY_PATH" });
  const raw = target.trim();
  if (/[\0-\x1f\x7f]/.test(raw))
    throw Object.assign(new Error("unsafe export path"), { code: "UNSAFE_PATH" });
  if (!isAbsolute(raw))
    throw Object.assign(new Error("export path must be absolute"), { code: "RELATIVE_PATH" });
  // 必须在 normalize 之前检查：normalize 会把 .. 消解掉，事后无从判断。
  if (raw.replace(/\//g, sep).split(sep).includes(".."))
    throw Object.assign(new Error("path traversal denied"), { code: "PATH_TRAVERSAL" });
  const normalized = normalize(raw);
  if (extname(raw).toLowerCase() !== ext)
    throw Object.assign(new Error("wrong export extension"), { code: "BAD_EXTENSION" });
  return resolve(normalized);
}
