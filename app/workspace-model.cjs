/**
 * AI 工作区五桶聚合模型。纯数据与 HTML 片段生成，不读取全局 state / DOM。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_WORKSPACE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LIMIT = 3;
  const SECTIONS = Object.freeze([
    { key: 'groups', title: '标签组', hint: '本机标签分组', empty: '还没有标签组' },
    { key: 'library', title: '资料', hint: '本地文献库', empty: '文献库还是空的' },
    { key: 'notes', title: '笔记', hint: '文献笔记归属（不读正文）', empty: '还没有文献笔记' },
    { key: 'tasks', title: '任务', hint: '本机会话与状态', empty: '还没有任务' },
    { key: 'outputs', title: '输出', hint: '产物与文档', empty: '还没有产物' },
  ]);

  function metaLine(parts, limit = 14) {
    return (Array.isArray(parts) ? parts : [])
      .map((part) => String(part == null ? '' : part).trim())
      .filter(Boolean)
      .map((part) => (part.length > limit ? part.slice(0, limit) + '…' : part))
      .join(' · ');
  }

  function groupRows(tabs, groups) {
    const counts = new Map();
    for (const tab of tabs) {
      if (tab && tab.groupId) counts.set(tab.groupId, (counts.get(tab.groupId) || 0) + 1);
    }
    return groups
      .filter((group) => group && group.id)
      .map((group) => {
        const first = tabs.find((tab) => tab && tab.groupId === group.id);
        return {
          id: String(group.id),
          act: 'group',
          title: group.name || '未命名分组',
          meta:
            (counts.get(group.id) || 0) +
            ' 个标签' +
            (first && first.title ? ' · ' + first.title : ''),
          time: 0,
        };
      });
  }

  function libraryRows(library) {
    const items = Array.isArray(library && library.items) ? library.items : [];
    return items
      .filter((paper) => paper && paper.id)
      .map((paper) => ({
        id: String(paper.id),
        act: 'paper',
        title: paper.title || paper.identifier || '未命名文献',
        meta: metaLine([paper.year ? String(paper.year) : '', (paper.tags || [])[0] || '文献']),
        time: Number(paper.added_at || paper.addedAt || 0),
      }));
  }

  function noteRows(library) {
    const items = Array.isArray(library && library.items) ? library.items : [];
    return items
      .filter((paper) => paper && paper.id && Number(paper.noteCount) > 0)
      .map((paper) => ({
        id: String(paper.id),
        act: 'paper',
        title: paper.title || paper.identifier || '未命名文献',
        meta: metaLine([Number(paper.noteCount) + ' 条笔记', (paper.tags || [])[0]]),
        time: Number(paper.updated_at || paper.updatedAt || 0),
      }));
  }

  function taskRows(conversations, statusLabels) {
    const list = Array.isArray(conversations && conversations.conversations)
      ? conversations.conversations
      : [];
    return list
      .filter((conversation) => conversation && conversation.id)
      .map((conversation) => ({
        id: String(conversation.id),
        act: 'conv',
        title: conversation.title || '未命名对话',
        meta: metaLine([
          '对话',
          statusLabels[conversation.status] || '',
          conversation.taskGroup,
          conversation.workspaceName,
        ]),
        time: Number(conversation.lastViewedAt || conversation.updatedAt || 0),
      }));
  }

  function outputRows(assets) {
    const items = Array.isArray(assets && assets.items) ? assets.items : [];
    return items
      .filter(
        (asset) => asset && asset.id && (asset.source === 'workbench' || asset.source === 'doc'),
      )
      .map((asset) => ({
        id: String(asset.id),
        act: 'asset',
        title: asset.title || '未命名产物',
        meta: metaLine([asset.label, asset.sourceLabel]),
        time: Number(asset.updatedAt || 0),
      }));
  }

  function buildWorkspaceRows(input, options) {
    const source = input || {};
    const tabs = Array.isArray(source.tabs) ? source.tabs : [];
    const groups = Array.isArray(source.groups) ? source.groups : [];
    const library = source.library;
    const convs = source.convs;
    const assets = source.assets;
    const statusLabels = (options && options.statusLabels) || {};
    const rows = {
      groups: groupRows(tabs, groups),
      library: libraryRows(library),
      notes: noteRows(library),
      tasks: taskRows(convs, statusLabels),
      outputs: outputRows(assets),
    };
    const failed = {
      groups: false,
      library: !library || library.ok === false,
      notes: !library || library.ok === false,
      tasks: !convs || convs.ok === false,
      outputs: !assets || assets.ok === false,
    };
    const totals = {
      library: Number(library && library.total) || rows.library.length,
      notes: Number(library && library.stats && library.stats.notes) || rows.notes.length,
      tasks: rows.tasks.length,
      outputs: rows.outputs.length,
    };
    return {
      groups: rows.groups.slice(0, LIMIT),
      library: rows.library.slice(0, LIMIT),
      notes: rows.notes.slice(0, LIMIT),
      tasks: rows.tasks.slice(0, LIMIT),
      outputs: rows.outputs.slice(0, LIMIT),
      failed,
      totals,
    };
  }

  function defaultFormatTime(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const pad = (value) => String(value).padStart(2, '0');
    const hm = pad(date.getHours()) + ':' + pad(date.getMinutes());
    if (date.toDateString() === now.toDateString()) return hm;
    if (date.getFullYear() === now.getFullYear()) {
      return date.getMonth() + 1 + '-' + pad(date.getDate()) + ' ' + hm;
    }
    return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function sectionHtml(section, rows, failed, escapeHtml, formatTime = defaultFormatTime) {
    const head =
      '<div class="ws-agg__head"><b>' +
      escapeHtml(section.title) +
      '</b><span class="ws-agg__n">' +
      (failed ? '—' : String(rows.length)) +
      '</span><span class="ws-agg__hint">' +
      escapeHtml(section.hint) +
      '</span></div>';
    if (failed) {
      return (
        '<section class="ws-agg__sec" data-ws-sec="' +
        section.key +
        '">' +
        head +
        '<div class="ws-agg__empty">读取失败（本机通道不可用，其他分区不受影响）</div></section>'
      );
    }
    if (!rows.length) {
      return (
        '<section class="ws-agg__sec" data-ws-sec="' +
        section.key +
        '">' +
        head +
        '<div class="ws-agg__empty">' +
        escapeHtml(section.empty) +
        '</div></section>'
      );
    }
    return (
      '<section class="ws-agg__sec" data-ws-sec="' +
      section.key +
      '">' +
      head +
      '<div class="lb__recent ws-agg__rows">' +
      rows
        .map(
          (row) =>
            '<button class="lb__rec" type="button" data-ws-act="' +
            escapeHtml(row.act) +
            '" data-ws-id="' +
            escapeHtml(row.id) +
            '" title="' +
            escapeHtml(row.title) +
            '">' +
            '<span class="rr-main"><span class="rr-t">' +
            escapeHtml(row.title) +
            '</span><span class="rr-u">' +
            escapeHtml(row.meta) +
            '</span></span><span class="rr-time">' +
            (row.time ? escapeHtml(formatTime(row.time)) : '') +
            '</span></button>',
        )
        .join('') +
      '</div></section>'
    );
  }

  async function loadSources(omnibox) {
    const omni = omnibox || {};
    const libraryPromise =
      typeof omni.libraryList === 'function'
        ? Promise.resolve(omni.libraryList({ limit: 200 })).catch(() => null)
        : Promise.resolve(null);
    const conversationsPromise =
      typeof omni.aiChatConvList === 'function'
        ? Promise.resolve(omni.aiChatConvList({})).catch(() => null)
        : Promise.resolve(null);
    const assetsPromise =
      typeof omni.aiChatAssetList === 'function'
        ? Promise.resolve(omni.aiChatAssetList()).catch(() => null)
        : Promise.resolve(null);
    const [library, convs, assets] = await Promise.all([
      libraryPromise,
      conversationsPromise,
      assetsPromise,
    ]);
    return { library, convs, assets };
  }

  function buildWorkspaceHtml(data, escapeHtml, formatTime = defaultFormatTime) {
    const totalOf = (key) => (data.failed[key] ? '—' : String(data.totals[key]));
    return (
      '<div class="ws-agg">' +
      '<div class="ws-agg__bar">' +
      '<span class="ws-agg__sum">资料 ' +
      totalOf('library') +
      ' · 笔记 ' +
      totalOf('notes') +
      ' · 任务 ' +
      totalOf('tasks') +
      ' · 输出 ' +
      totalOf('outputs') +
      '</span>' +
      '<span class="ws-agg__note">只读汇总 · 正文与文件请打开原处</span>' +
      '</div>' +
      '<div class="ws-agg__grid">' +
      SECTIONS.map((section) =>
        sectionHtml(
          section,
          data[section.key] || [],
          data.failed[section.key],
          escapeHtml,
          formatTime,
        ),
      ).join('') +
      '</div></div>'
    );
  }

  return {
    LIMIT,
    SECTIONS,
    metaLine,
    buildWorkspaceRows,
    sectionHtml,
    loadSources,
    buildWorkspaceHtml,
  };
});
