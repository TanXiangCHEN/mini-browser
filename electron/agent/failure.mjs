/**
 * AI 驾驶模式 · 失败分类与恢复建议
 *
 * 为什么需要它：动作层原先一律 throw new Error("找不到这个元素，请先 snapshot")。
 * 但真实失败至少 5 类，恢复动作完全不同，AI 只能反复 snapshot，越试越烧 token。
 *
 * 设计原则（不要放宽）：
 * 1. 每个错误带 code（机器判别）+ hint（**可直接作为下一步 action 提交的 JSON**）；
 * 2. hint 只建议浏览器内动作，绝不建议打开/关闭模式、绝不建议绕过确认；
 * 3. 不可恢复的类别（NEED_LOGIN / IN_FRAME）明确让 AI 停下来，而不是硬试。
 *
 * 纯函数、无 Electron 依赖，便于 check-agent.mjs 直接单测。
 */

/** 失败类别：code → 是否可自动重试 + 默认 hint */
export const FAIL_CODES = {
  NO_TARGET: {
    retry: true,
    hint: { action: "observe" },
    text: "没找到这个元素",
  },
  NOT_READY: {
    retry: true,
    hint: { action: "wait", ms: 1200 },
    text: "页面还没准备好",
  },
  NEED_LOGIN: {
    retry: false,
    hint: { action: "say", text: "需要人工登录后才能继续" },
    text: "需要先登录",
  },
  IN_FRAME: {
    retry: false,
    hint: { action: "say", text: "目标在 iframe 内，当前不支持直接操作" },
    text: "目标在 iframe 内",
  },
  TIMEOUT: {
    retry: true,
    hint: { action: "observe" },
    text: "这一步超时了",
  },
  NO_PAGE: {
    retry: false,
    hint: { action: "goto" },
    text: "当前没有打开网页",
  },
  BAD_URL: {
    retry: false,
    hint: { action: "say", text: "这个地址不支持，请换一个" },
    text: "地址不受支持",
  },
  FAILED: {
    retry: false,
    hint: { action: "observe" },
    text: "这一步没成功",
  },
};

/**
 * 构造一个带分类码的失败。
 * @param {string} code      FAIL_CODES 的键
 * @param {string} [detail]  给人看的具体说明（会覆盖默认 text）
 * @param {object} [hint]    覆盖默认 hint（必须仍是可提交的 action JSON）
 */
export function fail(code, detail, hint) {
  const spec = FAIL_CODES[code] || FAIL_CODES.FAILED;
  const err = new Error(detail || spec.text);
  err.code = FAIL_CODES[code] ? code : "FAILED";
  err.hint = hint || spec.hint;
  err.retryable = !!spec.retry;
  return err;
}

/**
 * 从错误对象里取「给 AI 的恢复建议」。
 * 哪怕动作层抛的是普通 Error（没走 fail），也要给出一个能走的下一步，
 * 避免 AI 收到一句纯文字后卡住。
 */
export function recoverFrom(error) {
  const code = error?.code || "FAILED";
  const spec = FAIL_CODES[code] || FAIL_CODES.FAILED;
  return {
    code,
    retryable: !!spec.retry,
    hint: error?.hint || spec.hint,
    text: String(error?.message || spec.text),
  };
}
