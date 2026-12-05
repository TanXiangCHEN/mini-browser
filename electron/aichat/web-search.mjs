/**
 * S3b · 白名单联网检索（只读工具）
 *
 * 安全不变量（不可放宽）：
 *   1. 只允许固定白名单搜索引擎的 https 请求；任意 URL、私网、回环、非标端口、URL 内凭据一律拒绝。
 *   2. 查询词先过隐私筛查：令牌样式、长数字串（身份证/银行卡样式）等不外发。
 *   3. 结果字段白名单：只回灌 title / url / snippet，长度受限；结果链接再过一次私网/协议检查。
 *   4. 不写本机文件、不触碰浏览器导航、不经确认闸（纯只读）。
 *
 * 纯模块：网络由 fetchText 注入，可被 Node 直接自检，不依赖真实外网。
 */
import https from "node:https";

export const SEARCH_ENGINES = Object.freeze({
  bing: "https://www.bing.com/search?q=",
  baidu: "https://www.baidu.com/s?wd=",
  duckduckgo: "https://html.duckduckgo.com/html/?q=",
});

export const OUTBOUND_HOSTS = Object.freeze([
  "www.bing.com",
  "cn.bing.com",
  "www.baidu.com",
  "html.duckduckgo.com",
  "duckduckgo.com",
]);

const QUERY_LIMIT = 120;
const RESULT_LIMIT = 8;
const FIELD_LIMIT = 240;
const HTML_LIMIT = 512 * 1024;
const TIMEOUT_MS = 8000;

const SENSITIVE_PARAM =
  /(?:^|[?&])(?:token|api[_-]?key|key|secret|password|passwd|pwd|cookie|authorization|auth|session|credential)=/i;
const CREDENTIAL_TEXT =
  /(?:token|secret|password|passwd|cookie|authorization|api[_-]?key)\s*[:=]\s*\S+/i;
const HIGH_ENTROPY = /\b(?:\d{15,19}|[A-Za-z0-9_\-]{32,})\b/;
const PRIVATE_HOST =
  /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.|100\.(?:6[4-9]|[7-9]\d|1\d\d|12[0-7])\.|localhost$|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i;

/** 出站断言：引擎 URL 必须命中白名单 host + https + 443 + 无凭据 + 无敏感参数。 */
export function assertOutbound(rawUrl, { hosts = OUTBOUND_HOSTS } = {}) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    return { ok: false, code: "BAD_URL" };
  }
  if (u.protocol !== "https:") return { ok: false, code: "INSECURE_SCHEME" };
  if (!hosts.includes(u.hostname.toLowerCase())) return { ok: false, code: "HOST_NOT_ALLOWED" };
  if (u.username || u.password) return { ok: false, code: "CREDENTIALS_IN_URL" };
  if (u.port && u.port !== "443") return { ok: false, code: "NONSTANDARD_PORT" };
  if (SENSITIVE_PARAM.test(u.search)) return { ok: false, code: "SENSITIVE_QUERY" };
  return { ok: true, url: u.toString() };
}

/** 结果链接：允许任意公网 http(s)，但禁私网/回环/凭据/文件协议/非标端口。 */
export function assertSafeResultUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    return { ok: false, code: "BAD_URL" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, code: "BAD_SCHEME" };
  if (u.username || u.password) return { ok: false, code: "CREDENTIALS_IN_URL" };
  if (PRIVATE_HOST.test(u.hostname)) return { ok: false, code: "PRIVATE_TARGET" };
  if (u.port && u.port !== "80" && u.port !== "443")
    return { ok: false, code: "NONSTANDARD_PORT" };
  return { ok: true, url: u.toString().slice(0, 400) };
}

/** 查询词隐私筛查：命中即整条拒绝，不裁剪后偷偷外发。 */
export function screenSearchQuery(raw) {
  const q = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, QUERY_LIMIT);
  if (!q) return { ok: false, code: "EMPTY_QUERY" };
  if (CREDENTIAL_TEXT.test(q) || HIGH_ENTROPY.test(q))
    return { ok: false, code: "PRIVACY_REJECTED" };
  return { ok: true, query: q };
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const PATTERNS = {
  bing:
    /<li[^>]*class="[^"]*b_algo[^"]*"[\s\S]*?<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/g,
  baidu:
    /<div[^>]*class="[^"]*result[^"]*"[\s\S]*?<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*(?:content|abstract|c-abstract)[^"]*"[^>]*>)([\s\S]*?)<\/(?:span|div)>/g,
  duckduckgo:
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g,
};

/** 解析搜索结果页；只产出 title/url/snippet 三个字段，其余 HTML 全部丢弃。 */
export function parseSearchHtml(html, engine = "bing") {
  const re = PATTERNS[engine] || PATTERNS.bing;
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(String(html || ""))) !== null && out.length < RESULT_LIMIT * 3) {
    const safe = assertSafeResultUrl(decodeEntities(m[1]));
    if (!safe.ok) continue;
    if (seen.has(safe.url)) continue;
    seen.add(safe.url);
    const title = decodeEntities(m[2]).slice(0, FIELD_LIMIT);
    const snippet = decodeEntities(m[3]).slice(0, FIELD_LIMIT);
    if (!title) continue;
    out.push({ title, url: safe.url, snippet });
  }
  return out;
}

/** 默认取页器：只走 node:https 直连，显式超时与体积上限；重定向也要过出站断言。 */
function defaultFetchText(url, depth = 0) {
  const checked = assertOutbound(url);
  if (!checked.ok) return Promise.reject(new Error("出站被拒绝：" + checked.code));
  return new Promise((resolve, reject) => {
    const req = https.get(
      checked.url,
      {
        headers: {
          "User-Agent": "MiniBrowser-WebSearch/1.0",
          Accept: "text/html,application/xhtml+xml",
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (depth >= 2) return reject(new Error("重定向次数超限"));
          return resolve(defaultFetchText(new URL(res.headers.location, checked.url).toString(), depth + 1));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error("搜索引擎返回 HTTP " + res.statusCode));
        }
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          if (text.length < HTML_LIMIT) text += d;
        });
        res.on("end", () => resolve(text));
      },
    );
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("检索超时")));
    req.on("error", reject);
  });
}

/**
 * @param {object} deps
 * @param {string} deps.query 用户/模型的检索词
 * @param {string} [deps.engine] bing / baidu / duckduckgo
 * @param {number} [deps.limit]
 * @param {Function} [deps.fetchText] 注入取页器，便于自检
 */
export async function webSearch({ query, engine = "bing", limit = 5, fetchText = defaultFetchText } = {}) {
  const screened = screenSearchQuery(query);
  if (!screened.ok) return { ok: false, code: screened.code };
  const key = String(engine || "bing").toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, key))
    return { ok: false, code: "ENGINE_NOT_ALLOWED" };
  const url = SEARCH_ENGINES[key] + encodeURIComponent(screened.query);
  const outbound = assertOutbound(url);
  if (!outbound.ok) return { ok: false, code: outbound.code };
  const n = Math.max(1, Math.min(Number(limit) || 5, RESULT_LIMIT));
  try {
    const html = await fetchText(outbound.url);
    const items = parseSearchHtml(html, key).slice(0, n);
    return { ok: true, query: screened.query, engine: key, items, total: items.length };
  } catch (e) {
    return { ok: false, code: "FETCH_FAILED", error: String(e?.message || e).slice(0, 160) };
  }
}
