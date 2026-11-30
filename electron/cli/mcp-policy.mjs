/**
 * CLI-Anything · MCP stdio 进程白名单（P1 安全加固）
 *
 * 背景：mcp-servers.json 的 command 由用户填写，validateServer 只做字符校验，
 * 没有可执行文件白名单。若填入任意 exe，stdio 子进程会以当前用户权限运行。
 * 本模块补上进程边界：
 *   - 常见运行时（node / python / npx / uvx / uv）默认放行，不改现有用法；
 *   - 其他命令名或含路径的命令，必须用户在连接表单显式勾选「我信任此命令」；
 *   - 拒绝路径穿越、UNC 路径与 shell 元字符，即使已信任也不放行；
 *   - 信任清单落盘 userData/mcp-trusted.json，只存命令字符串，不存密钥。
 *
 * 纯模块：fs / 时间由参数注入，可被 Node 直接自检，不 import electron。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// 白名单只解决「常见运行时」，不代表这些命令无副作用——外部工具仍一律进确认闸。
const SAFE_COMMANDS = Object.freeze(
  new Set([
    "node",
    "node.exe",
    "node.cmd",
    "python",
    "python.exe",
    "python3",
    "python3.exe",
    "npx",
    "npx.cmd",
    "npx.exe",
    "uvx",
    "uvx.exe",
    "uvx.cmd",
    "uv",
    "uv.exe",
    "uv.cmd",
  ]),
);
const BARE_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const SHELL_RE = /[;`|<>$\r\n"']/;
const TRAVERSAL_RE = /(^|[/\\])\.\.([/\\]|$)/;
const MAX_COMMAND = 240;
const MAX_TRUSTED = 40;

/** 判定一条 command 的信任状态；不读磁盘，纯字符层。 */
export function classifyCommand(raw) {
  const command = String(raw ?? "").trim();
  if (!command || command.length > MAX_COMMAND)
    return { ok: false, code: "MCP_BAD_COMMAND", msg: "命令不能为空且需不超过 240 字符" };
  if (SHELL_RE.test(command))
    return { ok: false, code: "MCP_BAD_COMMAND", msg: "命令含 shell 元字符" };
  if (TRAVERSAL_RE.test(command) || command.startsWith("\\\\"))
    return { ok: false, code: "MCP_BAD_COMMAND", msg: "命令含路径穿越或 UNC 路径" };
  const key = command.toLowerCase();
  if (SAFE_COMMANDS.has(key)) return { ok: true, trusted: true, kind: "allowlist", command };
  if (BARE_RE.test(command)) return { ok: true, trusted: false, kind: "custom", command };
  return { ok: true, trusted: false, kind: "path", command };
}

/**
 * @param {object} deps
 * @param {string} deps.file 信任清单路径（userData/mcp-trusted.json）
 * @param {Function} [deps.log]
 */
export function createMcpPolicy({
  file,
  log,
  now = () => Date.now(),
  fs = { readFileSync, writeFileSync, existsSync, mkdirSync },
} = {}) {
  if (!file) throw new Error("mcp-policy 需要 file");
  const logger = typeof log === "function" ? log : () => {};
  let trusted = new Set();
  let trustedAt = 0;

  function load() {
    try {
      if (!fs.existsSync(file)) return { ok: true, trusted: [], trustedAt: 0 };
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const list = Array.isArray(raw?.trusted) ? raw.trusted.slice(0, MAX_TRUSTED) : [];
      trusted = new Set();
      for (const item of list) {
        const c = classifyCommand(item);
        if (c.ok && !c.trusted) trusted.add(c.command.toLowerCase());
      }
      trustedAt = Number(raw?.trustedAt) || 0;
    } catch (e) {
      logger("[cli-mcp-policy] 信任清单读取失败，按空清单处理：" + String(e?.message || e));
      trusted = new Set();
      trustedAt = 0;
    }
    return state();
  }

  function persist() {
    try {
      const dir = dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({ version: 1, trusted: [...trusted], trustedAt }, null, 2) + "\n",
        "utf8",
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, code: "WRITE_FAILED", msg: String(e?.message || e).slice(0, 200) };
    }
  }

  function isTrusted(raw) {
    const c = classifyCommand(raw);
    if (!c.ok) return false;
    if (c.trusted) return true;
    return trusted.has(c.command.toLowerCase());
  }

  /** 用户显式勾选后才调用；白名单命令不必落盘。 */
  function trust(raw) {
    const c = classifyCommand(raw);
    if (!c.ok) return { ok: false, code: c.code, msg: c.msg };
    if (c.trusted) return { ok: true, state: state(), unchanged: true };
    const key = c.command.toLowerCase();
    if (trusted.has(key)) return { ok: true, state: state(), unchanged: true };
    if (trusted.size >= MAX_TRUSTED)
      return { ok: false, code: "TRUST_LIMIT", msg: "信任命令过多，请先移除旧项" };
    const prev = trusted;
    trusted = new Set([...prev, key]);
    trustedAt = now();
    const w = persist();
    if (!w.ok) {
      trusted = prev;
      return w;
    }
    return { ok: true, state: state() };
  }

  function untrust(raw) {
    const key = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (!trusted.has(key)) return { ok: true, state: state(), unchanged: true };
    const prev = trusted;
    trusted = new Set([...prev].filter((x) => x !== key));
    trustedAt = now();
    const w = persist();
    if (!w.ok) {
      trusted = prev;
      return w;
    }
    return { ok: true, state: state() };
  }

  /**
   * 校验一条连接。opts.explicitTrust=true 表示用户本次已勾选信任，
   * 由调用方在 add 成功后调用 trust() 落盘；connect 时不传，必须已信任。
   */
  function validate(server, opts = {}) {
    if (!server || server.transport === "http") return { ok: true };
    const c = classifyCommand(server.command);
    if (!c.ok) return { ok: false, code: c.code, msg: c.msg };
    if (c.trusted || trusted.has(c.command.toLowerCase())) return { ok: true, kind: c.kind };
    if (opts.explicitTrust === true)
      return { ok: true, kind: c.kind, needsTrust: true, command: c.command };
    return {
      ok: false,
      code: "MCP_UNTRUSTED_COMMAND",
      msg: "该命令不在受信任清单，请在添加连接时勾选「我信任此命令」",
    };
  }

  function state() {
    return { trusted: [...trusted], trustedAt, max: MAX_TRUSTED, safeCommands: [...SAFE_COMMANDS] };
  }

  void load();
  return { load, state, isTrusted, trust, untrust, validate, classifyCommand, SAFE_COMMANDS };
}
