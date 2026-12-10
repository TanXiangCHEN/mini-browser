/**
 * AI 工作模式 · 任务包（P3-B）
 *
 * 纪律：
 *   - 只带可见对话文本 + 任务元信息 + 产物清单；不带产物正文、二进制、绝对路径；
 *   - 导出逐条过 screenTurnText，命中敏感样式整包拒绝，不做「先导出再脱敏」；
 *   - 导入严格校验 magic/version/字段白名单，未知危险字段 fail-closed；
 *   - 纯 Node 模块：不碰 Electron / fs / 网络。
 */
import { screenTurnText, TASK_STATUSES, MAX_TURNS, MAX_TURN_CHARS } from "./conv-store.mjs";

export const PACK_MAGIC = "omnibox.ai-chat.pack";
export const PACK_VERSION = 1;
export const MAX_PACK_BYTES = 8 * 1024 * 1024;
export const MAX_PACK_TURNS = MAX_TURNS;
export const MAX_PACK_TURN_CHARS = MAX_TURN_CHARS;
export const MAX_PACK_ARTIFACTS = 100;
export const MAX_PACK_TITLE = 80;
export const MAX_PACK_WORKSPACE_NAME = 120;
export const MAX_PACK_LABEL = 200;

const FORBIDDEN_KEYS = new Set([
  "id", "path", "workspaceRef", "content", "argv", "shell", "endpoint", "apiKey",
  "token", "secret", "cookie", "command", "cmdText", "apikey", "authorization",
]);
const STATUS_SET = new Set(TASK_STATUSES);
const ACTIVE_STATUSES = new Set(["running", "paused", "waiting"]);
const ARTIFACT_KINDS = new Set(["report", "csv", "json", "text", "note"]);
const ARTIFACT_STATUSES = new Set(["pending", "accepted", "rejected"]);

function cleanText(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** 工作区只留目录名：即使上游误传完整路径也不进包 */
function workspaceNameOnly(value) {
  const parts = String(value ?? "").split(/[\\/]/).filter(Boolean);
  return cleanText(parts[parts.length - 1] || "", MAX_PACK_WORKSPACE_NAME);
}

function hasForbiddenKey(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((v) => hasForbiddenKey(v, depth + 1));
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(String(key).toLowerCase()) || FORBIDDEN_KEYS.has(String(key)))
      return true;
    if (hasForbiddenKey(child, depth + 1)) return true;
  }
  return false;
}

/** 导入侧归一：本机没有活会话，运行态一律落回 planning */
export function normalizeImportedStatus(status) {
  const s = String(status || "");
  if (!STATUS_SET.has(s) || ACTIVE_STATUSES.has(s)) return "planning";
  return s;
}

/**
 * @param {object} input
 * @param {object} input.conv  history.exportSummary(id) + history.get(id).turns
 * @param {Array} input.artifacts artifactBridge.list({convId}).items
 */
export function buildPack({ conv, artifacts, now = () => new Date() } = {}) {
  const summary = conv?.summary || conv || {};
  const turns = Array.isArray(conv?.turns) ? conv.turns : [];
  const skipped = { turns: 0, artifacts: 0 };
  const cleanTurns = [];
  for (const t of turns) {
    const role = String(t?.role || "");
    if (role !== "user" && role !== "assistant") {
      skipped.turns += 1;
      continue;
    }
    const screened = screenTurnText(t?.text);
    if (!screened.ok) {
      skipped.turns += 1;
      continue;
    }
    cleanTurns.push({ role, text: screened.text });
    if (cleanTurns.length >= MAX_PACK_TURNS) break;
  }
  const cleanArtifacts = [];
  for (const a of Array.isArray(artifacts) ? artifacts : []) {
    const sourceLabel = cleanText(a?.sourceLabel ?? a?.source ?? "", MAX_PACK_LABEL);
    const kind = ARTIFACT_KINDS.has(String(a?.kind || "")) ? String(a.kind) : "report";
    const status = ARTIFACT_STATUSES.has(String(a?.status || "")) ? String(a.status) : "pending";
    const version = Math.max(1, Math.min(9999, Number(a?.version) || 1));
    cleanArtifacts.push({
      title: cleanText(a?.title, 120) || "未命名产物",
      kind,
      status,
      version,
      sourceLabel,
    });
    if (cleanArtifacts.length >= MAX_PACK_ARTIFACTS) break;
  }
  skipped.artifacts = Math.max(0, (Array.isArray(artifacts) ? artifacts.length : 0) - cleanArtifacts.length);
  const rawNow = now();
  const stamp = rawNow instanceof Date ? rawNow : new Date(rawNow);
  return {
    magic: PACK_MAGIC,
    version: PACK_VERSION,
    exportedAt: stamp.toISOString(),
    conversation: {
      title: cleanText(summary.title, MAX_PACK_TITLE) || "导入的对话",
      createdAt: Number(summary.createdAt) || Date.now(),
      updatedAt: Number(summary.updatedAt) || 0,
      status: STATUS_SET.has(String(summary.status || "")) ? String(summary.status) : "planning",
      taskGroup: cleanText(summary.taskGroup, 40),
      tags: Array.isArray(summary.tags)
        ? summary.tags.slice(0, 6).map((t) => cleanText(t, 20)).filter(Boolean)
        : [],
      workspaceName: workspaceNameOnly(summary.workspaceName),
      turns: cleanTurns,
    },
    artifacts: cleanArtifacts,
    skipped,
  };
}

export function serializePack(pack) {
  const text = JSON.stringify(pack, null, 2);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_PACK_BYTES) return { ok: false, code: "PACK_TOO_LARGE", bytes };
  return { ok: true, text, bytes };
}

export function parsePack(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ""), "utf8");
  if (!buf.length) return { ok: false, code: "EMPTY_PACK" };
  if (buf.length > MAX_PACK_BYTES) return { ok: false, code: "PACK_TOO_LARGE" };
  let data;
  try {
    data = JSON.parse(buf.toString("utf8"));
  } catch {
    return { ok: false, code: "BAD_JSON" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, code: "BAD_PACK" };
  if (data.magic !== PACK_MAGIC) return { ok: false, code: "BAD_MAGIC" };
  if (data.version !== PACK_VERSION) return { ok: false, code: "BAD_VERSION" };
  if (hasForbiddenKey(data)) return { ok: false, code: "BAD_PACK_FIELD" };

  const c = data.conversation;
  if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, code: "BAD_CONVERSATION" };
  if (!Array.isArray(c.turns) || c.turns.length > MAX_PACK_TURNS) return { ok: false, code: "BAD_TURNS" };
  const turns = [];
  for (const t of c.turns) {
    if (!t || typeof t !== "object") return { ok: false, code: "BAD_TURNS" };
    const role = String(t.role || "");
    if (role !== "user" && role !== "assistant") return { ok: false, code: "BAD_ROLE" };
    const screened = screenTurnText(t.text);
    if (!screened.ok) return { ok: false, code: "SENSITIVE_PACK" };
    turns.push({ role, text: screened.text });
  }
  const tags = Array.isArray(c.tags)
    ? c.tags.slice(0, 6).map((t) => cleanText(t, 20)).filter(Boolean)
    : [];
  const artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
  if (artifacts.length > MAX_PACK_ARTIFACTS) return { ok: false, code: "BAD_ARTIFACTS" };
  if (artifacts.some((a) => !a || typeof a !== "object" || Array.isArray(a)))
    return { ok: false, code: "BAD_ARTIFACTS" };

  return {
    ok: true,
    value: {
      magic: PACK_MAGIC,
      version: PACK_VERSION,
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt.slice(0, 40) : "",
      conversation: {
        title: cleanText(c.title, MAX_PACK_TITLE) || "导入的对话",
        createdAt: Number(c.createdAt) || Date.now(),
        updatedAt: Number(c.updatedAt) || 0,
        status: STATUS_SET.has(String(c.status || "")) ? String(c.status) : "planning",
        taskGroup: cleanText(c.taskGroup, 40),
        tags,
        workspaceName: workspaceNameOnly(c.workspaceName),
        turns,
      },
      artifacts: artifacts.map((a) => ({
        title: cleanText(a.title, 120) || "未命名产物",
        kind: ARTIFACT_KINDS.has(String(a.kind || "")) ? String(a.kind) : "report",
        status: ARTIFACT_STATUSES.has(String(a.status || "")) ? String(a.status) : "pending",
        version: Math.max(1, Math.min(9999, Number(a.version) || 1)),
        sourceLabel: cleanText(a.sourceLabel, MAX_PACK_LABEL),
      })),
    },
  };
}
