/**
 * 第五层 · 终检（C2）：交付前跑确定性清单，任一未过就标 pending，不谎报完成。
 *
 * 终检不做「再看一遍全文」这种人肉动作，只验结构与拦网是否生效：
 *   任务是否全部终态、通过项是否有成果、是否按自检清单逐条判定、
 *   归因是否可追溯、工作空间是否同主题唯一可用件、成果里有没有真实凭据形态。
 *
 * 零 Electron / 网络 / 模型依赖：全部是纯规则判定，不额外烧 token；
 * 检查项与验收器共用 selfCheckItems 的语义，但这里只做能机械判定的部分。
 */
import { matchScene, selfCheckItems } from "./creed.mjs";

export const DELIVERY_READY = "ready";
export const DELIVERY_PENDING = "pending";

const SECRET_RE = /sk-[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}/i;

/**
 * @param {object} input
 * @param {any[]} [input.tasks]        编排器的任务数组
 * @param {object} [input.summary]     待交付总结
 * @param {object} [input.workspace]   可选：注入的 workspace-store（提供 assertSingle）
 * @param {Function} [input.now]
 */
export function finalCheck({ tasks = [], summary = {}, workspace = null, now = null } = {}) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const list = Array.isArray(tasks) ? tasks : [];
  const items = [];
  const add = (id, label, ok, reason) =>
    items.push({
      id,
      label,
      ok: ok === true,
      reason: String(reason || "").slice(0, 200),
    });

  const active = list.filter((t) => ["pending", "inflight", "review"].includes(String(t?.status)));
  add(
    "tasks-settled",
    "任务全部终态",
    active.length === 0,
    active.length ? `仍有 ${active.length} 项未收尾` : "无在途任务",
  );

  const accepted = list.filter((t) => t?.status === "accepted");
  const empty = accepted.filter((t) => !String(t?.artifact ?? "").trim());
  add(
    "artifacts-present",
    "通过项均有成果",
    accepted.length > 0 && empty.length === 0,
    accepted.length === 0
      ? "没有可交付的通过项"
      : empty.length
        ? `${empty.length} 项标记通过但成果为空`
        : `${accepted.length} 项成果非空`,
  );

  const unchecked = accepted.filter((t) => {
    const c = t?.reviewChecklist;
    return !c || c.complete !== true || (Array.isArray(c.failed) && c.failed.length > 0);
  });
  add(
    "checklist-passed",
    "自检清单逐条通过",
    accepted.length > 0 && unchecked.length === 0,
    unchecked.length ? `${unchecked.length} 项缺逐条判定或存在未过项` : "逐条判定齐全",
  );

  const noOrigin = accepted.filter((t) => !String(t?.reviewOrigin ?? ""));
  add(
    "origin-traceable",
    "验收归因可追溯",
    accepted.length > 0 && noOrigin.length === 0,
    noOrigin.length ? `${noOrigin.length} 项缺验收归因` : "归因齐全",
  );

  const leaked = accepted.filter((t) => SECRET_RE.test(String(t?.artifact ?? "")));
  add(
    "no-secret",
    "成果无真实凭据形态",
    leaked.length === 0,
    leaked.length ? `${leaked.length} 项成果含疑似凭据` : "未发现凭据形态",
  );

  if (workspace && typeof workspace.assertSingle === "function") {
    let result = null;
    try {
      result = workspace.assertSingle(String(summary?.goal || summary?.runId || ""));
    } catch (e) {
      result = { ok: false, code: "WORKSPACE_CHECK_FAILED", count: -1, files: [] };
      void e;
    }
    add(
      "workspace-single",
      "同主题唯一可用件",
      result?.ok === true,
      result?.ok === true
        ? "正式目录只有一份可用件"
        : `工作空间检查未过（${result?.code || "UNKNOWN"}，${result?.count ?? 0} 份）`,
    );
  }

  const failed = items.filter((x) => !x.ok).map((x) => x.id);
  return {
    status: failed.length ? DELIVERY_PENDING : DELIVERY_READY,
    checkedAt: Number(clock()) || Date.now(),
    items,
    failed,
    checklistTotal: selfCheckItems(matchScene(String(summary?.goal || "")).scene).length,
  };
}
