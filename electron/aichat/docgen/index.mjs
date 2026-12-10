/**
 * docgen 域模块统一出口。
 * 纯 Node、零 electron 依赖：主进程接线与自检都从这里导入。
 */
export { buildMarkdown, guessTitle, normalizeText, safeFileName } from "./markdown.mjs";
export { buildDocx, parseBlocks, zipStore } from "./docx.mjs";
export { buildXlsx, buildXlsxDigest } from "./xlsx.mjs";
export { buildPptx, buildPptxDigest } from "./pptx.mjs";
export { buildHtmlDocument, renderDocPdf } from "./pdf.mjs";
export { createDocService, DOC_FORMATS, normalizeFormat } from "./service.mjs";
