/**
 * 内置 AI 对话 · 主进程接线
 *
 * 与「AI 驾驶模式」互补：驾驶模式是外部 AI 连进来操控浏览器；
 * 内置对话是用户在侧边栏直接和模型聊天——可以引用当前网页提问（对话模式），
 * 也可以显式打开「工作模式」让 AI 通过驾驶动作层操作浏览器（点击/输入/滚动等）。
 *
 * 安全边界：
 *   - LLM 请求只在主进程发出（渲染层 CSP 也不允许直连外网），API Key 走保险库，
 *     UI 只能拿到脱敏后的 maskedKey；
 *   - 工作模式默认关、只能 UI 人点开启；工具白名单收窄（无 eval / desktop.*）；
 *   - 页面正文只在用户勾选「引用当前页」时读取；
 *   - 全程事件流推给 UI，聊天流里能看到 AI 做的每个动作，可随时停止。
 *
 * 多窗口：session 按窗口序号隔离，事件只回发起窗口；配置仍是设备级单实例
 * （与档案切换无关）。窗口关闭时删除该窗口的会话，避免长会话内存泄漏。
 *
 * 与 p1/register.mjs 同款依赖注入：模块可被纯 Node 导入自检，不直接 require electron。
 */
import { join } from "node:path";
import { createAiChatConfig } from "./config.mjs";
import { createAiChatSession } from "./session.mjs";
import { createConversationSet, clampTitle } from "./conversations.mjs";
import { registerLocalFiles } from "./local-files.mjs";

export function registerAiChat({
  ipcMain,
  registerUiHandler,
  assertTrustedSender,
  windows,
  userDataDir,
  activeWc,
  runAction,
  agentEnabled,
  dialog,
  getWin,
  denyObj = { ok: false, error: "untrusted sender" },
  onLog = (m) => console.warn(m),
} = {}) {
  if (!ipcMain || !registerUiHandler || !assertTrustedSender || !windows)
    throw new Error("aichat: 缺少 ipcMain / registerUiHandler / assertTrustedSender / windows");
  const log = (m) => onLog("[aichat] " + m);

  const config = createAiChatConfig({ dir: join(userDataDir(), "aichat"), onLog: log });
  const convSets = new Map(); // windowNo -> ConversationSet

  // @ 引用本机文件：与对话同域的 IPC，统一走 uiHandler（可信来源校验）
  if (dialog && getWin)
    registerLocalFiles({
      registerUiHandler,
      dialog,
      getWin,
      userDataDir,
      log,
    });

  /** 某窗口的会话集合（按窗口号隔离，与既有结构一致） */
  function convSetFor(windowId) {
    const id = Number(windowId);
    if (!Number.isFinite(id) || id <= 0) return null;
    const existing = convSets.get(id);
    if (existing) return existing;
    const set = createConversationSet({
      factory: ({ onEvent }) =>
        createAiChatSession({
          config: () => config.secrets(),
          activeWc: () =>
            (typeof windows.activeWcFor === "function" && windows.activeWcFor(id)) || activeWc?.(),
          tabId: () =>
            typeof windows.activeTabIdFor === "function" ? windows.activeTabIdFor(id) : null,
          runAction,
          agentEnabled,
          // factory 传入的 onEvent 由 ConversationSet 包装（会自动加 convId），
          // 再由 ConversationSet 的 onEvent 统一发回该窗口，事件只发一次
          onEvent,
          onLog: log,
        }),
      onEvent: (ev) => windows.send(id, "omnibox:aichat-event", { ...ev, windowId: id }),
      onLog: log,
    });
    convSets.set(id, set);
    return set;
  }

  /** 兼容旧调用：取某窗口的活动会话 */
  function sessionFor(windowId) {
    return convSetFor(windowId)?.active()?.session || null;
  }

  const uiHandler = (fn) => async (event, arg) => {
    if (!assertTrustedSender(event).ok) return denyObj;
    try {
      return await fn(arg || {}, windows.idForSender(event.sender));
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  };

  ipcMain.handle("aichat:config-get", (e) =>
    assertTrustedSender(e).ok ? config.publicState() : null,
  );
  registerUiHandler(
    "aichat:config-set",
    uiHandler(async (patch = {}) =>
      config.update({
        // 旧式单连接字段（兼容旧调用方）
        endpoint: patch.endpoint,
        model: patch.model,
        apiKey: patch.apiKey,
        // 多连接：切换不重填 Key；新增/更新连接时 apiKey 只在这里入保险库
        activeId: patch.activeId,
        connection: patch.connection,
        removeConnectionId: patch.removeConnectionId,
      }),
    ),
  );
  /** 按 convId 取会话；不传则取活动对话（兼容旧调用方） */
  function sessionIn(windowId, convId) {
    const set = convSetFor(windowId);
    if (!set) return null;
    const c = convId ? set.get(String(convId)) : set.active();
    return c?.session || null;
  }

  registerUiHandler(
    "aichat:send",
    uiHandler(async ({ text, withPage, convId, refs } = {}, windowId) => {
      const set = convSetFor(windowId);
      // 发送时若指定了别的对话，先切过去（ send 前对话未在执行才允许）
      if (convId && set && !set.switchTo(String(convId)).ok)
        return { ok: false, error: "无法切换到该对话（可能正在执行）" };
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      // 首条消息自动命名对话
      if (set && set.active() && set.active().title === "新对话") {
        const t = clampTitle(
          String(text || "")
            .replace(/\s+/g, " ")
            .slice(0, 24),
        );
        if (t) set.rename(set.active().id, t);
      }
      return s.send({ text: String(text || ""), withPage: !!withPage, refs });
    }),
  );
  registerUiHandler(
    "aichat:stop",
    uiHandler(async ({ convId } = {}, windowId) => {
      sessionIn(windowId, convId)?.stop();
      return { ok: true };
    }),
  );
  registerUiHandler(
    "aichat:clear",
    uiHandler(async ({ convId } = {}, windowId) => {
      sessionIn(windowId, convId)?.clear();
      return { ok: true };
    }),
  );
  registerUiHandler(
    "aichat:set-work",
    uiHandler(async ({ enabled, convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.setWorkEnabled(!!enabled);
    }),
  );

  // ---- 多对话管理 ----
  registerUiHandler(
    "aichat:conv-list",
    uiHandler(async (_arg, windowId) => convSetFor(windowId)?.state() || null),
  );
  registerUiHandler(
    "aichat:conv-create",
    uiHandler(async ({ title } = {}, windowId) => convSetFor(windowId)?.create(title) || null),
  );
  registerUiHandler(
    "aichat:conv-switch",
    uiHandler(
      async ({ convId } = {}, windowId) =>
        convSetFor(windowId)?.switchTo(String(convId || "")) || { ok: false, error: "无会话" },
    ),
  );
  registerUiHandler(
    "aichat:conv-rename",
    uiHandler(
      async ({ convId, title } = {}, windowId) =>
        convSetFor(windowId)?.rename(String(convId || ""), title) || { ok: false, error: "无会话" },
    ),
  );
  registerUiHandler(
    "aichat:conv-remove",
    uiHandler(
      async ({ convId } = {}, windowId) =>
        convSetFor(windowId)?.remove(String(convId || "")) || { ok: false, error: "无会话" },
    ),
  );
  registerUiHandler(
    "aichat:compact",
    uiHandler(async ({ convId } = {}, windowId) => {
      const s = sessionIn(windowId, convId);
      if (!s) return { ok: false, error: "找不到当前窗口的对话会话" };
      return s.compact();
    }),
  );
  ipcMain.handle("aichat:state", (e) =>
    assertTrustedSender(e).ok ? convSetFor(windows.idForSender(e.sender))?.state() || null : null,
  );

  return {
    config,
    sessionFor,
    convSetFor,
    sessionCount: () => convSets.size,
    disposeWindow: (windowId) => {
      const set = convSets.get(Number(windowId));
      set?.dispose();
      convSets.delete(Number(windowId));
    },
    /** 驾驶模式被开启时关掉活动窗口所有对话的工作模式（共用动作层，不能并发） */
    disableActiveWork: () => {
      const set = convSets.get(Number(windows.idForSender(null)));
      if (!set) return;
      for (const c of set.brief()) {
        if (c.workEnabled) set.get(c.id)?.session?.setWorkEnabled(false);
      }
    },
  };
}
