/* global URL */
/**
 * 本地历史/书签搜索模型。
 *
 * 浏览器中作为传统脚本加载并挂到 window.MB_SEARCH；Node 测试中通过 require()
 * 复用同一份实现。索引在历史或书签变化时构建一次，输入查询只读预计算字段。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_SEARCH = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function normalize(value) {
    return String(value == null ? '' : value)
      .trim()
      .toLowerCase();
  }

  function hostOf(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') return '本地文件';
      return parsed.hostname.replace(/^www\./, '') || String(url || '');
    } catch (_) {
      return String(url || '');
    }
  }

  function makeEntry(entry, kind) {
    const urlValue = entry ? entry.url : '';
    const url = String(urlValue || '');
    if (!url) return null;
    const titleValue = entry ? entry.title : '';
    const rawTitle = titleValue ? String(titleValue) : url;
    return {
      kind,
      url,
      title: rawTitle,
      normalizedTitle: normalize(rawTitle),
      normalizedUrl: normalize(url),
      host: hostOf(url),
      time: Number(entry && entry.time) || 0,
    };
  }

  function buildLocalSearchIndex(input) {
    const source = input || {};
    const entries = [];
    for (const entry of Array.isArray(source.bookmarks) ? source.bookmarks : []) {
      const normalized = makeEntry(entry, 'bookmark');
      if (normalized) entries.push(normalized);
    }
    for (const entry of Array.isArray(source.history) ? source.history : []) {
      const normalized = makeEntry(entry, 'history');
      if (normalized) entries.push(normalized);
    }
    return { entries };
  }

  function queryTerms(query) {
    return normalize(query).split(/\s+/).filter(Boolean).slice(0, 6);
  }

  function scoreEntry(entry, terms) {
    if (!terms.length) return entry.kind === 'bookmark' ? 2 : 1;
    let score = 0;
    for (const term of terms) {
      const titleAt = entry.normalizedTitle.indexOf(term);
      const urlAt = entry.normalizedUrl.indexOf(term);
      if (titleAt < 0 && urlAt < 0) return 0;
      score += titleAt === 0 ? 6 : titleAt > 0 ? 4 : 1;
    }
    if (entry.kind === 'bookmark') score += 1;
    return score;
  }

  function titleHit(entry, terms) {
    for (const term of terms) {
      const at = entry.normalizedTitle.indexOf(term);
      if (at >= 0) return { start: at, end: at + term.length };
    }
    return null;
  }

  function searchLocalIndex(index, options) {
    const opts = options || {};
    const scope = opts.scope || 'all';
    if (scope !== 'all' && scope !== 'web') return { items: [], truncated: false, total: 0 };
    if (opts.kind && opts.kind !== 'bookmark' && opts.kind !== 'history') {
      return { items: [], truncated: false, total: 0 };
    }
    const terms = queryTerms(opts.query);
    const limit = Number.isFinite(Number(opts.limit)) ? Math.max(0, Number(opts.limit)) : 8;
    const rows = [];
    for (const entry of index && Array.isArray(index.entries) ? index.entries : []) {
      if (opts.kind && entry.kind !== opts.kind) continue;
      const score = scoreEntry(entry, terms);
      if (!score) continue;
      const hit = titleHit(entry, terms);
      rows.push({
        kind: entry.kind,
        url: entry.url,
        title: entry.title,
        host: entry.host,
        time: entry.time,
        score,
        hitStart: hit ? hit.start : -1,
        hitEnd: hit ? hit.end : -1,
      });
    }
    rows.sort(
      (a, b) =>
        b.score - a.score ||
        (a.kind === b.kind ? 0 : a.kind === 'bookmark' ? -1 : 1) ||
        b.time - a.time,
    );
    const seen = new Set();
    const unique = [];
    for (const row of rows) {
      if (seen.has(row.url)) continue;
      seen.add(row.url);
      unique.push(row);
    }
    return {
      items: unique.slice(0, limit),
      truncated: unique.length > limit,
      total: unique.length,
    };
  }

  /**
   * Task 9：跨源可解释排序。
   *
   * 不做 queryParser 评分升级，也不吞掉来源标签：每条结果保留 type，
   * 额外给出 sourceScore / why / rankScore，UI 可直接解释「为什么排在这里」。
   * 相关度优先，来源分只做同分裁决；空查询按时间与来源给出稳定顺序。
   */
  const SOURCE_SCORES = Object.freeze({
    bookmark: 1.2,
    history: 1,
    library: 1.1,
    note: 0.95,
    conv: 1.05,
    group: 0.95,
    artifact: 0.9,
    workspace: 0.9,
  });

  function matchScore(text, terms) {
    const value = normalize(text);
    let score = 0;
    for (const term of terms) {
      const at = value.indexOf(term);
      if (at < 0) return 0;
      score += at === 0 ? 6 : 4;
    }
    return score;
  }

  function hitRange(text, terms) {
    const value = normalize(text);
    for (const term of terms) {
      const at = value.indexOf(term);
      if (at >= 0) return { start: at, end: at + term.length };
    }
    return null;
  }

  function rankCrossSource(items, options = {}) {
    const terms = queryTerms(options.query);
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const rows = [];
    for (const raw of Array.isArray(items) ? items : []) {
      if (!raw || typeof raw !== 'object') continue;
      const type = String(raw.type || raw.kind || 'result');
      const title = String(raw.title || '');
      const snippet = String(raw.snippet || '');
      const sourceScore = Number(raw.sourceScore) || SOURCE_SCORES[type] || 0.8;
      const titleScore = terms.length ? matchScore(title, terms) : 1;
      const bodyScore = terms.length ? matchScore(snippet, terms) : 0;
      const textScore = Math.max(titleScore, bodyScore * 0.6);
      if (terms.length && !textScore) continue;
      const why = [];
      if (titleScore) why.push('标题相关');
      if (bodyScore) why.push('内容相关');
      why.push('来源：' + type);
      if (Array.isArray(raw.why) && raw.why.length) why.push(...raw.why.slice(0, 2));
      const age = Math.max(0, (Number(raw.time) || 0) - cutoff) / (24 * 60 * 60 * 1000);
      const freshness = Math.min(0.5, age / 60);
      const titleHit =
        Number.isInteger(raw.hitStart) && raw.hitStart >= 0
          ? { start: raw.hitStart, end: raw.hitEnd }
          : hitRange(title, terms);
      rows.push({
        ...raw,
        type,
        sourceScore,
        textScore,
        rankScore: Number((textScore * 4 + sourceScore + freshness).toFixed(3)),
        why: [...new Set(why)].slice(0, 4),
        hitStart: titleHit ? titleHit.start : -1,
        hitEnd: titleHit ? titleHit.end : -1,
      });
    }
    rows.sort(
      (a, b) =>
        b.rankScore - a.rankScore ||
        b.sourceScore - a.sourceScore ||
        (Number(b.time) || 0) - (Number(a.time) || 0),
    );
    return rows;
  }

  function mapLibrarySearchItems(result) {
    if (!result || result.ok === false || !Array.isArray(result.items)) return [];
    return result.items.map((item) => {
      const isNote = item.type === 'note';
      return {
        type: isNote ? 'note' : 'library',
        paperId: String(item.paperId || item.refId || ''),
        noteId: isNote ? String(item.noteId || item.refId || '') : '',
        anchor: String(item.anchor || ''),
        title: String(item.title || '未命名文献'),
        snippet: String(item.snippet || ''),
        why: Array.isArray(item.why) ? item.why : [],
        sourceScore: Number(item.sourceScore) || 0,
        hitStart: -1,
        hitEnd: -1,
        score: Number(item.score) || 0,
        time: Number(item.at) || 0,
      };
    });
  }

  return {
    buildLocalSearchIndex,
    searchLocalIndex,
    rankCrossSource,
    mapLibrarySearchItems,
    SOURCE_SCORES,
  };
});
