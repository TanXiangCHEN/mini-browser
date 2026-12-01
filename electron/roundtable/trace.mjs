/**
 * A-04 协作轨迹（纯逻辑，零 electron 依赖）
 *
 * 结论、引用、反方质疑、验收与交付物之间形成可追踪关系：
 *   从最终产物 artifactId 可回查「谁说、依据是什么、谁质疑、谁验收」。
 *
 * 红线：
 *   - 不伪造来源：每条边必须带 actor 与至少一项依据（claim/challenge/evidence），
 *     verify() 会标出无 actor 或无依据的脏边；
 *   - 人工可修正错误关联：correct() 只改关系不改原文，并留 correction 归因记录；
 *   - 审计只记归因，不记录正文载荷；UI 展示的正文由调用方另取。
 */
import { randomBytes } from "node:crypto";

const EDGE_KINDS = Object.freeze([
  "claim",
  "evidence",
  "challenge",
  "response",
  "accept",
  "artifact",
]);
const ROLES = Object.freeze(["检索员", "筛选员", "质疑员", "验收员", "主持人", "用户"]);
const CAP = 4000;
const ID = () => "tr-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");

function clean(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, limit);
}

/**
 * @param deps.store 可选持久化：{ getJson(key, fallback), setJson(key, value) }
 *                   不传则纯内存（测试无需落盘）。
 */
export function createTrace(deps = {}) {
  const store = deps.store;
  const now = deps.now || (() => Date.now());
  const KEY = "roundtable-trace";
  let edges = [];
  let corrections = [];
  if (store) {
    const saved = store.getJson(KEY, null);
    if (saved && Array.isArray(saved.edges)) edges = saved.edges.slice(-CAP);
    if (saved && Array.isArray(saved.corrections)) corrections = saved.corrections.slice(-CAP);
  }

  function persist() {
    if (!store) return;
    store.setJson(KEY, { edges, corrections });
  }

  function actorOf(input) {
    const actor = clean(input.actor, 60);
    return actor || "未署名";
  }

  /** 加一条关系边；from/to 是 {type,id}，例如 {type:'claim',id:'c1'} */
  function record(input = {}) {
    const kind = EDGE_KINDS.includes(input.kind) ? input.kind : "";
    if (!kind) return { ok: false, error: "未知轨迹关系：" + clean(input.kind, 20) };
    const from = input.from || {};
    const to = input.to || {};
    const edge = {
      id: ID(),
      kind,
      from: { type: clean(from.type, 20), id: clean(from.id, 80) },
      to: { type: clean(to.type, 20), id: clean(to.id, 80) },
      actor: actorOf(input),
      role: ROLES.includes(input.role) ? input.role : clean(input.role, 40),
      // 依据只记归因指针（锚点/来源 id），不记正文
      basis: clean(input.basis, 200),
      at: Number(input.at) || now(),
      artifactId: clean(input.artifactId, 80),
      taskId: clean(input.taskId, 80),
      groupId: clean(input.groupId, 80),
    };
    edges.push(edge);
    if (edges.length > CAP) edges = edges.slice(-CAP);
    persist();
    return { ok: true, edgeId: edge.id };
  }

  /** 从产物回查完整链：结论 → 依据 → 质疑 → 回应 → 验收 */
  function query(artifactId, opts = {}) {
    const id = clean(artifactId, 80);
    if (!id) return { ok: false, error: "缺少交付物 id" };
    const related = edges.filter((e) => e.artifactId === id || e.to.id === id || e.from.id === id);
    const byKind = (kind) => related.filter((e) => e.kind === kind);
    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 200));
    return {
      ok: true,
      artifactId: id,
      claims: byKind("claim").slice(0, limit).map(project),
      evidence: byKind("evidence").slice(0, limit).map(project),
      challenges: byKind("challenge").slice(0, limit).map(project),
      responses: byKind("response").slice(0, limit).map(project),
      acceptances: byKind("accept").slice(0, limit).map(project),
      artifacts: byKind("artifact").slice(0, limit).map(project),
      total: related.length,
      truncated: related.length > limit * 6,
    };
  }

  function project(e) {
    return {
      edgeId: e.id,
      from: { ...e.from },
      to: { ...e.to },
      actor: e.actor,
      role: e.role,
      basis: e.basis,
      at: e.at,
    };
  }

  /** 人工修正错误关联：只改 from/to/basis，留归因，不动原文、不伪造来源 */
  function correct(edgeId, patch = {}) {
    const id = clean(edgeId, 80);
    const edge = edges.find((e) => e.id === id);
    if (!edge) return { ok: false, error: "轨迹边不存在：" + id };
    const before = {
      from: { ...edge.from },
      to: { ...edge.to },
      basis: edge.basis,
    };
    if (patch.from) edge.from = { type: clean(patch.from.type, 20), id: clean(patch.from.id, 80) };
    if (patch.to) edge.to = { type: clean(patch.to.type, 20), id: clean(patch.to.id, 80) };
    if (patch.basis !== undefined) edge.basis = clean(patch.basis, 200);
    corrections.push({
      id: ID(),
      edgeId: id,
      actor: actorOf(patch),
      reason: clean(patch.reason, 300),
      at: now(),
      before,
      after: { from: { ...edge.from }, to: { ...edge.to }, basis: edge.basis },
    });
    if (corrections.length > CAP) corrections = corrections.slice(-CAP);
    persist();
    return { ok: true, edgeId: id, correctionId: corrections.slice(-1)[0].id };
  }

  /** 自检：标出脏边（无 actor / 无依据 / 无端点）与修正记录，不自动改写 */
  function verify() {
    const dirty = [];
    for (const e of edges) {
      const reasons = [];
      if (!e.actor || e.actor === "未署名") reasons.push("缺归因");
      if (!e.basis) reasons.push("缺依据");
      if (!e.from.id || !e.to.id) reasons.push("缺端点");
      if (reasons.length) dirty.push({ edgeId: e.id, reasons });
    }
    return {
      ok: dirty.length === 0,
      edgeCount: edges.length,
      correctionCount: corrections.length,
      dirty,
    };
  }

  function stats() {
    return {
      edges: edges.length,
      corrections: corrections.length,
      byKind: EDGE_KINDS.reduce((acc, k) => {
        acc[k] = edges.filter((e) => e.kind === k).length;
        return acc;
      }, {}),
    };
  }

  return {
    record,
    query,
    correct,
    verify,
    stats,
    list: () => edges.map(project),
    corrections: () => corrections.map((c) => ({ ...c })),
    close: () => {},
  };
}
