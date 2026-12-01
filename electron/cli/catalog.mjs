/**
 * CLI-Anything · 紧凑命令目录（P1：仅 browser）
 *
 * 模型每轮只收到这份短目录 + 4 个通用工具；完整签名用 cli_help(topic)
 * 按需取，不再随每轮重发。浏览器命令全部映射到已有语义动作层，
 * 工作模式不提供截图，也不让模型猜屏幕坐标。
 */
import { ACTION_SIGS, BROWSER_ACTIONS } from "../agent/language.mjs";

/**
 * 工作模式永不暴露：截图、任意脚本执行，以及学术动作。
 * scholar.* 由 AI 驾驶模式的本地控制桥直接执行（走 agentActions.run），
 * 不经过 CLI 的 browser 命令映射；列进 CLI 目录会误导模型以为 cli_run 能调用。
 */
export const CLI_BLOCKED = new Set([
  "screenshot",
  "eval",
  "scholar.search",
  "scholar.open",
  "scholar.save",
]);

const SIGS = BROWSER_ACTIONS.filter((a) => !CLI_BLOCKED.has(a))
  .map((a) => ACTION_SIGS[a])
  .filter(Boolean);

const RULES = [
  "cli_help(topic) 取签名",
  "cli_run(cmd) 执行 browser 命令",
  "cli_batch(steps[]) 顺序执行，from 引用上一步",
  "cli_result(id/moreId) 分页长结果",
];

export const CLI_TOOL_NAMES = new Set(["cli_help", "cli_run", "cli_batch", "cli_result"]);

/**
 * 注入 system 的极简目录：字符预算目标 ≤500。
 * 不传 installedApps 时只有 browser（P1 行为不变）；P2 把已探测到的本机 app 附上，
 * 每条只列 id + 命令名，体积仍可控。
 */
export function compactCatalog(installedApps = null) {
  const apps = [{ id: "browser", sigs: SIGS.join(" ") }];
  if (Array.isArray(installedApps)) {
    for (const a of installedApps) {
      if (!a || a.id === "browser" || !a.commands) continue;
      const cmds = Object.keys(a.commands)
        .filter((c) => !CLI_BLOCKED.has(c))
        .join(" ");
      if (cmds) apps.push({ id: a.id, cmds });
    }
  }
  return { apps, rules: RULES };
}

/**
 * 按需帮助：只展开一个主题。installedApps 可选，P2 用它展开本机已安装软件；
 * 不传时保持 P1 行为（只认 apps / browser），未知主题仍给 UNKNOWN_TOPIC。
 */
export function helpFor(topic = "apps", installedApps = null) {
  const t = String(topic || "apps").toLowerCase();
  const list = Array.isArray(installedApps) ? installedApps : [];
  if (t !== "apps" && t !== "browser") {
    const local = list.find((a) => a && (a.id === t || (a.aliases || []).includes(t)));
    if (!local) {
      return {
        ok: false,
        code: "UNKNOWN_TOPIC",
        msg: "未知主题：" + t,
        hint: "cli_help({topic:'apps'})",
      };
    }
    const cmds = Object.keys(local.commands || {})
      .filter((c) => !CLI_BLOCKED.has(c))
      .map((c) => c + (local.commands[c].refArg ? " @文件" : ""))
      .join(" ");
    return {
      ok: true,
      topic: local.id,
      app: { id: local.id, label: local.label, cmds },
      mutating: Object.keys(local.commands || {}).filter((c) => local.commands[c].mutating),
      rules: RULES,
      note: "写操作会进入待确认，需用户在面板确认；模型不能自行确认。",
    };
  }
  const apps = [{ id: "browser", sigs: SIGS.join(" ") }];
  for (const a of list) {
    if (!a || a.id === "browser" || !a.commands) continue;
    const cmds = Object.keys(a.commands)
      .filter((c) => !CLI_BLOCKED.has(c))
      .join(" ");
    if (cmds) apps.push({ id: a.id, label: a.label, cmds });
  }
  return {
    ok: true,
    topic: t,
    apps,
    rules: RULES,
    examples: [
      "browser goto https://example.com",
      "browser snap 20",
      "browser click 3",
      "browser read 2000",
    ],
  };
}

/** 4 个通用工具：体积目标 ≤600 字符，细节全靠 help 按需加载 */
export const CLI_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "cli_help",
      description: "取命令签名",
      parameters: {
        type: "object",
        properties: { topic: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cli_run",
      description: "执行单条命令",
      parameters: {
        type: "object",
        properties: { cmd: { type: "string" } },
        required: ["cmd"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cli_batch",
      description: "按序执行步骤[{cmd,id,from}]，from=@prev",
      parameters: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            description: "命令串或 {cmd,id,from} 对象",
            items: {},
          },
        },
        required: ["steps"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cli_result",
      description: "分页取结果",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        },
        required: ["id"],
      },
    },
  },
];
