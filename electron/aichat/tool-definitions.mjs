/**
 * ?? AI ?? ? ????????
 *
 * ?? Session ??????????????schema ??????????
 * ???????????????????????? schema?
 */
import { CLI_TOOL_DEFS, CLI_TOOL_NAMES } from "../cli/catalog.mjs";
import { AUTOMATION_TOOL_DEFS, AUTOMATION_TOOL_NAMES } from "./automation-tools.mjs";

export { AUTOMATION_TOOL_DEFS, AUTOMATION_TOOL_NAMES, CLI_TOOL_DEFS, CLI_TOOL_NAMES };
export {
  P2_PATCH_TOOL_DEFS,
  P2_PROCESS_TOOL_DEFS,
  P2_TOOL_DEFS,
  P2_WORKSPACE_TOOL_DEFS,
  selectP2ToolDefinitions,
} from "./p2-tool-definitions.mjs";

/** P2-A：单一委派工具（start/status/stop），避免工作模式工具表膨胀 */
export const DELEGATE_TOOL_DEF = {
  type: "function",
  function: {
    name: "delegate",
    description: "把子目标派给本机项目群执行；启动需用户确认，只回结构化摘要，不回子模型工具调用。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "status", "stop"] },
        goal: { type: "string", description: "子目标，不超过 300 字" },
        runId: { type: "string", description: "status/stop 时使用" },
        role: { type: "string", description: "可选：期望执行角色名（仅展示，不指定执行目标）" },
        reason: { type: "string", description: "stop 原因" },
      },
      required: ["action"],
    },
  },
};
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
 * P1-A 结构化计划：多步任务开始时先列出步骤，UI 渲染成可见清单。
 * 只读——只记录计划并推事件，不执行任何浏览器动作；参数有上限，防止一次计划撑爆上下文。
 */
export const PLAN_TOOL_DEF = {
  type: "function",
  function: {
    name: "plan",
    description: "多步任务开始时先列出步骤（最多6步，每步≤60字）；只记录计划，不执行操作",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: { type: "string", description: "一个步骤" },
          description: "按顺序的步骤列表，最多6条",
        },
      },
      required: ["steps"],
    },
  },
};
export const PLAN_TOOL_NAMES = new Set(["plan"]);
export const PLAN_MAX_STEPS = 6;
export const PLAN_STEP_CHARS = 60;

/**
 * P1-B 浏览器写动作风险判定（纯函数，便于自检）。
 * 只有 click / type_text 这类"写类"动作才可能被拦；判定只针对元素文字 / 选择器 / 输入值，
 * 命中提交 / 支付 / 登录 / 删除等高风险词时返回 needConfirm=true，由接线层投递到统一确认闸。
 * press 没有元素文字，不判风险（避免每次回车都打断）；navigate/read/scroll 等只读动作不判。
 * 大小写不敏感，中英文都覆盖；词表有限且固定，不读外部输入做动态正则。
 */
const RISK_WORDS = [
  "提交",
  "支付",
  "付款",
  "下单",
  "购买",
  "登录",
  "登陆",
  "注册",
  "删除",
  "注销",
  "确认订单",
  "立即购买",
  "确认支付",
  "submit",
  "pay",
  "checkout",
  "sign in",
  "signin",
  "log in",
  "login",
  "delete",
  "remove",
  "confirm order",
  "place order",
];
export const BROWSER_WRITE_TOOLS = new Set(["click", "type_text"]);
export function classifyBrowserRisk(name, args = {}) {
  if (!BROWSER_WRITE_TOOLS.has(String(name)))
    return { needConfirm: false, tool: String(name), word: "" };
  const hay = [args.text, args.value, args.selector]
    .filter((x) => typeof x === "string")
    .join(" ")
    .toLowerCase();
  for (const w of RISK_WORDS) {
    if (hay.includes(w)) return { needConfirm: true, tool: String(name), word: w };
  }
  return { needConfirm: false, tool: String(name), word: "" };
}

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
          engine: { type: "string", enum: ["bing", "baidu", "so360"], description: "默认 bing" },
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
      description: "提交单文件 unified diff 预览；只生成预览并进入人工确认闸，模型不能自行写入",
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

/**
 * S12b 联网工具：与「工作模式」解耦，由 UI 上独立的联网开关控制。
 * web_search 与 S3 的同名工具共用分发/回灌；web_fetch 只在这里出现。
 */
export const WEB_TOOL_DEFS = [
  S3_TOOL_DEFS[0],
  {
    type: "function",
    function: {
      name: "web_fetch",
      description:
        "按 URL 抓取一个公网页面的正文纯文本；只读，先 web_search 拿到链接再按需抓，不要抓全部结果",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "来自 web_search 的 https/http 链接" },
          maxChars: { type: "number", description: "正文上限，默认 6000，最高 6000" },
        },
        required: ["url"],
      },
    },
  },
];

export const WEB_TOOL_NAMES = new Set(["web_search", "web_fetch"]);

/**
 * S6 工作空间工具：只在用户显式选过文件夹后挂载。
 * 三步流程写进 description 本身——模型选工具时就先定位再读，不靠长提示词兜底。
 */
export const WORKSPACE_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "workspace_search",
      description:
        "在工作空间文件名索引里按关键词定位文件；只读，结果含 score 与 why 命中原因，优先读精确命中的那条",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "文件名或路径关键词，空格分隔多个词" },
          limit: { type: "number", description: "最多几条，默认 40，上限 40" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_list",
      description: "列出工作空间某目录的直接子项；只读，用来按目录结构找文件",
      parameters: {
        type: "object",
        properties: {
          dir: { type: "string", description: "相对工作空间的目录，留空表示根目录" },
          limit: { type: "number", description: "最多几条，默认 80，上限 80" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workspace_read",
      description:
        "分块读取工作空间内一个文本文件；路径必须来自 search/list，hasMore 时用 nextOffset 续读",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作空间内的相对路径" },
          offset: { type: "number", description: "起始字符位置，默认 0" },
          limit: { type: "number", description: "本次最多字符数，默认 3600，上限 3600" },
        },
        required: ["path"],
      },
    },
  },
];

export const WORKSPACE_TOOL_NAMES = new Set([
  "workspace_search",
  "workspace_list",
  "workspace_read",
]);

/** docgen：把正文写成工作空间里的 md / docx / pdf；写盘只经主进程服务层 */
export const DOC_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "doc_save",
      description:
        "把内容保存为本地文档（md/docx/pdf/xlsx/pptx）到工作空间；不覆盖同名文件。内容用 Markdown 写，title 作文件名；xlsx 取 Markdown 表格，pptx 取标题与列表。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "文档标题与文件名" },
          content: { type: "string", description: "Markdown 正文" },
          format: {
            type: "string",
            enum: ["md", "docx", "pdf", "xlsx", "pptx"],
            description: "默认 md",
          },
          tags: { type: "array", items: { type: "string" }, description: "可选参考来源" },
        },
        required: ["title", "content"],
      },
    },
  },
];

export const DOC_TOOL_NAMES = new Set(["doc_save"]);
