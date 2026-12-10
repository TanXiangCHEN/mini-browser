/** 发明专利技术交底书：md -> HTML -> 隐藏窗口 printToPDF */
import { app, BrowserWindow } from "electron";
import { writeFileSync, readFileSync } from "node:fs";
import { buildHtmlDocument } from "../../electron/aichat/docgen/index.mjs";
import { renderPdf } from "../../electron/print/engine.mjs";

app.whenReady().then(async () => {
  let win;
  try {
    const markdown = readFileSync("D:/hhhhhhhhh/output/patent/发明专利技术交底书-草稿.md", "utf8");
    const html = buildHtmlDocument({ title: "Mini Browser 发明专利技术交底书（草稿）", markdown });
    win = new BrowserWindow({
      show: false,
      webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    const out = await renderPdf(win.webContents, { preferCSS: true, margin: 0 });
    const target = "C:/Users/谭向晨/Desktop/hhhhhhhhh/MiniBrowser-发明专利技术交底书-草稿.pdf";
    writeFileSync(target, out.buffer);
    console.log("PDF_OK bytes=" + out.buffer.length + " header=" + out.buffer.subarray(0, 5).toString("latin1") + " path=" + target);
  } catch (e) {
    console.error("PDF_FAIL " + String(e?.stack || e));
    process.exitCode = 1;
  } finally {
    try { win?.destroy(); } catch {}
    app.quit();
  }
});
