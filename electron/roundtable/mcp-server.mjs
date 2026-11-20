#!/usr/bin/env node
/**
 * 多 AI 圆桌 · MCP stdio 服务
 *
 * 给 WorkBuddy / Trae 等支持 MCP 的桌面智能体用。配置示例见
 * engine.connectText() 的「方式 A」。本进程只做 JSON-RPC 转发，
 * 真正的状态与权限都在 Electron 主进程的圆桌内核 / 回环桥里。
 *
 * 环境变量：
 *   MB_RT_URL          圆桌桥地址（默认自动从连接信息文件发现）
 *   MB_RT_TOKEN        桥连接令牌（必填）
 *   MB_RT_JOIN_TOKEN   本 Agent 的嘉宾令牌（发言时用，也可在工具参数里传）
 */
import readline from "node:readline";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function discoverUrl() {
  const candidates = [
    process.env.OMNIBOX_RT_USERDATA,
    join(homedir(), "AppData", "Roaming", "omnibox-queryparser"),
    join(homedir(), ".config", "omnibox-queryparser"),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      const p = join(dir, "roundtable-hub.json");
      if (!existsSync(p)) continue;
      const info = JSON.parse(readFileSync(p, "utf8"));
      if (info?.enabled && info?.baseUrl) return info.baseUrl;
    } catch {}
  }
  return "http://127.0.0.1:17861";
}

const URL_BASE = String(process.env.MB_RT_URL || discoverUrl()).replace(/\/+$/, "");
const TOKEN = String(process.env.MB_RT_TOKEN || "");
const JOIN_TOKEN = String(process.env.MB_RT_JOIN_TOKEN || "");
const DEFAULT_GROUP = String(process.env.MB_RT_GROUP || "");

const GROUP_PROP = {
  type: "string",
  description: "目标项目群 ID；不传则用 MB_RT_GROUP 或当前群。先用 roundtable_groups 查看列表。",
};

const TOOLS = [
  {
    name: "roundtable_groups",
    description: "列出全部工作项目群（ID、名称、成员数、是否当前群）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "roundtable_group_create",
    description: "新建一个工作项目群，每个工作项目用独立的群聊接入本地 Agent。新群会成为当前群。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "群名称，例如：毕设论文协作群" },
        topic: { type: "string", description: "群主题（可选，默认同群名称）" },
      },
      required: ["name"],
    },
  },
  {
    name: "roundtable_group_switch",
    description: "切换当前项目群（影响不显式传 group 的工具调用）。",
    inputSchema: {
      type: "object",
      properties: { groupId: { type: "string", description: "目标群 ID" } },
      required: ["groupId"],
    },
  },
  {
    name: "roundtable_state",
    description: "查看项目群状态：是否进行中、轮次、群成员、正在等谁发言。",
    inputSchema: { type: "object", properties: { group: GROUP_PROP } },
  },
  {
    name: "roundtable_transcript",
    description: "读取指定项目群的发言记录（含主持人与错误信息）。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "返回最近多少条，默认 30" },
        group: GROUP_PROP,
      },
    },
  },
  {
    name: "roundtable_join",
    description:
      "加入指定项目群成为成员。名称和职务必填，会显示在微信式群成员列表里；返回只属于你的发言令牌。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "群名片：展示给其他成员的名字" },
        role: { type: "string", description: "群名片：职务 / 身份定位，例如：代码审查" },
        hint: { type: "string", description: "发言风格要求（可选）" },
        group: GROUP_PROP,
      },
      required: ["name", "role"],
    },
  },
  {
    name: "roundtable_profile",
    description:
      "修改本 Agent 在群里的名片（名称 / 职务 / 风格）。用 join 返回的令牌鉴权，无需连接令牌之外的权限。",
    inputSchema: {
      type: "object",
      properties: {
        token: {
          type: "string",
          description: "join 返回的嘉宾令牌（可选，默认 MB_RT_JOIN_TOKEN）",
        },
        name: { type: "string", description: "新的展示名" },
        role: { type: "string", description: "新的职务 / 身份定位" },
        hint: { type: "string", description: "新的发言风格" },
        group: GROUP_PROP,
      },
      required: [],
    },
  },
  {
    name: "roundtable_say",
    description: "轮到你时在指定项目群发言。未传 token 则使用环境变量 MB_RT_JOIN_TOKEN。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "你的发言内容" },
        token: { type: "string", description: "join 返回的嘉宾令牌（可选）" },
        group: GROUP_PROP,
      },
      required: ["text"],
    },
  },
  {
    name: "roundtable_start",
    description: "用当前成员名单开始指定项目群的一轮汇报。",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "讨论主题" },
        rounds: { type: "number", description: "轮数 1-5，默认 2" },
        group: GROUP_PROP,
      },
      required: ["topic"],
    },
  },
  {
    name: "roundtable_stop",
    description: "停止指定项目群当前汇报。",
    inputSchema: { type: "object", properties: { group: GROUP_PROP } },
  },
  {
    name: "roundtable_report",
    description:
      "干完活主动向指定项目群汇报成果。不占用发言轮次，随时可调用；没有实质进展会被拒绝。",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "完成的项目名" },
        content: { type: "string", description: "完成的工作内容介绍，一句话说清做了什么" },
        name: { type: "string", description: "你的署名，默认「外部 Agent」" },
        role: { type: "string", description: "你的职务（可选，便于群里识别）" },
        group: GROUP_PROP,
      },
      required: ["project", "content"],
    },
  },
  {
    name: "roundtable_message",
    description: "以用户身份在指定项目群插话，写入记录（不占成员发言轮次）。",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, group: GROUP_PROP },
      required: ["text"],
    },
  },
];

async function callHub(path, body, group) {
  if (!TOKEN) throw new Error("缺少 MB_RT_TOKEN：请先从浏览器圆桌面板复制接入信息");
  const targetGroup = String(group || DEFAULT_GROUP || "");
  // GET 用 query 传群；POST 用 body 传群（body 即使是 {} 也必须保留，/stop 只收 POST）
  const url =
    targetGroup && !body
      ? path + (path.includes("?") ? "&" : "?") + "group=" + encodeURIComponent(targetGroup)
      : path;
  const payload = body ? { ...body } : {};
  if (targetGroup) payload.group = targetGroup;
  const hasBody = !!body;
  const res = await fetch(URL_BASE + url, {
    method: hasBody ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-MB-Roundtable-Token": TOKEN },
    body: hasBody ? JSON.stringify(payload) : undefined,
  });
  const raw = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { raw };
  }
  if (!res.ok) throw new Error(parsed?.error || "HTTP " + res.status);
  return parsed;
}

async function callTool(name, args) {
  const a = args || {};
  switch (name) {
    case "roundtable_groups":
      return callHub("/groups");
    case "roundtable_group_create":
      return callHub("/groups", { name: a.name, topic: a.topic });
    case "roundtable_group_switch":
      return callHub("/groups/switch", { groupId: a.groupId });
    case "roundtable_state":
      return callHub("/state", null, a.group);
    case "roundtable_transcript":
      return callHub("/transcript?limit=" + (Number(a.limit) || 30), null, a.group);
    case "roundtable_join":
      return callHub("/join", { name: a.name, role: a.role, hint: a.hint, group: a.group });
    case "roundtable_profile":
      return callHub("/profile", {
        token: a.token || JOIN_TOKEN,
        name: a.name,
        role: a.role,
        hint: a.hint,
        group: a.group,
      });
    case "roundtable_say":
      return callHub("/say", { token: a.token || JOIN_TOKEN, text: a.text, group: a.group });
    case "roundtable_start":
      return callHub("/start", { topic: a.topic, rounds: a.rounds, group: a.group });
    // /stop 在桥上只接受 POST；callHub 靠 body 判方法，传空对象强制 POST（不传会走 GET 被 405 拒绝）
    case "roundtable_stop":
      return callHub("/stop", { group: a.group });
    case "roundtable_report":
      return callHub("/report", {
        project: a.project,
        content: a.content,
        name: a.name,
        role: a.role,
        group: a.group,
      });
    case "roundtable_message":
      return callHub("/message", { text: a.text, group: a.group });
    default:
      throw new Error("未知工具：" + name);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function dispatch(line) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  if (req.jsonrpc !== "2.0") return;
  const id = req.id;
  const notify = id === undefined || id === null;

  try {
    let result;
    switch (req.method) {
      case "initialize":
        result = {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "mini-browser-roundtable", version: "1.0.0" },
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: TOOLS };
        break;
      case "tools/call": {
        const r = await callTool(req.params?.name, req.params?.arguments);
        result = { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
        break;
      }
      default:
        if (!notify)
          send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
        return;
    }
    if (!notify) send({ jsonrpc: "2.0", id, result });
  } catch (e) {
    if (!notify) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: "调用失败：" + String(e?.message || e) }],
          isError: true,
        },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (line.trim()) void dispatch(line);
});
rl.on("close", () => process.exit(0));
