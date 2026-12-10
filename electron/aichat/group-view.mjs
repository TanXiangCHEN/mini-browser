/**
 * 新一轮 P0-B · 任务分组视图的纯计算模块（无 Electron / 网络依赖）
 *
 * 只做三件事，全部可自检：
 *   1. 分组名校验（非空 / 无禁用字符 / ≤40 字）
 *   2. 未读与状态标记判定（沿用 P0 状态机）
 *   3. 置顶 → 最近 → 分组三段投影 + 分组折叠时的状态聚合
 *
 * 纪律：状态只描述生命周期，不参与任何权限判定；archived 不参与聚合；
 *       本模块不读绝对路径、不打开任何文件、不产生副作用。
 */

export const MAX_GROUP_NAME_CHARS = 40;
/** 文件名禁用字符 + 空白控制字符 */
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001F\u007F]/;

/** 分组名校验：返回规范化名称，非法返回空串（调用方据此置灰按钮） */
export function validGroupName(name) {
  const s = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!s || s.length > MAX_GROUP_NAME_CHARS) return "";
  if (BAD_NAME.test(s)) return "";
  return s;
}

/** 未读：仅已完成任务且正文在最后一次查看之后更新才算未读 */
export function isUnread(c) {
  if (!c || c.status !== "done") return false;
  const updated = Number(c.updatedAt) || 0;
  const viewed = Number(c.lastViewedAt) || 0;
  return updated > viewed;
}

/** 状态标记：null / confirm / unread / failed / running，archived 无标记 */
export function statusMark(c) {
  if (!c || c.status === "archived") return null;
  if (c.status === "waiting") return "confirm";
  if (isUnread(c)) return "unread";
  if (c.status === "failed") return "failed";
  if (c.status === "running") return "running";
  return null;
}

/** 聚合优先级：待确认 > 已完成未读 > 失败 > 进行中 */
const MARK_PRIORITY = { confirm: 4, unread: 3, failed: 2, running: 1 };
export function aggregateStatus(convs) {
  let best = null;
  for (const c of Array.isArray(convs) ? convs : []) {
    const mark = statusMark(c);
    if (mark && (!best || MARK_PRIORITY[mark] > MARK_PRIORITY[best])) best = mark;
  }
  return best;
}

/** 三段投影：置顶 → 最近（未分组）→ 分组（只含有任务的组） */
export function buildSections(convs, groups) {
  const all = Array.isArray(convs) ? convs : [];
  const byRecent = (a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0);
  const pinned = all.filter((c) => !!c.pinned).sort(byRecent);
  const known = new Set((Array.isArray(groups) ? groups : []).map((g) => String(g.id || "")));
  const recent = all.filter((c) => !c.pinned && (!c.taskGroup || !known.has(c.taskGroup))).sort(byRecent);
  const groupRows = (Array.isArray(groups) ? groups : [])
    .map((g) => {
      const items = all.filter((c) => !c.pinned && c.taskGroup === String(g.id || ""));
      return {
        id: String(g.id || ""),
        name: String(g.name || g.id || "未命名分组"),
        pinned: !!g.pinned,
        sortOrder: Number(g.sortOrder) || 0,
        items: items.sort(byRecent),
        count: items.length,
        aggregate: aggregateStatus(items),
      };
    })
    .filter((g) => g.count > 0)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  // 置顶区整体聚合：分组里已单独算过，这里只统计置顶会话
  return {
    pinned: { items: pinned, aggregate: aggregateStatus(pinned) },
    recent: { items: recent, aggregate: aggregateStatus(recent) },
    groups: groupRows,
  };
}

/** 折叠区标题的聚合文案；null 表示无标记 */
export const MARK_LABELS = Object.freeze({
  confirm: "待确认",
  unread: "已完成未读",
  failed: "有失败",
  running: "进行中",
});
export function aggregateLabel(mark) {
  return mark ? MARK_LABELS[mark] || "" : "";
}
