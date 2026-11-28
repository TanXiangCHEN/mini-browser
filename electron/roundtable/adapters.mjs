/**
 * 多 AI 圆桌 · 发言适配器
 *
 * 四种接入方式，全部由主进程调用，渲染层永远不直接碰外部服务：
 *   mock        内置模拟嘉宾，零依赖跑通整条流程（自检 / 演示）
 *   openai-http OpenAI 兼容端点（vLLM / LM Studio / 任意本地代理）
 *   ollama-http Ollama 原生 /api/chat
 *   cli         本机命令行智能体（REA / Codex / OpenCode 等），spawn 不带 shell
 *   manual      人工中转：UI 显示提示，用户把话带给闭源桌面 Agent 再粘回回复
 *   join        回环 HTTP/MCP 桥：支持 MCP 的桌面 Agent 自己接入发言
 *
 * 安全边界：HTTP 端点默认只允许回环地址；API Key 不进 UI 状态；
 * CLI 一律 argv 数组 + 超时 + 可中断，绝不拼 shell 字符串。
 */
import { spawn } from "node:child_process";

export const ADAPTER_TYPES = ["mock", "openai-http", "ollama-http", "cli", "manual", "join"];
const MAX_TEXT = 8000;
const HTTP_TIMEOUT_MS = 90_000;
const CLI_TIMEOUT_MS = 120_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

/** 子进程默认只继承必要环境变量，不把主进程里的密钥整包交给本地 Agent */
const ENV_ALLOWLIST = [
  "PATH",
  "SystemRoot",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "COMSPEC",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "TZ",
  "NODE_PATH",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "SSH_AUTH_SOCK",
];

/** 只有配置里显式列出的额外变量才会被传递（大小写不敏感） */
export function childEnv(extraAllowlist = []) {
  const allowed = new Set(
    [...ENV_ALLOWLIST, ...extraAllowlist].map((key) => String(key).toUpperCase()),
  );
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.has(key.toUpperCase()) && value !== undefined) env[key] = value;
  }
  return env;
}

export function sanitizeText(value, limit = MAX_TEXT) {
  return String(value ?? "")
    .replace(/\0/g, "")
    .trim()
    .slice(0, limit);
}

/** 增量文本不能 trim：换行是「项目 / 内容」汇报格式的边界，删掉会把两行粘成一行 */
function cleanDelta(value, limit = 2000) {
  return String(value ?? "")
    .replace(/\0/g, "")
    .slice(0, limit);
}

/** 本地服务白名单：不让 UI 配置把请求打到公网 */
export function isLoopbackUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return LOOPBACK.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function chatUrl(adapter, endpoint) {
  const base = String(endpoint || "").replace(/\/+$/, "");
  if (!isLoopbackUrl(base)) throw new Error("模型端点只允许本机回环地址（127.0.0.1 / localhost）");
  if (adapter === "ollama-http") return base + "/api/chat";
  return base.endsWith("/v1") ? base + "/v1/chat/completions" : base + "/chat/completions";
}

async function readBody(res, limit = 4096) {
  try {
    const text = await res.text();
    return text.slice(0, limit);
  } catch {
    return "";
  }
}

/** 从 OpenAI / Ollama 的流式（或整块）响应里取文本增量 */
function deltaOf(json, isOllama) {
  if (!json || typeof json !== "object") return "";
  if (isOllama)
    return String(
      json.message?.content ?? json.response ?? json.choices?.[0]?.delta?.content ?? "",
    );
  return String(
    json.choices?.[0]?.delta?.content ??
      json.choices?.[0]?.message?.content ??
      json.message?.content ??
      "",
  );
}

async function httpAdapter(p, prompt, ctx) {
  const system = [
    "你是一个圆桌讨论的嘉宾。",
    "身份：" + (p.name || "嘉宾") + (p.role ? "（" + p.role + "）" : ""),
    p.hint ? "发言风格：" + p.hint : "",
    "要求：直接给出观点，不超过 220 字；引用他人时用「@名字」。不要写标题、不要复述题目。",
  ]
    .filter(Boolean)
    .join("\n");

  const isOllama = (p.adapter || "") === "ollama-http";
  const messages = [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ];
  const body = isOllama
    ? { model: p.model || "qwen2.5:7b", stream: true, messages, options: { temperature: 0.7 } }
    : {
        model: p.model || "local-model",
        temperature: 0.7,
        stream: true,
        messages,
      };
  const headers = { "Content-Type": "application/json" };
  if (p.apiKey) headers.Authorization = "Bearer " + p.apiKey;

  let res;
  try {
    res = await ctx.fetch(chatUrl(p.adapter, p.endpoint), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: withTimeoutSignal(ctx.signal, HTTP_TIMEOUT_MS),
    });
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError")
      throw new Error("模型服务 90 秒未响应，已跳过这一步");
    throw e;
  }
  if (!res.ok)
    throw new Error(
      "模型服务返回 HTTP " + res.status + "：" + sanitizeText(await readBody(res), 160),
    );

  // 本地端点可能忽略 stream 直接返回 JSON；两条路径都兼容。
  let full = "";
  const push = (delta) => {
    if (!delta) return;
    const clean = cleanDelta(delta);
    if (!clean) return;
    full = cleanDelta(full + clean, MAX_TEXT);
    ctx.onDelta?.(clean);
  };

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const raw = line.startsWith("data:") ? line.slice(5).trim() : line;
          if (!raw || raw === "[DONE]") continue;
          try {
            push(deltaOf(JSON.parse(raw), isOllama));
          } catch {
            /* 忽略非 JSON 行（例如 SSE 的 event: / id:） */
          }
        }
      }
    } catch (e) {
      if (ctx.signal?.aborted || e?.name === "AbortError") throw new Error("已停止");
      throw e;
    }
  }

  if (!full) {
    // 没有拿到底层流（或端点忽略 stream），回退到整块 JSON
    let tail = "";
    try {
      tail = await res.text();
    } catch {
      /* 已消费流时无可整块读取，保持空 */
    }
    try {
      push(deltaOf(JSON.parse(tail), isOllama));
    } catch {
      throw new Error("模型服务返回的不是合法 JSON");
    }
  }
  if (!sanitizeText(full)) throw new Error("模型返回了空内容");
  return sanitizeText(full);
}

async function cliAdapter(p, prompt, ctx) {
  const command = sanitizeText(p.command, 300);
  if (!command) throw new Error("还没配置命令行程序（例如 rea / codex / opencode）");
  if (/[\r\n\0]/.test(command)) throw new Error("命令行程序名不能包含换行");
  const template = Array.isArray(p.args) && p.args.length ? p.args : ["-p", "{prompt}"];
  const args = template
    .slice(0, 20)
    .map((a) => String(a).slice(0, 2000).replaceAll("{prompt}", prompt));

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: p.cwd || ctx.root || process.cwd(),
        env: childEnv(p.envAllowlist),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      });
    } catch (e) {
      reject(new Error("启动失败：" + (e?.message || e)));
      return;
    }

    let out = "",
      err = "",
      settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener?.("abort", onAbort);
      fn(value);
    };
    const onAbort = () => {
      try {
        child.kill();
      } catch {}
      finish(reject, new Error("已停止"));
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(reject, new Error("命令行智能体超过 120 秒未返回，已终止"));
    }, CLI_TIMEOUT_MS);
    ctx.signal?.addEventListener?.("abort", onAbort, { once: true });

    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", (d) => {
      const chunk = String(d);
      if (out.length < MAX_TEXT) out += chunk;
      const delta = cleanDelta(chunk);
      if (delta) ctx.onDelta?.(delta);
    });
    child.stderr?.on("data", (d) => {
      if (err.length < MAX_TEXT) err += String(d);
    });
    child.on("error", (e) => finish(reject, new Error("进程出错：" + (e?.message || e))));
    child.on("close", (code) => {
      const text = sanitizeText(out) || sanitizeText(err);
      if (!text) finish(reject, new Error("智能体没有输出（退出码 " + code + "）"));
      else finish(resolve, sanitizeText(text));
    });
  });
}

/** 外部 signal + 独立超时：停止圆桌和单步超时都要能中断同一个 fetch */
function withTimeoutSignal(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  const ctl = new AbortController();
  signal.addEventListener("abort", () => ctl.abort(signal.reason), { once: true });
  timeout.addEventListener("abort", () => ctl.abort(timeout.reason), { once: true });
  return ctl.signal;
}

/** mock 也要说人话：按「项目 + 内容」汇报格式输出，方便一眼看出汇报是否串起来 */
function mockAdapter(p, prompt, ctx) {
  const lines = prompt.split("\n");
  const last =
    [...lines].reverse().find((l) => /^[^【】]+：/.test(l) && !l.startsWith("项目群主题")) || "";
  const target = last.split("：")[0].slice(0, 20);
  const round = (prompt.match(/当前第 (\d+) 轮/) || [])[1] || "1";
  const seeds = (p.hint ? [p.hint] : []).concat([
    "把本轮目标拆成了可验证的三个步骤，并写好了第一步的验收标准。",
    "复查了上一版的判断，补上两个边界条件，相关注释已同步更新。",
    "完成了一轮数据核对，列出 3 处不一致并定位到来源。",
    "整理出一版可执行的推进顺序，去掉了重复的中间环节。",
  ]);
  const seed = seeds[(ctx.turn + String(p.id).length) % seeds.length];
  const project = (p.role || p.name || "示例项目").slice(0, 24);
  const prefix = target && target !== p.name ? "（回应 " + target + "）" : "";
  return sanitizeText(
    "项目：" + project + "\n内容：" + prefix + seed + "（第 " + round + " 轮）",
    400,
  );
}

/**
 * 发一次言。manual / join 由调度层接管等待，不走这里。
 * ctx: { signal, fetch, root, turn, onDelta? } —— onDelta 收到增量文本，仅用于 UI 打字机。
 */
export async function invokeAdapter(p, prompt, ctx) {
  // W6：商店版由调用方传 allowCli:false，命令行智能体一律不启动（即便存档里还留着旧配置）。
  // 守卫放在分发前，比任何 CLI spawn 都先执行，静态门禁也锁这个顺序。
  if (p.adapter === "cli" && ctx?.allowCli === false)
    throw new Error("Microsoft Store 版不支持启动外部命令行程序");
  switch (p.adapter) {
    case "openai-http":
    case "ollama-http":
      return httpAdapter(p, prompt, ctx);
    case "cli":
      return cliAdapter(p, prompt, ctx);
    case "mock": {
      const text = mockAdapter(p, prompt, ctx);
      ctx.onDelta?.(text);
      return text;
    }
    case "manual":
    case "join":
      return { wait: true };
    default:
      throw new Error("未知的嘉宾类型：" + p.adapter);
  }
}
