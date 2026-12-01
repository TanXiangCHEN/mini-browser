/**
 * S0-2 学术 API 客户端：DOI content negotiation / Crossref / OpenAlex /
 * arXiv / Unpaywall。
 *
 * 红线（S0-3）：每个请求前必须经 privacy.assertOutbound 校验；
 * 关闭时抛错，一个字节都不外发。fetch 由调用方注入（主进程独立会话），
 * 绝不复用页面 session，不带 Cookie、不带令牌、只带独立 UA + mailto。
 *
 * 纯模块：fetch / fs / 时间 / 缓存目录全部注入，可被 Node 直接离线自检。
 * 磁盘缓存只在成功响应后写；离线或失败时返回缓存并标 stale，不硬造数据。
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { SCHOLAR_HOSTS, PAYLOAD_KINDS } from "./privacy.mjs";

export const FETCHER_KINDS = Object.freeze({
  DOI: "doi",
  CROSSREF: "crossref",
  OPENALEX: "openalex",
  ARXIV: "arxiv",
  UNPAYWALL: "unpaywall",
});

export const DEFAULT_TIMEOUT_MS = 8000;
export const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAILTO = "mini-browser-local@example.invalid";
export const DEFAULT_USER_AGENT =
  "MiniBrowser-Scholar/0.1 (local-first academic metadata; mailto:" + DEFAULT_MAILTO + ")";

const DEFAULT_FS = { existsSync, readFileSync, writeFileSync, mkdirSync };

function cacheKey(kind, identifier) {
  return createHash("sha256").update(`${kind}:${identifier}`).digest("hex").slice(0, 32);
}

/** 分页参数收敛：只接受有限整数，越界夹到安全区间，缺省回退。 */
function pageCount(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * @param {object} deps
 * @param {Function} deps.fetch fetch 实现（注入；不传则任何调用都拒绝）
 * @param {object} deps.privacy 隐私门（assertOutbound）
 * @param {string} deps.cacheDir 缓存目录（userData/scholar/cache）
 * @param {string} [deps.mailto] polite pool 邮箱，必带
 * @param {object} [deps.fs]
 * @param {Function} [deps.now]
 */
export function createFetchers({
  fetch: fetchImpl = null,
  privacy,
  cacheDir,
  mailto = DEFAULT_MAILTO,
  userAgent = DEFAULT_USER_AGENT,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  fs = DEFAULT_FS,
  now = () => Date.now(),
} = {}) {
  if (!privacy || typeof privacy.assertOutbound !== "function")
    throw new Error("fetchers 需要 privacy.assertOutbound");
  if (!cacheDir) throw new Error("fetchers 需要 cacheDir");

  function headers() {
    return {
      Accept: "application/json",
      // 独立 UA + mailto：Crossref / OpenAlex / Unpaywall polite pool 要求可联系邮箱。
      "User-Agent": userAgent.includes("mailto:") ? userAgent : `${userAgent} (mailto:${mailto})`,
    };
  }

  function readCache(kind, identifier) {
    try {
      const file = join(cacheDir, cacheKey(kind, identifier) + ".json");
      if (!fs.existsSync(file)) return null;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object" || !("data" in raw)) return null;
      return raw;
    } catch {
      return null;
    }
  }

  function writeCache(kind, identifier, data) {
    try {
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
      const file = join(cacheDir, cacheKey(kind, identifier) + ".json");
      fs.writeFileSync(file, JSON.stringify({ at: now(), data }, null, 2) + "\n", "utf8");
    } catch {
      /* 缓存失败不影响本次返回 */
    }
  }

  /** 统一请求入口：隐私门 → fetch（超时）→ JSON → 写缓存。 */
  async function request({ kind, host, url, identifier, payload, asText = false }) {
    privacy.assertOutbound({ host, payload });
    if (typeof fetchImpl !== "function") throw new Error("fetchers 未注入 fetch");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: headers(),
        signal: controller.signal,
        credentials: "omit", // 绝不携带 Cookie
        redirect: "error", // 不跟随跳转，避免绕过域名白名单
      });
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? "unknown"}`);
      const data = asText ? await res.text() : await res.json();
      writeCache(kind, identifier, data);
      return { ok: true, kind, source: host, data, cached: false, stale: false, at: now() };
    } catch (e) {
      const hit = readCache(kind, identifier);
      if (hit) {
        return {
          ok: true,
          kind,
          source: host,
          data: hit.data,
          cached: true,
          stale: now() - Number(hit.at || 0) > cacheTtlMs,
          at: Number(hit.at) || 0,
          error: String(e?.message || e).slice(0, 160),
        };
      }
      return { ok: false, kind, source: host, error: String(e?.message || e).slice(0, 160) };
    } finally {
      clearTimeout(timer);
    }
  }

  function byDoi(doi) {
    const id = String(doi || "").trim();
    return request({
      kind: FETCHER_KINDS.DOI,
      host: SCHOLAR_HOSTS.CROSSREF,
      url: `https://${SCHOLAR_HOSTS.CROSSREF}/works/${encodeURIComponent(id)}`,
      identifier: id,
      payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: id },
    });
  }

  function byCrossref(doi) {
    const id = String(doi || "").trim();
    return request({
      kind: FETCHER_KINDS.CROSSREF,
      host: SCHOLAR_HOSTS.CROSSREF,
      url: `https://${SCHOLAR_HOSTS.CROSSREF}/works/${encodeURIComponent(id)}`,
      identifier: id,
      payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: id },
    });
  }

  function byOpenAlex(query, { perPage = 5 } = {}) {
    const q = String(query || "").trim();
    const n = pageCount(perPage, 1, 30, 5);
    return request({
      kind: FETCHER_KINDS.OPENALEX,
      host: SCHOLAR_HOSTS.OPENALEX,
      url: `https://${SCHOLAR_HOSTS.OPENALEX}/works?search=${encodeURIComponent(q)}&per-page=${n}&mailto=${encodeURIComponent(mailto)}`,
      // 缓存键带上页大小，避免小页缓存把「加载更多」挡在旧数据上
      identifier: `openalex:${q}:${n}`,
      payload: { kind: PAYLOAD_KINDS.QUERY, value: q },
    });
  }

  function byArxiv(arxivId) {
    const id = String(arxivId || "").trim();
    return request({
      kind: FETCHER_KINDS.ARXIV,
      host: SCHOLAR_HOSTS.ARXIV,
      url: `https://${SCHOLAR_HOSTS.ARXIV}/api/query?id_list=${encodeURIComponent(id)}`,
      identifier: id,
      payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: id },
    });
  }

  function byUnpaywall(doi) {
    const id = String(doi || "").trim();
    return request({
      kind: FETCHER_KINDS.UNPAYWALL,
      host: SCHOLAR_HOSTS.UNPAYWALL,
      url: `https://${SCHOLAR_HOSTS.UNPAYWALL}/v2/${encodeURIComponent(id)}?email=${encodeURIComponent(mailto)}`,
      identifier: id,
      payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: id },
    });
  }

  function byPmid(pmid) {
    const id = String(pmid || "")
      .replace(/^PMID:/i, "")
      .trim();
    return request({
      kind: FETCHER_KINDS.DOI, // 复用 DOI 缓存域，source 仍是 PubMed
      host: SCHOLAR_HOSTS.PUBMED,
      url: `https://${SCHOLAR_HOSTS.PUBMED}/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(id)}&retmode=json`,
      identifier: `pmid:${id}`,
      payload: { kind: PAYLOAD_KINDS.IDENTIFIER, value: id },
    });
  }

  /** S2-2：arXiv 全文检索（search_query，而非 id_list）。Atom XML 按文本取回。 */
  function searchArxiv(query, { maxResults = 5 } = {}) {
    const q = String(query || "").trim();
    const n = pageCount(maxResults, 1, 30, 5);
    return request({
      kind: FETCHER_KINDS.ARXIV,
      host: SCHOLAR_HOSTS.ARXIV,
      url: `https://${SCHOLAR_HOSTS.ARXIV}/api/query?search_query=all:${encodeURIComponent(q)}&start=0&max_results=${n}&sortBy=relevance`,
      identifier: `arxiv-search:${q}:${n}`,
      payload: { kind: PAYLOAD_KINDS.QUERY, value: q },
      asText: true,
    });
  }

  /** S2-2：PubMed esearch（查询词 → PMID 列表），详情由调用方用 byPmid 补齐。 */
  function searchPubMed(query, { retmax = 3 } = {}) {
    const q = String(query || "").trim();
    const n = pageCount(retmax, 1, 20, 3);
    return request({
      kind: FETCHER_KINDS.DOI, // 与 byPmid 同域缓存
      host: SCHOLAR_HOSTS.PUBMED,
      url: `https://${SCHOLAR_HOSTS.PUBMED}/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(q)}&retmode=json&retmax=${n}`,
      identifier: `pubmed-search:${q}:${n}`,
      payload: { kind: PAYLOAD_KINDS.QUERY, value: q },
    });
  }

  /**
   * C1：PubMed 摘要需 efetch（esummary 不含摘要）。
   * 一次请求取多条，避免逐条打击 NCBI 限流；载荷只有 PMID 列表，
   * 不新增域名、不外发正文。失败时由调用方留空，不阻断其余字段。
   */
  function byPmidAbstracts(pmids) {
    const ids = (Array.isArray(pmids) ? pmids : [])
      .map((x) =>
        String(x || "")
          .replace(/^PMID:/i, "")
          .trim(),
      )
      .filter((x) => /^\d+$/.test(x))
      .slice(0, 10);
    if (!ids.length) return Promise.resolve({ ok: false, error: "no-pmid" });
    return request({
      kind: FETCHER_KINDS.DOI, // 与 byPmid 同域缓存，source 仍是 PubMed
      host: SCHOLAR_HOSTS.PUBMED,
      url: `https://${SCHOLAR_HOSTS.PUBMED}/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(",")}&retmode=xml&rettype=abstract`,
      identifier: `pmid-abstracts:${ids.join(",")}`,
      // PMID 列表是学术标识符；用 query 类型承载逗号分隔列表，字符集仍受隐私门校验
      payload: { kind: PAYLOAD_KINDS.QUERY, value: "pmid:" + ids.join(",") },
      asText: true,
    });
  }

  return {
    byDoi,
    byCrossref,
    byOpenAlex,
    byArxiv,
    byUnpaywall,
    byPmid,
    byPmidAbstracts,
    searchArxiv,
    searchPubMed,
    kinds: () => Object.values(FETCHER_KINDS),
    readCache,
  };
}
