/**
 * 工作模式 V2 · 纯配置契约
 *
 * 该模块只负责把可信 UI 提交的任务配置归一化为不可变快照，不执行工具、
 * 不读文件、不启动进程、不接触 Electron。后续策略层和运行层都消费同一份
 * 规范化结果，避免各工具自行解释权限字段。
 */
import { isAbsolute } from "node:path";

export const WORK_PROTOCOL_VERSION = 1;

export const WORK_SANDBOX_MODES = Object.freeze({
  READ_ONLY: "read-only",
  WORKSPACE_WRITE: "workspace-write",
  FULL_ACCESS: "full-access",
});

export const WORK_APPROVAL_MODES = Object.freeze({
  ALWAYS: "always",
  ON_RISK: "on-risk",
  NEVER: "never",
});

export const WORK_NETWORK_MODES = Object.freeze({
  OFF: "off",
  ALLOWLIST: "allowlist",
  ON: "on",
});

/**
 * 网络模式能力矩阵（U7-①：allowlist 语义澄清）。
 *
 * 现状：原生沙箱宿主只对 `on` 授予 internetClient 能力；`allowlist` 没有域名级
 * 过滤实现，实际不会开放任何网络。为避免 UI 宣称「只允许清单内主机」而真实行为
 * 是完全断网，这里把支持状态与「有效模式」写成唯一的真相源：
 *   - contract 层保留 allowlist 作为合法输入（协议兼容，老配置仍可加载）；
 *   - 运行层通过 effectiveNetworkMode() 把 allowlist 归一化为 off；
 *   - UI 层读取同一矩阵展示「暂不支持，回落关闭」提示。
 */
export const WORK_NETWORK_SUPPORT = Object.freeze({
  off: Object.freeze({ supported: true, effective: "off" }),
  allowlist: Object.freeze({ supported: false, effective: "off" }),
  on: Object.freeze({ supported: true, effective: "on" }),
});

/** 把声明的网络模式映射到宿主真正生效的模式：allowlist 回落 off。 */
export function effectiveNetworkMode(mode) {
  return WORK_NETWORK_SUPPORT[String(mode)]?.effective || "off";
}

/** 该模式是否被当前版本真正支持（allowlist=false）。 */
export function isNetworkModeSupported(mode) {
  return WORK_NETWORK_SUPPORT[String(mode)]?.supported === true;
}

export const WORK_DESKTOP_MODES = Object.freeze({
  OFF: "off",
  READ: "read",
  WRITE_APPROVED: "write-approved",
});

export const WORK_REASONING_LEVELS = Object.freeze({
  AUTO: "auto",
  FAST: "fast",
  BALANCED: "balanced",
  DEEP: "deep",
});

function allowed(values, value, fallback) {
  return Object.values(values).includes(value) ? value : fallback;
}

export function workConfigDefaults() {
  return {
    version: WORK_PROTOCOL_VERSION,
    workspaceRoot: "",
    sandbox: WORK_SANDBOX_MODES.WORKSPACE_WRITE,
    approval: WORK_APPROVAL_MODES.ON_RISK,
    network: WORK_NETWORK_MODES.OFF,
    desktop: WORK_DESKTOP_MODES.OFF,
    reasoning: WORK_REASONING_LEVELS.AUTO,
  };
}

/**
 * @param {unknown} input
 * @returns {{ok:true,value:Readonly<ReturnType<typeof workConfigDefaults>>}|{ok:false,code:string,error:string}}
 */
export function normalizeWorkConfig(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "BAD_INPUT", error: "工作配置必须是对象" };
  }
  const raw = /** @type {Record<string, unknown>} */ (input);
  const workspaceRoot = String(raw.workspaceRoot || "").trim();
  if (!workspaceRoot) {
    return { ok: false, code: "NO_WORKSPACE", error: "请选择工作区" };
  }
  if (workspaceRoot.includes("\0")) {
    return { ok: false, code: "BAD_WORKSPACE", error: "工作区路径含非法字符" };
  }
  if (workspaceRoot.startsWith("\\\\")) {
    return {
      ok: false,
      code: "UNC_WORKSPACE_UNSUPPORTED",
      error: "P0 暂不接受 UNC 工作区",
    };
  }
  if (!isAbsolute(workspaceRoot)) {
    return {
      ok: false,
      code: "WORKSPACE_NOT_ABSOLUTE",
      error: "工作区必须是绝对路径",
    };
  }

  const value = {
    version: WORK_PROTOCOL_VERSION,
    workspaceRoot,
    sandbox: allowed(WORK_SANDBOX_MODES, raw.sandbox, WORK_SANDBOX_MODES.WORKSPACE_WRITE),
    approval: allowed(WORK_APPROVAL_MODES, raw.approval, WORK_APPROVAL_MODES.ON_RISK),
    network: allowed(WORK_NETWORK_MODES, raw.network, WORK_NETWORK_MODES.OFF),
    desktop: allowed(WORK_DESKTOP_MODES, raw.desktop, WORK_DESKTOP_MODES.OFF),
    reasoning: allowed(WORK_REASONING_LEVELS, raw.reasoning, WORK_REASONING_LEVELS.AUTO),
  };

  if (
    value.sandbox === WORK_SANDBOX_MODES.FULL_ACCESS &&
    value.approval === WORK_APPROVAL_MODES.NEVER
  ) {
    return {
      ok: false,
      code: "UNSAFE_APPROVAL",
      error: "完整权限不能关闭风险确认",
    };
  }
  if (
    value.sandbox === WORK_SANDBOX_MODES.READ_ONLY &&
    value.desktop === WORK_DESKTOP_MODES.WRITE_APPROVED
  ) {
    return {
      ok: false,
      code: "READ_ONLY_DESKTOP_WRITE",
      error: "只读任务不能启用桌面写入",
    };
  }

  return { ok: true, value: Object.freeze(value) };
}
