/**
 * S1-3 论文卡片归一化：标识符 → fetchers → 统一卡片。
 *
 * 字段：标题 / 作者 / 年份 / venue / 引用数 / OA 链接。
 * 三态：缓存命中（cached=true）、穿透成功（fresh）、离线失败（ok=false），
 * 离线不硬造字段——取不到就明确返回失败，缺字段留空并标 source。
 *
 * 纯模块：fetchers 注入、不 import electron、零网络自主权。
 */

import { detectIdentifiers, IDENTIFIER_KINDS, identifierUrl } from "./meta.mjs";
import { FETCHER_KINDS } from "./fetchers.mjs";

function text(value, fallback = "") {
  if (Array.isArray(value)) return text(value[0], fallback); // Crossref title 是数组
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return fallback;
}

function pickTitle(raw) {
  return text(raw?.title || raw?.display_name || raw?.name);
}

function pickAuthors(raw) {
  const authors = raw?.authors || raw?.authorships || raw?.author;
  if (!Array.isArray(authors)) return [];
  return authors
    .map((a) => text(a?.name || a?.author?.display_name || a?.display_name || a))
    .filter(Boolean)
    .slice(0, 30);
}

function pickYear(raw) {
  const v =
    raw?.published?.year ??
    raw?.issued?.["date-parts"]?.[0]?.[0] ??
    raw?.publication_year ??
    raw?.year ??
    raw?.created?.slice?.(0, 4);
  const n = Number(v);
  return Number.isFinite(n) && n > 1500 && n < 2200 ? n : null;
}

function pickVenue(raw) {
  return text(
    raw?.["container-title"]?.[0] ||
      raw?.container_title ||
      raw?.host_venue?.display_name ||
      raw?.primary_location?.source?.display_name ||
      raw?.journal,
  );
}

function pickCitations(raw) {
  const v = raw?.["is-referenced-by-count"] ?? raw?.cited_by_count ?? raw?.citationCount;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function pickOaUrl(raw) {
  const candidates = [
    raw?.oa_url,
    raw?.best_oa_location?.url_for_pdf,
    raw?.best_oa_location?.url,
    raw?.open_access?.oa_url,
    raw?.primary_location?.landing_page_url,
  ];
  return candidates.map((u) => text(u)).find((u) => /^https?:\/\//i.test(u)) || "";
}

function normalize(kind, value, result) {
  const raw = result?.data;
  return {
    ok: true,
    identifier: { kind, value },
    title: pickTitle(raw),
    authors: pickAuthors(raw),
    year: pickYear(raw),
    venue: pickVenue(raw),
    citations: pickCitations(raw),
    oaUrl: pickOaUrl(raw),
    source: result?.source || "",
    url: identifierUrl({ kind, value }),
    cached: Boolean(result?.cached),
    stale: Boolean(result?.stale),
    fetchedAt: result?.at || 0,
  };
}

function failed(kind, value, error) {
  return {
    ok: false,
    identifier: { kind, value },
    title: "",
    authors: [],
    year: null,
    venue: "",
    citations: null,
    oaUrl: "",
    source: "",
    url: identifierUrl({ kind, value }),
    cached: false,
    stale: false,
    fetchedAt: 0,
    error: String(error?.message || error).slice(0, 200),
  };
}

/**
 * @param {object} deps
 * @param {object} deps.fetchers createFetchers 实例
 */
export function createPaperCard({ fetchers } = {}) {
  if (!fetchers) throw new Error("paperCard 需要 fetchers");

  async function fromIdentifier(input) {
    let kind = IDENTIFIER_KINDS.DOI;
    let value = String(input || "").trim();
    if (/^arxiv:/i.test(value)) {
      kind = IDENTIFIER_KINDS.ARXIV;
      value = value.replace(/^arxiv:/i, "");
    } else if (/^pmid:/i.test(value)) {
      kind = IDENTIFIER_KINDS.PMID;
      value = value.replace(/^pmid:/i, "");
    } else if (/^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(value)) {
      kind = IDENTIFIER_KINDS.ARXIV;
    } else if (/^\d{1,9}$/.test(value)) {
      kind = IDENTIFIER_KINDS.PMID;
    }
    try {
      let result;
      if (kind === IDENTIFIER_KINDS.ARXIV) result = await fetchers.byArxiv(value);
      else if (kind === IDENTIFIER_KINDS.PMID) result = await fetchers.byPmid(value);
      else result = await fetchers.byCrossref(value);
      if (!result?.ok) return failed(kind, value, new Error(result?.error || "fetch failed"));
      return normalize(kind, value, result);
    } catch (e) {
      return failed(kind, value, e);
    }
  }

  /** 从任意文本中识别首个标识符并出卡；无命中返回 null（不硬造）。 */
  async function fromText(textInput) {
    const found = detectIdentifiers(String(textInput || ""));
    const first = found.doi
      ? { kind: IDENTIFIER_KINDS.DOI, value: found.doi }
      : found.arxiv
        ? { kind: IDENTIFIER_KINDS.ARXIV, value: found.arxiv }
        : found.pmcid
          ? { kind: IDENTIFIER_KINDS.PMCID, value: found.pmcid }
          : found.pmid
            ? { kind: IDENTIFIER_KINDS.PMID, value: found.pmid }
            : null;
    if (!first) return null;
    return fromIdentifier(`${first.kind}:${first.value}`);
  }

  /** 补全 OA 链接：已有时不重复请求；无 DOI 时明确失败。 */
  async function enrichOa(card) {
    if (!card?.ok) return card;
    if (card.oaUrl) return card;
    const doi = card.identifier.kind === IDENTIFIER_KINDS.DOI ? card.identifier.value : "";
    if (!doi) return card;
    try {
      const result = await fetchers.byUnpaywall(doi);
      if (!result?.ok) return card;
      return { ...card, oaUrl: pickOaUrl(result.data), oaSource: result.source };
    } catch {
      return card;
    }
  }

  return { fromIdentifier, fromText, enrichOa, kinds: () => Object.values(FETCHER_KINDS) };
}
