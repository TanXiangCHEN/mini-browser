/**
 * CLI-Anything · 设备级命令枢纽（P4：外部打通）
 *
 * P1–P3 的 4 个通用 CLI 工具在内置 AI 对话里由 session 各自创建执行器；
 * P4 把「同一套命令」开放给外部 AI（HTTP / MCP / CLI）。为避免两条入口
 * 各自持有确认闸与分页缓存，这里放一个进程级单例：
 *
 *   - gate / registry 与内置对话共用同一个实例（由 wire.mjs 注入）；
 *   - executor 用同一份 runAction + gate + registry 创建；
 *   - 外部只拿到 cliCall(tool, args)，拿不到 confirm / halt / resume。
 *
 * 安全边界（沿用 P2，不新增任何权限）：
 *   - 写操作提交后只回 pending，外部 AI 不能自行确认；
 *   - 确认 / 拒绝 / 急停 / 恢复仍只能来自可信 UI 的 cli:* IPC；
 *   - 本模块不打印令牌、不碰网络，可被纯 Node 直接导入自检。
 */
let hub = null;

/** wire.mjs 在注册内置对话时安装设备级执行器（幂等：重复安装以最后一次为准） */
export function installCliHub(instance) {
  if (!instance || typeof instance.call !== "function")
    throw new Error("CLI hub 需要 call(tool, args)");
  hub = instance;
  return hub;
}

export function getCliHub() {
  return hub;
}

/** 仅自检用：清空单例，避免测试间互相污染 */
export function resetCliHub() {
  hub = null;
}

/**
 * 外部统一入口。未安装（例如内置对话还没初始化）时返回结构化错误，
 * 而不是 undefined——让 MCP / HTTP 调用方能给出明确提示。
 */
export async function cliCall(tool, args = {}, opts = {}) {
  if (!hub) {
    return {
      ok: false,
      code: "CLI_NOT_READY",
      msg: "CLI 执行器尚未就绪：请先在浏览器打开内置 AI 对话（工作模式使用同一套命令）",
    };
  }
  try {
    return await hub.call(
      String(tool || ""),
      args && typeof args === "object" ? args : {},
      opts && typeof opts === "object" ? opts : {},
    );
  } catch (e) {
    return { ok: false, code: "CLI_FAILED", msg: String(e?.message || e).slice(0, 200) };
  }
}
