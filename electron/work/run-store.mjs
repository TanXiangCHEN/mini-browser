/**
 * 工作模式 V2 · 持久化运行仓库
 *
 * 只保存投影状态：运行状态、配置快照、计划、计数和参数哈希。工具正文、
 * 命令原文、审批令牌与密钥都不进入这里。写入采用临时文件 + rename。
 */
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { normalizeWorkConfig } from "./contracts.mjs";
import { sanitizeVerificationRecord } from "./verification.mjs";

export const RUN_STORE_VERSION = 1;
export const RUN_STATUS = Object.freeze({
  PREPARING: "preparing",
  RUNNING: "running",
  PAUSED: "paused",
  WAITING_APPROVAL: "waiting-approval",
  DONE: "done",
  FAILED: "failed",
  INTERRUPTED: "interrupted",
  STOPPED: "stopped",
});

const ACTIVE_STATUSES = new Set([
  RUN_STATUS.PREPARING,
  RUN_STATUS.RUNNING,
  RUN_STATUS.PAUSED,
  RUN_STATUS.WAITING_APPROVAL,
]);
const TERMINAL_STATUSES = new Set([
  RUN_STATUS.DONE,
  RUN_STATUS.FAILED,
  RUN_STATUS.INTERRUPTED,
  RUN_STATUS.STOPPED,
]);
const STATUSES = new Set([...ACTIVE_STATUSES, ...TERMINAL_STATUSES]);
const RUN_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const PATCH_FIELDS = new Set([
  "status",
  "plan",
  "stepIndex",
  "toolCalls",
  "approvals",
  "errorCode",
  "verification",
]);
const EVENT_FIELDS = new Set([
  "type",
  "at",
  "round",
  "tool",
  "argHash",
  "ok",
  "code",
  "chars",
  "ms",
  "approvalId",
]);
const MAX_RUNS = 100;
const MAX_EVENTS = 2_000;
const MAX_EVENT_BYTES = 8 * 1024;
const RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SENSITIVE = [
  /sk-[A-Za-z0-9_-]{6,}/gi,
  /(?:api[_-]?key|token|secret|password|bearer)\s*[:=]\s*[^\s"']+/gi,
];

function fail(code, error) {
  return { ok: false, code, error };
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function safePreview(value, limit = 200) {
  let text = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  for (const pattern of SENSITIVE) text = text.replace(pattern, "[REDACTED]");
  return text.length > limit ? text.slice(0, limit) : text;
}

function safeCode(value) {
  return safePreview(value, 80).replace(/[^a-zA-Z0-9_.:-]/g, "_");
}

function nowValue(fn) {
  const value = Number(fn());
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : Date.now();
}

function writeAtomic(file, text, fs) {
  const temp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2);
  try {
    fs.writeFileSync(temp, text, "utf8");
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      /* ignore */
    }
    throw error;
  }
}

function writeJsonAtomic(file, value, fs) {
  writeAtomic(file, JSON.stringify(value, null, 2) + "\n", fs);
}

function readIndex(file, fs, log) {
  try {
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw?.version !== RUN_STORE_VERSION || !Array.isArray(raw.runs)) return [];
    return raw.runs.filter((run) => run && RUN_ID_RE.test(String(run.runId || "")));
  } catch (error) {
    log("runs: index 读取失败：" + String(error?.message || error));
    return [];
  }
}

function summaryOf(run) {
  return {
    runId: run.runId,
    convId: run.convId,
    turnId: run.turnId,
    status: run.status,
    goalPreview: run.goalPreview,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

function sanitizePlan(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 6)
    .map((step) => safePreview(step, 60))
    .filter(Boolean);
}

function eventCount(file, fs) {
  try {
    if (!fs.existsSync(file)) return 0;
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

function sanitizeEvent(event, fallbackAt) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return fail("BAD_EVENT", "事件必须是对象");
  }
  const type = String(event.type || "").trim();
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(type)) {
    return fail("BAD_EVENT", "事件类型不合法");
  }
  const out = { type };
  if (Number.isFinite(event.at)) out.at = Math.max(0, Math.floor(event.at));
  else out.at = fallbackAt;
  if (Number.isFinite(event.round)) out.round = Math.max(0, Math.floor(event.round));
  if (typeof event.tool === "string") out.tool = safePreview(event.tool, 80);
  if (typeof event.argHash === "string") out.argHash = safePreview(event.argHash, 80);
  if (typeof event.ok === "boolean") out.ok = event.ok;
  if (typeof event.code === "string") out.code = safeCode(event.code);
  for (const key of ["chars", "ms"]) {
    if (Number.isFinite(event[key])) out[key] = Math.max(0, Math.floor(event[key]));
  }
  if (typeof event.approvalId === "string") out.approvalId = safePreview(event.approvalId, 80);
  for (const key of Object.keys(out)) {
    if (!EVENT_FIELDS.has(key)) delete out[key];
  }
  if (JSON.stringify(out).length > MAX_EVENT_BYTES) {
    return fail("EVENT_TOO_LARGE", "事件超过上限");
  }
  return { ok: true, value: out };
}

export function createRunStore({ dir, fs = nodeFs, now = Date.now, log = () => {} } = {}) {
  if (!dir) throw new Error("run store 需要 dir");
  const logger = typeof log === "function" ? log : () => {};
  const runsDir = join(dir, "runs");
  const eventsDir = join(dir, "events");
  const indexPath = join(dir, "index.json");
  fs.mkdirSync(runsDir, { recursive: true });
  fs.mkdirSync(eventsDir, { recursive: true });

  let summaries = readIndex(indexPath, fs, logger);
  const cache = new Map();
  const eventCounts = new Map();

  function runFile(runId) {
    return join(runsDir, runId + ".json");
  }

  function eventFile(runId) {
    return join(eventsDir, runId + ".jsonl");
  }

  function validateRunId(runId) {
    const id = String(runId || "");
    return RUN_ID_RE.test(id) ? id : "";
  }

  function writeIndex() {
    writeJsonAtomic(
      indexPath,
      {
        version: RUN_STORE_VERSION,
        runs: summaries.slice().sort((a, b) => b.updatedAt - a.updatedAt),
      },
      fs,
    );
  }

  function upsertSummary(run) {
    const summary = summaryOf(run);
    summaries = summaries.filter((item) => item.runId !== run.runId);
    summaries.push(summary);
  }

  function removeRunFiles(runId) {
    cache.delete(runId);
    eventCounts.delete(runId);
    summaries = summaries.filter((item) => item.runId !== runId);
    for (const file of [runFile(runId), eventFile(runId)]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* retention is best effort */
      }
    }
  }

  function prune() {
    const cutoff = nowValue(now) - RUN_RETENTION_MS;
    for (const summary of summaries.slice()) {
      if (TERMINAL_STATUSES.has(summary.status) && Number(summary.updatedAt) < cutoff) {
        removeRunFiles(summary.runId);
      }
    }
    while (summaries.length > MAX_RUNS) {
      const oldestTerminal = summaries
        .filter((item) => TERMINAL_STATUSES.has(item.status))
        .sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (!oldestTerminal) break;
      removeRunFiles(oldestTerminal.runId);
    }
    writeIndex();
  }

  function readRun(runId) {
    const id = validateRunId(runId);
    if (!id) return null;
    if (cache.has(id)) return cache.get(id);
    try {
      const file = runFile(id);
      if (!fs.existsSync(file)) return null;
      const run = JSON.parse(fs.readFileSync(file, "utf8"));
      if (
        !run ||
        run.version !== RUN_STORE_VERSION ||
        run.runId !== id ||
        !STATUSES.has(run.status)
      ) {
        return null;
      }
      cache.set(id, run);
      return run;
    } catch (error) {
      logger("runs: 读取失败 " + id + "：" + String(error?.message || error));
      return null;
    }
  }

  function writeRun(run) {
    writeJsonAtomic(runFile(run.runId), run, fs);
    cache.set(run.runId, run);
    upsertSummary(run);
    writeIndex();
  }

  function createRun({ runId, convId = "", turnId = "", goalPreview = "", config = {} } = {}) {
    const id = validateRunId(runId);
    if (!id) return fail("BAD_RUN_ID", "runId 只能是字母、数字、下划线和连字符");
    if (readRun(id)) return fail("RUN_EXISTS", "该运行已存在");
    const normalized = normalizeWorkConfig(config);
    if (!normalized.ok) return fail("BAD_CONFIG", normalized.error);
    const at = nowValue(now);
    const run = {
      version: RUN_STORE_VERSION,
      runId: id,
      convId: safePreview(convId, 80),
      turnId: safePreview(turnId, 80),
      goalPreview: safePreview(goalPreview, 200),
      status: RUN_STATUS.RUNNING,
      config: clone(normalized.value),
      plan: [],
      stepIndex: 0,
      toolCalls: 0,
      approvals: 0,
      errorCode: "",
      verification: null,
      createdAt: at,
      updatedAt: at,
    };
    try {
      writeRun(run);
      prune();
      return clone(run);
    } catch (error) {
      logger("runs: 创建失败 " + id + "：" + String(error?.message || error));
      return fail("WRITE_FAILED", "运行状态写入失败");
    }
  }

  function update(runId, patch = {}) {
    const run = readRun(runId);
    if (!run) return fail("NOT_FOUND", "没有这个运行");
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return fail("BAD_PATCH", "更新必须是对象");
    }
    if (Object.keys(patch).some((key) => !PATCH_FIELDS.has(key))) {
      return fail("BAD_PATCH", "更新含未知字段");
    }
    if (patch.status !== undefined && !STATUSES.has(patch.status)) {
      return fail("BAD_STATUS", "未知运行状态");
    }
    if (TERMINAL_STATUSES.has(run.status)) {
      return { ok: true, ignored: true, run: clone(run) };
    }
    const next = clone(run);
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.plan !== undefined) next.plan = sanitizePlan(patch.plan);
    if (patch.stepIndex !== undefined) {
      const n = Number(patch.stepIndex);
      if (!Number.isInteger(n) || n < 0 || n > 6) return fail("BAD_PATCH", "步骤下标非法");
      next.stepIndex = n;
    }
    for (const key of ["toolCalls", "approvals"]) {
      if (patch[key] === undefined) continue;
      const n = Number(patch[key]);
      if (!Number.isInteger(n) || n < 0) return fail("BAD_PATCH", key + " 必须是非负整数");
      next[key] = n;
    }
    if (patch.errorCode !== undefined) next.errorCode = safeCode(patch.errorCode);
    if (patch.verification !== undefined) {
      const checked = sanitizeVerificationRecord(patch.verification);
      if (!checked.ok) return fail("BAD_VERIFICATION", checked.error);
      next.verification = checked.verification;
    }
    next.updatedAt = nowValue(now);
    try {
      writeRun(next);
      prune();
      return { ok: true, run: clone(next) };
    } catch (error) {
      logger("runs: 更新失败 " + String(runId) + "：" + String(error?.message || error));
      return fail("WRITE_FAILED", "运行状态写入失败");
    }
  }

  function finish(runId, { status, errorCode = "" } = {}) {
    if (!TERMINAL_STATUSES.has(status)) return fail("BAD_STATUS", "结束状态不合法");
    return update(runId, { status, errorCode });
  }

  function appendEvent(runId, event) {
    const run = readRun(runId);
    if (!run) return fail("NOT_FOUND", "没有这个运行");
    const checked = sanitizeEvent(event, nowValue(now));
    if (!checked.ok) return checked;
    const file = eventFile(run.runId);
    if (!eventCounts.has(run.runId)) eventCounts.set(run.runId, eventCount(file, fs));
    if (eventCounts.get(run.runId) >= MAX_EVENTS) return fail("EVENT_LIMIT", "事件数量已达上限");
    try {
      fs.appendFileSync(file, JSON.stringify(checked.value) + "\n", "utf8");
      eventCounts.set(run.runId, eventCounts.get(run.runId) + 1);
      return { ok: true, event: clone(checked.value) };
    } catch (error) {
      logger("runs: 事件写入失败 " + run.runId + "：" + String(error?.message || error));
      return fail("WRITE_FAILED", "事件写入失败");
    }
  }

  function get(runId) {
    const run = readRun(runId);
    return run ? clone(run) : null;
  }

  function list({ convId, status, limit = 20 } = {}) {
    const max = Math.max(1, Math.min(200, Number(limit) || 20));
    return summaries
      .filter((run) => !convId || run.convId === String(convId))
      .filter((run) => !status || run.status === String(status))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, max)
      .map((run) => clone(run));
  }

  function markInterrupted() {
    let count = 0;
    for (const summary of summaries.slice()) {
      if (!ACTIVE_STATUSES.has(summary.status)) continue;
      const result = update(summary.runId, {
        status: RUN_STATUS.INTERRUPTED,
        errorCode: "PROCESS_RESTART",
      });
      if (result.ok) count += 1;
    }
    prune();
    return { ok: true, count };
  }

  function init() {
    try {
      for (const dir of [runsDir, eventsDir]) {
        for (const name of fs.readdirSync(dir)) {
          if (name.includes(".tmp-")) {
            try {
              fs.unlinkSync(join(dir, name));
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      /* ignore */
    }
    return { ok: true, runs: summaries.length };
  }

  init();
  return {
    dir,
    runsDir,
    eventsDir,
    indexPath,
    init,
    createRun,
    update,
    finish,
    appendEvent,
    get,
    list,
    markInterrupted,
  };
}
