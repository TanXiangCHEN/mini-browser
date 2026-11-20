#!/usr/bin/env node
/**
 * AI 驾驶模式 · 外部 AI 命令行入口
 *
 * 给「不在浏览器里的 AI」用：不用记端口、不用复制令牌、不用拼 HTTP，
 * 一条命令就能看页面、点按钮、输文字，并且这些动作会同步显示在浏览器里。
 *
 *   node electron/agent/cli.mjs state
 *   node electron/agent/cli.mjs goto https://example.com
 *   node electron/agent/cli.mjs snap
 *   node electron/agent/cli.mjs click 3
 *   node electron/agent/cli.mjs type 5 "关键词"
 *   node electron/agent/cli.mjs press Enter
 *   node electron/agent/cli.mjs read
 *   node electron/agent/cli.mjs shot out.png
 *   node electron/agent/cli.mjs run '[{"action":"goto","url":"..."},{"action":"snapshot"}]'
 *   node electron/agent/cli.mjs help
 *
 * 连接信息（端口 + 令牌）由浏览器写到 userData/agent-bridge.json，
 * 本脚本自动发现；也可用 --info=<路径> / OMNIBOX_AGENT_INFO 指定，
 * 或用 OMNIBOX_AGENT_PORT + OMNIBOX_AGENT_TOKEN 直接给。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(HERE, "..", "..");
const INFO_FILE = "agent-bridge.json";

const rawArgs = process.argv.slice(2);
const COMPACT = rawArgs.includes("--compact") || rawArgs.includes("-c");
const args = rawArgs.filter((a) => !a.startsWith("--") && !a.startsWith("-c"));
const infoOpt = rawArgs.find((a) => a.startsWith("--info="));
const cmd = (args[0] || "state").toLowerCase();
const rest = args.slice(1);

function say(v) {
  console.log(COMPACT ? JSON.stringify(v) : JSON.stringify(v, null, 2));
}
function fail(msg, extra = {}) {
  console.log(JSON.stringify({ ok: false, error: msg, ...extra }, null, 2));
  process.exitCode = 1;
}

function infoCandidates() {
  const list = [];
  if (infoOpt) list.push(infoOpt.slice(7));
  if (process.env.OMNIBOX_AGENT_INFO) list.push(process.env.OMNIBOX_AGENT_INFO);
  for (const base of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (base) list.push(join(base, "omnibox-queryparser", INFO_FILE));
  }
  list.push(join(homedir(), ".config", "omnibox-queryparser", INFO_FILE));
  list.push(join(homedir(), "Library", "Application Support", "omnibox-queryparser", INFO_FILE));
  list.push(join(PROJECT_ROOT, ".tmp", INFO_FILE));
  return list;
}

function readInfo() {
  for (const p of infoCandidates()) {
    if (!p || !existsSync(p)) continue;
    try {
      const j = JSON.parse(readFileSync(p, "utf8"));
      return { ...j, from: p };
    } catch {
      /* 换下一个 */
    }
  }
  return null;
}

function connection() {
  const info = readInfo() || {};
  const port = Number(process.env.OMNIBOX_AGENT_PORT || info.port) || 17860;
  const token = String(process.env.OMNIBOX_AGENT_TOKEN || info.token || "");
  return { base: "http://127.0.0.1:" + port, port, token, info };
}

async function request(method, path, body) {
  const { base, token } = connection();
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        "X-MB-Agent-Token": token,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(40000),
    });
  } catch (e) {
    throw new Error(
      "连不上浏览器（" +
        base +
        "）：" +
        (e?.message || e) +
        "。请先在 Mini Browser 工具栏点机器人按钮开启 AI 驾驶模式",
    );
  }
  const text = await res.text();
  let out;
  try {
    out = JSON.parse(text);
  } catch {
    out = { ok: res.ok, raw: text.slice(0, 200) };
  }
  if (!res.ok) {
    const err = new Error(out?.error || "HTTP " + res.status);
    err.status = res.status;
    err.payload = out;
    throw err;
  }
  return out;
}

function act(payload) {
  return request("POST", "/act", payload);
}

/** 把位置参数解析成动作：数字→ref，#/. 开头→selector，其余→text */
function targetFrom(s) {
  if (s === undefined) throw new Error("缺少目标：给编号、文字或 CSS 选择器");
  if (/^\d+$/.test(String(s))) return { ref: Number(s) };
  if (/^[.#\[]/.test(String(s))) return { selector: String(s) };
  return { text: String(s) };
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
  if (cmd === "info") {
    const c = connection();
    return say({
      ok: true,
      base: c.base,
      port: c.port,
      tokenConfigured: !!c.token,
      infoFile: c.info.from || null,
      enabledInFile: !!c.info.enabled,
    });
  }
  if (cmd === "help") {
    const h = await request("GET", "/help");
    return say({
      ok: true,
      server: h.baseUrl,
      cli: [
        "state / log / info / help",
        "goto <网址或搜索词> [--new]   newtab <网址>",
        "snap [数量]   read [字数]   shot <文件.png>",
        "click <编号|文字|CSS>   type <编号> <文字>   press <按键>",
        "scroll [down|up] [像素]   wait <毫秒>   back / forward / reload / stop",
        'say <想说的一句话>   plan \'["第一步","第二步"]\'',
        "run '<动作数组 JSON>'   act <动作名> '<参数 JSON>'   off",
      ],
      ...h,
    });
  }

  switch (cmd) {
    case "state":
      return say(await request("GET", "/state"));
    case "log":
      return say(await request("GET", "/log"));
    case "off":
      return say(await request("POST", "/mode", { enabled: false }));

    case "goto":
    case "open": {
      if (!rest[0]) throw new Error("用法：goto <网址或搜索词>");
      return say(await act({ action: "goto", url: rest[0], newTab: rawArgs.includes("--new") }));
    }
    case "newtab":
      return say(await act({ action: "newtab", url: rest[0] || "about:blank" }));

    case "snap":
    case "snapshot": {
      const r = await act({ action: "snapshot", limit: Number(rest[0]) || 60 });
      return say(r);
    }
    case "read": {
      const r = await act({ action: "read", limit: Number(rest[0]) || 6000 });
      return say(r);
    }
    case "click":
      return say(await act({ action: "click", ...targetFrom(rest[0]) }));
    case "type":
    case "fill":
      return say(
        await act({ action: "type", ...targetFrom(rest[0]), value: rest.slice(1).join(" ") }),
      );
    case "highlight":
      return say(await act({ action: "highlight", ...targetFrom(rest[0]) }));
    case "press":
      return say(await act({ action: "press", key: rest[0] || "Enter" }));
    case "scroll":
      return say(
        await act({
          action: "scroll",
          direction: rest[0] || "down",
          amount: Number(rest[1]) || 600,
        }),
      );
    case "back":
    case "forward":
    case "reload":
    case "stop":
      return say(await act({ action: cmd }));
    case "wait":
      return say(await act({ action: "wait", ms: Number(rest[0]) || 800 }));
    case "say": {
      const text = rest.join(" ");
      if (!text) throw new Error("用法：say <想说的一句话>");
      return say(await act({ action: "say", text }));
    }
    case "plan": {
      const parsed = parseJsonArg(rest.join(" "), null);
      const steps = Array.isArray(parsed)
        ? parsed
        : String(rest.join(" "))
            .split(/[,，、;；\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
      return say(await act({ action: "plan", steps }));
    }
    case "run": {
      const steps = parseJsonArg(rest.join(" "), null);
      if (!Array.isArray(steps))
        throw new Error('用法：run \'[{"action":"goto","url":"..."},{"action":"snapshot"}]\'');
      return say(await act({ steps }));
    }
    case "act": {
      const name = rest[0];
      if (!name) throw new Error("用法：act <动作名> '<参数 JSON>'");
      const params = parseJsonArg(rest.slice(1).join(" "), {});
      return say(await act({ action: name, ...params }));
    }
    case "shot":
    case "screenshot": {
      const { base, token } = connection();
      const res = await fetch(base + "/screenshot", {
        headers: { "X-MB-Agent-Token": token },
        signal: AbortSignal.timeout(40000),
      });
      if (!res.ok) throw new Error("截图失败：" + (await res.text()).slice(0, 200));
      const buf = Buffer.from(await res.arrayBuffer());
      const file = rest[0] || "agent-shot.png";
      writeFileSync(file, buf);
      return say({ ok: true, file, bytes: buf.length });
    }
    default:
      throw new Error("不认识的命令「" + cmd + "」。运行 help 查看全部命令");
  }
}

main().catch((e) => {
  fail(e?.message || String(e), e?.payload ? { detail: e.payload } : {});
});
