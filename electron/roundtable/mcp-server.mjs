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
 *   MB_RT_TOKEN        桥连接令牌（必填，默认发言令牌）
 *   MB_RT_ADMIN_TOKEN  管理令牌（仅建群 / 启停 / 暂停恢复 / 用户插话需要；缺省时沿用 MB_RT_TOKEN）
 *   MB_RT_JOIN_TOKEN   本 Agent 的嘉宾令牌（发言时用，也可在工具参数里传）
 */
import readline from "node:readline";
import { discoverUrl } from "./discovery.mjs";

/**
 * 圆桌桥地址发现
 *
 * 浏览器每次「开启协作」都可能换端口：默认 17861，被占用时退回系统分配的临时端口。
 * 因此不能在启动时把地址钉死——首次解析之后，一旦请求连不上（ECONNREFUSED），
 * 重新读一遍连接信息文件再重试。规则集中在 discovery.mjs，与自检共用。
 */
const ENV_URL = String(process.env.MB_RT_URL || "").replace(/\/+$/, "");
let URL_BASE = ENV_URL || discoverUrl();

/**
 * 重新发现桥地址：连不上时调用。
 * 显式给了 MB_RT_URL 就尊重它，不擅自改用户配置；否则重读连接信息文件。
 * 返回 true 表示地址确实变了（值得重试一次）。
 */
function relocate() {
  if (ENV_URL) return false;
  const next = discoverUrl();
  if (next === URL_BASE) return false;
  URL_BASE = next;
  return true;
}

/**
 * 桥请求：连接层失败（端口变了 / 桥重启）时重新发现地址并重试一次。
 * 桥重启会重新签发令牌，所以重试仍可能 401——那是令牌问题，交给调用方报错，
 * 不在这里无限重试。
 */
async function hubFetch(path, init = {}) {
  try {
    return await fetch(URL_BASE + path, init);
  } catch (e) {
    if (!relocate()) throw e;
    return await fetch(URL_BASE + path, init);
  }
}
const TOKEN = String(process.env.MB_RT_TOKEN || "");
const ADMIN_TOKEN = String(process.env.MB_RT_ADMIN_TOKEN || TOKEN);
const JOIN_TOKEN = String(process.env.MB_RT_JOIN_TOKEN || "");
const DEFAULT_GROUP = String(process.env.MB_RT_GROUP || "");

/** 只推送协作语义事件；delta / message 之类高频事件留给 UI，不刷屏 Agent */
const NOTIFY_EVENTS = new Set([
  "ready",
  "started",
  "turn",
  "paused",
  "resumed",
  "stopped",
  "finished",
]);
let streamController = null;

/** 订阅回环桥 SSE，转成 MCP logging 通知；断线自动重连（退出时停止） */
async function startEventStream() {
  if (streamController) return;
  streamController = new AbortController();
  while (!streamController.signal.aborted) {
    try {
      const res = await hubFetch("/events", {
        headers: { "X-MB-Roundtable-Token": TOKEN },
        signal: streamController.signal,
      });
      if (!res.ok || !res.body) throw new Error("SSE " + res.status);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!streamController.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let split;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          let type = "";
          let data = "";
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event: ")) type = line.slice(7);
            else if (line.startsWith("data: ")) data += line.slice(6);
          }
          if (!type || !data || !NOTIFY_EVENTS.has(type)) continue;
          try {
            const payload = JSON.parse(data);
            if (DEFAULT_GROUP && payload.groupId && payload.groupId !== DEFAULT_GROUP) continue;
            send({
              jsonrpc: "2.0",
              method: "notifications/message",
              params: {
                level: "info",
                logger: "mini-browser-roundtable",
                data: { ...payload, event: type },
              },
            });
          } catch {}
        }
      }
    } catch {
      /* 断线/关闭都走下面的退避重连；abort 时循环自然退出 */
    }
    if (!streamController.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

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
        idempotencyKey: {
          type: "string",
          description: "可选；网络重试时复用同一个键，避免重复发言",
        },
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
    name: "roundtable_pause",
    description: "暂停当前汇报并保存断点；恢复前不会继续邀请下一位嘉宾。",
    inputSchema: { type: "object", properties: { group: GROUP_PROP } },
  },
  {
    name: "roundtable_resume",
    description: "从暂停断点继续汇报；浏览器重启后也可用它续跑未完成的群。",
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
        idempotencyKey: {
          type: "string",
          description: "可选；网络重试时复用同一个键，避免重复汇报",
        },
      },
      required: ["project", "content"],
    },
  },
  {
    name: "roundtable_tasks",
    description: "查看项目群的任务看板：待认领 / 进行中 / 待验收 / 已验收。",
    inputSchema: { type: "object", properties: { group: GROUP_PROP } },
  },
  {
    name: "roundtable_task",
    description:
      "任务协作：create 建任务，claim 认领，complete 完工（汇报里带 taskId 也会自动完工），accept/reject 由主持人验收或驳回。",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "claim", "complete", "accept", "reject"],
          description: "要执行的动作",
        },
        taskId: { type: "string", description: "任务 ID（create 之外必填）" },
        title: { type: "string", description: "create 时的任务标题" },
        project: { type: "string", description: "任务所属项目（可选）" },
        name: { type: "string", description: "你的署名，用于认领 / 完工" },
        token: { type: "string", description: "join 返回的嘉宾令牌（可选）" },
        artifact: { type: "string", description: "产物路径或链接（可选）" },
        note: { type: "string", description: "补充说明 / 验收意见（可选）" },
        group: GROUP_PROP,
      },
      required: ["action"],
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

/** 这些写操作会改变协作结构，必须用管理令牌；读/发言只用发言令牌即可 */
const ADMIN_PATHS = new Set([
  "/groups",
  "/groups/switch",
  "/start",
  "/stop",
  "/pause",
  "/resume",
  "/message",
  "/token",
]);

async function callHub(path, body, group, forceAdmin = false) {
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
  const plainPath = path.split("?")[0];
  const useAdmin = hasBody && (forceAdmin || ADMIN_PATHS.has(plainPath));
  const auth = useAdmin ? ADMIN_TOKEN : TOKEN;
  if (!auth) throw new Error("该操作需要 MB_RT_ADMIN_TOKEN：请从浏览器圆桌面板重新复制接入信息");
  const res = await hubFetch(url, {
    method: hasBody ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-MB-Roundtable-Token": auth },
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
      return callHub("/say", {
        token: a.token || JOIN_TOKEN,
        text: a.text,
        group: a.group,
        idempotencyKey: a.idempotencyKey,
      });
    case "roundtable_start":
      return callHub("/start", { topic: a.topic, rounds: a.rounds, group: a.group });
    // /stop 在桥上只接受 POST；callHub 靠 body 判方法，传空对象强制 POST（不传会走 GET 被 405 拒绝）
    case "roundtable_stop":
      return callHub("/stop", { group: a.group });
    case "roundtable_pause":
      return callHub("/pause", { group: a.group });
    case "roundtable_resume":
      return callHub("/resume", { group: a.group });
    case "roundtable_report":
      return callHub("/report", {
        project: a.project,
        content: a.content,
        name: a.name,
        role: a.role,
        group: a.group,
        idempotencyKey: a.idempotencyKey,
      });
    case "roundtable_tasks":
      return callHub("/tasks", null, a.group);
    case "roundtable_task": {
      const adminOnly = a.action === "accept" || a.action === "reject";
      return callHub(
        "/task",
        {
          action: a.action,
          taskId: a.taskId,
          title: a.title,
          project: a.project,
          name: a.name,
          token: a.token || JOIN_TOKEN,
          artifact: a.artifact,
          note: a.note,
          group: a.group,
        },
        a.group,
        adminOnly,
      );
    }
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
          capabilities: { tools: {}, logging: {} },
          serverInfo: { name: "mini-browser-roundtable", version: "1.0.0" },
        };
        // 握手后订阅事件：外部 Agent 收到通知即可发言，不必高频轮询 /state
        void startEventStream();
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
rl.on("close", () => {
  streamController?.abort();
  process.exit(0);
});
