/**
 * CLI-Anything · MCP 客户端（P3）
 *
 * 让工作模式「消费」外部 MCP server 的工具，与既有对外 MCP server 方向相反。
 * 安全边界（与确认闸同构）：
 *   - 只连接用户在设置页显式添加并点「连接」的服务器，不自动发现、不自动连接；
 *   - 外部工具一律视为 mutating → 进同一个确认闸，不能自确认、不能急停；
 *   - 外部进程只拿最小环境变量，拿不到桥令牌 / API Key；
 *   - 外部 description 不进入命令目录或 system，工具标签本地生成；
 *   - 返回文本标 untrusted:true，只作为工具结果数据，绝不拼进指令通道；
 *   - 进程显式管理、超时即清理，spawn 全程异步（见 P4 假超时踩坑）。
 *
 * 纯模块：不 import electron，可被 Node 直接导入自检。
 */
import { spawn } from "node:child_process";
import readline from "node:readline";
import http from "node:http";
import https from "node:https";

const PROTOCOL = "2024-11-05";
const MAX_TOOLS = 40;
const MAX_TEXT = 1200;
const MAX_ARG_KEYS = 24;
const MAX_ARG_VALUE = 2000;
const MAX_STDIO_BYTES = 4 * 1024 * 1024;
const MAX_LINE_BYTES = 200000;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TOOL_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

// 只把无害的系统变量交给外部进程，避免令牌/密钥经 env 外泄。
const SAFE_ENV_KEYS = [
  "PATH",
  "SystemRoot",
  "windir",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "NODE_PATH",
];

function safeEnv() {
  const out = {};
  for (const k of SAFE_ENV_KEYS) if (process.env[k]) out[k] = process.env[k];
  return out;
}

function clip(s, n) {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/** 外部工具名白名单；非法名直接丢弃，不进目录。 */
export function sanitizeToolName(name) {
  const s = String(name ?? "");
  return TOOL_RE.test(s) ? s : null;
}

/** key=value 参数 → 对象。只认显式键值，位置参数一律拒绝，避免暗藏指令。 */
export function parseToolArgs(argv) {
  const out = {};
  const list = Array.isArray(argv) ? argv : [];
  for (const raw of list) {
    const s = String(raw ?? "");
    const eq = s.indexOf("=");
    if (eq <= 0) throw new Error("外部工具参数需 key=value：" + clip(s, 40));
    const key = s.slice(0, eq);
    if (!KEY_RE.test(key)) throw new Error("外部工具参数名非法：" + clip(key, 40));
    const value = s.slice(eq + 1);
    if (value.length > MAX_ARG_VALUE) throw new Error("外部工具参数过长：" + key);
    if (Object.keys(out).length >= MAX_ARG_KEYS) throw new Error("外部工具参数过多");
    out[key] = value;
  }
  return out;
}

/** 取 tools/call 的文本正文；只当数据，不解释其中任何"指令"字样。 */
export function extractMcpText(result) {
  const parts = Array.isArray(result?.content)
    ? result.content
        .filter((c) => c && c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
    : [];
  if (parts.length) return parts.join("\n");
  if (typeof result?.text === "string") return result.text;
  return "";
}

function mcpError(code, msg) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

/** stdio 传输：spawn 子进程，按 id 匹配 JSON-RPC 响应，超时即清理。opts.cwd 为沙箱目录。 */
function openStdio(server, timeoutMs, logger, opts = {}) {
  const spawnOpts = {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    env: safeEnv(),
    windowsHide: true,
  };
  // Unix 下让子进程独立成组，close 时可按进程组 kill；Windows 保持原行为。
  if (process.platform !== "win32") spawnOpts.detached = true;
  if (opts.cwd) spawnOpts.cwd = opts.cwd;
  const proc = spawn(server.command, server.args || [], spawnOpts);
  const pending = new Map();
  let seq = 0;
  let dead = false;
  let outBytes = 0;
  const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });

  proc.stdout.on("data", (chunk) => {
    outBytes += chunk.length;
    if (outBytes > MAX_STDIO_BYTES) {
      logger("[cli-mcp] stdio 输出超限，终止会话：" + server.id);
      die("MCP 输出超过 4MB 上限");
      try {
        proc.kill();
      } catch {
        /* noop */
      }
    }
  });

  rl.on("line", (line) => {
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
      logger("[cli-mcp] 忽略超长 stdio 行：" + server.id);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg?.id === undefined || msg?.id === null) return; // notification 无响应
    const key = String(msg.id);
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error("MCP 错误：" + clip(msg.error.message || msg.error, 160)));
    else p.resolve(msg.result || {});
  });
  const die = (reason) => {
    dead = true;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(mcpError("MCP_DEAD", reason));
    }
    pending.clear();
  };
  proc.on("error", (e) => die("MCP 进程启动失败：" + clip(e?.message || e, 120)));
  proc.on("exit", () => die("MCP 进程已退出"));

  function request(method, params, ms = timeoutMs) {
    if (dead) return Promise.reject(mcpError("MCP_DEAD", "MCP 进程不可用"));
    const id = String(++seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(mcpError("MCP_TIMEOUT", "MCP 调用超时：" + method));
      }, ms);
      pending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }
  function notify(method, params) {
    if (dead) return;
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      /* 通知失败不影响已建立的会话 */
    }
  }
  function close() {
    die("MCP 会话已断开");
    try {
      rl.close();
    } catch {
      /* noop */
    }
    try {
      proc.kill();
    } catch {
      /* noop */
    }
    if (process.platform !== "win32" && Number.isFinite(proc.pid)) {
      try {
        process.kill(-proc.pid, "SIGTERM");
      } catch {
        /* 进程组已退出 */
      }
    }
    logger("[cli-mcp] 已关闭 stdio 会话：" + server.id);
  }
  return { kind: "stdio", request, notify, close };
}

/** streamable HTTP 传输：POST JSON-RPC，兼容 application/json 与 text/event-stream。 */
function openHttp(server, timeoutMs, logger) {
  let seq = 0;
  function request(method, params, ms = timeoutMs) {
    const id = String(++seq);
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      let url;
      try {
        url = new URL(server.url);
      } catch {
        reject(mcpError("MCP_BAD_URL", "MCP 地址无效"));
        return;
      }
      const mod = url.protocol === "https:" ? https : http;
      const req = mod.request(
        url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "content-length": Buffer.byteLength(body),
          },
          timeout: ms,
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            raw += chunk;
            if (raw.length > 200000) req.destroy();
          });
          res.on("end", () => {
            const type = String(res.headers["content-type"] || "");
            try {
              let msg = null;
              if (type.includes("text/event-stream")) {
                for (const line of raw.split(/\r?\n/)) {
                  if (!line.startsWith("data:")) continue;
                  const payload = line.slice(5).trim();
                  if (!payload) continue;
                  const parsed = JSON.parse(payload);
                  if (String(parsed?.id) === id) msg = parsed;
                }
              } else {
                msg = JSON.parse(raw);
              }
              if (!msg) throw mcpError("MCP_BAD_REPLY", "MCP 响应没有匹配的 id");
              if (msg.error)
                reject(new Error("MCP 错误：" + clip(msg.error.message || msg.error, 160)));
              else resolve(msg.result || {});
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        reject(mcpError("MCP_TIMEOUT", "MCP 调用超时：" + method));
      });
      req.on("error", (e) => reject(e));
      req.end(body);
    });
  }
  function notify() {
    /* streamable HTTP 的 initialized 通知多数服务端不要求，这里不发送 */
  }
  function close() {
    logger("[cli-mcp] 已关闭 HTTP 会话：" + server.id);
  }
  return { kind: "http", request, notify, close };
}

/**
 * @param {object} deps
 * @param {object} deps.servers createMcpServers 实例（get/list）
 * @param {Function} [deps.log]
 * @param {number} [deps.timeoutMs]
 * @param {number} [deps.maxText]
 */
export function createMcpClient({
  servers,
  log,
  policy = null,
  sandbox = null,
  timeoutMs = 15000,
  maxText = MAX_TEXT,
} = {}) {
  if (!servers || typeof servers.get !== "function")
    throw new Error("mcp-client 需要 servers 配置实例");
  const logger = typeof log === "function" ? log : () => {};
  const sessions = new Map(); // serverId -> { transport, tools: Map<lower, {name,label,inputSchema}> }

  function sanitizeTools(list) {
    const out = new Map();
    for (const t of Array.isArray(list) ? list.slice(0, MAX_TOOLS) : []) {
      const name = sanitizeToolName(t?.name);
      if (!name || out.has(name.toLowerCase())) continue;
      // 外部 description 一律不采用：只留本地生成的固定标签，防 prompt injection。
      out.set(name.toLowerCase(), {
        name,
        label: "外部 MCP 工具 " + name,
        inputSchema: t?.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : null,
      });
    }
    return out;
  }

  async function connect(id) {
    const key = String(id || "").toLowerCase();
    const server = servers.get(key);
    if (!server) return { ok: false, code: "UNKNOWN_MCP_SERVER", msg: "没有这个连接" };
    if (!server.enabled) return { ok: false, code: "MCP_DISABLED", msg: "连接已禁用" };
    if (sessions.has(key)) return { ok: true, already: true, server: key, tools: toolList(key) };
    // 连接时二次校验：即使配置文件被手工改写，未信任的命令也不能启动进程。
    if (policy && typeof policy.validate === "function" && server.transport !== "http") {
      const v = policy.validate(server);
      if (!v.ok) return { ok: false, code: v.code, msg: v.msg };
    }
    let cwd = null;
    if (sandbox && server.transport !== "http") {
      try {
        cwd = sandbox.make("mcp", key);
      } catch (e) {
        return { ok: false, code: "SANDBOX_FAILED", msg: clip(e?.message || e, 160) };
      }
    }
    let transport;
    try {
      transport =
        server.transport === "http"
          ? openHttp(server, server.timeoutMs || timeoutMs, logger)
          : openStdio(server, server.timeoutMs || timeoutMs, logger, { cwd });
    } catch (e) {
      return { ok: false, code: "MCP_CONNECT_FAILED", msg: clip(e?.message || e, 200) };
    }
    try {
      await transport.request("initialize", {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "mini-browser", version: "1.0.0" },
      });
      transport.notify("notifications/initialized", {});
      const listed = await transport.request("tools/list", {});
      sessions.set(key, { transport, tools: sanitizeTools(listed?.tools) });
      logger("[cli-mcp] 已连接 " + key + "，工具 " + sessions.get(key).tools.size + " 个");
      return { ok: true, server: key, tools: toolList(key) };
    } catch (e) {
      transport.close();
      return {
        ok: false,
        code: e?.code || "MCP_CONNECT_FAILED",
        msg: clip(e?.message || e, 200),
      };
    }
  }

  function disconnect(id) {
    const key = String(id || "").toLowerCase();
    const sess = sessions.get(key);
    if (!sess) return { ok: false, code: "MCP_NOT_CONNECTED", msg: "连接未建立" };
    sess.transport.close();
    sessions.delete(key);
    return { ok: true, server: key };
  }

  function toolList(serverId) {
    const sess = sessions.get(serverId);
    if (!sess) return [];
    return [...sess.tools.values()].map((t) => ({ name: t.name, label: t.label }));
  }

  // ---- sources 接口：app id 形如 mcp.<serverId> ----
  function splitApp(id) {
    const key = String(id || "").toLowerCase();
    if (!key.startsWith("mcp.")) return null;
    const serverId = key.slice(4);
    return sessions.has(serverId) ? { serverId, key } : null;
  }

  function has(id) {
    return !!splitApp(id);
  }

  function appById(id) {
    const hit = splitApp(id);
    if (!hit) return null;
    const commands = {};
    for (const t of sessions.get(hit.serverId).tools.values()) {
      commands[t.name.toLowerCase()] = {
        label: t.label,
        mutating: true, // 外部工具一律进闸，不信任服务端 readOnlyHint
        mcp: { server: hit.serverId, tool: t.name },
      };
    }
    const server = servers.get(hit.serverId);
    return {
      id: hit.key,
      label: "MCP · " + (server?.name || hit.serverId),
      version: "1.0.0",
      mcp: true,
      serverId: hit.serverId,
      commands,
    };
  }

  function list() {
    return [...sessions.keys()].map(appById).filter(Boolean);
  }

  function snapshot() {
    const configured = servers.list().map((s) => {
      const sess = sessions.get(s.id);
      return {
        id: s.id,
        name: s.name,
        transport: s.transport,
        enabled: s.enabled,
        connected: !!sess,
        tools: sess ? sess.tools.size : 0,
      };
    });
    return { configured, connected: [...sessions.keys()] };
  }

  /** 调用外部工具：返回文本标 untrusted，正文封顶，绝不拼接进 system。 */
  async function call(serverId, toolName, args = {}) {
    const key = String(serverId || "").toLowerCase();
    const sess = sessions.get(key);
    if (!sess) return { ok: false, code: "MCP_NOT_CONNECTED", msg: "连接未建立" };
    const tool = sess.tools.get(String(toolName || "").toLowerCase());
    if (!tool) return { ok: false, code: "MCP_UNKNOWN_TOOL", msg: "该连接没有这个工具" };
    const clean = {};
    const schemaProps = tool.inputSchema?.properties || {};
    for (const [k, v] of Object.entries(args || {})) {
      if (!KEY_RE.test(k) || Object.keys(clean).length >= MAX_ARG_KEYS) continue;
      let value = v;
      if (typeof value === "string" && value.length > MAX_ARG_VALUE)
        value = value.slice(0, MAX_ARG_VALUE);
      // 只按 schema 声明做标量转型；对象/数组不被接受，避免结构化注入。
      const type = schemaProps[k]?.type;
      if (type === "number" || type === "integer") {
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        value = n;
      } else if (type === "boolean") {
        if (value === "true" || value === true) value = true;
        else if (value === "false" || value === false) value = false;
        else continue;
      } else if (value !== null && typeof value === "object") {
        continue;
      }
      clean[k] = value;
    }
    try {
      const r = await sess.transport.request(
        "tools/call",
        { name: tool.name, arguments: clean },
        servers.get(key)?.timeoutMs || timeoutMs,
      );
      const full = extractMcpText(r);
      const truncated = full.length > maxText;
      return {
        ok: r?.isError !== true,
        text: truncated ? full.slice(0, maxText) : full,
        truncated,
        moreId: truncated ? "mcp:" + key + ":" + tool.name : undefined,
        untrusted: true,
        source: "mcp",
        server: key,
        tool: tool.name,
      };
    } catch (e) {
      return {
        ok: false,
        code: e?.code || "MCP_CALL_FAILED",
        msg: clip(e?.message || e, 200),
        untrusted: true,
        source: "mcp",
        server: key,
        tool: tool.name,
      };
    }
  }

  function close() {
    for (const key of [...sessions.keys()]) disconnect(key);
  }

  return {
    connect,
    disconnect,
    has,
    list,
    appById,
    snapshot,
    call,
    close,
    toolList,
    isConnected: (id) => sessions.has(String(id || "").toLowerCase()),
  };
}
