/* 由 build-readonly.mjs 从 readonly-snapshot.mjs 生成，请勿手改。 */
(function (global) {
'use strict';
/**
 * Android 只读镜像快照（v0.2.0）— 桌面侧导出与脱敏
 *
 * 设计边界：
 *   - 这是「镜像」不是「同步」：桌面导出一份脱敏静态快照，手机端只能读，
 *     不持有桌面数据库、不接受任何写请求。
 *   - 白名单字段：connections 只取 id/label/provider/model/ready；
 *     jobs 不读 cmd/argv；memories 的 text 二次脱敏；skills 只取 id/enabled。
 *   - fail-closed：可疑条目整条丢弃并计数，绝不把原文塞进快照。
 *   - 本模块无 import，可被 build-readonly.mjs 原样转成浏览器 IIFE。
 */

const SNAPSHOT_VERSION = "0.2.0";

const SNAPSHOT_LIMITS = Object.freeze({
  connections: 20,
  memories: 200,
  jobs: 50,
  skills: 100,
  textChars: 400,
  labelChars: 80,
  idChars: 64,
});

/** 顶层字段白名单：多一个字段即拒绝，防止注入额外数据面 */
const SNAPSHOT_FIELDS = Object.freeze([
  "version",
  "generatedAt",
  "source",
  "connections",
  "memories",
  "jobs",
  "skills",
]);

const SECRET_PATTERNS = [
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|cookie|authorization)\s*[:=]\s*["']?[^\s"',;]{6,}/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /-----BEGIN\s+[A-Z ]*PRIVATE\s+KEY-----/g,
  /\b\d{17}[\dXx]\b/g,
];

const RESIDUAL_PATTERN =
  /\bsk-[A-Za-z0-9_-]{16,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b|\b\d{17}[\dXx]\b|\[已脱敏\]/;

/** 文本脱敏：命中即替换；结果过长直接裁剪，不做截断拼接绕过 */
function redactSecrets(text, maxChars = SNAPSHOT_LIMITS.textChars) {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[已脱敏]");
  out = out.replace(/\s+/g, " ").trim();
  if (out.length > maxChars) out = out.slice(0, maxChars) + "…";
  return out;
}

/** 残留凭据检测：脱敏后仍像令牌的条目整条丢弃 */
function hasResidualSecret(text) {
  // [已脱敏] 本身是合规标记，单独出现不算残留
  const stripped = String(text ?? "").replaceAll("[已脱敏]", "");
  return RESIDUAL_PATTERN.test(stripped);
}

const clip = (v, n) => String(v ?? "").slice(0, n);

function scheduleLabel(schedule) {
  let s = schedule;
  if (typeof s === "string") {
    try {
      s = JSON.parse(s);
    } catch {
      return "未知调度";
    }
  }
  if (!s || typeof s !== "object") return "未知调度";
  if (s.kind === "once") return "一次性";
  if (s.kind === "every") {
    const min = Math.round(Number(s.everyMs || 0) / 60000);
    return Number.isFinite(min) && min > 0 ? `每 ${min} 分钟` : "周期任务";
  }
  if (s.kind === "cron") return `cron ${clip(s.expr, 40)} · ${clip(s.tz || "Asia/Shanghai", 32)}`;
  return "未知调度";
}

/**
 * 组装快照。输入全部来自桌面侧，输出只有白名单字段。
 * @returns {{ok: true, snapshot: object, stats: {rejected: number, reasons: string[]}}}
 */
function buildSnapshot(input = {}) {
  const rejected = [];
  const reason = (code) => rejected.push(code);

  const connections = [];
  for (const c of Array.isArray(input.connections) ? input.connections : []) {
    if (!c || typeof c !== "object") {
      reason("BAD_CONNECTION");
      continue;
    }
    const label = redactSecrets(c.label, SNAPSHOT_LIMITS.labelChars);
    const model = redactSecrets(c.model, SNAPSHOT_LIMITS.labelChars);
    if (hasResidualSecret(label) || hasResidualSecret(model)) {
      reason("CONNECTION_SECRET");
      continue;
    }
    connections.push({
      id: clip(c.id, SNAPSHOT_LIMITS.idChars),
      label,
      provider: clip(c.provider, 32),
      model,
      ready: c.ready === true,
    });
    if (connections.length >= SNAPSHOT_LIMITS.connections) break;
  }

  const memories = [];
  for (const m of Array.isArray(input.memories) ? input.memories : []) {
    if (!m || typeof m !== "object") {
      reason("BAD_MEMORY");
      continue;
    }
    const text = redactSecrets(m.text);
    // 整条都是凭据的记忆不进镜像：留一个「[已脱敏]」占位也没有审阅价值。
    if (!text || hasResidualSecret(text) || /^\[已脱敏\]…?$/.test(text)) {
      reason("MEMORY_SECRET");
      continue;
    }
    memories.push({
      id: clip(m.id, SNAPSHOT_LIMITS.idChars),
      kind: clip(m.kind, 24),
      text,
      source: clip(m.source, 24),
      createdAt: Number(m.createdAt) || 0,
    });
    if (memories.length >= SNAPSHOT_LIMITS.memories) break;
  }

  const jobs = [];
  for (const j of Array.isArray(input.jobs) ? input.jobs : []) {
    if (!j || typeof j !== "object") {
      reason("BAD_JOB");
      continue;
    }
    const name = redactSecrets(j.name, SNAPSHOT_LIMITS.labelChars);
    if (hasResidualSecret(name)) {
      reason("JOB_SECRET");
      continue;
    }
    jobs.push({
      id: clip(j.id, SNAPSHOT_LIMITS.idChars),
      name,
      kind: clip(j.kind, 16),
      schedule: scheduleLabel(j.schedule),
      nextAt: Number(j.nextAt) || 0,
      lastStatus: clip(j.lastStatus, 24),
      enabled: j.enabled === true || j.enabled === 1,
    });
    if (jobs.length >= SNAPSHOT_LIMITS.jobs) break;
  }

  const skills = [];
  for (const s of Array.isArray(input.skills) ? input.skills : []) {
    if (!s || typeof s !== "object") {
      reason("BAD_SKILL");
      continue;
    }
    const id = clip(s.id, SNAPSHOT_LIMITS.idChars);
    if (!id) {
      reason("EMPTY_SKILL");
      continue;
    }
    skills.push({ id, enabled: s.enabled === true });
    if (skills.length >= SNAPSHOT_LIMITS.skills) break;
  }

  return {
    ok: true,
    snapshot: {
      version: SNAPSHOT_VERSION,
      generatedAt: Number(input.generatedAt) || Date.now(),
      source: input.source === "empty" ? "empty" : "desktop-userdata",
      connections,
      memories,
      jobs,
      skills,
    },
    stats: { rejected: rejected.length, reasons: rejected },
  };
}

/** Android 侧校验：只读面板在渲染前必须过这一关 */
function validateSnapshot(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    return { ok: false, code: "NOT_OBJECT", error: "快照不是对象" };
  const keys = Object.keys(obj);
  const extra = keys.filter((k) => !SNAPSHOT_FIELDS.includes(k));
  if (extra.length) return { ok: false, code: "EXTRA_FIELD", error: "快照含未知字段：" + extra.join(",") };
  for (const k of SNAPSHOT_FIELDS) {
    if (!keys.includes(k)) return { ok: false, code: "MISSING_FIELD", error: "快照缺字段：" + k };
  }
  if (obj.version !== SNAPSHOT_VERSION)
    return { ok: false, code: "BAD_VERSION", error: "快照版本不匹配" };
  if (!Number.isFinite(obj.generatedAt))
    return { ok: false, code: "BAD_TIME", error: "生成时间非法" };
  if (obj.source !== "empty" && obj.source !== "desktop-userdata")
    return { ok: false, code: "BAD_SOURCE", error: "快照来源非法" };

  const groups = [
    ["connections", SNAPSHOT_LIMITS.connections],
    ["memories", SNAPSHOT_LIMITS.memories],
    ["jobs", SNAPSHOT_LIMITS.jobs],
    ["skills", SNAPSHOT_LIMITS.skills],
  ];
  for (const [name, limit] of groups) {
    const arr = obj[name];
    if (!Array.isArray(arr) || arr.length > limit)
      return { ok: false, code: "BAD_ARRAY", error: name + " 不是数组或超出上限" };
    for (const item of arr) {
      if (!item || typeof item !== "object" || Array.isArray(item))
        return { ok: false, code: "BAD_ITEM", error: name + " 含非对象条目" };
      if (hasResidualSecret(JSON.stringify(item)))
        return { ok: false, code: "SECRET_IN_SNAPSHOT", error: name + " 含疑似凭据" };
    }
  }
  return { ok: true };
}


if (global) {
  global.__readonlySnapshot = {
    SNAPSHOT_VERSION, SNAPSHOT_LIMITS, SNAPSHOT_FIELDS,
    redactSecrets, hasResidualSecret, buildSnapshot, validateSnapshot,
  };
}
})(typeof window !== 'undefined' ? window : undefined);
