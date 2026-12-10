/**
 * AI 项目群 · 管理者拆解器（M2）
 *
 * 把 run.goal 交给模型拆成结构化任务数组。零 Electron / 网络依赖：
 *   send(messages, temperature) → Promise<{ text }>  由 wire 层注入（真机走 aichat failover）。
 *
 * 真机依据：scripts/manager-model-e2e-child.mjs（ark-v41 / deepseek-v4-1-flash）：
 *   3 档连接可用、planner prompt 稳定产出 3 任务 JSON、平均 ~4s / 约 300 token。
 *
 * 安全边界：
 *   1. 结构化输出 fail-closed：解析不出 JSON 数组就抛 PLAN_FAILED，绝不把正文当任务；
 *   2. 每个任务字段按白名单收敛（id/title/project/label/channel/acceptance），
 *      模型塞进来的额外字段（含 key/endpoint）一律丢弃；
 *   3. channel 只允许 local/peer，其它值归 local，由编排器再次校验；
 *   4. 不记录模型原文到审计，不把 endpoint/key 放进任何返回值。
 */
import { taskFail } from "./failures.mjs";
import { stylePlanInstruction } from "./style.mjs";
import { agentCreed, matchScene } from "../creed/creed.mjs";

const SYSTEM_PROMPT =
  "你是自动化任务管理器的规划器。把用户目标拆成 2-6 个具体、可执行、可独立验收的子任务。" +
  "只输出 JSON 数组，不要解释、不要 markdown 围栏外的文字。" +
  "每项字段：id(短字符串)、title(一句话任务)、project(可选)、label(短标签)、" +
  "channel(local 或 peer)、acceptance(可验收的完成标准一句话)。";

const MAX_TASKS = 20;

/** fail-closed 解析：接受裸数组或 ```json 围栏，其它一律返回 null。 */
export function parsePlan(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  let value = null;
  for (const c of [fenced ? fenced[1].trim() : "", raw]) {
    if (!c) continue;
    try {
      value = JSON.parse(c);
      break;
    } catch {
      /* 继续尝试 */
    }
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const seen = new Set();
  const out = [];
  for (let i = 0; i < Math.min(value.length, MAX_TASKS); i += 1) {
    const item = value[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    let id =
      String(item.id ?? "")
        .trim()
        .slice(0, 80) || "task-" + (i + 1);
    if (seen.has(id)) id = id + "-" + (i + 1);
    seen.add(id);
    const channel = String(item.channel ?? "local").trim() === "peer" ? "peer" : "local";
    out.push({
      id,
      title:
        String(item.title ?? item.task ?? "")
          .trim()
          .slice(0, 120) || "任务 " + (i + 1),
      project: String(item.project ?? "")
        .trim()
        .slice(0, 80),
      label:
        String(item.label ?? "general")
          .trim()
          .slice(0, 30) || "general",
      channel,
      acceptance: String(item.acceptance ?? "")
        .trim()
        .slice(0, 500),
    });
  }
  return out.length ? out : null;
}

/**
 * 创建拆解器。注入 send；未注入时 plan() 抛可恢复的 PLAN_FAILED，不静默失败。
 */
export function createPlanner({ send, onLog } = {}) {
  const log = typeof onLog === "function" ? onLog : () => {};
  return {
    async plan(input = {}) {
      if (typeof send !== "function")
        throw taskFail("PLAN_FAILED", "未接线模型发送器，无法拆解目标");
      const goal = String(input.goal ?? "").trim();
      if (!goal) throw taskFail("PLAN_FAILED", "目标为空，无法拆解");
      const channels =
        Array.isArray(input.channels) && input.channels.length ? input.channels : ["local"];
      const user =
        "目标：" +
        goal +
        "\n可用执行通道：" +
        channels.join(",") +
        (input.groupId ? "\n所属项目群：" + String(input.groupId).slice(0, 80) : "") +
        "\n管理员拆解风格：" +
        stylePlanInstruction(input.adminStyle) +
        (Array.isArray(input.members) && input.members.length
          ? "\n可用成员：" + input.members.map((m) => String(m?.name ?? m?.id ?? "")).filter(Boolean).join("、").slice(0, 300)
          : "");
      let reply;
      try {
        reply = await send(
          [
            {
              role: "system",
              content: SYSTEM_PROMPT + agentCreed("planner", matchScene(goal).scene),
            },
            { role: "user", content: user },
          ],
          0.2,
        );
      } catch (e) {
        throw taskFail(
          "PLAN_FAILED",
          "模型拆解调用失败：" + String(e && e.message ? e.message : e),
        );
      }
      const tasks = parsePlan(reply && reply.text);
      if (!tasks) {
        log("planner: 结构化解析失败（非数组或空）");
        throw taskFail("PLAN_FAILED", "模型没有返回可解析的任务数组，请重试或换目标");
      }
      log("planner: 拆解出 " + tasks.length + " 个任务");
      return tasks;
    },
  };
}
