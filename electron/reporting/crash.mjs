/**
 * P3 匿名崩溃上报：默认只在本机留痕，绝不自动外发。
 *
 * 隐私边界（比「让用户同意」更硬一层）：
 * - 事件字段是白名单：版本 / 平台 / 进程 / 归一化原因 / 错误类名 / 退出码 / 匿名桶；
 * - 不采集 URL、标题、堆栈、消息正文、文件路径、cookie、令牌、用户输入；
 * - 配置 endpoint 也不足以发数据，必须 enabled=true（用户显式同意或 env 显式授权）；
 * - endpoint 仅 https 或本机回路，超时短、只发一小段 JSON、不读响应体；
 * - 本地最多 200 条、每小时最多 10 条、同进程同原因 60 秒内不重复。
 *
 * 模块只依赖注入参数，纯 Node 可直接导入做门禁；Electron 侧由 p3/main-wire.mjs 接线。
 */
import * as nodeFs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { isAllowedEndpoint } from "../suggest/provider.mjs";

export const SCHEMA = "minibrowser.crash.v1";
export const MAX_EVENTS = 200;
export const MAX_PER_HOUR = 10;
export const DEDUPE_MS = 60_000;
export const UPLOAD_BATCH = 20;
export const UPLOAD_COOLDOWN_MS = 60_000;
export const DEFAULT_TIMEOUT_MS = 3000;
export const MAX_BODY_BYTES = 32 * 1024;

const REASONS = new Set([
  "crashed",
  "oom",
  "abnormal-exit",
  "killed",
  "clean-exit",
  "uncaught-exception",
  "renderer-gone",
  "other",
]);
const PROCESSES = new Set(["renderer", "main", "utility", "gpu", "browser", "other"]);
const ERROR_CLASSES = new Set([
  "Error",
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "EvalError",
  "URIError",
]);
const COHORT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

/** 只保留合法 cohort key；数组上限 16，杜绝借字段夹带 URL / 堆栈 */
export function sanitizeCohorts(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    const key = String(item || "").trim();
    if (!COHORT_RE.test(key) || out.includes(key)) continue;
    out.push(key);
    if (out.length >= 16) break;
  }
  return out;
}

/** 归一化为固定字段的事件：任何额外输入字段都会被丢弃 */
export function sanitizeCrashEvent(input = {}, ctx = {}) {
  const at = clampInt(ctx.now ?? Date.now(), 0, Number.MAX_SAFE_INTEGER, Date.now());
  const version = String(ctx.version ?? "0.0.0").slice(0, 64);
  const reason = REASONS.has(String(input?.reason || ""))
    ? String(input.reason)
    : "other";
  const processName = PROCESSES.has(String(input?.process || ""))
    ? String(input.process)
    : "other";
  const errorClass = ERROR_CLASSES.has(String(input?.errorClass || ""))
    ? String(input.errorClass)
    : "";
  const installId = String(ctx.installId ?? "");
  const installHash = installId
    ? createHash("sha256").update(installId).digest("hex").slice(0, 12)
    : "";
  return {
    schema: SCHEMA,
    id: String(ctx.id ?? randomUUID()),
    at,
    version,
    process: processName,
    reason,
    errorClass,
    exitCode: clampInt(input?.exitCode, -255, 255, 0),
    platform: String(ctx.platform ?? "unknown").slice(0, 32),
    arch: String(ctx.arch ?? "unknown").slice(0, 32),
    installHash,
    cohorts: sanitizeCohorts(input?.cohorts),
    sent: false,
  };
}

function readJson(f, file, fallback) {
  try {
    return JSON.parse(f.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function readEvents(f, file) {
  let text = "";
  try {
    text = f.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && e.schema === SCHEMA && typeof e.at === "number") out.push(e);
    } catch {
      /* 单行损坏不影响其余记录 */
    }
  }
  return out.slice(-MAX_EVENTS);
}

function writeEvents(f, file, events) {
  const rows = events.slice(-MAX_EVENTS).map((e) => JSON.stringify(e));
  f.writeFileSync(file, rows.length ? rows.join("\n") + "\n" : "");
}

/**
 * 崩溃上报工厂。
 * fs / now / fetchImpl / env 全部可注入，便于门禁在无 Electron 环境验证「零外发」。
 */
export function createCrashReporter({
  dir,
  fs = nodeFs,
  now = Date.now,
  fetchImpl = globalThis.fetch,
  env = {},
  version = "0.0.0",
  platform = "unknown",
  arch = "unknown",
  installId = "",
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!dir) throw new Error("crash: 缺少 dir");
  const configFile = join(dir, "crash-reporting.json");
  const eventsFile = join(dir, "crash-events.jsonl");
  const f = fs;
  fs.mkdirSync(dir, { recursive: true });

  function readConfig() {
    const raw = readJson(f, configFile, {}) || {};
    return {
      enabled: raw.enabled === true,
      endpoint: String(raw.endpoint || ""),
      lastSentAt: Number(raw.lastSentAt) || 0,
      sentCount: Number(raw.sentCount) || 0,
    };
  }
  function writeConfig(patch) {
    const next = { ...readConfig(), ...(patch || {}) };
    fs.writeFileSync(configFile, JSON.stringify(next));
    return next;
  }

  // env 只能作为「初始种子」：endpoint 不会单独打开上传，必须同时显式授权。
  if (!f.existsSync(configFile) && env.OMNIBOX_CRASH_ENDPOINT) {
    const verdict = isAllowedEndpoint(env.OMNIBOX_CRASH_ENDPOINT);
    if (verdict.ok) {
      writeConfig({
        enabled: env.OMNIBOX_CRASH_REPORT === "1",
        endpoint: env.OMNIBOX_CRASH_ENDPOINT,
      });
    }
  }

  function record(input = {}) {
    const current = now();
    const events = readEvents(f, eventsFile);
    const event = sanitizeCrashEvent(input, {
      now: current,
      version,
      platform,
      arch,
      installId,
    });
    const key = (e) => `${e.process}|${e.reason}`;
    if (events.some((e) => key(e) === key(event) && current - e.at < DEDUPE_MS)) {
      return { ok: true, suppressed: "duplicate" };
    }
    if (events.filter((e) => current - e.at < 3_600_000).length >= MAX_PER_HOUR) {
      return { ok: true, suppressed: "rate-limit" };
    }
    writeEvents(f, eventsFile, [...events, event]);
    return { ok: true, id: event.id };
  }

  function list(limit = 50) {
    const n = clampInt(limit, 0, MAX_EVENTS, 50);
    return readEvents(f, eventsFile).slice(-n).reverse();
  }

  function status() {
    const cfg = readConfig();
    const events = readEvents(f, eventsFile);
    return {
      ok: true,
      enabled: cfg.enabled,
      hasEndpoint: !!cfg.endpoint,
      endpoint: cfg.endpoint,
      pending: events.filter((e) => !e.sent).length,
      total: events.length,
      sentCount: cfg.sentCount,
      lastSentAt: cfg.lastSentAt,
      policy: "本地留痕默认开启；外发仅在显式同意且配置 https / 本机端点后发生",
      fields: ["version", "platform", "process", "reason", "errorClass", "exitCode", "cohorts"],
    };
  }

  function configure(patch = {}) {
    const next = { ...readConfig() };
    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (typeof patch.endpoint === "string") {
      const trimmed = patch.endpoint.trim();
      if (trimmed) {
        const verdict = isAllowedEndpoint(trimmed);
        if (!verdict.ok) return { ok: false, error: verdict.reason };
      }
      next.endpoint = trimmed;
    }
    // 关闭时必须清掉 endpoint，避免「下次误开」把旧地址重新启用。
    if (next.enabled === false && patch.enabled === false) next.endpoint = "";
    writeConfig(next);
    return status();
  }

  async function flush({ force = false } = {}) {
    const cfg = readConfig();
    if (!cfg.enabled || !cfg.endpoint) return { ok: true, skipped: "offline", sent: 0 };
    const verdict = isAllowedEndpoint(cfg.endpoint);
    if (!verdict.ok) return { ok: false, error: verdict.reason, sent: 0 };
    const current = now();
    const events = readEvents(f, eventsFile);
    const pending = events.filter((e) => !e.sent).slice(0, UPLOAD_BATCH);
    if (!pending.length) return { ok: true, skipped: "empty", sent: 0 };
    if (!force && current - cfg.lastSentAt < UPLOAD_COOLDOWN_MS) {
      return { ok: true, skipped: "cooldown", sent: 0 };
    }
    const body = JSON.stringify({
      schema: SCHEMA,
      app: "mini-browser",
      sentAt: current,
      events: pending.map(({ sent, ...rest }) => rest),
    });
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
      return { ok: false, error: "崩溃报告体积超出上限", sent: 0 };
    }
    try {
      const res = await fetchImpl(verdict.url.toString(), {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "MiniBrowser-Crash/1.0" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res?.ok) {
        // 不读响应正文：异常服务可能返回任意大小的内容。
        try {
          await res?.body?.cancel?.();
        } catch {
          /* 取消失败不需要上报，否则会自激 */
        }
        return { ok: false, error: `上报服务 HTTP ${res?.status || 0}`, sent: 0 };
      }
      try {
        await res.body?.cancel?.();
      } catch {
        /* 同上 */
      }
    } catch (e) {
      return { ok: false, error: e?.message || String(e), sent: 0 };
    }
    const sentIds = new Set(pending.map((e) => e.id));
    writeEvents(
      f,
      eventsFile,
      events.map((e) => (sentIds.has(e.id) ? { ...e, sent: true } : e)),
    );
    writeConfig({ lastSentAt: current, sentCount: cfg.sentCount + pending.length });
    return { ok: true, sent: pending.length };
  }

  function clear() {
    try {
      f.unlinkSync(eventsFile);
    } catch {
      /* 没有记录时无需删除 */
    }
    return status();
  }

  return {
    dir,
    configFile,
    eventsFile,
    record,
    list,
    status,
    configure,
    flush,
    clear,
    /** 启动时调用；未同意或无 endpoint 时零请求 */
    flushOnStart: () => flush({ force: false }),
  };
}
