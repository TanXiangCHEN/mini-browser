/**
 * S2-2 学术聚合检索：OpenAlex / arXiv / PubMed 三源并行，DOI 归一去重。
 *
 * 设计边界：
 * - 只做"查询词 → 结果列表"，不做评分意图升级（S2-3 后置，不动 IntentKey）；
 * - 每个源独立成功/失败，单源失败不阻断其余源；
 * - DOI 统一小写、剥掉 doi.org 前缀后去重；无 DOI 时才用标题兜底去重；
 * - 依赖 fetchers 注入，fetchers 内部已过隐私门，本模块不自行联网；
 * - 纯模块：零 electron 依赖，可被 Node/Vitest 离线真跑。
 */

function stripTags(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function normalizeDoi(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;]$/, "");
}

export function normalizeTitle(value) {
  return stripTags(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
}

function fromOpenAlex(result) {
  const rows = result?.data?.results || [];
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => {
    const doi = normalizeDoi(r?.doi);
    const venue = r?.primary_location?.source?.display_name || r?.host_venue?.display_name || "";
    return {
      doi,
      title: String(r?.title || r?.display_name || "").trim(),
      authors: (Array.isArray(r?.authorships) ? r.authorships : [])
        .slice(0, 5)
        .map((a) => String(a?.author?.display_name || "").trim())
        .filter(Boolean),
      year: Number(r?.publication_year) || null,
      venue,
      citations: Number(r?.cited_by_count) || 0,
      source: "OpenAlex",
      url: doi ? `https://doi.org/${doi}` : String(r?.primary_location?.landing_page_url || ""),
      oaUrl: String(r?.open_access?.oa_url || "").trim(),
    };
  });
}

function fromArxiv(result) {
  const xml = typeof result?.data === "string" ? result.data : "";
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  return entries.slice(0, 5).map((entry) => {
    const pick = (tag) => {
      const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
      return stripTags(m?.[1] || "");
    };
    const rawId = pick("id");
    const id = rawId.includes("/abs/") ? rawId.split("/abs/").pop() : rawId;
    const links = [...entry.matchAll(/<link[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    const authors = [
      ...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g),
    ]
      .slice(0, 5)
      .map((m) => stripTags(m[1]))
      .filter(Boolean);
    return {
      doi: normalizeDoi(pick("arxiv:doi")),
      title: pick("title"),
      authors,
      year: Number(pick("published").slice(0, 4)) || null,
      venue: "arXiv",
      citations: null,
      source: "arXiv",
      url: id ? `https://arxiv.org/abs/${id}` : links[0] || "",
      oaUrl: links.find((u) => /\/pdf\//i.test(u)) || "",
    };
  });
}

async function fromPubMed(result, fetchers) {
  const ids = result?.data?.esearchresult?.idlist;
  if (!Array.isArray(ids) || !ids.length) return [];
  const rows = await Promise.all(
    ids.slice(0, 3).map(async (rawId) => {
      const id = String(rawId);
      try {
        const detail = await fetchers.byPmid(id);
        if (!detail?.ok) return null;
        const d = detail.data?.result?.[id] || detail.data || {};
        const doiValue =
          (Array.isArray(d.articleids)
            ? d.articleids.find((a) => a?.idtype === "doi")?.value
            : d.doi) || "";
        return {
          doi: normalizeDoi(doiValue),
          title: stripTags(d.title),
          authors: (Array.isArray(d.authors) ? d.authors : [])
            .slice(0, 5)
            .map((a) => String(a?.name || "").trim())
            .filter(Boolean),
          year: Number(String(d.pubdate || "").match(/\d{4}/)?.[0]) || null,
          venue: String(d.fulljournalname || d.source || "").trim(),
          citations: null,
          source: "PubMed",
          url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
          oaUrl: "",
        };
      } catch {
        return null; // 单条详情失败不打断整源
      }
    }),
  );
  return rows.filter(Boolean);
}

/** DOI 优先归一去重；无 DOI 才按标题兜底，避免误杀同题不同版本。 */
export function dedupItems(items) {
  const seenDoi = new Set();
  const seenTitle = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const doi = normalizeDoi(item?.doi);
    const title = normalizeTitle(item?.title);
    if (doi && seenDoi.has(doi)) continue;
    if (!doi && title && seenTitle.has(title)) continue;
    if (doi) seenDoi.add(doi);
    if (title) seenTitle.add(title);
    out.push({ ...item, doi });
  }
  return out;
}

/**
 * @param {object} deps
 * @param {object} deps.fetchers createFetchers 实例（内部已过隐私门）
 */
export function createScholarSearch({ fetchers } = {}) {
  if (!fetchers || typeof fetchers.byOpenAlex !== "function")
    throw new Error("search 需要 fetchers");

  async function search(query, { limit = 15 } = {}) {
    const q = String(query || "").trim();
    if (!q) return { ok: false, error: "empty-query", query: q, items: [], sources: [] };

    const tasks = [
      { name: "OpenAlex", run: () => fetchers.byOpenAlex(q), parse: (r) => fromOpenAlex(r) },
      { name: "arXiv", run: () => fetchers.searchArxiv(q), parse: (r) => fromArxiv(r) },
      {
        name: "PubMed",
        run: () => fetchers.searchPubMed(q),
        parse: (r) => fromPubMed(r, fetchers),
      },
    ];

    const sources = await Promise.all(
      tasks.map(async (task) => {
        try {
          const result = await task.run();
          if (!result?.ok)
            return {
              name: task.name,
              ok: false,
              error: String(result?.error || "fetch failed").slice(0, 160),
              items: [],
            };
          const items = await task.parse(result);
          return {
            name: task.name,
            ok: true,
            count: items.length,
            items,
            cached: Boolean(result.cached),
            stale: Boolean(result.stale),
          };
        } catch (e) {
          return {
            name: task.name,
            ok: false,
            error: String(e?.message || e).slice(0, 160),
            items: [],
          };
        }
      }),
    );

    const before = sources.reduce((n, s) => n + (s.items?.length || 0), 0);
    const items = dedupItems(sources.flatMap((s) => s.items || [])).slice(0, Math.max(1, limit));
    return {
      ok: sources.some((s) => s.ok),
      query: q,
      items,
      sources: sources.map(({ name, ok, error, count, cached, stale }) => ({
        name,
        ok,
        error: error || null,
        count: count || 0,
        cached: Boolean(cached),
        stale: Boolean(stale),
      })),
      dedup: { before, after: items.length, removed: Math.max(0, before - items.length) },
    };
  }

  return { search, normalizeDoi, normalizeTitle, dedupItems };
}
