/**
 * 匿名使用统计（仅本机）：默认关闭，只累计次数与活跃天数。
 *
 * 隐私边界（与崩溃上报同一条底线，且更严格——本期连外发通道都不留）：
 * - 字段是白名单：开启状态 / 打开次数 / 活跃日期（YYYY-MM-DD）/ 模块命中次数 / 首次与最近打开时间；
 * - 不采集、不落盘：URL、标题、查询词、页面正文、文件路径、Cookie、令牌、账号、设备指纹；
 * - 关闭态**零写盘**：不创建文件、不更新 mtime、不累计任何计数（读取状态除外，只读）；
 * - 模块名只接受固定枚举，未知模块直接拒绝，杜绝借字段夹带字符串；
 * - 文件权限 0600，落盘走「临时文件 + rename」，半截写入不会污染状态。
 *
 * 只依赖注入参数，纯 Node 可直接导入做门禁；Electron 侧由 stats/main-wire.mjs 接线。
 */
import * as nodeFs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { isAllowedEndpoint } from "../suggest/provider.mjs";

export const SCHEMA = "minibrowser.usage.v1";
export const MODULES = Object.freeze(["ai", "search", "drive", "roundtable", "cli"]);
export const MAX_ACTIVE_DAYS = 400;
/** 外发只带最近 14 天的活跃日期（算「周活跃≥3 天」够用，再长就是多余信息） */
export const MAX_UPLOAD_DAYS = 14;
/** 本机随机标识：不外发原文，只发 sha256 前 12 位，用户换机器就是另一个人 */
const ANON_RE = /^[0-9a-f]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_COUNT = 1_000_000_000;

const clampCount = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_COUNT, Math.trunc(n));
};

/** 本地日（不用 toISOString：那会把东八区的凌晨算到前一天） */
export function localDay(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 只认真实存在的日期：2026-13-99 这类会被 Date 归一化成别的月份，必须挡掉 */
function isDayKey(day) {
  if (!DATE_RE.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

/** 只保留白名单字段：任何额外输入都会被丢弃，越界值被钳制 */
export function sanitizeUsage(raw, ctx = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const counts = src.counts && typeof src.counts === "object" ? src.counts : {};
  const days = Array.isArray(counts.activeDays) ? counts.activeDays : [];
  const activeDays = [];
  for (const item of days) {
    const day = String(item || "");
    if (!isDayKey(day) || activeDays.includes(day)) continue;
    activeDays.push(day);
  }
  activeDays.sort();
  const hits = counts.moduleHits && typeof counts.moduleHits === "object" ? counts.moduleHits : {};
  const moduleHits = {};
  for (const key of MODULES) {
    const n = clampCount(hits[key]);
    if (n > 0) moduleHits[key] = n;
  }
  return {
    schema: SCHEMA,
    enabled: src.enabled === true,
    firstSeenAt: clampCount(src.firstSeenAt),
    lastOpenAt: clampCount(src.lastOpenAt),
    anonId: ANON_RE.test(String(src.anonId || "")) ? String(src.anonId) : "",
    endpoint: sanitizeEndpoint(src.endpoint),
    lastSentAt: clampCount(src.lastSentAt),
    sentCount: clampCount(src.sentCount),
    counts: {
      opens: clampCount(counts.opens),
      activeDays: activeDays.slice(-MAX_ACTIVE_DAYS),
      moduleHits,
    },
  };
}

/** 端点只接受 https 或本机回路；非法值一律丢弃，不允许凭手改文件把数据发到 http 公网 */
export function sanitizeEndpoint(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const verdict = isAllowedEndpoint(text);
  return verdict.ok ? String(verdict.url).slice(0, 200) : "";
}

/** 外发报文：只含聚合数字 + 最近 14 天日期 + 匿名标识，任何内容数据都进不来 */
export function buildPayload(state, { version = "0.0.0", platform = "unknown", at = 0 } = {}) {
  const s = sanitizeUsage(state);
  return {
    schema: SCHEMA,
    at,
    anon: s.anonId ? createHash("sha256").update(s.anonId).digest("hex").slice(0, 12) : "",
    version: String(version).slice(0, 64),
    platform: String(platform).slice(0, 32),
    opens: s.counts.opens,
    activeDays: s.counts.activeDays.slice(-MAX_UPLOAD_DAYS),
    moduleHits: { ...s.counts.moduleHits },
  };
}

export function createUsageStats({
  dir,
  fs = nodeFs,
  now = Date.now,
  fetchImpl = (...args) => globalThis.fetch(...args),
  version = "0.0.0",
  platform = process.platform,
  timeoutMs = 3000,
} = {}) {
  if (!dir) throw new Error("stats: 需要 dir");
  const file = join(dir, "usage.json");
  let cached = null;

  const read = () => {
    if (cached) return cached;
    try {
      cached = sanitizeUsage(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      // 文件不存在 / 损坏 / 无权限：一律回到「未开启」的安全默认，不抛错
      cached = sanitizeUsage({});
    }
    return cached;
  };

  const write = (state) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* Windows 上权限位不生效，忽略 */
      }
      cached = state;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  };

  const status = () => {
    const s = read();
    return {
      ok: true,
      schema: SCHEMA,
      file,
      enabled: s.enabled,
      opens: s.counts.opens,
      activeDayCount: s.counts.activeDays.length,
      moduleHits: { ...s.counts.moduleHits },
      firstSeenAt: s.firstSeenAt,
      lastOpenAt: s.lastOpenAt,
      endpoint: s.endpoint,
      hasEndpoint: !!s.endpoint,
      lastSentAt: s.lastSentAt,
      sentCount: s.sentCount,
      anonHash: s.anonId ? createHash("sha256").update(s.anonId).digest("hex").slice(0, 12) : "",
    };
  };

  const configure = ({ enabled, endpoint } = {}) => {
    const s = read();
    let nextEndpoint = endpoint === undefined ? s.endpoint : String(endpoint || "").trim();
    if (nextEndpoint) {
      const verdict = isAllowedEndpoint(nextEndpoint);
      if (!verdict.ok) return { ok: false, error: verdict.reason || "端点不合法" };
      nextEndpoint = String(verdict.url).slice(0, 200);
    }
    const next = sanitizeUsage({
      ...s,
      enabled: enabled === undefined ? s.enabled : enabled === true,
      endpoint: nextEndpoint,
      // 本机随机标识只在开启时生成一次；关掉不清除，重开不会换身份导致重复计人
      anonId: s.anonId || randomBytes(16).toString("hex"),
      firstSeenAt: s.firstSeenAt || (enabled === true ? now() : 0),
    });
    const r = write(next);
    return r.ok ? { ...status(), ok: true } : { ok: false, error: r.error };
  };

  /** 关闭态直接返回，不做任何 IO：这条是「零写盘」的唯一执行点 */
  const recordOpen = () => {
    const s = read();
    if (!s.enabled) return { ok: true, skipped: "disabled" };
    const at = now();
    const day = localDay(at);
    const days = s.counts.activeDays.includes(day)
      ? s.counts.activeDays
      : [...s.counts.activeDays, day].slice(-MAX_ACTIVE_DAYS);
    return write(
      sanitizeUsage({
        ...s,
        lastOpenAt: at,
        counts: { ...s.counts, opens: s.counts.opens + 1, activeDays: days },
      }),
    );
  };

  const recordModule = (name) => {
    const s = read();
    if (!s.enabled) return { ok: true, skipped: "disabled" };
    const key = String(name || "");
    if (!MODULES.includes(key)) return { ok: false, error: "unknown-module" };
    return write(
      sanitizeUsage({
        ...s,
        counts: {
          ...s.counts,
          moduleHits: { ...s.counts.moduleHits, [key]: (s.counts.moduleHits[key] || 0) + 1 },
        },
      }),
    );
  };

  /**
   * 上报：必须「显式开启 + 合法端点」同时成立才会发；报文只含聚合数字与最近 14 天日期。
   * 失败不抛错、不改本地计数、不删数据（下一次自动上报会补上）。
   */
  const flush = async () => {
    const s = read();
    if (!s.enabled) return { ok: true, skipped: "disabled", sent: 0 };
    if (!s.endpoint) return { ok: true, skipped: "no-endpoint", sent: 0 };
    const payload = buildPayload(s, { version, platform, at: now() });
    try {
      const res = await fetchImpl(s.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { ok: false, error: "HTTP " + res.status, sent: 0 };
      const next = sanitizeUsage({ ...s, lastSentAt: now(), sentCount: s.sentCount + 1 });
      write(next);
      return { ok: true, sent: 1, at: next.lastSentAt };
    } catch (e) {
      return { ok: false, error: e?.message || String(e), sent: 0 };
    }
  };

  const clear = () => {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
    cached = null;
    return { ok: true };
  };

  return {
    file,
    status,
    configure,
    recordOpen,
    recordModule,
    flush,
    clear,
    read: () => ({ ...read() }),
  };
}
