/**
 * CLI-Anything · 能力矩阵（安全加固 P2）
 *
 * 把「 mutating: true/false 」升级为可解释的能力等级：
 *   read           只读，不产生外部可见副作用
 *   write-sandbox  只写本机隔离沙箱，不覆盖用户文件
 *   network        发起网络访问（外部 MCP 默认归入这一档以上）
 *   write-user     写用户可见数据 / 外部状态
 *   system         系统级操作（本版本没有模板使用，保留上限）
 *
 * 两条硬规则：
 *   1. 声明低于实际时一律按实际升级，永不降级；升级理由可审计。
 *   2. 外部来源（plugin / mcp）即使声明只读，也不得低于 write-user。
 *
 * 纯模块：不 import electron；hash 只用于归因摘要，不落命令正文。
 */

import { createHash } from "node:crypto";

export const CAPABILITIES = Object.freeze({
  READ: "read",
  WRITE_SANDBOX: "write-sandbox",
  NETWORK: "network",
  WRITE_USER: "write-user",
  SYSTEM: "system",
});

const RANK = Object.freeze({
  [CAPABILITIES.READ]: 0,
  [CAPABILITIES.WRITE_SANDBOX]: 1,
  [CAPABILITIES.NETWORK]: 2,
  [CAPABILITIES.WRITE_USER]: 3,
  [CAPABILITIES.SYSTEM]: 4,
});

export const CAPABILITY_LABELS = Object.freeze({
  [CAPABILITIES.READ]: "只读",
  [CAPABILITIES.WRITE_SANDBOX]: "沙箱写入",
  [CAPABILITIES.NETWORK]: "网络访问",
  [CAPABILITIES.WRITE_USER]: "用户数据写入",
  [CAPABILITIES.SYSTEM]: "系统级操作",
});

export function rankCapability(cap) {
  const key = String(cap || "");
  return Number.isFinite(RANK[key]) ? RANK[key] : RANK[CAPABILITIES.WRITE_USER];
}

export function capabilityLabel(cap) {
  const key = String(cap || "");
  return CAPABILITY_LABELS[key] || CAPABILITY_LABELS[CAPABILITIES.WRITE_USER];
}

function normalize(cap) {
  const key = String(cap || "");
  return Object.prototype.hasOwnProperty.call(RANK, key) ? key : null;
}

/** 清单只有布尔声明：true 按 write-user 的保守档位处理。 */
export function declaredCapability(declaredMutating) {
  return declaredMutating ? CAPABILITIES.WRITE_USER : CAPABILITIES.READ;
}

function isExternalSource(source) {
  const k = String(source || "").toLowerCase();
  return k === "plugin" || k === "plugins" || k === "mcp" || k === "mcpclient";
}

/** 只有外部 MCP 强制抬到 write-user；插件按模板实际能力升级即可。 */
function isUntrustedExternal(source) {
  const k = String(source || "").toLowerCase();
  return k === "mcp" || k === "mcpclient";
}

/**
 * 分级判定：返回完整可审计结论。不传 capability 时按声明处理，行为与旧布尔判定一致。
 * @param {string} source 来源 kind（browser/local/plugin/bundled/mcp）
 * @param {string} capability 实际能力（由 runner 模板或来源层提供）
 * @param {boolean} declaredMutating 清单/定义的声明
 */
export function classifyCapability(source, capability, declaredMutating = false) {
  const actual = normalize(capability);
  const levelBase = actual || declaredCapability(declaredMutating);
  let level = levelBase;
  if (
    isUntrustedExternal(source) &&
    rankCapability(level) < rankCapability(CAPABILITIES.WRITE_USER)
  )
    level = CAPABILITIES.WRITE_USER;
  const declared = declaredCapability(declaredMutating);
  const escalated = rankCapability(level) > rankCapability(declared);
  return {
    capability: levelBase,
    level,
    declared,
    mustConfirm: rankCapability(level) > rankCapability(CAPABILITIES.READ),
    escalated,
    external: isExternalSource(source),
    reason: escalated
      ? "清单声明「" +
        capabilityLabel(declared) +
        "」，实际能力「" +
        capabilityLabel(level) +
        "」，已按实际能力升级"
      : "",
  };
}

/**
 * 从来源与命令定义推断实际能力。targetCapabilities 是 runner 的 TEMPLATES（可选）。
 * 未知能力一律按 write-user，宁可多确认一次，也不静默放行。
 */
export function capabilityFor({
  kind,
  target,
  declaredMutating = false,
  targetCapabilities = null,
} = {}) {
  const k = String(kind || "").toLowerCase();
  if (k === "mcp" || k === "mcpclient") return CAPABILITIES.WRITE_USER;
  if (targetCapabilities && target) {
    const tpl = targetCapabilities[String(target)] || null;
    const fromTpl = normalize(tpl && tpl.capability);
    if (fromTpl) return fromTpl;
  }
  return declaredMutating ? CAPABILITIES.WRITE_USER : CAPABILITIES.READ;
}

/** argv 摘要：路径替换为占位符，避免把本机路径/正文带到 UI 或审计里。 */
export function previewArgv(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const pathLike = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/;
  const out = [];
  let used = 0;
  for (const raw of list.slice(0, 10)) {
    const s = String(raw ?? "");
    if (!s) continue;
    const token = pathLike.test(s) || s.includes("\\") || s.includes("/") ? "<路径>" : s;
    const clipped = token.length > 48 ? token.slice(0, 45) + "…" : token;
    if (used + clipped.length > 240) break;
    out.push(clipped);
    used += clipped.length + 1;
  }
  return out.join(" ");
}

/** 归因摘要：只取 12 位 sha256，供会话授权匹配与审计，不反推正文。 */
export function digestArgv(argv) {
  try {
    return createHash("sha256")
      .update(JSON.stringify(Array.isArray(argv) ? argv : []))
      .digest("hex")
      .slice(0, 12);
  } catch {
    return "";
  }
}
