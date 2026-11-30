#!/usr/bin/env node
/**
 * CLI-Anything · 外部 AI MCP 服务（stdio，P4）
 *
 * 让支持 MCP 的桌面 Agent 在 tools/list 里直接发现 4 个通用命令工具，
 * 与内置 AI 工作模式用的是**同一套命令、同一个执行器、同一个确认闸**：
 *   cli_help    取签名 / 本机软件清单
 *   cli_run     执行单条命令（写操作只回 pending）
 *   cli_batch   按序执行，from 引用上一步
 *   cli_result  分页长结果 / 读写操作终态
 *
 * 本进程只是 HTTP 转发器，不新增任何权限：
 *   - 鉴权、白名单、确认闸、急停、审计都在主进程里；
 *   - 不打印、不回传令牌，错误正文只留长度与是否存在；
 *   - 不能开启驾驶模式、不能代替用户确认、不能急停；
 *   - 与 agent/mcp-server.mjs 共用 discovery 的连接发现规则。
 *
 * 环境变量：
 *   MB_AGENT_URL    显式指定桥地址（默认从 agent-bridge.json 发现）
 *   MB_AGENT_TOKEN  显式指定令牌（默认同上）
 *   OMNIBOX_AGENT_INFO / OMNIBOX_AGENT_USERDATA  指定连接信息位置
 */
import readline from "node:readline";
import { resolveConnection } from "../agent/discovery.mjs";
import { CLI_TOOL_DEFS } from "./catalog.mjs";
import { requestJson } from "./http-client.mjs";

const SERVER_NAME = "mini-browser-cli";
const SERVER_VERSION = "1.0.0";
const MAX_WAIT_MS = 25000;
const ENV_URL = String(process.env.MB_AGENT_URL || "").replace(/\/+$/, "");

const TOOLS = CLI_TOOL_DEFS.map((d) => ({
  name: d.function.name,
  description: d.function.description,
  inputSchema: { ...d.function.parameters, additionalProperties: false },
  annotations: {
    readOnlyHint: d.function.name === "cli_help" || d.function.name === "cli_result",
    destructiveHint: false,
    idempotentHint: false,
  },
}));

function connection() {
  const c = resolveConnection();
  if (ENV_URL) {
    return {
      ...c,
      baseUrl: ENV_URL,
      token: String(process.env.MB_AGENT_TOKEN || c.token),
    };
  }
  return { ...c, token: String(process.env.MB_AGENT_TOKEN || c.token || "") };
}

function maskToken(token) {
  return token ? "已读取（" + token.length + " 字符）" : "未读取";
}

async function cliFetch(tool, args) {
  const c = connection();
  if (!c.token) {
    throw new Error(
      "没有可用的桥令牌：请先在 Mini Browser 工具栏点机器人按钮开启 AI 驾驶模式，" +
        "再点「复制接入信息」。当前令牌状态：" +
        maskToken(c.token),
    );
  }
  // 用 node:http 直连回环：连接行为确定，不依赖各版本 fetch 的代理处理（见 http-client.mjs）。
  return requestJson(c.baseUrl, "/cli", {
    method: "POST",
    body: { tool, args, cliOrigin: "mcp" },
    token: c.token,
    timeoutMs: MAX_WAIT_MS + 2000,
  });
}

function boundedArgs(args) {
  // MCP 客户端可能不校验 schema；tool 白名单由主进程的 /cli 再收一次。
  return args && typeof args === "object" && !Array.isArray(args) ? args : {};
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
          instructions:
            "命令式操控 Mini Browser 与本机软件：先 cli_help() 看目录，再 cli_run(cmd) 执行；" +
            "批量用 cli_batch(steps)，长结果用 cli_result(id) 分页。" +
            "写操作只返回 pending，必须由用户在浏览器面板确认，本服务不能自确认、不能急停。",
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: TOOLS };
        break;
      case "tools/call": {
        const name = String(req.params?.name || "");
        const r = await cliFetch(name, boundedArgs(req.params?.arguments));
        result = { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
        if (r?.ok === false) result.isError = true;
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
          content: [
            {
              type: "text",
              text: "调用失败：" + String(e?.message || e),
            },
          ],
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
