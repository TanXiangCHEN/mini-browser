/**
 * 内置 AI 对话 · 会话与工具执行循环
 *
 * 两种模式（与 Tabbit 的 Chat / Agent 分层一致）：
 *   对话模式（默认）：纯聊天；勾选「引用当前页」时把活动页的标题/URL/正文节选
 *                     一起发给模型，实现「就这个网页问我」。
 *   工作模式（人在面板里显式开启）：请求带上工具表，模型返回 tool_calls 后
 *                     经 AI 驾驶的动作层（agentActions.run）真正操作浏览器，
 *                     结果回灌给模型继续，直到模型给出最终回答或达到轮次上限。
 *
 * 安全边界：
 *   - 工作模式默认关闭、只能 UI 开启（继承「模式只能人开」的驾驶模式原则）；
 *   - 工具白名单收窄到浏览器常规交互；不暴露 eval / desktop.* / 截图；
 *   - 页面正文只在用户勾选「引用当前页」时读取；
 *   - 每个工具动作都会以人话事件推给 UI，过程透明、可随时停止。
 *
 * 本模块不碰 Electron（activeWc / runAction 都是注入的依赖），便于纯 Node 自检。
 */
import { chatCompletion } from "./client.mjs";
import { readPageContext } from "../agent/context.mjs";

const MAX_HISTORY = 24; // 不含 system；超出从最早的用户轮开始裁（压缩失败时的兜底）
const MAX_TOOL_ROUNDS = 6; // 一轮用户消息最多 6 轮「工具调用→回灌」
const TOOL_TIMEOUT_MS = 30_000; // 与驾驶模式动作超时一致
/** 引用当前页时的正文上限，也是政策/商店元数据对齐的唯一真相源 */
export const PAGE_TEXT_LIMIT = 6000;
const TOOL_RESULT_LIMIT = 4000; // 回灌给模型的工具结果上限

/** 上下文压缩：历史超过该条数时（自动）把较早的轮次交给模型压成一段摘要 */
export const COMPACT_THRESHOLD = 16;
/** 压缩保留最近 N 条原文；更早的轮次压进摘要 */
const COMPACT_KEEP = 8;
/** 摘要长度上限，防止压缩反而把上下文撑大 */
const COMPACT_SUMMARY_LIMIT = 1800;
const COMPACT_SYSTEM =
  "把下面的历史对话压成一段简体中文摘要，保留：用户想做什么、已确认的事实/数据、" +
  "已完成的操作与结论、仍未解决的问题。去掉寒暄和重复。只输出摘要正文，不要标题、不要解释。";

/** 工具表（OpenAI tools schema）——名字与描述直接决定模型会不会用对 */
export const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "navigate",
      description:
        "打开网址或搜索关键词。newTab=true 时新开一个标签页（适合同时对照多个网页），默认在当前标签页打开",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "完整网址或搜索词" },
          newTab: { type: "boolean", description: "是否新开标签页，默认 false" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "observe",
      description:
        "查看当前页面上有哪些可点击/可输入的元素（返回带编号的紧凑清单，点击前先调用它拿编号）",
      parameters: {
        type: "object",
        properties: { limit: { type: "number", description: "最多列几项，默认 60" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click",
      description:
        "点击页面元素。优先用 observe 返回的编号 ref；也可用可见文字 text 或 CSS 选择器 selector",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "number", description: "observe 清单里的元素编号" },
          text: { type: "string", description: "元素上的可见文字" },
          selector: { type: "string", description: "CSS 选择器（兜底）" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "type_text",
      description:
        "在输入框里输入文字。目标同 click（ref/text/selector 三选一），value 是要输入的内容",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "number" },
          text: { type: "string" },
          selector: { type: "string" },
          value: { type: "string", description: "要输入的文字" },
        },
        required: ["value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "press",
      description: "按一个键，如 Enter / Tab / Escape",
      parameters: {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "scroll",
      description: "滚动页面（懒加载列表要先滚动再 observe）",
      parameters: {
        type: "object",
        properties: {
          direction: { type: "string", enum: ["up", "down"] },
          amount: { type: "number", description: "像素，默认 600" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_page",
      description: "读取当前页面正文文字（用于总结、提取信息）",
      parameters: {
        type: "object",
        properties: { limit: { type: "number", description: "最多读多少字，默认 3000" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wait",
      description: "等待页面加载稳定，单位毫秒，最多 10000",
      parameters: {
        type: "object",
        properties: { ms: { type: "number" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "go_back",
      description: "后退到上一个页面",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "go_forward",
      description: "前进到下一个页面",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "reload",
      description: "刷新当前页面",
      parameters: { type: "object", properties: {} },
    },
  },
];

/** 工具名 → 驾驶层动作名 + 参数整形 */
const TOOL_TO_ACTION = {
  navigate: (a) => ["goto", { url: a.url, newTab: !!a.newTab }],
  observe: (a) => ["observe", { limit: a.limit }],
  click: (a) => ["click", pickTarget(a)],
  type_text: (a) => ["type", { ...pickTarget(a), value: a.value }],
  press: (a) => ["press", { key: a.key }],
  scroll: (a) => ["scroll", { direction: a.direction, amount: a.amount }],
  read_page: (a) => ["read", { limit: Math.min(Number(a.limit) || 3000, 6000) }],
  wait: (a) => ["wait", { ms: a.ms }],
  go_back: () => ["back", {}],
  go_forward: () => ["forward", {}],
  reload: () => ["reload", {}],
};

function pickTarget(a) {
  if (a.ref !== undefined && a.ref !== null && a.ref !== "") return { ref: Number(a.ref) };
  if (a.text) return { text: String(a.text) };
  if (a.selector) return { selector: String(a.selector) };
  return {};
}

/** 工具结果 → 回灌给模型的紧凑 JSON（省 token，也是驾驶模式的精简口径） */
function compactToolResult(result) {
  let out = result;
  // read 的正文是大头，单独收口
  if (result && typeof result === "object" && typeof result.text === "string") {
    out = { ...result, text: result.text.slice(0, TOOL_RESULT_LIMIT) };
  }
  let s;
  try {
    s = JSON.stringify(out);
  } catch {
    s = String(out);
  }
  return s.length > TOOL_RESULT_LIMIT ? s.slice(0, TOOL_RESULT_LIMIT) + "…" : s;
}

function clipText(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/**
 * 上下文压缩：把较早的对话轮次交给模型压成一段摘要，替换这些消息。
 * 纯函数（chatFn 注入），便于自检注入假模型；失败时抛错由调用方回退到裁剪。
 * @returns {Promise<{ ok, before, after, messages }>}
 */
export async function compactMessages(messages, chatFn, cfg) {
  if (!Array.isArray(messages) || messages.length <= COMPACT_KEEP) {
    return {
      ok: false,
      reason: "too-short",
      before: messages?.length || 0,
      after: messages?.length || 0,
      messages,
    };
  }
  const cut = messages.length - COMPACT_KEEP;
  const older = messages.slice(0, cut);
  // 只把文本类内容送进摘要：tool_calls / tool 结果压成占位，避免摘要请求塞进整段页面正文
  const digest = older
    .map((m) => {
      const role = m.role === "assistant" ? "助手" : m.role === "tool" ? "工具" : "用户";
      let content = m.content;
      if (Array.isArray(content))
        content = content.map((x) => (typeof x === "object" ? x.text || "" : x)).join(" ");
      content = String(content ?? "");
      if (m.tool_calls)
        content +=
          "（调用了工具：" + m.tool_calls.map((t) => t.function?.name || "?").join("、") + "）";
      return role + "：" + clipText(content, 600);
    })
    .join("\n");
  const r = await chatFn({
    endpoint: cfg.endpoint,
    apiKey: cfg.apiKey || "",
    model: cfg.model,
    messages: [
      { role: "system", content: COMPACT_SYSTEM },
      { role: "user", content: digest },
    ],
    temperature: 0.1,
  });
  const summary = clipText(String(r?.text || "").trim(), COMPACT_SUMMARY_LIMIT);
  if (!summary) throw new Error("压缩结果为空");
  // 摘要作为一条 user 消息放开头，保留最近 COMPACT_KEEP 条原文（含 tool 配对，不破坏 OpenAI 格式）
  return {
    ok: true,
    before: messages.length,
    after: COMPACT_KEEP + 1,
    messages: [{ role: "user", content: "【此前对话摘要】" + summary }, ...messages.slice(cut)],
  };
}

const CHAT_SYSTEM =
  "你是「迷你浏览器」内置的 AI 助手，住在浏览器侧边栏里。" +
  "用户经常就正在浏览的网页提问：引用页面内容时，回答要基于给出的页面材料，" +
  "不确定的地方明说，不要编造页面上没有的内容。" +
  "回答用简体中文（除非用户用别的语言），直接给结论，适度分点，不要写空话。";

const WORK_SUFFIX =
  "\n\n当前是「工作模式」：你可以调用工具操作浏览器（打开网页、看页面元素、点击、输入、滚动、读正文等）。" +
  "工作方法：先 navigate 打开目标页 → observe 看有哪些可点元素 → 用编号 click / type_text 操作 → " +
  "需要内容时 read_page。一次只调必要的工具；失败时读返回的 err 与 hint 决定下一步，不要重复同一个失败动作。" +
  "涉及登录、支付、提交表单的最终确认时停下来用文字告知用户，不要替用户做不可逆操作。" +
  "任务完成后用一段中文总结你做了什么、结果是什么。";

export function createAiChatSession(deps = {}) {
  const emit = typeof deps.onEvent === "function" ? deps.onEvent : () => {};
  const log = typeof deps.onLog === "function" ? deps.onLog : () => {};

  let messages = []; // OpenAI 消息数组（不含 system）
  let running = false;
  let workEnabled = false; // 工作模式：默认关，只能 UI 开启
  let abortCtrl = null;
  const linkedTabs = new Map(); // tabId -> { title, url }：本轮对话读过/操作过的网页

  /** 把当前活动标签登记为「参与本对话」，推给 UI 画特效。tabId 由注入的 deps.tabId 提供 */
  function linkCurrentTab(reason) {
    let tabId = null;
    try {
      tabId = deps.tabId?.();
    } catch {
      tabId = null;
    }
    if (!tabId) return null;
    const wc = deps.activeWc?.();
    let title = "";
    let url = "";
    try {
      title = String(wc?.getTitle?.() || "");
      url = String(wc?.getURL?.() || "");
    } catch {
      /* 页面可能已销毁 */
    }
    const prev = linkedTabs.get(String(tabId));
    const entry = {
      tabId: String(tabId),
      title: title || prev?.title || "",
      url: url || prev?.url || "",
      reason: reason || prev?.reason || "read",
    };
    linkedTabs.set(entry.tabId, entry);
    emit({ type: "tab-link", ...entry });
    return entry;
  }

  /** 读当前活动页上下文（只在用户勾选「引用当前页」时调用） */
  async function readActivePage() {
    const ctx = await readPageContext(deps.activeWc?.(), { textLimit: PAGE_TEXT_LIMIT });
    if (!ctx.ok) return null;
    linkCurrentTab("read");
    return { title: ctx.title, url: clipText(ctx.url, 300), text: ctx.text };
  }

  function trimHistory() {
    if (messages.length <= MAX_HISTORY) return;
    // 从头部裁，保证裁完不以 tool 消息开头（OpenAI 要求 tool 必须跟在 tool_calls 后）
    let cut = messages.length - MAX_HISTORY;
    while (cut < messages.length && messages[cut]?.role === "tool") cut++;
    messages = messages.slice(cut);
  }

  async function runTool(call) {
    const mapper = TOOL_TO_ACTION[call.name];
    if (!mapper) throw new Error("不认识的工具：" + call.name);
    const [action, params] = mapper(call.args || {});
    const p = Promise.resolve(deps.runAction(action, params, {}));
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("操作超时（30 秒）")), TOOL_TIMEOUT_MS),
    );
    return await Promise.race([p, timeout]);
  }

  /** 工具执行结果 → 人话事件（聊天流里插一条「动作气泡」） */
  function actionTitle(name, args) {
    const a = args || {};
    switch (name) {
      case "navigate":
        return (a.newTab ? "新标签打开「" : "打开「") + clipText(a.url, 40) + "」";
      case "observe":
        return "查看页面可点元素";
      case "click":
        return (
          "点击" +
          (a.ref != null ? "第 " + a.ref + " 项" : "「" + clipText(a.text || a.selector, 20) + "」")
        );
      case "type_text":
        return "输入「" + clipText(a.value, 20) + "」";
      case "press":
        return "按下 " + (a.key || "Enter");
      case "scroll":
        return (a.direction === "up" ? "向上" : "向下") + "滚动页面";
      case "read_page":
        return "读取页面正文";
      case "wait":
        return "等待页面稳定";
      case "go_back":
        return "后退";
      case "go_forward":
        return "前进";
      case "reload":
        return "刷新页面";
      default:
        return name;
    }
  }

  /**
   * 发送一条用户消息并跑完整个回合（含可能的工具循环）。
   * opts: { text, withPage }
   * 事件流：delta / action / done / error
   */
  async function send(opts = {}) {
    const text = String(opts.text || "").trim();
    if (!text) return { ok: false, error: "消息为空" };
    if (running) return { ok: false, error: "上一条还在处理中，可先点「停止」" };
    const cfg = deps.config?.();
    if (!cfg?.endpoint || !cfg?.model) return { ok: false, error: "先在上方配置 API 地址与模型" };

    running = true;
    abortCtrl = new AbortController();
    const signal = abortCtrl.signal;

    try {
      // 0) 自动上下文压缩：历史过长时先压成摘要；失败/被中断则回退到裁剪，绝不影响本轮对话
      if (messages.length >= COMPACT_THRESHOLD) {
        try {
          const r = await compactMessages(messages, chatCompletion, cfg);
          if (r.ok && !signal.aborted) {
            messages = r.messages;
            log(`上下文已自动压缩：${r.before} → ${r.after} 条`);
            emit({ type: "compact", before: r.before, after: r.after, auto: true });
          }
        } catch (e) {
          log("自动压缩失败，改用裁剪兜底：" + (e?.message || e));
        }
      }

      // 1) 组装用户消息（可选引用当前页）
      let pageNote = "";
      if (opts.withPage) {
        const page = await readActivePage();
        if (page) {
          pageNote = page.title || page.url;
          userContentPush(
            text +
              "\n\n（用户正在浏览的网页：「" +
              page.title +
              "」 " +
              page.url +
              (page.text ? "\n正文节选：\n" + page.text : "\n（页面正文读取为空）") +
              "）",
          );
        } else {
          userContentPush(text + "\n\n（用户想引用当前网页，但当前没有打开的网页）");
        }
      } else {
        userContentPush(text);
      }
      trimHistory();

      emit({ type: "user", text, page: pageNote || undefined });

      // 2) 对话 + 工具循环
      let finalText = "";
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (signal.aborted) break;
        const useTools = workEnabled && typeof deps.runAction === "function";
        const system = CHAT_SYSTEM + (useTools ? WORK_SUFFIX : "");
        let r;
        try {
          r = await chatCompletion(
            {
              endpoint: cfg.endpoint,
              apiKey: cfg.apiKey || "",
              model: cfg.model,
              messages: [{ role: "system", content: system }, ...messages],
              tools: useTools ? TOOL_DEFS : undefined,
            },
            {
              onDelta: (d) => emit({ type: "delta", text: d }),
              onRetry: (info) => emit({ type: "retry", ...info }),
            },
          );
        } catch (e) {
          // 工具不被端点支持时降级为纯对话，而不是整轮失败
          if (useTools && /400|工具|tool/i.test(String(e?.message || ""))) {
            log("端点疑似不支持工具调用，降级为纯对话：" + (e?.message || e));
            workEnabled = false;
            // 同步 UI 开关：否则面板仍显示「工作模式」，用户要再点两次才能重新开启
            emit({ type: "work", workEnabled: false });
            emit({ type: "notice", text: "当前端点不支持工具调用，已退回纯对话模式" });
            continue;
          }
          throw e;
        }

        finalText = r.text || finalText;

        if (!r.toolCalls.length) {
          messages.push({ role: "assistant", content: r.text || "" });
          trimHistory();
          break;
        }

        // 3) 执行工具调用（保持 OpenAI 历史格式：assistant.tool_calls → tool 消息）
        messages.push({
          role: "assistant",
          content: r.text || null,
          tool_calls: r.toolCalls.map((t) => ({
            id: t.id,
            type: "function",
            function: { name: t.name, arguments: t.argsText },
          })),
        });

        for (const call of r.toolCalls) {
          if (signal.aborted) break;
          const title = actionTitle(call.name, call.args);
          emit({ type: "action", phase: "run", title });
          let payload;
          try {
            const result = await runTool(call);
            payload = compactToolResult(result);
            // 工具返回的 tabId 更准确（navigate 新开页时 activeWc 可能还没切过去）
            const toolTabId = result && typeof result === "object" ? result.tabId : null;
            if (toolTabId) {
              const entry = {
                tabId: String(toolTabId),
                title: String(result.title || ""),
                url: String(result.url || ""),
                reason: "action",
              };
              linkedTabs.set(entry.tabId, entry);
              emit({ type: "tab-link", ...entry });
            } else {
              linkCurrentTab("action");
            }
            emit({ type: "action", phase: "ok", title });
          } catch (e) {
            const msg = String(e?.message || e);
            payload = JSON.stringify({
              ok: false,
              err: e?.code || "FAILED",
              msg: clipText(msg, 200),
              hint: e?.hint || undefined,
            });
            emit({ type: "action", phase: "fail", title, detail: clipText(msg, 80) });
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: payload });
        }
        trimHistory();

        if (round === MAX_TOOL_ROUNDS) {
          emit({ type: "notice", text: "已达到单次任务的操作轮次上限（6 轮）" });
        }
      }

      emit({ type: "done", text: finalText });
      return { ok: true, text: finalText };
    } catch (e) {
      const msg = signal.aborted ? "已停止" : String(e?.message || e);
      emit({ type: "error", text: msg });
      return { ok: false, error: msg };
    } finally {
      running = false;
      abortCtrl = null;
    }
  }

  function userContentPush(content) {
    messages.push({ role: "user", content });
  }

  function stop() {
    if (abortCtrl) abortCtrl.abort();
  }

  function clear() {
    if (running) stop();
    messages = [];
    if (linkedTabs.size) {
      linkedTabs.clear();
      emit({ type: "tab-unlink-all" });
    }
  }

  /** 手动压缩上下文：running 中拒绝；压缩失败保留原样并回报错误 */
  async function compact() {
    if (running) return { ok: false, error: "对话进行中，等结束后再压缩" };
    const cfg = deps.config?.();
    if (!cfg?.endpoint || !cfg?.model) return { ok: false, error: "先在上方配置 API 地址与模型" };
    if (messages.length <= COMPACT_KEEP)
      return { ok: false, error: `对话才 ${messages.length} 条，无需压缩` };
    try {
      const r = await compactMessages(messages, chatCompletion, cfg);
      if (!r.ok) return { ok: false, error: "对话太短，无需压缩" };
      messages = r.messages;
      emit({ type: "compact", before: r.before, after: r.after, auto: false });
      return { ok: true, before: r.before, after: r.after };
    } catch (e) {
      return { ok: false, error: "压缩失败：" + String(e?.message || e) };
    }
  }

  function setWorkEnabled(on) {
    // 硬互斥：驾驶模式已开时不允许聊天再驱动同一动作层（两边会并发操作页面）。
    if (on) {
      let driving = false;
      try {
        driving = !!deps.agentEnabled?.();
      } catch {
        driving = false;
      }
      if (driving) {
        const error = "先关闭 AI 驾驶模式，再开启聊天工作模式";
        emit({ type: "notice", text: error });
        return { ok: false, error, workEnabled: false };
      }
    }
    workEnabled = !!on;
    // 事件同时承担「反向保护」：驾驶模式打开时主进程调用 setWorkEnabled(false)，
    // 侧栏开关靠这条事件回位（对话模式本身不受影响）。
    emit({ type: "work", workEnabled });
    return { ok: true, workEnabled };
  }

  function state() {
    return {
      running,
      workEnabled,
      messageCount: messages.length,
      toolsAvailable: typeof deps.runAction === "function",
      linkedTabs: [...linkedTabs.values()],
    };
  }

  function linkedTabList() {
    return [...linkedTabs.values()];
  }

  return { send, stop, clear, compact, setWorkEnabled, state, readActivePage, linkedTabList };
}
