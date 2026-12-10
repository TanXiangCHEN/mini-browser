/**
 * AI 工作模式 · 全局搜索（新一轮 P0-A）
 *
 * 检索三类数据源：任务（标题 / 分组 / 可见正文）、产物（仅元数据）、工作区（仅路径）。
 * 纪律：
 *   - 纯模块，无 Electron / 网络依赖，数据源全部注入，可在 Node 下直接自检；
 *   - 只回投影：{type,convId,artifactId?,title,snippet,hitStart,hitEnd,updatedAt}；
 *     不回产物正文、不回绝对路径、不回令牌；
 *   - 敏感串 fail-closed：命中即整条跳过（复用 conv-store 的 screenTurnText 单一真相源）；
 *   - 带 convId 时只在该对话内检索，产物走注入的 listArtifacts（跨对话由调用方保证 NOT_FOUND）；
 *   - 单源 / 总量 / snippet 均有硬上限，超出标记 truncated，不静默丢结果。
 */
import { screenTurnText } from "./conv-store.mjs";

export const SEARCH_SCOPES = Object.freeze(["all", "conv", "group", "artifact", "workspace"]);
export const MAX_QUERY_CHARS = 120;
export const MAX_PER_SOURCE = 40;
export const MAX_RESULTS = 100;
export const MAX_SNIPPET = 200;
export const MAX_RECENT = 5;

const KIND_SET = new Set(["conv", "group", "artifact", "workspace"]);

function clean(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** 命中敏感串的整条跳过；与历史写入共用同一套高置信正则 */
function sensitive(text) {
  return screenTurnText(text).code === "SENSITIVE";
}

function normalizeQuery(raw) {
  const q = clean(raw, MAX_QUERY_CHARS).toLowerCase();
  return { q, terms: q.split(/\s+/).filter(Boolean).slice(0, 6) };
}

/** 生成居中 snippet 与命中高亮区间（相对 snippet 的字符下标） */
function makeSnippet(text, index, length) {
  const s = clean(text, MAX_SNIPPET * 4);
  if (!s) return null;
  const at = index >= 0 && index < s.length ? index : -1;
  if (s.length <= MAX_SNIPPET) {
    return { snippet: s, hitStart: at, hitEnd: at < 0 ? -1 : at + length };
  }
  if (at < 0) {
    return { snippet: s.slice(0, MAX_SNIPPET) + "…", hitStart: -1, hitEnd: -1 };
  }
  const pad = Math.max(0, Math.floor((MAX_SNIPPET - length) / 2));
  let start = Math.max(0, at - pad);
  let end = Math.min(s.length, start + MAX_SNIPPET);
  start = Math.max(0, end - MAX_SNIPPET);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < s.length ? "…" : "";
  return {
    snippet: prefix + s.slice(start, end) + suffix,
    hitStart: prefix.length + (at - start),
    hitEnd: prefix.length + (at - start) + length,
  };
}

/** 返回首个命中词的位置与长度；terms 全部未命中返回 null */
function firstHit(haystack, terms) {
  const lower = String(haystack || "").toLowerCase();
  let best = null;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0 && (!best || at < best.at)) best = { at, len: term.length };
  }
  return best;
}

function matches(haystack, terms) {
  return !!firstHit(haystack, terms);
}

function item(type, extra, text, hit, updatedAt) {
  const sp = makeSnippet(text, hit ? hit.at : -1, hit ? hit.len : 0);
  if (!sp) return null;
  return {
    type,
    hitStart: sp.hitStart,
    hitEnd: sp.hitEnd,
    snippet: sp.snippet,
    updatedAt: Number(updatedAt) || 0,
    ...extra,
  };
}

/**
 * 创建搜索器。所有数据源为注入函数，返回数组的形状见各参数注释。
 */
export function createChatSearch({
  listConvs = () => [], // () => [{id,title,status,taskGroup,tags,updatedAt,workspaceName}]
  historyFor = () => ({ ok: false }), // (id) => {ok,turns:[{role,text}]}
  listArtifacts = () => ({ ok: false, items: [] }), // (id) => {ok,items:[{id,title,kind,source,status,updatedAt}]}
  filesForProject = () => [], // () => [{path,size}]
  now = () => Date.now(),
  log = () => {},
} = {}) {
  function safeArray(fn, label, fallback = []) {
    try {
      const v = fn();
      return Array.isArray(v) ? v : fallback;
    } catch (e) {
      log(label + "读取失败：" + (String(e?.message || e).slice(0, 120)));
      return fallback;
    }
  }

  /** 未输入关键词时展示最近浏览（只有任务元信息，不含正文） */
  function recent(limit) {
    const convs = safeArray(listConvs, "对话列表")
      .slice()
      .sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0))
      .slice(0, Math.min(MAX_RECENT, Math.max(1, Number(limit) || MAX_RECENT)));
    const items = [];
    for (const c of convs) {
      const id = String(c?.id || "");
      const title = clean(c?.title, 120) || "未命名对话";
      if (!id || !title || sensitive(title)) continue;
      items.push({
        type: "conv",
        convId: id,
        title,
        snippet: "",
        hitStart: -1,
        hitEnd: -1,
        status: String(c?.status || "planning"),
        updatedAt: Number(c?.updatedAt) || 0,
      });
    }
    return { ok: true, query: "", scope: "all", items, truncated: false, total: items.length };
  }

  function search(input = {}) {
    const { q, terms } = normalizeQuery(input.q);
    const scopeRaw = String(input.scope || "all");
    const scope = SEARCH_SCOPES.includes(scopeRaw) ? scopeRaw : "all";
    const limit = Math.min(MAX_RESULTS, Math.max(1, Number(input.limit) || MAX_RESULTS));
    const onlyConv = String(input.convId || "");
    if (!q || !terms.length) return recent(limit);

    const convs = safeArray(listConvs, "对话列表").filter(
      (c) => !onlyConv || String(c?.id || "") === onlyConv,
    );
    const bySource = { conv: [], group: [], artifact: [], workspace: [] };
    const counts = { conv: 0, group: 0, artifact: 0, workspace: 0 };
    let capped = 0; // 已达单源上限但仍有命中，用于 truncated 标记

    const wantConv = scope === "all" || scope === "conv";
    const wantGroup = scope === "all" || scope === "group";
    const wantArtifact = scope === "all" || scope === "artifact";
    const wantWorkspace = scope === "all" || scope === "workspace";

    // 1) 任务：标题 / 分组 / 标签元信息命中
    if (wantConv || wantGroup) {
      for (const c of convs) {
        const id = String(c?.id || "");
        const title = clean(c?.title, 120) || "未命名对话";
        const group = clean(c?.taskGroup, 40);
        const tags = Array.isArray(c?.tags) ? c.tags.map((t) => clean(t, 20)).filter(Boolean) : [];
        const at = Number(c?.updatedAt) || 0;
        if (sensitive(title) || sensitive(group)) continue;

        if (wantConv && (matches(title, terms) || tags.some((t) => matches(t, terms)))) {
          const hit = firstHit(title, terms) || { at: 0, len: terms[0].length };
          const row = item("conv", { convId: id, title, status: String(c?.status || "planning") }, title, hit, at);
          if (row && counts.conv < MAX_PER_SOURCE) {
            bySource.conv.push(row);
            counts.conv += 1;
          } else if (row) capped += 1;
        }
        if (wantGroup && group && matches(group, terms)) {
          const hit = firstHit(group, terms);
          const row = item("group", { convId: id, title, group }, group, hit, at);
          if (row && counts.group < MAX_PER_SOURCE) {
            bySource.group.push(row);
            counts.group += 1;
          } else if (row) capped += 1;
        }
      }
    }

    // 2) 任务正文：可见轮次逐条命中，跳过敏感整条
    if (wantConv) {
      for (const c of convs) {
        const id = String(c?.id || "");
        const title = clean(c?.title, 120) || "未命名对话";
        const at = Number(c?.updatedAt) || 0;
        let got = null;
        try {
          const r = historyFor(id);
          if (!r || r.ok === false || !Array.isArray(r.turns)) continue;
          for (const t of r.turns) {
            const text = String(t?.text || "");
            if (!text || sensitive(text)) continue;
            const hit = firstHit(text, terms);
            if (!hit) continue;
            got = item(
              "conv",
              { convId: id, title, role: t.role === "user" ? "user" : "assistant" },
              text,
              hit,
              at,
            );
            break;
          }
        } catch (e) {
          log("正文检索失败：" + String(e?.message || e).slice(0, 120));
          continue;
        }
        if (got && counts.conv < MAX_PER_SOURCE) {
          bySource.conv.push(got);
          counts.conv += 1;
        } else if (got) capped += 1;
      }
    }

    // 3) 产物：只取元信息，绝不取 content；跨对话由注入的 listArtifacts 保证 NOT_FOUND
    if (wantArtifact) {
      for (const c of convs) {
        const id = String(c?.id || "");
        let r;
        try {
          r = listArtifacts(id);
        } catch (e) {
          log("产物检索失败：" + String(e?.message || e).slice(0, 120));
          continue;
        }
        if (!r || r.ok === false || !Array.isArray(r.items)) continue;
        for (const a of r.items) {
          const title = clean(a?.title, 120) || "未命名产物";
          const source = clean(a?.source || a?.sourceLabel, 120);
          if (sensitive(title) || sensitive(source)) continue;
          if (!matches(title, terms) && !matches(source, terms)) continue;
          const titleHit = firstHit(title, terms);
          const hit = titleHit || firstHit(source, terms);
          const row = item(
            "artifact",
            {
              convId: id,
              artifactId: String(a?.id || ""),
              title,
              kind: String(a?.kind || "report"),
              status: String(a?.status || "pending"),
            },
            titleHit ? title : source || title,
            hit,
            Number(a?.updatedAt) || Number(a?.createdAt) || 0,
          );
          if (row && counts.artifact < MAX_PER_SOURCE) {
            bySource.artifact.push(row);
            counts.artifact += 1;
          } else if (row) capped += 1;
        }
      }
    }

    // 4) 工作区：只查内存路径索引，不读文件正文，不放宽 workspace_read
    if (wantWorkspace && !onlyConv) {
      for (const f of safeArray(filesForProject, "工作区索引")) {
        const path = clean(f?.path, 260);
        if (!path || sensitive(path) || !matches(path, terms)) continue;
        const hit = firstHit(path, terms);
        const row = item("workspace", { path, fileType: f?.type === "dir" ? "dir" : "file" }, path, hit, 0);
        if (row && counts.workspace < MAX_PER_SOURCE) {
          bySource.workspace.push(row);
          counts.workspace += 1;
        } else if (row) capped += 1;
      }
    }

    // 合并：按类型分组稳定性优先，组内按 updatedAt 倒序；总量上限
    const order = ["conv", "group", "artifact", "workspace"];
    let truncated = false;
    const items = [];
    for (const type of order) {
      bySource[type].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
      for (const row of bySource[type]) {
        if (items.length >= limit) {
          truncated = true;
          break;
        }
        items.push(row);
      }
      if (items.length >= limit && order.some((t) => bySource[t].length)) truncated = true;
    }
    // 只要任一源达到总量上限且还有剩余，就标记 truncated
    const produced = Object.values(counts).reduce((a, b) => a + b, 0);
    if (produced > items.length || capped > 0) truncated = true;

    return {
      ok: true,
      query: q,
      scope,
      convId: onlyConv || undefined,
      items,
      truncated,
      total: produced,
      at: now(),
    };
  }

  return { search, recent, scopes: SEARCH_SCOPES };
}
