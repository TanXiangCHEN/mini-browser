/**
 * 内置 AI 对话 · 共享工具分发器
 *
 * Session 只负责模型循环；本模块负责把一个 tool call 映射到现有受控依赖。
 * 旧路径与 V2 运行时必须调用同一个 dispatcher，避免两套行为漂移。
 */
import {
  AUTOMATION_TOOL_NAMES,
  shapeAutomationArgs,
  projectAutomationResult,
} from "./automation-tools.mjs";
import { shapeDelegateArgs, projectDelegateResult } from "./delegate.mjs";
import {
  CLI_TOOL_NAMES,
  DOC_TOOL_NAMES,
  PLAN_MAX_STEPS,
  PLAN_STEP_CHARS,
  S3_TOOL_NAMES,
  WORKSPACE_TOOL_NAMES,
} from "./tool-definitions.mjs";

const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

const TOOL_TO_ACTION = {
  navigate: (a) => ["goto", { url: a.url, newTab: !!a.newTab }],
  observe: (a) => ["observe", { limit: a.limit }],
  click: (a) => ["click", pickTarget(a)],
  type_text: (a) => ["type", { ...pickTarget(a), value: a.value }],
  press: (a) => ["press", { key: a.key }],
  scroll: (a) => ["scroll", { direction: a.direction, amount: a.amount }],
  read_page: (a) => ["read", { limit: Math.min(Number(a.limit) || 3000, 6000) }],
  wait: (a) => ["wait", { ms: a.ms }],
  go_back: () => ["back", {}],
  go_forward: () => ["forward", {}],
  reload: () => ["reload", {}],
};

function pickTarget(args = {}) {
  if (args.ref !== undefined && args.ref !== null && args.ref !== "") {
    return { ref: Number(args.ref) };
  }
  if (args.text) return { text: String(args.text) };
  if (args.selector) return { selector: String(args.selector) };
  return {};
}

function unavailable(code, error) {
  return { ok: false, code, error };
}

export function createToolDispatcher({
  deps = {},
  getTurnId = () => "",
  getSignal = () => null,
  getCli = () => null,
  classifyBrowserRisk,
  onPlan = () => {},
  timeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
} = {}) {
  if (typeof classifyBrowserRisk !== "function") {
    throw new Error("tool dispatcher 需要 classifyBrowserRisk");
  }

  async function execute(call, context = {}) {
    const name = String(call?.name || "");
    const args = call?.args && typeof call.args === "object" ? call.args : {};
    const turnId = String(context.turnId || getTurnId() || "");
    const signal = context.signal || getSignal();

    if (name === "plan") {
      const raw = Array.isArray(args.steps) ? args.steps : [];
      const steps = raw
        .slice(0, PLAN_MAX_STEPS)
        .map((step) =>
          String(step ?? "")
            .trim()
            .slice(0, PLAN_STEP_CHARS),
        )
        .filter(Boolean);
      onPlan(steps);
      return { ok: true, steps, note: "计划已记录并展示给用户，按步骤执行" };
    }

    if (WORKSPACE_TOOL_NAMES.has(name)) {
      const fn =
        name === "workspace_search"
          ? deps.workspaceSearch
          : name === "workspace_list"
            ? deps.workspaceList
            : deps.workspaceRead;
      if (typeof fn !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "工作空间工具在当前环境不可用");
      }
      return await fn(
        name === "workspace_read"
          ? { path: args.path, offset: args.offset, limit: args.limit }
          : name === "workspace_search"
            ? { query: args.query, limit: args.limit }
            : { dir: args.dir, limit: args.limit },
      );
    }

    if (name === "memory_search" || name === "memory_get") {
      const fn = name === "memory_search" ? deps.memorySearch : deps.memoryGet;
      if (typeof fn !== "function") {
        return unavailable("MEMORY_UNAVAILABLE", "本机长期记忆不可用");
      }
      return await fn(
        name === "memory_search" ? { query: args.query, limit: args.limit } : { id: args.id },
      );
    }

    if (S3_TOOL_NAMES.has(name)) {
      const fn = name === "web_search" ? deps.webSearch : deps.applyPatchPrepare;
      if (typeof fn !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "该工具在当前环境不可用");
      }
      return await fn(
        name === "web_search"
          ? { query: args.query, engine: args.engine, limit: args.limit }
          : { patch: args.patch, turnId, runId: context.runId || "" },
      );
    }

    if (name === "delegate") {
      if (typeof deps.delegateCall !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "项目群委派未接线");
      }
      const shaped = shapeDelegateArgs(args);
      if (!shaped.ok) return shaped;
      if (shaped.value.action === "start" && typeof deps.delegateGate !== "function") {
        return unavailable("GATE_UNAVAILABLE", "委派启动需确认闸");
      }
      const granted =
        shaped.value.action === "start"
          ? await deps.delegateGate({
              goal: shaped.value.goal,
              turnId,
              signal,
              runId: context.runId || "",
            })
          : { ok: true };
      if (!granted.ok) return granted;
      return projectDelegateResult(await deps.delegateCall(shaped.value));
    }

    if (AUTOMATION_TOOL_NAMES.has(name)) {
      if (typeof deps.automationCall !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "定时自动化工具在当前环境不可用");
      }
      const shaped = shapeAutomationArgs(name, args);
      if (!shaped.ok) return shaped;
      return projectAutomationResult(name, await deps.automationCall(name, shaped.value));
    }

    if (DOC_TOOL_NAMES.has(name)) {
      if (typeof deps.docSave !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "文档生成工具在当前环境不可用");
      }
      return await deps.docSave({
        title: args.title,
        content: args.content,
        format: args.format || "md",
        tags: args.tags,
      });
    }

    if (name === "web_fetch") {
      if (typeof deps.webFetch !== "function") {
        return unavailable("TOOL_UNAVAILABLE", "正文抓取在当前环境不可用");
      }
      return await deps.webFetch({ url: args.url, maxChars: args.maxChars });
    }

    if (CLI_TOOL_NAMES.has(name)) {
      const cli = getCli();
      if (!cli || typeof cli.call !== "function") {
        const error = new Error("当前会话没有可用的命令执行器");
        error.code = "CLI_UNAVAILABLE";
        throw error;
      }
      return await cli.call(name, args, { turnId, runId: context.runId || "" });
    }

    const mapper = TOOL_TO_ACTION[name];
    if (!mapper) throw new Error("不认识的工具：" + name);
    const [action, params] = mapper(args);
    const risk = classifyBrowserRisk(name, args);
    if (risk.needConfirm && typeof deps.browserActionGate === "function") {
      return await deps.browserActionGate({
        name,
        action,
        params,
        word: risk.word,
        turnId,
        signal,
        runId: context.runId || "",
      });
    }
    const operation = Promise.resolve(deps.runAction(action, params, {}));
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("操作超时（30 秒）")), timeoutMs),
    );
    return await Promise.race([operation, timeout]);
  }

  return { execute };
}
