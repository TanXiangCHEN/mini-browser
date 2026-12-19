/**
 * P3 灰度 feature flag：本地确定性分桶，零网络依赖。
 *
 * 为什么不用「远程配置即代码」：项目是 local-first，未登录也要全功能可用。
 * 这里把灰度做成可验证的纯函数 + 本地状态：
 * - 同一个安装 ID 对同一个 flag 永远落在同一个桶（0..9999），不会每次启动反复横跳；
 * - 用户覆盖 > env 显式开关 > env rollout 配置 > 内置灰度比例；
 * - 只有预定义 key 可改，unknown key 一律忽略，杜绝借配置注入任意行为；
 * - status 只暴露安装 ID 的哈希前缀和分桶结果，不泄露设备标识。
 *
 * 后续接服务端时，只需把 remote rollouts 作为更底层的配置源注入，优先级不变。
 */
import * as nodeFs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

/** 内置灰度计划。默认 100% 的是已验证能力；25% / 0% 是新功能与急停位。 */
export const FLAG_DEFINITIONS = [
  {
    key: "omnibox.remoteSuggest",
    rollout: 100,
    stage: "stable",
    group: "地址栏",
    description: "可插拔联网建议（默认离线，需用户显式配置端点）",
  },
  {
    key: "ai.pageContext",
    rollout: 100,
    stage: "stable",
    group: "AI",
    description: "AI 侧栏读取当前页标题 / URL / 正文摘要",
  },
  {
    key: "p3.crashUpload",
    rollout: 100,
    stage: "rollout",
    group: "稳定性",
    description: "设置中提供匿名崩溃上报开关（默认关闭，需再次同意才外发）",
  },
  {
    key: "p3.crashDetails",
    rollout: 25,
    stage: "canary",
    group: "稳定性",
    description: "设置中展示本地崩溃明细（灰度 25%）",
  },
  {
    key: "p3.verboseCrashDiag",
    rollout: 0,
    stage: "off",
    group: "稳定性",
    description: "扩展崩溃诊断字段（急停位，默认关闭）",
  },
  {
    key: "agent.workRuntimeV2",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "统一工作运行时；P0 仅建立契约，默认关闭",
  },
  {
    key: "agent.desktopSemanticTools",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "桌面语义工具；仅在用户开启桌面权限后挂载",
  },
  {
    key: "agent.nativeSandbox",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "Windows 原生沙箱宿主；握手和负向测试通过后才可启用",
  },
  {
    key: "agent.reasoningControls",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "推理档位、原生适配器与 Agent 运行预算；未声明能力时只调整本机强度",
  },
  {
    key: "agent.workspaceToolsV2",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "工作区 glob、grep、按行读取与项目上下文工具",
  },
  {
    key: "agent.patchTransactionsV2",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "多文件原子补丁、冲突检测与运行级回滚",
  },
  {
    key: "agent.processTools",
    rollout: 0,
    stage: "off",
    group: "AI",
    description: "受控 argv 进程执行与项目验证；P2 不宣称系统级沙箱",
  },
];

const clampRollout = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.trunc(n)));
};

/** env 变量名：p3.crashDetails → OMNIBOX_FLAG_P3_CRASH_DETAILS */
export function envKeyFor(key) {
  return (
    "OMNIBOX_FLAG_" +
    String(key)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
  );
}

/** 稳定分桶：sha256 前 4 字节，均匀且可跨进程复现 */
export function bucketFor(installId, key) {
  const digest = createHash("sha256")
    .update(`${String(installId)}|${String(key)}`)
    .digest();
  return digest.readUInt32BE(0) % 10_000;
}

/** 解析 OMNIBOX_FLAGS_CONFIG={"key":rollout} 或 {"rollouts":{"key":rollout}} */
export function parseRolloutConfig(raw, definitions = FLAG_DEFINITIONS) {
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const source = parsed.rollouts && typeof parsed.rollouts === "object" ? parsed.rollouts : parsed;
  const allowed = new Set(definitions.map((d) => d.key));
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (!allowed.has(key)) continue;
    const rollout = clampRollout(value);
    if (rollout !== null) out[key] = rollout;
  }
  return out;
}

function readState(fs, file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw.id === "string" && raw.id) {
      return {
        id: raw.id,
        overrides: raw.overrides && typeof raw.overrides === "object" ? raw.overrides : {},
      };
    }
  } catch {
    /* 首次运行 / 文件损坏都重新生成 */
  }
  return null;
}

export function createFlagManager({
  dir,
  fs = nodeFs,
  env = {},
  definitions = FLAG_DEFINITIONS,
  idFactory = randomUUID,
} = {}) {
  if (!dir) throw new Error("flags: 缺少 dir");
  fs.mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, "flags.json");
  let state = readState(fs, stateFile);
  if (!state) {
    state = { id: idFactory(), overrides: {} };
    fs.writeFileSync(stateFile, JSON.stringify(state));
  }
  const allowed = new Map(definitions.map((d) => [d.key, d]));
  const envRollouts = parseRolloutConfig(env.OMNIBOX_FLAGS_CONFIG, definitions);
  const installHash = createHash("sha256").update(state.id).digest("hex").slice(0, 12);

  function resolveAll() {
    return definitions.map((def) => {
      let rollout = clampRollout(def.rollout) ?? 0;
      let source = "rollout";
      if (Object.prototype.hasOwnProperty.call(envRollouts, def.key)) {
        rollout = envRollouts[def.key];
        source = "env-config";
      }
      const envFlag = env[envKeyFor(def.key)];
      if (envFlag === "1" || envFlag === "0" || envFlag === true || envFlag === false) {
        rollout = envFlag === "1" || envFlag === true ? 100 : 0;
        source = "env";
      }
      const override = state.overrides[def.key];
      if (override === true || override === false) {
        rollout = override ? 100 : 0;
        source = "user";
      }
      const bucket = bucketFor(state.id, def.key);
      return {
        key: def.key,
        enabled: bucket < rollout * 100,
        rollout,
        bucket,
        source,
        stage: def.stage,
        group: def.group,
        description: def.description,
      };
    });
  }

  function isEnabled(key) {
    return resolveAll().find((f) => f.key === key)?.enabled === true;
  }

  function setOverride(key, value) {
    if (!allowed.has(String(key || ""))) return { ok: false, error: "未知的 feature flag" };
    if (value !== true && value !== false && value !== null) {
      return { ok: false, error: "覆盖值只能是 true / false / null" };
    }
    if (value === null) delete state.overrides[key];
    else state.overrides[key] = value;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    return { ok: true, flag: resolveAll().find((f) => f.key === key) };
  }

  function resetOverrides() {
    state.overrides = {};
    fs.writeFileSync(stateFile, JSON.stringify(state));
    return { ok: true, flags: resolveAll() };
  }

  function status() {
    return { ok: true, installHash, flags: resolveAll() };
  }

  // installId 只提供给同进程内的上报模块做匿名哈希，绝不经过 IPC 暴露给渲染层。
  return { dir, stateFile, installId: state.id, status, isEnabled, setOverride, resetOverrides };
}
