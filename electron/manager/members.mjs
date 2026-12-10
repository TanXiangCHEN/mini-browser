/**
 * AI 项目群 · 自动化任务「成员」统一视图（第一期）
 *
 * 把两类执行者统一成一份脱敏成员清单：
 *   local：设置里的 AI 连接（含手动添加的本地模型），走 aichat failover；
 *   peer ：项目群嘉宾（CLI / join 智能体），走 roundtable 内核派单。
 *
 * 安全边界（不可放宽）：
 *   1. 纯函数：只读注入的公开状态，不发网络、不读文件、不碰 Electron；
 *   2. 只输出身份与能力（id/name/kind/model/role/capability/hasKey/hasToken/ready）；
 *      endpoint / apiKey / keyRef / joinToken / command / args / envAllowlist 一律不出现；
 *   3. id 前缀区分来源（local: / peer:），避免跨类撞车；字段按上限截断；
 *   4. 勾选解析 fail-closed：未知 id 一律忽略，不静默扩权。
 */

export const MEMBER_KINDS = Object.freeze(["local", "peer"]);
export const LOCAL_PREFIX = "local:";
export const PEER_PREFIX = "peer:";

const MAX_TEXT = 80;

function clean(value, max = MAX_TEXT) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

/** 从 aichat publicState().connections 提取本地成员。 */
export function localMembersFromConnections(connections = []) {
  if (!Array.isArray(connections)) return [];
  const out = [];
  const seen = new Set();
  for (const c of connections) {
    if (!c || typeof c !== "object") continue;
    const id = clean(c.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const model = clean(c.model, 80);
    const name = clean(c.label, 40) || model || id;
    out.push({
      id: LOCAL_PREFIX + id,
      name,
      kind: "local",
      source: "connection",
      model,
      capability: "general",
      hasKey: c.hasKey === true,
      ready: c.ready === true,
      // 手动添加的本地成员可移除，设置里原有连接只归设置页管理
      removable: id.startsWith("mgr-"),
    });
  }
  return out;
}

/** 从 roundtable stateForUI().participants 提取嘉宾成员。 */
export function peerMembersFromParticipants(participants = []) {
  if (!Array.isArray(participants)) return [];
  const out = [];
  const seen = new Set();
  for (const p of participants) {
    if (!p || typeof p !== "object") continue;
    const id = clean(p.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id: PEER_PREFIX + id,
      name: clean(p.name, 40) || clean(p.role, 40) || id,
      kind: "peer",
      source: "participant",
      model: clean(p.model, 80),
      role: clean(p.role, 40),
      // 只标类型，不暴露 command/args/env——桌面 CLI 成员可由管理者唤醒
      runner: String(p.adapter || "") === "cli" ? "cli" : "",
      capability: clean(p.capability, 30) || "general",
      hasKey: false,
      hasToken: p.hasToken === true,
      ready: true,
      removable: false,
    });
  }
  return out;
}

/** 合并两类成员，本地在前；不做任何网络或文件操作。 */
export function buildMembers({ connections, participants } = {}) {
  return [
    ...localMembersFromConnections(connections),
    ...peerMembersFromParticipants(participants),
  ];
}

/** 勾选解析：只接受清单里出现的 id；返回 members 子集与派生的执行通道。 */
export function resolveSelection(members = [], selected = []) {
  const allow = new Map(
    (Array.isArray(members) ? members : []).map((m) => [String(m?.id), m]),
  );
  const picked = [];
  const seen = new Set();
  for (const raw of Array.isArray(selected) ? selected : []) {
    const id = String(raw ?? "");
    if (!allow.has(id) || seen.has(id)) continue;
    seen.add(id);
    picked.push(allow.get(id));
  }
  const channels = [];
  if (picked.some((m) => m.kind === "local")) channels.push("local");
  if (picked.some((m) => m.kind === "peer")) channels.push("peer");
  return { members: picked, channels };
}

/** 生成手动添加成员的稳定 id（不用时间戳碰撞，交给调用方传入随机串）。 */
export function manualConnectionId(suffix) {
  return "mgr-" + clean(suffix, 40).replace(/[^A-Za-z0-9_-]/g, "") || "mgr-local";
}
