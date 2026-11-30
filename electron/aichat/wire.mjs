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
import { createProbe } from "../cli/probe.mjs";
import { createRegistry } from "../cli/registry.mjs";
import { createSources } from "../cli/sources.mjs";
import { createPlugins } from "../cli/plugins.mjs";
import { createMcpServers } from "../cli/mcp-servers.mjs";
import { createMcpClient } from "../cli/mcp-client.mjs";
import { createCliGate } from "../cli/gate.mjs";
import { createSecurity, gateAuditSink } from "../cli/security.mjs";
import { createLocalRunner } from "../cli/runner.mjs";
import { createCliExecutor } from "../cli/executor.mjs";
import { installCliHub } from "../cli/hub.mjs";
export { cliConnectText } from "../cli/connect-text.mjs";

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
  let localFiles = null;
  if (dialog && getWin)
    localFiles = registerLocalFiles({
      registerUiHandler,
      dialog,
      getWin,
      userDataDir,
      log,
    });

  // ---- CLI-Anything P2：本机软件清单 + 写操作确认闸（设备级单例）----
  // 清单惰性探测已安装软件；执行器通过 @ 白名单解析路径；闸把 mutating 命令转 pending。
  const cliRegistry = createRegistry({ probe: createProbe(), log });
  const cliRunner = createLocalRunner({
    resolveRef: (token) => localFiles?.resolveRef(token) || null,
    log,
  });
  // P2：插件只读 userData/plugins/*/manifest.json，target 限于 runner 固定模板。
  const cliPlugins = createPlugins({
    dir: join(userDataDir(), "plugins"),
    allowedTargets: cliRunner.templates,
    log,
  });
  void cliPlugins.refresh();
  // P3：MCP 连接只读 userData/mcp-servers.json，不自动连接；外部工具进同一确认闸。
  const cliMcpServers = createMcpServers({
    file: join(userDataDir(), "mcp-servers.json"),
    log,
  });
  const cliMcpClient = createMcpClient({ servers: cliMcpServers, log });
  // P5：安全总闸（回滚开关 + 本机审计落盘）。回滚时外部来源不可见、不可执行；
  // 审计只写 userData 本地文件，绝不外发。
  const cliSecurity = createSecurity({
    file: join(userDataDir(), "cli-security.json"),
    auditFile: join(userDataDir(), "cli-audit.jsonl"),
    log,
  });
  const cliSources = createSources({
    registry: cliRegistry,
    plugins: cliPlugins,
    mcp: cliMcpClient,
    security: cliSecurity,
  });
  const cliGate = createCliGate({
    run: async (task) => {
      // P3：外部 MCP 调用与本机 runner 分流；两者都只由 gate 触发，外部无法直连。
      if (task?.mcp) return cliMcpClient.call(task.mcp.server, task.mcp.tool, task.mcp.args || {});
      return cliRunner.run(task);
    },
    log,
    auditSink: gateAuditSink(cliSecurity),
    isAllowed: (kind) => cliSecurity.isAllowed(kind),
    onEvent: (ev) => {
      // 设备级事件：广播给每个窗口的 AI 面板；渲染层按 cli-confirm 类型更新确认卡片
      for (const id of windows.allIds?.() || [])
        windows.send(id, "omnibox:aichat-event", { ...ev, windowId: id });
    },
  });
  // 首次进入时后台探测一次（不阻塞启动）；后续按 registry TTL 刷新
  void cliRegistry.refresh();

  // ---- CLI-Anything P4：安装设备级执行器到进程枢纽 ----
  // 外部 AI（HTTP / MCP / CLI）经 hub 调用同一份 executor；gate 与 registry
  // 就是上面内置对话共用的实例，所以写操作仍进同一个 pending、仍只由 UI 确认。
  // installCliHub 只暴露 call，confirm/halt/resume 不在外部可见的面上。
  // runAction 缺省（如多窗口自检只验证 IPC 隔离）时不装 hub：内置对话不受影响，
  // 外部 cliCall 会得到 CLI_NOT_READY，而不是构造期抛错。
  const cliExecutor =
    typeof runAction === "function"
      ? createCliExecutor({
          runAction,
          gate: cliGate,
          registry: cliRegistry,
          sources: cliSources,
          security: cliSecurity,
        })
      : null;
  const hub = cliExecutor
    ? installCliHub({ call: (tool, args) => cliExecutor.call(tool, args) })
    : null;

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
          cliGate,
          cliRegistry,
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
        // CLI-Anything 按需调用开关；默认 true，false 回退旧 11 工具表
        cliAnything: patch.cliAnything,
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

  // ---- CLI 确认闸 IPC：只读查询走 uiHandler，写确认/急停也走可信来源校验 ----
  registerUiHandler(
    "cli:state",
    uiHandler(async () => cliGate.state()),
  );
  registerUiHandler(
    "cli:apps",
    uiHandler(async () => {
      await cliRegistry.refresh();
      const snap = cliRegistry.snapshot();
      return { ...snap, plugins: cliPlugins.snapshot(), mcp: cliMcpClient.snapshot() };
    }),
  );
  registerUiHandler(
    "cli:plugins",
    uiHandler(async () => {
      void cliPlugins.refresh();
      return cliPlugins.snapshot();
    }),
  );
  registerUiHandler(
    "cli:plugin-toggle",
    uiHandler(async ({ id, enabled } = {}) => cliPlugins.setEnabled(id, enabled === true)),
  );
  // P3：MCP 连接只接受用户显式操作。添加后不自动连接，须再点「连接」。
  registerUiHandler(
    "cli:mcp-list",
    uiHandler(async () => ({ ...cliMcpServers.snapshot(), sessions: cliMcpClient.snapshot() })),
  );
  registerUiHandler(
    "cli:mcp-add",
    uiHandler(async (raw = {}) => cliMcpServers.add(raw)),
  );
  registerUiHandler(
    "cli:mcp-remove",
    uiHandler(async ({ id } = {}) => {
      if (cliMcpClient.isConnected(id)) cliMcpClient.disconnect(id);
      return cliMcpServers.remove(id);
    }),
  );
  registerUiHandler(
    "cli:mcp-toggle",
    uiHandler(async ({ id, enabled } = {}) => {
      const r = cliMcpServers.setEnabled(id, enabled === true);
      if (r.ok && !enabled) cliMcpClient.disconnect(id);
      return r;
    }),
  );
  registerUiHandler(
    "cli:mcp-connect",
    uiHandler(async ({ id } = {}) => cliMcpClient.connect(id)),
  );
  registerUiHandler(
    "cli:mcp-disconnect",
    uiHandler(async ({ id } = {}) => cliMcpClient.disconnect(id)),
  );
  registerUiHandler(
    "cli:confirm",
    uiHandler(async ({ id, approve } = {}) => ({
      ok: true,
      gate: await cliGate.confirm({ id, approve }),
    })),
  );
  registerUiHandler(
    "cli:reject",
    uiHandler(async ({ id, reason } = {}) => ({ ok: true, gate: cliGate.reject({ id, reason }) })),
  );
  registerUiHandler(
    "cli:halt",
    uiHandler(async ({ reason } = {}) => cliGate.halt(reason)),
  );
  registerUiHandler(
    "cli:resume",
    uiHandler(async () => cliGate.resume()),
  );

  // ---- P5 安全加固：回滚总闸与本机审计复核（全部可信来源校验）----
  registerUiHandler(
    "cli:security-state",
    uiHandler(async () => cliSecurity.state()),
  );
  registerUiHandler(
    "cli:security-flag",
    uiHandler(async ({ kind, enabled } = {}) => cliSecurity.setFlag(kind, enabled)),
  );
  registerUiHandler(
    "cli:audit",
    uiHandler(async ({ limit } = {}) => cliSecurity.auditList(limit)),
  );
  registerUiHandler(
    "cli:audit-clear",
    uiHandler(async () => cliSecurity.auditClear()),
  );
  registerUiHandler(
    "cli:rollback",
    uiHandler(async () => {
      const r = cliSecurity.rollback();
      // 回滚即断：关掉外部来源的同时断开所有 MCP 会话，避免残留连接继续驻留。
      if (r.ok) cliMcpClient.close();
      return r;
    }),
  );
  registerUiHandler(
    "cli:restore",
    uiHandler(async () => cliSecurity.restore()),
  );

  return {
    config,
    sessionFor,
    convSetFor,
    cliGate,
    cliRegistry,
    cliPlugins,
    cliMcpServers,
    cliMcpClient,
    cliSecurity,
    cliSources,
    cliExecutor,
    cliHub: hub,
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
