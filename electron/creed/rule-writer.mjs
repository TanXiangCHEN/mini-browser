/**
 * C3 · 驳回理由自动归类回写（纯函数，零 Electron / 网络 / 文件依赖）
 *
 * 元规则「纠错＝补拦网，不只修当前成品」的代码化：
 *   每次模型驳回或人工否决，把理由按 classifyLayer 归到五层之一，
 *   转成一条可复用规则，写进 userData/creed/rules.json，下次注入自动带上。
 *
 * 安全与成本边界（不可放宽）：
 *   1. 理由先脱敏：疑似 key / Bearer / URL / key= 形态一律替换，不落盘、不进提示词；
 *   2. kind 收敛到既有的 aesthetic / style-guide 两类，不扩 schema；
 *      层信息写在文本前缀与 layer 字段里，不破坏 C2 的注入与验收链路；
 *   3. id 由 layer+scene+清理后理由稳定哈希生成，mergeRules 再去重并封顶 12 条；
 *   4. 理由过短、只有凭据形态、或归一化后为空时返回 null，不制造噪声规则；
 *   5. 本模块只产出规则结构，不写文件——落盘由主进程 wire 统一执行。
 */
import { LAYERS, classifyLayer, matchScene } from "./creed.mjs";
import { mergeRules, normalizeRule } from "./style-rules.mjs";

const LAYER_IDS = Object.freeze(LAYERS.map((l) => l.id));
const LAYER_BY_ID = Object.freeze(
  Object.fromEntries(LAYERS.map((l, i) => [l.id, { ...l, index: i + 1 }])),
);
const HUMAN_PREFIX = /^\[人工否决[^\]]*\]\s*/;

/** 驳回理由里可能出现的真实凭据 / 端点形态，统一替换后再落盘。 */
export function sanitizeReason(text) {
  return String(text ?? "")
    .replace(HUMAN_PREFIX, "")
    .replace(/sk-[A-Za-z0-9]{12,}/gi, "[已脱敏]")
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, "Bearer [已脱敏]")
    .replace(/https?:\/\/[^\s，,；;）)]+/gi, "[端点已脱敏]")
    .replace(/\b(?:api[_-]?key|token|secret|password)\s*[=:：]\s*\S+/gi, "[凭据已脱敏]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

/** 五层 → 既有两类规则：审美归 aesthetic，其余都是「可复用拦网」归 style-guide。 */
export function layerToKind(layer) {
  return layer === "aesthetic" ? "aesthetic" : "style-guide";
}

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36).slice(0, 10);
}

/**
 * 把一条驳回理由转成规则。返回 null 表示不该沉淀（太短 / 只有脱敏占位）。
 * input: { reason, title?, goal?, scene?, origin? }
 */
export function rejectionToRule(input = {}) {
  const clean = sanitizeReason(input.reason);
  if (clean.length < 4) return null;
  if (!clean.replace(/\[[^\]]*已脱敏\]/g, "").trim()) return null;

  const cls = classifyLayer(clean);
  const layer = LAYER_IDS.includes(cls.layer) ? cls.layer : "checklist";
  const info = LAYER_BY_ID[layer];
  const sceneInput = [input.title, input.goal, clean].filter(Boolean).join(" ");
  const scene = input.scene ? matchScene(String(input.scene)).scene : matchScene(sceneInput).scene;
  const text =
    "[第" +
    info.index +
    "层·" +
    info.label +
    "] 同类交付前必须拦住：" +
    clean +
    "；判定能发：不复现该问题。";
  const rule = normalizeRule({
    id: "reject-" + layer + "-" + hash(scene + "|" + clean),
    kind: layerToKind(layer),
    scene,
    text,
    source: "reject:" + (String(input.origin || "model") === "human" ? "human" : "model"),
  });
  if (!rule) return null;
  return { ...rule, layer };
}

/**
 * 归类并去重合并。existing 来自 loadRules()；返回
 * { ok, added, rule, rules, layer, scene }，写盘失败由调用方处理。
 */
export function recordRejection(input = {}, existing = []) {
  const rule = rejectionToRule(input);
  if (!rule) return { ok: false, code: "NO_RULE", added: false, rules: mergeRules(existing) };
  const before = mergeRules(existing);
  const rules = mergeRules([...before, rule]);
  const added = !before.some((r) => r.id === rule.id);
  return {
    ok: true,
    added,
    rule,
    rules,
    layer: rule.layer,
    scene: rule.scene,
    reasonLayer: classifyLayer(sanitizeReason(input.reason)).layer,
  };
}
