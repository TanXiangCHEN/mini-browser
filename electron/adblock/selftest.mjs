/**
 * 纯 Node 自测：不启动 Electron、不联网，验证规则编译与规则中心。
 *   node electron/adblock/selftest.mjs
 * 端到端（真 Chromium 视图里的拦截 + 注入）由 npm run adblock:check 覆盖。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseRules,
  matchUrl,
  cssForHost,
  selectorsForHost,
  ruleStats,
  validateRulesText,
} from "./rules.mjs";
import { createAdblockEngine } from "./engine.mjs";

let passed = 0;
let failed = 0;

function t(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err?.message ?? err}`);
    failed += 1;
  }
}

const SAMPLE = `
! 注释
||doubleclick.net^
||127.0.0.1/ad/banner.js
||example.com/ads/*
@@||trusted.example.com^
##.ad-banner
##.adsbox
example.com##.site-only
example.com#@#.adsbox
##iframe[src*="/ad/"]
`;

console.log("[adblock] 规则编译自测");

t("解析各类规则并统计条数", () => {
  const s = ruleStats(parseRules(SAMPLE));
  assert.equal(s.url, 3);
  assert.equal(s.urlExceptions, 1);
  assert.equal(s.cssGlobal, 3);
  assert.equal(s.cssByHost, 1);
  assert.equal(s.domExceptions, 1);
});

t("||domain^ 匹配子域与根域", () => {
  const c = parseRules("||doubleclick.net^\n");
  assert.equal(matchUrl("https://ad.doubleclick.net/tag.js", c)?.block, true);
  assert.equal(matchUrl("https://doubleclick.net/", c)?.block, true);
  assert.equal(matchUrl("https://notdoubleclick.net/", c)?.block, undefined);
});

t("带路径规则支持端口与通配", () => {
  const c = parseRules("||127.0.0.1/ad/banner.js\n||example.com/ads/*\n");
  assert.equal(matchUrl("http://127.0.0.1:4321/ad/banner.js", c)?.block, true);
  assert.equal(matchUrl("https://example.com/ads/foo.png", c)?.block, true);
  assert.equal(matchUrl("https://example.com/news/ads", c)?.block, undefined);
});

t("@@ 例外优先于拦截", () => {
  const c = parseRules("||example.com^\n@@||trusted.example.com^\n");
  assert.equal(matchUrl("https://trusted.example.com/pixel.gif", c)?.block, false);
  assert.equal(matchUrl("https://ads.example.com/pixel.gif", c)?.block, true);
});

t("全局 / 按域名 / 例外选择器生效", () => {
  const c = parseRules(SAMPLE);
  const globalSels = selectorsForHost("other.com", c);
  assert.ok(globalSels.includes(".ad-banner"));
  assert.ok(!globalSels.includes(".site-only"));
  const siteSels = selectorsForHost("sub.example.com", c);
  assert.ok(siteSels.includes(".site-only"));
  assert.ok(!siteSels.includes(".adsbox")); // 被 #@# 例外排除
});

t("CSS 合并为单条文本且不含危险内容", () => {
  const c = parseRules(SAMPLE);
  const css = cssForHost("example.com", c);
  assert.ok(css.includes(".ad-banner{display:none!important;}"));
  assert.ok(!css.includes(".adsbox{"));
  assert.ok(!css.includes("@import"));
});

t("拒绝可能逃出规则块的危险选择器", () => {
  const c = parseRules("##.ok{body{display:none}\n##div[style*=url(http://evil)]\n##.safe\n");
  assert.ok(!c.cssGlobal.some((s) => s.includes("{")));
  assert.ok(c.cssGlobal.includes(".safe"));
});

t("坏规则文本被 validateRulesText 拒绝", () => {
  assert.equal(validateRulesText("").ok, false);
  assert.equal(validateRulesText("!!!\njust some noise\n").ok, false);
  assert.equal(validateRulesText("##.adsbox\n").ok, true);
});

console.log("[adblock] 规则中心自测");
const dir = mkdtempSync(join(tmpdir(), "omnibox-adblock-"));

t("默认全站开启，安全站点默认不过滤", () => {
  const e = createAdblockEngine(dir);
  assert.equal(e.isEnabledFor("news.example.com"), true);
  assert.equal(e.isEnabledFor("pay.alipay.com"), false);
  assert.equal(e.getState().enabled, true);
});

t("主文档永不拦截，避免整页空白", () => {
  const e = createAdblockEngine(dir);
  const r = e.match("https://doubleclick.net/", "mainFrame");
  assert.equal(r.block, false);
  assert.equal(r.reason, "main-frame");
});

t("命中日志只记录真实拦截且不上报", () => {
  const e = createAdblockEngine(dir);
  const hit = e.match("https://ad.doubleclick.net/tag.js", "script");
  assert.equal(hit.block, true);
  e.recordHit({ ...hit, url: "https://ad.doubleclick.net/tag.js" });
  assert.equal(e.getHits(10).length, 1);
  assert.equal(e.getState().totalBlocked >= 1, true);
});

t("站点开关可关闭并持久化到重启后", () => {
  const e = createAdblockEngine(dir);
  e.setSiteEnabled("news.example.com", false);
  assert.equal(e.isEnabledFor("news.example.com"), false);
  assert.equal(createAdblockEngine(dir).isEnabledFor("news.example.com"), false);
  e.setSiteEnabled("news.example.com", true);
});

t("注入产物按站点开关返回 enabled", () => {
  const e = createAdblockEngine(dir);
  assert.equal(e.getInjectPayload("https://news.example.com/").enabled, true);
  e.setSiteEnabled("news.example.com", false);
  assert.equal(e.getInjectPayload("https://news.example.com/").enabled, false);
  e.setSiteEnabled("news.example.com", true);
});

t("全局开关关闭后不再拦截", () => {
  const e = createAdblockEngine(dir);
  e.setEnabled(false);
  assert.equal(e.match("https://ad.doubleclick.net/tag.js", "script").block, false);
  e.setEnabled(true);
});

t("坏规则拒绝写入，版本与编译产物不变", () => {
  const e = createAdblockEngine(dir);
  const before = e.getState();
  const r = e.updateRules("!!!\nnoise only\n");
  assert.equal(r.ok, false);
  assert.equal(e.getState().version, before.version);
  assert.equal(e.getState().stats.url, before.stats.url);
});

t("更新规则后可回退到上一版", () => {
  const e = createAdblockEngine(dir);
  const before = e.getState();
  const ok = e.updateRules("||ads.example.org^\n##.new-ad\n");
  assert.equal(ok.ok, true);
  assert.equal(e.getState().version, before.version + 1);
  const rb = e.rollback();
  assert.equal(rb.ok, true);
  assert.equal(e.getState().stats.url, before.stats.url);
});

t("自定义规则追加生效，清空后恢复", () => {
  const e = createAdblockEngine(dir);
  const base = e.getState().stats.cssGlobal;
  assert.equal(e.setCustomRules("##.my-custom-ad\n").ok, true);
  assert.equal(e.getState().stats.cssGlobal, base + 1);
  assert.equal(e.setCustomRules("").ok, true);
  assert.equal(e.getState().stats.cssGlobal, base);
});

t("规则源只接受 http(s)", () => {
  const e = createAdblockEngine(dir);
  assert.equal(e.setSourceUrl("file:///etc/passwd").ok, false);
  assert.equal(e.setSourceUrl("https://example.com/easylist.txt").ok, true);
});

try {
  rmSync(dir, { recursive: true, force: true });
} catch {
  /* 忽略清理失败 */
}

console.log(`[adblock] 结果：${passed} PASS / ${failed} FAIL`);
if (failed) process.exit(1);
