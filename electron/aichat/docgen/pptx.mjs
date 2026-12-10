/**
 * docgen · 零依赖 PowerPoint(.pptx) 生成器
 *
 * PPTX 是 ZIP + 最小 OOXML；复用 docx.mjs 的 zipStore（STORE 模式）。
 * 只生成纯文本幻灯片：标题 + 要点，无图片 / 媒体 / 外链 / 宏 / 脚本。
 * 纯 Node，无 Electron / 网络依赖。
 */
import { parseBlocks, zipStore } from "./docx.mjs";

const MAX_SLIDES = 60;
const MAX_BULLETS = 10;
const MAX_BULLET_CHARS = 120;
const MAX_DIGEST_BYTES = 20 * 1024;

const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";

function esc(text) {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function slidesFromMarkdown(markdown, title) {
  const blocks = parseBlocks(String(markdown || ""));
  const slides = [];
  let current = null;
  for (const b of blocks) {
    if (b.type === "heading" && b.level <= 2) {
      current = { title: String(b.text || "").slice(0, 120), bullets: [] };
      slides.push(current);
      continue;
    }
    if (!current) {
      current = { title: String(title || "AI 汇报").slice(0, 120), bullets: [] };
      slides.push(current);
    }
    const candidates = b.type === "ul" || b.type === "ol"
      ? b.items || []
      : b.type === "table"
        ? [b.header, ...b.rows].map((row) => row.join(" · "))
        : [b.text || ""];
    for (const item of candidates) {
      if (current.bullets.length >= MAX_BULLETS) break;
      const text = String(item ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_BULLET_CHARS);
      if (text) current.bullets.push(text);
    }
  }
  if (!slides.length) slides.push({ title: String(title || "AI 汇报").slice(0, 120), bullets: ["正文为空"] });
  if (slides.length > MAX_SLIDES) {
    const kept = slides.slice(0, MAX_SLIDES);
    kept[MAX_SLIDES - 1].bullets = kept[MAX_SLIDES - 1].bullets.slice(0, MAX_BULLETS - 1);
    kept[MAX_SLIDES - 1].bullets.push("…（已截断，原始页数 " + slides.length + "）");
    return kept;
  }
  return slides;
}

function groupShape() {
  return (
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
    '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
  );
}

function textShape({ id, name, x, y, cx, cy, text, size, bold, phType }) {
  const ph = phType ? `<p:ph type="${phType}"/>` : "";
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/>` +
    `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r>` +
    `<a:rPr lang="zh-CN" sz="${size}"${bold ? ' b="1"' : ""}/><a:t>${esc(text)}</a:t>` +
    "</a:r></a:p></p:txBody></p:sp>"
  );
}

function slideXml(slide) {
  const title = textShape({
    id: 2, name: "Title", x: 914400, y: 457200, cx: 10363200, cy: 1143000,
    text: slide.title, size: 2800, bold: true, phType: "title",
  });
  const bullets = slide.bullets
    .map((text, i) =>
      textShape({
        id: 3 + i, name: "Bullet" + (i + 1), x: 914400, y: 1828800 + i * 457200,
        cx: 10363200, cy: 457200, text: "• " + text, size: 1800, bold: false,
      }),
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<p:sld xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}">` +
    `<p:cSld><p:spTree>${groupShape()}${title}${bullets}</p:spTree></p:cSld>` +
    "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"
  );
}

const CONTENT_TYPES = (n) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
  '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
  '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
  '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
  Array.from({ length: n }, (_, i) =>
    `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
  ).join("") +
  "</Types>";

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
  "</Relationships>";

function presentationXml(n) {
  const ids = Array.from({ length: n }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<p:presentation xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}">` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    `<p:sldIdLst>${ids}</p:sldIdLst>` +
    '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>' +
    "</p:presentation>"
  );
}

function presentationRels(n) {
  const rels = Array.from({ length: n }, (_, i) =>
    `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
  ).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
    rels +
    "</Relationships>"
  );
}

const SLIDE_MASTER =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<p:sldMaster xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}">` +
  `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
  `<p:spTree>${groupShape()}</p:spTree></p:cSld>` +
  '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink" bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
  "<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>";

const SLIDE_MASTER_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
  "</Relationships>";

const SLIDE_LAYOUT =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<p:sldLayout xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P_NS}" type="blank" preserve="1">` +
  `<p:cSld><p:spTree>${groupShape()}</p:spTree></p:cSld>` +
  "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>";

const SLIDE_LAYOUT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
  "</Relationships>";

const FILL = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const LINE = '<a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>';
const THEME =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<a:theme xmlns:a="${A_NS}" name="MiniBrowser">` +
  "<a:themeElements>" +
  '<a:clrScheme name="Office">' +
  '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
  '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>' +
  "</a:clrScheme>" +
  '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Office">' +
  `<a:fillStyleLst>${FILL}${FILL}${FILL}</a:fillStyleLst>` +
  `<a:lnStyleLst>${LINE}${LINE}${LINE}</a:lnStyleLst>` +
  "<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>" +
  `<a:bgFillStyleLst>${FILL}${FILL}${FILL}</a:bgFillStyleLst>` +
  "</a:fmtScheme></a:themeElements></a:theme>";

/** @returns {Buffer} pptx 文件字节 */
export function buildPptx({ markdown = "", title = "AI 汇报" } = {}) {
  const slides = slidesFromMarkdown(markdown, title);
  const entries = [
    { name: "[Content_Types].xml", data: CONTENT_TYPES(slides.length) },
    { name: "_rels/.rels", data: ROOT_RELS },
    { name: "ppt/presentation.xml", data: presentationXml(slides.length) },
    { name: "ppt/_rels/presentation.xml.rels", data: presentationRels(slides.length) },
    { name: "ppt/slideMasters/slideMaster1.xml", data: SLIDE_MASTER },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: SLIDE_MASTER_RELS },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: SLIDE_LAYOUT },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: SLIDE_LAYOUT_RELS },
    { name: "ppt/theme/theme1.xml", data: THEME },
  ];
  slides.forEach((slide, i) => {
    entries.push({ name: `ppt/slides/slide${i + 1}.xml`, data: slideXml(slide) });
    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        "</Relationships>",
    });
  });
  return zipStore(entries);
}

/** 产物区预览用：只回文本摘要，不含任何路径或二进制 */
export function buildPptxDigest({ markdown = "", title = "AI 汇报" } = {}) {
  const slides = slidesFromMarkdown(markdown, title).slice(0, 31);
  const text = slides
    .map((s, i) => `第 ${i + 1} 页：${s.title}\n` + s.bullets.map((b) => "  - " + b).join("\n"))
    .join("\n");
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= MAX_DIGEST_BYTES) return text;
  return buf.subarray(0, MAX_DIGEST_BYTES - 20).toString("utf8") + "\n…（摘要已截断）";
}
