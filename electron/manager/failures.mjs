/**
 * AI 项目群 · 自动化任务管理的任务级失败分类（M1）
 *
 * 与 electron/agent/failure.mjs 刻意分开：那边的 AX_STALE / PICK_OCCLUDED /
 * VIEW_CHANGED 是「浏览器快照过期，重新观察即可恢复」；这里的是「任务单元
 * 超时 / 验收驳回 / 通道不可用」，恢复动作是重新派单或切通道，语义不同，
 * 混进同一个族会让 AI 收到互相矛盾的恢复建议。
 *
 * 纯函数、零 Electron 依赖，可在 Node 自检里直接调。
 */

/** 任务级失败类别：code → 是否可重试 + 默认恢复动作 */
export const TASK_FAIL_CODES = {
  TASK_TIMEOUT: {
    retry: true,
    hint: { action: "retry" },
    text: "任务执行超时，可重新派单",
  },
  TASK_REJECTED: {
    retry: true,
    hint: { action: "retry" },
    text: "成果未通过验收，已驳回回炉",
  },
  CHANNEL_UNAVAILABLE: {
    retry: true,
    hint: { action: "switch-channel" },
    text: "执行通道不可用，可换通道重试",
  },
  PLAN_FAILED: {
    retry: true,
    hint: { action: "replan" },
    text: "拆解任务失败，可重新规划",
  },
  MAX_ATTEMPTS: {
    retry: false,
    hint: { action: "stop" },
    text: "重试次数已用尽，需要人工介入",
  },
  RUN_CANCELLED: {
    retry: false,
    hint: { action: "stop" },
    text: "运行已被停止",
  },
  BAD_START: {
    retry: false,
    hint: { action: "stop" },
    text: "启动参数不合法",
  },
  NO_PLANNER: {
    retry: false,
    hint: { action: "stop" },
    text: "未接线拆解器，无法开始自动化",
  },
  NO_EXECUTOR: {
    retry: false,
    hint: { action: "stop" },
    text: "未接线执行器，无法派单",
  },
  NO_REVIEWER: {
    retry: false,
    hint: { action: "stop" },
    text: "未接线验收器，无法审核成果",
  },
  GATE_FAILED: {
    retry: true,
    hint: { action: "retry" },
    text: "内核验收动作失败，成果保守回炉不放行",
  },
  BAD_TASK: {
    retry: false,
    hint: { action: "stop" },
    text: "任务不存在或状态不允许该操作",
  },
  PEER_UNREACHABLE: {
    retry: true,
    hint: { action: "switch-channel" },
    text: "外部回报桥不可达，可稍后重试或改走本地通道",
  },
  PEER_REJECTED: {
    retry: false,
    hint: { action: "stop" },
    text: "外部回报被桥拒绝，令牌或任务归属不合法",
  },
};

/** 构造一个带分类码的任务级失败。 */
export function taskFail(code, detail, hint) {
  const spec = TASK_FAIL_CODES[code] || {
    retry: false,
    hint: { action: "stop" },
    text: "任务管理内部错误",
  };
  const err = new Error(detail || spec.text);
  err.code = TASK_FAIL_CODES[code] ? code : "TASK_INTERNAL";
  err.hint = hint || spec.hint;
  err.retryable = !!spec.retry;
  return err;
}

/** 取恢复建议；普通 Error 也给出可走的下一步，不让编排器卡死。 */
export function recoverTask(error) {
  const code = error?.code || "TASK_INTERNAL";
  const spec = TASK_FAIL_CODES[code] || TASK_FAIL_CODES.MAX_ATTEMPTS;
  return {
    code,
    retryable: !!spec.retry,
    hint: error?.hint || spec.hint,
    text: String(error?.message || spec.text),
  };
}
