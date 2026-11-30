/**
 * CLI-Anything · 安全加固（P5）
 *
 * 三个能力，全部本机、绝不外发：
 *   1. 回滚开关：plugins / mcpClient 两个总闸，默认开。任一关掉后，对应来源
 *      在 sources 层不可见、不可执行（优先级高于单个插件/连接的 enabled）；
 *      `rollback()` 一键全关，回到「只有 browser + 本机软件」的纯本地态。
 *   2. 审计复核：gate 的每条事件同步落盘到 userData/cli-audit.jsonl（append-only），
 *      只记时间/事件/app/cmd/source/结果等归因字段，不记命令正文与返回值，
 *      可在设置页按时间倒序复核；本地文件写入失败不影响命令执行。
 *   3. 权限分级：外部来源永远是写操作（plugin 依清单声明，mcp 强制 mutating），
 *      用户只能「降级」（关来源/拒绝/急停），模型与外部 server 不能提权。
 *
 * 设计约束：纯模块，fs / 时间由参数注入，可被 Node 直接自检，不 import electron。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname } from "node:path";

const KINDS = Object.freeze({ PLUGINS: "plugins", MCP: "mcpClient" });
const AUDIT_FIELDS = ["at", "event", "id", "app", "cmd", "code", "ok", "source", "phase"];
const MAX_LIST = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 审计文件软上限：超限后只保留最近一半

function clampText(s, n) {
  return String(s ?? "")
    .slice(0, n)
    .replace(/[\r\n]+/g, " ");
}

/**
 * @param {object} deps
 * @param {string} deps.file       开关配置路径（userData/cli-security.json）
 * @param {string} deps.auditFile  审计日志路径（userData/cli-audit.jsonl）
 * @param {Function} [deps.log]
 */
export function createSecurity({
  file,
  auditFile,
  log,
  now = () => Date.now(),
  fs = { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync },
} = {}) {
  if (!file || !auditFile) throw new Error("security 需要 file 与 auditFile");
  const logger = typeof log === "function" ? log : () => {};

  // 默认两个来源都开；只有用户显式关才变 false。读取失败保持默认开（不因磁盘
  // 抖动把用户的扩展能力全锁死），但写失败会如实返回，不假装成功。
  let flags = { plugins: true, mcpClient: true, rollbackAt: 0 };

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
      flags = {
        plugins: raw?.plugins !== false,
        mcpClient: raw?.mcpClient !== false,
        rollbackAt: Number(raw?.rollbackAt) || 0,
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

  /** sources.executor 在解析到 plugin / mcp 时调用；browser/local 恒 true */
  function isAllowed(kind) {
    const k = String(kind || "").toLowerCase();
    if (k === "plugin" || k === "plugins") return flags.plugins !== false;
    if (k === "mcp" || k === "mcpclient") return flags.mcpClient !== false;
    return true;
  }

  /** 权限分级：外部来源不能声明只读来绕过确认闸；用户只能降级，不能提权。 */
  function mustConfirm(source, declaredMutating = false) {
    const k = String(source || "").toLowerCase();
    if (k === "mcp" || k === "mcpclient") return true; // 外部 server 一律不可信
    if (k === "plugin" || k === "plugins") return !!declaredMutating; // 依清单声明
    return !!declaredMutating;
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

  /** 一键回滚：两个外部来源全关，回到 browser + 本机软件的纯本地态。 */
  function rollback() {
    const prev = { ...flags };
    flags.plugins = false;
    flags.mcpClient = false;
    flags.rollbackAt = now();
    const w = persist();
    if (!w.ok) {
      flags = prev;
      return w;
    }
    record("rollback", { ok: false });
    return {
      ok: true,
      state: state(),
      note: "已回滚到纯本地态：插件与外部 MCP 全部停用，浏览器命令不受影响。",
    };
  }

  /** 显式恢复（用户主动操作，不自动发生）。 */
  function restore() {
    const prev = { ...flags };
    flags.plugins = true;
    flags.mcpClient = true;
    flags.rollbackAt = 0;
    const w = persist();
    if (!w.ok) {
      flags = prev;
      return w;
    }
    record("restore", { ok: true });
    return {
      ok: true,
      state: state(),
      note: "已恢复插件与外部 MCP 来源开关；单个插件/连接仍需各自启用。",
    };
  }

  function state() {
    return {
      plugins: flags.plugins !== false,
      mcpClient: flags.mcpClient !== false,
      rolledBack: flags.plugins === false && flags.mcpClient === false,
      rollbackAt: Number(flags.rollbackAt) || 0,
      auditCount: countAudit(),
    };
  }

  // ---- 审计落盘与复核 ----

  function record(event, fields = {}) {
    const line = { at: now(), event };
    for (const key of AUDIT_FIELDS) {
      if (key === "at" || key === "event") continue;
      const v = fields[key];
      if (v === undefined || v === null) continue;
      line[key] = typeof v === "string" ? clampText(v, 120) : v;
    }
    try {
      if (!ensureDir(auditFile)) return false;
      appendFileSync(auditFile, JSON.stringify(line) + "\n", "utf8");
      return true;
    } catch (e) {
      logger("[cli-security] 审计写入失败：" + String(e?.message || e));
      return false;
    }
  }

  function countAudit() {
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

  /** 审计复核：时间倒序，只返回归因字段；正文不在此文件里。 */
  function auditList(limit = 50) {
    const n = Math.min(MAX_LIST, Math.max(1, Number(limit) || 50));
    try {
      if (!fs.existsSync(auditFile)) return { ok: true, entries: [], total: 0 };
      const text = fs.readFileSync(auditFile, "utf8");
      const entries = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line);
          const clean = {};
          for (const key of AUDIT_FIELDS) if (o[key] !== undefined) clean[key] = o[key];
          entries.push(clean);
        } catch {
          /* 半行/损坏行跳过，不影响其余审计 */
        }
      }
      return { ok: true, entries: entries.reverse().slice(0, n), total: entries.length };
    } catch (e) {
      return {
        ok: false,
        code: "READ_FAILED",
        msg: String(e?.message || e).slice(0, 200),
        entries: [],
      };
    }
  }

  /** 清空审计（用户显式操作）；删除用空串覆盖，避免触碰文件删除权限。 */
  function auditClear() {
    try {
      if (!ensureDir(auditFile)) return { ok: false, code: "WRITE_FAILED" };
      fs.writeFileSync(auditFile, "", "utf8");
      record("audit-clear", { ok: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
  }

  /** 审计软上限：超限时重写为最近一半，防止长期占用磁盘。 */
  function trimAudit() {
    try {
      if (!fs.existsSync(auditFile)) return { ok: true, trimmed: false };
      const stat = { size: String(fs.readFileSync(auditFile, "utf8")).length };
      if (stat.size <= MAX_FILE_BYTES) return { ok: true, trimmed: false };
      const all = fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean);
      fs.writeFileSync(auditFile, all.slice(-Math.floor(all.length / 2)).join("\n") + "\n", "utf8");
      return { ok: true, trimmed: true };
    } catch (e) {
      return { ok: false, msg: String(e?.message || e).slice(0, 200) };
    }
  }

  load();
  return {
    KINDS,
    state,
    load,
    isAllowed,
    mustConfirm,
    setFlag,
    rollback,
    restore,
    record,
    auditList,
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
    });
  };
}
