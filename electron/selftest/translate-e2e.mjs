/**
 * 自建翻译端点端到端自检（npm run translate:e2e）。
 *
 * 验证「完全离线」这个产品承诺是不是真的：
 *   - 默认不启用、端点只听回环；
 *   - 一键启用后能连通到离线词典；
 *   - 整页翻译写进页面、一键还原；
 *   - 随时能切回完全离线。
 *
 * 原在 main.mjs 内，2026-11-25 迁出。文案与退出码不变。
 */
export async function translateStandaloneE2E({ app, win, p1, ensureView, wcOf, waitUiReady }) {
  const log = (m) => console.log(`[translate-e2e] ${m}`);
  let failed = 0;
  const check = (name, ok, extra = "") => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  try {
    await waitUiReady(win);
    const ui = win.webContents;

    const cfg = await ui.executeJavaScript("window.omnibox.translateGet()");
    check(
      "默认完全离线（端点待命但不启用）",
      !!cfg && cfg.offlineOnly === true && cfg.mode === "off" && cfg.pageTranslateEnabled === false,
      `mode=${cfg?.mode}`,
    );
    const shown = String(cfg?.builtinUrl || "").replace(/\?token=.*/, "?token=***");
    check(
      "内置端点已在主进程就绪且只听回环",
      /^http:\/\/127\.0\.0\.1:\d+\/translate\?token=/.test(String(cfg?.builtinUrl || "")),
      shown,
    );

    const set = await ui.executeJavaScript("window.omnibox.translateSet({ mode: 'builtin' })");
    check("一键启用内置端点", !!set && set.ok === true, `mode=${set?.config?.mode}`);

    const test = await ui.executeJavaScript("window.omnibox.translateTest()");
    check(
      "连通性测试（IPC → 端点 → 离线词典）",
      !!test && test.ok === true && !!test.sample,
      JSON.stringify(test),
    );

    const html =
      '<!doctype html><html><head><meta charset="utf-8"><title>translate fixture</title></head>' +
      "<body><p>Open settings</p><p>Hello browser</p></body></html>";
    const url = "data:text/html;charset=utf-8," + encodeURIComponent(html);
    const entry = ensureView("translate-e2e-tab", url);
    const wc = wcOf(entry);
    await wc.loadURL(url);
    await Promise.race([
      new Promise((r) => {
        if (!wc.isLoading()) return r();
        wc.once("did-stop-loading", r);
      }),
      new Promise((r) => setTimeout(r, 8000)),
    ]);

    const r = await p1.translate.translatePage(wc);
    check("整页翻译写入页面", !!r && r.ok === true && r.applied >= 1, JSON.stringify(r));
    const translated = await wc.executeJavaScript("document.body.innerText");
    check(
      "译文包含中文",
      /[\u4e00-\u9fff]/.test(String(translated)),
      String(translated).slice(0, 60),
    );

    const restored = await p1.translate.restorePage(wc);
    const raw = await wc.executeJavaScript("document.body.innerText");
    check(
      "一键还原原文",
      !!restored && restored.ok === true && String(raw).includes("Open settings"),
      String(raw).slice(0, 60),
    );

    const off = await ui.executeJavaScript("window.omnibox.translateSet({ mode: 'off' })");
    check(
      "随时切回完全离线",
      !!off && off.ok === true && off.config.offlineOnly === true,
      `mode=${off?.config?.mode}`,
    );

    log(`结论：${failed === 0 ? "PASS" : "FAIL"}（${failed} 项未通过）`);
    app.exit(failed ? 1 : 0);
  } catch (err) {
    log("结论：FAIL（" + (err?.message || err) + "）");
    app.exit(1);
  }
}
