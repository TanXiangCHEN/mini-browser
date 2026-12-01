/**
 * CLI-Anything · 安全加固（P5 总闸/审计/分级 + P4 审计链/统计/导出）
 *
 * 四个能力，全部本机、绝不外发：
 *   1. 回滚开关：plugins / mcpClient 两个总闸，默认开。任一关掉后，对应来源
 *      在 sources 层不可见、不可执行（优先级高于单个插件/连接的 enabled）；
 *      `rollback()` 一键全关，回到「只有 browser + 本机软件」的纯本地态。
 *   2. 审计复核：gate 的每条事件同步落盘到 userData/cli-audit.jsonl（append-only），
 *      只记时间/事件/app/cmd/source/结果等归因字段，不记命令正文与返回值，
 *      可在设置页按时间倒序复核；本地文件写入失败不影响命令执行。
 *   3. 权限分级：外部来源永远是写操作（plugin 依清单声明，mcp 强制 mutating），
 *      用户只能「降级」（关来源/拒绝/急停），模型与外部 server 不能提权。
 *   4. 审计完整性（P4）：每条记录带 seq + prevHash + hash 链式摘要，另有独立
 *      head 指针防尾部截断；verify 可检出字段篡改、中间删除与尾部截断；
 *      stats 聚合异常，export 由用户显式导出 JSONL 供评审取证。仍不记正文。
 *
 * 设计约束：纯模块，fs / 时间由参数注入，可被 Node 直接自检，不 import electron。
 * 旧版审计文件（无链字段）可读、可统计、可导出，verify 标为 legacy 而不误报。
 */

import { createHash, randomBytes } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  appendFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from "node:fs";
import { dirname } from "node:path";
import { classifyCapability, rankCapability, capabilityLabel } from "./capabilities.mjs";

const KINDS = Object.freeze({ PLUGINS: "plugins", MCP: "mcpClient" });
const AUDIT_FIELDS = [
  "at",
  "event",
  "id",
  "app",
  "cmd",
  "code",
  "ok",
  "source",
  "phase",
  "level",
  "capability",
  "declared",
  "reason",
  "scope",
  "argvDigest",
  "origin",
  "expiresAt",
  // P4 链元数据：只存摘要，不存命令正文
  "seq",
  "prevHash",
  "hash",
];
const CHAIN_META = new Set(["seq", "prevHash", "hash"]);
const GENESIS = "0000000000000000";
const HASH_LEN = 16;
const MAX_LIST = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 审计文件软上限：超限后只保留最近一半
const TAIL_MIN = 32 * 1024;

// P5 精细回滚：按能力上限收窄，而不是一律关掉整个来源。
const ROLLBACK_SCOPES = Object.freeze({
  ALL: "all",
  NO_USER_WRITE: "no-user-write",
  READ_ONLY: "read-only",
});
const CEILING_FOR_SCOPE = Object.freeze({
  [ROLLBACK_SCOPES.ALL]: null,
  [ROLLBACK_SCOPES.NO_USER_WRITE]: "write-sandbox",
  [ROLLBACK_SCOPES.READ_ONLY]: "read",
});
const RESTORE_TTL_MS = 5 * 60 * 1000;

function normalizeScope(scope) {
  const s = String(scope || ROLLBACK_SCOPES.ALL).toLowerCase();
  return Object.prototype.hasOwnProperty.call(CEILING_FOR_SCOPE, s) ? s : ROLLBACK_SCOPES.ALL;
}
const TAIL_PER_ENTRY = 640;

const DEFAULT_FS = {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  appendFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
};

function clampText(s, n) {
  return String(s ?? "")
    .slice(0, n)
    .replace(/[\r\n]+/g, " ");
}

/** 链摘要：固定字段顺序 + 前序摘要，避免 JSON 键序造成验证分歧。 */
function chainHash(prevHash, line) {
  const canonical = AUDIT_FIELDS.filter((k) => k !== "hash" && line[k] !== undefined)
    .map((k) => k + "=" + JSON.stringify(line[k]))
    .join("|");
  return createHash("sha256")
    .update(String(prevHash || GENESIS))
    .update("|")
    .update(canonical)
    .digest("hex")
    .slice(0, HASH_LEN);
}

function pickAuditFields(o, includeMeta = true) {
  const clean = {};
  for (const key of AUDIT_FIELDS) {
    if (!includeMeta && CHAIN_META.has(key)) continue;
    if (o && o[key] !== undefined) clean[key] = o[key];
  }
  return clean;
}

/**
 * @param {object} deps
 * @param {string} deps.file       开关配置路径（userData/cli-security.json）
 * @param {string} deps.auditFile  审计日志路径（userData/cli-audit.jsonl）
 * @param {string} [deps.headFile] 链尾指针路径（默认 auditFile + '.head'）
 * @param {Function} [deps.log]
 */
export function createSecurity({
  file,
  auditFile,
  headFile = auditFile ? auditFile + ".head" : null,
  log,
  now = () => Date.now(),
  fs = DEFAULT_FS,
} = {}) {
  if (!file || !auditFile) throw new Error("security 需要 file 与 auditFile");
  const logger = typeof log === "function" ? log : () => {};

  // 默认两个来源都开；只有用户显式关才变 false。读取失败保持默认开（不因磁盘
  // 抖动把用户的扩展能力全锁死），但写失败会如实返回，不假装成功。
  let flags = {
    plugins: true,
    mcpClient: true,
    rollbackAt: 0,
    capabilityCeiling: null, // read / write-sandbox / null（不限制）
    rollbackScope: "",
  };

  // 链状态：由 head 指针恢复；head 缺失时从审计文件尾部推断（兼容旧版）。
  let chain = { seq: 0, hash: GENESIS, lines: 0 };
  // P5 恢复二次确认：一次性凭据只在内存，重启即失效，不落盘。
  let restoreChallenge = null;

  function ensureDir(path) {
    try {
      const dir = dirname(path);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      return true;
    } catch (e) {
      logger("[cli-security] 建目录失败：" + String(e?.message || e));
      return false;
    }
  }

  function load() {
    try {
      if (!fs.existsSync(file)) return { ok: true, ...flags };
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const ceiling = raw?.capabilityCeiling;
      flags = {
        plugins: raw?.plugins !== false,
        mcpClient: raw?.mcpClient !== false,
        rollbackAt: Number(raw?.rollbackAt) || 0,
        capabilityCeiling: ceiling === "read" || ceiling === "write-sandbox" ? ceiling : null,
        rollbackScope: raw?.rollbackScope ? normalizeScope(raw.rollbackScope) : "",
      };
    } catch (e) {
      logger("[cli-security] 读取开关失败，按默认开启处理：" + String(e?.message || e));
    }
    return { ok: true, ...flags };
  }

  function persist() {
    try {
      if (!ensureDir(file)) return { ok: false, code: "WRITE_FAILED", msg: "无法创建配置目录" };
      fs.writeFileSync(file, JSON.stringify({ version: 1, ...flags }, null, 2) + "\n", "utf8");
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
  }

  function readHead() {
    if (!headFile) return null;
    try {
      if (!fs.existsSync(headFile)) return null;
      const raw = JSON.parse(fs.readFileSync(headFile, "utf8"));
      const seq = Number(raw?.seq);
      if (!Number.isFinite(seq) || seq < 0 || typeof raw?.hash !== "string") return null;
      return { seq, hash: raw.hash.slice(0, HASH_LEN), lines: Number(raw?.lines) || 0 };
    } catch {
      return null;
    }
  }

  function writeHead() {
    if (!headFile) return;
    try {
      if (!ensureDir(headFile)) return;
      fs.writeFileSync(
        headFile,
        JSON.stringify({ version: 1, ...chain, at: now() }) + "\n",
        "utf8",
      );
    } catch (e) {
      logger("[cli-security] 链尾指针写入失败：" + String(e?.message || e));
    }
  }

  /** 从审计文件尾部恢复链状态，供旧版审计文件或 head 丢失时使用。 */
  function recoverChain() {
    chain = { seq: 0, hash: GENESIS, lines: 0 };
    const head = readHead();
    if (head) {
      chain = head;
      return;
    }
    const parsed = parseAll();
    chain.lines = parsed.lines.length;
    for (const o of parsed.lines) {
      if (o._broken || !o.hash || !Number.isFinite(Number(o.seq))) continue;
      chain.seq = Number(o.seq);
      chain.hash = String(o.hash);
    }
  }

  /** sources.executor 在解析到 plugin / mcp 时调用；browser/local 恒 true */
  function isAllowed(kind, capability = null) {
    const k = String(kind || "").toLowerCase();
    let sourceOk = true;
    if (k === "plugin" || k === "plugins") sourceOk = flags.plugins !== false;
    else if (k === "mcp" || k === "mcpclient") sourceOk = flags.mcpClient !== false;
    // S5-4：学术外发属外部来源，跟随统一回滚总闸（plugins 或 mcp 任一关闭即拒绝）。
    else if (k === "scholar") sourceOk = flags.plugins !== false && flags.mcpClient !== false;
    if (!sourceOk) return false;
    // P5 精细回滚：能力上限对所有来源生效（含 browser/local），不传 capability
    // 时只做来源判定，旧调用语义不变。
    const ceiling = flags.capabilityCeiling;
    if (!ceiling || !capability) return true;
    return rankCapability(capability) <= rankCapability(ceiling);
  }

  /**
   * 权限分级（P2）：实际能力可注入，声明低于实际时升级并留痕；用户只能降级。
   * 旧签名 mustConfirm(source, declaredMutating) 保持不变。
   */
  function mustConfirm(source, declaredMutating = false, capability = null) {
    // 旧双参签名：未提供实际能力时保持原有布尔语义（mcp 强制、插件依声明）。
    if (capability === null || capability === undefined || capability === "") {
      const k = String(source || "").toLowerCase();
      if (k === "mcp" || k === "mcpclient") return true;
      return !!declaredMutating;
    }
    return classifyCapability(source, capability, declaredMutating).mustConfirm;
  }

  /** 返回完整分级结论；escalated 时写一条本地审计（不记正文）。 */
  function classify(source, capability = null, declaredMutating = false, fields = {}) {
    const info = classifyCapability(source, capability, declaredMutating);
    if (info.escalated) {
      record("capability-escalation", {
        id: fields.id,
        app: fields.app,
        cmd: fields.cmd,
        source,
        level: info.level,
        capability: info.capability,
        declared: info.declared,
        reason: info.reason,
      });
    }
    return info;
  }

  function setFlag(kind, enabled) {
    const k = String(kind || "").toLowerCase();
    const field =
      k === "plugin" || k === "plugins"
        ? "plugins"
        : k === "mcp" || k === "mcpclient"
          ? "mcpClient"
          : null;
    if (!field) return { ok: false, code: "BAD_KIND", msg: "未知来源：" + kind };
    const next = enabled === true;
    if (flags[field] === next) return { ok: true, state: state(), unchanged: true };
    const prev = flags[field];
    flags[field] = next;
    if (next && !flags.rollbackAt) flags.rollbackAt = 0;
    const w = persist();
    if (!w.ok) {
      flags[field] = prev;
      return w;
    }
    record("security-flag", { source: field, ok: next });
    return { ok: true, state: state() };
  }

  /**
   * 回滚：默认全量（旧行为），也可只按能力收窄——保留来源只读能力，
   * 仅拒绝超过上限的命令。所有命令都会在 gate 的 isAllowed(kind, capability) 二次判定。
   */
  function rollback(scope = ROLLBACK_SCOPES.ALL) {
    const s = normalizeScope(scope);
    const prev = { ...flags };
    if (s === ROLLBACK_SCOPES.ALL) {
      flags.plugins = false;
      flags.mcpClient = false;
    }
    flags.capabilityCeiling = CEILING_FOR_SCOPE[s];
    flags.rollbackScope = s;
    flags.rollbackAt = now();
    const w = persist();
    if (!w.ok) {
      flags = prev;
      return w;
    }
    restoreChallenge = null;
    record("rollback", { ok: false, reason: s });
    return {
      ok: true,
      state: state(),
      scope: s,
      note:
        s === ROLLBACK_SCOPES.ALL
          ? "已回滚到纯本地态：插件与外部 MCP 全部停用，浏览器命令不受影响。"
          : "已限制到「" +
            capabilityLabel(CEILING_FOR_SCOPE[s]) +
            "及以下」：更高的命令一律拒绝，来源开关保持不变。",
    };
  }

  /** 恢复第一步：生成一次性确认凭据（只存内存、带 5 分钟时效）。 */
  function restoreRequest(scope = ROLLBACK_SCOPES.ALL) {
    const s = normalizeScope(scope);
    const at = now();
    const token = randomBytes(12).toString("hex");
    restoreChallenge = { token, scope: s, at, expiresAt: at + RESTORE_TTL_MS };
    return {
      ok: true,
      requiresConfirm: true,
      token,
      scope: s,
      expiresAt: restoreChallenge.expiresAt,
      label: "确认恢复" + (s === ROLLBACK_SCOPES.ALL ? "外部来源" : "被限制的能力"),
      note:
        s === ROLLBACK_SCOPES.ALL
          ? "将重新打开插件与外部 MCP 来源开关；单个插件/连接仍需各自启用。"
          : "将解除当前能力上限，恢复更高等级命令的执行；外部来源仍按各自开关与确认闸约束。",
    };
  }

  /**
   * 恢复第二步：必须显式 confirm === true + 一次性 token 匹配 + 未过期。
   * 无参数调用保留模块内部旧语义（Node 自检 / 迁移），IPC 入口一律传对象，无法绕过确认。
   */
  function restore(opts = null) {
    let scope = ROLLBACK_SCOPES.ALL;
    if (opts && typeof opts === "object") {
      if (opts.confirm !== true)
        return {
          ok: false,
          code: "RESTORE_CONFIRM_REQUIRED",
          msg: "恢复需要显式二次确认",
        };
      const ch = restoreChallenge;
      if (!ch || opts.token !== ch.token)
        return {
          ok: false,
          code: "RESTORE_TOKEN_INVALID",
          msg: "确认凭据无效或已使用，请重新请求",
        };
      if (now() > ch.expiresAt) {
        restoreChallenge = null;
        return { ok: false, code: "RESTORE_EXPIRED", msg: "确认已过期，请重新请求" };
      }
      if (opts.scope && normalizeScope(opts.scope) !== ch.scope)
        return { ok: false, code: "RESTORE_SCOPE_MISMATCH", msg: "恢复范围不匹配" };
      scope = ch.scope;
    }
    const prev = { ...flags };
    flags.plugins = true;
    flags.mcpClient = true;
    flags.capabilityCeiling = null;
    flags.rollbackScope = "";
    flags.rollbackAt = 0;
    const w = persist();
    if (!w.ok) {
      flags = prev;
      return w;
    }
    restoreChallenge = null;
    record("restore", { ok: true, reason: scope });
    return {
      ok: true,
      state: state(),
      scope,
      note: "已恢复：插件与外部 MCP 来源开启，能力上限解除；单个插件/连接仍需各自启用。",
    };
  }

  function state() {
    return {
      plugins: flags.plugins !== false,
      mcpClient: flags.mcpClient !== false,
      rolledBack: flags.plugins === false && flags.mcpClient === false,
      rollbackAt: Number(flags.rollbackAt) || 0,
      auditCount: countAudit(),
      capabilityCeiling: flags.capabilityCeiling,
      capabilityLabel: flags.capabilityCeiling
        ? capabilityLabel(flags.capabilityCeiling) + "及以下"
        : "",
      restricted: !!flags.capabilityCeiling,
      rollbackScope: flags.rollbackScope || null,
    };
  }

  // ---- 审计落盘、链式完整性与复核 ----

  function record(event, fields = {}) {
    const line = { at: now(), event };
    for (const key of AUDIT_FIELDS) {
      if (key === "at" || key === "event" || CHAIN_META.has(key)) continue;
      const v = fields[key];
      if (v === undefined || v === null) continue;
      line[key] = typeof v === "string" ? clampText(v, 120) : v;
    }
    chain.seq += 1;
    line.seq = chain.seq;
    line.prevHash = chain.hash;
    line.hash = chainHash(line.prevHash, line);
    try {
      if (!ensureDir(auditFile)) return false;
      appendFileSync(auditFile, JSON.stringify(line) + "\n", "utf8");
      chain.hash = line.hash;
      chain.lines += 1;
      writeHead();
      return true;
    } catch (e) {
      chain.seq -= 1; // 写失败不留空洞，避免 verify 误报跳号
      logger("[cli-security] 审计写入失败：" + String(e?.message || e));
      return false;
    }
  }

  function countAudit() {
    const head = readHead();
    if (head && head.lines > 0) return head.lines;
    try {
      if (!fs.existsSync(auditFile)) return 0;
      const text = fs.readFileSync(auditFile, "utf8");
      let n = 0;
      for (const line of text.split("\n")) if (line.trim()) n += 1;
      return n;
    } catch {
      return 0;
    }
  }

  /** 全量解析（verify / stats / export / trim 用），坏行保留行号供定位。 */
  function parseAll() {
    let text = "";
    try {
      if (!fs.existsSync(auditFile)) return { lines: [], text };
      text = fs.readFileSync(auditFile, "utf8");
    } catch (e) {
      return { lines: [], text, error: String(e?.message || e) };
    }
    const lines = [];
    text.split("\n").forEach((raw, idx) => {
      if (!raw.trim()) return;
      try {
        lines.push({ ...JSON.parse(raw), _line: idx + 1 });
      } catch {
        lines.push({ _line: idx + 1, _broken: true });
      }
    });
    return { lines, text };
  }

  /** 尾读：只读文件末尾窗口，避免大文件全量 IO；无底层 fs 时退化为全读。 */
  function tailText(limit) {
    try {
      if (!fs.existsSync(auditFile)) return "";
      const window = Math.min(MAX_FILE_BYTES, Math.max(TAIL_MIN, limit * TAIL_PER_ENTRY));
      if (
        typeof fs.statSync !== "function" ||
        typeof fs.openSync !== "function" ||
        typeof fs.readSync !== "function" ||
        typeof fs.closeSync !== "function"
      ) {
        return fs.readFileSync(auditFile, "utf8");
      }
      const size = Number(fs.statSync(auditFile).size) || 0;
      const start = Math.max(0, size - window);
      if (start === 0) return fs.readFileSync(auditFile, "utf8");
      const fd = fs.openSync(auditFile, "r");
      let buf;
      try {
        buf = Buffer.alloc(size - start);
        const got = fs.readSync(fd, buf, 0, buf.length, start);
        buf = buf.subarray(0, got);
      } finally {
        fs.closeSync(fd);
      }
      let text = buf.toString("utf8");
      const cut = text.indexOf("\n"); // 起点可能落在多行 UTF-8 中间，丢掉残行
      return cut === -1 ? "" : text.slice(cut + 1);
    } catch (e) {
      logger("[cli-security] 审计尾读失败：" + String(e?.message || e));
      return "";
    }
  }

  /** 审计复核：时间倒序，只返回归因字段；正文不在此文件里。 */
  function auditList(limit = 50) {
    const n = Math.min(MAX_LIST, Math.max(1, Number(limit) || 50));
    try {
      const text = tailText(n);
      const entries = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          entries.push(pickAuditFields(JSON.parse(line)));
        } catch {
          /* 半行/损坏行跳过，不影响其余审计 */
        }
      }
      const head = readHead();
      const total = Math.max(head?.lines || 0, entries.length);
      return { ok: true, entries: entries.reverse().slice(0, n), total };
    } catch (e) {
      return {
        ok: false,
        code: "READ_FAILED",
        msg: String(e?.message || e).slice(0, 200),
        entries: [],
      };
    }
  }

  /**
   * 链式完整性校验：字段篡改 → HASH_MISMATCH；中间删除 → SEQ_GAP / CHAIN_BREAK；
   * 尾部截断 → TAIL_TRUNCATED（head 指针存在时）。坏行 → BAD_JSON。
   * 旧版无链记录只计 legacy，不误判为篡改。
   */
  function auditVerify() {
    const { lines } = parseAll();
    const issues = [];
    let checked = 0;
    let legacy = 0;
    let prev = GENESIS;
    let expectSeq = 0;
    for (const o of lines) {
      if (o._broken) {
        issues.push({ line: o._line, code: "BAD_JSON" });
        continue;
      }
      if (!o.hash || !o.seq) {
        legacy += 1;
        if (checked > 0) issues.push({ line: o._line, code: "LEGACY_AFTER_CHAIN" });
        continue;
      }
      checked += 1;
      expectSeq += 1;
      if (Number(o.seq) !== expectSeq)
        issues.push({ line: o._line, code: "SEQ_GAP", expect: expectSeq, got: o.seq });
      if (o.prevHash !== prev) issues.push({ line: o._line, code: "CHAIN_BREAK" });
      if (chainHash(o.prevHash, o) !== o.hash)
        issues.push({ line: o._line, code: "HASH_MISMATCH" });
      prev = o.hash;
    }
    const head = readHead();
    const headChecked = !!(head && head.seq > 0);
    if (headChecked && (head.seq !== expectSeq || head.hash !== prev)) {
      issues.push({
        line: lines.length,
        code: "TAIL_TRUNCATED",
        expect: head.seq,
        got: expectSeq,
      });
    }
    return {
      ok: issues.length === 0,
      total: lines.length,
      checked,
      legacy,
      headChecked,
      issueCount: issues.length,
      issues: issues.slice(0, 50),
    };
  }

  /** 异常统计：按事件/来源/失败码聚合，供评审快速定位异常，不返回正文。 */
  function auditStats() {
    const { lines } = parseAll();
    const events = {};
    const sources = {};
    const codes = {};
    let total = 0;
    let failures = 0;
    for (const o of lines) {
      if (o._broken) continue;
      total += 1;
      if (o.event) events[o.event] = (events[o.event] || 0) + 1;
      if (o.source) sources[o.source] = (sources[o.source] || 0) + 1;
      if (o.code) codes[o.code] = (codes[o.code] || 0) + 1;
      if (o.ok === false) failures += 1;
    }
    return { ok: true, total, failures, events, sources, codes };
  }

  /** 显式导出 JSONL：只含归因与链字段，附 sha256 便于评审核对，不写磁盘。 */
  function auditExport() {
    const { lines } = parseAll();
    const clean = lines.filter((o) => !o._broken).map((o) => pickAuditFields(o));
    const text = clean.length ? clean.map((o) => JSON.stringify(o)).join("\n") + "\n" : "";
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
    return {
      ok: true,
      count: clean.length,
      text,
      sha256: createHash("sha256").update(text, "utf8").digest("hex"),
      filename: "minibrowser-cli-audit-" + stamp + ".jsonl",
    };
  }

  /** 清空审计（用户显式操作）；删除用空串覆盖，避免触碰文件删除权限。 */
  function auditClear() {
    try {
      if (!ensureDir(auditFile)) return { ok: false, code: "WRITE_FAILED" };
      fs.writeFileSync(auditFile, "", "utf8");
      chain = { seq: 0, hash: GENESIS, lines: 0 };
      writeHead();
      record("audit-clear", { ok: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
  }

  /** 审计软上限：超限时重写为最近一半，并重建链，避免裁剪后 verify 误报断裂。 */
  function trimAudit() {
    try {
      if (!fs.existsSync(auditFile)) return { ok: true, trimmed: false };
      const size = Number(fs.statSync(auditFile).size) || 0;
      if (size <= MAX_FILE_BYTES) return { ok: true, trimmed: false };
      const all = fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
      const kept = all.slice(-Math.floor(all.length / 2));
      let seq = 0;
      let hash = GENESIS;
      const rebuilt = [];
      for (const raw of kept) {
        try {
          const o = JSON.parse(raw);
          const line = pickAuditFields(o, false);
          seq += 1;
          line.seq = seq;
          line.prevHash = hash;
          line.hash = chainHash(hash, line);
          hash = line.hash;
          rebuilt.push(JSON.stringify(line));
        } catch {
          /* 坏行不参与重建 */
        }
      }
      fs.writeFileSync(auditFile, rebuilt.join("\n") + "\n", "utf8");
      // 续链而非清零：裁剪后的留痕记录必须接在保留段的末尾，否则 verify 会报断裂。
      chain = { seq, hash, lines: rebuilt.length };
      writeHead();
      record("audit-trim", { ok: true, reason: "size-limit" });
      return { ok: true, trimmed: true, kept: rebuilt.length };
    } catch (e) {
      return { ok: false, msg: String(e?.message || e).slice(0, 200) };
    }
  }

  load();
  recoverChain();
  return {
    KINDS,
    state,
    load,
    isAllowed,
    mustConfirm,
    classify,
    setFlag,
    rollback,
    restoreRequest,
    restore,
    record,
    auditList,
    auditVerify,
    auditStats,
    auditExport,
    auditClear,
    trimAudit,
  };
}

/** 给 gate 用的审计 sink 工厂：只把闸事件归因字段交给 security.record。 */
export function gateAuditSink(security) {
  return (entry) => {
    if (!security || typeof security.record !== "function") return;
    security.record(entry?.event || "gate", {
      id: entry?.id,
      app: entry?.app,
      cmd: entry?.cmd,
      code: entry?.code,
      ok: entry?.ok,
      source: entry?.source,
      phase: entry?.phase,
      level: entry?.level,
      capability: entry?.capability,
      declared: entry?.declared,
      reason: entry?.reason,
      scope: entry?.scope,
      argvDigest: entry?.argvDigest,
      origin: entry?.origin,
      expiresAt: entry?.expiresAt,
    });
  };
}
