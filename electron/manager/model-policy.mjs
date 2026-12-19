/**
 * AI 项目群 · 模型选择策略（第二期）
 *
 * 管理员可选「省钱优先」或「效率优先」。策略只重排 aichat 已有的 failover 链，
 * 不改端点 / 密钥 / 白名单，也不绕过用户配置的连接——链上哪条能用仍由
 * chatCompletionWithFailover 决定，本模块只决定尝试顺序。
 *
 * 模型画像来自模型名的保守关键词推断（配置里没有价格/时延字段），
 * 识别不出给中性分并保持原顺序，绝不猜造能力或价格承诺。
 */
export const MODEL_POLICIES = Object.freeze({
  cost: { id: "cost", label: "省钱优先", hint: "便宜模型排在前面，失败再按链回退" },
  speed: { id: "speed", label: "效率优先", hint: "响应快的模型排在前面，便宜次之" },
});

export const DEFAULT_MODEL_POLICY = "cost";

const CHEAP = /(flash|lite|mini|nano|haiku|turbo|free|economy|快|省|轻量)/i;
const FAST = /(flash|turbo|fast|lite|mini|nano|haiku|instant|极速|快速)/i;
const CAPABLE = /(opus|pro|max|ultra|reasoning|thinking|r1|o3|o4|large|plus|深度)/i;
const SLOW = /(r1|reasoning|thinking|opus|o3|deepseek-r|深度思考)/i;

export function resolvePolicy(raw) {
  const id = String(raw ?? "").trim();
  return Object.prototype.hasOwnProperty.call(MODEL_POLICIES, id)
    ? MODEL_POLICIES[id]
    : MODEL_POLICIES[DEFAULT_MODEL_POLICY];
}

export function publicPolicies() {
  return Object.values(MODEL_POLICIES).map(({ id, label, hint }) => ({ id, label, hint }));
}

function modelName(entry) {
  return String(entry?.model || entry?.label || "").slice(0, 120);
}

function isLocal(entry) {
  const endpoint = String(entry?.endpoint || "").trim();
  if (!endpoint) return true; // 未给端点视为本机（mock / 已注入连接）
  return /^(https?:\/\/)?(localhost|127\.|\[::1\]|::1)/i.test(endpoint);
}

function score(entry, policy, role, reasoningLevel) {
  const name = modelName(entry);
  let value = 0;
  if (policy === "speed") {
    if (FAST.test(name) || isLocal(entry)) value += 4;
    if (CHEAP.test(name)) value += 1;
    if (SLOW.test(name)) value -= 3;
    // 规划/验收仍给能力项一点权重，避免为了快把拆解质量压到最低
    if (role !== "execute" && CAPABLE.test(name)) value += 2;
  } else {
    if (CHEAP.test(name) || isLocal(entry)) value += 4;
    if (CAPABLE.test(name)) value -= 2;
    if (role !== "execute" && CAPABLE.test(name)) value += 1;
    if (FAST.test(name)) value += 1;
  }
  if (reasoningLevel === "deep") {
    if (CAPABLE.test(name)) value += 5;
    if (SLOW.test(name)) value += 1;
    if (FAST.test(name)) value -= 2;
  } else if (reasoningLevel === "fast") {
    if (FAST.test(name) || isLocal(entry)) value += 4;
    if (SLOW.test(name)) value -= 4;
    if (CAPABLE.test(name)) value -= 1;
  }
  return value;
}

/**
 * 按策略重排链，稳定排序（同分保持原顺序：用户设置的 active 连接仍优先）。
 * 返回全新数组，元素对象不拷贝也不改写，密钥字段不进任何新结构。
 */
export function rankChain(chain, policy, role = "execute", reasoningLevel = "balanced") {
  if (!Array.isArray(chain)) return [];
  const p = resolvePolicy(policy).id;
  const level = ["fast", "balanced", "deep"].includes(String(reasoningLevel))
    ? String(reasoningLevel)
    : "balanced";
  return chain
    .filter((x) => x && typeof x === "object")
    .map((entry, index) => ({ entry, index, score: score(entry, p, role, level) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((x) => x.entry);
}
