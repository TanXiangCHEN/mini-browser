/**
 * 内存探针子进程（Electron 主进程）：按「标签」数量建 WebContentsView，量整进程组工作集。
 *
 * 为什么用 WebContentsView：应用的标签就是这个模型，用 BrowserWindow 会在
 * 每个「标签」上多付一份窗口开销，数字会系统性偏高。
 *
 * Task 7 起，超过 OMNIBOX_MAX_LIVE_TABS（默认 24）的标签会按与主进程相同的
 * 纯函数选出休眠候选并释放视图；总量仍按请求标签数创建，才能量到「开了 100
 * 个标签但只保留 24 个活动视图」的真实工作集。唤醒抽样同时给出 P95。
 *
 * 输出一行 `[memory] {json}` 给父进程解析，随后自行退出；父进程负责超时兜底。
 */
import { app, BrowserWindow, WebContentsView } from 'electron';
import { join } from 'node:path';
import {
  chooseHibernationCandidates,
  DEFAULT_MAX_LIVE_TABS,
} from '../electron/session/tab-hibernation.mjs';

const TABS = Math.max(1, Number(process.env.MB_MEMORY_TABS || '10') || 10);
const MAX_LIVE = Math.max(
  1,
  Math.floor(
    Number(process.env.MB_MEMORY_MAX_LIVE_TABS || DEFAULT_MAX_LIVE_TABS) || DEFAULT_MAX_LIVE_TABS,
  ),
);
const HOLD_MS = Math.max(200, Number(process.env.MB_MEMORY_HOLD_MS || '1500') || 1500);
const WAKE_SAMPLE = Math.max(0, Number(process.env.MB_MEMORY_WAKE_SAMPLE || '8') || 8);
const FIXTURE = join(process.env.MB_MEMORY_ROOT || process.cwd(), 'perf', 'memory-fixture.html');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const makeView = () =>
  new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 720,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const views = new Array(TABS);
  for (let i = 0; i < TABS; i++) {
    const view = makeView();
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
    await view.webContents.loadFile(FIXTURE);
    views[i] = view;
  }

  // 与主进程同一套候选规则：活动页保留，其余按最久未访问回收到上限。
  const entries = views.map((_view, i) => ({
    id: String(i),
    active: i === TABS - 1,
    audible: false,
    loading: false,
    pinned: false,
    keepAlive: false,
    lastActiveAt: i,
    createdAt: i,
  }));
  const candidates = chooseHibernationCandidates(entries, {
    now: TABS,
    maxLiveTabs: MAX_LIVE,
    idleMs: Number.MAX_SAFE_INTEGER,
    pressure: false,
  });
  const hibernatedUrls = new Map();
  for (const id of candidates) {
    const index = Number(id);
    hibernatedUrls.set(id, FIXTURE);
    const view = views[index];
    if (!view) continue;
    try {
      win.contentView.removeChildView(view);
      view.webContents.close();
    } catch {
      /* 视图已销毁 */
    }
    views[index] = null;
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

  // 唤醒抽样：重建视图并加载同一夹具，量「用户点回休眠标签」的真实等待。
  const wakeSamples = [];
  for (const id of candidates.slice(0, WAKE_SAMPLE)) {
    const index = Number(id);
    const t0 = Date.now();
    const view = makeView();
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
    try {
      await view.webContents.loadFile(hibernatedUrls.get(id) || FIXTURE);
      wakeSamples.push(Date.now() - t0);
      views[index] = view;
    } catch {
      try {
        win.contentView.removeChildView(view);
        view.webContents.close();
      } catch {
        /* 已销毁 */
      }
    }
  }
  const sortedWake = [...wakeSamples].sort((a, b) => a - b);
  const wakeP95Ms = sortedWake.length
    ? sortedWake[Math.min(sortedWake.length - 1, Math.ceil(sortedWake.length * 0.95) - 1)]
    : 0;

  const report = {
    tabs: TABS,
    maxLiveTabs: MAX_LIVE,
    liveTabs: views.filter(Boolean).length,
    hibernatedTabs: candidates.length,
    wakeP95Ms,
    wakeSamples,
    processes: metrics.length,
    totalMB: Math.round(totalKB / 1024),
    peakProcessMB: Math.round(peakKB / 1024),
    byTypeMB: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, Math.round(v / 1024)])),
    at: new Date().toISOString(),
    electron: process.versions.electron,
  };
  process.stdout.write(`[memory] ${JSON.stringify(report)}\n`);
  for (const v of views.filter(Boolean)) {
    try {
      v.webContents.close();
    } catch {
      /* 视图已销毁 */
    }
  }
  win.destroy();
  app.exit(0);
});
