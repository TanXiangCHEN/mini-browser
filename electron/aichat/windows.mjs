/**
 * 内置 AI 对话 · 窗口归属与事件回发
 *
 * 主进程的 windowContexts 以 UI webContents id 为 key；渲染层（与档案后缀一致）
 * 用的是 1-based 窗口序号。这里统一用后者：IPC 发送方 -> 窗口序号，事件再按序号
 * 找到对应窗口的 webContents 回发，避免「切窗后流式增量跑到另一个窗口」。
 *
 * 纯函数模块，不直接 require electron，便于自检注入假的窗口上下文。
 */
export function createAiChatWindows({ windowContexts, activeWindowId } = {}) {
  const contexts = windowContexts || new Map();

  function ctxOf(windowId) {
    const id = Number(windowId);
    if (!Number.isFinite(id) || id <= 0) return null;
    for (const ctx of contexts.values()) {
      if (Number(ctx.windowNo) === id) return ctx;
    }
    return null;
  }

  /** IPC 发送方所属窗口；拿不到时回退到活动窗口（老调用方 / 自检直接调用） */
  function idForSender(sender) {
    const ctx = sender && contexts.get(sender.id);
    if (ctx && ctx.windowNo) return Number(ctx.windowNo);
    const fallback = typeof activeWindowId === "function" ? activeWindowId() : null;
    const n = Number(fallback);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /** 该窗口当前活动标签的内容 webContents（「引用当前页」用，避免读到别的窗口） */
  function activeWcFor(windowId) {
    const ctx = ctxOf(windowId);
    const entry = ctx?.tabViews?.get(ctx.activeTabId);
    return entry?.view?.webContents || null;
  }

  /** 该窗口当前活动标签 id（网页关联特效用；拿不到返回 null） */
  function activeTabIdFor(windowId) {
    const ctx = ctxOf(windowId);
    return ctx?.activeTabId ? String(ctx.activeTabId) : null;
  }

  function send(windowId, channel, payload) {
    const ctx = ctxOf(windowId);
    if (!ctx || !ctx.win || ctx.win.isDestroyed()) return false;
    try {
      ctx.win.webContents.send(channel, payload);
      return true;
    } catch {
      return false; // 窗口已销毁：丢弃该条事件，不广播到别的窗口
    }
  }

  /** 所有已知窗口序号：CLI 确认闸等设备级状态需要广播到每个窗口 */
  function allIds() {
    const ids = new Set();
    for (const ctx of contexts.values()) {
      if (ctx && Number(ctx.windowNo) > 0) ids.add(Number(ctx.windowNo));
    }
    return [...ids];
  }

  return { ctxOf, idForSender, activeWcFor, activeTabIdFor, send, allIds };
}
