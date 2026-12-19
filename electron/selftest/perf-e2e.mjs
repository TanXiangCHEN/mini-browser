/**
 * 性能端到端自检（npm run perf:e2e）与多轮导航采样（npm run perf:sample）。
 *
 * 验证三件容易退化的东西：
 *   1. 起始页动画在可见时运行、切走后**自行停转**（不停转就是持续 CPU 占用）；
 *   2. 重复渲染复用骨架（不复用会每次重建 canvas，肉眼可见闪一下）；
 *   3. 导航样本真的落盘（埋点写了但没写进文件，等于没埋）。
 *
 * 原在 main.mjs 内，2026-11-25 迁出。**文案与退出码保持不变**——
 * `scripts/check-perf.mjs` 的 e2e 分支直接读 PASS/FAIL 关键字与 app.exit 码。
 */
import { existsSync, readFileSync } from "node:fs";

export async function perfStandaloneE2E({ app, win, perf, ensureView, wcOf, join, waitUiReady }) {
  const log = (m) => console.log(`[perf-e2e] ${m}`);
  let failed = 0;
  const check = (name, ok, extra = "") => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  try {
    await waitUiReady(win);
    const ui = win.webContents;
    // headless 下 document.hidden 可能为 true，固定成 false 才能稳定验证显隐逻辑
    await ui.executeJavaScript(`(() => {
      try { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); } catch (e) {}
      const p = document.getElementById('startPage');
      p.hidden = false;
      // 全新会话默认起始页视图是 ai（不初始化粒子场）；本用例验证浏览视图的动画显隐。
      p.dataset.view = 'browse';
      // 强制按 browse 视图重建起始页骨架，触发 scheduleLiquidInit（首帧后延迟初始化粒子场）。
      p.dataset.built = '0';
      p.dataset.sig = '';
      if (typeof renderStartPage === 'function') renderStartPage();
      if (window.resumeLiquid) window.resumeLiquid();
      return true;
    })()`);
    // 首屏优化把粒子场初始化推迟到首帧之后（scheduleLiquidInit 约 320ms 才加载
    // liquid-start.js），固定等 150ms 会误判成「动画没在跑」；这里轮询等初始化完成。
    {
      const deadline = Date.now() + 2500;
      let ready = false;
      while (Date.now() < deadline) {
        ready = await ui.executeJavaScript(
          `!!(window.__liquid && typeof window.__liquid.initialized === 'function' && window.__liquid.initialized())`,
        );
        if (ready) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      if (ready) {
        await ui.executeJavaScript(
          `(() => { if (window.resumeLiquid) window.resumeLiquid(); return true; })()`,
        );
      }
    }
    await new Promise((r) => setTimeout(r, 150));
    const a = await ui.executeJavaScript(`!!(window.__liquid && window.__liquid.running())`);
    check("起始页可见时动画运行", a === true, `running=${a}`);

    await ui.executeJavaScript(
      `(() => { document.getElementById('startPage').hidden = true; return true; })()`,
    );
    await new Promise((r) => setTimeout(r, 250));
    const b = await ui.executeJavaScript(`!!(window.__liquid && window.__liquid.running())`);
    check("切到网页标签后动画自行停转", b === false, `running=${b}`);

    await ui.executeJavaScript(`(() => {
      document.getElementById('startPage').hidden = false;
      if (window.resumeLiquid) window.resumeLiquid();
      return true;
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    const c = await ui.executeJavaScript(`!!(window.__liquid && window.__liquid.running())`);
    check("切回起始页后动画恢复", c === true, `running=${c}`);

    const reuse = JSON.parse(
      await ui.executeJavaScript(`(() => {
      const before = document.getElementById('lbCanvas');
      if (typeof renderStartPage === 'function') { renderStartPage(); renderStartPage(); }
      return JSON.stringify({
        same: before === document.getElementById('lbCanvas'),
        running: !!(window.__liquid && window.__liquid.running()),
      });
    })()`),
    );
    check(
      "重复渲染复用起始页骨架",
      reuse.same === true && reuse.running === true,
      JSON.stringify(reuse),
    );

    if (perf.enabled) {
      // data: URL 不依赖外网；页面内同步阻塞 90ms 让本次导航越过 30ms 噪声阈值
      const html =
        "<!doctype html><html><head><title>perf fixture</title></head><body>" +
        "<script>const t0=Date.now();while(Date.now()-t0<90){}</script><p>ok</p></body></html>";
      const url = "data:text/html;charset=utf-8," + encodeURIComponent(html);
      const entry = ensureView("perf-e2e-tab", url);
      perf.beginNav("perf-e2e-tab", url);
      await wcOf(entry)?.loadURL(url);
      await Promise.race([
        new Promise((r) => {
          if (!wcOf(entry)?.isLoading()) return r();
          wcOf(entry)?.once("did-stop-loading", r);
        }),
        new Promise((r) => setTimeout(r, 8000)),
      ]);
      await new Promise((r) => setTimeout(r, 400)); // 等 finishNav 的异步取值与写盘
      const navFile = join(perf.dir(), "nav.jsonl");
      const written = existsSync(navFile) && readFileSync(navFile, "utf8").trim().length > 0;
      check("导航样本写入 nav.jsonl", written, navFile);
    } else {
      check("采集开关已开启", false, "OMNIBOX_PERF 未生效");
    }

    log(`结论：${failed === 0 ? "PASS" : "FAIL"}（${failed} 项未通过）`);
    app.exit(failed ? 1 : 0);
  } catch (err) {
    log("结论：FAIL（" + (err?.message || err) + "）");
    app.exit(1);
  }
}

/**
 * 多轮导航采样（OMNIBOX_PERF_SAMPLE=1，由 scripts/perf-sample.mjs 驱动）。
 * 一次 headless 实例里连续 reload 固定页面 N 次，产出 N 条 nav 样本；
 * 只有积累到足够样本，噪声带判定才有意义。
 */
export async function perfSampleRun({ app, win, perf, ensureView, wcOf }) {
  const log = (m) => console.log(`[perf-sample] ${m}`);
  const n = Math.max(1, Math.min(100, Number(process.env.OMNIBOX_PERF_SAMPLE_N || 20)));
  const url = process.env.OMNIBOX_PERF_SAMPLE_URL || "https://example.com";
  try {
    // 原实现：等 UI 首轮加载结束（最多 5s）后再建视图，不做额外延时
    if (win?.webContents?.isLoading()) {
      await Promise.race([
        new Promise((r) => win.webContents.once("did-finish-load", r)),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
    const entry = ensureView("perf-sample-tab", url);
    const wc = wcOf(entry);
    for (let i = 0; i < n; i += 1) {
      perf.beginNav("perf-sample-tab", url);
      if (i === 0) await wc.loadURL(url).catch(() => {});
      else wc.reload();
      await Promise.race([
        new Promise((r) => {
          if (!wc.isLoading()) return r();
          wc.once("did-stop-loading", r);
        }),
        new Promise((r) => setTimeout(r, 15000)),
      ]);
      await new Promise((r) => setTimeout(r, 250)); // 等 finishNav 取数并落盘
      if ((i + 1) % 5 === 0 || i === 0) log(`${i + 1}/${n}`);
    }
    log(`完成 ${n} 轮 · 样本目录 ${perf.dir()}`);
    app.exit(0);
  } catch (err) {
    log("结论：FAIL（" + (err?.message || err) + "）");
    app.exit(1);
  }
}
