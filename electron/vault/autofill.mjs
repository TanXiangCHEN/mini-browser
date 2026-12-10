/**
 * 保险库自动保存 / 自动填充（P1 扩展）。
 *
 * 零 Electron 依赖、依赖注入，便于纯 Node 自检直接 import。
 *
 * 安全约定：
 *   - 表单候选只在 submit 时由内容脚本上报；明文只驻留主进程 pending Map，
 *     UI 只看到 token + 站点 + 用户名，永远看不到密码。
 *   - 用户确认（或显式 silent 模式）后才调用 vault.upsert 加密落盘，随后立刻丢弃明文。
 *   - 自动填充只在该站点"恰好一条凭据"且输入框为空时进行；多条不猜、不覆盖已输入内容。
 *   - 每条 webContents 记录最近填充 URL，避免 SPA 内反复注入。
 *   - 站点合法性与本地信誉判定全部复用 vault.fillVerdict 这道闸，不给仿冒站送凭据。
 */
import { randomBytes } from "node:crypto";

const PENDING_TTL_MS = 5 * 60 * 1000;
const REFILL_WINDOW_MS = 30 * 1000;
const MAX_USERNAME = 512;
const MAX_PASSWORD = 4096;
const NON_PAGE_PROTOCOL = /^(file|about|data|chrome|devtools|minibrowser|view-source):/i;

export function createVaultAutofill({
  vault,
  reputation = null,
  now = () => Date.now(),
  sendToUI = null,
  execute = null,
} = {}) {
  if (!vault) throw new Error("vault-autofill: 缺少 vault");
  /** token -> { url, site, username, password, createdAt, wcId } */
  const pending = new Map();
  /** wcId -> { key, at } */
  const lastFill = new Map();

  function sweep() {
    const cutoff = now() - PENDING_TTL_MS;
    for (const [token, c] of pending) {
      if (c.createdAt < cutoff) pending.delete(token);
    }
  }

  function isBlocked(url) {
    try {
      return !!reputation?.check?.(url)?.blocked;
    } catch {
      return false; // 信誉引擎不可用时按未拦截处理，与 fillVerdict 一致
    }
  }

  /**
   * 内容脚本上报的登录候选。返回 mode:'ask' 表示已发询问；mode:'silent' 表示已落盘。
   * 不会把 password 放进返回值、事件载荷或错误信息。
   */
  function capture({ wc = null, payload = {} } = {}) {
    const url = String(wc?.getURL?.() || "");
    const site = vault.siteOf(url);
    const state = vault.getState();
    if (!state.exists) return { ok: false, reason: "no-vault" };
    if (state.locked) return { ok: false, reason: "locked" };
    if (!state.settings?.autoSave) return { ok: false, reason: "disabled" };
    if (!site || NON_PAGE_PROTOCOL.test(url)) return { ok: false, reason: "invalid-site" };
    if (isBlocked(url)) return { ok: false, reason: "blocked-site" };

    const username = String(payload.username || "").trim();
    const password = String(payload.password || "");
    if (!username || !password) return { ok: false, reason: "empty" };
    if (username.length > MAX_USERNAME || password.length > MAX_PASSWORD)
      return { ok: false, reason: "too-long" };

    sweep();
    const token = randomBytes(12).toString("hex");
    const candidate = {
      url,
      site,
      username,
      password,
      createdAt: now(),
      wcId: wc?.id ?? 0,
    };
    pending.set(token, candidate);

    if (state.settings.saveMode === "silent") {
      pending.delete(token);
      const r = vault.upsert(candidate);
      return r.ok
        ? { ok: true, mode: "silent", site, username }
        : { ok: false, mode: "silent", error: r.error, site };
    }

    // 询问模式：UI 只拿得到站点和用户名，密码留在主进程内存里等确认
    try {
      sendToUI?.("omnibox:vault-save-ask", { token, site, username });
    } catch {
      /* UI 不可用时清理候选，避免明文在内存里滞留 */
      pending.delete(token);
      return { ok: false, reason: "ui-unavailable" };
    }
    return { ok: true, mode: "ask", token, site, username };
  }

  /** 用户对询问条作出决定。拒绝时只丢弃候选，不写盘。 */
  function confirm(token, accept) {
    sweep();
    const key = String(token || "");
    const c = pending.get(key);
    if (!c) return { ok: false, error: "保存请求已过期" };
    pending.delete(key);
    if (!accept) return { ok: true, saved: false, site: c.site };
    if (isBlocked(c.url)) return { ok: false, error: "本地信誉判定该站点有风险，已拒绝保存" };
    const r = vault.upsert(c);
    return r.ok
      ? { ok: true, saved: true, site: c.site, username: c.username }
      : { ok: false, error: r.error };
  }

  /** 标签导航后丢弃该标签尚未确认的候选，避免旧页面的询问串到新页面。 */
  function forgetTab(wcId) {
    for (const [token, c] of pending) {
      if (c.wcId === wcId) pending.delete(token);
    }
    lastFill.delete(wcId);
  }

  /**
   * 页面加载完成后尝试自动填充。
   * 条件：已解锁 + 开关开 + 站点可识别 + 恰好一条凭据 + 非近期重复填过。
   * 注入脚本带 onlyEmpty=true，不会覆盖用户已经输入的内容。
   */
  async function autoFill({ wc = null, url = "" } = {}) {
    const target = String(url || wc?.getURL?.() || "");
    const state = vault.getState();
    if (!state.exists || state.locked || !state.settings?.autoFill)
      return { ok: false, reason: "skip" };
    const site = vault.siteOf(target);
    if (!site || NON_PAGE_PROTOCOL.test(target)) return { ok: false, reason: "invalid-site" };

    const wcId = wc?.id ?? 0;
    const key = target.split("#")[0];
    const prev = lastFill.get(wcId);
    if (prev && prev.key === key && now() - prev.at < REFILL_WINDOW_MS)
      return { ok: false, reason: "recent" };

    const candidates = vault.matches(target);
    if (!candidates.length || candidates.length > 1)
      return { ok: false, reason: "no-unique", count: candidates.length };

    const verdict = vault.fillVerdict(target, candidates[0].id, { onlyEmpty: true });
    if (!verdict.ok) return verdict;
    if (typeof execute !== "function") return { ok: false, reason: "no-executor" };
    const r = await execute(wc, verdict.script);
    if (!r?.ok) return { ok: false, reason: r?.reason || "fill-failed", site };
    lastFill.set(wcId, { key, at: now() });
    return { ok: true, filled: r.filled || [], site, id: candidates[0].id };
  }

  return { capture, confirm, forgetTab, autoFill, pendingCount: () => pending.size };
}
