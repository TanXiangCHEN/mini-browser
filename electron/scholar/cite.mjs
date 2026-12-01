/**
 * S1-1 引文格式化：纯函数池，**未接线**（2026-12-01 赛前例外）。
 *
 * 纪律：不读文件、不发网络、不取当前时间；同一输入永远同一输出。
 * 本模块不进 main.mjs，也不注册任何 IPC；接线属于 B4 的 S1 方向。
 *
 * 支持的四种样式：apa / gbt7714 / bibtex / csl-json。
 * formatCitation 统一返回字符串（csl-json 为美化后的 JSON）；
 * 需要结构化对象时直接调 formatCSLJSON。
 */

export const CITE_STYLES = Object.freeze(["apa", "gbt7714", "bibtex", "csl-json"]);

function text(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

/** 作者统一成 { family, given }；字符串支持「张三」「Smith, John」「John Smith」。 */
function normalizeAuthors(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") {
        const name = entry.trim();
        if (!name) return null;
        if (name.includes(",")) {
          const [family = "", given = ""] = name.split(",");
          return { family: family.trim(), given: given.trim() };
        }
        const parts = name.split(/\s+/);
        return parts.length === 1
          ? { family: parts[0], given: "" }
          : { family: parts[parts.length - 1], given: parts.slice(0, -1).join(" ") };
      }
      if (entry && typeof entry === "object") {
        const family = text(entry.family) || text(entry.lastName);
        const given = text(entry.given) || text(entry.firstName);
        if (family || given) return { family, given };
        const literal = text(entry.literal);
        if (literal) return { family: literal, given: "" };
      }
      return null;
    })
    .filter(Boolean);
}

function initials(given, withDots = true) {
  return given
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => {
      const head = Array.from(part)[0] || "";
      return withDots ? `${head}.` : head;
    })
    .join(" ");
}

function formatAuthorsApa(authors) {
  return authors
    .map(({ family, given }) => (given ? `${family}, ${initials(given)}` : family))
    .join(", ");
}

function formatAuthorsGbt(authors) {
  return authors
    .map(({ family, given }) => (given ? `${family} ${initials(given, false)}` : family))
    .join(", ");
}

function cleanDoi(value) {
  const raw = text(value).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  return raw.replace(/^doi:\s*/i, "");
}

function slug(value) {
  return value
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

function bibtexKey(record, authors, year) {
  const first = slug(authors[0]?.family || "");
  const word = slug((record.title || "").split(/\s+/)[0] || "");
  return slug(`${first}${year}${word}`) || "ref";
}

function escapeBib(value) {
  return text(value).replace(/([\\{}&%$#_])/g, "\\$1");
}

/** APA 7：作者. (年). 题名. 刊名, 卷(期), 页码. DOI */
export function formatApa(record = {}) {
  const authors = normalizeAuthors(record.authors);
  const year = text(record.year) || "n.d.";
  const title = text(record.title);
  const venue = text(record.venue) || text(record.journal);
  const volume = text(record.volume);
  const issue = text(record.issue);
  const pages = text(record.pages);
  const doi = cleanDoi(record.doi);

  const parts = [];
  const authorPart = formatAuthorsApa(authors);
  parts.push(authorPart ? `${authorPart}${authorPart.endsWith(".") ? "" : "."}` : "");
  parts.push(`(${year}).`);
  parts.push(title ? `${title}.` : "");
  let head = parts.filter(Boolean).join(" ");
  if (venue) head += ` ${venue}`;
  if (volume) head += `, ${volume}`;
  if (issue) head += `(${issue})`;
  if (pages) head += `, ${pages}`;
  if (head) head += ".";
  const tail = doi ? ` https://doi.org/${doi}` : "";
  return `${head}${tail}`.trim();
}

/** GB/T 7714-2015：作者. 题名[J]. 刊名, 年, 卷(期): 起止页码. */
export function formatGbt7714(record = {}) {
  const authors = normalizeAuthors(record.authors);
  const title = text(record.title);
  const venue = text(record.venue) || text(record.journal);
  const year = text(record.year);
  const volume = text(record.volume);
  const issue = text(record.issue);
  const pages = text(record.pages);
  const doi = cleanDoi(record.doi);

  const chunks = [];
  const authorPart = formatAuthorsGbt(authors);
  chunks.push(authorPart ? `${authorPart}.` : "");
  chunks.push(title ? `${title}[J].` : "");
  const meta = [
    year,
    volume ? (issue ? `${volume}(${issue})` : volume) : "",
    pages ? `:${pages}` : "",
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/, :/, ":");
  const source = [venue, meta].filter(Boolean).join(", ");
  if (source) chunks.push(`${source}.`);
  if (doi) chunks.push(`DOI:${doi}.`);
  return chunks.filter(Boolean).join(" ");
}

/** BibTeX @article；键由首作者 + 年份 + 题名首词确定，无随机性。 */
export function formatBibtex(record = {}) {
  const authors = normalizeAuthors(record.authors);
  const year = text(record.year);
  const fields = [
    ["title", record.title],
    [
      "author",
      authors.map(({ family, given }) => (given ? `${family}, ${given}` : family)).join(" and "),
    ],
    ["journal", record.venue || record.journal],
    ["year", year],
    ["volume", record.volume],
    ["number", record.issue],
    ["pages", record.pages],
    ["doi", cleanDoi(record.doi)],
    ["url", record.url],
  ].filter(([, value]) => Boolean(text(value)));

  const body = fields.map(([key, value]) => `  ${key} = {${escapeBib(value)}}`).join(",\n");
  return `@article{${bibtexKey(record, authors, year)},\n${body}\n}`;
}

/** CSL-JSON：返回对象，空字段不落键。 */
export function formatCSLJSON(record = {}) {
  const authors = normalizeAuthors(record.authors).map(({ family, given }) => {
    const entry = given ? { family, given } : { family };
    return entry;
  });
  const year = text(record.year);
  const result = {
    id: bibtexKey(record, authors, year),
    type: "article-journal",
    title: text(record.title),
  };
  if (authors.length) result.author = authors;
  if (year) result.issued = { "date-parts": [[Number(year) || year]] };
  const venue = text(record.venue) || text(record.journal);
  if (venue) result["container-title"] = venue;
  if (text(record.volume)) result.volume = text(record.volume);
  if (text(record.issue)) result.issue = text(record.issue);
  if (text(record.pages)) result.page = text(record.pages);
  const doi = cleanDoi(record.doi);
  if (doi) result.DOI = doi;
  if (text(record.url)) result.URL = text(record.url);
  if (text(record.publisher)) result.publisher = text(record.publisher);
  return result;
}

export function formatCitation(record = {}, style = "apa") {
  switch (style) {
    case "apa":
      return formatApa(record);
    case "gbt7714":
      return formatGbt7714(record);
    case "bibtex":
      return formatBibtex(record);
    case "csl-json":
      return JSON.stringify(formatCSLJSON(record), null, 2);
    default:
      throw new Error(`UNKNOWN_STYLE: ${style}`);
  }
}
