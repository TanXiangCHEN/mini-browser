/**
 * 内存探针子进程（Electron 主进程）：按「标签」数量建 WebContentsView，量整进程组工作集。
 *
 * 为什么用 WebContentsView：应用的标签就是这个模型，用 BrowserWindow 会在
 * 每个「标签」上多付一份窗口开销，数字会系统性偏高。
 *
 * 输出一行 `[memory] {json}` 给父进程解析，随后自行退出；父进程负责超时兜底。
 */
import { app, BrowserWindow, WebContentsView } from 'electron';
import { join } from 'node:path';

const TABS = Math.max(1, Number(process.env.MB_MEMORY_TABS || '10') || 10);
const HOLD_MS = Math.max(200, Number(process.env.MB_MEMORY_HOLD_MS || '1500') || 1500);
const FIXTURE = join(process.env.MB_MEMORY_ROOT || process.cwd(), 'perf', 'memory-fixture.html');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 720,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const views = [];
  for (let i = 0; i < TABS; i++) {
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
    await view.webContents.loadFile(FIXTURE);
    views.push(view);
  }
  // 等渲染进程稳定、GC 一轮，避免量到「刚分配完还没回收」的虚高值
  await sleep(HOLD_MS);
  const metrics = app.getAppMetrics();
  const byType = {};
  let totalKB = 0;
  let peakKB = 0;
  for (const m of metrics) {
    const kb = Number(m.memory?.workingSetSize || 0);
    totalKB += kb;
    peakKB = Math.max(peakKB, Number(m.memory?.peakWorkingSetSize || 0));
    byType[m.type] = (byType[m.type] || 0) + kb;
  }
  const report = {
    tabs: TABS,
    processes: metrics.length,
    totalMB: Math.round(totalKB / 1024),
    peakProcessMB: Math.round(peakKB / 1024),
    byTypeMB: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, Math.round(v / 1024)])),
    at: new Date().toISOString(),
    electron: process.versions.electron,
  };
  process.stdout.write(`[memory] ${JSON.stringify(report)}\n`);
  for (const v of views) {
    try {
      v.webContents.close();
    } catch {
      /* 视图已销毁 */
    }
  }
  win.destroy();
  app.exit(0);
});
