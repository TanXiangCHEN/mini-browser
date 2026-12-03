/**
 * 知网伴随 · 当前页元数据只读提取器（P0 数据层）。
 *
 * 边界（与 agent/context.mjs 同一条红线）：
 * - 只在用户已经打开的那一页的主世界执行，脚本只读 DOM、不写 DOM；
 * - 只取公开的文献元数据 meta（citation_* / DC.* / og:*）与 JSON-LD，
 *   不读表单值、不读浏览器凭证、不发任何网络请求；
 * - 字段白名单 + 长度上限，识别不到就返回空上下文，绝不伪造标题或 DOI。
 *
 * 纯函数模块：零 electron 依赖、零文件读写，可在 check-scholar 里直接真跑。
 * 主进程把 PAGE_META_SCRIPT 注入 wc.executeJavaScript，再把返回值交给
 * normalizePageMeta 归一化；渲染层拿到的是纯数据对象。
 */

/**
 * 学术页域名白名单：只有这些域名下「用户已经打开的标签」才允许被批量读取元数据。
 * 与渲染层 app.js 的 SCHOLAR_PAGE_HOSTS 同口径，主进程侧独立校验，绝不信任渲染层传来的 URL。
 */
export const SCHOLAR_PAGE_HOSTS = [
  "cnki.net",
  "wanfangdata.com.cn",
  "cqvip.com",
  "arxiv.org",
  "pubmed.ncbi.nlm.nih.gov",
  "sciencedirect.com",
  "springer.com",
  "doi.org",
];

/** 严格后缀匹配：host === h 或 host.endsWith('.' + h)，防 cnki.net.evil.com 伪造。 */
export function isAcademicPageUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return SCHOLAR_PAGE_HOSTS.some((h) => host === h || host.endsWith("." + h));
  } catch {
    return false;
  }
}

/** 归一化后各字段的长度上限（字符）。 */
export const META_LIMITS = {
  title: 200,
  author: 200,
  description: 1200,
  other: 200,
};

/**
 * 在主世界执行的自包含脚本：只读收集文献元数据。
 *
 * 用字符串模板而非函数序列化，避免把外层作用域的任何变量带进页面。
 * 脚本内只出现 document 的只读 API（querySelectorAll / getAttribute /
 * textContent），没有任何网络、存储或凭证读取。
 */
export const PAGE_META_SCRIPT = `(() => {
  var out = {};
  var authors = [];
  var WANTED = {
    citation_title: 1, citation_author: 1, citation_date: 1,
    citation_doi: 1, citation_journal_title: 1,
    citation_volume: 1, citation_issue: 1,
    'dc.title': 1, 'dc.creator': 1, 'dc.date': 1,
    'dc.identifier': 1, 'dc.description': 1,
    'og:title': 1, 'og:description': 1, 'og:site_name': 1
  };
  function clean(v) {
    return String(v == null ? '' : v).replace(/\\s+/g, ' ').trim();
  }
  function put(k, v) {
    var s = clean(v);
    if (!s) return;
    if (k === 'citation_author' || k === 'dc.creator') {
      if (authors.length < 10) authors.push(s);
      return;
    }
    if (!out[k]) out[k] = s;
  }
  var metas = document.querySelectorAll('meta');
  for (var i = 0; i < metas.length; i++) {
    var m = metas[i];
    var k = clean(m.getAttribute('name') || m.getAttribute('property') || '').toLowerCase();
    if (WANTED[k]) put(k, m.getAttribute('content'));
  }
  if (authors.length) out.citation_author = authors;
  var ld = document.querySelectorAll('script[type="application/ld+json"]');
  for (var j = 0; j < ld.length && j < 3; j++) {
    try {
      var data = JSON.parse(ld[j].textContent || '{}');
      var nodes = Array.isArray(data) ? data : [data];
      for (var n = 0; n < nodes.length; n++) {
        var d = nodes[n] || {};
        var t = clean(d.name || d.headline || '');
        var doi = clean(d.doi || '');
        var dt = clean(d.datePublished || '');
        var a = d.author;
        if (!out.jsonld_title && t) out.jsonld_title = t;
        if (!out.jsonld_doi && doi) out.jsonld_doi = doi;
        if (!out.jsonld_date && dt) out.jsonld_date = dt;
        if (a && !out.jsonld_author) {
          if (Array.isArray(a)) {
            var names = [];
            for (var q = 0; q < a.length && names.length < 10; q++) {
              var nm = typeof a[q] === 'object' && a[q] ? a[q].name : a[q];
              var cn = clean(nm);
              if (cn) names.push(cn);
            }
            out.jsonld_author = names;
          } else {
            var single = typeof a === 'object' ? a.name : a;
            out.jsonld_author = clean(single);
          }
        }
      }
    } catch (e) {}
  }
  return out;
})()`;

const tidy = (v) =>
  String(v == null ? "" : v)
    .replace(/\s+/g, " ")
    .trim();

/**
 * 把页面脚本的原始返回归一化成渲染层可直接用的纯数据。
 *
 * 优先级：citation_* > DC.* > JSON-LD > og:*。
 * 未识别到任何字段时返回 { ok:false, fields:{} }，不伪造任何值。
 */
export function normalizePageMeta(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const fields = {};
  const set = (key, value, limit) => {
    const s = tidy(value);
    if (!s) return;
    fields[key] = s.slice(0, limit || META_LIMITS.other);
  };

  set(
    "title",
    src.citation_title || src["dc.title"] || src.jsonld_title || src["og:title"],
    META_LIMITS.title,
  );

  let doi = src.citation_doi || src.jsonld_doi || "";
  if (
    !doi &&
    typeof src["dc.identifier"] === "string" &&
    /10\.\d{4,9}\//.test(src["dc.identifier"])
  ) {
    doi = src["dc.identifier"];
  }
  set("doi", doi, META_LIMITS.other);

  let authors = src.citation_author || src["dc.creator"] || src.jsonld_author || [];
  if (!Array.isArray(authors)) authors = [authors];
  const cleanAuthors = authors
    .slice(0, 10)
    .map((a) => tidy(a).slice(0, META_LIMITS.author))
    .filter(Boolean);
  if (cleanAuthors.length) fields.authors = cleanAuthors;

  set("date", src.citation_date || src["dc.date"] || src.jsonld_date, META_LIMITS.other);
  set("venue", src.citation_journal_title || src["og:site_name"], META_LIMITS.other);
  set("volume", src.citation_volume, META_LIMITS.other);
  set("issue", src.citation_issue, META_LIMITS.other);
  set("description", src["dc.description"] || src["og:description"], META_LIMITS.description);

  return { ok: Object.keys(fields).length > 0, fields };
}
