/**
 * CLI-Anything · MCP 服务器连接配置（P3）
 *
 * 这是「用户显式添加的连接清单」，不是服务发现：
 *   - 启动只读取配置，绝不自动连接、不扫描、不主动探测；
 *   - 只有用户在设置页点「连接」才建立会话；
 *   - 配置里不保存令牌：外部进程拿到的环境变量是最小白名单（见 mcp-client.mjs）。
 *
 * 纯模块：文件 IO 由参数注入，可被 Node 直接导入自检。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const NAME_RE = /^[^\r\n]{1,60}$/;
const URL_RE = /^https?:\/\/[^\s;`|<>$\r\n]+$/i;
// 命令允许 Windows 盘符、路径分隔符、空格（Program Files）与 Unicode 路径
// （本机中文用户名），但拒绝 shell 元字符；spawn 始终 shell:false，
// command 是单个 argv[0]，空格与中文都不构成注入。
const CMD_RE = /^[\p{L}\p{N}._/\\: -]{1,240}$/u;
const ARG_RE = /^[^\r\n;`|<>]{0,500}$/;
const MAX_SERVERS = 12;
const MAX_ARGS = 16;

/** 校验单条连接配置；失败抛错，成功返回规范化副本。policy 不传时行为与 P3 一致。 */
export function validateServer(raw, policy = null, opts = {}) {
  const err = (msg, code = "") => {
    const e = new Error("MCP 服务器配置无效：" + msg);
    if (code) e.code = code;
    throw e;
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) err("根节点必须是对象");
  const id = String(raw.id || "").toLowerCase();
  if (!ID_RE.test(id)) err("id 需为 2–32 位小写字母/数字/短横线");
  const name = String(raw.name || "").trim();
  if (!NAME_RE.test(name)) err("name 需为 1–60 字符且不含换行");
  const transport = String(raw.transport || "stdio");
  if (transport !== "stdio" && transport !== "http") err("transport 只能是 stdio 或 http");

  const out = {
    id,
    name,
    transport,
    enabled: raw.enabled !== false,
    timeoutMs: Math.min(60000, Math.max(2000, Number(raw.timeoutMs) || 15000)),
  };

  if (transport === "stdio") {
    const command = String(raw.command || "").trim();
    if (!command || !CMD_RE.test(command)) err("command 含非法字符");
    const args = Array.isArray(raw.args) ? raw.args : [];
    if (args.length > MAX_ARGS) err("args 过多");
    if (policy && typeof policy.validate === "function") {
      const v = policy.validate({ ...out, command }, opts);
      if (!v.ok) err(v.msg || "命令不在受信任清单", v.code || "MCP_UNTRUSTED_COMMAND");
    }
    out.command = command;
    out.args = args.map((a) => {
      const s = String(a ?? "");
      if (!ARG_RE.test(s)) err("args 含 shell 元字符或换行");
      return s;
    });
  } else {
    const url = String(raw.url || "");
    if (!URL_RE.test(url)) err("url 需为 http(s) 且不含 shell 元字符");
    out.url = url.slice(0, 1000);
  }
  return out;
}

/**
 * @param {object} deps
 * @param {string} deps.file 配置文件路径（userData/mcp-servers.json）
 * @param {object} [deps.policy] P1 进程白名单；不传时完全沿用 P3 行为
 * @param {Function} [deps.log]
 */
export function createMcpServers({
  file,
  policy = null,
  log,
  fs = { readFileSync, writeFileSync, existsSync, mkdirSync },
} = {}) {
  if (!file) throw new Error("mcp-servers 需要 file");
  const logger = typeof log === "function" ? log : () => {};
  let servers = [];
  let loadError = null;

  function load() {
    loadError = null;
    try {
      if (!fs.existsSync(file)) {
        servers = [];
        return { ok: true, servers: [], error: null };
      }
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const list = Array.isArray(raw?.servers) ? raw.servers : [];
      const clean = [];
      const seen = new Set();
      for (const item of list.slice(0, MAX_SERVERS)) {
        try {
          const s = validateServer(item, policy);
          if (seen.has(s.id)) throw new Error("id 重复：" + s.id);
          seen.add(s.id);
          clean.push(s);
        } catch (e) {
          loadError = String(e?.message || e).slice(0, 200);
          logger("[cli-mcp] 跳过无效连接：" + loadError);
        }
      }
      servers = clean;
      return { ok: true, servers: clean, error: loadError };
    } catch (e) {
      servers = [];
      loadError = String(e?.message || e).slice(0, 200);
      return { ok: false, servers: [], error: loadError };
    }
  }

  function persist() {
    try {
      const dir = dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ version: 1, servers }, null, 2), "utf8");
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
  }

  function get(id) {
    const key = String(id || "").toLowerCase();
    return servers.find((s) => s.id === key) || null;
  }

  function list() {
    return servers.map((s) => ({ ...s, args: s.args ? [...s.args] : undefined }));
  }

  function add(raw) {
    // 只有用户在表单显式勾选信任，才允许本次写入非白名单命令；落盘成功后持久化信任。
    const explicitTrust = raw && raw.trusted === true;
    let s;
    try {
      s = validateServer(raw, policy, { explicitTrust });
    } catch (e) {
      // 未信任命令返回结构化结果供 UI 提示；其他非法配置沿用旧抛错语义。
      if (e?.code === "MCP_UNTRUSTED_COMMAND")
        return {
          ok: false,
          code: e.code,
          msg: String(e.message).replace(/^MCP 服务器配置无效：/, ""),
        };
      throw e;
    }
    if (get(s.id)) return { ok: false, code: "MCP_EXISTS", msg: "已有同名连接：" + s.id };
    if (servers.length >= MAX_SERVERS)
      return { ok: false, code: "MCP_LIMIT", msg: "最多 " + MAX_SERVERS + " 个连接" };
    servers.push(s);
    const w = persist();
    if (!w.ok) {
      servers = servers.filter((x) => x.id !== s.id);
      return w;
    }
    if (policy && explicitTrust && s.transport === "stdio") {
      const t = policy.trust(s.command);
      if (!t.ok) logger("[cli-mcp] 信任清单写入失败：" + String(t.msg || t.code));
    }
    return { ok: true, server: { ...s } };
  }

  function remove(id) {
    const key = String(id || "").toLowerCase();
    const before = servers.length;
    servers = servers.filter((s) => s.id !== key);
    if (servers.length === before) return { ok: false, code: "UNKNOWN_MCP_SERVER" };
    return persist();
  }

  function setEnabled(id, enabled) {
    const s = get(id);
    if (!s) return { ok: false, code: "UNKNOWN_MCP_SERVER" };
    s.enabled = !!enabled;
    return persist();
  }

  function snapshot() {
    return { configured: list(), error: loadError, max: MAX_SERVERS };
  }

  void load();
  return { load, get, list, add, remove, setEnabled, snapshot, persist };
}
