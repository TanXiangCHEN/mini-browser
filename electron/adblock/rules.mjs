/**
 * 去广告规则解析与编译（纯 ESM、零依赖，可脱离 Electron 直接单测）。
 *
 * 支持 ABP 过滤规则语法的安全子集：
 *   ||example.com^              域名/路径拦截（^ 作分隔符）
 *   ||example.com/ads/*         路径通配
 *   @@||example.com^            URL 例外（优先级最高，用于白名单）
 *   ##.ad-banner                全局 DOM 隐藏
 *   example.com##.ad-banner     按域名 DOM 隐藏
 *   example.com#@#.ad-banner    DOM 例外
 *   ! 注释 / 空行              忽略
 *
 * 刻意不支持：脚本注入规则、$option 复杂修饰、正则规则、响应体改写。
 * 这样规则源永远只能产生「丢弃请求」和「隐藏节点」两种动作，风险可控。
 */

const RE_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function escapeRe(s) {
  return String(s).replace(RE_SPECIAL, "\\$&");
}

/** 把规则文本转成正则片段：* 通配，^ 为 ABP 分隔符 */
function globToRe(s) {
  let out = "";
  for (const ch of String(s)) {
    if (ch === "*") out += ".*";
    else if (ch === "^") out += "(?:[\\/?#&:]|$)";
    else out += escapeRe(ch);
  }
  return out;
}

/** 编译 URL 规则。|| 表示「域名起始」，可带子域；其余按 URL 前缀匹配 */
function compileUrl(raw) {
  const s = String(raw).trim();
  if (/^https?:\/\//i.test(s)) return new RegExp("^" + globToRe(s), "i");

  const anchored = s.startsWith("||");
  // ABP 的 ^ 表示「任意分隔符」。本实现统一由「可选端口 + 域名边界后缀」表达，
  // 直接去掉即可，否则 ^ 与后缀会各消耗一次分隔符，导致整个规则永远不匹配。
  const body = (anchored ? s.slice(2) : s).replace(/\^/g, "");
  const slash = body.indexOf("/");
  const hostPart = slash === -1 ? body : body.slice(0, slash);
  const pathPart = slash === -1 ? "" : body.slice(slash);

  // 允许显式端口（本地调试 / 内网站点常见，如 127.0.0.1:4321）
  const port = "(?::\\d+)?";
  const prefix = anchored
    ? "^https?:\\/\\/(?:[^\\/?#]+\\.)?" + globToRe(hostPart) + port
    : "^https?:\\/\\/[^\\/?#]*" + globToRe(hostPart) + port;
  const suffix = pathPart ? globToRe(pathPart) : "(?:[\\/?#]|$)";
  return new RegExp(prefix + suffix, "i");
}

/** CSS 选择器白名单校验：拒绝任何可能逃出规则块或加载外部资源的内容 */
function safeSelector(sel) {
  const s = String(sel ?? "").trim();
  if (!s || s.length > 240) return null;
  if (/[{<>@\\]/.test(s) || /url\s*\(/i.test(s) || /expression\s*\(/i.test(s)) return null;
  return s;
}

function push(map, key, value) {
  const list = map.get(key) || [];
  if (!list.includes(value)) list.push(value);
  map.set(key, list);
}

/**
 * 解析规则文本为编译产物。
 * 返回的 compiled 是普通对象（含 RegExp），供 matchUrl / cssForHost 复用。
 */
export function parseRules(text) {
  const urlRules = [];
  const urlExceptions = [];
  const cssGlobal = [];
  const cssByHost = new Map();
  const domExceptions = new Map();
  let skipped = 0;

  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("!") || line.startsWith("[")) continue;
    try {
      // 例外规则优先处理，避免被当成普通规则
      if (line.startsWith("@@")) {
        const raw = line.slice(2).trim();
        if (raw.startsWith("||") || /^https?:\/\//i.test(raw)) {
          urlExceptions.push({ raw: line, regex: compileUrl(raw) });
        } else {
          skipped += 1;
        }
        continue;
      }

      const excIdx = line.indexOf("#@#");
      if (excIdx !== -1) {
        const hosts = excIdx === 0 ? ["*"] : line.slice(0, excIdx).split(",");
        const sel = safeSelector(line.slice(excIdx + 3));
        if (sel)
          for (const h of hosts)
            if (h.trim()) push(domExceptions, h.trim().toLowerCase(), sel);
            else skipped += 1;
        continue;
      }

      const hideIdx = line.indexOf("##");
      if (hideIdx !== -1) {
        const hosts = hideIdx === 0 ? ["*"] : line.slice(0, hideIdx).split(",");
        const sel = safeSelector(line.slice(hideIdx + 2));
        if (!sel) {
          skipped += 1;
          continue;
        }
        for (const h of hosts) {
          const key = h.trim().toLowerCase();
          if (!key) continue;
          if (key === "*") {
            if (!cssGlobal.includes(sel)) cssGlobal.push(sel);
          } else {
            push(cssByHost, key, sel);
          }
        }
        continue;
      }

      if (line.startsWith("||") || /^https?:\/\//i.test(line)) {
        urlRules.push({ raw: line, regex: compileUrl(line) });
        continue;
      }
      skipped += 1;
    } catch {
      skipped += 1;
    }
  }

  return { urlRules, urlExceptions, cssGlobal, cssByHost, domExceptions, skipped };
}

export function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function normalizeHost(host) {
  return String(host ?? "")
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
}

function hostMatches(host, pattern) {
  const h = normalizeHost(host);
  const p = normalizeHost(pattern);
  return !!p && (h === p || h.endsWith("." + p));
}

/** 收集按域名分组的选择器，支持 ~example.com  negation 语法 */
function collectForHost(host, map, includeGlobal) {
  const out = [];
  for (const [pattern, list] of map) {
    if (pattern === "*") {
      if (includeGlobal) out.push(...list);
      continue;
    }
    const neg = pattern.startsWith("~");
    const matched = hostMatches(host, neg ? pattern.slice(1) : pattern);
    if (neg ? !matched : matched) out.push(...list);
  }
  return out;
}

/** 某个 host 上实际生效的隐藏选择器（去重、扣掉例外） */
export function selectorsForHost(host, compiled) {
  const h = normalizeHost(host);
  const base = [...compiled.cssGlobal, ...collectForHost(h, compiled.cssByHost, false)];
  const except = new Set(collectForHost(h, compiled.domExceptions, true));
  const seen = new Set();
  return base.filter((s) => {
    if (except.has(s) || seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}

/** 合并成单张 stylesheet —— 关键：只注入一次，避免逐条 insertCSS 拖慢长页面 */
export function cssForHost(host, compiled) {
  return selectorsForHost(host, compiled)
    .map((s) => `${s}{display:none!important;}`)
    .join("\n");
}

/** URL 是否命中拦截；例外规则优先于拦截规则 */
export function matchUrl(url, compiled) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  for (const ex of compiled.urlExceptions) {
    if (ex.regex.test(url)) return { block: false, reason: "exception", rule: ex.raw };
  }
  for (const r of compiled.urlRules) {
    if (r.regex.test(url)) return { block: true, reason: "url", rule: r.raw };
  }
  return null;
}

export function ruleStats(compiled) {
  let cssByHost = 0;
  for (const list of compiled.cssByHost.values()) cssByHost += list.length;
  let domExceptions = 0;
  for (const list of compiled.domExceptions.values()) domExceptions += list.length;
  return {
    url: compiled.urlRules.length,
    urlExceptions: compiled.urlExceptions.length,
    cssGlobal: compiled.cssGlobal.length,
    cssByHost,
    domExceptions,
    skipped: compiled.skipped,
  };
}

/** 规则源更新前的校验：空规则 / 全不可解析 一律拒绝，保留旧版本 */
export function validateRulesText(text) {
  const compiled = parseRules(text);
  const stats = ruleStats(compiled);
  const total = stats.url + stats.cssGlobal + stats.cssByHost;
  if (total === 0) return { ok: false, error: "规则为空或全部无法解析", compiled, stats };
  return { ok: true, compiled, stats };
}
