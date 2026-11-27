/**
 * 打印预览窗口：把主进程生成的临时 PDF 交给 Chromium 内置查看器显示。
 *
 * 为什么是独立窗口而不是 UI 里的 iframe：UI 的 CSP 明确写了 object-src/frame-src 'none'，
 * 不能为了预览放宽它；PDF 字节也全程不进入渲染进程。
 *
 * Electron 依赖通过参数注入，模块可在纯 Node 下被门禁导入。
 */
export function createPdfPreview({ BrowserWindow, fs, isHeadless = () => false } = {}) {
  if (!BrowserWindow || !fs) throw new Error("print-preview: 缺少 BrowserWindow / fs");

  return function openPdfPreviewWindow(file) {
    let preview;
    try {
      preview = new BrowserWindow({
        width: 1000,
        height: 760,
        minWidth: 640,
        minHeight: 480,
        title: "打印预览",
        backgroundColor: "#ffffff",
        show: !isHeadless(),
        webPreferences: {
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          // PDF 查看器依赖内置插件能力；只在这个专用窗口里开启，主 UI 仍保持关闭
          plugins: true,
        },
      });
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
    preview.on("closed", () => {
      try {
        // 关闭即删临时文件；失败多为已删除或占用，忽略即可
        fs.unlinkSync(file);
      } catch {
        /* 忽略 */
      }
    });
    void preview.loadFile(file).catch(() => {});
    return { ok: true };
  };
}
