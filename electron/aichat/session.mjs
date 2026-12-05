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
import { chatCompletion, chatCompletionWithFailover } from "./client.mjs";
import { readPageContext } from "../agent/context.mjs";
import { CLI_TOOL_DEFS, CLI_TOOL_NAMES, compactCatalog } from "../cli/catalog.mjs";
import { createCliExecutor } from "../cli/executor.mjs";

export { CLI_TOOL_DEFS };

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

/**
 * 工具表（OpenAI tools schema）——名字与描述直接决定模型会不会用对。
 *
 * token 优化：这份 schema 在【每一轮工具循环】都会随请求重发，6 轮 = 6 份。
 * 所以描述一律压到「够模型选对」的最短口径，细节交给 WORK_SUFFIX 的流程说明；
 * 工具名与参数结构保持不变（自检契约依赖），只精简自然语言描述。
 */
export const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "navigate",
      description: "打开网址或搜索词；newTab=true 时新标签打开",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "网址或搜索词" },
          newTab: { type: "boolean", description: "新标签，默认 false" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "observe",
      description: "列出页面可点/可输入元素（带编号）；点击前先调用拿编号",
      parameters: {
        type: "object",
        properties: { limit: { type: "number", description: "最多几项，默认 60" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click",
      description: "点击元素；优先用 observe 编号 ref，也可 text / selector",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "number", description: "元素编号" },
          text: { type: "string", description: "可见文字" },
          selector: { type: "string", description: "CSS 选择器" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "type_text",
      description: "在输入框输入文字；目标 ref / text / selector 三选一",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "number" },
          text: { type: "string" },
          selector: { type: "string" },
          value: { type: "string", description: "输入内容" },
        },
        required: ["value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "press",
      description: "按键（Enter / Tab / Escape）",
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
      description: "滚动页面；懒加载列表先滚动再 observe",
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
      description: "读取当前页正文（总结、提取信息）",
      parameters: {
        type: "object",
        properties: { limit: { type: "number", description: "最多字数，默认 3000" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wait",
      description: "等待加载稳定，毫秒，上限 10000",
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
      description: "后退",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "go_forward",
      description: "前进",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "reload",
      description: "刷新当前页",
      parameters: { type: "object", properties: {} },
    },
  },
];

/**
 * S1 记忆工具：只读本机长期记忆，两种工作模式（旧 11 工具表 / CLI 按需命令）都挂载。
 * 不写记忆——写仍只走 UI 的独立 IPC 与压缩前静默沉淀，模型不能自行改写长期记忆。
 */
export const MEMORY_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "memory_search",
      description: "按相关度检索本机长期记忆；只读，返回 id 与摘要",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "检索词" },
          limit: { type: "number", description: "最多几条，默认 8，上限 20" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory_get",
      description: "按 id 读取一条本机长期记忆原文；只读",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "来自 memory_search 的 id" } },
        required: ["id"],
      },
    },
  },
];

/**
 * S3b 工具：联网检索（只读）与补丁预览（只生成预览，写入必须经确认闸）。
 * apply_patch 的 schema 里没有 approve 参数——模型在结构上无法自确认。
 */
export const S3_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "白名单搜索引擎联网检索；只读，返回标题/链接/摘要",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "检索词，不要包含令牌或证件号" },
          engine: { type: "string", enum: ["bing", "baidu", "duckduckgo"], description: "默认 bing" },
          limit: { type: "number", description: "最多几条，默认 5，上限 8" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_patch",
      description:
        "提交单文件 unified diff 预览；只生成预览并进入人工确认闸，模型不能自行写入",
      parameters: {
        type: "object",
        properties: {
          patch: { type: "string", description: "--- a/文件 +++ b/文件 后接 @@ hunk" },
        },
        required: ["patch"],
      },
    },
  },
];

export const S3_TOOL_NAMES = new Set(["web_search", "apply_patch"]);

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

/**
 * 工具结果 → 回灌给模型的紧凑 JSON（省 token，也是驾驶模式的精简口径）。
 *
 * 关键：不同工具的结果价值密度差很多——
 *   - read_page 的正文是最大头，且结论常在末尾，所以保留「头 + 尾」而不是只截头；
 *   - observe 的清单是编号表，尾部可能才是目标元素，同样头尾保留；
 *   - click / type / navigate 只需知道成功与否 + 点到了什么，字段白名单即可。
 * 一律用「先结构化挑字段、再限量」，不靠 JSON 字符串硬切（硬切会切出半截 JSON，
 * 模型读不懂还会重试，反而更费 token）。
 */
const TOOL_FIELDS = {
  navigate: ["ok", "url", "tabId", "title"],
  click: ["ok", "ref", "tag", "name", "sensitive"],
  type_text: ["ok", "name", "length", "value", "sensitive"],
  press: ["ok"],
  scroll: ["ok", "direction", "amount"],
  wait: ["ok", "found", "selector", "waited"],
  go_back: ["ok"],
  go_forward: ["ok"],
  reload: ["ok"],
};

/** 长文本头尾保留：前半 + 省略标记 + 后半（结论常在末尾） */
function headTail(s, limit) {
  const text = String(s ?? "");
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.6);
  const tail = limit - head;
  return text.slice(0, head) + `\n…（中间省略 ${text.length - limit} 字）…\n` + text.slice(-tail);
}

export function compactToolResult(result, name) {
  let out = result;
  if (
    (name === "memory_search" || name === "memory_get") &&
    result &&
    typeof result === "object"
  ) {
    // 记忆字段白名单：只回灌 id/kind/source/正文摘要/得分，不把整库元数据或错误栈塞回去
    const picked = {};
    for (const k of ["ok", "code", "error", "total"]) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    if (Array.isArray(result.items)) {
      picked.items = result.items.slice(0, 12).map((r) => ({
        id: String(r?.id || ""),
        kind: String(r?.kind || ""),
        source: String(r?.source || ""),
        score: Number(r?.score) || 0,
        text: clipText(r?.text, 160),
      }));
    }
    if (result.item && typeof result.item === "object") {
      const r = result.item;
      picked.item = {
        id: String(r.id || ""),
        kind: String(r.kind || ""),
        source: String(r.source || ""),
        text: clipText(r.text, 240),
      };
    }
    out = picked;
  } else if (S3_TOOL_NAMES.has(name) && result && typeof result === "object") {
    // S3 字段白名单：搜索只回标题/链接/摘要，补丁只回预览行；不回 HTML、原文或内部路径。
    const picked = {};
    for (const k of [
      "ok",
      "code",
      "error",
      "query",
      "engine",
      "total",
      "id",
      "pending",
      "note",
    ]) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    if (Array.isArray(result.items)) {
      picked.items = result.items.slice(0, 8).map((r) => ({
        title: clipText(r?.title, 160),
        url: clipText(r?.url, 240),
        snippet: clipText(r?.snippet, 200),
      }));
    }
    if (result.preview && typeof result.preview === "object") {
      const p = result.preview;
      picked.preview = {
        file: clipText(p.file, 200),
        removed: (Array.isArray(p.removed) ? p.removed : [])
          .slice(0, 8)
          .map((x) => clipText(x, 200)),
        added: (Array.isArray(p.added) ? p.added : []).slice(0, 8).map((x) => clipText(x, 200)),
        beforeChars: Number(p.beforeChars) || 0,
        afterChars: Number(p.afterChars) || 0,
      };
    }
    out = picked;
  } else if (CLI_TOOL_NAMES.has(name) && result && typeof result === "object") {
    // CLI 结果已在执行器里封顶；这里只做字段白名单，防止 meta 之类冗余字段重发
    const fields = [
      "ok",
      "app",
      "cmd",
      "action",
      "text",
      "truncated",
      "moreId",
      "results",
      "topic",
      "rules",
      "sigs",
      "examples",
      "code",
      "hint",
      "msg",
      "id",
      "offset",
      "limit",
      "hasMore",
    ];
    const picked = {};
    for (const k of fields) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    // P3：结构化裁剪，绝不把 JSON 字符串硬切出半截（模型读不懂会重试，更费 token）。
    // 先压每条 step 的正文；仍超预算就去掉 text 只留 ok/code/moreId 判定字段。
    if (Array.isArray(picked.results) && JSON.stringify(picked).length > TOOL_RESULT_LIMIT) {
      picked.results = picked.results.map((r) => ({ ...r }));
      for (const r of picked.results) {
        if (typeof r.text === "string" && r.text.length > 80) r.text = clipText(r.text, 80);
      }
      if (JSON.stringify(picked).length > TOOL_RESULT_LIMIT) {
        picked.results = picked.results.map((r) => {
          const { text, moreId, ...rest } = r;
          return rest;
        });
      }
    }
    out = picked;
  } else if (result && typeof result === "object") {
    if (name === "read_page" && typeof result.text === "string") {
      out = { ...result, text: headTail(result.text, 2600) };
    } else if (name === "observe" && typeof result.text === "string") {
      out = { ...result, text: headTail(result.text, 2200) };
    } else if (TOOL_FIELDS[name]) {
      const picked = {};
      for (const k of TOOL_FIELDS[name]) {
        if (result[k] !== undefined) picked[k] = result[k];
      }
      out = picked;
    }
  }
  let s;
  try {
    s = JSON.stringify(out);
  } catch {
    s = String(out);
  }
  return s.length > TOOL_RESULT_LIMIT
    ? s.slice(0, TOOL_RESULT_LIMIT - 20) + "…（结果过长已截断）"
    : s;
}

function clipText(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/** token 用量的空壳：端点不回 usage 时保持 0，不猜数字 */
function emptyUsage() {
  return { prompt: 0, completion: 0, calls: 0 };
}

/** 动作签名：同一工具 + 同一参数视为同一动作，用于失败去重 */
function actionKey(name, args) {
  try {
    return name + ":" + JSON.stringify(args || {});
  } catch {
    return name + ":" + String(args);
  }
}

/**
 * 上下文压缩：把较早的对话轮次交给模型压成一段摘要，替换这些消息。
 * 纯函数（chatFn 注入），便于自检注入假模型；失败时抛错由调用方回退到裁剪。
 * @returns {Promise<{ ok, before, after, messages }>}
 */
export async function compactMessages(messages, chatFn, cfg, signal) {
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
    chain: cfg.chain,
    signal,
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
  "\n\n工作模式：调用工具操作浏览器。流程 navigate → observe 取编号 → click / type_text → read_page。" +
  "核对长期记忆用 memory_search / memory_get（只读）；如与新事实冲突，以用户当前说明为准。" +
  "联网查资料用 web_search（只读）；改本机文件用 apply_patch——它只生成预览并进确认闸，不能自行确认。" +
  "每轮只调必要的工具；失败时读 err / hint 换方案，不要重复同一个失败动作。" +
  "登录 / 支付 / 提交表单等不可逆操作先停下用文字告知用户。" +
  "完成后用一段中文总结做了什么、结果是什么。";

/**
 * CLI-Anything 工作模式：只发 4 个通用工具 + 一份短目录；
 * 完整签名靠 cli_help(topic) 按需取，不随每轮重发。
 */
const CLI_WORK_SUFFIX =
  "\n\n工作模式：先 cli_help(topic) 取签名，再 cli_run(cmd) / cli_batch(steps) 执行。" +
  "核对长期记忆用 memory_search / memory_get（只读）；如与新事实冲突，以用户当前说明为准。" +
  "联网查资料用 web_search（只读）；改本机文件用 apply_patch——它只生成预览并进确认闸，不能自行确认。" +
  "只用 browser 语义命令，不截图、不猜坐标；长结果用 cli_result(id) 分页。" +
  "失败读 err/hint 换方案，不重复失败动作；登录/支付/提交等不可逆操作先停下告知用户。" +
  "完成后用一段中文总结做了什么、结果是什么。\n命令目录：" +
  JSON.stringify(compactCatalog());

/**
 * 折叠历史里的工具结果：一轮工具循环会产生 N 条 tool 消息，每条可能上千字，
 * 下一轮请求会把它们全部重发——6 轮下来同一份结果被传 5、6 次，是最大的 token 浪费。
 * 策略：只保留最近一轮的完整结果，更早的压成「工具名: 结论」短条（失败保留错误码），
 * tool_call_id 与消息顺序原样保留，不破坏 OpenAI 的 tool 配对契约。
 */
export function foldOldToolResults(messages) {
  if (!Array.isArray(messages)) return messages;
  // 找最后一条 assistant（含 tool_calls）的位置：它之后的 tool 消息属于最近一轮，保留原文
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant" && Array.isArray(messages[i].tool_calls)) {
      lastAssistant = i;
      break;
    }
  }
  if (lastAssistant < 0) return messages;
  // P3：先按 tool_call_id 建立「工具名」映射，折叠时能标出 cli_batch / cli_run，
  // 而不是笼统写「工具」；这样模型仍知道历史里做过什么类型的操作。
  const names = new Map();
  for (let i = 0; i <= lastAssistant; i++) {
    const m = messages[i];
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (tc?.id && tc?.function?.name) names.set(tc.id, tc.function.name);
      }
    }
  }
  return messages.map((m, i) => {
    if (i >= lastAssistant || m?.role !== "tool") return m;
    const raw = String(m.content ?? "");
    if (raw.length <= 160) return m;
    const name = names.get(m.tool_call_id) || "工具";
    let o = null;
    try {
      o = JSON.parse(raw);
    } catch {
      /* 非 JSON 结果：直接摘要 */
    }
    let outcome = "";
    if (o && typeof o === "object") {
      // P3：cli_batch 的 results[] 要逐条提取「命令 → 结论」，失败保留 code，
      // 不能因为顶层没有 text/msg 就把整批结果折成空串。
      if (Array.isArray(o.results)) {
        outcome = o.results
          .slice(0, 4)
          .map((r) => {
            const label = r?.cmd || r?.action || r?.app || "step";
            const verdict = r?.ok === false ? r?.code || "FAIL" : r?.pending ? "pending" : "ok";
            return label + "=" + verdict;
          })
          .join(";");
        if (o.results.length > 4) outcome += ` …+${o.results.length - 4}步`;
      } else {
        outcome =
          o.err ||
          o.error ||
          o.msg ||
          o.code ||
          o.title ||
          o.url ||
          o.name ||
          o.text?.slice?.(0, 80) ||
          "";
      }
    } else {
      outcome = raw.slice(0, 80);
    }
    return { ...m, content: `[${name}] ${clipText(outcome, 110)}（历史结果已折叠）` };
  });
}

/**
 * P3：上下文字符预算的可观测口径。只统计参与请求的正文（不含 system），
 * 测量「折叠前 / 折叠后」的会话体积，供门禁证明 6 轮工具循环不线性膨胀。
 */
export function contextChars(messages) {
  if (!Array.isArray(messages)) return 0;
  let total = 0;
  for (const m of messages) {
    total += String(m?.content ?? "").length;
    if (Array.isArray(m?.tool_calls)) {
      for (const tc of m.tool_calls) {
        total +=
          String(tc?.function?.name || "").length + String(tc?.function?.arguments || "").length;
      }
    }
  }
  return total;
}

export function createAiChatSession(deps = {}) {
  const emit = typeof deps.onEvent === "function" ? deps.onEvent : () => {};
  const log = typeof deps.onLog === "function" ? deps.onLog : () => {};

  /**
   * 阶段3 长期记忆：注入文本块由外部 store 提供（本模块不碰 SQLite / 文件系统）。
   * - 只读：会话只调 contextBlock() 取文本，写入/删除走独立 IPC；
   * - 容错：store 抛错时降级为空串，绝不影响本轮对话（与 compact 兜底同纪律）；
   * - 每次请求取一次：跨会话可见，因为 store 是设备级单例（wire 注入）。
   */
  const memoryBlock = (query) => {
    try {
      const s = typeof deps.memoryContext === "function" ? deps.memoryContext({ query }) : "";
      return s ? "\n\n" + String(s) : "";
    } catch {
      return "";
    }
  };

  /**
   * S3a 本地提示词技能：只把「本机装了什么」告诉模型，绝不挂载执行工具。
   * 与 memoryBlock 同样容错：发现模块抛错时降级为空串，不影响本轮对话。
   */
  const localSkillsBlock = () => {
    try {
      const s = typeof deps.localSkillsPrompt === "function" ? deps.localSkillsPrompt() : "";
      return s ? "\n\n" + String(s).slice(0, 2000) : "";
    } catch {
      return "";
    }
  };

  /**
   * S1 压缩前静默沉淀：只扫描用户原始输入，不扫拼接后的页面正文 / @ 引用 / 工具结果。
   * 来源固定 flush；静默 = 不推 UI 事件、不插对话气泡，结果由记忆面板审阅/更正/删除。
   * 成功写入后清空待沉淀队列，避免每次压缩重复扫同一批原话；失败只记日志不阻塞对话。
   */
  async function flushBeforeCompact(extraText) {
    if (typeof deps.memoryFlush !== "function") return;
    const texts = extraText ? [...userTexts, String(extraText)] : [...userTexts];
    try {
      const r = await deps.memoryFlush({ userTexts: texts });
      if (r?.added?.length) {
        userTexts.length = 0;
        log(`压缩前静默沉淀 ${r.added.length} 条记忆（来源 flush，不记正文）`);
      }
    } catch (e) {
      log("压缩前静默沉淀失败：" + (e?.message || e));
    }
  }

  let messages = []; // OpenAI 消息数组（不含 system）
  const userTexts = []; // 用户原始输入（不含拼接的页面正文/@ 引用），仅供压缩前静默沉淀
  let running = false;
  let workEnabled = false; // 工作模式：默认关，只能 UI 开启
  let abortCtrl = null;
  const linkedTabs = new Map(); // tabId -> { title, url }：本轮对话读过/操作过的网页
  const failures = new Map(); // 失败动作签名 -> 次数：防止模型对同一个错误反复重试烧 token
  let usage = emptyUsage(); // 本会话累计 token（端点支持 usage 时才有数据）
  let modelIndex = 0; // failover：本会话当前锁定档位（config 候选链下标，不持久化）
  const cli =
    typeof deps.runAction === "function"
      ? createCliExecutor({
          runAction: deps.runAction,
          gate: deps.cliGate || null,
          registry: deps.cliRegistry || null,
          timeoutMs: TOOL_TIMEOUT_MS,
        })
      : null;

  /**
   * 统一模型调用入口：注入了候选链就走 failover，否则完全走原来的单 endpoint 路径。
   * - 成功时记录锁定档位（会话内有效，不改持久化配置），下一轮优先从该档开始；
   * - 切换事件只带 label 与原因，不含 endpoint / key，UI 用 notice 显示一句人话。
   */
  function callModel(p, opts = {}) {
    const chain = Array.isArray(p.chain) ? p.chain : null;
    if (!chain || chain.length <= 1) return chatCompletion({ ...p, chain: undefined }, opts);
    return chatCompletionWithFailover(
      { ...p, chain, startIndex: modelIndex },
      {
        ...opts,
        onFailover: (info) => {
          if (info.type === "used") {
            modelIndex = Number(info.index) || 0;
            return;
          }
          if (info.type === "switched") {
            emit({
              type: "notice",
              text: `模型连接已切换：${info.from} → ${info.to}（${info.reason}）`,
            });
            log(`模型 failover：${info.from} → ${info.to}，原因 ${info.reason}`);
          }
          if (typeof opts.onFailover === "function") opts.onFailover(info);
        },
      },
    );
  }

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
    if (call.name === "memory_search" || call.name === "memory_get") {
      const fn =
        call.name === "memory_search" ? deps.memorySearch : deps.memoryGet;
      if (typeof fn !== "function")
        return { ok: false, code: "MEMORY_UNAVAILABLE", error: "本机长期记忆不可用" };
      const a = call.args || {};
      return await fn(
        call.name === "memory_search"
          ? { query: a.query, limit: a.limit }
          : { id: a.id },
      );
    }
    if (S3_TOOL_NAMES.has(call.name)) {
      const fn = call.name === "web_search" ? deps.webSearch : deps.applyPatchPrepare;
      if (typeof fn !== "function")
        return { ok: false, code: "TOOL_UNAVAILABLE", error: "该工具在当前环境不可用" };
      const a = call.args || {};
      return await fn(
        call.name === "web_search"
          ? { query: a.query, engine: a.engine, limit: a.limit }
          : { patch: a.patch },
      );
    }
    if (CLI_TOOL_NAMES.has(call.name)) {
      if (!cli) {
        const e = new Error("当前会话没有可用的命令执行器");
        e.code = "CLI_UNAVAILABLE";
        throw e;
      }
      return await cli.call(call.name, call.args || {});
    }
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
      case "memory_search":
        return "检索本机长期记忆 · " + clipText(a.query, 40);
      case "memory_get":
        return "读取长期记忆 · " + clipText(a.id, 24);
      case "web_search":
        return "联网检索 · " + clipText(a.query, 40);
      case "apply_patch":
        return "提交补丁预览 · " + clipText(a.file || a.patch, 40);
      case "cli_help":
        return "查看命令签名" + (a.topic ? " · " + a.topic : "");
      case "cli_run":
        return "执行 " + clipText(a.cmd, 60);
      case "cli_batch":
        return "顺序执行 " + (Array.isArray(a.steps) ? a.steps.length : 0) + " 条命令";
      case "cli_result":
        return "读取命令结果 " + clipText(a.id, 20);
      case "cli_confirm":
        return "确认本机命令 " + clipText(a.id, 20);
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
    // 每个回合单独计量：usage 事件带本回合与累计两个口径，方便 UI 显示「这一条花了多少」
    const usageStart = { ...usage };

    try {
      // 0) 自动上下文压缩：历史过长时先压成摘要；失败/被中断则回退到裁剪，绝不影响本轮对话
      if (messages.length >= COMPACT_THRESHOLD) {
        await flushBeforeCompact(text);
        try {
          const r = await compactMessages(messages, callModel, cfg, signal);
          if (r.ok && !signal.aborted) {
            messages = r.messages;
            log(`上下文已自动压缩：${r.before} → ${r.after} 条`);
            emit({ type: "compact", before: r.before, after: r.after, auto: true });
          }
        } catch (e) {
          log("自动压缩失败，改用裁剪兜底：" + (e?.message || e));
        }
      }

      // 1) 组装用户消息（可选引用当前页 + @ 引用的本机文件/文件夹）
      // refs 由 UI 在用户明确选择后读取（路径过白名单 + 字节上限），这里只组装，不再读磁盘。
      const refs = Array.isArray(opts.refs) ? opts.refs.slice(0, 8) : [];
      let refBlock = "";
      if (refs.length) {
        const lines = refs.map((r) => {
          const head =
            "【本地" + (r.kind === "folder" ? "文件夹" : "文件") + "：" + r.name + "】" + r.path;
          if (r.kind === "folder") {
            const chunk = [head];
            if (Array.isArray(r.entries) && r.entries.length)
              chunk.push("一层内容：" + r.entries.join("、"));
            if (Array.isArray(r.files) && r.files.length) {
              chunk.push("夹内文本文件（用户明确选择，共 " + r.files.length + " 个）：");
              for (const f of r.files)
                chunk.push("--- " + f.name + " ---\n" + String(f.text ?? ""));
            }
            if (r.truncated) chunk.push("（部分内容因体积 / 数量上限未引用）");
            return chunk.join("\n");
          }
          if (typeof r.text === "string")
            return head + "\n内容：\n" + r.text + (r.truncated ? "\n（内容已截断）" : "");
          if (r.error) return head + "\n读取失败：" + r.error;
          return head;
        });
        refBlock =
          "\n\n（用户 @ 引用的本机资料，仅在这台设备上读取：\n" + lines.join("\n\n") + "\n）";
      }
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
              "）" +
              refBlock,
          );
        } else {
          userContentPush(text + "\n\n（用户想引用当前网页，但当前没有打开的网页）" + refBlock);
        }
      } else {
        userContentPush(text + refBlock);
      }
      trimHistory();

      userTexts.push(text); // 原始输入入队；页面正文/@ 引用不参与静默沉淀
      emit({
        type: "user",
        text,
        page: pageNote || undefined,
        refs: refs.length
          ? refs.map((r) => ({ name: r.name, path: r.path, kind: r.kind, error: r.error }))
          : undefined,
      });

      // 2) 对话 + 工具循环
      let finalText = "";
      let needSummary = false; // 工具轮次用尽后，必须再要一次纯文字结论
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (signal.aborted) break;
        const useTools = workEnabled && typeof deps.runAction === "function";
        // cliAnything=false 是显式回滚开关；默认走按需命令，旧 11 工具表仍保留给回归与兼容
        const cliMode = cfg.cliAnything !== false;
        let system =
          CHAT_SYSTEM +
          (useTools ? (cliMode ? CLI_WORK_SUFFIX : WORK_SUFFIX) : "") +
          localSkillsBlock() +
          memoryBlock(text);
        // P2：把本机探测到的软件命令补进目录（browser 已在 CLI_WORK_SUFFIX 里），按需加载细节
        if (useTools && cliMode && deps.cliRegistry) {
          const sigs = deps.cliRegistry.signatures();
          if (sigs.length)
            system +=
              "\n本机已安装软件命令：" +
              JSON.stringify(sigs) +
              "。用 cli_help(topic=应用id) 取签名；写操作需用户确认，不能自行确认。";
        }
        // 每轮请求前折叠更早的工具结果：同一份长正文不再被重复传 5、6 次
        messages = foldOldToolResults(messages);
        let r;
        try {
          r = await callModel(
            {
              chain: cfg.chain,
              endpoint: cfg.endpoint,
              apiKey: cfg.apiKey || "",
              model: cfg.model,
              signal, // 用户点「停止」时真正中断在途 HTTP 请求
              messages: [{ role: "system", content: system }, ...messages],
              tools: useTools
                ? [
                    ...(cliMode ? CLI_TOOL_DEFS : TOOL_DEFS),
                    ...MEMORY_TOOL_DEFS,
                    ...S3_TOOL_DEFS,
                  ]
                : undefined,
              // 工具轮要的是「选对工具」，低温度更稳、少废话；纯对话保持自然度
              temperature: useTools ? 0.2 : 0.7,
            },
            {
              onDelta: (d) => emit({ type: "delta", text: d }),
              onRetry: (info) => emit({ type: "retry", ...info }),
              onUsage: (u) => {
                usage.prompt += u.prompt;
                usage.completion += u.completion;
                usage.calls += 1;
                emit({
                  type: "usage",
                  turn: {
                    prompt: usage.prompt - usageStart.prompt,
                    completion: usage.completion - usageStart.completion,
                    calls: usage.calls - usageStart.calls,
                  },
                  total: { ...usage },
                });
              },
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
          needSummary = false;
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
          const key = actionKey(call.name, call.args);
          // 同一失败动作连续出现 2 次以上：不再白跑动作层，直接把「换方案」提示回灌，
          // 否则模型会对着同一个错误反复重试，既烧 token 又拖长任务
          const repeatFail = (failures.get(key) || 0) >= 2;
          if (repeatFail) {
            const hint = JSON.stringify({
              ok: false,
              err: "REPEATED_FAILURE",
              msg: "这个动作已经连续失败 2 次，不要再试同样的参数。请改用 observe 重新确认元素，或换一种方式，否则直接说明卡在哪里。",
            });
            messages.push({ role: "tool", tool_call_id: call.id, content: hint });
            emit({ type: "notice", text: `已跳过重复失败的动作：${title}` });
            continue;
          }
          emit({ type: "action", phase: "run", title });
          let payload;
          try {
            const result = await runTool(call);
            failures.delete(key); // 成功即清零，允许后续同名不同参的正常重试
            payload = compactToolResult(result, call.name);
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
            failures.set(key, (failures.get(key) || 0) + 1);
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

        if (round === MAX_TOOL_ROUNDS - 1) {
          needSummary = true;
          emit({
            type: "notice",
            text: "已达到单次任务的操作轮次上限（6 轮），正在整理结论…",
          });
        }
      }

      // 4) 工具轮次用尽时强制收尾。旧实现直接 done：最后一次若只返回 tool_calls，
      //    finalText 还是上一轮那句过渡话术，UI 就表现为「动作跑完但没有回答」。
      if (!signal.aborted && needSummary) {
        const summaryPrompt =
          "已达到单次任务的操作轮次上限，请立即基于上面已获取的信息用简体中文总结结论，" +
          "不要再调用工具。如果信息不足，直说还缺什么。";
        messages.push({ role: "user", content: summaryPrompt });
        try {
          const r = await callModel(
            {
              chain: cfg.chain,
              endpoint: cfg.endpoint,
              apiKey: cfg.apiKey || "",
              model: cfg.model,
              signal,
              messages: [
                { role: "system", content: CHAT_SYSTEM + localSkillsBlock() + memoryBlock(text) },
                ...foldOldToolResults(messages),
              ],
              temperature: 0.4,
            },
            {
              onDelta: (d) => emit({ type: "delta", text: d }),
              onRetry: (info) => emit({ type: "retry", ...info }),
              onUsage: (u) => {
                usage.prompt += u.prompt;
                usage.completion += u.completion;
                usage.calls += 1;
                emit({
                  type: "usage",
                  turn: {
                    prompt: usage.prompt - usageStart.prompt,
                    completion: usage.completion - usageStart.completion,
                    calls: usage.calls - usageStart.calls,
                  },
                  total: { ...usage },
                });
              },
            },
          );
          finalText = r.text || finalText || "已达到操作轮次上限，未能生成文字总结。";
          messages.push({ role: "assistant", content: finalText });
          trimHistory();
        } catch (e) {
          log("工具轮次上限后的总结请求失败：" + (e?.message || e));
          finalText = finalText || "已完成 6 轮操作，但整理结论时模型请求失败，可再问我一次。";
          emit({ type: "notice", text: "整理结论失败：" + String(e?.message || e) });
        }
      }
      if (!finalText) finalText = "已完成操作，但没有生成文字总结。";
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
    userTexts.length = 0;
    failures.clear();
    usage = emptyUsage();
    emit({ type: "usage", turn: { ...usage }, total: { ...usage } });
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
    await flushBeforeCompact();
    try {
      const r = await compactMessages(messages, callModel, cfg);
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
      usage: { ...usage },
    };
  }

  function linkedTabList() {
    return [...linkedTabs.values()];
  }

  return { send, stop, clear, compact, setWorkEnabled, state, readActivePage, linkedTabList };
}
