/**
 * 工作模式 V2 · 权限决策引擎（纯模块）
 *
 * deny-first：未知字段、非法配置、只读写入、越界路径、关闭网络和关闭桌面
 * 都在执行器之前被拒绝。P0 只返回决策，不执行工具。
 */
import { normalizeWorkConfig, WORK_SANDBOX_MODES } from "./contracts.mjs";
import { validateToolDefinition, WORK_EFFECTS, WORK_TOOL_RISKS } from "./tool-contract.mjs";

const INVOCATION_FIELDS = new Set([
  "tool",
  "readPaths",
  "writePaths",
  "networkHosts",
  "desktopTarget",
  "destructive",
]);
const WRITE_EFFECTS = new Set([
  WORK_EFFECTS.FS_WRITE,
  WORK_EFFECTS.BROWSER_WRITE,
  WORK_EFFECTS.DESKTOP_WRITE,
  WORK_EFFECTS.EXTERNAL_WRITE,
]);
const MAX_PATHS = 128;
const MAX_HOSTS = 32;

function deny(code, error, risk = WORK_TOOL_RISKS.READ) {
  return { decision: "deny", code, error, risk };
}

function confirm(code, reason, risk = WORK_TOOL_RISKS.WRITE, normalized = {}) {
  return { decision: "confirm", code, reason, risk, normalized };
}

function allow(risk = WORK_TOOL_RISKS.READ, normalized = {}) {
  return { decision: "allow", code: "ALLOW", reason: "低风险操作在任务范围内", risk, normalized };
}

function pathList(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const raw of value.slice(0, MAX_PATHS)) {
    const path = String(raw || "").trim();
    if (path) out.push(path);
  }
  return out;
}

function hostList(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  return value.slice(0, MAX_HOSTS);
}

function isIpLiteral(host) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function normalizeHost(value) {
  const raw = String(value || "")
    .trim()
    .toLowerCase();
  if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes("@")) return null;
  let parsed;
  try {
    parsed = new URL("https://" + raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== raw || parsed.port !== "") return null;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata.google.internal" ||
    host === "169.254.169.254" ||
    host === "0.0.0.0" ||
    isIpLiteral(host)
  ) {
    return null;
  }
  return host;
}

function desktopTargetOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const appId = String(value.appId || "")
    .trim()
    .slice(0, 80);
  const windowId = String(value.windowId || "")
    .trim()
    .slice(0, 120);
  const action = String(value.action || "")
    .trim()
    .slice(0, 80);
  return appId && windowId && action ? { appId, windowId, action } : null;
}

export function createWorkPolicy({ config, pathPolicy } = {}) {
  if (!pathPolicy || typeof pathPolicy.classify !== "function") {
    throw new Error("work policy 需要路径策略");
  }
  const normalized = normalizeWorkConfig(config);
  const configError = normalized.ok ? null : normalized;
  const cfg = normalized.ok ? normalized.value : null;

  function decide(invocation = {}) {
    if (
      !invocation ||
      typeof invocation !== "object" ||
      Array.isArray(invocation) ||
      Object.keys(invocation).some((key) => !INVOCATION_FIELDS.has(key))
    ) {
      return deny("BAD_INVOCATION", "工具调用含未知字段");
    }
    if (configError) {
      return deny("CONFIG_INVALID", configError.error);
    }

    const checkedTool = validateToolDefinition(invocation.tool);
    if (!checkedTool.ok) return deny(checkedTool.code, checkedTool.error);
    const tool = checkedTool.value;
    const effects = new Set(tool.effects);
    const readPaths = pathList(invocation.readPaths);
    const writePaths = pathList(invocation.writePaths);
    const networkValues = hostList(invocation.networkHosts);
    if (!readPaths || !writePaths || !networkValues) {
      return deny("BAD_INVOCATION", "路径或网络目标必须是数组");
    }

    if (effects.has(WORK_EFFECTS.SYSTEM) && cfg.sandbox !== WORK_SANDBOX_MODES.FULL_ACCESS) {
      return deny("SYSTEM_REQUIRES_FULL_ACCESS", "系统级能力必须使用完整权限任务", tool.risk);
    }
    if (
      cfg.sandbox === WORK_SANDBOX_MODES.READ_ONLY &&
      [...effects].some((x) => WRITE_EFFECTS.has(x))
    ) {
      return deny("READ_ONLY_WRITE", "只读任务不能执行写入", tool.risk);
    }

    let outsideRead = false;
    const canonicalReadPaths = [];
    for (const path of readPaths) {
      const classified = pathPolicy.classify(path, "read");
      if (!classified.ok) {
        if (
          classified.code === "PATH_OUTSIDE_WORKSPACE" &&
          cfg.sandbox === WORK_SANDBOX_MODES.FULL_ACCESS
        ) {
          const canonical = pathPolicy.canonicalize(path);
          if (!canonical.ok) return deny(canonical.code, canonical.error, tool.risk);
          outsideRead = true;
          canonicalReadPaths.push(canonical.path);
          continue;
        }
        return deny(classified.code, classified.error, tool.risk);
      }
      if (classified.scope === "protected") {
        return deny("PATH_PROTECTED", "受保护目录不可由任务读取", tool.risk);
      }
      if (classified.scope === "outside") {
        if (cfg.sandbox !== WORK_SANDBOX_MODES.FULL_ACCESS) {
          return deny("PATH_OUTSIDE_WORKSPACE", "读取路径位于工作区之外", tool.risk);
        }
        outsideRead = true;
      }
      canonicalReadPaths.push(classified.path);
    }

    const canonicalWritePaths = [];
    for (const path of writePaths) {
      const classified = pathPolicy.classify(path, "write");
      if (!classified.ok) return deny(classified.code, classified.error, tool.risk);
      if (classified.scope === "protected") {
        return deny("PATH_PROTECTED", "受保护目录不可写", tool.risk);
      }
      if (classified.scope === "outside") {
        return deny("PATH_OUTSIDE_WORKSPACE", "写入路径位于工作区之外", tool.risk);
      }
      canonicalWritePaths.push(classified.path);
    }

    if (effects.has(WORK_EFFECTS.NETWORK) && cfg.network === "off") {
      return deny("NETWORK_DISABLED", "当前任务关闭网络", tool.risk);
    }
    if (effects.has(WORK_EFFECTS.NETWORK) && !networkValues.length) {
      return deny("NETWORK_TARGET_REQUIRED", "网络工具必须声明目标主机", tool.risk);
    }
    const networkHosts = [];
    for (const value of networkValues) {
      const host = normalizeHost(value);
      if (!host)
        return deny("BAD_NETWORK_TARGET", "网络目标不合法或指向本机/元数据服务", tool.risk);
      networkHosts.push(host);
    }

    const desktopEffects = [...effects].filter((x) => x.startsWith("desktop."));
    if (desktopEffects.length && cfg.desktop === "off") {
      return deny("DESKTOP_DISABLED", "当前任务关闭桌面控制", tool.risk);
    }
    const desktopTarget = desktopTargetOf(invocation.desktopTarget);
    if (desktopEffects.length && !desktopTarget) {
      return deny("DESKTOP_TARGET_REQUIRED", "桌面工具必须声明应用、窗口和动作", tool.risk);
    }
    if (effects.has(WORK_EFFECTS.DESKTOP_WRITE) && cfg.desktop !== "write-approved") {
      return deny("DESKTOP_WRITE_DISABLED", "桌面任务只允许只读操作", tool.risk);
    }

    const normalized = {
      readPaths: canonicalReadPaths,
      writePaths: canonicalWritePaths,
      networkHosts,
      desktopTarget,
    };
    if (invocation.destructive === true || tool.risk === WORK_TOOL_RISKS.DESTRUCTIVE) {
      return confirm("DESTRUCTIVE_CONFIRM", "破坏性动作必须由用户确认", tool.risk, normalized);
    }
    if (outsideRead) {
      return confirm("OUTSIDE_READ_CONFIRM", "读取工作区外文件必须确认", tool.risk, normalized);
    }
    if (effects.has(WORK_EFFECTS.PROCESS)) {
      return confirm("PROCESS_CONFIRM", "本机进程执行必须确认", tool.risk, normalized);
    }
    if (effects.has(WORK_EFFECTS.DESKTOP_WRITE)) {
      return confirm("DESKTOP_WRITE_CONFIRM", "桌面写入必须确认", tool.risk, normalized);
    }
    if (effects.has(WORK_EFFECTS.NETWORK) && cfg.network !== "on") {
      return confirm("NETWORK_CONFIRM", "联网访问必须确认", tool.risk, normalized);
    }
    if (
      cfg.approval === "always" &&
      (tool.risk !== WORK_TOOL_RISKS.READ || [...effects].some((x) => WRITE_EFFECTS.has(x)))
    ) {
      return confirm("WRITE_CONFIRM", "当前任务要求所有写入逐次确认", tool.risk, normalized);
    }
    return allow(tool.risk, normalized);
  }

  return {
    decide,
    snapshot: () => ({
      config: cfg ? { ...cfg } : null,
      configError,
      root: typeof pathPolicy.root === "function" ? pathPolicy.root() : "",
    }),
  };
}
