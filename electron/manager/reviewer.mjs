/**
 * AI 项目群 · 管理者验收器（M2 + C2 第二层自检清单）
 *
 * 让模型按「结构化自检清单」逐条判定成果，输出
 *   { verdict, reasons, checks: [{id, reason}] }
 * 清单与 creed 模块共用 selfCheckItems，验收器不再自由心证：
 *   - checks 里任何一项未过，即使模型写 pass 也强制 fail；
 *   - 模型不回 checks 时用确定性机械兜底判定，并标记 complete:false，
 *     终检据此把交付标 pending，不谎报完成。
 *
 * 零 Electron / 网络依赖：send(messages, temperature) → Promise<{ text }> 由 wire 注入。
 *
 * 安全边界（不可放宽）：
 *   1. 空 artifact 一律 fail，不调用模型——省钱且防止模型误判"无成果通过"；
 *   2. 结构化输出 fail-closed：解析不出 pass/fail 就返回 fail（宁可驳回，不可误通过）；
 *   3. checks 的 id 只允许清单白名单，越权 id 视为未逐条判定；
 *   4. verdict 枚举收敛为 pass/fail，reasons 最多 5 条、每条截断，防注入超长文本；
 *   5. 不把 artifact/模型原文写进审计，不把 endpoint/key 放进任何返回值；
 *   6. 这里只做"判定"，accept/reject 仍由编排器经受信任通道执行，本模块无副作用。
 */
import { taskFail } from "./failures.mjs";
import { styleReviewInstruction } from "./style.mjs";
import {
  agentCreed,
  matchScene,
  selfCheckItems,
} from "../creed/creed.mjs";
import { styleRulesText } from "../creed/style-rules.mjs";

const SYSTEM_PROMPT =
  "你是自动化任务管理器的验收器。必须逐条对照给定的自检清单判定成果。" +
  "只输出 JSON 对象，不要解释。字段：verdict(pass 或 fail)、reasons(字符串数组)、" +
  "checks(未通过项数组，每项 {id, reason}；全部通过填 [])。" +
  "checks 的 id 必须来自清单；只要有一项未通过，verdict 必须为 fail。" +
  "成果为空、明显不达标、缺少验收标准里要求的内容、或不确定时一律 fail。";

const MAX_REASONS = 5;
const SECRET_RE = /sk-[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}/i;

function checklistOf(items, failed, source, complete) {
  return {
    total: items.length,
    failed: failed.slice(0, MAX_REASONS),
    passed: Math.max(0, items.length - failed.length),
    complete: complete === true,
    source,
  };
}

/**
 * 模型没回逐条 checks 时的确定性兜底：只判能机械判定的项，
 * 其余不擅自放行也不擅自驳回，而是标记 complete:false 交给终检标 pending。
 */
export function mechanicalChecklist(artifact, acceptance, items) {
  const failed = [];
  const text = String(artifact ?? "");
  if (!text.trim()) failed.push({ id: "artifact", reason: "成果为空" });
  if (SECRET_RE.test(text)) failed.push({ id: "rule-security", reason: "成果含疑似凭据形态" });
  const wants = String(acceptance ?? "")
    .split(/[，,；;。\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 12)
    .slice(0, 3);
  for (const w of wants) {
    if (!text.includes(w)) failed.push({ id: "acceptance", reason: "成果未覆盖验收点：" + w });
  }
  return {
    total: items.length,
    failed,
    passed: Math.max(0, items.length - failed.length),
    complete: failed.length > 0,
    source: "mechanical",
  };
}

/**
 * fail-closed 解析：只认 JSON 对象里的 pass/fail；任何异常都返回 fail。
 * opts.allowedIds 是清单 id 白名单；传入后 checks 只收白名单内的 id。
 */
export function parseVerdict(text, opts = {}) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const allowed = opts.allowedIds instanceof Set ? opts.allowedIds : null;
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
    return {
      verdict: "fail",
      reasons: ["验收输出无法解析，保守驳回"],
      parsed: false,
      checklist: { total: allowed?.size || 0, failed: [], passed: 0, complete: false, source: "unparsed" },
    };
  }
  let verdict =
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

  const rawChecks = Array.isArray(value.checks) ? value.checks : null;
  const failed = [];
  let invalid = false;
  if (rawChecks) {
    for (const c of rawChecks) {
      const id = String(c?.id ?? "")
        .trim()
        .slice(0, 60);
      const reason = String(c?.reason ?? "")
        .trim()
        .slice(0, 200);
      if (!id || (allowed && !allowed.has(id))) {
        invalid = true;
        continue;
      }
      failed.push({ id, reason: reason || "自检项未通过" });
    }
  }
  const complete = rawChecks !== null && !invalid;
  const total = allowed ? allowed.size : Array.isArray(value.checks) ? value.checks.length : 0;
  // 逐条判定有一项未过，模型写 pass 也不放行；这是第二层硬闸，不靠模型自觉。
  if (complete && failed.length) verdict = "fail";
  const checklist = {
    total,
    failed,
    passed: Math.max(0, total - failed.length),
    complete,
    source: complete ? "model" : "incomplete",
  };
  if (verdict === "fail" && !reasons.length && failed.length)
    reasons.push(...failed.slice(0, MAX_REASONS).map((x) => x.reason));
  if (invalid) reasons.push("自检清单回传了非白名单 id，视为未逐条判定");
  return {
    verdict,
    reasons: reasons.slice(0, MAX_REASONS).length
      ? reasons.slice(0, MAX_REASONS)
      : [verdict === "pass" ? "验收通过" : "验收未通过"],
    parsed: true,
    checklist,
  };
}

export function createReviewer({ send, onLog } = {}) {
  const log = typeof onLog === "function" ? onLog : () => {};
  return {
    async review(input = {}) {
      const artifact = String(input.artifact ?? "").trim();
      const scene = matchScene(String(input.title ?? "") + String(input.acceptance ?? "")).scene;
      const items = selfCheckItems(scene);
      const allowedIds = new Set(items.map((x) => x.id));
      // 硬闸：空成果直接驳回，不烧 token、不给模型误判机会。
      if (!artifact) {
        log("reviewer: 空成果直接驳回");
        return {
          verdict: "fail",
          reasons: ["成果为空，没有可验收的内容"],
          ok: false,
          checklist: checklistOf(items, [{ id: "artifact", reason: "成果为空" }], "hard-gate", true),
        };
      }
      if (typeof send !== "function") {
        throw taskFail("NO_REVIEWER", "未接线模型发送器，无法验收成果");
      }
      const title = String(input.title ?? "").slice(0, 200);
      const acceptance = String(input.acceptance ?? "").slice(0, 500);
      const rules = Array.isArray(input.rules) ? input.rules : [];
      const user =
        "任务：" +
        (title || "(无标题)") +
        "\n验收标准：" +
        (acceptance || "成果非空且符合任务目标") +
        "\n管理员验收风格：" +
        styleReviewInstruction(input.adminStyle) +
        "\n自检清单（逐条判定，未通过项回 id 与理由）：\n" +
        items.map((x, i) => i + 1 + ". [" + x.id + "] " + x.rule).join("\n") +
        styleRulesText(rules, scene) +
        "\n成果（截断至 4000 字）：\n" +
        artifact.slice(0, 4000);
      let reply;
      try {
        reply = await send(
          [
            {
              role: "system",
              content: SYSTEM_PROMPT + agentCreed("reviewer", scene, rules),
            },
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
          checklist: checklistOf(items, [{ id: "model", reason: "验收模型不可用" }], "model-error", false),
        };
      }
      const result = parseVerdict(reply && reply.text, { allowedIds });
      // 模型没按清单逐条回传：用机械兜底；有明确失败项时直接驳回。
      if (!result.checklist.complete) {
        const mechanical = mechanicalChecklist(artifact, acceptance, items);
        result.checklist = mechanical;
        log("reviewer: 模型未逐条判定，使用机械兜底");
        if (mechanical.failed.length) {
          result.verdict = "fail";
          result.reasons = [
            ...result.reasons,
            ...mechanical.failed.map((x) => x.reason),
          ]
            .slice(0, MAX_REASONS)
            .filter(Boolean);
        }
      }
      log("reviewer: verdict=" + result.verdict + " checklist=" + result.checklist.source);
      return {
        verdict: result.verdict,
        reasons: result.reasons,
        ok: result.verdict === "pass",
        parsed: result.parsed,
        checklist: result.checklist,
      };
    },
  };
}
