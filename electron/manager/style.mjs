/**
 * AI 项目群 · 管理员风格预设（第一期）
 *
 * 「管理员风格」只影响规划器 / 验收器给模型的系统提示词语气与松紧，
 * 不改变内核的 fail-closed 闸门（空成果驳回、内核回写失败不放行、人工只能否决）。
 *
 * 纯模块：不 import Electron / 网络，风格表是常量；非法风格一律回退 balanced，
 * 绝不因为风格名字把验收放宽成「一律通过」。
 */

export const ADMIN_STYLES = Object.freeze({
  balanced: {
    id: "balanced",
    label: "均衡",
    hint: "拆解适中、验收标准明确，默认风格",
    plan: "把目标拆成具体、可独立验收的子任务；数量适中。",
    review: "严格按验收标准判断，证据不足时驳回。",
  },
  rigorous: {
    id: "rigorous",
    label: "严谨",
    hint: "拆得更细、验收更保守，适合交付质量要求高的任务",
    plan: "把目标拆成更细的子任务，每项写清可核对的验收标准与边界。",
    review: "严格核对成果里的具体证据；缺证据、含糊或只有结论时一律 fail。",
  },
  brisk: {
    id: "brisk",
    label: "高效",
    hint: "少而快、优先主线，适合探索性或时间紧的任务",
    plan: "只拆完成目标必需的主线任务，控制在 2-3 项，避免过度拆分。",
    review: "关注主线是否达成；明显跑题或成果为空时 fail，细节瑕疵可指出但不必阻断。",
  },
});

export const DEFAULT_ADMIN_STYLE = "balanced";

export function resolveStyle(raw) {
  const id = String(raw ?? "").trim();
  return Object.prototype.hasOwnProperty.call(ADMIN_STYLES, id)
    ? ADMIN_STYLES[id]
    : ADMIN_STYLES[DEFAULT_ADMIN_STYLE];
}

/** 给规划器拼系统提示词后缀（只影响语气/粒度，不携带任何密钥或端点）。 */
export function stylePlanInstruction(raw) {
  return resolveStyle(raw).plan;
}

/** 给验收器拼系统提示词后缀；所有风格都保留「不确定倾向 fail」底线。 */
export function styleReviewInstruction(raw) {
  return resolveStyle(raw).review + "不确定时倾向 fail。";
}

/** UI 展示用的风格清单（只有 id / label / hint，无提示词正文）。 */
export function publicStyles() {
  return Object.values(ADMIN_STYLES).map(({ id, label, hint }) => ({ id, label, hint }));
}
