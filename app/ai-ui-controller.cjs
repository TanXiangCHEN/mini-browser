/**
 * AI 侧栏与工作区 DOM 控制器。依赖全部注入，不直接读取 app.js 的局部状态。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_AI_UI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createAiUiController(deps) {
    let workspaceSequence = 0;
    // Task 9：显式勾选集合只存在于当前控制器；未勾选页面不会进入任何读取路径。
    let compareSelected = new Set();
    let comparePreview = null;

    function currentSideMode() {
      return deps.sideModel.effectiveSideMode(deps.getStoredSideMode(), deps.isOpen());
    }

    function applySideMode() {
      const current = currentSideMode();
      const main = deps.document.querySelector('#chatSide .ai-main');
      if (main) main.dataset.aiSide = current;
      const button = deps.getElement('aiSideMode');
      if (button) {
        const preview = current === 'preview';
        button.setAttribute('aria-pressed', preview ? 'true' : 'false');
        button.title = preview ? '切回完整对话（显示消息流）' : '切到侧栏预览（收起消息流）';
      }
      return current;
    }

    function setSideMode(mode) {
      if (!deps.sideModel.MODES.includes(mode)) return currentSideMode();
      if (mode === 'collapsed') {
        deps.setStoredSideMode('work');
        deps.closeChat();
        return 'collapsed';
      }
      deps.setStoredSideMode(mode);
      if (!deps.isOpen()) {
        deps.openChat();
        return currentSideMode();
      }
      return applySideMode();
    }

    function bindSideControls() {
      const side = deps.getElement('chatSide');
      if (!side || side.dataset.sideCtl === '1') return;
      side.dataset.sideCtl = '1';
      side.addEventListener('click', (event) => {
        const compare =
          event.target && event.target.closest
            ? event.target.closest('[data-ai-compare-act]')
            : null;
        if (compare) {
          handleCompareAction(compare.getAttribute('data-ai-compare-act'));
          return;
        }
        const element =
          event.target && event.target.closest ? event.target.closest('[data-ai-side-act]') : null;
        if (!element) return;
        const action = element.getAttribute('data-ai-side-act');
        if (action === 'toggle') {
          setSideMode(deps.sideModel.nextAiSideMode(deps.getStoredSideMode(), 'toggle'));
        } else if (action === 'compare') {
          void runCompare();
        }
      });
    }

    function setWorkspaceView(view) {
      const next = deps.sideModel.normalizeWorkspaceView(view);
      deps.setWorkspaceView(next);
      deps.document.querySelectorAll('.ai-shell').forEach((shell) => {
        shell.dataset.aiWorkspace = next;
      });
      deps.document.querySelectorAll('.ai-workspace-tab[data-ai-workspace]').forEach((button) => {
        const active = button.dataset.aiWorkspace === next;
        button.classList.toggle('on', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      const names = [
        'aiHistoryTabs',
        'aiHistoryTools',
        'aiHistoryScope',
        'aiHistoryList',
        'aiHistoryFoot',
        'aiGroupList',
        'aiGroupFoot',
        'aiHistoryHeading',
      ];
      const elements = Object.fromEntries(names.map((name) => [name, deps.getElement(name)]));
      const showChat = next === 'chat';
      const showGroups = next === 'groups';
      const showWorkspace = next === 'workspace';
      for (const name of names.slice(0, 5)) {
        const element = elements[name];
        if (element) element.hidden = !showChat;
      }
      for (const name of ['aiGroupList', 'aiGroupFoot']) {
        const element = elements[name];
        if (element) element.hidden = !showGroups;
      }
      if (elements.aiHistoryHeading) {
        elements.aiHistoryHeading.textContent = showChat
          ? '会话'
          : showGroups
            ? 'AI 项目群'
            : '工作区';
      }
      const groupsHost = deps.getElement('aiGroupsHost');
      if (groupsHost) groupsHost.hidden = !showGroups;
      const workspaceHost = deps.getElement('aiWsHost');
      if (workspaceHost) workspaceHost.hidden = !showWorkspace;
      deps.syncSegInk(deps.document.querySelector('.ai-workspace-switch'));
      deps.replayFade(
        showChat
          ? deps.document.querySelector('.ai-main')
          : showGroups
            ? groupsHost
            : workspaceHost,
      );
      if (showGroups) {
        deps.renderGroupList();
        deps.renderGroupsWorkspace();
      } else if (showWorkspace) {
        void renderWorkspace();
      } else {
        deps.renderConversationBar();
        void deps.renderCliPanel();
      }
    }

    async function renderWorkspace() {
      const body = deps.getElement('aiWsBody');
      if (!body) return;
      const sequence = ++workspaceSequence;
      const { library, convs, assets } = await deps.workspaceModel.loadSources(deps.getOmnibox());
      if (sequence !== workspaceSequence) return;
      const state = deps.getState();
      const data = deps.workspaceModel.buildWorkspaceRows(
        { tabs: state.tabs, groups: state.groups, library, convs, assets },
        { statusLabels: deps.getTaskStatusLabels() },
      );
      body.innerHTML = deps.workspaceModel.buildWorkspaceHtml(
        data,
        deps.escapeHtml,
        deps.formatTime,
      );
      bindWorkspaceActions();
    }

    function bindWorkspaceActions() {
      const host = deps.getElement('aiWsHost');
      if (!host || host.dataset.wsCtl === '1') return;
      host.dataset.wsCtl = '1';
      host.addEventListener('click', (event) => {
        const element =
          event.target && event.target.closest ? event.target.closest('[data-ws-act]') : null;
        if (!element) return;
        const action = element.getAttribute('data-ws-act');
        const id = element.getAttribute('data-ws-id') || '';
        if (action === 'group') {
          deps.openGroup(id);
        } else if (action === 'paper') {
          deps.openPaper(id);
        } else if (action === 'conv') {
          setWorkspaceView('chat');
          deps.openConversation(id);
        } else if (action === 'asset') {
          deps.openAssets();
        }
      });
    }

    function ensureComparePanel() {
      const side = deps.getElement('chatSide');
      if (!side) return null;
      let panel = deps.document.getElementById('aiComparePanel');
      if (panel) return panel;
      panel = deps.document.createElement('div');
      panel.className = 'ai-compare-panel';
      panel.id = 'aiComparePanel';
      panel.hidden = true;
      const head = deps.document.createElement('div');
      head.className = 'ai-compare__head';
      const title = deps.document.createElement('strong');
      title.textContent = '选择要对比的标签（2–4 个）';
      head.appendChild(title);
      const close = deps.document.createElement('button');
      close.type = 'button';
      close.className = 'ai-compare__close';
      close.setAttribute('data-ai-compare-act', 'cancel');
      close.setAttribute('aria-label', '关闭对比选择');
      close.textContent = '×';
      head.appendChild(close);
      const list = deps.document.createElement('div');
      list.className = 'ai-compare__list';
      list.id = 'aiCompareList';
      const preview = deps.document.createElement('div');
      preview.className = 'ai-compare__preview';
      preview.id = 'aiComparePreview';
      preview.hidden = true;
      const actions = deps.document.createElement('div');
      actions.className = 'ai-compare__actions';
      for (const [act, label, disabled] of [
        ['read', '读取并预览', false],
        ['send', '确认发送', true],
        ['cancel', '取消', false],
      ]) {
        const button = deps.document.createElement('button');
        button.type = 'button';
        button.className = act === 'send' ? 'btn primary' : 'btn ghost';
        button.setAttribute('data-ai-compare-act', act);
        button.textContent = label;
        button.disabled = disabled;
        actions.appendChild(button);
      }
      const note = deps.document.createElement('p');
      note.className = 'ai-compare__note';
      note.id = 'aiCompareNote';
      note.setAttribute('aria-live', 'polite');
      panel.append(head, list, preview, actions, note);
      side.appendChild(panel);
      panel.addEventListener('change', (event) => {
        const input = event.target;
        if (!input || !input.matches || !input.matches('[data-ai-compare-id]')) return;
        const id = String(input.getAttribute('data-ai-compare-id') || '');
        const max = Number(deps.sideModel.MAX_COMPARE_PAGES) || 4;
        if (input.checked && compareSelected.size >= max) {
          input.checked = false;
          updateCompareNote('最多勾选 ' + max + ' 个标签。');
          return;
        }
        if (input.checked) compareSelected.add(id);
        else compareSelected.delete(id);
        updateCompareNote(
          '已勾选 ' + compareSelected.size + ' 个；只读取勾选页面，未勾选页面不会进入上下文。',
        );
      });
      return panel;
    }

    function updateCompareNote(text) {
      const note = deps.document.getElementById('aiCompareNote');
      if (note) note.textContent = String(text || '');
    }

    function closeComparePanel() {
      const panel = deps.document.getElementById('aiComparePanel');
      if (panel) panel.hidden = true;
      compareSelected = new Set();
      comparePreview = null;
    }

    function runCompare() {
      const candidates = deps.sideModel.listComparisonCandidates(deps.getState().tabs);
      if (candidates.length < 2) {
        deps.toast('至少打开两个可对比的网页标签');
        return;
      }
      if (deps.isRunning()) {
        deps.toast('正在回答，稍后再对比');
        return;
      }
      const panel = ensureComparePanel();
      if (!panel) return;
      compareSelected = new Set();
      comparePreview = null;
      const list = deps.document.getElementById('aiCompareList');
      const preview = deps.document.getElementById('aiComparePreview');
      if (preview) {
        preview.hidden = true;
        preview.replaceChildren();
      }
      if (list) {
        list.replaceChildren();
        for (const candidate of candidates) {
          const label = deps.document.createElement('label');
          label.className = 'ai-compare__item';
          const input = deps.document.createElement('input');
          input.type = 'checkbox';
          input.setAttribute('data-ai-compare-id', candidate.tabId);
          const text = deps.document.createElement('span');
          text.textContent = candidate.title + ' — ' + candidate.host;
          label.append(input, text);
          list.appendChild(label);
        }
      }
      panel.querySelector('[data-ai-compare-act="send"]').disabled = true;
      panel.hidden = false;
      updateCompareNote('勾选后先「读取并预览」，确认范围再发送；无痕标签不会出现在这里。');
    }

    async function readCompareContexts() {
      const pages = deps.sideModel.selectComparisonPages(
        deps.getState().tabs,
        Array.from(compareSelected),
      );
      if (pages.length < 2) {
        deps.toast('请先勾选至少两个标签');
        return;
      }
      const omni = deps.getOmnibox();
      if (!omni || typeof omni.extractTabContext !== 'function') {
        updateCompareNote('当前环境不支持按标签读取正文，未读取任何页面。');
        return;
      }
      updateCompareNote('正在读取已勾选的 ' + pages.length + ' 个页面…');
      const maxChars = deps.sideModel.TAB_CONTEXT_CHARS;
      const results = await Promise.all(
        pages.map(async (page) => {
          try {
            const ctx = await omni.extractTabContext({
              tabId: page.tabId,
              expectedUrl: page.url,
              maxChars,
            });
            return { ...(ctx || {}), tabId: page.tabId, title: page.title, url: page.url };
          } catch (error) {
            return {
              ok: false,
              tabId: page.tabId,
              title: page.title,
              url: page.url,
              reason: String((error && error.message) || 'read-failed'),
            };
          }
        }),
      );
      comparePreview = deps.sideModel.buildComparisonPreview(pages, results, maxChars);
      renderComparePreview(comparePreview);
    }

    function renderComparePreview(preview) {
      const node = deps.document.getElementById('aiComparePreview');
      if (!node) return;
      node.replaceChildren();
      const summary = deps.document.createElement('p');
      summary.textContent =
        '待发送：' +
        preview.okCount +
        '/' +
        preview.pages.length +
        ' 页 · ' +
        preview.totalChars +
        ' 字 · 约 ' +
        preview.estimatedTokens +
        ' tokens · 引文 ' +
        preview.citations
          .filter((item) => item.ok)
          .map((item) => '[' + item.index + ']')
          .join(' ');
      node.appendChild(summary);
      preview.pages.forEach((page, index) => {
        const row = deps.document.createElement('div');
        row.className = 'ai-compare__page';
        const name = deps.document.createElement('span');
        name.textContent = '[' + (index + 1) + '] ' + page.title;
        const meta = deps.document.createElement('span');
        meta.textContent = page.ok ? page.chars + ' 字' : '读取失败：' + page.reason;
        row.append(name, meta);
        node.appendChild(row);
      });
      const privacy = deps.document.createElement('p');
      privacy.textContent = preview.privacy;
      node.appendChild(privacy);
      const panel = deps.document.getElementById('aiComparePanel');
      if (panel) panel.querySelector('[data-ai-compare-act="send"]').disabled = preview.okCount < 2;
      updateCompareNote(
        preview.failed.length
          ? '以下页面未读取：' + preview.failed.map((item) => item.title).join('、')
          : '范围确认无误后再发送。',
      );
    }

    async function sendCompare() {
      if (!comparePreview || comparePreview.okCount < 2) {
        deps.toast('至少需要两个页面读取成功才能发送');
        return;
      }
      const prompt = deps.sideModel.buildComparisonPrompt(comparePreview);
      setSideMode('work');
      const input = deps.getElement('aiChatInput');
      if (!input) return;
      input.value = prompt;
      input.focus();
      closeComparePanel();
      void deps.sendCurrent();
    }

    function handleCompareAction(action) {
      if (action === 'read') void readCompareContexts();
      else if (action === 'send') void sendCompare();
      else if (action === 'cancel') closeComparePanel();
    }

    return {
      currentSideMode,
      applySideMode,
      setSideMode,
      bindSideControls,
      setWorkspaceView,
      renderWorkspace,
      bindWorkspaceActions,
      runCompare,
      openComparePicker: runCompare,
    };
  }

  return { createAiUiController };
});
