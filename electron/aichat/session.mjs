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
import { createHash } from "node:crypto";
import { chatCompletion, chatCompletionWithFailover } from "./client.mjs";
import { readPageContext } from "../agent/context.mjs";
import { compactCatalog } from "../cli/catalog.mjs";
import { createCliExecutor } from "../cli/executor.mjs";
import { chatCreed } from "../creed/creed.mjs";
import * as toolCatalog from "./tool-definitions.mjs";
import { createToolDispatcher } from "./tool-dispatch.mjs";
import { normalizeWorkConfig } from "../work/contracts.mjs";
import {
  p2ToolResultLimit,
  projectP2ToolResult,
  projectP2TraceArguments,
} from "../work/p2-projections.mjs";
import { projectP4TraceArguments, selectP4ToolDefinitions } from "./p4-tool-definitions.mjs";
import { escalateReasoning, reasoningProfilePrompt, resolveReasoning } from "./reasoning.mjs";

const MAX_HISTORY = 24; // 不含 system；超出从最早的用户轮开始裁（压缩失败时的兜底）
export const MAX_TOOL_ROUNDS = 6; // 默认上限；工作空间+工作模式可放宽到 10，cfg.maxToolRounds 可覆盖
const MAX_READ_LEDGER = 20; // 同一回合记住的最近读取区间数，防止重复读耗尽轮次
const WORKSPACE_READ_LIMIT = 3600; // 与 workspace.mjs 的 MAX_WORKSPACE_CHARS 保持一致
const MAX_PERSONA_CHARS_LOCAL = 1600; // P1-A2：与 persona.mjs MAX_PERSONA_CHARS 对齐
const MAX_PROJECT_CHARS_LOCAL = 1600; // P1-B：项目上下文注入上限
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
/** ????????????????????????????????? */
export const AUTOMATION_TOOL_DEFS = toolCatalog.AUTOMATION_TOOL_DEFS;
export const AUTOMATION_TOOL_NAMES = toolCatalog.AUTOMATION_TOOL_NAMES;
export const CLI_TOOL_DEFS = toolCatalog.CLI_TOOL_DEFS;
export const CLI_TOOL_NAMES = toolCatalog.CLI_TOOL_NAMES;
export const DELEGATE_TOOL_DEF = toolCatalog.DELEGATE_TOOL_DEF;
export const TOOL_DEFS = toolCatalog.TOOL_DEFS;
export const PLAN_TOOL_DEF = toolCatalog.PLAN_TOOL_DEF;
export const PLAN_TOOL_NAMES = toolCatalog.PLAN_TOOL_NAMES;
export const PLAN_MAX_STEPS = toolCatalog.PLAN_MAX_STEPS;
export const PLAN_STEP_CHARS = toolCatalog.PLAN_STEP_CHARS;
export const BROWSER_WRITE_TOOLS = toolCatalog.BROWSER_WRITE_TOOLS;
export const classifyBrowserRisk = toolCatalog.classifyBrowserRisk;
export const MEMORY_TOOL_DEFS = toolCatalog.MEMORY_TOOL_DEFS;
export const S3_TOOL_DEFS = toolCatalog.S3_TOOL_DEFS;
export const S3_TOOL_NAMES = toolCatalog.S3_TOOL_NAMES;
export const WEB_TOOL_DEFS = toolCatalog.WEB_TOOL_DEFS;
export const WEB_TOOL_NAMES = toolCatalog.WEB_TOOL_NAMES;
export const WORKSPACE_TOOL_DEFS = toolCatalog.WORKSPACE_TOOL_DEFS;
export const WORKSPACE_TOOL_NAMES = toolCatalog.WORKSPACE_TOOL_NAMES;
export const DOC_TOOL_DEFS = toolCatalog.DOC_TOOL_DEFS;
export const DOC_TOOL_NAMES = toolCatalog.DOC_TOOL_NAMES;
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
  // P4-A：写动作命中风险词后经闸等待终态，这些字段必须回灌模型，否则模型不知道用户确认结果。
  click: ["ok", "ref", "tag", "name", "sensitive", "code", "msg", "confirmed", "note", "id"],
  type_text: [
    "ok",
    "name",
    "length",
    "value",
    "sensitive",
    "code",
    "msg",
    "confirmed",
    "note",
    "id",
  ],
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
  const p2Projected = projectP2ToolResult(name, result);
  let out = p2Projected || result;
  if (p2Projected) {
    // P2 tools use explicit capability-specific allowlists instead of generic object spreading.
  } else if (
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
    for (const k of ["ok", "code", "error", "query", "engine", "total", "id", "pending", "note"]) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    if (Array.isArray(result.items)) {
      picked.items = result.items.slice(0, 8).map((r) => ({
        ref: Number(r?.ref) || 0,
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
  } else if (name === "web_fetch" && result && typeof result === "object") {
    // 正文白名单：只回 URL/标题/限长纯文本与截断标记；不回 HTML、响应头或内部路径。
    const picked = {};
    for (const k of ["ok", "code", "error", "url", "title", "chars", "truncated"]) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    if (typeof result.text === "string") picked.text = clipText(result.text, 4000);
    out = picked;
  } else if (WORKSPACE_TOOL_NAMES.has(name) && result && typeof result === "object") {
    // 工作空间结果白名单：只回路径 / 大小 / 块信息；正文单独限长，避免一次塞满上下文。
    const picked = {};
    for (const k of [
      "ok",
      "code",
      "error",
      "root",
      "dir",
      "query",
      "path",
      "total",
      "offset",
      "chars",
      "totalChars",
      "hasMore",
      "nextOffset",
      "truncated",
      "cached",
      "hint",
    ]) {
      if (result[k] !== undefined) picked[k] = result[k];
    }
    for (const key of ["items", "files"]) {
      if (!Array.isArray(result[key])) continue;
      picked[key] = result[key].slice(0, 40).map((r) => ({
        path: clipText(r?.path, 240),
        type: String(r?.type || "file"),
        ...(r?.size !== undefined ? { size: Number(r.size) || 0 } : {}),
      }));
    }
    if (typeof result.text === "string") picked.text = clipText(result.text, 3200);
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
  const resultLimit = p2Projected ? p2ToolResultLimit(name) : TOOL_RESULT_LIMIT;
  return s.length > resultLimit ? s.slice(0, resultLimit - 20) + "…（结果过长已截断）" : s;
}

function clipText(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/**
 * W1：过程正文可用的脱敏 + 限长清洗。用户授权放开正文落盘后，
 * 仍需拦住密钥 / token / 私钥样式，且每条正文有硬上限，避免日志膨胀。
 * 与 process-log.mjs 的 SENSITIVE_PATTERNS 同口径（最终落盘还会再洗一次）。
 */
const PROCESS_SENSITIVE = [
  /sk-[A-Za-z0-9_-]{12,}/i,
  /AKIA[0-9A-Z]{12,}/i,
  /gh[pousr]_[A-Za-z0-9_]{16,}/i,
  /(?:api[_-]?key|token|secret|password|authorization|bearer)\s*[:=]\s*[^\s"']{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
];
const MAX_ARG_TEXT = 2000;
const MAX_RESULT_TEXT = 6000;
function safeProcessText(value, limit) {
  const s = String(value ?? "");
  if (!s) return "";
  if (PROCESS_SENSITIVE.some((re) => re.test(s))) return "[已脱敏]";
  return s.length > limit ? s.slice(0, limit) + "…（已截断）" : s;
}

/** token 用量的空壳：端点不回 usage 时保持 0，不猜数字 */
function emptyUsage() {
  return { prompt: 0, completion: 0, calls: 0 };
}

/** S9 任务指标：只记计数与长度，绝不记录文件正文、查询结果或命令原文 */
export function emptyTaskStats() {
  return {
    budget: 0,
    rounds: 0,
    tools: 0,
    cacheHits: 0,
    repeatSkips: 0,
    failed: 0,
    chars: 0,
    endReason: "",
    reasoningLevel: "",
    reasoningRequested: "",
    reasoningNative: false,
    reasoningEscalations: 0,
  };
}

/** 参数指纹：sha256 前 10 位，足以对齐同参重复，又不泄露查询词 / 命令 / 密钥 */
export function argFingerprint(name, args) {
  try {
    return (
      name +
      ":" +
      createHash("sha256")
        .update(JSON.stringify(args || {}))
        .digest("hex")
        .slice(0, 10)
    );
  } catch {
    return name + ":na";
  }
}

/**
 * 轨迹里唯一允许出现的参数原文：工作空间读取路径（用户手选白名单内，且 UI 已显示）。
 * 其余工具（联网检索、CLI、补丁）只留指纹，避免把用户查询或命令写进事件流。
 */
function traceTarget(name, args) {
  if (name === "workspace_read") return clipText(String(args?.path || ""), 160);
  return undefined;
}

/** 动作签名：同一工具 + 同一参数视为同一动作，用于失败去重 */
function actionKey(name, args) {
  try {
    return name + ":" + JSON.stringify(args || {});
  } catch {
    return name + ":" + String(args);
  }
}

/** 工作空间读取去重：同一 path+offset 视为同一区间；limit 更大时才需要真正重读 */
function readCacheKey(name, args) {
  if (name !== "workspace_read") return null;
  const a = args || {};
  const offset = Math.max(0, Number(a.offset) || 0);
  return "workspace_read:" + String(a.path || "") + ":" + offset;
}

function readLimit(args) {
  const n = Number(args?.limit);
  return Number.isFinite(n) && n > 0 ? Math.min(n, WORKSPACE_READ_LIMIT) : WORKSPACE_READ_LIMIT;
}

/** Apply P5 context/read budgets before a tool reaches either dispatcher path. */
function shapeToolCallForReasoning(call, profile) {
  if (!profile || profile.enabled !== true) return call;
  const name = String(call?.name || "");
  const args = call?.args && typeof call.args === "object" ? { ...call.args } : {};
  if (name === "workspace_read") {
    const requested = Number(args.limit) > 0 ? Number(args.limit) : WORKSPACE_READ_LIMIT;
    args.limit = Math.min(requested, profile.maxReadChars, WORKSPACE_READ_LIMIT);
  } else if (name === "workspace_read_lines") {
    const requested = Number(args.maxLines) > 0 ? Number(args.maxLines) : profile.contextLines;
    args.maxLines = Math.min(requested, profile.contextLines);
  } else if (name === "workspace_grep") {
    const requested = Number(args.maxResults) > 0 ? Number(args.maxResults) : profile.grepResults;
    args.maxResults = Math.min(requested, profile.grepResults);
  } else if (name === "workspace_glob") {
    const requested = Number(args.maxResults) > 0 ? Number(args.maxResults) : profile.globResults;
    args.maxResults = Math.min(requested, profile.globResults);
  } else if (name === "workspace_tree") {
    const requested = Number(args.maxEntries) > 0 ? Number(args.maxEntries) : profile.treeEntries;
    args.maxEntries = Math.min(requested, profile.treeEntries);
  }
  return { ...call, args };
}

function reasoningEscalationTrigger(name, result, failures) {
  const tool = String(name || "");
  if (/^desktop_/.test(tool)) return "desktop";
  if (tool === "workspace_apply_patch" || tool === "apply_patch" || tool === "process_run") {
    return "write";
  }
  const status = String(result?.status || result?.verification?.status || "").toLowerCase();
  if (
    tool === "verification_run" &&
    (result?.ok === false || /fail|failed|timeout|error/.test(status))
  ) {
    return "failed-verification";
  }
  if (Number(failures) >= 2) return "repeated-failure";
  return "";
}

/**
 * 已读清单：折叠旧工具结果后，模型最容易“忘了读过”而重复读取。
 * 把已读路径 / 区间 / 字数以极短文本每轮注入 system，并提供给收尾总结。
 */
function ledgerBlock(readLedger, forSummary = false) {
  if (!readLedger || !readLedger.size) return "";
  const rows = [...readLedger.entries()].slice(-MAX_READ_LEDGER);
  const lines = rows.map(([key, v]) => {
    const path = String(key.split(":").slice(1, -1).join(":"));
    const chars = Number(v?.result?.chars) || 0;
    const offset = Number(v?.offset) || 0;
    return `- ${clipText(path, 160)} @${offset}（已读 ${chars} 字${v?.result?.hasMore ? "，可续读" : "，已读完"}）`;
  });
  return (
    (forSummary ? "\n\n【本任务已读工作空间文件】" : "\n\n【已读记录：同一区间不要重复读取】") +
    clipText(lines.join("\n"), 1400)
  );
}

/** 每轮显式告知预算与剩余轮次，让模型在预算将尽时主动收尾，而不是闷头探索到硬上限 */
function budgetBlock(round, budget) {
  const left = Math.max(0, budget - round - 1);
  return (
    "\n\n【操作预算】本条消息最多 " +
    budget +
    " 轮工具调用，当前第 " +
    (round + 1) +
    " 轮，剩余 " +
    left +
    " 轮。" +
    (left <= 2
      ? "预算将尽：请立即停止调用工具，基于已获取信息给出结论。"
      : "拿到所需信息就立即停止工具并回答；同一文件 / 网页不要重复读取。")
  );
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

/** S12b：联网开关单独开启时追加，教模型用引用号，避免把来源写成长串 URL。 */
const WEB_SUFFIX =
  "\n\n联网检索已开启：web_search 返回的结果带 [n] 引用号。引用网上信息时在句末用 [n] 标注来源，" +
  "例如「……[1]」；需要核对细节时再用 web_fetch(url) 抓一两条正文，不要抓全部结果。" +
  "没有搜到就直说，不要用记忆里的旧信息冒充联网结果。";

const WORK_SUFFIX =
  "\n\n工作模式：调用工具操作浏览器。多步任务先 plan 列步骤（用户可见），再 navigate → observe 取编号 → click / type_text → read_page。" +
  "核对长期记忆用 memory_search / memory_get（只读）；如与新事实冲突，以用户当前说明为准。" +
  "联网查资料用 web_search（只读）；改本机文件用 apply_patch——它只生成预览并进确认闸，不能自行确认。" +
  "每轮只调必要的工具；失败时读 err / hint 换方案，不要重复同一个失败动作。" +
  "点击 / 输入 / 按键可能被人工确认闸拦下（判定为提交 / 支付 / 登录 / 删除等），被拦时不要重试，改用文字说明需要用户确认。" +
  "登录 / 支付 / 提交表单等不可逆操作先停下用文字告知用户。" +
  "完成后用一段中文总结做了什么、结果是什么。";

/**
 * CLI-Anything 工作模式：只发 4 个通用工具 + 一份短目录；
 * 完整签名靠 cli_help(topic) 按需取，不随每轮重发。
 */
const CLI_WORK_SUFFIX =
  "\n\n工作模式：多步任务先 plan 列步骤（用户可见），再 cli_help(topic) 取签名，然后 cli_run(cmd) / cli_batch(steps) 执行。" +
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
    // 工作空间正文折叠后不能只剩「ok」：模型看不到已读内容就会重新读同一文件。
    // 保留一段带路径的头尾摘要，并显式标注「勿重复读取」，兼顾 token 与准确率。
    if (name === "workspace_read" && o && o.ok !== false && typeof o.text === "string") {
      const path = clipText(String(o.path || ""), 160);
      const excerpt = headTail(o.text, 560);
      return {
        ...m,
        content:
          `[workspace_read] 已读 ${path}（${Number(o.chars) || o.text.length} 字）：` +
          excerpt +
          "（历史结果已折叠，勿重复读取）",
      };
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
   * P1-A2 专家人设：只叠加 system 文本，不改工具表、不授权任何工具。
   * 与 memoryBlock 同样容错：注入模块抛错时降级为空串，不影响本轮对话。
   */
  const personaBlock = () => {
    try {
      const s = typeof deps.personaPrompt === "function" ? deps.personaPrompt() : "";
      return s ? String(s).slice(0, MAX_PERSONA_CHARS_LOCAL) : "";
    } catch {
      return "";
    }
  };

  /**
   * P1-B 项目级上下文：项目规则覆盖全局 creed，放在 workspaceBlock 之前注入。
   * 只在选过工作区且有内容时返回；失败降级空串，不影响对话。
   */
  const projectBlock = () => {
    try {
      const s = typeof deps.projectPrompt === "function" ? deps.projectPrompt() : "";
      return s ? String(s).slice(0, MAX_PROJECT_CHARS_LOCAL) : "";
    } catch {
      return "";
    }
  };

  /** P1：每回合一次的可追踪上下文摘要（hash / 计数，无正文、无路径）。 */
  const contextInfo = () => {
    try {
      return typeof deps.contextInfo === "function" ? deps.contextInfo() : {};
    } catch {
      return {};
    }
  };
  const emitContext = () => {
    const info = contextInfo();
    emit({ type: "context", ...info });
  };

  /**
   * S6 工作空间：只有用户选过文件夹才注入短指引。
   * 指引随每轮 system 重发，但只有几百字；换来的是模型不会把整个文件夹逐个读一遍。
   */
  const workspaceBlock = () => {
    try {
      if (typeof deps.workspaceInfo !== "function") return "";
      const info = deps.workspaceInfo();
      if (!info?.workspace) return "";
      const s = typeof deps.workspacePrompt === "function" ? deps.workspacePrompt() : "";
      return s ? String(s).slice(0, 1600) : "";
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

  let currentTurnId = ""; // S10b：本轮标识，随事件下发并在工具调用时带到文件台账
  let turnSeq = 0;
  let traceSeq = 0; // W1：工具轨迹序号，用于 process_detail 旁路对齐（正文不进事件流）
  let messages = []; // OpenAI 消息数组（不含 system）
  /**
   * S7 对话历史：只镜像用户可见的 user / assistant 文字。
   * 工具结果、网页正文、@ 引用文件正文都不进来——历史是可回看的对话，不是上下文转储。
   */
  let turns = Array.isArray(deps.initialTurns)
    ? deps.initialTurns
        .filter(
          (t) => t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string",
        )
        .slice(-MAX_HISTORY)
        .map((t) => ({
          role: t.role,
          text: t.text,
          turnId: String(t.turnId || "").slice(0, 80),
        }))
    : [];
  // 恢复的对话仍能接着聊：把可见文字还原成最简 user / assistant 消息对
  if (turns.length) messages = turns.map((t) => ({ role: t.role, content: t.text }));
  const userTexts = []; // 用户原始输入（不含拼接的页面正文/@ 引用），仅供压缩前静默沉淀
  let running = false;
  let workEnabled = false; // 工作模式：默认关，只能 UI 开启
  let paused = false; // P1-C / P1-D：轮次间卡点 + 流式 delta 缓冲；不中断在途 HTTP
  let pauseWaiters = []; // resume 时逐个放行等待中的轮次
  let pausedDeltaBuf = []; // P1-D：暂停期间暂存的流式片段，resume 时一次性补发；stop 丢弃
  // 统一 delta 出口：暂停期间不向 UI 吐字，先暂存，避免普通对话一轮流式输出无法在轮次间拦截。
  const emitDelta = (d) => {
    if (paused) {
      pausedDeltaBuf.push(String(d ?? ""));
      return;
    }
    emit({ type: "delta", text: d });
  };
  const dropPausedDelta = () => {
    pausedDeltaBuf = [];
  };
  // P4-C：计划进度。plan 工具写入步骤后，每执行一个工具推进一格（启发式：工具与步骤无显式绑定），
  // 只给用户「走到第几步」的感知，不烧额外 token、不改变模型推理。
  let planState = { steps: [], index: 0 };
  let abortCtrl = null;
  let workRuntime = null;
  let workRunId = "";
  let lastWorkRunId = "";
  let activeReasoningProfile = null;
  let lastReasoningProfile = null;
  const linkedTabs = new Map(); // tabId -> { title, url }：本轮对话读过/操作过的网页
  const failures = new Map(); // 失败动作签名 -> 次数：防止模型对同一个错误反复重试烧 token
  let usage = emptyUsage(); // 本会话累计 token（端点支持 usage 时才有数据）
  let lastTaskStats = emptyTaskStats(); // S9：最近一个回合的可观测指标，state() 与自检可读
  let modelIndex = (() => {
    // P2-A：持久化起点；越界或非整数一律回退 0，fail-closed 且不影响会话构造。
    try {
      if (typeof deps.getModelIndex !== "function") return 0;
      const n = Number(deps.getModelIndex());
      return Number.isInteger(n) && n >= 0 ? Math.min(n, 32) : 0;
    } catch {
      return 0;
    }
  })(); // failover：本会话当前锁定档位（P2-A：持久化起点）
  const cli =
    typeof deps.runAction === "function"
      ? createCliExecutor({
          runAction: deps.runAction,
          gate: deps.cliGate || null,
          registry: deps.cliRegistry || null,
          timeoutMs: TOOL_TIMEOUT_MS,
        })
      : null;
  const toolDispatcher = createToolDispatcher({
    deps,
    getTurnId: () => currentTurnId,
    getSignal: () => abortCtrl?.signal || null,
    getCli: () => cli,
    classifyBrowserRisk,
    onPlan: (steps) => {
      planState = { steps, index: 0 };
      emit({ type: "plan", steps, turnId: currentTurnId });
    },
    timeoutMs: TOOL_TIMEOUT_MS,
  });

  /**
   * 统一模型调用入口：注入了候选链就走 failover，否则完全走原来的单 endpoint 路径。
   * - 成功时记录锁定档位（会话内有效，不改持久化配置），下一轮优先从该档开始；
   * - 切换事件只带 label 与原因，不含 endpoint / key，UI 用 notice 显示一句人话。
   */
  const rateLimitCooldowns = new Map();
  function rateLimitKey(p) {
    const chain = Array.isArray(p.chain) ? p.chain : null;
    const candidate = chain
      ? chain[modelIndex] || chain.find((item) => !item.cooling) || chain[0]
      : p;
    return [
      String(candidate?.endpoint || p.endpoint || ""),
      String(candidate?.model || p.model || ""),
    ].join("|");
  }

  function rateLimitCooldownError(key) {
    const until = Number(rateLimitCooldowns.get(key) || 0);
    const remain = until - Date.now();
    if (remain <= 0) return null;
    const error = new Error(
      `当前模型仍在 429 限流冷却中，请等待约 ${Math.ceil(remain / 1000)} 秒或切换其它模型`,
    );
    error.code = "RATE_LIMITED";
    error.retryAfterMs = remain;
    error.status = 429;
    return error;
  }

  async function callModel(p, opts = {}) {
    const cooldownKey = rateLimitKey(p);
    const blocked = rateLimitCooldownError(cooldownKey);
    if (blocked) throw blocked;
    const chain = Array.isArray(p.chain) ? p.chain : null;
    try {
      if (!chain || chain.length <= 1)
        return await chatCompletion({ ...p, chain: undefined }, opts);
      return await chatCompletionWithFailover(
        { ...p, chain, startIndex: modelIndex },
        {
          ...opts,
          onFailover: (info) => {
            if (info.type === "used") {
              modelIndex = Number(info.index) || 0;
              if (typeof deps.onModelUsed === "function") deps.onModelUsed({ index: modelIndex });
              return;
            }
            if (info.type === "switched") {
              if (typeof deps.onModelSwitched === "function")
                deps.onModelSwitched({ from: info.from, label: info.from });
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
    } catch (error) {
      if (String(error?.code || "") === "RATE_LIMITED") {
        const waitMs = Math.max(1_000, Math.min(Number(error.retryAfterMs) || 30_000, 5 * 60_000));
        rateLimitCooldowns.set(cooldownKey, Date.now() + waitMs);
        error.retryAfterMs = waitMs;
        if (!/切换模型|冷却/.test(String(error.message || ""))) {
          error.message += `（建议等待 ${Math.ceil(waitMs / 1000)} 秒或切换模型）`;
        }
      }
      throw error;
    }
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

  /** 历史轮次上限：与 MAX_HISTORY 对齐，避免内存里堆出另一份无界对话 */
  function trimTurns() {
    if (turns.length <= MAX_HISTORY) return;
    turns.splice(0, turns.length - MAX_HISTORY);
  }

  /** S7：导出可回看的可见对话（纯 user / assistant 文字） */
  function transcript() {
    return turns.map((t) => ({ ...t }));
  }

  /** 读当前活动页上下文（只在用户勾选「引用当前页」时调用） */
  async function readActivePage() {
    const ctx = await readPageContext(deps.activeWc?.(), { textLimit: PAGE_TEXT_LIMIT });
    if (!ctx.ok) return null;
    linkCurrentTab("read");
    return { title: ctx.title, url: clipText(ctx.url, 300), text: ctx.text };
  }

  function workRuntimeEnabled() {
    try {
      return deps.workRuntimeEnabled?.() === true;
    } catch {
      return false;
    }
  }

  function workFeatureEnabled(key) {
    try {
      return deps.workFeatureEnabled?.(key) === true;
    } catch {
      return false;
    }
  }

  function beginWorkRuntime(cfg, goalPreview, startOpts = null) {
    if (
      !workRuntimeEnabled() ||
      typeof deps.workRuntimeFactory !== "function" ||
      typeof deps.workScratchRoot !== "function"
    ) {
      return false;
    }
    const requested =
      startOpts && startOpts.workConfig && typeof startOpts.workConfig === "object"
        ? startOpts.workConfig
        : {};
    let workspaceRoot = "";
    try {
      // workspaceInfo().workspace 是对象 { path, files, ... }；兼容测试里的字符串形态。
      const info = deps.workspaceInfo?.()?.workspace;
      workspaceRoot = typeof info === "string" ? info : String(info?.path || "");
      if (!workspaceRoot && requested.workspaceRoot) workspaceRoot = String(requested.workspaceRoot);
      if (!workspaceRoot) workspaceRoot = String(deps.workScratchRoot() || "");
    } catch (error) {
      log("工作运行时工作区准备失败：" + String(error?.message || error));
      return false;
    }
    const normalized = normalizeWorkConfig({
      workspaceRoot: requested.workspaceRoot || workspaceRoot,
      sandbox: requested.sandbox ?? "workspace-write",
      approval: requested.approval ?? "on-risk",
      network: requested.network ?? (cfg.webSearchEnabled === true ? "on" : "off"),
      desktop: requested.desktop ?? (deps.desktopEnabled?.() === true ? "write-approved" : "off"),
      reasoning: requested.reasoning ?? "auto",
    });
    if (!normalized.ok) {
      log("工作运行时配置无效：" + normalized.error);
      return false;
    }
    try {
      const runtime = deps.workRuntimeFactory({
        config: normalized.value,
        dispatcher: toolDispatcher,
      });
      if (!runtime || typeof runtime.begin !== "function") return false;
      const explicitRunId = String(startOpts?.runId || "");
      const runId = /^[a-zA-Z0-9_-]{1,80}$/.test(explicitRunId)
        ? explicitRunId
        : "run-" + currentTurnId;
      const run = runtime.begin({
        runId,
        convId: String(deps.convId || ""),
        turnId: currentTurnId,
        goalPreview,
        config: normalized.value,
      });
      if (!run || run.ok === false) {
        log("工作运行时启动失败：" + String(run?.error || "unknown"));
        return false;
      }
      workRuntime = runtime;
      workRunId = runId;
      lastWorkRunId = runId;
      return true;
    } catch (error) {
      log("工作运行时初始化失败：" + String(error?.message || error));
      return false;
    }
  }

  function trimHistory() {
    if (messages.length <= MAX_HISTORY) return;
    // 从头部裁，保证裁完不以 tool 消息开头（OpenAI 要求 tool 必须跟在 tool_calls 后）
    let cut = messages.length - MAX_HISTORY;
    while (cut < messages.length && messages[cut]?.role === "tool") cut++;
    messages = messages.slice(cut);
  }

  /** P4-C：推进计划进度——每执行一个工具标记当前步完成，再指向下一步；步数用尽后停在末步。 */
  function advancePlan(ok) {
    if (!planState.steps.length) return;
    const done = Math.min(planState.index, planState.steps.length - 1);
    emit({
      type: "plan-progress",
      stepIndex: done,
      status: ok === false ? "fail" : "done",
      total: planState.steps.length,
      turnId: currentTurnId,
    });
    planState.index = Math.min(planState.index + 1, planState.steps.length);
  }

  async function runTool(call) {
    const context = {
      turnId: currentTurnId,
      signal: abortCtrl?.signal || null,
      reasoning: activeReasoningProfile,
    };
    if (workRuntime && workRunId) {
      return await workRuntime.executeTool({
        runId: workRunId,
        call,
        context,
        signal: context.signal,
      });
    }
    return await toolDispatcher.execute(call, context);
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
      case "workspace_search":
        return "在工作空间查找 · " + clipText(a.query, 40);
      case "workspace_list":
        return "列出工作空间目录 · " + clipText(a.dir || "根目录", 40);
      case "workspace_read":
        return "读取工作空间文件 · " + clipText(a.path, 40);
      case "doc_save":
        return (
          "生成文档 · " +
          clipText(a.title, 30) +
          " (" +
          String(a.format || "md").toUpperCase() +
          ")"
        );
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
      case "automation_list":
        return "查看本机定时任务";
      case "automation_create":
        return "创建定时任务 · " + clipText(a.name || [a.plugin, a.cmd].join(":"), 30);
      case "automation_pause":
        return (a.enabled ? "启用定时任务 · " : "停用定时任务 · ") + clipText(a.id, 20);
      case "automation_run":
        return "立即执行定时任务 · " + clipText(a.id, 20);
      case "automation_history":
        return "查看定时任务历史 · " + clipText(a.id, 20);
      case "delegate":
        if (a.action === "stop") return "停止委派 · " + clipText(a.runId, 20);
        if (a.action === "status") return "查询委派状态 · " + clipText(a.runId, 20);
        return "委派子任务 · " + clipText(a.goal, 40);
      default:
        return name;
    }
  }

  /**
   * 结构化工具轨迹：元数据事件（tool_trace）继续只带指纹 / 耗时 / 缓存 / 成功码 /
   * 结果长度，绝不携带正文——S9 事件流隐私契约与 eval EVID 哨兵继续有效。
   * W1 放开的正文改走独立的 process_detail 事件：带同一 seq，由主进程聚合成
   * 过程日志落盘，且该事件不透传给渲染层（正文不进 UI 的 IPC 通道）。
   * 两路正文都经 safeProcessText 脱敏 + 限长，绝不裸传密钥。
   */
  function emitTrace(round, budget, call, info) {
    const seq = ++traceSeq;
    emit({
      type: "tool_trace",
      seq,
      turnId: currentTurnId, // P8：过程日志按轮聚合
      round: round + 1,
      budget,
      tool: String(call.name || "unknown"),
      argHash: argFingerprint(call.name, call.args),
      ...(traceTarget(call.name, call.args) ? { target: traceTarget(call.name, call.args) } : {}),
      ms: Math.max(0, Math.round(Number(info.ms) || 0)),
      source: String(info.source || "call"), // call | cache | repeat-fail
      cached: !!info.cached,
      ok: !!info.ok,
      code: String(info.code || "OK"),
      chars: Math.max(0, Number(info.chars) || 0),
    });
    // 正文旁路：只落盘、不进 UI。无正文时（如纯指标场景）不发。
    const argText = safeProcessText(
      (() => {
        try {
          return JSON.stringify(
            projectP2TraceArguments(call.name, call.args || {}) ??
              projectP4TraceArguments(call.name, call.args || {}) ??
              (call.args || {}),
          );
        } catch {
          return "";
        }
      })(),
      MAX_ARG_TEXT,
    );
    const resultText =
      info.resultText !== undefined ? safeProcessText(info.resultText, MAX_RESULT_TEXT) : "";
    if (argText || resultText) {
      emit({
        type: "process_detail",
        seq,
        turnId: currentTurnId,
        argText,
        ...(resultText ? { resultText } : {}),
      });
    }
  }

  /** 回合收尾指标：done / error 之前各发一次，供 UI 状态行与回归评测消费 */
  function finishTaskStats(stats, reason, roundCount) {
    stats.rounds = roundCount;
    stats.endReason = String(reason || "done");
    lastTaskStats = { ...stats };
    emit({ type: "task_stats", ...lastTaskStats });
    return lastTaskStats;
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

    // 每个回合独立的读取账本与轮次预算：防止「折叠后忘了读过」重复调用把预算烧光。
    const readLedger = new Map(); // path:offset -> { result, limit, offset }
    const workspacePossible =
      typeof deps.workspaceInfo === "function" && !!deps.workspaceInfo()?.workspace;
    const reasoningEnabled = workFeatureEnabled("agent.reasoningControls");
    const desktopPossible = deps.desktopEnabled?.() === true;
    const reasoningProfile = resolveReasoning({
      enabled: reasoningEnabled,
      config: cfg,
      task: {
        text,
        reasoningLevel: opts.reasoningLevel,
        workEnabled,
        workspace: workspacePossible,
        desktop: desktopPossible,
        requiresTools:
          (workEnabled && typeof deps.runAction === "function") ||
          workspacePossible ||
          cfg.webSearchEnabled === true,
        writesRequested: /修复|修改|写入|创建|删除|重构|补丁|运行测试|执行命令/.test(text),
      },
    });
    const explicitRoundLimit = Number(cfg.maxToolRounds) > 0 ? Number(cfg.maxToolRounds) : 0;
    const legacyBudget = workspacePossible && workEnabled ? 10 : MAX_TOOL_ROUNDS;
    let budget = Math.max(
      1,
      Math.min(
        24,
        explicitRoundLimit || (reasoningEnabled ? reasoningProfile.budgetRounds : legacyBudget),
      ),
    );
    activeReasoningProfile = { ...reasoningProfile, budgetRounds: budget, rounds: budget };
    lastReasoningProfile = { ...activeReasoningProfile };
    const stats = emptyTaskStats();
    stats.budget = budget;
    stats.reasoningLevel = reasoningProfile.level;
    stats.reasoningRequested = reasoningProfile.requested;
    stats.reasoningNative = reasoningProfile.native === true;
    let roundsRun = 0;
    let endReason = "done";
    planState = { steps: [], index: 0 }; // P4-C：每个回合独立计划进度，不残留上一轮

    running = true;
    currentTurnId = "t" + Date.now().toString(36) + "-" + (++turnSeq).toString(36);
    abortCtrl = new AbortController();
    const signal = abortCtrl.signal;
    let reasoningTimedOut = false;
    const reasoningTimer =
      reasoningEnabled && reasoningProfile.timeoutMs > 0
        ? setTimeout(() => {
            reasoningTimedOut = true;
            abortCtrl?.abort();
          }, reasoningProfile.timeoutMs)
        : null;
    reasoningTimer?.unref?.();
    emitContext(); // P1：每回合一次的上下文摘要（无正文 / 无路径）
    if (reasoningEnabled) {
      emit({
        type: "reasoning-profile",
        requested: reasoningProfile.requested,
        level: reasoningProfile.level,
        native: reasoningProfile.native,
        adapter: reasoningProfile.adapter,
        budgetRounds: budget,
        contextLines: reasoningProfile.contextLines,
        timeoutMs: reasoningProfile.timeoutMs,
        verification: reasoningProfile.verification,
        reason: reasoningProfile.reason,
        turnId: currentTurnId,
      });
    }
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
      turns.push({ role: "user", text, turnId: currentTurnId }); // S7 历史：只存用户原话
      emit({
        type: "user",
        text,
        turnIndex: turns.length - 1, // UI 回退按钮据此定位到本轮（可见轮次下标）
        turnId: currentTurnId, // S10b：文件台账归属，延后确认也认得本轮
        page: pageNote || undefined,
        refs: refs.length
          ? refs.map((r) => ({ name: r.name, path: r.path, kind: r.kind, error: r.error }))
          : undefined,
      });

      const runtimeEligible =
        (workEnabled && typeof deps.runAction === "function") ||
        workspacePossible ||
        cfg.webSearchEnabled === true ||
        !!opts.workConfig ||
        !!opts.runId;
      if (runtimeEligible) {
        const startOpts = opts.workConfig || opts.runId ? { workConfig: opts.workConfig || null, runId: String(opts.runId || "") } : null;
        beginWorkRuntime(cfg, text, startOpts);
      }

      // 2) 对话 + 工具循环
      // W1：本轮推理缓冲。用户授权后放开到全文级上限，仍做敏感串筛查；
      // 事件不进对话流（渲染层不消费 reasoning），只供主进程聚合落盘。
      let reasoningBuf = "";
      let reasoningSent = false;
      const REASONING_EMIT_LIMIT = 8000;
      const collectReasoning = (d) => {
        if (reasoningSent || !d) return;
        reasoningBuf += String(d);
        // 命中密钥样式整段丢弃，只发一次脱敏标记
        if (
          /(?:sk-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{12,}|(?:api[_-]?key|token|secret|password|bearer)\s*[:=]\s*[^\s"']{8,})/i.test(
            reasoningBuf,
          )
        ) {
          emit({ type: "reasoning", text: "[已脱敏]", turnId: currentTurnId });
          reasoningSent = true;
          return;
        }
        if (reasoningBuf.length >= REASONING_EMIT_LIMIT) {
          emit({
            type: "reasoning",
            text: reasoningBuf.slice(0, REASONING_EMIT_LIMIT),
            turnId: currentTurnId,
          });
          reasoningSent = true;
        }
      };
      let finalText = "";
      let needSummary = false; // 工具轮次用尽后，必须再要一次纯文字结论
      let summaryReason = "cap"; // cap=预算用尽；duplicate=检测到重复读取，提前收尾
      let toolsDisabledByEndpoint = false; // 端点明确不支持 tools 时，本回合不再重试
      function maybeEscalateReasoning(trigger, failureCount = 0) {
        if (!reasoningEnabled || !trigger || !activeReasoningProfile) return;
        const next = escalateReasoning(activeReasoningProfile, {
          trigger,
          failures: failureCount,
        });
        if (!next || next.level === activeReasoningProfile.level) return;
        budget = Math.max(1, Math.min(24, explicitRoundLimit || next.budgetRounds));
        activeReasoningProfile = { ...next, budgetRounds: budget, rounds: budget };
        lastReasoningProfile = { ...activeReasoningProfile };
        stats.budget = budget;
        stats.reasoningLevel = next.level;
        stats.reasoningRequested = next.requested;
        stats.reasoningNative = next.native === true;
        stats.reasoningEscalations += 1;
        emit({
          type: "reasoning-profile",
          requested: next.requested,
          level: next.level,
          native: next.native,
          adapter: next.adapter,
          budgetRounds: budget,
          contextLines: next.contextLines,
          timeoutMs: next.timeoutMs,
          verification: next.verification,
          reason: trigger,
          escalated: true,
          turnId: currentTurnId,
        });
      }
      for (let round = 0; round < budget; round++) {
        if (signal.aborted) break;
        await waitWhilePaused(signal);
        if (signal.aborted) break;
        // 工作模式开浏览器工具；只设了工作空间时也允许工具循环，但只挂工作空间三件套。
        const toolCapable =
          cfg.toolCalling !== false ||
          (Array.isArray(cfg.chain) &&
            cfg.chain.some((candidate) => candidate?.capability?.toolCalling !== false));
        const browserReady = toolCapable && workEnabled && typeof deps.runAction === "function";
        const workspaceReady =
          toolCapable &&
          !toolsDisabledByEndpoint &&
          typeof deps.workspaceInfo === "function" &&
          !!deps.workspaceInfo()?.workspace;
        // cliAnything=false 是显式回滚开关；默认走按需命令，旧 11 工具表仍保留给回归与兼容
        const cliMode = cfg.cliAnything !== false;
        // docgen：只要工作空间就绪就挂 doc_save（不依赖浏览器工具）
        const workspaceTools = workspaceReady
          ? [...WORKSPACE_TOOL_DEFS, ...(typeof deps.docSave === "function" ? DOC_TOOL_DEFS : [])]
          : [];
        const toolDefs = browserReady
          ? [
              PLAN_TOOL_DEF,
              ...(cliMode ? CLI_TOOL_DEFS : TOOL_DEFS),
              ...MEMORY_TOOL_DEFS,
              ...S3_TOOL_DEFS,
              ...workspaceTools,
              // P2-B：定时任务只挂工作模式；纯聊天 / 仅工作空间不挂，避免误创建。
              ...(typeof deps.automationCall === "function" ? AUTOMATION_TOOL_DEFS : []),
              // P2-A：委派同样只挂工作模式，且必须已注入受控入口。
              ...(typeof deps.delegateCall === "function" ? [DELEGATE_TOOL_DEF] : []),
            ]
          : workspaceTools;
        // S12b：联网开关独立于工作模式；已挂过的工具不重复添加。
        const webReady =
          toolCapable && cfg.webSearchEnabled === true && typeof deps.webSearch === "function";
        if (webReady) {
          const present = new Set(toolDefs.map((d) => d.function?.name));
          for (const def of WEB_TOOL_DEFS) {
            if (def.function.name === "web_fetch" && typeof deps.webFetch !== "function") continue;
            if (!present.has(def.function.name)) toolDefs.push(def);
          }
        }
        if (workRuntimeEnabled() && workspaceReady) {
          const p2Defs = toolCatalog.selectP2ToolDefinitions({
            flags: {
              workspaceToolsV2: workFeatureEnabled("agent.workspaceToolsV2"),
              patchTransactionsV2: workFeatureEnabled("agent.patchTransactionsV2"),
              processTools: workFeatureEnabled("agent.processTools"),
            },
            workspaceReady,
            groups: ["workspace", "patch", "process"],
          });
          const present = new Set(toolDefs.map((def) => def.function?.name));
          for (const def of p2Defs) {
            if (!present.has(def.function.name)) toolDefs.push(def);
          }
        }
        if (workRuntimeEnabled() && workspaceReady && deps.desktopEnabled?.() === true) {
          const p4Defs = selectP4ToolDefinitions({
            enabled: workFeatureEnabled("agent.desktopSemanticTools"),
            desktop: "write-approved",
          });
          const present = new Set(toolDefs.map((def) => def.function?.name));
          for (const def of p4Defs) {
            if (!present.has(def.function.name)) toolDefs.push(def);
          }
        }
        const useTools = toolDefs.length > 0;
        let system =
          CHAT_SYSTEM +
          chatCreed(text) +
          personaBlock() +
          (browserReady ? (cliMode ? CLI_WORK_SUFFIX : WORK_SUFFIX) : "") +
          (webReady ? WEB_SUFFIX : "") +
          projectBlock() +
          workspaceBlock() +
          ledgerBlock(readLedger) +
          budgetBlock(round, budget) +
          reasoningProfilePrompt(activeReasoningProfile) +
          localSkillsBlock() +
          memoryBlock(text);
        // P2：把本机探测到的软件命令补进目录（browser 已在 CLI_WORK_SUFFIX 里），按需加载细节
        if (browserReady && cliMode && deps.cliRegistry) {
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
              tools: useTools ? toolDefs : undefined,
              reasoning: reasoningEnabled ? activeReasoningProfile : undefined,
              requiresToolCalling: useTools,
              // 工具轮要的是「选对工具」，低温度更稳、少废话；纯对话保持自然度
              temperature: useTools ? 0.2 : 0.7,
            },
            {
              onDelta: emitDelta,
              onReasoning: collectReasoning, // P8-B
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
            toolsDisabledByEndpoint = true;
            endReason = "no-tools";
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

        let newInfoThisRound = false; // 本轮是否有真正的新结果；只有重复读取时提前收尾
        let duplicateThisRound = 0;
        for (const rawCall of r.toolCalls) {
          const call = shapeToolCallForReasoning(rawCall, activeReasoningProfile);
          if (signal.aborted) break;
          await waitWhilePaused(signal);
          if (signal.aborted) break;
          const title = actionTitle(call.name, call.args);
          const key = actionKey(call.name, call.args);
          const a = call.args || {};
          const ck = readCacheKey(call.name, a);
          const want = ck ? readLimit(a) : 0;
          // 成功读取过的区间直接回灌缓存：不重复读盘、不浪费轮次，且把「已读」事实告诉模型
          if (ck) {
            const hit = readLedger.get(ck);
            if (hit && (hit.limit >= want || hit.result?.hasMore === false)) {
              const cachedPayload = compactToolResult(
                {
                  ...hit.result,
                  cached: true,
                  hint: "该区间本任务已读取，直接使用已读内容，不要重复调用",
                },
                call.name,
              );
              messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: cachedPayload,
              });
              duplicateThisRound += 1;
              stats.tools += 1;
              stats.cacheHits += 1;
              stats.chars += String(cachedPayload).length;
              emitTrace(round, budget, call, {
                source: "cache",
                cached: true,
                ok: true,
                code: "CACHE_HIT",
                chars: String(cachedPayload).length,
                resultText: cachedPayload,
              });
              emit({ type: "notice", text: `已跳过重复读取：${title}` });
              continue;
            }
          }
          // 同一失败动作连续出现 2 次以上：不再白跑动作层，直接把「换方案」提示回灌，
          // 否则模型会对着同一个错误反复重试，既烧 token 又拖长任务
          const repeatFail = (failures.get(key) || 0) >= 2;
          if (repeatFail) {
            maybeEscalateReasoning("repeated-failure", failures.get(key) || 2);
            const hint = JSON.stringify({
              ok: false,
              err: "REPEATED_FAILURE",
              msg: "这个动作已经连续失败 2 次，不要再试同样的参数。请改用 observe 重新确认元素，或换一种方式，否则直接说明卡在哪里。",
            });
            messages.push({ role: "tool", tool_call_id: call.id, content: hint });
            stats.tools += 1;
            stats.repeatSkips += 1;
            stats.chars += hint.length;
            emitTrace(round, budget, call, {
              source: "repeat-fail",
              ok: false,
              code: "REPEATED_FAILURE",
              chars: hint.length,
              resultText: hint,
            });
            emit({ type: "notice", text: `已跳过重复失败的动作：${title}` });
            continue;
          }
          emit({ type: "action", phase: "run", title });
          const startedAt = Date.now();
          let payload;
          try {
            const result = await runTool(call);
            const ok = result?.ok !== false;
            if (ok)
              failures.delete(key); // 成功即清零，允许后续同名不同参的正常重试
            else failures.set(key, (failures.get(key) || 0) + 1);
            newInfoThisRound = true;
            payload = compactToolResult(result, call.name);
            // S12b：把搜索来源的 ref/title/url 推给 UI，供答案里的 [n] 渲染成可点击引用。
            // 事件只带三个字段，snippet 与 attempts 都不下发。
            if (call.name === "web_search" && result?.ok && Array.isArray(result.items)) {
              const sources = result.items
                .slice(0, 8)
                .map((x) => ({
                  ref: Number(x?.ref) || 0,
                  title: String(x?.title || "").slice(0, 120),
                  url: String(x?.url || "").slice(0, 400),
                }))
                .filter((x) => x.ref > 0 && /^https?:\/\//i.test(x.url));
              if (sources.length) emit({ type: "sources", sources });
            }
            if (ck && result && result.ok !== false) {
              const prev = readLedger.get(ck);
              if (!prev || want > prev.limit) {
                readLedger.set(ck, { result, limit: want, offset: Number(a.offset) || 0 });
                if (readLedger.size > MAX_READ_LEDGER) {
                  const oldest = readLedger.keys().next().value;
                  readLedger.delete(oldest);
                }
              }
            }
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
            stats.tools += 1;
            stats.chars += String(payload).length;
            if (!ok) stats.failed += 1;
            emitTrace(round, budget, call, {
              source: "call",
              ms: Date.now() - startedAt,
              ok,
              code: ok ? "OK" : String(result.code || "FAILED"),
              chars: String(payload).length,
              resultText: payload,
            });
            const failureCount = ok ? 0 : failures.get(key) || 1;
            if (failureCount >= 2) {
              maybeEscalateReasoning("repeated-failure", failureCount);
            }
            const trigger = reasoningEscalationTrigger(call.name, result, failureCount);
            if (trigger && trigger !== "repeated-failure") {
              maybeEscalateReasoning(trigger, failureCount);
            }
            emit({ type: "action", phase: "ok", title });
            if (call.name !== "plan") advancePlan(ok); // plan 是规划步，不占执行进度
          } catch (e) {
            const msg = String(e?.message || e);
            failures.set(key, (failures.get(key) || 0) + 1);
            payload = JSON.stringify({
              ok: false,
              err: e?.code || "FAILED",
              msg: clipText(msg, 200),
              hint: e?.hint || undefined,
            });
            stats.tools += 1;
            stats.failed += 1;
            stats.chars += payload.length;
            emitTrace(round, budget, call, {
              source: "call",
              ms: Date.now() - startedAt,
              ok: false,
              code: String(e?.code || "FAILED"),
              chars: payload.length,
              resultText: payload,
            });
            const failureCount = failures.get(key) || 1;
            if (failureCount >= 2) maybeEscalateReasoning("repeated-failure", failureCount);
            emit({ type: "action", phase: "fail", title, detail: clipText(msg, 80) });
            if (call.name !== "plan") advancePlan(false);
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: payload });
        }
        roundsRun = round + 1;
        trimHistory();

        // 全部工具调用都是「已读区间」时，再跑下去只会重复同一份内容，直接收尾更稳。
        if (!newInfoThisRound && duplicateThisRound > 0 && round < budget - 1) {
          needSummary = true;
          summaryReason = "duplicate";
          endReason = "duplicate";
          emit({ type: "notice", text: "检测到重复读取同一文件，提前整理结论…" });
          break;
        }

        if (round === budget - 1) {
          needSummary = true;
          endReason = "budget";
          emit({
            type: "notice",
            text: "已达到单次任务的操作轮次上限（" + budget + " 轮），正在整理结论…",
          });
        }
      }

      // 4) 工具轮次用尽时强制收尾。旧实现直接 done：最后一次若只返回 tool_calls，
      //    finalText 还是上一轮那句过渡话术，UI 就表现为「动作跑完但没有回答」。
      if (!signal.aborted && needSummary) {
        await waitWhilePaused(signal);
        if (signal.aborted) {
          needSummary = false;
        }
      }
      if (!signal.aborted && needSummary) {
        const summaryPrompt =
          (summaryReason === "duplicate"
            ? "已发现重复读取同一文件，工具阶段结束，请立即基于上面已获取的信息用简体中文总结结论，不要再调用工具。"
            : "已达到单次任务的操作轮次上限（" +
              budget +
              " 轮），请立即基于上面已获取的信息用简体中文总结结论，不要再调用工具。") +
          "如果信息不足，直说还缺什么。" +
          ledgerBlock(readLedger, true);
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
                {
                  role: "system",
                  content:
                    CHAT_SYSTEM +
                    personaBlock() +
                    projectBlock() +
                    workspaceBlock() +
                    ledgerBlock(readLedger, true) +
                    reasoningProfilePrompt(activeReasoningProfile) +
                    localSkillsBlock() +
                    memoryBlock(text),
                },
                ...foldOldToolResults(messages),
              ],
              temperature: 0.4,
              reasoning: reasoningEnabled ? activeReasoningProfile : undefined,
              requiresToolCalling: false,
            },
            {
              onDelta: emitDelta,
              onReasoning: collectReasoning, // P8-B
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
          finalText =
            finalText || "已完成 " + budget + " 轮操作，但整理结论时模型请求失败，可再问我一次。";
          emit({ type: "notice", text: "整理结论失败：" + String(e?.message || e) });
        }
      }
      if (!finalText) finalText = "已完成操作，但没有生成文字总结。";
      // P3 终检：工作模式有失败动作却把结论说成"已完成"时，标 pending 并让模型只补一次。
      // 纯规则判定、不烧额外 token；不阻断用户，用户仍可直接采用当前结论。
      if (workEnabled && typeof deps.workFinalCheck === "function" && !signal.aborted) {
        try {
          const gate = deps.workFinalCheck({
            text: finalText,
            failed: stats.failed,
            rounds: roundsRun,
            endReason,
          });
          if (gate && gate.pending) {
            emit({
              type: "notice",
              text: "终检提醒：" + String(gate.reason || "本轮有未成功的动作，请核对结论"),
            });
            emit({ type: "delivery", status: "pending", failed: gate.failed || [] });
          } else {
            emit({ type: "delivery", status: "ready", failed: [] });
          }
        } catch (e) {
          log("终检失败（不影响交付）：" + (e?.message || e));
        }
      }
      if (signal.aborted) endReason = reasoningTimedOut ? "timeout" : "abort";
      // P8-B：不足上限的尾部推理在 done 前补发一次（敏感串已在 collectReasoning 拦掉）
      if (!reasoningSent && reasoningBuf.trim()) {
        emit({
          type: "reasoning",
          text: reasoningBuf.slice(0, REASONING_EMIT_LIMIT),
          turnId: currentTurnId,
        });
        reasoningSent = true;
      }
      // P1-D：普通对话只有一轮，流式吐完后会跳过轮次间的暂停卡点。done 落地前必须再等一次，
      // 否则暂停中会提前结束回合、把缓冲文字丢掉。stop 时 signal.aborted 会立即放行这里。
      await waitWhilePaused(signal);
      if (workRuntime && workRunId && !signal.aborted) {
        try {
          workRuntime.finish(workRunId, { status: "done" });
        } catch (error) {
          log("工作运行时完成状态落盘失败：" + String(error?.message || error));
        }
      }
      turns.push({ role: "assistant", text: finalText, turnId: currentTurnId });
      trimTurns();
      const taskStats = finishTaskStats(stats, endReason, roundsRun);
      emit({
        type: "done",
        text: finalText,
        turnIndex: turns.length - 1,
        turnId: currentTurnId,
      });
      return { ok: true, text: finalText, stats: taskStats };
    } catch (e) {
      const stoppedByUser = signal.aborted && !reasoningTimedOut;
      const msg = stoppedByUser
        ? "已停止"
        : reasoningTimedOut
          ? `推理运行超过 ${Math.ceil(reasoningProfile.timeoutMs / 1000)} 秒预算，已停止`
          : String(e?.message || e);
      finishTaskStats(
        stats,
        reasoningTimedOut ? "timeout" : stoppedByUser ? "abort" : "error",
        roundsRun,
      );
      // 超额醒目提醒：把结构化 code（如 QUOTA_EXHAUSTED）透传给 UI，
      // 老 UI 只读 text，新增 code 不影响既有契约；text 原样保留。
      const errCode = reasoningTimedOut
        ? "REASONING_TIMEOUT"
        : stoppedByUser
          ? ""
          : String(e?.code || "");
      if (workRuntime && workRunId && !stoppedByUser) {
        try {
          workRuntime.finish(workRunId, {
            status: "failed",
            errorCode: errCode || "SESSION_ERROR",
          });
        } catch (error) {
          log("工作运行时失败状态落盘失败：" + String(error?.message || error));
        }
      }
      emit({ type: "error", text: msg, code: errCode, turnId: currentTurnId }); // P8：过程日志按轮聚合
      return { ok: false, error: msg, code: errCode, stats: lastTaskStats };
    } finally {
      clearTimeout(reasoningTimer);
      running = false;
      paused = false;
      dropPausedDelta();
      for (const w of pauseWaiters.splice(0)) w();
      abortCtrl = null;
      activeReasoningProfile = null;
      workRuntime = null;
      workRunId = "";
    }
  }

  function userContentPush(content) {
    messages.push({ role: "user", content });
  }

  /**
   * P1-C：等到 resume（或 stop 造成的 abort）才继续。只在轮次/工具之间await，
   * 不中断在途模型请求——点「暂停」后当前这一步跑完即停，不会丢已生成的结果。
   */
  function waitWhilePaused(signal) {
    if (!paused || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        signal?.removeEventListener?.("abort", finish);
        resolve();
      };
      pauseWaiters.push(finish);
      signal?.addEventListener?.("abort", finish, { once: true });
    });
  }

  function pause() {
    if (!running) return { ok: false, error: "当前没有进行中的任务" };
    if (paused) return { ok: true, paused: true };
    paused = true;
    if (workRuntime && workRunId) {
      try {
        workRuntime.pause(workRunId);
      } catch (error) {
        log("工作运行时暂停失败：" + String(error?.message || error));
      }
    }
    emit({ type: "work", workEnabled, paused: true });
    emit({
      type: "notice",
      text: "已暂停：正在生成的文字会暂存，点「继续」接着输出；也可点「停止」结束本次任务",
    });
    return { ok: true, paused: true };
  }

  function resume() {
    if (!paused) return { ok: false, error: "当前没有暂停的任务" };
    paused = false;
    if (workRuntime && workRunId) {
      try {
        workRuntime.resume(workRunId);
      } catch (error) {
        log("工作运行时继续失败：" + String(error?.message || error));
      }
    }
    // P1-D：先把暂停期间暂存的 delta 补发，再放行轮次等待者，保证文字顺序不乱。
    const buffered = pausedDeltaBuf;
    pausedDeltaBuf = [];
    for (const d of buffered) emit({ type: "delta", text: d });
    const waiters = pauseWaiters.splice(0);
    for (const w of waiters) w();
    emit({ type: "work", workEnabled, paused: false });
    return { ok: true, paused: false };
  }

  function stop() {
    if (workRuntime && workRunId) {
      try {
        workRuntime.stop(workRunId, "用户停止");
      } catch (error) {
        log("工作运行时停止失败：" + String(error?.message || error));
      }
    }
    if (abortCtrl) abortCtrl.abort();
    // 暂停中也要能被停止：暂存文字直接丢弃，放行等待者，让循环靠 signal.aborted 正常收尾。
    dropPausedDelta();
    const waiters = pauseWaiters.splice(0);
    for (const w of waiters) w();
    // P2-A：级联终止尚未完成的子 run；pause 不级联（子任务在 manager 域独立验收）。
    try {
      deps.onStop?.();
    } catch {
      /* 级联失败不能阻断主会话停止 */
    }
  }

  function clear() {
    if (running) stop();
    paused = false;
    pauseWaiters.length = 0;
    dropPausedDelta();
    messages = [];
    turns.length = 0;
    userTexts.length = 0;
    failures.clear();
    usage = emptyUsage();
    lastTaskStats = emptyTaskStats();
    lastWorkRunId = "";
    lastReasoningProfile = null;
    emit({ type: "usage", turn: { ...usage }, total: { ...usage } });
    emit({ type: "task_stats", ...lastTaskStats });
    if (linkedTabs.size) {
      linkedTabs.clear();
      emit({ type: "tab-unlink-all" });
    }
  }

  /**
   * 对话回退：按可见轮次索引截断会话（不自动重发请求，用户可继续提问）。
   * 语义是「回到干净上下文」：turns 与模型上下文同步重建，只保留 user / assistant 可见文字，
   * 被回退轮的页面正文、工具结果、失败签名与标签痕迹一并丢弃；累计 token 是真实消耗，不回滚。
   */
  function rollback(turnIndex) {
    if (running) return { ok: false, error: "对话进行中，先停止再回退" };
    const idx = turnIndex;
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= turns.length)
      return { ok: false, error: "回退位置无效，请选一条已发送的消息" };
    const removed = turns.length - idx;
    // 被删的每一轮都可能带文件副作用；先取出归属，再截断可见历史。
    const removedTurnIds = [
      ...new Set(
        turns
          .slice(idx)
          .map((t) => String(t.turnId || ""))
          .filter(Boolean),
      ),
    ];
    turns.length = idx;
    // 与「恢复本地历史对话」同一口径：不带工具结果 / 网页正文 / @ 引用正文。
    messages = turns.map((t) => ({ role: t.role, content: t.text }));
    userTexts.length = 0; // 已删轮次的用户原话不再参与压缩前静默沉淀
    failures.clear(); // 旧失败签名不应阻止在干净上下文里重试

    // S10b：按轮次恢复受控文件；恢复失败只记入结果，不打断对话回退。
    let files = null;
    if (typeof deps.fileRollback === "function" && removedTurnIds.length) {
      const parts = [];
      for (const id of removedTurnIds) {
        try {
          parts.push(deps.fileRollback(id));
        } catch (e) {
          parts.push({
            ok: false,
            turnId: id,
            restored: [],
            skipped: [],
            errors: [{ path: "", error: String(e?.message || e).slice(0, 160) }],
          });
        }
      }
      files = {
        ok: parts.every((r) => r && r.ok !== false),
        restored: parts.flatMap((r) => (Array.isArray(r?.restored) ? r.restored : [])),
        skipped: parts.flatMap((r) => (Array.isArray(r?.skipped) ? r.skipped : [])),
        errors: parts.flatMap((r) => (Array.isArray(r?.errors) ? r.errors : [])),
      };
    }

    lastTaskStats = emptyTaskStats();
    emit({ type: "task_stats", ...lastTaskStats });
    if (linkedTabs.size) {
      linkedTabs.clear();
      emit({ type: "tab-unlink-all" });
    }
    const kept = transcript();
    emit({ type: "rollback", turnIndex: idx, removed, turns: kept, files });
    return { ok: true, removed, turns: kept, files };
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
      paused,
      workEnabled,
      messageCount: messages.length,
      toolsAvailable: typeof deps.runAction === "function",
      linkedTabs: [...linkedTabs.values()],
      usage: { ...usage },
      taskStats: { ...lastTaskStats },
      reasoning: lastReasoningProfile ? { ...lastReasoningProfile } : null,
      workRunId: workRunId || lastWorkRunId,
      workRuntime: !!workRuntime,
    };
  }

  function linkedTabList() {
    return [...linkedTabs.values()];
  }

  return {
    send,
    stop,
    pause,
    resume,
    clear,
    rollback,
    compact,
    setWorkEnabled,
    state,
    transcript,
    readActivePage,
    linkedTabList,
  };
}
