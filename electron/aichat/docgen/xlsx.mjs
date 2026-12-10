/**
 * docgen · 零依赖 Excel(.xlsx) 生成器
 *
 * XLSX 是 ZIP + 最小 OOXML；复用 docx.mjs 的 zipStore（STORE 模式）。
 * 所有单元格写成 inlineStr，不写公式 / 外链 / 宏；行数与单元格长度有硬上限。
 * 纯 Node，无 Electron / 网络依赖。
 */
import { parseBlocks, zipStore } from "./docx.mjs";

const MAX_ROWS = 1000;
const MAX_COLS = 30;
const MAX_CELL_CHARS = 1000;
const MAX_DIGEST_BYTES = 20 * 1024;

function esc(text) {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 文本型单元格：以 = + - @ 开头时前置单引号，杜绝公式注入 */
function cellText(raw) {
  const s = String(raw ?? "").replace(/[\r\n\t]+/g, " ").slice(0, MAX_CELL_CHARS);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function colName(n) {
  let x = n;
  let out = "";
  while (x > 0) {
    const m = (x - 1) % 26;
    out = String.fromCharCode(65 + m) + out;
    x = Math.floor((x - 1) / 26);
  }
  return out;
}

function rowsFromMarkdown(markdown) {
  const blocks = parseBlocks(markdown);
  const table = blocks.find((b) => b.type === "table");
  if (table) return [table.header, ...table.rows];
  const textBlocks = blocks.filter((b) => ["heading", "para", "quote", "code", "ul", "ol"].includes(b.type));
  const rows = [["段落", "内容"]];
  for (const b of textBlocks) {
    const text = b.type === "heading" || b.type === "para" || b.type === "quote" || b.type === "code"
      ? b.text
      : Array.isArray(b.items)
        ? b.items.join("；")
        : "";
    rows.push([b.type, String(text ?? "")]);
  }
  if (rows.length === 1) rows.push(["说明", "正文为空"]);
  return rows;
}

function normalizeRows(rows) {
  const clean = rows
    .slice(0, MAX_ROWS)
    .map((row) => Array.from({ length: Math.min(MAX_COLS, Math.max(1, row.length)) }, (_, i) => cellText(row[i])));
  if (rows.length > MAX_ROWS)
    clean.push(["…（已截断）", "原始行数 " + rows.length + "，超过 " + MAX_ROWS + " 行上限"]);
  return clean;
}

function sheetXml(rows) {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const colXml =
    '<cols>' +
    Array.from({ length: cols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="22" customWidth="1"/>`).join("") +
    "</cols>";
  const sheetData = rows
    .map((row, ri) => {
      const cells = row
        .map((value, ci) => {
          const style = ri === 0 ? ' s="1"' : "";
          return `<c r="${colName(ci + 1)}${ri + 1}"${style} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>' +
    colXml +
    "<sheetData>" +
    sheetData +
    "</sheetData></worksheet>"
  );
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  "</Types>";

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  "</Relationships>";

const WORKBOOK =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';

const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  "</Relationships>";

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  "</styleSheet>";

/** @returns {Buffer} xlsx 文件字节 */
export function buildXlsx({ markdown = "" } = {}) {
  const rows = normalizeRows(rowsFromMarkdown(String(markdown || "")));
  return zipStore([
    { name: "[Content_Types].xml", data: CONTENT_TYPES },
    { name: "_rels/.rels", data: ROOT_RELS },
    { name: "xl/workbook.xml", data: WORKBOOK },
    { name: "xl/_rels/workbook.xml.rels", data: WORKBOOK_RELS },
    { name: "xl/styles.xml", data: STYLES },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml(rows) },
  ]);
}

/** 产物区预览用：只回文本摘要，不含任何路径或二进制 */
export function buildXlsxDigest({ markdown = "" } = {}) {
  const rows = normalizeRows(rowsFromMarkdown(String(markdown || ""))).slice(0, 31);
  const text = rows.map((r) => r.join("\t")).join("\n");
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= MAX_DIGEST_BYTES) return text;
  return buf.subarray(0, MAX_DIGEST_BYTES - 20).toString("utf8") + "\n…（摘要已截断）";
}
