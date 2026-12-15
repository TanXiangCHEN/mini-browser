/**
 * Speedometer 3 子进程（Electron 主进程）：跑真实渲染基准，把分数打给父进程。
 *
 * 为什么必须联网：Speedometer 是外部基准，本地没有可信副本。所以本脚本默认不跑，
 * 父进程必须显式 --online；没有网络就 SKIP（退出码 78），不伪造数字。
 */
import { app, BrowserWindow } from 'electron';

const URL = process.env.MB_SPEEDOMETER_URL || 'https://browserbench.org/Speedometer3.0/';
const TIMEOUT_MS = Math.max(
  60_000,
  Number(process.env.MB_SPEEDOMETER_TIMEOUT || '480000') || 480000,
);
const POLL_MS = 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 结果页选择器：不同版本 DOM 有差异，按优先级依次试，取第一个能解析成数字的 */
const SCORE_EXPR = `(() => {
  const ids = ['#result-number', '#score', '.score-number', '[data-score]'];
  for (const sel of ids) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const raw = String(el.getAttribute && el.getAttribute('data-score') ? el.getAttribute('data-score') : el.textContent || '').trim();
    const m = raw.match(/[0-9]+(?:\\.[0-9]+)?/);
    if (m) return Number(m[0]);
  }
  return null;
})()`;

/** Speedometer 3 不会因为 URL 参数自动开跑：找「开始测试」按钮点一下，找不到就继续等 */
const START_EXPR = `(() => {
  const btns = [...document.querySelectorAll('button, a[role="button"], [role="button"]')];
  const hit = btns.find((b) => /^\s*(start|run|begin|开始)/i.test(b.textContent || ''));
  if (hit) { hit.click(); return true; }
  return false;
})()`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    process.stderr.write(`[speedometer] 加载失败 ${code} ${desc}\n`);
    app.exit(78);
  });

  try {
    await win.loadURL(`${URL}${URL.includes('?') ? '&' : '?'}startAutomatically=true`, {
      timeout: 60_000,
    });
  } catch (e) {
    process.stderr.write(`[speedometer] 打开基准页失败：${e?.message || e}\n`);
    app.exit(78);
    return;
  }

  const deadline = Date.now() + TIMEOUT_MS;
  const startedAt = Date.now();
  let clicked = false;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    try {
      const score = await win.webContents.executeJavaScript(SCORE_EXPR, true);
      if (typeof score === 'number' && score > 0) {
        process.stdout.write(
          `[speedometer] ${JSON.stringify({
            score,
            url: URL,
            at: new Date().toISOString(),
            electron: process.versions.electron,
            chrome: process.versions.chrome,
          })}\n`,
        );
        app.exit(0);
        return;
      }
    } catch {
      /* 页面导航中 / 脚本被 CSP 拒绝：继续轮询 */
    }
    if (!clicked && Date.now() - startedAt > 3000) {
      try {
        clicked = await win.webContents.executeJavaScript(START_EXPR, true);
      } catch {
        /* 等下次 */
      }
    }
  }
  process.stderr.write('[speedometer] 超时未取到分数（基准页可能改版）\n');
  app.exit(78);
});
