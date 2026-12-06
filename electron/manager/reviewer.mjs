/**
 * AI 项目群 · 管理者验收器（M2）
 *
 * 让模型判断 artifact 是否满足任务验收标准，输出 {verdict, reasons}。
 * 零 Electron / 网络依赖：send(messages, temperature) → Promise<{ text }> 由 wire 注入。
 *
 * 真机依据：scripts/manager-model-e2e-child.mjs（ark-v41）对空 artifact 稳定判 fail
 *   并给出 3 条理由，平均 ~1s / 约 150 token。
 *
 * 安全边界（不可放宽）：
 *   1. 空 artifact 一律 fail，不调用模型——省钱且防止模型误判"无成果通过"；
 *   2. 结构化输出 fail-closed：解析不出 pass/fail 就返回 fail（宁可驳回，不可误通过）；
 *   3. verdict 枚举收敛为 pass/fail，reasons 最多 5 条、每条截断，防注入超长文本；
 *   4. 不把 artifact/模型原文写进审计，不把 endpoint/key 放进任何返回值；
 *   5. 这里只做"判定"，accept/reject 仍由编排器经受信任通道执行，本模块无副作用。
 */
import { taskFail } from "./failures.mjs";

const SYSTEM_PROMPT =
  "你是自动化任务管理器的验收器。判断成果是否满足任务的验收标准。" +
  "只输出 JSON 对象，不要解释。字段：verdict(pass 或 fail)、reasons(字符串数组)。" +
  "成果为空、明显不达标、或缺少验收标准里要求的内容时必须判 fail。" +
  "不确定时倾向 fail。";

const MAX_REASONS = 5;

/** fail-closed 解析：只认 JSON 对象里的 pass/fail；任何异常都返回 fail。 */
export function parseVerdict(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  let value = null;
  for (const c of [fenced ? fenced[1].trim() : "", raw]) {
    if (!c) continue;
    try {
      value = JSON.parse(c);
      break;
    } catch {
      /* 继续 */
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { verdict: "fail", reasons: ["验收输出无法解析，保守驳回"], parsed: false };
  }
  const verdict =
    String(value.verdict ?? "")
      .trim()
      .toLowerCase() === "pass"
      ? "pass"
      : "fail";
  const rawReasons = Array.isArray(value.reasons) ? value.reasons : [value.reason ?? value.message];
  const reasons = rawReasons
    .map((r) =>
      String(r ?? "")
        .trim()
        .slice(0, 200),
    )
    .filter(Boolean)
    .slice(0, MAX_REASONS);
  return {
    verdict,
    reasons: reasons.length ? reasons : [verdict === "pass" ? "验收通过" : "验收未通过"],
    parsed: true,
  };
}

export function createReviewer({ send, onLog } = {}) {
  const log = typeof onLog === "function" ? onLog : () => {};
  return {
    async review(input = {}) {
      const artifact = String(input.artifact ?? "").trim();
      // 硬闸：空成果直接驳回，不烧 token、不给模型误判机会。
      if (!artifact) {
        log("reviewer: 空成果直接驳回");
        return { verdict: "fail", reasons: ["成果为空，没有可验收的内容"], ok: false };
      }
      if (typeof send !== "function") {
        throw taskFail("NO_REVIEWER", "未接线模型发送器，无法验收成果");
      }
      const title = String(input.title ?? "").slice(0, 200);
      const acceptance = String(input.acceptance ?? "").slice(0, 500);
      const user =
        "任务：" +
        (title || "(无标题)") +
        "\n验收标准：" +
        (acceptance || "成果非空且符合任务目标") +
        "\n成果（截断至 4000 字）：\n" +
        artifact.slice(0, 4000);
      let reply;
      try {
        reply = await send(
          [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: user },
          ],
          0.1,
        );
      } catch (e) {
        // 模型不可用时保守驳回（可重试），绝不放行。
        log("reviewer: 模型调用失败，保守驳回");
        return {
          verdict: "fail",
          reasons: ["验收模型不可用：" + String(e && e.message ? e.message : e).slice(0, 160)],
          ok: false,
        };
      }
      const result = parseVerdict(reply && reply.text);
      log("reviewer: verdict=" + result.verdict);
      return {
        verdict: result.verdict,
        reasons: result.reasons,
        ok: result.verdict === "pass",
        parsed: result.parsed,
      };
    },
  };
}
