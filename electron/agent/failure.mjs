/**
 * AI 驾驶模式 · 失败分类与恢复建议
 *
 * 为什么需要它：动作层原先一律 throw new Error("找不到这个元素，请先 snapshot")。
 * 但真实失败至少 5 类，恢复动作完全不同，AI 只能反复 snapshot，越试越烧 token。
 *
 * 设计原则（不要放宽）：
 * 1. 每个错误带 code（机器判别）+ hint（**可直接作为下一步 action 提交的 JSON**）；
 * 2. hint 只建议浏览器内动作，绝不建议打开/关闭模式、绝不建议绕过确认；
 * 3. 不可恢复的类别（NEED_LOGIN / 跨域 IN_FRAME）明确让 AI 停下来，而不是硬试；
 *    同源 iframe 已由 v2 助手递归（ref 带 fN 前缀），不再属于这一类；
 * 4. 「重新取快照即可恢复」是一个显式语义族（见 RESNAPSHOT_CODES），P1 与 P2
 *    共用同一套恢复口径，避免在两层里各写一套 retry/提示而逐渐漂移。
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
    // P1：不再盲目 sleep，直接给带条件的下一步（可提交 action JSON）。
    hint: { action: "wait", ms: 5000, until: { nodes: 5, stable: 2 } },
    text: "页面还没准备好",
  },
  NEED_LOGIN: {
    retry: false,
    hint: { action: "say", text: "需要人工登录后才能继续" },
    text: "需要先登录",
  },
  // P0：页面助手已递归同源 iframe，正常不再产生 IN_FRAME；
  // 保留给「跨域帧」或旧会话未升级到 v2 的兜底。retry 仍为 false（门禁硬断言），
  // 但 hint 从「停手」改为「重取快照」——同源帧重取后 ref 带 fN 前缀，可直接操作。
  IN_FRAME: {
    retry: false,
    hint: { action: "observe" },
    text: "目标在 iframe 内（同源可重取快照，跨域需人工处理）",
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
  // P1 AX 语义快照：读不到语义树时退回数字 ref；角色编号过期时重新取 AX 快照。
  AX_UNAVAILABLE: {
    retry: false,
    hint: { action: "observe" },
    text: "语义树暂时读不到（可退回数字编号）",
  },
  AX_STALE: {
    retry: true,
    hint: { action: "observe", mode: "ax" },
    text: "角色编号已过期，请重新观察",
  },
  // P2 视觉兜底：选点被遮挡 / 视图变化后旧坐标失效。
  // 语义与 AX_STALE 完全一致——重新取快照即可恢复，不是死路；
  // 具体恢复动作按通道分流：AX 走 observe(mode:'ax')，视觉走 observe。
  PICK_OCCLUDED: {
    retry: true,
    hint: { action: "observe" },
    text: "这个位置被遮挡层盖住了，请重新看看页面",
  },
  VIEW_CHANGED: {
    retry: true,
    hint: { action: "observe" },
    text: "页面布局已变化，旧位置无效，请重新观察",
  },
  // P2 视觉兜底：取帧/CDP 通道不可用、选点落在视口外——两者都不是
  // "重新看一眼就能恢复"，所以刻意不进 RESNAPSHOT_CODES。
  VISION_UNAVAILABLE: {
    retry: false,
    hint: { action: "observe" },
    text: "视觉通道暂时不可用（可退回数字编号）",
  },
  PICK_OUT_OF_VIEWPORT: {
    retry: false,
    hint: { action: "see" },
    text: "这个点不在当前视口内，请重新看图给坐标",
  },
  FAILED: {
    retry: false,
    hint: { action: "observe" },
    text: "这一步没成功",
  },
};

/**
 * 「重新取快照即可恢复」的统一语义族。
 *
 * P1 AX_STALE：导航或 DOM 变化后角色编号 eN 过期；
 * P2 PICK_OCCLUDED：选点被遮挡层覆盖（点击前 elementFromPoint 可检出）；
 * P2 VIEW_CHANGED：截图后布局重排，旧坐标点空且 CDP 不报错。
 *
 * 三者共同点：retry=true、恢复动作是重新观察而不是硬试或退出；
 * 差别只在通道——AX 的 hint 带 mode:'ax'，视觉的 hint 退回普通 observe。
 * 真机证据见 MiniBrowser-P2-视觉兜底真机验证-20261203.md 的 overlay / reflow 两节。
 */
export const RESNAPSHOT_CODES = Object.freeze(["AX_STALE", "PICK_OCCLUDED", "VIEW_CHANGED"]);

export function isResnapshotCode(code) {
  return RESNAPSHOT_CODES.includes(String(code));
}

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
    // 统一语义标记：AI 看到 true 就知道下一步该重新取快照，而不是换目标硬试。
    resnapshot: isResnapshotCode(code),
  };
}
