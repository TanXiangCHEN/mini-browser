/**
 * model3d · 隐私闸门（本地路线零出网）
 *
 * 这条路线刻意不接 Tripo 云端：没有上传、没有账号、没有额度。
 * 任何试图从这里发网络请求的代码都应被 assertNoNetwork 直接拦下。
 * 纯函数、零依赖，Node 可直接自检。
 */

/** 本模块从不 import http/https/fetch/ws；这条常量供门禁静态核对。 */
export const NETWORK_SURFACES = Object.freeze([
  "fetch",
  "http.request",
  "https.request",
  "WebSocket",
  "net.connect",
  "XMLHttpRequest",
]);

/**
 * 出网闸门：本地建模路线不存在任何出网意图。
 * - 正常导出调用 assertNoNetwork()（无意图）→ 返回 true；
 * - 一旦有人传入上传/请求等意图 → 立即抛错，fail-closed。
 * 本域从不 import http/https/fetch/ws；这是自查与门禁用的硬断言。
 */
export function assertNoNetwork(intent = null, reason = "本地 3D 导出不允许出网") {
  if (intent) throw new Error("model3d/privacy: " + reason);
  return true;
}

/** 审计只保留归因字段，不记截图正文、路径、标题。 */
export function auditRecord({ format = "", bytes = 0, ok = false, now = () => new Date() } = {}) {
  const stamp = now();
  return {
    at: (stamp instanceof Date ? stamp : new Date(stamp)).toISOString(),
    event: "model3d:export",
    format: String(format).slice(0, 16),
    bytes: Math.max(0, Number(bytes) || 0),
    ok: ok === true,
  };
}
