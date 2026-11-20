/**
 * 规则中心（主进程侧）：加载 / 编译 / 版本回滚 / 站点开关 / 命中日志。
 *
 * 设计约束：
 * - 全部数据落在 app.getPath("userData")，不联网上报；
 * - 规则文本是「真相源」，编译产物只在内存里，重启可重建；
 * - 坏规则一律拒绝写入，并保留上一版可回退（误伤时的自救入口）；
 * - 不改写响应体、不做 HTTPS 解密，只能「不发起请求」+「隐藏节点」。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseRules,
  validateRulesText,
  matchUrl,
  cssForHost,
  selectorsForHost,
  hostOf,
  ruleStats,
} from "./rules.mjs";
import { isVerificationHost } from "../privacy/policy.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RULES_PATH = join(HERE, "default-rules.txt");
const FILE_SETTINGS = "adblock.json";
const FILE_SNAPSHOT = "adblock-rules.txt";
const FILE_PREVIOUS = "adblock-rules.prev.txt";

/** 默认不过滤的高风险站点（用户站点开关只能「关」，不能强制开启这些站点） */
export const SAFE_HOSTS = [
  "alipay.com", "pay.weixin.qq.com", "pay.qq.com",
  "cmbchina.com", "icbc.com.cn", "ccb.com", "abchina.com", "boc.cn",
];

const DEFAULT_SETTINGS = {
  enabled: true,           // 默认全站开启：打开任意网站即生效
  sitesDisabled: {},       // host -> true，用户手动关闭的站点
  customRules: "",         // 设置面板里用户附加的规则
  sourceUrl: "",           // 可选订阅源地址
  version: 1,
  totalBlocked: 0,
};

export function createAdblockEngine(userDataDir) {
  mkdirSync(userDataDir, { recursive: true });
  const settingsPath = join(userDataDir, FILE_SETTINGS);
  const snapshotPath = join(userDataDir, FILE_SNAPSHOT);
  const previousPath = join(userDataDir, FILE_PREVIOUS);

  function readJson(path, fallback) {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return { ...fallback };
    }
  }

  function readTextSafe(path, fallback) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return fallback;
    }
  }

  const builtinText = readTextSafe(DEFAULT_RULES_PATH, "! fallback\n##.adsbox\n");
  let settings = { ...DEFAULT_SETTINGS, ...readJson(settingsPath, DEFAULT_SETTINGS) };
  if (typeof settings.sitesDisabled !== "object" || !settings.sitesDisabled) settings.sitesDisabled = {};

  /** 快照损坏时自动回退内置规则，不让浏览器带病启动 */
  let rulesText = readTextSafe(snapshotPath, builtinText);
  if (!validateRulesText(rulesText).ok) {
    console.warn("[adblock] 规则快照损坏，回退内置规则");
    rulesText = builtinText;
  }

  let compiled = parseRules(rulesText + "\n" + (settings.customRules || ""));
  const hits = []; // 仅内存，不落盘、不上传

  // 首次运行落盘一份默认设置，让后续应用版本升级有可备份的基线
  if (!existsSync(settingsPath)) saveSettings();

  function saveSettings() {
    try {
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf8");
    } catch (err) {
      console.warn(`[adblock] 设置写入失败：${err?.message ?? err}`);
    }
  }

  function recompile() {
    compiled = parseRules(rulesText + "\n" + (settings.customRules || ""));
  }

  function isSafeHost(host) {
    const h = String(host || "").toLowerCase();
    return SAFE_HOSTS.some((p) => h === p || h.endsWith("." + p));
  }

  function isEnabledFor(host) {
    if (!settings.enabled) return false;
    const h = String(host || "").toLowerCase();
    if (settings.sitesDisabled[h]) return false;
    if (isSafeHost(h)) return false;
    return true;
  }

  /** 请求层判定。mainFrame 永不拦截，避免规则误伤导致整页空白 */
  function match(url, resourceType) {
    const host = hostOf(url);
    // 人机验证资源（Turnstile / reCAPTCHA / hCaptcha）永不拦截
    if (isVerificationHost(url)) return { block: false, reason: "verification", host };
    if (!isEnabledFor(host)) return { block: false, reason: "disabled", host };
    if (resourceType === "mainFrame") return { block: false, reason: "main-frame", host };
    const hit = matchUrl(url, compiled);
    return hit ? { ...hit, host, resourceType } : { block: false, reason: "none", host, resourceType };
  }

  /** 提供给 content preload 的注入产物：一条 CSS + 一组选择器 */
  function getInjectPayload(url) {
    const host = hostOf(url);
    if (!isEnabledFor(host)) return { enabled: false, css: "", selectors: [], host };
    return {
      enabled: true,
      css: cssForHost(host, compiled),
      selectors: selectorsForHost(host, compiled),
      host,
    };
  }

  function recordHit(entry) {
    settings.totalBlocked += 1;
    hits.push({
      t: Date.now(),
      host: entry.host || "",
      url: String(entry.url || "").slice(0, 240),
      rule: entry.rule || "",
      reason: entry.reason || "url",
      resourceType: entry.resourceType || "",
    });
    if (hits.length > 300) hits.splice(0, hits.length - 300);
    // 计数落盘做节流，避免每个请求都写文件
    if (settings.totalBlocked % 25 === 0) saveSettings();
  }

  function getHits(limit = 50) {
    return hits.slice(-Math.max(1, Math.min(300, limit))).reverse();
  }

  function setEnabled(value) {
    settings.enabled = !!value;
    saveSettings();
    return getState();
  }

  function setSiteEnabled(host, value) {
    const h = String(host || "").toLowerCase();
    if (!h) return { ok: false, error: "host 为空" };
    if (value) delete settings.sitesDisabled[h];
    else settings.sitesDisabled[h] = true;
    saveSettings();
    return { ok: true, host: h, enabled: isEnabledFor(h) };
  }

  /** 更新主规则源：校验通过才落盘，旧版本留作回退 */
  function updateRules(text) {
    const check = validateRulesText(text);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      writeFileSync(previousPath, rulesText, "utf8");
      writeFileSync(snapshotPath, String(text), "utf8");
    } catch (err) {
      return { ok: false, error: `写入失败：${err?.message ?? err}` };
    }
    rulesText = String(text);
    settings.version += 1;
    recompile();
    saveSettings();
    return { ok: true, version: settings.version, stats: ruleStats(compiled) };
  }

  /** 回退到上一版（上一版也损坏时拒绝回退，避免把坏规则再写回去） */
  function rollback() {
    if (!existsSync(previousPath)) return { ok: false, error: "没有可回退的版本" };
    const prev = readTextSafe(previousPath, "");
    const check = validateRulesText(prev);
    if (!check.ok) return { ok: false, error: "上一版同样损坏，已拒绝回退" };
    try {
      writeFileSync(snapshotPath, prev, "utf8");
    } catch (err) {
      return { ok: false, error: `写入失败：${err?.message ?? err}` };
    }
    rulesText = prev;
    settings.version += 1;
    recompile();
    saveSettings();
    return { ok: true, version: settings.version, stats: ruleStats(compiled) };
  }

  function resetToDefault() {
    settings.customRules = "";
    return updateRules(builtinText);
  }

  /** 设置面板的附加规则：允许清空，非空时必须可解析 */
  function setCustomRules(text) {
    const t = String(text ?? "");
    if (t.trim() && !validateRulesText(t).ok) {
      return { ok: false, error: "自定义规则为空或语法无法解析" };
    }
    settings.customRules = t;
    recompile();
    saveSettings();
    return { ok: true, stats: ruleStats(compiled) };
  }

  function setSourceUrl(url) {
    const u = String(url ?? "").trim();
    if (u && !/^https?:\/\//i.test(u)) return { ok: false, error: "只支持 http(s) 规则源" };
    settings.sourceUrl = u;
    saveSettings();
    return { ok: true, sourceUrl: u };
  }

  /** 可选订阅源更新；默认不自动联网，由 UI / 环境变量显式触发 */
  async function updateFromUrl(url) {
    const target = String(url || settings.sourceUrl || "").trim();
    if (!/^https?:\/\//i.test(target)) return { ok: false, error: "未配置有效的 http(s) 规则源" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(target, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      return updateRules(text);
    } catch (err) {
      return { ok: false, error: `规则源拉取失败：${err?.message ?? err}` };
    } finally {
      clearTimeout(timer);
    }
  }

  function getState() {
    return {
      enabled: settings.enabled,
      sitesDisabled: Object.keys(settings.sitesDisabled),
      safeHosts: SAFE_HOSTS,
      version: settings.version,
      totalBlocked: settings.totalBlocked,
      stats: ruleStats(compiled),
      customRules: settings.customRules || "",
      sourceUrl: settings.sourceUrl || "",
      rulesText,
    };
  }

  return {
    match,
    getInjectPayload,
    recordHit,
    getHits,
    getState,
    isEnabledFor,
    setEnabled,
    setSiteEnabled,
    updateRules,
    rollback,
    resetToDefault,
    setCustomRules,
    setSourceUrl,
    updateFromUrl,
    // 自检用
    _compiled: () => compiled,
  };
}
