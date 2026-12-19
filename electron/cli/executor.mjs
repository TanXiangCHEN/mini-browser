/**
 * CLI-Anything · 命令解析与执行（P1：browser 语义命令）
 *
 * 安全原则：不执行 shell、不展开变量、不做重定向。命令字符串先被自写解析器
 * 拆成 token，再按 browser 命令白名单翻译成已有的 runAction 动作。
 * 长输出留在主进程内存里，模型用 cli_result(id) 分页取，不把整页正文反复重发。
 */
import { helpFor } from "./catalog.mjs";
import { appById } from "./registry.mjs";
import { capabilityFor } from "./capabilities.mjs";

const MAX_BATCH = 12;
const MAX_TEXT = 1200;
const MAX_OUTPUTS = 32;
const MAX_STEPS = 20;
const SHELL_RE = /[;`|<>]/;

function cliError(msg, code = "BAD_COMMAND", hint = undefined) {
  const e = new Error(msg);
  e.code = code;
  if (hint) e.hint = hint;
  return e;
}

function clip(s, n) {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/** 自己分词：支持单/双引号，拒绝 shell 元字符；& 单字符保留给 URL 查询串 */
export function tokenize(input) {
  const s = String(input ?? "").trim();
  if (!s) throw cliError("命令为空");
  if (/[\r\n]/.test(s) || SHELL_RE.test(s) || s.includes("$(") || s.includes("${"))
    throw cliError("命令含 shell 元字符，已拒绝", "SHELL_REJECTED");
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < s.length) cur += s[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (quote) throw cliError("引号未闭合", "BAD_COMMAND");
  if (cur) out.push(cur);
  return out;
}

/**
 * <app> <cmd> [args...]
 * registry 可选：P1 不传时只接受 browser（老测试/老调用行为不变）；
 * P2 传入 registry，只接受「清单内且本机探测到」的 app。
 */
export function parseCommand(input, registry = null) {
  const tokens = tokenize(input);
  const app = String(tokens.shift() || "").toLowerCase();
  const known = app === "browser" || (registry && registry.has(app));
  if (!known) {
    throw cliError("未知或未安装的应用：" + app, "UNKNOWN_APP", "cli_help({topic:'apps'})");
  }
  const cmd = String(tokens.shift() || "").toLowerCase();
  if (!cmd) throw cliError("缺少命令", "BAD_COMMAND", "cli_help({topic:'apps'})");
  return { app, cmd, argv: tokens };
}

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const t = String(argv[i]);
    if (t.startsWith("--")) {
      const eq = t.indexOf("=");
      const key = (eq < 0 ? t.slice(2) : t.slice(2, eq)).replace(/-([a-z])/g, (_, c) =>
        c.toUpperCase(),
      );
      const value =
        eq < 0
          ? argv[i + 1] && !String(argv[i + 1]).startsWith("--")
            ? argv[++i]
            : true
          : t.slice(eq + 1);
      flags[key] = value;
    } else pos.push(t);
  }
  return { flags, pos };
}

/**
 * P3：外部 MCP 工具参数 key=value → 对象。这里只做宽松收集，
 * 严格的类型/长度校验由 mcp-client 在真正调用前完成，避免把外部值当代码解析。
 */
function mcpKvArgs(argv) {
  const out = {};
  for (const raw of Array.isArray(argv) ? argv : []) {
    const s = String(raw ?? "");
    const eq = s.indexOf("=");
    if (eq <= 0) continue;
    const key = s.slice(0, eq);
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)) continue;
    out[key] = s.slice(eq + 1);
  }
  return out;
}

function parseTarget(s) {
  const t = String(s ?? "").trim();
  if (/^\d+$/.test(t)) return { ref: Number(t) };
  if (/^[.#\[]/.test(t)) return { selector: t };
  return { text: t };
}

function parseSteps(raw) {
  let value = raw;
  try {
    const parsed = JSON.parse(String(raw));
    if (Array.isArray(parsed)) value = parsed;
  } catch {
    /* 非 JSON 就按分隔符拆 */
  }
  const list = Array.isArray(value) ? value : String(value ?? "").split(/[,，、\n]/);
  return list
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, MAX_STEPS);
}

/** 命令 → 语义动作。这里没有任何 shell / eval / 截图映射。 */
export function toAction(cmd, argv) {
  const { flags, pos } = parseArgs(argv);
  const text = pos.join(" ").trim();
  switch (cmd) {
    case "goto":
    case "open":
      if (!text) throw cliError("用法：browser goto <网址或搜索词> [--new]");
      return {
        action: "goto",
        params: { url: text, newTab: flags.new === true || flags.new === "true" },
      };
    case "newtab":
      return { action: "newtab", params: { url: pos[0] || "about:blank" } };
    case "snap":
    case "snapshot":
    case "observe":
      return {
        action: cmd === "observe" ? "observe" : "snapshot",
        params: { limit: Number(pos[0] || flags.limit) || 60 },
      };
    case "read":
      return {
        action: "read",
        params: { limit: Math.min(Number(pos[0] || flags.limit) || 6000, 6000) },
      };
    case "click":
      if (!text) throw cliError("用法：browser click <编号|文字|CSS>");
      return { action: "click", params: parseTarget(text) };
    case "type":
    case "fill":
      if (pos.length < 2) throw cliError("用法：browser type <目标> <内容>");
      return { action: "type", params: { ...parseTarget(pos[0]), value: pos.slice(1).join(" ") } };
    case "press":
      return { action: "press", params: { key: pos[0] || "Enter" } };
    case "scroll":
      return {
        action: "scroll",
        params: {
          direction: pos[0] === "up" ? "up" : "down",
          amount: Number(pos[1] || flags.amount) || 600,
        },
      };
    case "wait":
      return /^\d+$/.test(pos[0] || "")
        ? { action: "wait", params: { ms: Number(pos[0]) } }
        : { action: "wait", params: { selector: text || undefined } };
    case "back":
    case "forward":
    case "reload":
    case "stop":
      return { action: cmd, params: {} };
    case "activate":
      return { action: "activate", params: { tabId: pos[0] || "" } };
    case "closetab":
      return { action: "closetab", params: pos[0] ? { tabId: pos[0] } : {} };
    case "highlight":
      return { action: "highlight", params: parseTarget(text) };
    case "say":
      return { action: "say", params: { text } };
    case "plan":
      return { action: "plan", params: { steps: parseSteps(text || flags.steps) } };
    default:
      throw cliError("未知 browser 命令：" + cmd, "UNKNOWN_COMMAND", "cli_help({topic:'browser'})");
  }
}

function textOf(result) {
  if (result == null) return "";
  if (typeof result === "string") return result;
  if (typeof result.text === "string") return result.text;
  if (Array.isArray(result.items)) return "列出 " + result.items.length + " 项";
  if (result.url) return String(result.url);
  if (result.title) return String(result.title);
  try {
    return JSON.stringify(result);
  } catch {
    return "";
  }
}

function metaOf(result) {
  if (!result || typeof result !== "object") return {};
  const out = {};
  for (const k of [
    "ok",
    "ref",
    "tag",
    "name",
    "sensitive",
    "tabId",
    "title",
    "url",
    "length",
    "found",
    "selector",
    "waited",
  ]) {
    if (result[k] !== undefined && result[k] !== null) out[k] = result[k];
  }
  if (Array.isArray(result.items)) out.count = result.items.length;
  return out;
}

function withTimeout(promise, ms, cmd) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error("命令超时（" + Math.round(ms / 1000) + " 秒）：" + clip(cmd, 60));
        e.code = "TIMEOUT";
        reject(e);
      }, ms);
    }),
  ]);
}

function fail(e, cmd = "") {
  return {
    ok: false,
    cmd,
    code: e?.code || "FAILED",
    msg: clip(String(e?.message || e), 200),
    hint: e?.hint || undefined,
  };
}

function compactResult(r) {
  return {
    id: r.id,
    ok: r.ok,
    cmd: r.cmd,
    app: r.app,
    action: r.action,
    text: r.text,
    truncated: r.truncated,
    moreId: r.moreId,
    code: r.code,
    hint: r.hint,
    local: r.local,
    pending: r.pending,
    state: r.state,
  };
}

/**
 * P3：批处理结果的「一行摘要」——只留模型判断下一步要用的字段，
 * 正文压到 briefText 字。整批 12 步回灌不再等于 12 份 1200 字长正文。
 */
function briefBatchResult(r, briefText = 180) {
  const out = {
    id: r.id ?? undefined,
    ok: r.ok !== false,
    cmd: r.cmd,
    action: r.action,
    app: r.app,
    code: r.code,
    text: typeof r.text === "string" ? clip(r.text, briefText) : undefined,
    moreId: r.moreId,
    pending: r.pending || undefined,
    state: r.state,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/**
 * P3：解析 from 引用——既认步骤 id，也认 moreId；拿不到返回 null，绝不悄悄空替换。
 * stepTexts 是本次批内 id -> 完整正文的映射（不受摘要裁剪影响）。
 */
function resolveFrom(from, stepTexts, outputs, results) {
  const key = String(from ?? "");
  if (!key) return null;
  if (stepTexts.has(key)) return stepTexts.get(key);
  if (outputs.has(key)) return outputs.get(key);
  const found = results.find((r) => String(r.id) === key);
  return found && typeof found.text === "string" ? found.text : null;
}

export function createCliExecutor({
  runAction,
  gate = null,
  registry = null,
  sources = null,
  security = null,
  targetCapabilities = null,
  origin = "ui",
  timeoutMs = 30000,
  maxText = MAX_TEXT,
  maxOutputs = MAX_OUTPUTS,
} = {}) {
  if (typeof runAction !== "function") throw new Error("CLI 执行器缺少 runAction");
  const outputs = new Map();
  let seq = 0;

  function store(text) {
    const id = "r" + ++seq;
    outputs.set(id, String(text));
    if (outputs.size > maxOutputs) outputs.delete(outputs.keys().next().value);
    return id;
  }

  // P1：来源层可选。不传时沿用 registry + appById 的旧路径（行为完全不变）；
  // 传入时由 sources 统一解析 browser / 本机软件 / 插件 / MCP 工具。
  const router = sources || {
    has: (id) => String(id).toLowerCase() === "browser" || (registry && registry.has(id)),
    list: () => (registry ? registry.list() : []),
    resolve: (id) => {
      const app = appById(id);
      return app ? { app, kind: "local" } : null;
    },
  };

  async function runOne(rawCmd, fromOrigin = origin, opts = {}) {
    const cmd = String(rawCmd ?? "").trim();
    const parsed = parseCommand(cmd, router);

    // 非 browser 命令（本机软件 / 插件 / MCP）：写操作进确认闸，只读直接由闸内 run 执行
    if (parsed.app !== "browser") {
      const resolved = router.resolve(parsed.app);
      const def = resolved && resolved.app;
      if (!def || !def.commands || !def.commands[parsed.cmd]) {
        throw cliError(
          "未知的本机命令：" + parsed.app + " " + parsed.cmd,
          "UNKNOWN_COMMAND",
          "cli_help({topic:'" + parsed.app + "'})",
        );
      }
      const cmdDef = def.commands[parsed.cmd];
      // 内置插件：命令定义里带 bundled.exec，由 gate 分流到 browser 语义层 / runner / skill 扫描。
      // 与 P2 外部插件同样进闸；只是执行面来自代码常量，不读 manifest、不执行脚本。
      const isBundled = resolved.kind === "bundled" && cmdDef.bundled;
      // P2 插件：target 是 runner 固定模板的 "app.cmd"，预设参数在前、用户输入在后。
      // 插件不定义 exe，最终执行仍走 runner 白名单与 @ 引用白名单。
      const isPlugin = !isBundled && resolved.kind === "plugin" && cmdDef.target;
      // P3 MCP：外部工具不信任服务端 readOnlyHint，一律 mutating 进同一确认闸；
      // 调用参数只做 key=value 收集，类型校验与正文封顶在 mcp-client 内完成。
      const isMcp = resolved.kind === "mcp" && cmdDef.mcp;
      const targetApp = isPlugin ? cmdDef.target.split(".")[0] : def.id;
      const targetCmd = isPlugin ? cmdDef.target.split(".").slice(1).join(".") : parsed.cmd;
      const execTask = isMcp
        ? { mcp: { ...cmdDef.mcp, args: mcpKvArgs(parsed.argv) } }
        : isBundled
          ? { bundled: { ...cmdDef.bundled, argv: parsed.argv } }
          : isPlugin
            ? {
                app: targetApp,
                cmd: targetCmd,
                argv: [...(cmdDef.presetArgs || []), ...parsed.argv],
                plugin: def.id,
              }
            : undefined;
      // P2 能力矩阵：实际能力来自 runner 模板 / 外部来源，声明低于实际时升级。
      // 不传 security / targetCapabilities 时沿用既有 isMcp?true 判定，行为不变。
      const actualCapability = capabilityFor({
        kind: resolved.kind,
        target: isPlugin
          ? cmdDef.target
          : isBundled
            ? cmdDef.bundled?.target
            : def.id + "." + parsed.cmd,
        declaredMutating: !!cmdDef.mutating,
        targetCapabilities,
      });
      const decision =
        security && typeof security.classify === "function"
          ? security.classify(resolved.kind, actualCapability, !!cmdDef.mutating, {
              app: def.id,
              cmd: parsed.cmd,
            })
          : {
              mustConfirm: isMcp ? true : !!cmdDef.mutating,
              level: isMcp || cmdDef.mutating ? "write-user" : "read",
              capability: actualCapability,
              escalated: false,
              reason: "",
            };
      const mutating = decision.mustConfirm;
      // bundled 不进 security.mustConfirm 的提权分支：它是随应用发布的可信本地能力，
      // 但仍按命令声明的 mutating 进同一确认闸，外部无法绕过。
      const submitted = gate
        ? gate.submit({
            app: def.id,
            cmd: parsed.cmd,
            cmdText: cmd,
            label: cmdDef.label || parsed.cmd,
            mutating,
            argv: isPlugin ? [...(cmdDef.presetArgs || []), ...parsed.argv] : parsed.argv,
            source: resolved.kind,
            origin: fromOrigin,
            turnId: String(opts?.turnId || "").slice(0, 80),
            runId: String(opts?.runId || "").slice(0, 80),
            execTask,
            capability: decision.capability,
            level: decision.level,
            reason: decision.reason,
            escalated: !!decision.escalated,
          })
        : { ok: false, code: "GATE_UNAVAILABLE", msg: "本机命令需要确认闸" };
      return {
        ok: submitted.ok !== false,
        app: def.id,
        cmd,
        local: true,
        pending: !!submitted.pending,
        state: submitted.state,
        id: submitted.id,
        text: submitted.note || submitted.msg || (submitted.ok ? "命令已提交" : undefined),
        code: submitted.code,
      };
    }

    const { action, params } = toAction(parsed.cmd, parsed.argv);
    const result = await withTimeout(
      Promise.resolve(runAction(action, params, {})),
      timeoutMs,
      cmd,
    );
    const full = textOf(result);
    let text = full;
    let moreId = null;
    let truncated = false;
    if (full.length > maxText) {
      text = full.slice(0, maxText);
      moreId = store(full);
      truncated = true;
    }
    return {
      ok: result?.ok !== false,
      app: parsed.app,
      cmd,
      action,
      text,
      truncated,
      moreId,
      meta: metaOf(result),
    };
  }

  async function call(name, args = {}, opts = {}) {
    // origin 只由调用入口的可信 opts 注入；模型在 args 里自报的 origin 一概不采信。
    const fromOrigin = String(opts?.origin || origin).slice(0, 40);
    switch (name) {
      case "cli_help":
        return helpFor(args.topic, sources ? sources.list() : registry ? registry.list() : null);
      case "cli_run": {
        const cmd = String(args.cmd ?? "").trim();
        if (!cmd) return fail(new Error("缺少 cmd"), "");
        try {
          return compactResult(await runOne(cmd, fromOrigin, opts));
        } catch (e) {
          return fail(e, cmd);
        }
      }
      case "cli_batch": {
        const rawSteps = Array.isArray(args.steps) ? args.steps.slice(0, MAX_BATCH) : [];
        const steps = rawSteps
          .map((s) => (typeof s === "string" ? { cmd: s } : s && typeof s === "object" ? s : null))
          .filter(Boolean);
        if (!steps.length) return { ok: false, code: "BAD_BATCH", msg: "steps 不能为空" };
        const stopOnError = args.stopOnError !== false;
        const results = [];
        const stepTexts = new Map(); // 本次批内 id -> 完整正文（摘要前），供 from 管道引用
        for (const step of steps) {
          let cmd = String(step?.cmd ?? "").trim();
          if (!cmd) {
            results.push({ ok: false, code: "BAD_COMMAND", msg: "缺少 cmd" });
            if (stopOnError) break;
            continue;
          }
          if (step.from) {
            const source = resolveFrom(step.from, stepTexts, outputs, results);
            if (source === null) {
              results.push({
                ok: false,
                code: "BAD_FROM",
                msg: "from 引用的步骤没有可取正文：" + clip(String(step.from), 40),
              });
              if (stopOnError) break;
              continue;
            }
            cmd = cmd.replace(/@prev/g, clip(source, 2000));
          }
          let full;
          try {
            full = await runOne(cmd, fromOrigin, opts);
          } catch (e) {
            full = fail(e, cmd);
          }
          const r = compactResult(full);
          if (step.id !== undefined && step.id !== null) r.id = String(step.id);
          // 记录完整正文：优先 moreId 指向的未裁剪全文，否则用本次 text
          const body = (r.moreId && outputs.get(r.moreId)) || r.text || "";
          if (r.id && body) stepTexts.set(String(r.id), body);
          results.push(briefBatchResult(r));
          if (stopOnError && r.ok === false) break;
        }
        return { ok: results.every((r) => r.ok !== false), results };
      }
      case "cli_result": {
        const id = String(args.id ?? "");
        // 本机命令（尤其写操作）的终态在确认闸里，不在分页缓存里
        if (gate && /^c\d+$/.test(id)) {
          const g = gate.result(id);
          if (g && g.code !== "UNKNOWN_RESULT") return g;
        }
        const full = outputs.get(id);
        if (full === undefined) {
          return {
            ok: false,
            code: "UNKNOWN_RESULT",
            msg: "没有这个结果 id：" + id,
            hint: "只有 cli_run/cli_batch 返回的 moreId 可以分页",
          };
        }
        const offset = Math.max(0, Number(args.offset) || 0);
        const limit = Math.min(4000, Math.max(200, Number(args.limit) || 1200));
        return {
          ok: true,
          id,
          offset,
          limit,
          hasMore: offset + limit < full.length,
          text: full.slice(offset, offset + limit),
        };
      }
      default:
        return { ok: false, code: "UNKNOWN_TOOL", msg: "未知 CLI 工具：" + name };
    }
  }

  return { call, runOne, parseCommand, toAction };
}
