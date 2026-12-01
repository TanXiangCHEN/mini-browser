/**
 * S0-3 学术增强隐私门（红线）。
 *
 * 默认**关**：用户不显式开启时，任何 fetchers 调用都必须在最外层抛错，
 * 一个字节都不外发。开启后仍实行两道白名单：
 *   1. 目标域名：仅 api.crossref.org / api.openalex.org / export.arxiv.org /
 *      api.unpaywall.org / eutils.ncbi.nlm.nih.gov；
 *   2. 载荷内容：仅「查询词」或「学术标识符」（DOI/arXiv/PMID/PMCID），
 *      绝不含页面正文、Cookie、令牌、历史、文件路径。
 *
 * 复用 cli/security.mjs 的纪律：开关落盘、审计 append-only 只记归因、
 * rollback() 一键回到纯本地态。纯模块、fs/时间注入，可 Node 直跑自检。
 * 审计行只写 at/event/host/kind/count/ok/reason，不写 payload 原文。
 */

import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const SCHOLAR_HOSTS = Object.freeze({
  CROSSREF: "api.crossref.org",
  OPENALEX: "api.openalex.org",
  ARXIV: "export.arxiv.org",
  UNPAYWALL: "api.unpaywall.org",
  PUBMED: "eutils.ncbi.nlm.nih.gov",
});

export const ALLOWED_HOSTS = Object.freeze(Object.values(SCHOLAR_HOSTS));
export const PAYLOAD_KINDS = Object.freeze({ QUERY: "query", IDENTIFIER: "identifier" });

const MAX_FIELD = 256;
const MAX_AUDIT = 200;
const DEFAULT_FS = { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync };

const IDENTIFIER_TESTS = [
  /^10\.\d{4,9}\/[^\s<>"'`]+$/,
  /^\d{4}\.\d{4,5}(?:v\d+)?$/,
  /^[a-z][a-z0-9.-]+\/\d{7}(?:v\d+)?$/i,
  /^(?:PMID:)?\d{1,9}$/i,
  /^PMC\d{5,9}$/i,
];

/** 域名必须精确匹配白名单，拒绝大小写花招与子域伪装。 */
export function isAllowedHost(host) {
  return typeof host === "string" && ALLOWED_HOSTS.includes(host.toLowerCase());
}

/**
 * 载荷校验：只允许 { kind: 'query'|'identifier', value: string }。
 * 不接收对象数组、HTML、路径或任何额外字段；超长与非法字符一律拒绝。
 */
export function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, reason: "payload-not-object" };
  }
  const { kind, value } = payload;
  if (Object.keys(payload).some((k) => k !== "kind" && k !== "value")) {
    return { ok: false, reason: "payload-extra-fields" };
  }
  if (kind !== PAYLOAD_KINDS.QUERY && kind !== PAYLOAD_KINDS.IDENTIFIER) {
    return { ok: false, reason: "payload-kind-not-allowed" };
  }
  if (typeof value !== "string" || !value.trim() || value.length > MAX_FIELD) {
    return { ok: false, reason: "payload-value-invalid" };
  }
  if (/[\r\n<>]|\\|%00/i.test(value)) return { ok: false, reason: "payload-value-unsafe" };
  if (kind === PAYLOAD_KINDS.IDENTIFIER && !IDENTIFIER_TESTS.some((re) => re.test(value.trim()))) {
    return { ok: false, reason: "identifier-invalid" };
  }
  return { ok: true, kind, value: value.trim() };
}

/** 开关关闭时的统一拒绝，错误里不含任何载荷原文。 */
function deny(reason) {
  const err = new Error("scholar outbound denied: " + reason);
  err.code = "SCHOLAR_OUTBOUND_DENIED";
  err.reason = reason;
  return err;
}

/**
 * @param {object} deps
 * @param {string} deps.file 开关落盘路径（userData/scholar/privacy.json）
 * @param {string} deps.auditFile 审计日志路径（userData/scholar/audit.jsonl）
 * @param {object} [deps.fs] fs 注入
 * @param {Function} [deps.now]
 * @param {Function} [deps.log]
 */
export function createScholarPrivacy({
  file,
  auditFile,
  fs = DEFAULT_FS,
  now = () => Date.now(),
  log,
} = {}) {
  if (!file || !auditFile) throw new Error("scholar privacy 需要 file 与 auditFile");
  const logger = typeof log === "function" ? log : () => {};
  // 默认关：磁盘读取失败也保持关，绝不因文件抖动变成外发。
  let enabled = false;
  let changedAt = 0;

  function ensureDir(path) {
    try {
      const dir = dirname(path);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      return true;
    } catch (e) {
      logger("[scholar-privacy] 建目录失败：" + String(e?.message || e));
      return false;
    }
  }

  function load() {
    try {
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      enabled = raw?.enabled === true;
      changedAt = Number(raw?.changedAt) || 0;
    } catch (e) {
      enabled = false;
      logger("[scholar-privacy] 读取开关失败，按关闭处理：" + String(e?.message || e));
    }
  }

  function persist() {
    try {
      if (!ensureDir(file)) return { ok: false, code: "WRITE_FAILED" };
      fs.writeFileSync(
        file,
        JSON.stringify({ version: 1, enabled, changedAt: now() }, null, 2) + "\n",
        "utf8",
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 160) };
    }
  }

  function record(event, fields = {}) {
    try {
      if (!ensureDir(auditFile)) return;
      // 只记归因，不记 payload.value / 正文 / Cookie / 令牌
      const line = JSON.stringify({
        at: new Date(now()).toISOString(),
        event,
        host: fields.host ?? null,
        kind: fields.kind ?? null,
        count: Number.isFinite(fields.count) ? fields.count : 0,
        ok: fields.ok !== false,
        reason: fields.reason ?? null,
      });
      fs.appendFileSync(auditFile, line + "\n", "utf8");
    } catch (e) {
      logger("[scholar-privacy] 审计写入失败：" + String(e?.message || e));
    }
  }

  function setEnabled(next) {
    const value = next === true;
    if (enabled === value) return { ok: true, ...status(), unchanged: true };
    const prev = enabled;
    enabled = value;
    changedAt = now();
    const w = persist();
    if (!w.ok) {
      enabled = prev;
      return w;
    }
    record("privacy-flag", { ok: value, reason: value ? "enabled" : "disabled" });
    return { ok: true, ...status() };
  }

  function status() {
    return {
      enabled,
      changedAt,
      hosts: [...ALLOWED_HOSTS],
      payloadKinds: Object.values(PAYLOAD_KINDS),
    };
  }

  /**
   * 每次学术请求前的强制闸门。关闭/越权域名/非法载荷都抛错，
   * 调用方（fetchers）不得绕过，也不得自行拼 URL。
   */
  function assertOutbound({ host, payload } = {}) {
    if (!enabled) {
      record("outbound-blocked", { host, reason: "disabled", ok: false });
      throw deny("disabled");
    }
    if (!isAllowedHost(host)) {
      record("outbound-blocked", { host, reason: "host-not-allowed", ok: false });
      throw deny("host-not-allowed");
    }
    const verdict = validatePayload(payload);
    if (!verdict.ok) {
      record("outbound-blocked", { host, reason: verdict.reason, ok: false });
      throw deny(verdict.reason);
    }
    record("outbound-allowed", { host, kind: verdict.kind, count: 1 });
    return { ok: true, host: host.toLowerCase(), payload: verdict };
  }

  function auditList(limit = 20) {
    try {
      if (!fs.existsSync(auditFile)) return [];
      const lines = fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
      return lines.slice(-Math.min(MAX_AUDIT, Math.max(0, Number(limit) || 20))).map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return { at: null, event: "corrupt", ok: false };
        }
      });
    } catch {
      return [];
    }
  }

  /** 一键回到纯本地态：关闭开关并留痕。 */
  function rollback() {
    const prev = enabled;
    enabled = false;
    const w = persist();
    if (!w.ok) {
      enabled = prev;
      return w;
    }
    record("rollback", { ok: false, reason: "academic-disabled" });
    return { ok: true, ...status() };
  }

  load();
  return {
    status,
    setEnabled,
    assertOutbound,
    auditList,
    rollback,
    isEnabled: () => enabled,
    hosts: () => [...ALLOWED_HOSTS],
  };
}
