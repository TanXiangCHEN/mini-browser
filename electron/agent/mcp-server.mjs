#!/usr/bin/env node
/**
 * AI 驾驶模式 · MCP 桌面工具服务（stdio）
 *
 * 作用：让支持 MCP 的桌面 Agent（WorkBuddy / Trae / Claude 等）在 `tools/list` 里
 * **直接发现**三个桌面工具，不必自己拼 HTTP。
 *
 *   desktop_status    只读：桌面开关、允许清单、排队与审计计数
 *   desktop_notepad   写：在隔离临时文件写入→回读→保存→磁盘核对（提交后只返回 pending）
 *   desktop_result    只读：按 id 读取已提交动作的终态
 *
 * 为什么只有三个：
 *   - 这三个覆盖「先看能不能用 → 提交 → 取结果」的完整闭环；
 *   - `desktop.windows` / `desktop.explorer` 仍可用 `POST /act` 调用，避免工具表噪音。
 *
 * 安全边界（与 bridge / controller 完全一致，本进程不新增任何权限）：
 *   1. 本进程只是 HTTP 转发器：真正的鉴权、允许清单、确认点、审计、急停都在主进程里；
 *   2. **不打印、不回传令牌**：连接信息只用于发请求，错误信息里也做脱敏；
 *   3. 写操作永远只返回 pending —— 本进程没有 confirm 能力，人工确认只能由用户在浏览器面板点。
 *   4. 所有调用都受 bridge 的 30 秒动作超时约束，因此等待上限主动收在 25 秒内。
 *
 * 环境变量：
 *   MB_AGENT_URL    显式指定桥地址（默认从 agent-bridge.json 自动发现）
 *   MB_AGENT_TOKEN  显式指定令牌（默认同上）；两者都可省略
 *   OMNIBOX_AGENT_INFO / OMNIBOX_AGENT_USERDATA  指定连接信息位置（多实例/自检用）
 */
import readline from "node:readline";
import { resolveConnection } from "./discovery.mjs";
import { compactHelp } from "./language.mjs";

const SERVER_NAME = "mini-browser-desktop";
const SERVER_VERSION = "1.0.0";
/** bridge 的 ACTION_TIMEOUT_MS 是 30000，这里留 5 秒余量给网络与序列化 */
const MAX_WAIT_MS = 25000;

const ENV_URL = String(process.env.MB_AGENT_URL || "").replace(/\/+$/, "");

/** 每次调用都重新发现连接：浏览器可能重启、换端口、换令牌 */
function connection() {
  const c = resolveConnection();
  if (ENV_URL) {
    return { ...c, baseUrl: ENV_URL, token: String(process.env.MB_AGENT_TOKEN || c.token) };
  }
  const token = String(process.env.MB_AGENT_TOKEN || c.token || "");
  return { ...c, token };
}

/** 令牌绝不进日志/错误正文：只保留长度与是否存在 */
function maskToken(token) {
  return token ? "已读取（" + token.length + " 字符）" : "未读取";
}

function boundedWait(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 20000;
  return Math.min(Math.floor(n), MAX_WAIT_MS);
}

async function hubFetch(path, body) {
  const c = connection();
  if (!c.token) {
    throw new Error(
      "没有可用的桥令牌：请先在 Mini Browser 工具栏点机器人按钮开启 AI 驾驶模式，" +
        "再点「复制接入信息」或确认本机已生成 agent-bridge.json。当前令牌状态：" +
        maskToken(c.token),
    );
  }
  let res;
  try {
    res = await fetch(c.baseUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "X-MB-Agent-Token": c.token,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // 略大于动作超时，保证 bridge 自己的 30 秒先到，错误信息更准确
      signal: AbortSignal.timeout(32000),
    });
  } catch (e) {
    throw new Error(
      "连不上 Mini Browser（" +
        c.baseUrl +
        "）：" +
        (e?.message || e) +
        "。请确认浏览器已启动且 AI 驾驶模式处于开启状态。",
    );
  }
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }
  if (!res.ok) {
    throw new Error(parsed?.error || "HTTP " + res.status);
  }
  return parsed;
}

/**
 * 只取动作结果本体，避免 Agent 读到一堆无关包装。
 * bridge 默认回精简报文（单步是 {a,t,ok,r}），因此先取 r；
 * 兼容旧的 verbose 形态（{steps:[{result}]}）与「无结果」的动作。
 */
function unwrap(r) {
  if (r && r.r !== undefined) return r.r;
  const step = r?.steps?.[0];
  return step?.result ?? step?.r ?? r;
}

async function callDesktop(action, params = {}) {
  const r = await hubFetch("/act", { action, ...params });
  const result = unwrap(r);
  if (r?.ok === false) throw new Error(r?.error || step0Error(r) || "动作失败");
  return result;
}

function step0Error(r) {
  const s = r?.steps?.[0];
  return s?.error || "";
}

const TOOLS = [
  {
    name: "desktop_status",
    description:
      "查看桌面能力是否可用：开关状态、已允许的动作清单、排队与待确认数量、审计条数。" +
      "只读，不执行任何操作。桌面模式默认关闭，只能由人在浏览器「桌面操作」面板开启。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "desktop_notepad",
    description:
      "让记事本在隔离临时文件里写入一段正文，随后回读校验、保存并核对磁盘。" +
      "写操作：调用后只返回待确认的 id（pending），必须由用户在弹出的确认点批准才会执行；" +
      "AI 不能代替用户确认。之后用 desktop_result 按 id 读取结果。",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "要写入临时文件的正文（必填，上限 2000 字符）",
        },
        waitMs: {
          type: "number",
          description: "仅对只读等待生效；写操作提交后立即返回，不在此等待人工确认",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: "desktop_result",
    description:
      "按 id 读取一个已提交桌面动作的最终结果（成功 / 失败原因 / 是否被拒绝或急停中断）。" +
      "只读；不会确认、不会开启、不会急停。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number", description: "desktop_notepad 等写操作返回的 id" },
        waitMs: {
          type: "number",
          description: "等待上限毫秒（默认 20000，最大 25000）",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
];

/** 工具入参在这里再收一次边界：MCP 客户端可能不校验 schema */
function requireText(args) {
  const raw = String(args?.text ?? "");
  if (!raw.trim()) throw new Error("desktop_notepad 需要非空 text");
  if (raw.length > 2000) throw new Error("text 过长（上限 2000 字符），当前 " + raw.length);
  return raw;
}

function requireId(args) {
  const id = Number(args?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("desktop_result 需要正整数 id");
  return id;
}

async function callTool(name, args) {
  switch (name) {
    case "desktop_status":
      return callDesktop("desktop.status");
    case "desktop_notepad":
      return callDesktop("desktop.notepad", { text: requireText(args) });
    case "desktop_result":
      return callDesktop("desktop.result", {
        id: requireId(args),
        waitMs: boundedWait(args?.waitMs),
      });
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
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          // 把浏览器能力清单塞进 instructions：MCP 客户端会把它并入自己的系统提示，
          // 省掉一次 GET /help 往返（完整版约 1982 tokens，这里约 150）。
          instructions:
            "浏览器操控：" +
            compactHelp().acts +
            "。" +
            "规则：" +
            compactHelp().rules.join("；") +
            "。" +
            "桌面能力：先调 desktop_status 确认是否已由用户开启；desktop_notepad 只提交、" +
            "需用户在浏览器确认，再用 desktop_result 取终态。" +
            "本服务不能开启桌面模式、不能代替用户确认、不能急停。",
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
