/**
 * docgen · PDF 生成（走 Chromium 打印引擎）
 *
 * 不引入 pdfkit 之类的依赖：把 Markdown 转成排版好的 HTML，交给注入的
 * renderHtml(html, printOptions) → Buffer。调用方（主进程）负责创建隐藏窗口
 * 并复用 electron/print/engine.mjs 的 renderPdf(wc)，所以本模块零 electron 依赖。
 * 中文由 Chromium 系统字体渲染，不需要内嵌字体文件。
 */
import { parseBlocks } from "./docx.mjs";

function esc(text) {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 行内 markdown → HTML（先转义再套标记，杜绝正文注入） */
function inlineHtml(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function blocksHtml(blocks) {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "heading": {
          const n = Math.min(3, b.level);
          return "<h" + n + ">" + inlineHtml(b.text) + "</h" + n + ">";
        }
        case "quote":
          return "<blockquote>" + inlineHtml(b.text) + "</blockquote>";
        case "code":
          return "<pre><code>" + esc(b.text || " ") + "</code></pre>";
        case "ul":
          return "<ul>" + b.items.map((x) => "<li>" + inlineHtml(x) + "</li>").join("") + "</ul>";
        case "ol":
          return "<ol>" + b.items.map((x) => "<li>" + inlineHtml(x) + "</li>").join("") + "</ol>";
        case "table":
          return (
            "<table><thead><tr>" +
            b.header.map((c) => "<th>" + inlineHtml(c) + "</th>").join("") +
            "</tr></thead><tbody>" +
            b.rows
              .map((r) => "<tr>" + r.map((c) => "<td>" + inlineHtml(c) + "</td>").join("") + "</tr>")
              .join("") +
            "</tbody></table>"
          );
        default:
          return "<p>" + inlineHtml(b.text) + "</p>";
      }
    })
    .join("\n");
}

const CSS = `
@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
  font-size: 11pt; line-height: 1.7; color: #1f2328; margin: 0; }
h1 { font-size: 20pt; color: #1f4e79; border-bottom: 2px solid #1f4e79; padding-bottom: 6px; margin: 0 0 14px; }
h2 { font-size: 15pt; color: #1f4e79; margin: 20px 0 8px; }
h3 { font-size: 13pt; color: #2c3e50; margin: 16px 0 6px; }
p { margin: 6px 0; }
ul, ol { margin: 6px 0; padding-left: 24px; }
li { margin: 3px 0; }
blockquote { border-left: 3px solid #4a90d9; background: #f4f8fc; color: #4a5568;
  margin: 10px 0; padding: 8px 12px; }
code { font-family: Consolas, "Courier New", monospace; background: #f2f2f2;
  padding: 1px 4px; border-radius: 3px; font-size: 10pt; }
pre { background: #f5f5f5; border: 1px solid #e5e5e5; border-radius: 4px;
  padding: 10px 12px; white-space: pre-wrap; word-break: break-word; }
pre code { background: transparent; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 10pt; }
th, td { border: 1px solid #cfd8e3; padding: 6px 8px; text-align: left; vertical-align: top; }
th { background: #edf3f9; color: #1f4e79; }
.doc-meta { color: #7b8794; font-size: 9pt; margin-bottom: 18px; }
hr { border: none; border-top: 1px solid #e5e5e5; margin: 16px 0; }
`;

/** 生成可打印的完整 HTML 文档 */
export function buildHtmlDocument({ title = "未命名文档", markdown = "", source = "迷你浏览器 AI 对话", date } = {}) {
  const stamp =
    date instanceof Date
      ? date.toLocaleDateString("zh-CN")
      : String(date || new Date().toLocaleDateString("zh-CN"));
  const htmlTitle = esc(title);
  return (
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    "<title>" +
    htmlTitle +
    "</title><style>" +
    CSS +
    "</style></head><body>" +
    '<div class="doc-meta">' +
    esc(source) +
    " · " +
    esc(stamp) +
    "</div>" +
    blocksHtml(parseBlocks(markdown)) +
    "</body></html>"
  );
}

/**
 * 渲染 PDF。renderHtml 由主进程注入： (html, printOptions) => Promise<Buffer>
 * @returns {Promise<{ buffer: Buffer, html: string }>}
 */
export async function renderDocPdf({ renderHtml, title, markdown, source, date, printOptions = {} } = {}) {
  if (typeof renderHtml !== "function") throw new Error("PDF 渲染通道不可用");
  const html = buildHtmlDocument({ title, markdown, source, date });
  const buffer = await renderHtml(html, printOptions);
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 5).toString("latin1") !== "%PDF-")
    throw new Error("PDF 渲染结果无效");
  return { buffer, html };
}
