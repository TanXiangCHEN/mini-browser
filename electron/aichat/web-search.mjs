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
import http from "node:http";
import https from "node:https";
import tls from "node:tls";

export const SEARCH_ENGINES = Object.freeze({
  bing: "https://www.bing.com/search?q=",
  // 桌面版百度会 302 到验证码页；移动版公开页面可直接返回真实结果。
  baidu: "https://m.baidu.com/s?word=",
  // DDG 在本机 DNS 被污染且直连/代理均不通，第三引擎改用可达的 360 搜索。
  so360: "https://www.so.com/s?q=",
});

export const OUTBOUND_HOSTS = Object.freeze([
  "www.bing.com",
  "cn.bing.com",
  "m.baidu.com",
  "www.so.com",
]);

const QUERY_LIMIT = 120;
const RESULT_LIMIT = 8;
const FIELD_LIMIT = 240;
const HTML_LIMIT = 512 * 1024;
// 百度移动版真实结果卡片在 1 MB 之后；搜索页单独放宽，正文仍保持 512 KB。
const SEARCH_HTML_LIMIT = 4 * 1024 * 1024;
const ARTICLE_CHARS = 6000;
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

/** 常见命名实体白名单；未知实体原样保留，不猜、不引入任意字符。 */
const NAMED_ENTITIES = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  times: "×",
  divide: "÷",
  deg: "°",
  plusmn: "±",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  euro: "€",
  pound: "£",
  yen: "¥",
  sect: "§",
  para: "¶",
  dagger: "†",
  Dagger: "‡",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  ne: "≠",
  le: "≤",
  ge: "≥",
  sup2: "²",
  sup3: "³",
});

/** 数字实体 → 字符；非法码点、代理区、控制字符一律折叠为空格，防止注入不可见字符。 */
function numericEntity(name) {
  let cp;
  if (/^#\d+$/.test(name)) cp = parseInt(name.slice(2), 10);
  else if (/^#[xX][0-9a-fA-F]+$/.test(name)) cp = parseInt(name.slice(2), 16);
  else return null;
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
    return " ";
  const ch = String.fromCodePoint(cp);
  return /[\u0000-\u001f\u007f-\u009f]/.test(ch) ? " " : ch;
}

/**
 * 去标签 + 实体解码。按分号匹配，未知实体原样保留；
 * 解码后再去一次标签，避免 `&lt;script&gt;` 之类变成可见标签混进摘要。
 */
function decodeEntityText(text, keepBreaks = false) {
  const decoded = String(text || "")
    .replace(/<[^>]*>/g, " ")
    .replace(
      /&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]{1,31});/g,
      (full, name) => {
        if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name))
          return NAMED_ENTITIES[name];
        const num = numericEntity(name);
        return num === null ? full : num;
      },
    )
    .replace(/<[^>]*>/g, " ");
  // 正文抓取要保留段落换行；摘要仍压成单行。
  return keepBreaks
    ? decoded.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
    : decoded.replace(/\s+/g, " ").trim();
}

export function decodeEntities(s) {
  return decodeEntityText(s);
}

/** 从 HTML 里抽标题与正文：先去脚本/导航/页脚，优先 article/main，再解码 + 折叠空行。 */
export function extractArticleText(html) {
  const raw = String(html || "").slice(0, HTML_LIMIT);
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).slice(0, FIELD_LIMIT) : "";
  let body = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|noscript|nav|footer|header|aside|form|svg|iframe|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      " ",
    )
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|section|article|main|tr|td)\s*>/gi, "\n");
  const main = body.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/i);
  if (main && main[2].length > 200) body = main[2];
  const text = decodeEntityText(body, true).slice(0, ARTICLE_CHARS);
  return { title, text };
}

const BING_RESULT =
  /<li[^>]*class="[^"]*b_algo[^"]*"[\s\S]*?<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/g;
const SO360_RESULT =
  /<li[^>]*class="[^"]*\bres-list\b[^"]*"[\s\S]*?<h3[^>]*>[\s\S]*?<a[^>]*href="[^"]*"[^>]*data-mdurl="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<span[^>]*data-result-summary[^>]*>([\s\S]*?)<\/span>/g;

/** 通用收集器：唯一的安全出口，所有引擎都经这里过 URL 断言与字段裁剪。 */
function collectResults(raw, out, seen) {
  for (const row of raw) {
    if (out.length + seen.size > RESULT_LIMIT * 6) break;
    const safe = assertSafeResultUrl(decodeEntities(row.url || ""));
    if (!safe.ok || seen.has(safe.url)) continue;
    const title = decodeEntities(row.title || "").slice(0, FIELD_LIMIT);
    const snippet = decodeEntities(row.snippet || "").slice(0, FIELD_LIMIT);
    if (!title) continue;
    seen.add(safe.url);
    out.push({ title, url: safe.url, snippet });
  }
}

function parseBing(html) {
  const text = String(html || "");
  const raw = [];
  const re = new RegExp(BING_RESULT.source, BING_RESULT.flags);
  let m;
  while ((m = re.exec(text)) !== null) {
    raw.push({ url: m[1], title: m[2], snippet: m[3] });
    if (raw.length >= RESULT_LIMIT * 3) break;
  }
  return raw;
}

/** 百度移动版：直链在卡片 data-log.mu，标题在 h3，摘要在 s-data 内嵌 JSON。 */
function parseBaiduMobile(html) {
  const text = String(html || "");
  // 只按外层卡片切；内层的 c-result-content 不能当新卡片，否则直链与标题/摘要会被拆开。
  const marker = /<div\s+class="[^"]*\bc-result\s+result\b[^"]*"/;
  const chunks = text.split(/(?=<div\s+class="[^"]*\bc-result\s+result\b[^"]*")/);
  const raw = [];
  for (const chunk of chunks) {
    if (raw.length >= RESULT_LIMIT * 3) break;
    if (!marker.test(chunk)) continue;
    const title = (chunk.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || "";
    let url = "";
    const log = (chunk.match(/data-log=(["'])([\s\S]*?)\1/) || [])[2];
    if (log) {
      try {
        url = JSON.parse(log)?.mu || "";
      } catch {
        url = "";
      }
    }
    if (!url) url = (chunk.match(/data-url=(["'])(https?:\/\/[^"']+)\1/) || [])[2] || "";
    let snippet = "";
    const dataRe = /<!--\s*s-data:\s*(\{[\s\S]*?\})\s*-->/g;
    let dm;
    while ((dm = dataRe.exec(chunk)) !== null) {
      try {
        const lines = JSON.parse(dm[1])?.summaryData?.generalLines;
        if (!Array.isArray(lines)) continue;
        snippet = lines
          .flatMap((line) => (Array.isArray(line?.data) ? line.data : []))
          .map((part) => part?.text || "")
          .join(" ")
          .trim();
        if (snippet) break;
      } catch {
        // 内嵌数据可能是广告或旧版卡片；跳过即可，不把原始 JSON 回灌给模型。
      }
    }
    raw.push({ url, title, snippet });
  }
  return raw;
}

function parseSo360(html) {
  const text = String(html || "");
  const raw = [];
  const re = new RegExp(SO360_RESULT.source, SO360_RESULT.flags);
  let m;
  while ((m = re.exec(text)) !== null) {
    raw.push({ url: m[1], title: m[2], snippet: m[3] });
    if (raw.length >= RESULT_LIMIT * 3) break;
  }
  return raw;
}

const ENGINE_PARSERS = Object.freeze({
  bing: parseBing,
  baidu: parseBaiduMobile,
  so360: parseSo360,
});

/** 解析搜索结果页；只产出 title/url/snippet 三个字段，其余 HTML 全部丢弃。 */
export function parseSearchHtml(html, engine = "bing") {
  const parser = ENGINE_PARSERS[engine] || parseBing;
  const out = [];
  const seen = new Set();
  collectResults(parser(html), out, seen);
  return out;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ACCEPT_LANG = "zh-CN,zh;q=0.9,en;q=0.8";

/** 各引擎反爬触发点不同：百度见 Accept-Language 跳验证码，搜狗见 Accept 跳验证码。 */
function searchHeaders(url) {
  const host = new URL(url).hostname;
  if (host === "m.baidu.com") return { "User-Agent": BROWSER_UA };
  if (host === "www.so.com")
    return { "User-Agent": BROWSER_UA, "Accept-Language": ACCEPT_LANG };
  return { "User-Agent": BROWSER_UA };
}

/** 在 Electron 主进程里复用 Chromium 网络栈；纯 Node 自检时拿不到就返回 null。 */
let electronFetchPromise;
function getElectronFetch() {
  if (electronFetchPromise === undefined) {
    electronFetchPromise = import("electron")
      .then((m) => (m && typeof m.net?.fetch === "function" ? m.net.fetch : null))
      .catch(() => null);
  }
  return electronFetchPromise;
}

/** Electron 取页：每一跳都先过断言，再交给 Chromium 发起；不把重定向目标交给白名单外主机。 */
async function fetchViaElectron(rawUrl, fetcher, headers, validator, depth = 0, limit = HTML_LIMIT) {
  const checked = validator(rawUrl);
  if (!checked.ok) throw new Error("出站被拒绝：" + checked.code);
  const response = await fetcher(checked.url, {
    headers: typeof headers === "function" ? headers(checked.url) : headers,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const status = response.status || 0;
  const location = response.headers?.get?.("location");
  if (status >= 300 && status < 400 && location) {
    if (depth >= 2) throw new Error("重定向次数超限");
    return fetchViaElectron(
      new URL(location, checked.url).toString(),
      fetcher,
      headers,
      validator,
      depth + 1,
      limit,
    );
  }
  const text = await response.text();
  if (status < 200 || status >= 300) throw new Error("HTTP " + status);
  return text.slice(0, limit);
}

/** 读取系统 http(s) 代理；只支持本机/局域网常用的 http 代理，https 代理不猜。 */
function proxyForTarget(target) {
  if (target.protocol !== "https:") return null;
  const raw =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** 通过 http 代理建立 CONNECT 隧道；隧道目标已由调用方做过白名单/私网断言。 */
function connectViaProxy(target, proxy) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${target.hostname}:${target.port || 443}` };
    if (proxy.username || proxy.password) {
      const auth = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers["Proxy-Authorization"] = "Basic " + Buffer.from(auth).toString("base64");
    }
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: "CONNECT",
      path: `${target.hostname}:${target.port || 443}`,
      headers,
    });
    req.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error("代理隧道被拒绝：" + res.statusCode));
      }
      const secure = tls.connect({ socket, servername: target.hostname });
      secure.once("secureConnect", () => resolve(secure));
      secure.once("error", reject);
    });
    req.once("error", reject);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("代理连接超时")));
    req.end();
  });
}

/** 单次取页：直连或 CONNECT 隧道二选一，统一超时/体积上限；不做重定向。 */
function requestTextOnce(rawUrl, headers, limit = HTML_LIMIT) {
  const target = new URL(rawUrl);
  const proxy = proxyForTarget(target);
  return new Promise((resolve, reject) => {
    const readResponse = (res) => {
      const text = [];
      let size = 0;
      res.setEncoding("utf8");
      res.on("data", (d) => {
        size += d.length;
        if (size <= limit) text.push(d);
      });
      res.on("end", () =>
        resolve({
          status: res.statusCode || 0,
          location: res.headers.location,
          contentType: res.headers["content-type"],
          text: text.join("").slice(0, limit),
        }),
      );
      res.on("error", reject);
    };
    const send = (mod, options, url) => {
      const req = mod.get(url, options, readResponse);
      req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("取页超时")));
      req.once("error", reject);
    };
    if (proxy) {
      connectViaProxy(target, proxy)
        .then((socket) => {
          const req = https.request(
            {
              hostname: target.hostname,
              path: target.pathname + target.search,
              method: "GET",
              headers,
              agent: false,
              createConnection: () => socket,
            },
            readResponse,
          );
          req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("取页超时")));
          req.once("error", reject);
          req.end();
        })
        .catch(reject);
    } else {
      send(target.protocol === "https:" ? https : http, { headers }, rawUrl);
    }
  });
}

/** 默认取页器：支持系统 http 代理，显式超时与体积上限；重定向也要过出站断言。 */
async function defaultFetchText(url, depth = 0) {
  const checked = assertOutbound(url);
  if (!checked.ok) throw new Error("出站被拒绝：" + checked.code);
  const electronFetch = await getElectronFetch();
  if (electronFetch) {
    try {
      return await fetchViaElectron(url, electronFetch, searchHeaders, assertOutbound, 0, SEARCH_HTML_LIMIT);
    } catch (e) {
      if (process.env.MB_WEB_DEBUG) console.error("[web-search] electron 取页退回 node：", e?.message);
      // Electron 取页失败（反爬/重定向）再退回 node 路径；两条路径都做同样的出站断言。
    }
  }
  const res = await requestTextOnce(checked.url, searchHeaders(checked.url), SEARCH_HTML_LIMIT);
  if (res.status >= 300 && res.status < 400 && res.location) {
    if (depth >= 2) throw new Error("重定向次数超限");
    return defaultFetchText(new URL(res.location, checked.url).toString(), depth + 1);
  }
  if (res.status < 200 || res.status >= 300) throw new Error("搜索引擎返回 HTTP " + res.status);
  return res.text;
}

/**
 * @param {object} deps
 * @param {string} deps.query 用户/模型的检索词
 * @param {string} [deps.engine] bing / baidu / so360
 * @param {number} [deps.limit]
 * @param {Function} [deps.fetchText] 注入取页器，便于自检
 * @param {boolean} [deps.fallback] 默认 true：主引擎 0 条/失败时按固定顺序降级到其它白名单引擎
 */
export async function webSearch({
  query,
  engine = "bing",
  limit = 5,
  fetchText = defaultFetchText,
  fallback = true,
} = {}) {
  const screened = screenSearchQuery(query);
  if (!screened.ok) return { ok: false, code: screened.code };
  const key = String(engine || "bing").toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, key))
    return { ok: false, code: "ENGINE_NOT_ALLOWED" };
  const n = Math.max(1, Math.min(Number(limit) || 5, RESULT_LIMIT));
  const attempts = [];
  // 固定降级顺序：bing 最稳在前；每个引擎最多尝试一次，最多三次，避免超时叠加。
  // 查询词只筛查一次，降级复用同一个 screened.query，绝不因为换引擎重新外发隐私串。
  const order = fallback
    ? [key, ...Object.keys(SEARCH_ENGINES).filter((k) => k !== key)]
    : [key];
  let lastError = null;
  for (const candidate of order.slice(0, 3)) {
    const url = SEARCH_ENGINES[candidate] + encodeURIComponent(screened.query);
    const outbound = assertOutbound(url);
    if (!outbound.ok) {
      attempts.push({ engine: candidate, code: outbound.code, items: 0 });
      continue;
    }
    const t0 = Date.now();
    try {
      const html = await fetchText(outbound.url);
      const items = parseSearchHtml(html, candidate).slice(0, n);
      attempts.push({
        engine: candidate,
        code: items.length ? "OK" : "EMPTY_RESULTS",
        items: items.length,
        ms: Date.now() - t0,
      });
      if (items.length) {
        // 引用号按最终返回的排序生成，模型可在答案里用 [n] 指向来源。
        const numbered = items.map((item, i) => ({ ...item, ref: i + 1 }));
        return {
          ok: true,
          query: screened.query,
          engine: candidate,
          items: numbered,
          total: numbered.length,
          attempts,
        };
      }
      lastError = "该引擎未解析出结果";
    } catch (e) {
      attempts.push({
        engine: candidate,
        code: "FETCH_FAILED",
        items: 0,
        ms: Date.now() - t0,
      });
      lastError = String(e?.message || e).slice(0, 160);
    }
  }
  return { ok: false, code: "FETCH_FAILED", error: lastError || "所有引擎均失败", attempts };
}

/** 正文取页器：只对公网 http(s) 发文，重定向逐级复检，体积/超时与搜索一致。 */
async function defaultFetchAnyText(rawUrl, depth = 0) {
  const checked = assertSafeResultUrl(rawUrl);
  if (!checked.ok) throw new Error("正文抓取被拒绝：" + checked.code);
  const articleHeaders = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,text/plain,application/xhtml+xml",
  };
  const electronFetch = await getElectronFetch();
  if (electronFetch) {
    try {
      return await fetchViaElectron(rawUrl, electronFetch, articleHeaders, assertSafeResultUrl);
    } catch {
      // 同上：Chromium 路径失败退回 node，安全断言不减。
    }
  }
  const res = await requestTextOnce(checked.url, articleHeaders);
  if (res.status >= 300 && res.status < 400 && res.location) {
    if (depth >= 2) throw new Error("正文重定向次数超限");
    return defaultFetchAnyText(new URL(res.location, checked.url).toString(), depth + 1);
  }
  if (res.status < 200 || res.status >= 300) throw new Error("目标页返回 HTTP " + res.status);
  const type = String(res.contentType || "").toLowerCase();
  if (type && !/^(text\/html|text\/plain|application\/xhtml\+xml)/.test(type))
    throw new Error("UNSUPPORTED_TYPE");
  return res.text;
}

/**
 * S12b 正文抓取：显式传入 URL，只抓公网页面，产出限长纯文本。
 * 不自动遍历搜索结果——由模型按需挑一两条，避免一次外发 N 个请求。
 */
export async function webFetch({ url, maxChars, fetchText = defaultFetchAnyText } = {}) {
  const checked = assertSafeResultUrl(url);
  if (!checked.ok) return { ok: false, code: checked.code };
  const limit = Math.max(1, Math.min(Number(maxChars) || ARTICLE_CHARS, ARTICLE_CHARS));
  try {
    const html = await fetchText(checked.url);
    const { title, text } = extractArticleText(html);
    if (!text) return { ok: false, code: "EMPTY_TEXT" };
    return {
      ok: true,
      url: checked.url,
      title,
      chars: Math.min(text.length, limit),
      text: text.slice(0, limit),
      truncated: text.length > limit,
    };
  } catch (e) {
    return { ok: false, code: "FETCH_FAILED", error: String(e?.message || e).slice(0, 160) };
  }
}
