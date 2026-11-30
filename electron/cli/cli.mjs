#!/usr/bin/env node
/**
 * CLI-Anything · 外部 AI 命令行入口（P4）
 *
 * 让「不在浏览器里的 AI」用同一套 CLI-Anything 命令，不靠截图猜坐标：
 *   node electron/cli/cli.mjs help [topic]              看目录 / 展开某个主题
 *   node electron/cli/cli.mjs run "browser goto ..."    执行单条命令
 *   node electron/cli/cli.mjs batch '["cmd1","cmd2"]'   按序批量
 *   node electron/cli/cli.mjs result c1                 取结果 / 长结果分页
 *
 * 内部只调本地桥的 POST /cli {tool,args}，与内置 AI 工作模式共享执行器与确认闸。
 * 连接信息（端口 + 令牌）复用 agent/discovery.mjs 的共享发现规则。
 *
 * 参数：--compact / -c 单行 JSON 输出；--info=<路径> 指定连接信息文件。
 */
import { resolveConnection } from "../agent/discovery.mjs";
import { requestJson } from "./http-client.mjs";

const rawArgs = process.argv.slice(2);
const COMPACT = rawArgs.includes("--compact") || rawArgs.includes("-c");
const infoOpt = rawArgs.find((a) => a.startsWith("--info="));
const args = rawArgs.filter((a) => !a.startsWith("--") && a !== "-c");
const cmd = (args[0] || "help").toLowerCase();
const rest = args.slice(1);

function say(v) {
  console.log(COMPACT ? JSON.stringify(v) : JSON.stringify(v, null, 2));
}
function fail(msg, extra = {}) {
  console.log(JSON.stringify({ ok: false, error: msg, ...extra }, null, 2));
  process.exitCode = 1;
}

function connection() {
  let env = infoOpt ? { ...process.env, OMNIBOX_AGENT_INFO: infoOpt.slice(7) } : process.env;
  // 与 agent/mcp-server.mjs 一致：MB_AGENT_URL / MB_AGENT_TOKEN 显式覆盖连接，
  // 「复制接入信息」给的就是这一对；缺省时才回落到 discovery 的文件发现。
  const envUrl = String(process.env.MB_AGENT_URL || "").replace(/\/+$/, "");
  if (envUrl) env = { ...env, OMNIBOX_AGENT_PORT: String(new URL(envUrl).port) };
  const c = resolveConnection(env);
  return {
    base: envUrl || c.baseUrl,
    port: envUrl ? Number(new URL(envUrl).port) : c.port,
    token: String(process.env.MB_AGENT_TOKEN || c.token),
    enabled: !!c.enabled,
  };
}

async function request(method, path, body) {
  const { base, token } = connection();
  // 用 node:http 直连回环：不受 HTTP_PROXY 干扰（见 http-client.mjs）
  return requestJson(base, path, { method, body, token, timeoutMs: 32000 });
}

function cli(tool, args) {
  return request("POST", "/cli", { tool, args, cliOrigin: "cli" });
}

function parseJsonArg(s, fallback) {
  if (s === undefined) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

async function main() {
  switch (cmd) {
    case "info": {
      const c = connection();
      return say({
        ok: true,
        base: c.base,
        port: c.port,
        tokenConfigured: !!c.token,
        enabledInFile: !!c.enabled,
      });
    }
    case "help": {
      const h = await request("GET", "/cli/help");
      if (rest[0]) {
        const detail = await cli("cli_help", { topic: rest[0] });
        return say(detail);
      }
      return say(h);
    }
    case "run": {
      const c = rest.join(" ").trim();
      if (!c) throw new Error('用法：cli.mjs run "browser goto https://example.com"');
      return say(await cli("cli_run", { cmd: c }));
    }
    case "batch": {
      const steps = parseJsonArg(rest.join(" "), null);
      if (!Array.isArray(steps))
        throw new Error('用法：cli.mjs batch \'["browser snap","browser read 2000"]\'');
      return say(await cli("cli_batch", { steps }));
    }
    case "result": {
      if (!rest[0]) throw new Error("用法：cli.mjs result <id> [offset] [limit]");
      const args = { id: rest[0] };
      if (rest[1] !== undefined) args.offset = Number(rest[1]) || 0;
      if (rest[2] !== undefined) args.limit = Number(rest[2]) || 1200;
      return say(await cli("cli_result", args));
    }
    default:
      throw new Error("不认识的命令「" + cmd + "」。运行 help 查看用法");
  }
}

main().catch((e) => {
  fail(e?.message || String(e), e?.payload ? { detail: e.payload } : {});
});
