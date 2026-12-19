/**
 * 工作模式控制面视图控制器（Task 13）。
 *
 * 四区：任务启动 / 执行过程 / 变更与验证 / 审计与接管。
 * 只通过 preload 的 ai 域调用工作能力；所有模型与工具文本一律转义后再进 DOM。
 * 依赖全部注入（document / omni / model），方便 happy-dom 单测。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_WORK_MODE_VIEW = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createWorkModeController(deps = {}) {
    const doc =
      deps.document ||
      (typeof globalThis !== 'undefined' && globalThis.document ? globalThis.document : null);
    const omni = deps.omni || {};
    const model =
      deps.model || (typeof globalThis !== 'undefined' ? globalThis.MB_WORK_MODE_MODEL : null);
    const toast = typeof deps.onToast === 'function' ? deps.onToast : () => {};
    if (!doc) throw new Error('work-mode-view 需要 document');
    if (!model) throw new Error('work-mode-view 需要 work-mode-model');

    let rootEl = null;
    let bound = false;
    let unsubscribe = null;
    const state = {
      runtimeEnabled: false,
      capability: deps.capability || null,
      goal: '',
      config: {
        sandbox: 'workspace-write',
        approval: 'on-risk',
        network: 'off',
        desktop: 'off',
        reasoning: 'auto',
      },
      view: null,
      trace: [],
      approvals: [],
      runId: '',
    };

    function aiApi() {
      return omni && typeof omni === 'object' && omni.ai && typeof omni.ai === 'object'
        ? omni.ai
        : {};
    }

    function choices() {
      return model.projectConfigChoices(state.config, state.capability);
    }

    function currentView() {
      const base = state.view ? model.projectWorkState(state.view) : model.projectWorkState({});
      const pending = state.approvals.map((item) => model.projectApproval(item)).filter(Boolean);
      return {
        ...base,
        runId: state.runId || base.runId,
        pendingApprovals: pending,
        controls: {
          ...base.controls,
          canApprove: pending.length > 0,
        },
      };
    }

    function warningsHtml(list) {
      if (!list || !list.length) return '';
      return (
        '<ul class="wm-warnings">' +
        list
          .map(
            (w) =>
              '<li class="wm-warning wm-warning--' +
              escapeHtml(w.level || 'medium') +
              '">' +
              escapeHtml(w.text) +
              '</li>',
          )
          .join('') +
        '</ul>'
      );
    }

    function startRegionHtml(picked) {
      const groups = picked.groups
        .map((group) => {
          const options = group.options
            .map((option) => {
              const selected = option.value === group.value ? ' selected' : '';
              const disabled = option.disabled ? ' disabled' : '';
              const title = option.disabled
                ? ' title="' + escapeHtml(option.disabledReason || '') + '"'
                : '';
              return (
                '<option value="' +
                escapeHtml(option.value) +
                '"' +
                selected +
                disabled +
                title +
                '>' +
                escapeHtml(option.label) +
                '</option>'
              );
            })
            .join('');
          return (
            '<label class="wm-field"><span>' +
            escapeHtml(group.label) +
            '</span><select data-work-config="' +
            escapeHtml(group.key) +
            '" aria-label="' +
            escapeHtml(group.label) +
            '">' +
            options +
            '</select></label>'
          );
        })
        .join('');
      const compat = picked.compatibility;
      const budget = picked.budget;
      const budgetText = budget
        ? '预算：最多 ' +
          budget.rounds +
          ' 轮 · 上下文 ' +
          budget.contextLines +
          ' 行 · 超时 ' +
          Math.round(budget.timeoutMs / 1000) +
          ' 秒'
        : '预算：由任务复杂度自动选择';
      const errors = picked.errors.length
        ? '<p class="wm-error" data-work-config-error>' + escapeHtml(picked.errors[0].text) + '</p>'
        : '';
      return (
        '<section class="wm-region wm-start" data-work-region="start" aria-label="任务启动">' +
        '<h4>任务启动</h4>' +
        '<label class="wm-field wm-goal"><span>目标</span>' +
        '<textarea data-work-field="goal" rows="3" placeholder="描述要完成的任务，例如：定位并修复失败的单元测试">' +
        escapeHtml(state.goal) +
        '</textarea></label>' +
        '<div class="wm-config">' +
        groups +
        '</div>' +
        '<p class="wm-compat" data-work-compat>' +
        escapeHtml(compat.label) +
        ' · ' +
        escapeHtml(compat.detail) +
        '</p>' +
        '<p class="wm-budget" data-work-budget>' +
        escapeHtml(budgetText) +
        '</p>' +
        errors +
        warningsHtml(picked.warnings) +
        '<button class="wm-btn wm-btn--primary" type="button" data-work-action="start"' +
        (picked.ok ? '' : ' disabled') +
        '>开始任务</button>' +
        '</section>'
      );
    }

    function processRegionHtml(view) {
      const plan = view.plan.length
        ? '<ol class="wm-plan">' +
          view.plan
            .map(
              (step) =>
                '<li class="wm-plan__step wm-plan__step--' +
                escapeHtml(step.state) +
                '">' +
                escapeHtml(step.text) +
                '</li>',
            )
            .join('') +
          '</ol>'
        : '<p class="wm-empty">还没有计划步骤</p>';
      const trace = state.trace.length
        ? '<ul class="wm-trace">' +
          state.trace
            .map((entry) => '<li class="wm-trace__item">' + escapeHtml(entry.text) + '</li>')
            .join('') +
          '</ul>'
        : '<p class="wm-empty">还没有工具动作</p>';
      const c = view.controls;
      return (
        '<section class="wm-region wm-process" data-work-region="process" aria-label="执行过程">' +
        '<h4>执行过程</h4>' +
        '<div class="wm-status" data-work-status="' +
        escapeHtml(view.status) +
        '">' +
        escapeHtml(view.statusLabel) +
        (view.goal ? ' · ' + escapeHtml(view.goal) : '') +
        '</div>' +
        '<div class="wm-counts">工具 ' +
        escapeHtml(view.toolCalls) +
        ' 次 · 审批 ' +
        escapeHtml(view.approvals) +
        ' 次</div>' +
        plan +
        trace +
        '<div class="wm-controls">' +
        '<button class="wm-btn" type="button" data-work-action="pause"' +
        (c.canPause ? '' : ' disabled') +
        '>暂停</button>' +
        '<button class="wm-btn" type="button" data-work-action="resume"' +
        (c.canResume ? '' : ' disabled') +
        '>继续</button>' +
        '<button class="wm-btn wm-btn--danger" type="button" data-work-action="stop"' +
        (c.canStop ? '' : ' disabled') +
        '>停止</button>' +
        '</div>' +
        '</section>'
      );
    }

    function changesRegionHtml(view) {
      const files = view.changedFiles.length
        ? '<ul class="wm-files">' +
          view.changedFiles
            .map(
              (file) =>
                '<li class="wm-file"><span class="wm-file__tag">' +
                escapeHtml(file.changeLabel) +
                '</span><code>' +
                escapeHtml(file.path) +
                '</code></li>',
            )
            .join('') +
          '</ul>'
        : '<p class="wm-empty">还没有文件变更</p>';
      const verification = view.verification;
      const commands = verification.commands.length
        ? '<ul class="wm-verify__cmds">' +
          verification.commands
            .map(
              (cmd) =>
                '<li class="wm-verify__cmd wm-verify__cmd--' +
                (cmd.ok === true ? 'pass' : cmd.ok === false ? 'fail' : 'pending') +
                '">' +
                escapeHtml(cmd.label) +
                (cmd.ok === false ? '（退出码 ' + escapeHtml(cmd.exitCode) + '）' : '') +
                '</li>',
            )
            .join('') +
          '</ul>'
        : '';
      const risk = view.risk.length
        ? '<ul class="wm-risk">' +
          view.risk
            .map(
              (item) =>
                '<li class="wm-risk__item wm-risk__item--' +
                escapeHtml(item.level) +
                '">' +
                escapeHtml(item.label) +
                '：' +
                escapeHtml(item.text) +
                '</li>',
            )
            .join('') +
          '</ul>'
        : '';
      return (
        '<section class="wm-region wm-changes" data-work-region="changes" aria-label="变更与验证">' +
        '<h4>变更与验证</h4>' +
        files +
        '<div class="wm-verify" data-work-verification="' +
        escapeHtml(verification.status) +
        '">' +
        '<strong>' +
        escapeHtml(verification.label) +
        '</strong><span>' +
        escapeHtml(verification.summary) +
        '</span>' +
        commands +
        '</div>' +
        risk +
        '</section>'
      );
    }

    function auditRegionHtml(view) {
      const compat = model.reasoningCompatibility(state.capability);
      const approvals = view.pendingApprovals.length
        ? view.pendingApprovals
            .map(
              (item) =>
                '<div class="wm-approval" data-approval-id="' +
                escapeHtml(item.id) +
                '">' +
                '<div class="wm-approval__head"><strong>' +
                escapeHtml(item.commandText) +
                '</strong><span class="wm-approval__risk">' +
                escapeHtml(item.riskLabel) +
                '</span></div>' +
                '<p class="wm-approval__reason">' +
                escapeHtml(item.reason) +
                '</p>' +
                '<div class="wm-approval__actions">' +
                '<button class="wm-btn wm-btn--primary" type="button" data-work-action="approve" data-approval-id="' +
                escapeHtml(item.id) +
                '" data-scope="once">批准一次</button>' +
                '<button class="wm-btn" type="button" data-work-action="approve" data-approval-id="' +
                escapeHtml(item.id) +
                '" data-scope="session">本会话允许</button>' +
                '<button class="wm-btn wm-btn--danger" type="button" data-work-action="reject" data-approval-id="' +
                escapeHtml(item.id) +
                '">拒绝</button>' +
                '</div></div>',
            )
            .join('')
        : '<p class="wm-empty">没有待确认动作</p>';
      return (
        '<section class="wm-region wm-audit" data-work-region="audit" aria-label="审计与接管">' +
        '<h4>审计与接管</h4>' +
        '<div class="wm-audit__row"><span>隔离状态</span><strong data-work-isolation="' +
        escapeHtml(view.sandbox.isolation) +
        '">' +
        escapeHtml(view.sandbox.isolationLabel) +
        '</strong></div>' +
        '<div class="wm-audit__row"><span>沙箱</span><strong>' +
        escapeHtml(view.sandbox.label) +
        '</strong></div>' +
        '<div class="wm-audit__row"><span>推理强度</span><strong>' +
        escapeHtml(view.reasoning.label) +
        '</strong></div>' +
        '<p class="wm-compat" data-work-reasoning-compat>' +
        escapeHtml(compat.label) +
        '</p>' +
        '<div class="wm-approvals">' +
        approvals +
        '</div>' +
        '<button class="wm-btn" type="button" data-work-action="rollback"' +
        (view.controls.canRollback ? '' : ' disabled') +
        '>回滚本次改动</button>' +
        '</section>'
      );
    }

    function render() {
      if (!rootEl) return;
      rootEl.setAttribute('data-work-mode', state.runtimeEnabled ? 'v2' : 'legacy');
      if (!state.runtimeEnabled) {
        rootEl.innerHTML =
          '<div class="wm-legacy" data-work-legacy>工作运行时 V2 未开启：沿用原有工作模式开关与确认卡。</div>';
        return;
      }
      const picked = choices();
      const view = currentView();
      rootEl.innerHTML =
        '<div class="wm-panel">' +
        startRegionHtml(picked) +
        processRegionHtml(view) +
        changesRegionHtml(view) +
        auditRegionHtml(view) +
        '</div>';
    }

    function applyState(runState) {
      state.view = runState && typeof runState === 'object' ? runState : {};
      if (state.view.runId) state.runId = String(state.view.runId);
      if (Array.isArray(state.view.pending)) {
        state.approvals = state.view.pending.slice();
      }
      render();
      return currentView();
    }

    function handleEvent(event) {
      // cliGate 终态（确认执行完 / 被拒绝 / 过期）：撤掉对应审批卡，避免残留旧卡。
      if (
        event &&
        event.type === 'cli-confirm' &&
        (event.phase === 'done' || event.phase === 'expired') &&
        event.id
      ) {
        const key = String(event.id);
        const before = state.approvals.length;
        state.approvals = state.approvals.filter((item) => String(item.id) !== key);
        if (state.approvals.length !== before) render();
        return { kind: 'approval-resolved', id: key };
      }
      const projected = model.projectWorkEvent(event);
      const inner = event && event.type === 'work-event' && event.event ? event.event : event;
      if (projected.kind === 'trace') {
        state.trace.push(projected.entry);
        if (state.trace.length > 50) state.trace.shift();
        render();
      } else if (projected.kind === 'state') {
        // 主进程发来的是原始运行态（未投影），这里保留原始对象，渲染时再统一投影一次。
        state.view =
          inner && inner.state && typeof inner.state === 'object' ? inner.state : projected.state;
        if (state.view && state.view.runId) state.runId = String(state.view.runId);
        if (Array.isArray(state.view && state.view.pending))
          state.approvals = state.view.pending.slice();
        render();
      } else if (projected.kind === 'approval') {
        const exists = state.approvals.some((item) => item.id === projected.id);
        if (!exists && projected.id) state.approvals.push(projected);
        render();
      }
      return projected;
    }

    function setRuntimeEnabled(on) {
      state.runtimeEnabled = on === true;
      render();
      return state.runtimeEnabled;
    }

    function setCapability(capability) {
      state.capability = capability && typeof capability === 'object' ? capability : null;
      render();
    }

    async function start() {
      const goal = String(state.goal || '').trim();
      if (!goal) {
        toast('请先填写任务目标');
        return { ok: false, code: 'EMPTY_GOAL', error: '请先填写任务目标' };
      }
      const picked = choices();
      if (!picked.ok) {
        toast(picked.error);
        return { ok: false, code: picked.code, error: picked.error };
      }
      const api = aiApi();
      if (typeof api.workStart !== 'function') {
        return { ok: false, code: 'WORK_API_UNAVAILABLE', error: '当前环境不支持工作控制面' };
      }
      try {
        const result = await api.workStart({ goal, ...picked.config });
        if (result && result.ok) {
          state.runId = String(result.runId || '');
          toast('任务已启动');
        } else {
          toast((result && (result.error || result.code)) || '任务启动失败');
        }
        render();
        return result;
      } catch (error) {
        return {
          ok: false,
          code: 'WORK_START_FAILED',
          error: String(error && error.message ? error.message : error),
        };
      }
    }

    async function runAction(action) {
      const api = aiApi();
      const runId = state.runId || (state.view && state.view.runId) || '';
      const map = {
        pause: 'workPause',
        resume: 'workResume',
        stop: 'workStop',
        rollback: 'workRollback',
      };
      const name = map[action];
      if (!name || typeof api[name] !== 'function') {
        return { ok: false, code: 'WORK_API_UNAVAILABLE', error: '当前环境不支持该操作' };
      }
      if (!runId) {
        toast('当前没有运行中的任务');
        return { ok: false, code: 'NO_RUN', error: '当前没有运行中的任务' };
      }
      try {
        const result = await api[name](runId);
        if (!result || result.ok === false) {
          toast((result && (result.error || result.code)) || '操作未生效');
        }
        render();
        return result;
      } catch (error) {
        return {
          ok: false,
          code: 'WORK_ACTION_FAILED',
          error: String(error && error.message ? error.message : error),
        };
      }
    }

    async function approve(id, scope = 'once') {
      const api = aiApi();
      if (typeof api.workApprove !== 'function') {
        return { ok: false, code: 'WORK_API_UNAVAILABLE', error: '当前环境不支持该操作' };
      }
      const key = String(id || '');
      const pending = state.approvals.find((item) => String(item.id) === key) || null;
      if (!pending) return { ok: false, code: 'APPROVAL_NOT_FOUND', error: '找不到这个待确认项' };
      try {
        const result = await api.workApprove({
          id: key,
          scope: scope === 'session' ? 'session' : 'once',
          token: pending.token || '',
        });
        if (result && result.ok !== false) {
          state.approvals = state.approvals.filter((item) => String(item.id) !== key);
          render();
        } else {
          toast((result && (result.error || result.code)) || '确认未生效');
        }
        return result;
      } catch (error) {
        return {
          ok: false,
          code: 'WORK_APPROVE_FAILED',
          error: String(error && error.message ? error.message : error),
        };
      }
    }

    async function reject(id, reason = '用户拒绝') {
      const api = aiApi();
      if (typeof api.workReject !== 'function') {
        return { ok: false, code: 'WORK_API_UNAVAILABLE', error: '当前环境不支持该操作' };
      }
      const key = String(id || '');
      try {
        const result = await api.workReject({ id: key, reason: String(reason || '用户拒绝') });
        if (result && result.ok !== false) {
          state.approvals = state.approvals.filter((item) => String(item.id) !== key);
          render();
        } else {
          toast((result && (result.error || result.code)) || '拒绝未生效');
        }
        return result;
      } catch (error) {
        return {
          ok: false,
          code: 'WORK_REJECT_FAILED',
          error: String(error && error.message ? error.message : error),
        };
      }
    }

    function onClick(event) {
      const target = event && event.target;
      const btn =
        target && typeof target.closest === 'function'
          ? target.closest('[data-work-action]')
          : null;
      if (!btn) return;
      const action = btn.getAttribute('data-work-action');
      if (action === 'start') void start();
      else if (action === 'approve')
        void approve(
          btn.getAttribute('data-approval-id'),
          btn.getAttribute('data-scope') || 'once',
        );
      else if (action === 'reject') void reject(btn.getAttribute('data-approval-id'));
      else if (action) void runAction(action);
    }

    function onInput(event) {
      const target = event && event.target;
      if (!target || typeof target.getAttribute !== 'function') return;
      if (target.getAttribute('data-work-field') === 'goal') {
        state.goal = String(target.value || '');
      }
    }

    function onChange(event) {
      const target = event && event.target;
      if (!target || typeof target.getAttribute !== 'function') return;
      const key = target.getAttribute('data-work-config');
      if (!key) return;
      state.config = { ...state.config, [key]: String(target.value || '') };
      render();
    }

    function mount(root) {
      if (!root || typeof root.setAttribute !== 'function')
        throw new Error('work-mode-view 需要挂载节点');
      rootEl = root;
      if (!bound) {
        bound = true;
        rootEl.addEventListener('click', onClick);
        rootEl.addEventListener('input', onInput);
        rootEl.addEventListener('change', onChange);
      }
      render();
      return rootEl;
    }

    function subscribe() {
      const api = aiApi();
      if (unsubscribe || typeof api.onWorkEvent !== 'function') return false;
      const off = api.onWorkEvent((event) => handleEvent(event));
      unsubscribe = typeof off === 'function' ? off : null;
      return true;
    }

    function destroy() {
      if (unsubscribe) {
        try {
          unsubscribe();
        } catch {
          /* 退订失败不影响销毁 */
        }
        unsubscribe = null;
      }
      if (rootEl && bound) {
        rootEl.removeEventListener('click', onClick);
        rootEl.removeEventListener('input', onInput);
        rootEl.removeEventListener('change', onChange);
      }
      bound = false;
      rootEl = null;
    }

    return {
      mount,
      render,
      applyState,
      handleEvent,
      setRuntimeEnabled,
      setCapability,
      setGoal(goal) {
        state.goal = String(goal || '');
      },
      start,
      pause: () => runAction('pause'),
      resume: () => runAction('resume'),
      stop: () => runAction('stop'),
      rollback: () => runAction('rollback'),
      approve,
      reject,
      subscribe,
      destroy,
      state: () => ({
        runtimeEnabled: state.runtimeEnabled,
        runId: state.runId,
        goal: state.goal,
        config: { ...state.config },
        view: currentView(),
      }),
    };
  }

  return { createWorkModeController, escapeHtml };
});
