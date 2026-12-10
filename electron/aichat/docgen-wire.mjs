/**
 * docgen 主进程接线：IPC + AI 工具回调 + PDF 渲染通道
 *
 * 安全边界（与 aichat 其它写操作一致）：
 *   - 所有 IPC 走 registerUiHandler（内含 assertTrustedSender）；
 *   - 默认只写用户选过的 AI 工作空间，"另存为" 必须经系统保存对话框；
 *   - PDF 用隐藏窗口 + Chromium printToPDF，窗口用完即销毁，不复用用户页面；
 *   - 本模块不直接 import electron，BrowserWindow 由 main 注入，便于纯 Node 自检。
 */
import { renderPdf } from "../print/engine.mjs";
import { createDocService, safeFileName } from "./docgen/index.mjs";

const EXT_BY_FORMAT = { md: "md", docx: "docx", pdf: "pdf", xlsx: "xlsx", pptx: "pptx" };
const LABEL_BY_FORMAT = {
  md: "Markdown",
  docx: "Word 文档",
  pdf: "PDF 文档",
  xlsx: "Excel 工作簿",
  pptx: "PowerPoint 演示文稿",
};

export function registerDocgen({
  registerUiHandler,
  dialog,
  getWin,
  BrowserWindow,
  workspace,
  onSaved = null,
  log = () => {},
} = {}) {
  if (!registerUiHandler) throw new Error("docgen-wire: 缺少 registerUiHandler");
  if (!workspace) throw new Error("docgen-wire: 缺少工作空间实例");

  const workspacePath = () => workspace.info?.()?.workspace?.path || null;

  /** 用隐藏窗口把 HTML 交给 Chromium 打印成 PDF */
  async function renderHtml(html, printOptions = {}) {
    if (typeof BrowserWindow !== "function") throw new Error("PDF 渲染通道不可用");
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        offscreen: true,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    try {
      await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
      const out = await renderPdf(win.webContents, {
        ...printOptions,
        preferCSS: true,
        margin: 0,
      });
      return out.buffer;
    } finally {
      try {
        win.destroy();
      } catch (e) {
        log("docgen: 关闭 PDF 隐藏窗口失败 " + String(e?.message || e));
      }
    }
  }

  const service = createDocService({ workspacePath, renderHtml, log });

  /** 统一落盘入口：UI 导出与 AI 工具共用 */
  async function save(args = {}) {
    const r = await service.saveDocument({
      source: args.source || "迷你浏览器 AI 对话",
      title: args.title,
      content: args.content,
      format: args.format,
      filename: args.filename,
      targetPath: args.targetPath,
      tags: args.tags,
      printOptions: args.printOptions,
    });
    // P0-B：产物登记是旁路。失败只记日志，不改变文档已写盘的结果。
    if (r?.ok && typeof onSaved === "function") {
      try {
        await onSaved(args, r);
      } catch (e) {
        log("docgen: 产物登记旁路失败 " + String(e?.message || e));
      }
    }
    return r;
  }

  registerUiHandler("aichat:doc-export", async (event, args = {}) => {
    try {
      // 兼容两种 registerUiHandler 形态；只接受显式路径，不做任何自动推断
      const looksLikeInput = (v) =>
        v && typeof v === "object" && ("targetPath" in v || "content" in v || "title" in v);
      const input = looksLikeInput(args) ? args : looksLikeInput(event) ? event : {};
      return await save(input);
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
  });

  registerUiHandler("aichat:doc-pick-save", async ({ format = "md", title = "AI 回答" } = {}) => {
    if (!dialog || !getWin) return { ok: false, error: "系统保存对话框不可用" };
    const ext = EXT_BY_FORMAT[String(format)] || "md";
    const res = await dialog.showSaveDialog(getWin() || undefined, {
      title: "另存文档",
      defaultPath: safeFileName(title) + "." + ext,
      filters: [
        { name: LABEL_BY_FORMAT[ext] || "文档", extensions: [ext] },
        { name: "所有文件", extensions: ["*"] },
      ],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (res.canceled || !res.filePath) return { ok: true, canceled: true };
    return { ok: true, path: res.filePath };
  });

  return { save, service, renderHtml, workspacePath };
}
