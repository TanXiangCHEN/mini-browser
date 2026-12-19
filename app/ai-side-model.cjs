/* global URL */
/**
 * AI 侧栏与工作区视图状态机。纯函数，不碰 DOM 或 IPC。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_AI_SIDE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MODES = Object.freeze(['collapsed', 'preview', 'work']);

  function normalizeSideMode(value, fallback = 'work') {
    return MODES.includes(value) ? value : MODES.includes(fallback) ? fallback : 'work';
  }

  function effectiveSideMode(storedMode, open) {
    return open ? normalizeSideMode(storedMode) : 'collapsed';
  }

  function nextAiSideMode(current, action) {
    const mode = normalizeSideMode(current);
    if (action === 'toggle') return mode === 'preview' ? 'work' : 'preview';
    if (action === 'open') return mode === 'collapsed' ? 'work' : mode;
    if (action === 'close') return 'collapsed';
    return normalizeSideMode(action, mode);
  }

  function normalizeWorkspaceView(value) {
    return value === 'groups' ? 'groups' : value === 'workspace' ? 'workspace' : 'chat';
  }

  const MAX_COMPARE_PAGES = 4;
  const TAB_CONTEXT_CHARS = 12000;

  function fallbackHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '') || String(url || '');
    } catch (_) {
      return String(url || '');
    }
  }

  function isComparisonCandidate(tab) {
    if (!tab || tab.kind !== 'page') return false;
    const url = String(tab.url || '');
    if (!url || url === 'about:blank') return false;
    if (tab.incognito === true || tab.private === true || tab.hidden === true) return false;
    return /^(https?:|file:)/i.test(url);
  }

  /** 勾选清单只给 UI 用；无痕 / 隐藏 / 起始页一律不出现，更不会被读正文。 */
  function listComparisonCandidates(tabs, { max = MAX_COMPARE_PAGES } = {}) {
    return (Array.isArray(tabs) ? tabs : [])
      .filter(isComparisonCandidate)
      .slice(0, Math.max(0, Math.min(MAX_COMPARE_PAGES, Number(max) || MAX_COMPARE_PAGES)))
      .map((tab) => ({
        tabId: String(tab.id),
        title: String(tab.title || fallbackHost(tab.url)),
        url: String(tab.url),
        host: fallbackHost(tab.url),
        active: tab.active === true,
      }));
  }

  /** 只把用户勾选的 tabId 投影成对比页；未勾选的标签根本不进入这段流程。 */
  function selectComparisonPages(tabs, selectedIds = [], max = MAX_COMPARE_PAGES) {
    const candidates = listComparisonCandidates(tabs, { max: Number.MAX_SAFE_INTEGER });
    const wanted = new Set((Array.isArray(selectedIds) ? selectedIds : []).map(String));
    return candidates
      .filter((page) => wanted.has(page.tabId))
      .slice(0, Math.max(0, Math.min(MAX_COMPARE_PAGES, Number(max) || MAX_COMPARE_PAGES)));
  }

  /** 中文约 2 字 1 token、英文约 4 字符 1 token；只做展示估算，不假装精确计费。 */
  function estimateTokens(text) {
    const value = String(text || '');
    const cjk = (value.match(/[\u3400-\u9fff]/g) || []).length;
    const rest = Math.max(0, value.length - cjk);
    return Math.ceil(cjk / 2 + rest / 4);
  }

  /** 发送前预览：页面清单 / 每页字符数 / 估算 token / 引文编号 / 隐私提示。 */
  function buildComparisonPreview(pages, contexts = [], maxChars = TAB_CONTEXT_CHARS) {
    const limit = Math.max(1, Math.min(TAB_CONTEXT_CHARS, Number(maxChars) || TAB_CONTEXT_CHARS));
    const byId = new Map();
    for (const item of Array.isArray(contexts) ? contexts : []) {
      if (item && item.tabId != null) byId.set(String(item.tabId), item);
    }
    const rows = (Array.isArray(pages) ? pages : []).map((page) => {
      const ctx = byId.get(String(page.tabId || page.id));
      const text = ctx && ctx.ok === true ? String(ctx.text || '').slice(0, limit) : '';
      return {
        tabId: String(page.tabId || page.id || ''),
        title: String(page.title || fallbackHost(page.url)),
        url: String(page.url || ''),
        chars: text.length,
        ok: Boolean(ctx && ctx.ok === true),
        reason: ctx && ctx.ok !== true ? String(ctx.reason || 'read-failed') : '',
        text,
      };
    });
    const totalChars = rows.reduce((n, row) => n + row.chars, 0);
    return {
      pages: rows.map(({ text, ...row }) => row),
      texts: rows.map((row) => row.text),
      estimatedTokens: estimateTokens(rows.map((row) => row.text).join('')),
      citations: rows.map((row, index) => ({
        index: index + 1,
        tabId: row.tabId,
        title: row.title,
        url: row.url,
        ok: row.ok,
      })),
      failed: rows
        .filter((row) => !row.ok)
        .map((row) => ({ tabId: row.tabId, title: row.title, reason: row.reason })),
      okCount: rows.filter((row) => row.ok).length,
      totalChars,
      privacy:
        '仅读取你勾选的 ' +
        rows.length +
        ' 个标签正文（每页上限 ' +
        limit +
        ' 字）；无痕、隐藏与未勾选页面不会被读取，正文不落盘，发送由你确认。',
    };
  }

  function buildComparisonPrompt(preview, hostOf = fallbackHost) {
    const data = preview && Array.isArray(preview.pages) ? preview : { pages: preview || [] };
    const lines = data.pages.map((page, index) => {
      const body = Array.isArray(data.texts) ? String(data.texts[index] || '') : '';
      const label = page.title || hostOf(page.url);
      const text = body || '（读取失败：' + (page.reason || '未知原因') + '）';
      return (
        '[' +
        (index + 1) +
        '] ' +
        label +
        ' — ' +
        (page.url || '') +
        '\n正文（' +
        Number(page.chars || body.length) +
        ' 字）：' +
        text
      );
    });
    return (
      '对比下面这些你显式勾选的标签页：\n' +
      lines.join('\n\n') +
      '\n\n引用规则：用 [1] / [2] 标注来源页；没有正文或信息不足的页面直接说明不确定，不得编造。\n' +
      '隐私边界：' +
      (data.privacy || '只读取勾选页面，未勾选页面未被读取。')
    );
  }

  return {
    MODES,
    MAX_COMPARE_PAGES,
    TAB_CONTEXT_CHARS,
    normalizeSideMode,
    effectiveSideMode,
    nextAiSideMode,
    normalizeWorkspaceView,
    isComparisonCandidate,
    listComparisonCandidates,
    selectComparisonPages,
    estimateTokens,
    buildComparisonPreview,
    buildComparisonPrompt,
  };
});
