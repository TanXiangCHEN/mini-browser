/**
 * AI 项目群 · 用户指定任务 / 管理员分配任务（第一期）
 *
 * 两类来源共用同一套任务字段，靠 origin 区分：
 *   user  ：用户在面板里手动指定，可指派给某个成员；
 *   admin ：管理员（规划器）拆解产出，由匹配器指派成员。
 *
 * 「管理员分配可视化」= 每个任务带 assignee / assigneeName / origin，
 * 面板据此渲染「谁派的任务、派给谁」，而不是只显示标题。
 *
 * 安全边界：
 *   1. 纯函数：只做字段收敛与去重，不执行任务、不接触密钥；
 *   2. assignee 只接受成员清单里的 id（白名单），否则置空并回退 local 通道；
 *   3. 用户任务数量上限 20，标题/验收标准按长度截断，防注入超长文本。
 */

const MAX_TASKS = 20;
const MAX_TITLE = 120;
const MAX_TEXT = 300;
const CHANNELS = ["local", "peer"];

function clean(value, max) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

/**
 * 规范化用户指定任务。
 * @param {Array} raw 面板提交的任务数组
 * @param {Array} members 成员清单（buildMembers 输出，含 id/kind/name）
 */
export function normalizeManualTasks(raw = [], members = []) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map(
    (Array.isArray(members) ? members : []).map((m) => [String(m?.id), m]),
  );
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const title = clean(item.title ?? item.task, MAX_TITLE);
    if (!title) continue;
    let id = clean(item.id, 80) || "user-" + (out.length + 1);
    if (seen.has(id)) id = id + "-" + (out.length + 1);
    seen.add(id);
    const wantedChannel = CHANNELS.includes(item.channel) ? item.channel : null;
    const member = byId.get(String(item.assignee ?? "")) || null;
    const channel = wantedChannel || (member?.kind === "peer" ? "peer" : "local");
    out.push({
      id,
      title,
      project: clean(item.project, 80),
      label: clean(item.label, 30) || "general",
      channel,
      acceptance: clean(item.acceptance, MAX_TEXT),
      origin: "user",
      assignee: member ? member.id : "",
      assigneeName: member ? clean(member.name, 40) : "",
    });
    if (out.length >= MAX_TASKS) break;
  }
  return out;
}

/** 规划器产出的任务标记为 admin 来源；assignee 由匹配器输出（白名单身份）。 */
export function markAdminTasks(specs = [], assignments = new Map()) {
  if (!Array.isArray(specs)) return [];
  return specs.map((s, i) => {
    const base = { ...(s || {}) };
    const guest = assignments instanceof Map ? assignments.get(String(base.id ?? "")) : null;
    const assignee = clean(guest?.id ?? base.assignee, 80);
    return {
      ...base,
      id: clean(base.id, 80) || "task-" + (i + 1),
      origin: "admin",
      assignee,
      assigneeName: clean(guest?.name ?? base.assigneeName, 40),
    };
  });
}

/**
 * 合并用户任务与规划任务：用户任务在前，按 id 去重，总量不超过上限。
 * 用户显式指定的任务优先保留——这是「用户指定 vs 管理员分配」的语义保证。
 */
export function mergeTasks(manual = [], planned = [], maxTasks = MAX_TASKS) {
  const limit = Math.max(1, Math.min(MAX_TASKS, Number(maxTasks) || MAX_TASKS));
  const seen = new Set();
  const out = [];
  for (const t of [...(Array.isArray(manual) ? manual : []), ...(Array.isArray(planned) ? planned : [])]) {
    if (!t || typeof t !== "object") continue;
    const id = String(t.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

export const MANUAL_TASK_LIMIT = MAX_TASKS;
