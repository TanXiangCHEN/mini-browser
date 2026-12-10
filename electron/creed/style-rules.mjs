/**
 * 第三、四层 · 审美规矩与风格指南的可复用规则文本（C2）
 *
 * 把「为什么不行 / 什么才算对 / 哪里该停 / 怎么判定能发」沉淀成结构化规则，
 * 按场景注入，不靠每次重新口述。只做归一化与筛选，不落盘、不回写（回写属 C3）：
 * 来源由调用方注入，白名单收敛 + 去重 + 上限，防止提示词膨胀与提示注入。
 *
 * 零 Electron / 网络依赖；不接触密钥与正文原文。
 */
import { LAYERS, resolveScene } from "./creed.mjs";

export const RULE_KINDS = Object.freeze(["aesthetic", "style-guide"]);
const LAYER_IDS = Object.freeze(LAYERS.map((l) => l.id));
export const MAX_RULES = 12;
export const MAX_RULE_TEXT = 240;

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36).slice(0, 8);
}

/** 单条规则归一化：kind 白名单、场景白名单、文本截断、空项丢弃。 */
export function normalizeRule(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  // 非法 kind 直接丢弃，不回退成风格规则：脏数据不能靠「猜一个类别」混进提示词。
  const kindValue = String(raw.kind ?? "");
  if (!RULE_KINDS.includes(kindValue)) return null;
  const kind = kindValue;
  const text = String(raw.text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_RULE_TEXT);
  if (!text) return null;
  const layerValue = String(raw.layer ?? "").trim();
  return {
    id:
      String(raw.id ?? "")
        .trim()
        .slice(0, 80) || "rule-" + hash(kind + text),
    kind,
    scene: resolveScene(raw.scene),
    // C3：驳回回写的责任层只在白名单内保留，脏值一律丢弃，不进提示词。
    ...(LAYER_IDS.includes(layerValue) ? { layer: layerValue } : {}),
    text,
    source:
      String(raw.source ?? "human")
        .trim()
        .slice(0, 40) || "human",
  };
}

/** 合并去重：同一 kind+scene+text 只留一条，上限 MAX_RULES。 */
export function mergeRules(raw) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const rule = normalizeRule(item);
    if (!rule) continue;
    const key = rule.kind + "|" + rule.scene + "|" + rule.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rule);
    if (out.length >= MAX_RULES) break;
  }
  return out;
}

/** 命中场景的规则 = 场景专属 + general 通用；未命中只用 general。 */
export function rulesForScene(rules, scene) {
  const target = resolveScene(scene);
  return mergeRules(rules).filter((r) => r.scene === target || r.scene === "general");
}

/** 规则文本：给验收器逐条判定用，每条都带 id，便于 checks 回指。 */
export function styleRulesText(rules, scene) {
  const picked = rulesForScene(rules, scene).slice(0, 6);
  if (!picked.length) return "";
  return (
    "\n项目沉淀规则（逐条判定，未通过请回 id）：\n" +
    picked.map((r, i) => i + 1 + ". [" + r.id + "] " + r.text).join("\n")
  );
}

/** 从文件正文解析规则，容错：坏 JSON / 非数组一律返回空，不让脏数据进提示词。 */
export function parseRulesJson(text) {
  try {
    const value = JSON.parse(String(text ?? ""));
    const list = Array.isArray(value) ? value : value?.rules;
    return mergeRules(list);
  } catch {
    return [];
  }
}

/** 落盘格式（C3 回写时复用）：只写白名单字段，不写正文或凭据。 */
export function toRulesJson(rules) {
  return JSON.stringify({ version: 1, rules: mergeRules(rules) }, null, 2) + "\n";
}
