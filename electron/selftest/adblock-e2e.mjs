/**
 * 去广告端到端自检（npm run adblock:check）。
 *
 * 在真 Chromium 视图里加载本地样本页，验证：
 *   L1 请求拦截、L2 DOM 隐藏、动态节点清理、禁误伤、
 *   站点开关自救、坏规则拒绝与回退。
 *
 * 原在 main.mjs 内，2026-11-25 迁出。文案与退出码不变。
 */
export async function adblockSelfTest({
  app,
  adblock,
  ensureView,
  wcOf,
  layoutActiveView,
  setActiveTabId,
}) {
  const log = (m) => console.log(`[adblock-check] ${m}`);
  const target = process.env.OMNIBOX_ADBLOCK_TEST_URL || "";
  let failed = 0;
  const check = (name, ok, extra = "") => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const settle = (wc) =>
    new Promise((resolve) => {
      if (!wc.isLoading()) return resolve();
      wc.once("did-stop-loading", resolve);
      setTimeout(resolve, 12000);
    });

  const probe = `(function(){
    var vis = function(id){
      var el = document.getElementById(id);
      if (!el) return null;
      return getComputedStyle(el).display !== "none" && el.getBoundingClientRect().height > 0;
    };
    var st = document.getElementById("omnibox-adblock-style");
    return {
      adLoaded: window.__AD_LOADED__ === true,
      dynamicInserted: !!(window.__ADBLOCK_FIXTURE__ && window.__ADBLOCK_FIXTURE__.dynamicInserted),
      staticHidden: vis("static-ad") === false,
      slotHidden: vis("slot-ad") === false,
      dynamicHidden: vis("dynamic-ad") === false,
      keepVisible: vis("keep-me") === true,
      styleInjected: !!document.getElementById("omnibox-adblock-style"),
      stat: st ? {
        hidden: Number(st.dataset.hidden || 0),
        removed: Number(st.dataset.removed || 0),
        selectors: Number(st.dataset.selectors || 0)
      } : null
    };
  })()`;

  try {
    if (!target) throw new Error("缺少 OMNIBOX_ADBLOCK_TEST_URL");
    const host = new URL(target).hostname;

    const custom = [
      `||${host}/ad/banner.js`,
      `||${host}/ad/frame.html`,
      "##.ad-banner",
      "##.adsbox",
      '##iframe[src*="/ad/"]',
    ].join("\n");
    const applied = adblock.setCustomRules(custom);
    check("测试规则写入", applied.ok === true, JSON.stringify(applied.stats || {}));
    check("默认全站开启", adblock.isEnabledFor(host) === true);
    check("主文档永不拦截", adblock.match(target, "mainFrame").block === false);

    const entry = ensureView("adblock-e2e", target);
    setActiveTabId("adblock-e2e");
    layoutActiveView();
    const wc = wcOf(entry);
    await wc.loadURL(target).catch(() => {});
    await settle(wc);
    await wait(700); // 等动态广告插入 + MutationObserver 的 120ms 节流窗口

    const p = await wc.executeJavaScript(probe);
    check("preload 注入样式", p.styleInjected === true);
    check("L1 拦截广告脚本", p.adLoaded === false, `adLoaded=${p.adLoaded}`);
    check("L2 隐藏静态广告", p.staticHidden === true);
    check("L2 隐藏广告占位", p.slotHidden === true);
    check("动态插入广告已清理", p.dynamicInserted === true && p.dynamicHidden === true);
    check("禁误伤正文保持可见", p.keepVisible === true);
    check("节点清理计数非零", (p.stat?.hidden ?? 0) >= 3, JSON.stringify(p.stat));

    const hits = adblock.getHits(100);
    check(
      "命中日志记录拦截",
      hits.some((h) => h.url.includes("/ad/banner.js")),
      `共 ${hits.length} 条`,
    );

    // 误伤自救：关闭当前站点 → 重载 → 页面行为应与原版一致
    adblock.setSiteEnabled(host, false);
    check("站点开关已关闭", adblock.isEnabledFor(host) === false);
    wc.reload();
    await settle(wc);
    await wait(300);
    const p2 = await wc.executeJavaScript(probe);
    check(
      "关闭后广告恢复原样",
      p2.adLoaded === true && p2.staticHidden === false && p2.keepVisible === true,
    );
    check("关闭后不再注入样式", p2.styleInjected === false);
    adblock.setSiteEnabled(host, true);

    const version = adblock.getState().version;
    const urlCount = adblock.getState().stats.url;
    const bad = adblock.updateRules("!!!\nnoise only\n");
    check("坏规则被拒绝且版本不变", bad.ok === false && adblock.getState().version === version);
    // 先成功更新一次，才存在可回退的「上一版」（隔离目录里默认没有快照历史）
    const good = adblock.updateRules("||ads.example.org^\n##.new-ad\n");
    check("有效规则更新成功", good.ok === true);
    const rb = adblock.rollback();
    check(
      "规则可回退到上一版",
      rb.ok === true && adblock.getState().stats.url === urlCount,
      `URL 规则 ${adblock.getState().stats.url} / 期望 ${urlCount}`,
    );

    log(`结论：${failed === 0 ? "PASS" : "FAIL"}（${failed} 项未通过）`);
    app.exit(failed === 0 ? 0 : 1);
  } catch (err) {
    log(`结论：FAIL（${err?.message ?? err}）`);
    app.exit(1);
  }
}
