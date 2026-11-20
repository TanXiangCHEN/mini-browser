/**
 * 打印 / 另存为 PDF（P1）。
 *
 * 用 Chromium 自身的排版引擎生成 PDF，不引入任何第三方渲染库：
 *   renderPdf(wc, opts) → wc.printToPDF({...}) → Buffer
 * 模块不 import electron，wc 由调用方注入，因此纯 Node 自检可用 mock 验证全链路。
 */
import { basename } from "node:path";

const PAGE_SIZES = new Set(["A3", "A4", "A5", "Letter", "Legal", "Tabloid"]);

/** 规范化打印选项，任何非法输入都回落到安全默认值，避免 printToPDF 抛错。 */
export function normalizePrintOptions(raw = {}) {
  const pageSize = PAGE_SIZES.has(String(raw.pageSize)) ? String(raw.pageSize) : "A4";
  const scale = Number(raw.scale);
  const margin = Number(raw.margin);
  return {
    pageSize,
    landscape: !!raw.landscape,
    background: raw.background !== false,
    preferCSS: !!raw.preferCSS,
    scale: Number.isFinite(scale) && scale >= 0.3 && scale <= 2 ? scale : 1,
    margin: Number.isFinite(margin) && margin >= 0 && margin <= 1 ? margin : 0.4,
  };
}

/** 生成默认文件名：优先用页面标题，剥掉 Windows 非法字符。 */
export function pdfFileName(url = "", title = "", now = new Date()) {
  const raw =
    String(title || "").trim() ||
    (() => {
      try {
        const u = new URL(String(url));
        return (u.hostname + (u.pathname === "/" ? "" : " " + basename(u.pathname))).replace(
          /\.[a-z0-9]{1,5}$/i,
          "",
        );
      } catch {
        return "页面";
      }
    })();
  const safe =
    raw
      .replace(/[\\/:*?"<>|\r\n\t]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "页面";
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return `${safe}-${stamp}.pdf`;
}

/** PDF 文件头校验，防止把错误页 / 空内容当成 PDF 写盘。 */
export function isPdf(buf) {
  return (
    Buffer.isBuffer(buf) && buf.length > 8 && buf.subarray(0, 5).toString("latin1") === "%PDF-"
  );
}

/** 调用 Chromium 生成 PDF。返回 { buffer, options }。 */
export async function renderPdf(wc, opts = {}) {
  if (!wc || typeof wc.printToPDF !== "function") throw new Error("当前标签页不可用于打印");
  const o = normalizePrintOptions(opts);
  const buffer = await wc.printToPDF({
    printBackground: o.background,
    landscape: o.landscape,
    pageSize: o.pageSize,
    scale: o.scale,
    preferCSSPageSize: o.preferCSS,
    margins: {
      marginType: "custom",
      top: o.margin,
      bottom: o.margin,
      left: o.margin,
      right: o.margin,
    },
  });
  const pdf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || "");
  if (!isPdf(pdf)) throw new Error("Chromium 未返回合法 PDF（页面可能尚未加载完成）");
  return { buffer: pdf, options: o };
}
