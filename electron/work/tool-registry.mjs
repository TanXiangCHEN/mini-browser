/**
 * Work runtime tool registry.
 *
 * Registration is immutable after seal. Arguments are shaped before policy,
 * policy denial never reaches a handler, and legacy-gated tools are not prompted
 * twice. The registry does not implement confirmation itself.
 */
import { shapeArguments } from "./argument-shape.mjs";
import { toolVisible, validateToolDefinition } from "./tool-contract.mjs";

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function validModelDefinition(modelDefinition, name) {
  const fn = modelDefinition?.function;
  return (
    modelDefinition?.type === "function" &&
    fn &&
    fn.name === name &&
    typeof fn.description === "string" &&
    fn.parameters &&
    typeof fn.parameters === "object"
  );
}

export function createToolRegistry({ policy, approval, events, log = () => {} } = {}) {
  if (!policy || typeof policy.decide !== "function") throw new Error("tool registry 需要 policy");
  const tools = new Map();
  let sealed = false;
  const emit = events && typeof events.emit === "function" ? events.emit : () => {};

  function register(registration = {}) {
    if (sealed) return fail("REGISTRY_SEALED", "工具注册表已封存");
    const checked = validateToolDefinition(registration.definition);
    if (!checked.ok) return checked;
    const definition = checked.value;
    if (!validModelDefinition(registration.modelDefinition, definition.name)) {
      return fail("BAD_MODEL_DEFINITION", "模型工具定义不合法或名称不一致");
    }
    if (typeof registration.handler !== "function") {
      return fail("NO_HANDLER", "工具缺少处理函数");
    }
    if (typeof registration.project !== "function") {
      return fail("NO_PROJECTOR", "工具缺少结果投影函数");
    }
    if (tools.has(definition.name)) return fail("DUPLICATE_TOOL", "工具名重复");
    const approvalMode = registration.approvalMode || "none";
    if (!["none", "await", "pending", "legacy-gate"].includes(approvalMode)) {
      return fail("BAD_APPROVAL_MODE", "未知审批模式");
    }
    tools.set(definition.name, {
      definition,
      modelDefinition: registration.modelDefinition,
      handler: registration.handler,
      project: registration.project,
      policyHint:
        typeof registration.policyHint === "function" ? registration.policyHint : () => ({}),
      approvalMode,
      approvalTask:
        typeof registration.approvalTask === "function" ? registration.approvalTask : () => null,
      shape:
        typeof registration.shape === "function"
          ? registration.shape
          : (args) => shapeArguments(definition.parameters, args),
    });
    return { ok: true, name: definition.name };
  }

  function list(config = {}) {
    return [...tools.values()]
      .filter((tool) => toolVisible(tool.definition, config))
      .map((tool) => ({
        type: "function",
        function: {
          name: tool.modelDefinition.function.name,
          description: tool.modelDefinition.function.description,
          parameters: tool.modelDefinition.function.parameters,
        },
      }));
  }

  function shape(name, args = {}) {
    const tool = tools.get(String(name || ""));
    if (!tool) return fail("UNKNOWN_TOOL", "未知工具");
    return tool.shape(args);
  }

  async function execute({ runId = "", call, context = {}, signal = null } = {}) {
    const name = String(call?.name || "");
    const tool = tools.get(name);
    if (!tool) return fail("UNKNOWN_TOOL", "未知工具");
    const shaped = tool.shape(call?.args || {});
    if (!shaped.ok) return { ...shaped, tool: name };
    const invocation = {
      tool: tool.definition,
      ...tool.policyHint(shaped.value, { ...context, runId }),
    };
    const decision = policy.decide(invocation);
    if (decision.decision === "deny") {
      return fail(decision.code || "POLICY_DENIED", decision.error || "策略拒绝", {
        tool: name,
        risk: decision.risk,
      });
    }
    if (decision.decision === "confirm" && tool.approvalMode === "none") {
      return fail("APPROVAL_REQUIRED", "该工具需要确认但未配置审批模式", { tool: name });
    }
    if (decision.decision === "confirm" && tool.approvalMode === "await") {
      if (!approval || typeof approval.submitAwait !== "function") {
        return fail("APPROVAL_UNAVAILABLE", "审批服务不可用", { tool: name });
      }
      const task = tool.approvalTask(shaped.value, {
        ...context,
        runId,
      });
      if (task?.ok === false) {
        return fail(task.code || "APPROVAL_PREPARE_FAILED", task.error || "审批准备失败", {
          tool: name,
        });
      }
      if (!task) return fail("APPROVAL_TASK_MISSING", "审批任务缺失", { tool: name });
      context.onApproval?.({ phase: "pending", tool: name, runId });
      const approved = await approval.submitAwait(task, { signal });
      context.onApproval?.({ phase: "result", tool: name, runId, approval: approved });
      if (approved?.confirmed !== true || signal?.aborted) {
        return fail(approved?.code || "APPROVAL_REJECTED", approved?.msg || "审批未通过", {
          tool: name,
          approval: approved,
        });
      }
    }
    if (decision.decision === "confirm" && tool.approvalMode === "pending") {
      if (!approval || typeof approval.submitPending !== "function") {
        return fail("APPROVAL_UNAVAILABLE", "审批服务不可用", { tool: name });
      }
      context.onApproval?.({ phase: "pending", tool: name, runId });
      const pendingApproval = approval.submitPending(
        tool.approvalTask(shaped.value, { ...context, runId }),
      );
      return {
        ok: true,
        pending: true,
        tool: name,
        approval: pendingApproval,
      };
    }

    emit({ type: "tool-start", runId, tool: name, at: decision.at });
    try {
      const result = await tool.handler(shaped.value, {
        ...context,
        runId,
        signal,
        decision,
      });
      const projected = tool.project(result);
      emit({ type: "tool-end", runId, tool: name, ok: projected?.ok !== false });
      return projected;
    } catch (error) {
      const code = String(error?.code || "TOOL_FAILED");
      const message = String(error?.message || error).slice(0, 240);
      log("[" + name + "] " + message);
      emit({ type: "tool-end", runId, tool: name, ok: false, code });
      return fail(code, message, { tool: name });
    }
  }

  function seal() {
    sealed = true;
    return { ok: true, count: tools.size };
  }

  return {
    register,
    list,
    shape,
    execute,
    seal,
    isSealed: () => sealed,
    names: () => [...tools.keys()],
  };
}
