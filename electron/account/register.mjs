/**
 * 账号身份 · IPC 注册
 *
 * 只通过参数拿到 Electron 依赖（ipcMain / userData / assertTrustedSender），
 * 模块本身可被纯 Node 导入，便于 scripts/check-account.mjs 直接复用做自检。
 *
 * 安全约定：
 *   - 所有通道走 assertTrustedSender 守卫（只接受 UI 自己的 webContents + index.html 帧）；
 *   - 访问令牌只进不出：渲染层永远拿不到 token 明文，只能请求 login/logout 结果；
 *   - 云同步默认关闭（offlineOnly），未配置 endpoint 时任何 sync 请求都是空操作；
 *   - 可变状态（endpoint / adapter / 当前档案）用 getter/setter 注入，符合主进程拆分纪律。
 */
import { join } from "node:path";
import { createIdentityVault } from "./vault.mjs";
import {
  createHttpAdapter,
  createMemoryAdapter,
  mergeSnapshots,
  pruneTombstones,
} from "./sync.mjs";

export function registerAccount({
  ipcMain,
  userData,
  assertTrustedSender = null,
  fetchImpl = globalThis.fetch,
  onLog = () => {},
  config = null,
} = {}) {
  if (!ipcMain || !userData) throw new Error("account: 缺少 ipcMain / userData");

  const vault = createIdentityVault(join(userData, "account"), { onLog });
  let cfg = config && typeof config === "object" ? { ...config } : {};
  let adapter = null;
  let tokenRef = "";

  const trusted = (event, opts) => {
    if (typeof assertTrustedSender !== "function") return { ok: true };
    return assertTrustedSender(event, opts);
  };
  const wrap =
    (fn, { guard = true } = {}) =>
    async (event, arg) => {
      if (guard) {
        const t = trusted(event);
        if (!t.ok) return { ok: false, error: t.error };
      }
      try {
        return await fn(arg || {});
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    };

  /** 未配置后端时返回内存适配器（自检可跑），否则按配置建 HTTP 适配器 */
  function ensureAdapter() {
    const mode = String(cfg.mode || "offline");
    if (mode === "memory") {
      if (!adapter || adapter.kind !== "memory") adapter = createMemoryAdapter();
      return adapter;
    }
    if (mode === "http" && cfg.endpoint) {
      if (!adapter || adapter.kind !== "http") {
        adapter = createHttpAdapter(cfg.endpoint, fetchImpl, () => vault.open(tokenRef));
      }
      return adapter;
    }
    return null; // offline：不发任何请求
  }

  const api = {
    /** 当前同步状态；渲染层据此决定是否显示"云同步"入口 */
    status: wrap(() => ({
      ok: true,
      mode: String(cfg.mode || "offline"),
      signedIn: !!tokenRef && !!vault.open(tokenRef),
      endpointConfigured: !!(cfg.endpoint && cfg.mode === "http"),
    })),

    /** 保存访问令牌：明文只在主进程出现一次，seal 后丢引用 */
    setToken: wrap(({ token } = {}) => {
      const value = String(token || "");
      if (!value) return { ok: false, error: "空令牌" };
      if (tokenRef) vault.forget(tokenRef);
      tokenRef = vault.seal(value);
      return { ok: true };
    }),

    /** 清除登录态 */
    clearToken: wrap(() => {
      if (tokenRef) vault.forget(tokenRef);
      tokenRef = "";
      return { ok: true };
    }),

    /**
     * 同步一次：pull → merge → push。
     * 传入的 snapshot 是渲染层导出的当前档案数据（不含历史）。
     */
    sync: wrap(async ({ snapshot } = {}) => {
      const a = ensureAdapter();
      if (!a) return { ok: true, skipped: true, reason: "offline" };
      const profileId = String(snapshot?.profileId || "default");
      const deviceId = String(snapshot?.deviceId || "");
      let applied = false;
      let merged = snapshot;

      const remote = await a.pull(profileId, deviceId);
      if (remote && !remote.error) {
        const result = mergeSnapshots(snapshot, remote);
        merged = pruneTombstones(result.snapshot);
        applied = result.applied;
      }
      const pushed = await a.push(merged);
      if (!pushed || pushed.ok === false) {
        return { ok: false, error: pushed?.error || "push failed" };
      }
      return { ok: true, applied, snapshot: merged };
    }),

    /** 仅供自检：切换适配器模式，不写盘，重启即失效 */
    _setMode: wrap(({ mode, endpoint } = {}) => {
      cfg = { ...cfg, mode: String(mode || "offline"), endpoint: endpoint || "" };
      adapter = null;
      return { ok: true, mode: cfg.mode };
    }),
  };

  ipcMain.handle("account:status", api.status);
  ipcMain.handle("account:setToken", api.setToken);
  ipcMain.handle("account:clearToken", api.clearToken);
  ipcMain.handle("account:sync", api.sync);
  ipcMain.handle("account:_setMode", api._setMode);

  return { api, vault, getMode: () => String(cfg.mode || "offline") };
}
