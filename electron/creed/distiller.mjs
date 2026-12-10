/**
 * C4 · 经验蒸馏（纯函数，零 Electron / 网络 / 文件依赖）
 *
 * 把「一次会话 / 一次自动化运行」里的失败与纠正信号，蒸馏成可复用的拦网规则，
 * 写进既有 userData/creed/rules.json，下次自动注入（与 C3 同一条链路）。
 *
 * 与 C3 的分工：
 *   - C3 rule-writer：单条驳回理由 → 一条规则（同步、逐次）；
 *   - C4 distiller：一段会话 / 一次 run 的多信号 → 少量规则（显式、批量），
 *     复用 C3 的归类、脱敏与归一化，不重复实现判层逻辑。
 *
 * 安全与成本边界（不可放宽）：
 *   1. 只收「失败 / 纠正 / 未过」信号，不把对话正文或成果全文蒸馏成规则；
 *   2. 每条都经 C3 sanitizeReason 脱敏，凭据、端点、key= 一律不落盘；
 *   3. 一次最多 3 条，mergeRules 去重、总上限 12；无信号时明确返回空，不制造噪声；
 *   4. 本模块只产出规则结构，不写文件——落盘由两个入口的 wire 统一执行。
 */
import { rejectionToRule } from "./rule-writer.mjs";
import { mergeRules, normalizeRule } from "./style-rules.mjs";

const MAX_DISTILLED = 3;
const MAX_TURNS = 40;
const FAILURE_RE =
  /失败|错误|没过|未通过|驳回|超时|中断|不对|应该|改成|重做|漏|不行|不达标|无法|异常|待确认|pending/i;
const CORRECTION_RE = /不对|应该|改成|重做|漏了|又犯|不行|不要这样|换成/;

function toRule(text, meta, source) {
  if (typeof text !== "string" || !text.trim()) return null;
  const base = rejectionToRule({
    reason: text,
    title: meta.title,
    goal: meta.goal,
    origin: meta.origin,
  });
  if (!base) return null;
  // source 只改归因，不改 id：同一教训与 C3 回写规则会按文本去重，不重复占规则位。
  return normalizeRule({ ...base, source });
}

function finish(rules, emptyReason) {
  const picked = mergeRules(rules).slice(0, MAX_DISTILLED);
  return {
    ok: true,
    rules: picked,
    distilled: picked.map((r) => ({
      id: r.id,
      layer: r.layer || "",
      scene: r.scene,
      text: r.text,
    })),
    skipped: picked.length === 0,
    reason: picked.length ? "蒸馏出 " + picked.length + " 条拦网规则" : emptyReason,
  };
}

/**
 * 工作模式会话蒸馏：只看可见 turn 文本，不读模型消息里的工具原文。
 * input: { turns:[{role,text}], workEnabled?, goal?, origin? }
 */
export function distillConversation(input = {}) {
  const turns = Array.isArray(input.turns) ? input.turns.slice(-MAX_TURNS) : [];
  const meta = {
    title: String(input.goal || "").slice(0, 120),
    goal: String(input.goal || "").slice(0, 200),
    origin: "human",
  };
  const picked = [];
  for (const t of turns) {
    if (picked.length >= MAX_DISTILLED) break;
    const role = String(t?.role || "");
    const text = String(t?.text || "").slice(0, 240);
    if (role === "assistant" && FAILURE_RE.test(text))
      picked.push(toRule(text, meta, "distill:chat"));
    if (role === "user" && CORRECTION_RE.test(text))
      picked.push(toRule(text, meta, "distill:chat"));
  }
  return finish(picked.filter(Boolean), "本次会话没有失败或纠正信号，未蒸馏（不制造噪声规则）");
}

/**
 * 项目群运行蒸馏：只取结构化结果里的失败理由，不读 artifact 正文。
 * input: { summary?:object, audit?:any[], goal? }
 */
export function distillRun(input = {}) {
  const summary = input.summary && typeof input.summary === "object" ? input.summary : {};
  const meta = {
    title: String(summary.goal || input.goal || "").slice(0, 120),
    goal: String(summary.goal || input.goal || "").slice(0, 200),
    origin: "model",
  };
  const reasons = [];
  for (const task of Array.isArray(summary.tasks) ? summary.tasks : []) {
    if (task?.status === "accepted") continue;
    if (task?.note) reasons.push(String(task.note));
    for (const f of Array.isArray(task?.reviewChecklist?.failed) ? task.reviewChecklist.failed : [])
      if (f?.reason) reasons.push(String(f.reason));
  }
  const delivery = summary.delivery && typeof summary.delivery === "object" ? summary.delivery : {};
  for (const item of Array.isArray(delivery.items) ? delivery.items : [])
    if (item && item.ok === false && item.reason) reasons.push(String(item.reason));
  if (Array.isArray(summary.tasks) && summary.tasks.some((t) => t?.status === "inflight"))
    reasons.push("任务到点仍有在途未完成，下次应缩短单任务范围");

  const picked = [];
  for (const reason of reasons.slice(0, 12)) {
    if (picked.length >= MAX_DISTILLED) break;
    picked.push(toRule(reason, meta, "distill:run"));
  }
  return finish(
    picked.filter(Boolean),
    "本次运行没有失败信号，未蒸馏（终检可交付时不制造噪声规则）",
  );
}

/** 统一入口：kind=chat 走会话，kind=run 走运行；未知值 fail-closed 返回空。 */
export function distill(input = {}) {
  const kind = String(input?.kind || "");
  if (kind === "chat") return distillConversation(input);
  if (kind === "run") return distillRun(input);
  return { ok: false, rules: [], distilled: [], skipped: true, reason: "未知蒸馏来源" };
}
