/**
 * 本地信誉引擎（P0-4）—— Safe Browsing 的本地替代实现。
 *
 * 设计要点：
 *   1) 零联网：判定全部基于「内置哈希名单 + 本地启发式」，不向任何服务器
 *      查询 URL，因此既不会泄露浏览记录，也能在断网环境正常工作。
 *   2) 名单只存哈希：内置名单是主机名的 sha256，应用包内不落明文恶意域名。
 *   3) 分级裁决：off / standard（只拦名单命中）/ strict（叠加启发式）。
 *   4) 可误报放行：用户可对某域名「放行」，放行记录落 userData，重启后仍生效。
 *
 * 与隐私 / 去广告引擎的协作约束（与 electron/privacy/engine.mjs 同源）：
 * Electron 的 webRequest 每个事件只允许一个 listener，onBeforeRequest 已被
 * adblock 占用，因此本引擎只暴露 beforeRequest(details)，由 main.mjs 在既有
 * listener 内调用；不自行注册任何 webRequest 监听器。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { scoreHost } from "./heuristics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED_LIST = join(HERE, "blocklist.json");
const CONFIG_FILE = "reputation.json";

export const LEVELS = ["off", "standard", "strict"];
export const LEVEL_LABELS = { off: "关闭", standard: "标准", strict: "严格" };

const CATEGORY_LABELS = {
  phishing: "钓鱼网站",
  malware: "恶意软件分发",
  scam: "诈骗站点",
  suspicious: "疑似仿冒 / 高风险",
};

/** 主机名归一化后取 sha256：名单里只存哈希，不存明文域名。 */
export function hashHost(host) {
  return createHash("sha256")
    .update(String(host || "").toLowerCase())
    .digest("hex");
}

function normalizeConfig(raw) {
  const level = LEVELS.includes(raw?.level) ? raw.level : "standard";
  const allow = Array.isArray(raw?.allow)
    ? [
        ...new Set(
          raw.allow
            .filter((x) => typeof x === "string" && x.trim())
            .map((x) => x.trim().toLowerCase()),
        ),
      ]
    : [];
  // 用户自维护名单：{ host: category }，同样只以哈希形式参与判定
  const custom = {};
  if (raw?.custom && typeof raw.custom === "object") {
    for (const [k, v] of Object.entries(raw.custom)) {
      if (typeof k === "string" && k.trim())
        custom[k.trim().toLowerCase()] = typeof v === "string" ? v : "suspicious";
    }
  }
  return { level, allow, custom };
}

/** 拦截页：自包含 HTML，走 data: URL 载入，数据不进任何网络请求。 */
function renderWarnPage(warn) {
  const catLabel = CATEGORY_LABELS[warn.category] || "高风险站点";
  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>已拦截危险网站</title>
<style>
  :root{color-scheme:light dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
       background:#f5f6f8;color:#1b1d21}
  @media (prefers-color-scheme:dark){body{background:#15171b;color:#e8eaed}}
  .card{width:min(640px,92vw);padding:34px 30px;border-radius:16px;
        background:#fff;border:1px solid #e3e5e9;box-shadow:0 18px 48px rgba(20,22,26,.10)}
  @media (prefers-color-scheme:dark){.card{background:#1e2126;border-color:#2c3037;box-shadow:none}}
  .tag{display:inline-block;padding:4px 11px;border-radius:999px;background:#fdeaea;color:#b3261e;
       font-size:12px;font-weight:700;letter-spacing:.3px}
  @media (prefers-color-scheme:dark){.tag{background:#3a1f1f;color:#ff9b92}}
  h1{margin:14px 0 6px;font-size:23px;line-height:1.35}
  p{margin:8px 0}
  .url{margin:16px 0;padding:11px 13px;border-radius:9px;background:#f2f3f5;word-break:break-all;
       font:13px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;color:#3c4043}
  @media (prefers-color-scheme:dark){.url{background:#14161a;color:#b8bcc4}}
  .why{padding:11px 13px;border-radius:9px;border:1px solid #e3e5e9;font-size:13.5px}
  @media (prefers-color-scheme:dark){.why{border-color:#2c3037}}
  .acts{display:flex;gap:10px;margin-top:22px;flex-wrap:wrap}
  button{flex:1;min-width:140px;padding:11px 16px;border-radius:9px;border:1px solid transparent;
         font:inherit;font-weight:600;cursor:pointer}
  .back{background:#eceef1;color:#1b1d21}
  @media (prefers-color-scheme:dark){.back{background:#2a2e34;color:#e8eaed}}
  .go{background:#b3261e;color:#fff}
  .fine{margin-top:16px;font-size:12px;color:#6b7078}
  @media (prefers-color-scheme:dark){.fine{color:#9096a0}}
</style></head>
<body><div class="card">
  <span class="tag">${esc(catLabel)}</span>
  <h1>已拦截此网站</h1>
  <p>本地信誉引擎（离线判定，未联网查询）判定该站点存在风险，已阻止加载。</p>
  <div class="url">${esc(warn.target)}</div>
  <div class="why"><b>判定依据：</b>${esc(warn.reason)}</div>
  <div class="acts">
    <button class="back" id="btnBack">返回上一页</button>
    <button class="go" id="btnGo">仍要访问（本次）</button>
  </div>
  <p class="fine">选择「仍要访问」只会对 ${esc(warn.host)} 本次会话生效，不会永久放行。
  若你确认这是误报，可在「设置 → 安全」里把该域名加入放行名单。</p>
</div>
<script>
(function(){
  var W = ${JSON.stringify({ host: warn.host, target: warn.target }).replace(/</g, "\\u003c")};
  var back = document.getElementById('btnBack');
  var go = document.getElementById('btnGo');
  function leave(){ try { if (history.length > 1) history.back(); else location.replace('about:blank'); } catch(e){} }
  back.addEventListener('click', leave);
  go.addEventListener('click', function(){
    // 先把域名加入会话放行名单，再发起导航，避免被引擎二次拦截
    var done = function(){ try { location.replace(W.target); } catch(e){} };
    try {
      if (window.omnibox && typeof window.omnibox.reputationBypass === 'function') {
        var p = window.omnibox.reputationBypass(W.host);
        if (p && typeof p.then === 'function') { p.then(done, done); return; }
      }
    } catch(e){}
    done();
  });
})();
</script></body></html>`;
}

export function createReputationEngine({
  ses,
  dir,
  fromId,
  broadcast = () => {},
  getViews = () => [],
} = {}) {
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  const configPath = join(dir || "", CONFIG_FILE);

  let config = normalizeConfig(readConfig());
  /** 会话级放行：本次运行内有效，重启清空（用于拦截页「仍要访问」） */
  const sessionAllow = new Set();
  const stats = {
    blocked: 0,
    malware: 0,
    phishing: 0,
    scam: 0,
    suspicious: 0,
    typosquat: 0,
    homograph: 0,
    riskTld: 0,
  };

  function readConfig() {
    try {
      return existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
    } catch {
      return null;
    }
  }
  function saveConfig() {
    try {
      writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
      return true;
    } catch (err) {
      console.warn(`[reputation] 配置写入失败：${err?.message ?? err}`);
      return false;
    }
  }

  // ---- 内置哈希名单 ----
  let listMeta = { version: "none", count: 0 };
  const hashSet = new Set();
  const hashCategory = new Map();
  try {
    const raw = JSON.parse(readFileSync(BUNDLED_LIST, "utf8"));
    listMeta = { version: raw?.version || "none", count: 0 };
    for (const e of raw?.entries || []) {
      if (e && typeof e.h === "string" && e.h) {
        hashSet.add(e.h);
        hashCategory.set(e.h, e.cat || "suspicious");
        listMeta.count += 1;
      }
    }
  } catch (err) {
    console.warn(`[reputation] 内置名单载入失败（启发式仍可用）：${err?.message ?? err}`);
  }

  function bump(key) {
    if (key in stats) stats[key] += 1;
  }

  // ---- 用户自维护名单索引（同样以哈希参与判定，明文只留在 userData 配置里） ----
  const customHashCategory = new Map();
  function rebuildCustomIndex() {
    customHashCategory.clear();
    for (const [host, cat] of Object.entries(config.custom || {})) {
      customHashCategory.set(hashHost(host), cat || "suspicious");
    }
  }
  rebuildCustomIndex();

  /** 主机是否被放行（会话级或持久级；持久级支持子域后缀匹配） */
  function isAllowed(host) {
    if (!host) return false;
    if (sessionAllow.has(host)) return true;
    return config.allow.some((h) => h === host || host.endsWith("." + h));
  }

  /** 核心判定：返回 null（放行）或风险描述 */
  function decide(host) {
    const h = host.toLowerCase();
    // 1) 内置名单命中（高置信）
    const hash = hashHost(h);
    const builtinCat = hashSet.has(hash) ? hashCategory.get(hash) : null;
    const customCat = customHashCategory.get(hash) || null;
    const cat = builtinCat || customCat;
    if (cat) {
      return {
        kind: builtinCat ? "list" : "custom",
        category: cat,
        reason: builtinCat
          ? `命中本地信誉名单 v${listMeta.version}（${CATEGORY_LABELS[cat] || cat}）`
          : `命中自维护信誉名单（${CATEGORY_LABELS[cat] || cat}）`,
      };
    }
    // 2) 启发式：仅 strict 档启用（standard 档只做名单拦截，避免误伤）
    if (config.level === "strict") {
      const s = scoreHost(h);
      const ts = s.typosquat;
      const strongTypo = ts && ts.dist <= 1;
      const riskCombo = s.riskTld && ts && ts.dist <= 2;
      if (strongTypo) {
        return {
          kind: "heuristic",
          category: "suspicious",
          reason: `疑似仿冒品牌「${ts.brand}」（${ts.label}，编辑距离 ${ts.dist}）`,
          detail: { typosquat: ts, homograph: s.homograph, riskTld: s.riskTld },
        };
      }
      if (s.homograph) {
        return {
          kind: "heuristic",
          category: "suspicious",
          reason: "含同形异义字符（IDN 仿冒风险）",
          detail: { typosquat: ts, homograph: true, riskTld: s.riskTld },
        };
      }
      if (riskCombo) {
        return {
          kind: "heuristic",
          category: "suspicious",
          reason: `高风险域名后缀 .${s.suffix} + 疑似仿冒「${ts.brand}」`,
          detail: { typosquat: ts, homograph: false, riskTld: true },
        };
      }
    }
    return null;
  }

  /** 只对 http(s) 做信誉判定；file/about/data/blob/devtools 等一律放行。 */
  function httpHost(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.hostname.toLowerCase();
    } catch {
      return "";
    }
  }

  /**
   * 供 main.mjs 在既有 onBeforeRequest listener 内调用。
   *   null            → 放行
   *   { cancel:true } → 子资源命中，静默拦截
   *   { warn:{...} }  → 主文档命中，展示拦截页
   */
  function beforeRequest(details) {
    if (!details || typeof details.url !== "string") return null;
    // 主进程自身请求（ses.fetch / net.fetch）不参与信誉判定
    const wid = details.webContentsId;
    if (wid === undefined || wid === null || wid === 0) return null;
    if (config.level === "off") return null;
    const host = httpHost(details.url);
    if (!host) return null;
    if (isAllowed(host)) return null;
    const d = decide(host);
    if (!d) return null;

    bump("blocked");
    bump(d.category);
    if (d.kind === "heuristic") {
      if (d.detail?.typosquat) bump("typosquat");
      if (d.detail?.homograph) bump("homograph");
      if (d.detail?.riskTld) bump("riskTld");
    }

    const mainFrame = details.resourceType === "mainFrame";
    if (mainFrame) {
      return {
        warn: {
          host,
          target: details.url,
          category: d.category,
          reason: d.reason,
          kind: d.kind,
        },
      };
    }
    return { cancel: true };
  }

  /** 探针：只判定不拦截，也不计入统计（供设置面板与自检使用）。 */
  function check(url) {
    const host = httpHost(String(url || ""));
    if (!host) return { blocked: false, reason: "非 http(s) 地址，不参与信誉判定" };
    if (isAllowed(host)) return { blocked: false, allowed: true, host };
    const d = decide(host);
    if (!d) return { blocked: false, host };
    return { blocked: true, host, category: d.category, reason: d.reason, kind: d.kind };
  }

  function getState() {
    return {
      level: config.level,
      levels: LEVELS.map((key) => ({ key, label: LEVEL_LABELS[key] })),
      listVersion: listMeta.version,
      listCount: listMeta.count,
      stats: { ...stats },
      total: stats.blocked,
      allow: [...config.allow],
      allowCount: config.allow.length,
      custom: Object.entries(config.custom || {}).map(([host, cat]) => ({ host, cat })),
      customCount: Object.keys(config.custom || {}).length,
      sessionAllowCount: sessionAllow.size,
      categoryLabels: { ...CATEGORY_LABELS },
    };
  }

  function setLevel(level) {
    if (!LEVELS.includes(level)) return getState();
    config = { ...config, level };
    saveConfig();
    broadcast(getState());
    return getState();
  }

  /** 持久放行（误报反馈）：对该域名及子域永久放行 */
  function allowHost(host) {
    const h = String(host || "")
      .trim()
      .toLowerCase();
    if (!h) return getState();
    if (!config.allow.includes(h)) {
      config = { ...config, allow: [...config.allow, h] };
      saveConfig();
    }
    broadcast(getState());
    return getState();
  }

  function removeAllow(host) {
    const h = String(host || "")
      .trim()
      .toLowerCase();
    config = { ...config, allow: config.allow.filter((x) => x !== h) };
    saveConfig();
    broadcast(getState());
    return getState();
  }

  /** 会话级放行：拦截页「仍要访问（本次）」走这里，重启即失效 */
  function bypassHost(host) {
    const h = String(host || "")
      .trim()
      .toLowerCase();
    if (!h) return { ok: false };
    sessionAllow.add(h);
    return { ok: true, host: h, scope: "session" };
  }

  /**
   * 批量导入自维护名单：每行一个域名，可用空格 / 逗号 / 制表符附加类别。
   * 例：`bad-site.example phishing`；不带类别时归为 suspicious。
   */
  function importCustom(text) {
    const added = [];
    const skipped = [];
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const parts = line.split(/[\s,;\t]+/).filter(Boolean);
      if (!parts.length) continue;
      const host = String(parts[0])
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "");
      if (!host || !host.includes(".")) {
        skipped.push(line);
        continue;
      }
      const cat = CATEGORY_LABELS[parts[1]] ? parts[1] : "suspicious";
      const custom = { ...config.custom, [host]: cat };
      config = { ...config, custom };
      added.push(host);
    }
    rebuildCustomIndex();
    saveConfig();
    broadcast(getState());
    return { added: added.length, skipped: skipped.length, state: getState() };
  }

  function addCustom(host, category) {
    const h = String(host || "")
      .trim()
      .toLowerCase();
    if (!h || !h.includes(".")) return getState();
    const cat = CATEGORY_LABELS[category] ? category : "suspicious";
    config = { ...config, custom: { ...config.custom, [h]: cat } };
    rebuildCustomIndex();
    saveConfig();
    broadcast(getState());
    return getState();
  }

  function removeCustom(host) {
    const h = String(host || "")
      .trim()
      .toLowerCase();
    const custom = { ...config.custom };
    delete custom[h];
    config = { ...config, custom };
    rebuildCustomIndex();
    saveConfig();
    broadcast(getState());
    return getState();
  }

  /** 恢复默认：清空放行名单，防护等级回到 standard */
  function reset() {
    config = normalizeConfig(null);
    sessionAllow.clear();
    stats.blocked = 0;
    stats.malware = 0;
    stats.phishing = 0;
    stats.scam = 0;
    stats.suspicious = 0;
    stats.typosquat = 0;
    stats.homograph = 0;
    stats.riskTld = 0;
    saveConfig();
    broadcast(getState());
    return getState();
  }

  /** 拦截页 data: URL（main.mjs 用 loadURL 载入该页） */
  function buildWarnUrl(warn) {
    return "data:text/html;charset=utf-8," + encodeURIComponent(renderWarnPage(warn));
  }

  saveConfig();

  return {
    beforeRequest,
    check,
    getState,
    setLevel,
    allowHost,
    removeAllow,
    bypassHost,
    importCustom,
    addCustom,
    removeCustom,
    reset,
    buildWarnUrl,
    /** 供 main.mjs 判断是否需要展示拦截页 */
    isEnabled: () => config.level !== "off",
    ready: Promise.resolve(),
  };
}
