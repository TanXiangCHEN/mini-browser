/**
 * S0-2 学术标识符识别：纯函数池，**未接线**（2026-12-01 赛前例外）。
 *
 * 纪律：只做识别与归一化，零网络、零文件、零时间依赖；fetch 注入留给 B4 的
 * fetchers.mjs（Crossref / OpenAlex / arXiv / Unpaywall）。本模块不进 main.mjs，
 * 也不注册任何 IPC。
 *
 * 识别四类：DOI / arXiv ID / PMID / PMCID。负例不误报：非法前缀、缺后缀、
 * 位数不足、普通 URL 与纯数字都不算命中。
 */

export const IDENTIFIER_KINDS = Object.freeze({
  DOI: "doi",
  ARXIV: "arxiv",
  PMID: "pmid",
  PMCID: "pmcid",
});

const DOI_RE = /10\.\d{4,9}\/[^\s<>"'`]+/g;
const ARXIV_NEW_RE = /\b\d{4}\.\d{4,5}(?:v\d+)?\b/g;
const ARXIV_OLD_RE = /\b[a-z][a-z0-9.-]+\/\d{7}(?:v\d+)?\b/gi;
const PMID_LABEL_RE = /\bPMID\s*[:#]?\s*(\d{1,9})\b/gi;
const PMID_URL_RE = /(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed)\/(\d{1,9})/gi;
const PMCID_RE = /\bPMC\d{5,9}\b/gi;

function trimTail(value) {
  return value.replace(/[.,;:!?)\]}>]+$/, "");
}

function matches(input, re) {
  const text = typeof input === "string" ? input : "";
  return [...text.matchAll(re)].map((m) => ({ value: trimTail(m[1] || m[0]), index: m.index }));
}

/** 从任意文本 / URL 中抽出全部命中，按出现顺序去重。 */
export function detectIdentifiers(input) {
  const found = [];
  const seen = new Set();
  const add = (kind, value, index) => {
    const key = `${kind}:${value.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ kind, value, index });
  };

  for (const m of matches(input, DOI_RE)) add(IDENTIFIER_KINDS.DOI, m.value, m.index);
  for (const m of matches(input, ARXIV_NEW_RE)) add(IDENTIFIER_KINDS.ARXIV, m.value, m.index);
  for (const m of matches(input, ARXIV_OLD_RE)) add(IDENTIFIER_KINDS.ARXIV, m.value, m.index);
  for (const m of matches(input, PMID_LABEL_RE)) add(IDENTIFIER_KINDS.PMID, m.value, m.index);
  for (const m of matches(input, PMID_URL_RE)) add(IDENTIFIER_KINDS.PMID, m.value, m.index);
  for (const m of matches(input, PMCID_RE)) add(IDENTIFIER_KINDS.PMCID, m.value, m.index);

  found.sort((a, b) => a.index - b.index);
  const identifiers = found.map(({ kind, value }) => ({ kind, value }));
  const first = (kind) => identifiers.find((item) => item.kind === kind)?.value ?? null;
  return {
    doi: first(IDENTIFIER_KINDS.DOI),
    arxiv: first(IDENTIFIER_KINDS.ARXIV),
    pmid: first(IDENTIFIER_KINDS.PMID),
    pmcid: first(IDENTIFIER_KINDS.PMCID),
    identifiers,
  };
}

/** 单个标识符归一化；不认识的输入返回 null，不抛错。 */
export function normalizeIdentifier(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  const detected = detectIdentifiers(text);
  return detected.identifiers[0] ?? null;
}

/** 由标识符生成规范 URL，仅字符串拼接，不发起请求。 */
export function identifierUrl(identifier) {
  const parsed = typeof identifier === "string" ? normalizeIdentifier(identifier) : identifier;
  if (!parsed || !parsed.value) return null;
  switch (parsed.kind) {
    case IDENTIFIER_KINDS.DOI:
      return `https://doi.org/${parsed.value}`;
    case IDENTIFIER_KINDS.ARXIV:
      return `https://arxiv.org/abs/${parsed.value}`;
    case IDENTIFIER_KINDS.PMID:
      return `https://pubmed.ncbi.nlm.nih.gov/${parsed.value}/`;
    case IDENTIFIER_KINDS.PMCID:
      return `https://www.ncbi.nlm.nih.gov/pmc/articles/${parsed.value}/`;
    default:
      return null;
  }
}

export function isIdentifier(raw) {
  return normalizeIdentifier(raw) !== null;
}
