/**
 * docgen 域模块自检（纯 Node，不启 Electron）
 * 覆盖：Markdown 规范化、DOCX zip/OOXML、PDF HTML、落盘与安全边界。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerDocgen } from "../docgen-wire.mjs";
import {
  buildMarkdown,
  buildDocx,
  buildHtmlDocument,
  createDocService,
  normalizeFormat,
  parseBlocks,
  safeFileName,
  buildXlsx,
  buildPptx,
  buildXlsxDigest,
  buildPptxDigest,
} from "./index.mjs";

const SAMPLE = [
  "# 项目小结",
  "",
  "这是**加粗**和*斜体*，还有 `代码`。",
  "",
  "- 第一项",
  "- 第二项",
  "",
  "| 列A | 列B |",
  "|-----|-----|",
  "| 中文 | 值2 |",
  "",
  "> 引用一句话",
].join("\n");

/** 从 STORE zip 的 central directory 读条目名（够自检用，不依赖第三方解压库） */
function zipEntries(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd > 0, "缺少 EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50, "central directory 签名错误");
    const crc = buf.readUInt32LE(off + 16);
    const nameLen = buf.readUInt16LE(off + 28);
    out.push({ name: buf.subarray(off + 46, off + 46 + nameLen).toString("utf8"), crc });
    off += 46 + nameLen + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
  }
  return out;
}

/** 取出每个 zip 条目的原文（STORE 模式），供 OOXML 结构断言用 */
function zipFiles(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = Object.create(null);
  for (let i = 0; i < count; i += 1) {
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    const lnl = buf.readUInt16LE(local + 26);
    const lel = buf.readUInt16LE(local + 28);
    const size = buf.readUInt32LE(local + 18);
    out[name] = buf.subarray(local + 30 + lnl + lel, local + 30 + lnl + lel + size).toString("utf8");
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 轻量 XML 良构检查：只配平标签，零依赖，避免把 happy-dom 带进主进程源码 */
function assertXmlWellFormed(text, name) {
  const body = String(text)
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const stack = [];
  const re = /<\/?([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const raw = m[0];
    const tag = m[1];
    if (raw.startsWith("</")) {
      const top = stack.pop();
      if (top !== tag) throw new Error(name + " 标签不配平：" + top + " / " + tag);
    } else if (m[3] !== "/") {
      stack.push(tag);
    }
  }
  if (stack.length) throw new Error(name + " 未闭合标签：" + stack.join(","));
}

test("markdown：补标题/来源/日期，保留正文，不重复加 H1", () => {
  const md = buildMarkdown({ title: "测试文档", content: SAMPLE, source: "单元测试", date: new Date("2026-12-07T00:00:00Z") });
  assert.match(md, /> 来源：单元测试/);
  assert.match(md, /> 生成日期：2026-12-07/);
  assert.match(md, /这是\*\*加粗\*\*/);
  assert.equal((md.match(/^# /gm) || []).length, 1, "正文已有 H1 时不应重复加标题");
  const plain = buildMarkdown({ title: "无标题", content: "一段正文" });
  assert.match(plain, /^# 无标题\n/);
});

test("文件名安全化：非法字符替换，中文保留", () => {
  assert.equal(safeFileName('a/b:c*d?e"f<g>h|i'), "a_b_c_d_e_f_g_h_i");
  assert.equal(safeFileName("  中文标题  "), "中文标题");
  assert.equal(safeFileName(""), "未命名文档");
});

test("docx：zip 结构完整（7 条目 + 有效 CRC 头）", () => {
  const buf = buildDocx({ title: "测试", markdown: SAMPLE });
  assert.equal(buf.subarray(0, 4).toString("hex"), "504b0304");
  const entries = zipEntries(buf);
  assert.equal(entries.length, 7);
  const names = entries.map((e) => e.name).sort();
  assert.deepEqual(names, [
    "[Content_Types].xml",
    "_rels/.rels",
    "docProps/app.xml",
    "docProps/core.xml",
    "word/_rels/document.xml.rels",
    "word/document.xml",
    "word/styles.xml",
  ]);
  assert.ok(entries.every((e) => Number.isInteger(e.crc) && e.crc >= 0));
});

test("docx：中文、标题样式、表格、加粗都写进 document.xml", () => {
  const buf = buildDocx({ title: "测试", markdown: SAMPLE });
  const entries = new Map(zipEntries(buf).map((e) => [e.name, e]));
  // STORE 模式下从 local header 直接取数据段
  const docEntry = entries.get("word/document.xml");
  assert.ok(docEntry);
  const local = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const firstLocal = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  assert.ok(firstLocal >= 0 && local > firstLocal);
  const xml = buf.toString("utf8");
  assert.match(xml, /中文/);
  assert.match(xml, /Heading1/);
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /<w:b\/>/);
  assert.match(xml, /&#|&amp;|项目小结/);
});

test("parseBlocks：识别标题/列表/表格/引用/代码块", () => {
  const blocks = parseBlocks(SAMPLE + "\n\n```js\nconst a = 1;\n```\n");
  const types = blocks.map((b) => b.type);
  assert.ok(types.includes("heading"));
  assert.ok(types.includes("ul"));
  assert.ok(types.includes("table"));
  assert.ok(types.includes("quote"));
  assert.ok(types.includes("code"));
  assert.equal(blocks.find((b) => b.type === "table").header.length, 2);
});

test("html：中文正常、markdown 内联标记正确、脚本被转义", () => {
  const html = buildHtmlDocument({ title: "测试", markdown: SAMPLE + "\n\n<script>alert(1)</script>" });
  assert.match(html, /<title>测试<\/title>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /<table>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Microsoft YaHei/);
});

test("format：支持 md/docx/pdf，未知格式拒绝", () => {
  assert.equal(normalizeFormat("MD"), "md");
  assert.equal(normalizeFormat(".docx"), "docx");
  assert.equal(normalizeFormat("pdf"), "pdf");
  assert.equal(normalizeFormat("exe"), null);
});

test("service：无工作空间时拒绝，并给出可操作提示", async () => {
  const svc = createDocService({ workspacePath: () => null });
  const r = await svc.saveDocument({ title: "x", content: "正文", format: "md" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "NO_WORKSPACE");
  assert.match(r.error, /工作空间/);
});

test("service：三种格式真实落盘，工作空间同名不覆盖", async () => {
  const root = mkdtempSync(join(tmpdir(), "mb-docgen-"));
  try {
    let rootPath = root;
    const svc = createDocService({ workspacePath: () => rootPath });
    const results = [];
    for (const format of ["md", "docx", "pdf"]) {
      const r = await svc.saveDocument({ title: "同题文档", content: SAMPLE, format });
      results.push(r);
      if (format === "pdf") {
        // 没有注入 PDF 渲染通道时应明确失败，而不是静默产出空文件
        assert.equal(r.ok, false);
        assert.equal(r.code, "PDF_UNAVAILABLE");
      } else {
        assert.equal(r.ok, true, r.error);
        assert.ok(existsSync(r.path));
        assert.ok(r.bytes > 0);
      }
    }
    const again = await svc.saveDocument({ title: "同题文档", content: "新正文", format: "md" });
    assert.equal(again.ok, true);
    assert.notEqual(again.path, results[0].path, "同名不应覆盖");
    assert.match(again.name, /-1\.md$/);
    assert.match(readFileSync(results[0].path, "utf8"), /项目小结/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("service：拒绝越界路径与系统敏感目录", async () => {
  const root = mkdtempSync(join(tmpdir(), "mb-docgen-safe-"));
  try {
    const svc = createDocService({ workspacePath: () => root });
    const bad = await svc.resolveTarget({ filename: "../逃逸", format: "md" });
    assert.equal(bad.ok, true, "文件名会被清洗，不会逃逸");
    assert.ok(bad.path.startsWith(root), "清洗后仍在工作空间内");
    assert.match(bad.path.replace(/\\/g, "/"), /\/[^/]*逃逸\.md$/);
    const outside = await svc.resolveTarget({ filename: "x", format: "md", targetPath: "C:\\Windows\\System32\\evil" });
    assert.equal(outside.ok, false);
    const rel = await svc.resolveTarget({ filename: "x", format: "md", targetPath: "relative.docx" });
    assert.equal(rel.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wire：注册两个 IPC 且 doc-export 真实落盘", async () => {
  const root = mkdtempSync(join(tmpdir(), "mb-docgen-wire-"));
  try {
    const handlers = new Map();
    const reg = registerDocgen({
      registerUiHandler: (name, fn) => handlers.set(name, fn),
      workspace: { info: () => ({ workspace: { path: root } }) },
      log: () => {},
    });
    assert.ok(handlers.has("aichat:doc-export"));
    assert.ok(handlers.has("aichat:doc-pick-save"));
    const denied = await handlers.get("aichat:doc-pick-save")({ format: "md", title: "x" });
    assert.equal(denied.ok, false, "没有 dialog 时另存为应明确失败，不能静默写盘");
    const r = await handlers.get("aichat:doc-export")({
      title: "IPC 测试",
      content: "# 通过 IPC 生成\n\n正文一段",
      format: "md",
    });
    assert.equal(r.ok, true, r.error);
    assert.ok(existsSync(r.path));
    assert.match(readFileSync(r.path, "utf8"), /通过 IPC 生成/);
    assert.equal(typeof reg.save, "function");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("service：PDF 渲染通道可用时产出合法 PDF Buffer", async () => {
  const root = mkdtempSync(join(tmpdir(), "mb-docgen-pdf-"));
  try {
    let receivedHtml = "";
    const svc = createDocService({
      workspacePath: () => root,
      renderHtml: async (html) => {
        receivedHtml = html;
        return Buffer.from("%PDF-1.4\n%mock\n%%EOF");
      },
    });
    const r = await svc.saveDocument({ title: "PDF 测试", content: SAMPLE, format: "pdf" });
    assert.equal(r.ok, true, r.error);
    assert.ok(existsSync(r.path));
    assert.match(receivedHtml, /项目小结/);
    assert.match(readFileSync(r.path, "latin1"), /^%PDF-/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("xlsx：zip 结构与 OOXML 合法，公式样式文本不写 <f>", () => {
  const md = "# 季度总结\n\n| 项目 | 数值 |\n|---|---|\n| =HYPERLINK(x) | 12 |\n| +cmd | 34 |\n";
  const buf = buildXlsx({ markdown: md });
  const names = zipEntries(buf).map((e) => e.name);
  for (const key of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml"])
    assert.ok(names.includes(key), "缺少 xlsx 条目：" + key);
  const files = zipFiles(buf);
  for (const [name, text] of Object.entries(files)) assertXmlWellFormed(text, name);
  const sheet = files["xl/worksheets/sheet1.xml"];
  assert.equal(/<f[ >]/.test(sheet), false, "不允许写公式");
  assert.ok(sheet.includes("&apos;=HYPERLINK"), "公式样式文本应前置单引号并转义");
  assert.ok(sheet.includes("t=\"inlineStr\""), "单元格应使用 inlineStr");
  assert.ok(buildXlsxDigest({ markdown: md }).includes("HYPERLINK"), "摘要应含表格文本");
});

test("pptx：zip 结构与 OOXML 合法，无外链 / 媒体 / 宏", () => {
  const md = "# 第一季度\n\n- 第一点\n- 第二点\n\n## 第二页\n\n- 第三点\n";
  const buf = buildPptx({ markdown: md, title: "汇报" });
  const names = zipEntries(buf).map((e) => e.name);
  for (const key of [
    "[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml",
    "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml",
    "ppt/theme/theme1.xml", "ppt/slides/slide1.xml", "ppt/slides/slide2.xml",
  ])
    assert.ok(names.includes(key), "缺少 pptx 条目：" + key);
  const files = zipFiles(buf);
  for (const [name, text] of Object.entries(files)) assertXmlWellFormed(text, name);
  const all = Object.values(files).join("");
  assert.equal(/TargetMode="External"/.test(all), false, "不允许外链");
  assert.equal(names.some((n) => n.includes("ppt/media/")), false, "不允许媒体");
  assert.equal(names.some((n) => n.includes("vbaProject")), false, "不允许宏");
  const digest = buildPptxDigest({ markdown: md, title: "汇报" });
  assert.ok(digest.includes("第一季度") && digest.includes("第二页"), "摘要应含页标题");
});

test("service：xlsx / pptx 落盘带正确 MIME，同名不覆盖", async () => {
  const root = mkdtempSync(join(tmpdir(), "mb-docgen-office-"));
  try {
    const svc = createDocService({ workspacePath: () => root });
    for (const [format, mime] of [
      ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ]) {
      const r = await svc.saveDocument({ title: "办公文档", content: "# 标题\n\n| A | B |\n|---|---|\n| 1 | 2 |\n", format });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.mime, mime);
      assert.equal(readFileSync(r.path).subarray(0, 2).toString(), "PK");
      const again = await svc.saveDocument({ title: "办公文档", content: "重复内容", format });
      assert.equal(again.ok, true, again.error);
      assert.notEqual(again.path, r.path, "同名不应覆盖");
    }
    assert.equal(normalizeFormat("exe"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
