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

/**
 * C1：OpenAlex 的摘要是倒排索引 {词: [位置...]}，按位置还原成句子。
 * 只取前 800 字符，控制 IPC 体积；绝不猜测缺失内容。
 */
export function reconstructAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== "object" || Array.isArray(invertedIndex))
    return "";
  const slots = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      const i = Number(pos);
      if (!Number.isInteger(i) || i < 0 || i > 5000) continue;
      slots[i] = word;
    }
  }
  return stripTags(slots.filter(Boolean).join(" ")).slice(0, 800);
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
      abstract: reconstructAbstract(r?.abstract_inverted_index),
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
      abstract: pick("summary").slice(0, 800),
      source: "arXiv",
      url: id ? `https://arxiv.org/abs/${id}` : links[0] || "",
      oaUrl: links.find((u) => /\/pdf\//i.test(u)) || "",
    };
  });
}

/** efetch XML → 摘要纯文本；只拼 AbstractText，不推断缺失段落。 */
export function parsePubmedAbstract(xml) {
  const text = typeof xml === "string" ? xml : "";
  const parts = [...text.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/g)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);
  return parts.join(" ").slice(0, 800);
}

/** 批量 efetch XML → Map<PMID, 摘要>；一次请求覆盖整页。 */
export function parsePubmedAbstracts(xml) {
  const text = typeof xml === "string" ? xml : "";
  const map = new Map();
  for (const chunk of text.split(/<PubmedArticle>/).slice(1)) {
    const id = chunk.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1];
    if (!id) continue;
    const abstract = parsePubmedAbstract(chunk);
    if (abstract) map.set(id, abstract);
  }
  return map;
}

async function fromPubMed(result, fetchers, maxResults = 3) {
  const ids = result?.data?.esearchresult?.idlist;
  if (!Array.isArray(ids) || !ids.length) return [];
  const page = ids.slice(0, maxResults).map((x) => String(x));
  // 摘要一次批量取；失败就整页留空，不影响元数据与其它来源
  let abstracts = new Map();
  if (typeof fetchers.byPmidAbstracts === "function") {
    try {
      const abs = await fetchers.byPmidAbstracts(page);
      if (abs?.ok) abstracts = parsePubmedAbstracts(abs.data);
    } catch {
      abstracts = new Map();
    }
  }
  const rows = await Promise.all(
    page.map(async (id) => {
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
          // 摘要取不到就留空，不阻断该条其余字段
          abstract: abstracts.get(id) || "",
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

  async function search(query, { limit = 15, offset = 0 } = {}) {
    const q = String(query || "").trim();
    if (!q) return { ok: false, error: "empty-query", query: q, items: [], sources: [] };
    const pageSize = Math.max(1, Math.min(50, Number(limit) || 15));
    const skip = Math.max(0, Math.min(200, Number(offset) || 0));
    // 每源多取一些，保证「加载更多」还有货；上限 30 控制响应体积与限流风险。
    const perSource = Math.max(5, Math.min(30, pageSize + skip));

    const tasks = [
      {
        name: "OpenAlex",
        run: () => fetchers.byOpenAlex(q, { perPage: perSource }),
        parse: (r) => fromOpenAlex(r),
      },
      {
        name: "arXiv",
        run: () => fetchers.searchArxiv(q, { maxResults: perSource }),
        parse: (r) => fromArxiv(r),
      },
      {
        name: "PubMed",
        // PubMed 每条要一次 esummary，控制在 5 条以内避免触发 NCBI 限流
        run: () => fetchers.searchPubMed(q, { retmax: Math.min(5, perSource) }),
        parse: (r) => fromPubMed(r, fetchers, Math.min(5, perSource)),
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
    const all = dedupItems(sources.flatMap((s) => s.items || []));
    const items = all.slice(skip, skip + pageSize);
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
      dedup: { before, after: all.length, removed: Math.max(0, before - all.length) },
      page: {
        limit: pageSize,
        offset: skip,
        total: all.length,
        hasMore: all.length > skip + pageSize,
      },
    };
  }

  return { search, normalizeDoi, normalizeTitle, dedupItems };
}
