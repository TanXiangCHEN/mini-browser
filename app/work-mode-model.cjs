/**
 * 工作模式控制面纯模型（Task 13）。
 *
 * 只做投影与文案：不读 DOM、不碰 IPC、不执行副作用。
 * 视图控制器 app/work-mode-view.cjs 与 vitest 共用同一份实现。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_WORK_MODE_MODEL = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SANDBOX_OPTIONS = Object.freeze([
    { value: 'read-only', label: '只读', hint: '只读取与观察，不注册写入类工具' },
    {
      value: 'workspace-write',
      label: '仅工作区',
      hint: '可修改工作区；目录外写入与系统操作需确认',
    },
    { value: 'full-access', label: '完整权限', hint: '以当前用户身份执行；破坏性动作仍逐次确认' },
  ]);
  const APPROVAL_OPTIONS = Object.freeze([
    { value: 'always', label: '每次都确认', hint: '所有写入与高风险动作都进确认闸' },
    { value: 'on-risk', label: '仅风险动作', hint: '低风险动作放行，写入与高风险动作需确认' },
    { value: 'never', label: '不确认', hint: '只对只读或仅工作区任务生效' },
  ]);
  const NETWORK_OPTIONS = Object.freeze([
    { value: 'off', label: '关闭', hint: '沙箱不授予网络能力' },
    {
      value: 'allowlist',
      label: '仅白名单（暂不支持，回落关闭）',
      hint: '当前版本未实现域名白名单；选择此项将以「网络关闭」运行，不会放行任何主机',
    },
    { value: 'on', label: '开启', hint: '沙箱内进程可访问网络' },
  ]);
  /** U7-①：与 electron/work/contracts.mjs 的 WORK_NETWORK_SUPPORT 保持一致。 */
  const NETWORK_EFFECTIVE = Object.freeze({ off: 'off', allowlist: 'off', on: 'on' });
  const DESKTOP_OPTIONS = Object.freeze([
    { value: 'off', label: '关闭', hint: '桌面工具不进入模型工具表' },
    { value: 'read', label: '只读', hint: '可查看窗口与控件，不写入' },
    { value: 'write-approved', label: '写入需确认', hint: '敏感动作仍需人工逐次确认' },
  ]);
  const REASONING_OPTIONS = Object.freeze([
    { value: 'auto', label: '自动', hint: '按任务复杂度在 fast / balanced / deep 间选择' },
    { value: 'fast', label: '快速', hint: '少计划、快速读，适合简单查询与小改' },
    { value: 'balanced', label: '均衡', hint: '先计划后执行，相关测试必跑' },
    { value: 'deep', label: '深度', hint: '强制计划、差异审查与多轮验证' },
  ]);

  /** 与 electron/aichat/reasoning.mjs 的 REASONING_BUDGETS 保持一致（测试对比漂移）。 */
  const REASONING_BUDGETS = Object.freeze({
    fast: Object.freeze({ rounds: 4, contextLines: 240, timeoutMs: 60_000 }),
    balanced: Object.freeze({ rounds: 10, contextLines: 600, timeoutMs: 180_000 }),
    deep: Object.freeze({ rounds: 20, contextLines: 1_200, timeoutMs: 600_000 }),
  });

  const RUN_STATUS_LABELS = Object.freeze({
    preparing: '准备中',
    running: '执行中',
    paused: '已暂停',
    'waiting-approval': '等待确认',
    done: '已完成',
    failed: '失败',
    interrupted: '已中断',
    stopped: '已停止',
    unknown: '未知状态',
  });
  const ACTIVE_STATUSES = Object.freeze(['preparing', 'running', 'paused', 'waiting-approval']);
  const TERMINAL_STATUSES = Object.freeze(['done', 'failed', 'interrupted', 'stopped']);

  const VERIFICATION_LABELS = Object.freeze({
    'not-run': '尚未验证',
    running: '验证中',
    passed: '验证通过',
    failed: '验证失败',
    skipped: '已跳过验证',
    'no-verification': '无可执行验证',
  });

  const EFFECT_LABELS = Object.freeze({
    process: '运行命令',
    'fs.write': '写入文件',
    'fs.read': '读取文件',
    'fs.delete': '删除文件',
    desktop: '桌面操作',
    network: '网络请求',
    browser: '浏览器操作',
  });

  const SENSITIVE = [
    /sk-[A-Za-z0-9_-]{6,}/gi,
    /(?:api[_-]?key|token|secret|password|bearer)\s*[:=]\s*[^\s"']+/gi,
  ];

  function cleanText(value, limit = 200) {
    let text = String(value == null ? '' : value)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    for (const pattern of SENSITIVE) text = text.replace(pattern, '[已脱敏]');
    const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 200;
    return text.length > max ? text.slice(0, max) + '…' : text;
  }

  function optionLabel(options, value) {
    const hit = options.find((item) => item.value === value);
    return hit ? hit.label : String(value || '');
  }

  function pickOption(options, value, fallback) {
    if (options.some((item) => item.value === value)) return value;
    return fallback || options[0].value;
  }

  /**
   * 推理档位与连接能力的兼容性文案。
   * 未声明原生适配器时必须显示「仅调整运行强度」，不得伪装成已发送思考参数。
   */
  function reasoningCompatibility(capability) {
    const reasoning =
      capability && typeof capability === 'object' ? capability.reasoning || {} : {};
    const adapter = String(reasoning.adapter || 'none');
    const native = adapter !== 'none';
    const levels = reasoning.levels && typeof reasoning.levels === 'object' ? reasoning.levels : {};
    return {
      native,
      adapter,
      label: native ? '已适配原生推理参数' : '仅调整运行强度',
      detail: native
        ? '按连接声明发送 ' + cleanText(reasoning.field || adapter, 40) + ' 字段'
        : '该连接未声明原生推理参数，只调整轮次、上下文与超时预算',
      levels: Object.keys(levels).filter((key) => typeof levels[key] === 'string'),
    };
  }

  /** 档位对应的运行预算；auto 由任务推断，返回 null。 */
  function reasoningBudget(level) {
    const budget = REASONING_BUDGETS[level];
    return budget
      ? { rounds: budget.rounds, contextLines: budget.contextLines, timeoutMs: budget.timeoutMs }
      : null;
  }

  /**
   * 任务启动区：把选择器状态归一化为可提交配置，并给出禁选与风险提示。
   * 规则与 electron/work/contracts.mjs 的 normalizeWorkConfig 对齐。
   */
  function projectConfigChoices(input = {}, capability = null) {
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const sandbox = pickOption(SANDBOX_OPTIONS, raw.sandbox, 'workspace-write');
    const approval = pickOption(APPROVAL_OPTIONS, raw.approval, 'on-risk');
    const network = pickOption(NETWORK_OPTIONS, raw.network, 'off');
    const desktop = pickOption(DESKTOP_OPTIONS, raw.desktop, 'off');
    const reasoning = pickOption(REASONING_OPTIONS, raw.reasoning, 'auto');

    const errors = [];
    if (sandbox === 'full-access' && approval === 'never') {
      errors.push({ code: 'UNSAFE_APPROVAL', text: '完整权限不能关闭风险确认' });
    }
    if (sandbox === 'read-only' && desktop === 'write-approved') {
      errors.push({ code: 'READ_ONLY_DESKTOP_WRITE', text: '只读任务不能启用桌面写入' });
    }

    const warnings = [];
    if (sandbox === 'full-access') {
      warnings.push({
        code: 'FULL_ACCESS',
        level: 'high',
        text: '完整权限：命令以当前用户身份执行，破坏性动作仍需逐次确认',
      });
    }
    if (network === 'on') {
      warnings.push({
        code: 'NETWORK_ON',
        level: 'medium',
        text: '网络已开启：沙箱内进程可访问外部网络',
      });
    }
    if (network === 'allowlist') {
      warnings.push({
        code: 'NETWORK_ALLOWLIST_FALLBACK',
        level: 'medium',
        text: '「仅白名单」暂不支持，本次运行按「网络关闭」执行，不会放行任何主机',
      });
    }
    if (desktop === 'write-approved' || desktop === 'read') {
      warnings.push({
        code: 'DESKTOP_ON',
        level: 'medium',
        text:
          desktop === 'read'
            ? '桌面只读：可查看窗口与控件'
            : '桌面写入需确认：敏感动作仍需人工逐次批准',
      });
    }

    const groups = [
      {
        key: 'sandbox',
        label: '沙箱',
        value: sandbox,
        options: SANDBOX_OPTIONS.map((o) => ({ ...o })),
      },
      {
        key: 'approval',
        label: '确认策略',
        value: approval,
        options: APPROVAL_OPTIONS.map((o) => ({ ...o })),
      },
      {
        key: 'network',
        label: '网络',
        value: network,
        options: NETWORK_OPTIONS.map((o) => ({ ...o })),
      },
      {
        key: 'desktop',
        label: '桌面',
        value: desktop,
        options: DESKTOP_OPTIONS.map((o) => ({ ...o })),
      },
      {
        key: 'reasoning',
        label: '推理强度',
        value: reasoning,
        options: REASONING_OPTIONS.map((o) => ({ ...o })),
      },
    ];
    const markDisabled = (groupKey, value, reason) => {
      const group = groups.find((g) => g.key === groupKey);
      for (const option of group.options) {
        if (option.value === value) {
          option.disabled = true;
          option.disabledReason = reason;
        }
      }
    };
    if (sandbox === 'full-access') markDisabled('approval', 'never', '完整权限不能关闭风险确认');
    if (sandbox === 'read-only')
      markDisabled('desktop', 'write-approved', '只读任务不能启用桌面写入');

    return {
      ok: errors.length === 0,
      code: errors[0]?.code || '',
      error: errors[0]?.text || '',
      config: {
        sandbox,
        approval,
        network,
        networkEffective: NETWORK_EFFECTIVE[network] || 'off',
        desktop,
        reasoning,
      },
      groups,
      compatibility: reasoningCompatibility(capability),
      budget: reasoningBudget(reasoning),
      warnings,
      errors,
    };
  }

  function projectApproval(input) {
    if (!input || typeof input !== 'object') return null;
    // 同时兼容 cliGate 原始 pendingView（cmdText/mutating）与 projectWorkEvent 已投影的审批卡（commandText/risk）。
    const mutating = input.mutating === true || input.mutating === 'true' || input.risk === 'write';
    const commandText =
      cleanText(input.commandText, 160) ||
      cleanText(input.cmdText, 160) ||
      cleanText([input.app, input.cmd].filter(Boolean).join(' '), 160) ||
      cleanText(input.label, 160) ||
      '待确认动作';
    const id = cleanText(input.id, 80);
    if (!id) return null;
    const expiresAt = Number(input.expiresAt);
    return {
      id,
      runId: cleanText(input.runId || '', 80),
      app: cleanText(input.app || '', 40),
      cmd: cleanText(input.cmd || '', 60),
      commandText,
      label: cleanText(input.label || commandText, 120),
      risk: mutating ? 'write' : 'read',
      riskLabel: mutating ? '写入动作' : '只读动作',
      reason: cleanText(input.reason || input.note || '该动作需要你确认后才执行', 160),
      capability: cleanText(input.capability || '', 40),
      source: cleanText(input.source || '', 40),
      expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? Math.floor(expiresAt) : 0,
      token: typeof input.token === 'string' ? input.token : '',
    };
  }

  function projectVerification(record) {
    if (!record || typeof record !== 'object') {
      return {
        status: 'not-run',
        label: VERIFICATION_LABELS['not-run'],
        summary: '还没有验证记录',
        commands: [],
      };
    }
    const status = VERIFICATION_LABELS[record.status] ? record.status : 'not-run';
    const commands = (Array.isArray(record.commands) ? record.commands : [])
      .slice(0, 8)
      .map((item) => {
        const exitCode = Number(item?.exitCode);
        const durationMs = Number(item?.durationMs);
        return {
          label: cleanText(item?.label || '验证命令', 160),
          ok: Number.isInteger(exitCode) ? exitCode === 0 : null,
          exitCode: Number.isInteger(exitCode) ? exitCode : null,
          durationMs:
            Number.isFinite(durationMs) && durationMs >= 0 ? Math.floor(durationMs) : null,
        };
      });
    const total = commands.length;
    const passed = commands.filter((c) => c.ok === true).length;
    let summary = VERIFICATION_LABELS[status];
    if (status === 'passed' || status === 'failed') {
      summary = total ? passed + '/' + total + ' 项通过' : VERIFICATION_LABELS[status];
    }
    return {
      status,
      label: VERIFICATION_LABELS[status],
      summary,
      commands,
      source: cleanText(record.source || '', 20),
    };
  }

  function riskBadges({ config = {}, verification = null, status = '', changedFiles = 0 } = {}) {
    const out = [];
    if (config.sandbox === 'full-access')
      out.push({ level: 'high', label: '完整权限', text: '命令以当前用户身份执行' });
    if (config.network === 'on')
      out.push({ level: 'medium', label: '网络开启', text: '沙箱内进程可访问网络' });
    if (config.desktop === 'write-approved' || config.desktop === 'read') {
      out.push({
        level: 'medium',
        label: config.desktop === 'read' ? '桌面只读' : '桌面写入',
        text: '桌面操作受白名单与人工确认约束',
      });
    }
    if (config.approval === 'never')
      out.push({ level: 'medium', label: '免确认', text: '低风险动作不再逐次确认' });
    if (verification?.status === 'failed')
      out.push({ level: 'high', label: '验证失败', text: '存在失败的验证命令' });
    if (verification?.status === 'not-run' && changedFiles > 0) {
      out.push({ level: 'medium', label: '未运行验证', text: '已有改动但还没有验证结果' });
    }
    if (status === 'failed')
      out.push({ level: 'medium', label: '运行失败', text: '任务以失败结束' });
    return out.slice(0, 6);
  }

  function projectChangedFiles(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const path = cleanText(typeof item === 'string' ? item : item?.path || item?.file || '', 160);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const change = String((item && item.change) || 'modified');
      out.push({
        path,
        change,
        changeLabel: change === 'added' ? '新增' : change === 'deleted' ? '删除' : '修改',
      });
      if (out.length >= 40) break;
    }
    return out;
  }

  /** 把运行状态投影成四区所需的视图模型。 */
  function projectWorkState(state = {}) {
    const raw = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
    const status = RUN_STATUS_LABELS[raw.status] ? raw.status : 'unknown';
    const active = ACTIVE_STATUSES.includes(status);
    const terminal = TERMINAL_STATUSES.includes(status);
    const config = raw.config && typeof raw.config === 'object' ? raw.config : {};
    const plan = (Array.isArray(raw.plan) ? raw.plan : [])
      .slice(0, 6)
      .map((step) => cleanText(step, 60))
      .filter(Boolean);
    const stepIndexRaw = Number(raw.stepIndex);
    const stepIndex = Number.isInteger(stepIndexRaw)
      ? Math.max(0, Math.min(stepIndexRaw, plan.length))
      : 0;
    const planSteps = plan.map((text, index) => ({
      index,
      text,
      state: index < stepIndex ? 'done' : index === stepIndex ? 'current' : 'todo',
    }));
    const changedFiles = projectChangedFiles(raw.changedFiles || raw.files);
    const verification = projectVerification(raw.verification);
    const pendingApprovals = (Array.isArray(raw.pending) ? raw.pending : [])
      .map(projectApproval)
      .filter(Boolean);
    const isolation = raw.isolation === 'isolated' ? 'isolated' : 'guarded';
    const reasoningLevel = pickOption(REASONING_OPTIONS, config.reasoning, 'auto');
    const sandboxValue = pickOption(SANDBOX_OPTIONS, config.sandbox, 'workspace-write');
    const toolCalls = Math.max(0, Math.floor(Number(raw.toolCalls) || 0));
    const approvals = Math.max(0, Math.floor(Number(raw.approvals) || 0));
    const rolledBack = raw.rolledBack === true;
    const updatedAt = Number(raw.updatedAt);
    const createdAt = Number(raw.createdAt);
    return {
      runId: cleanText(raw.runId || '', 80),
      status,
      statusLabel: RUN_STATUS_LABELS[status],
      active,
      terminal,
      goal: cleanText(raw.goalPreview || raw.goal || '', 200),
      plan: planSteps,
      stepIndex,
      toolCalls,
      approvals,
      controls: {
        canPause: status === 'running',
        canResume: status === 'paused',
        canStop: active,
        canRollback: terminal && !rolledBack && changedFiles.length > 0,
      },
      sandbox: {
        value: sandboxValue,
        label: optionLabel(SANDBOX_OPTIONS, sandboxValue),
        isolation,
        isolationLabel: isolation === 'isolated' ? '已隔离' : '受控执行',
      },
      reasoning: {
        level: reasoningLevel,
        label: optionLabel(REASONING_OPTIONS, reasoningLevel),
        budget: reasoningBudget(reasoningLevel),
      },
      changedFiles,
      verification,
      pendingApprovals,
      risk: riskBadges({ config, verification, status, changedFiles: changedFiles.length }),
      error: cleanText(raw.errorCode || raw.error || '', 120),
      rolledBack,
      createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0,
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
    };
  }

  function traceText(event) {
    const tool = cleanText(event.tool || '', 80);
    const code = cleanText(event.code || '', 80);
    switch (event.type) {
      case 'run-start':
        return '任务开始' + (code ? '（' + (RUN_STATUS_LABELS[code] || code) + '）' : '');
      case 'run-status':
        return '状态：' + (RUN_STATUS_LABELS[code] || code || '未知');
      case 'run-end':
        return '任务结束' + (code ? '：' + code : '');
      case 'tool-start':
        return '开始执行 ' + (tool || '工具');
      case 'tool-end':
        return (
          (event.ok === false ? '失败：' : '完成：') +
          (tool || '工具') +
          (code && code !== 'OK' ? '（' + code + '）' : '')
        );
      case 'approval-pending':
        return '等待确认：' + (tool || '动作');
      case 'approval-result':
        return '审批完成：' + (tool || '动作');
      default:
        return cleanText(event.type || '事件', 80);
    }
  }

  const TRACE_TYPES = new Set([
    'run-start',
    'run-status',
    'run-end',
    'tool-start',
    'tool-end',
    'approval-pending',
    'approval-result',
  ]);

  /** 单条主进程事件 → 视图模型。 */
  function projectWorkEvent(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return { kind: 'unknown' };
    const type = String(event.type || '');
    if (type === 'work-approval') {
      const preview = event.preview && typeof event.preview === 'object' ? event.preview : {};
      const toolName = cleanText(preview.toolName || event.tool || event.label || '工具动作', 80);
      const command = cleanText(preview.command || event.command || '', 160);
      const effects = (Array.isArray(preview.effects) ? preview.effects : [])
        .map((item) => EFFECT_LABELS[String(item)] || cleanText(item, 24))
        .filter(Boolean);
      const parts = [toolName];
      if (command && command !== toolName) parts.push(command);
      if (effects.length) parts.push('影响：' + effects.join('、'));
      const expiresAt = Number(event.expiresAt);
      return {
        kind: 'approval',
        id: cleanText(event.id || event.approvalId || '', 80),
        runId: cleanText(event.runId || '', 80),
        toolName,
        commandText: parts.join(' · '),
        cwd: cleanText(preview.cwd || event.cwd || '', 200),
        effects,
        risk: effects.some((item) => /写入|删除|运行命令|桌面/.test(item)) ? 'write' : 'read',
        expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? Math.floor(expiresAt) : 0,
        token: typeof event.token === 'string' ? event.token : '',
        note: cleanText(event.note || '模型不能自行确认，请核对后批准或拒绝', 120),
      };
    }
    if (type === 'work-state') {
      return { kind: 'state', state: projectWorkState(event.state || event.run || {}) };
    }
    if (type === 'work-event') {
      return projectWorkEvent(event.event || {});
    }
    if (TRACE_TYPES.has(type)) {
      const at = Number(event.at);
      return {
        kind: 'trace',
        entry: {
          type,
          runId: cleanText(event.runId || '', 80),
          tool: cleanText(event.tool || '', 80),
          code: cleanText(event.code || '', 80),
          ok: typeof event.ok === 'boolean' ? event.ok : undefined,
          at: Number.isFinite(at) && at > 0 ? Math.floor(at) : 0,
          text: traceText(event),
        },
      };
    }
    return { kind: 'unknown', type: cleanText(type, 40) };
  }

  /** 事件列表 → 有界时间线（最新在后，超出上限丢最旧）。 */
  function projectWorkTimeline(events, limit = 50) {
    const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
    const out = [];
    for (const event of Array.isArray(events) ? events : []) {
      const view = projectWorkEvent(event);
      if (view.kind === 'trace') out.push(view.entry);
      if (out.length > max) out.shift();
    }
    return out;
  }

  return {
    SANDBOX_OPTIONS,
    APPROVAL_OPTIONS,
    NETWORK_OPTIONS,
    DESKTOP_OPTIONS,
    REASONING_OPTIONS,
    REASONING_BUDGETS,
    RUN_STATUS_LABELS,
    ACTIVE_STATUSES,
    TERMINAL_STATUSES,
    VERIFICATION_LABELS,
    EFFECT_LABELS,
    cleanText,
    reasoningCompatibility,
    reasoningBudget,
    projectConfigChoices,
    projectApproval,
    projectVerification,
    projectChangedFiles,
    riskBadges,
    projectWorkState,
    projectWorkEvent,
    projectWorkTimeline,
  };
});
