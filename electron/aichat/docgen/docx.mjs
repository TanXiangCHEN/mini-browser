/**
 * docgen · 零依赖 Word(.docx) 生成器
 *
 * DOCX 本质是一个 ZIP 包。项目里没有 jszip / python-docx，这里用标准库手写
 * ZIP（STORE 模式，不压缩）+ 最小 OOXML，产出可被 Word / WPS 打开的 .docx。
 * 支持：标题(1-3)、段落、内联加粗/斜体/行内代码、无序/有序列表、引用、代码块、表格。
 * 纯 Node、零 electron 依赖，便于单测校验 zip 结构与 document.xml。
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS 时间戳（ZIP 内部用），1980 起算 */
function dosStamp(date = new Date()) {
  const time =
    (date.getHours() & 0x1f) << 11 | (date.getMinutes() & 0x3f) << 5 | ((date.getSeconds() / 2) | 0);
  const day =
    ((Math.max(1980, date.getFullYear()) - 1980) & 0x7f) << 9 |
    ((date.getMonth() + 1) & 0x0f) << 5 |
    (date.getDate() & 0x1f);
  return { time: time & 0xffff, date: day & 0xffff };
}

/** 最小 ZIP 打包（STORE）。entries: [{ name, data: Buffer|string }] */
export function zipStore(entries, date = new Date()) {
  const locals = [];
  const centrals = [];
  const stamp = dosStamp(date);
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ""), "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

/** XML 文本转义（同时剥掉 XML 非法控制字符） */
function esc(text) {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 行内 markdown → w:r 序列：支持 **粗体** / *斜体* / `代码` */
function inlineRuns(text) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m;
  const push = (s, style) => {
    if (!s) return;
    const rpr = style
      ? "<w:rPr>" +
        (style === "b" ? "<w:b/>" : "") +
        (style === "i" ? "<w:i/>" : "") +
        (style === "code" ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : "") +
        "</w:rPr>"
      : "";
    out.push("<w:r>" + rpr + '<w:t xml:space="preserve">' + esc(s) + "</w:t></w:r>");
  };
  while ((m = re.exec(text)) !== null) {
    push(text.slice(last, m.index), "");
    const tok = m[0];
    if (tok.startsWith("**")) push(tok.slice(2, -2), "b");
    else if (tok.startsWith("`")) push(tok.slice(1, -1), "code");
    else push(tok.slice(1, -1), "i");
    last = m.index + tok.length;
  }
  push(text.slice(last), "");
  return out.join("") || '<w:r><w:t xml:space="preserve"></w:t></w:r>';
}

/** 解析成块：heading / para / ul / ol / quote / code / table */
export function parseBlocks(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const lang = line.slice(fence[0].length).trim();
      const buf = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ type: "code", text: buf.join("\n"), lang });
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (h) {
      blocks.push({ type: "heading", level: Math.min(3, h[1].length), text: h[2].trim() });
      i += 1;
      continue;
    }
    // GFM 表格：当前行含 | 且下一行是分隔行
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && /-/.test(lines[i + 1])) {
      const cells = (row) =>
        row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const header = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "quote", text: buf.join(" ") });
      continue;
    }
    const ul = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (ul) {
      const items = [];
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }
    const ol = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ol) {
      const items = [];
      while (i < lines.length) {
        const m = /^\s*\d+[.)]\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const buf = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^\s{0,3}(#{1,6})\s|^\s*```|^\s*>|^\s*[-*+]\s|^\s*\d+[.)]\s|^\s*\|/.test(lines[i])) {
      buf.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "para", text: buf.join(" ") });
  }
  return blocks;
}

function para(runs, style) {
  const ppr = style ? "<w:pPr><w:pStyle w:val=\"" + style + "\"/></w:pPr>" : "";
  return "<w:p>" + ppr + runs + "</w:p>";
}

function tableXml(block) {
  const row = (cells, isHeader) =>
    "<w:tr>" +
    cells
      .map(
        (c) =>
          "<w:tc><w:tcPr><w:tcW w:w=\"2400\" w:type=\"dxa\"/></w:tcPr><w:p>" +
          (isHeader ? '<w:pPr><w:rPr><w:b/></w:rPr></w:pPr>' : "") +
          inlineRuns(c) +
          "</w:p></w:tc>",
      )
      .join("") +
    "</w:tr>";
  return (
    "<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/><w:tblBorders>" +
    ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((s) => '<w:' + s + ' w:val="single" w:sz="4" w:color="BFBFBF"/>')
      .join("") +
    "</w:tblBorders></w:tblPr>" +
    row(block.header, true) +
    block.rows.map((r) => row(r, false)).join("") +
    "</w:tbl>"
  );
}

function bodyXml(blocks) {
  return blocks
    .map((b) => {
      if (b.type === "heading") return para(inlineRuns(b.text), "Heading" + b.level);
      if (b.type === "quote")
        return (
          "<w:p><w:pPr><w:ind w:left=\"360\"/><w:rPr><w:i/><w:color w:val=\"666666\"/></w:rPr></w:pPr>" +
          '<w:r><w:rPr><w:i/><w:color w:val="666666"/></w:rPr><w:t xml:space="preserve">' +
          esc(b.text) +
          "</w:t></w:r></w:p>"
        );
      if (b.type === "code")
        return (
          "<w:p><w:pPr><w:shd w:val=\"clear\" w:fill=\"F2F2F2\"/><w:ind w:left=\"180\"/></w:pPr>" +
          '<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr><w:t xml:space="preserve">' +
          esc(b.text || " ") +
          "</w:t></w:r></w:p>"
        );
      if (b.type === "ul" || b.type === "ol")
        return b.items
          .map((it, idx) =>
            para(
              inlineRuns((b.type === "ul" ? "• " : idx + 1 + ". ") + it),
              "",
            ),
          )
          .join("");
      if (b.type === "table") return tableXml(b);
      return para(inlineRuns(b.text));
    })
    .join("");
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
  '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
  "</Types>";

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
  "</Relationships>";

const DOC_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  "</Relationships>";

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei" w:cs="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  [1, 2, 3]
    .map(
      (n) =>
        '<w:style w:type="paragraph" w:styleId="Heading' +
        n +
        '"><w:name w:val="heading ' +
        n +
        '"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="' +
        (32 - n * 4) +
        '"/><w:color w:val="1F4E79"/></w:rPr></w:style>',
    )
    .join("") +
  "</w:styles>";

/**
 * 生成 .docx Buffer。
 * @param {object} opts
 * @param {string} opts.title 标题（写进 core properties）
 * @param {string} opts.markdown 正文（Markdown 源）
 * @param {string} [opts.author]
 * @param {Date} [opts.date]
 */
export function buildDocx({ title = "未命名文档", markdown = "", author = "迷你浏览器 AI", date = new Date() } = {}) {
  const blocks = parseBlocks(markdown);
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    bodyXml(blocks) +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
    "</w:body></w:document>";
  const iso = (date instanceof Date ? date : new Date(date)).toISOString();
  const core =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    "<dc:title>" + esc(title) + "</dc:title><dc:creator>" + esc(author) + "</dc:creator>" +
    '<dcterms:created xsi:type="dcterms:W3CDTF">' + iso + "</dcterms:created>" +
    '<dcterms:modified xsi:type="dcterms:W3CDTF">' + iso + "</dcterms:modified>" +
    "</cp:coreProperties>";
  const app =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    "<Application>MiniBrowser DocGen</Application></Properties>";
  return zipStore(
    [
      { name: "[Content_Types].xml", data: CONTENT_TYPES },
      { name: "_rels/.rels", data: ROOT_RELS },
      { name: "word/document.xml", data: document },
      { name: "word/_rels/document.xml.rels", data: DOC_RELS },
      { name: "word/styles.xml", data: STYLES },
      { name: "docProps/core.xml", data: core },
      { name: "docProps/app.xml", data: app },
    ],
    date instanceof Date ? date : new Date(),
  );
}
