/**
 * Conservative reasoning capability and task-budget resolution.
 *
 * A reasoning level has two independent effects:
 * - native provider parameters, only for a connection that explicitly declares
 *   a supported adapter;
 * - local agent budgets such as tool rounds, context limits and total runtime.
 *
 * Unknown connections always stay on adapter "none". No provider-specific
 * field is inferred from a model name or guessed from another provider.
 */

export const REASONING_LEVELS = Object.freeze(["auto", "fast", "balanced", "deep"]);
export const CONCRETE_REASONING_LEVELS = Object.freeze(["fast", "balanced", "deep"]);
export const REASONING_ADAPTERS = Object.freeze(["none", "openai-effort", "custom-json"]);
export const CUSTOM_REASONING_FIELDS = Object.freeze([
  "reasoning_effort",
  "reasoning_budget",
  "thinking_budget",
]);

export const REASONING_BUDGETS = Object.freeze({
  fast: Object.freeze({
    rounds: 4,
    contextLines: 240,
    maxReadChars: 1_200,
    grepResults: 40,
    globResults: 60,
    treeEntries: 80,
    timeoutMs: 60_000,
    verification: "targeted",
  }),
  balanced: Object.freeze({
    rounds: 10,
    contextLines: 600,
    maxReadChars: 2_400,
    grepResults: 80,
    globResults: 120,
    treeEntries: 160,
    timeoutMs: 180_000,
    verification: "required",
  }),
  deep: Object.freeze({
    rounds: 20,
    contextLines: 1_200,
    maxReadChars: 3_600,
    grepResults: 120,
    globResults: 200,
    treeEntries: 300,
    timeoutMs: 600_000,
    verification: "exhaustive",
  }),
});

const DEFAULT_EFFORT_LEVELS = Object.freeze({
  fast: "low",
  balanced: "medium",
  deep: "high",
});

function cleanLevelValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().slice(0, 40);
  return text || null;
}

function cleanLevels(value) {
  if (!value || typeof value !== "object") return null;
  const levels = {};
  for (const level of CONCRETE_REASONING_LEVELS) {
    const clean = cleanLevelValue(value[level]);
    if (clean === null) return null;
    levels[level] = clean;
  }
  return Object.freeze(levels);
}

export function normalizeReasoningLevel(value, fallback = "auto") {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (REASONING_LEVELS.includes(text)) return text;
  return REASONING_LEVELS.includes(fallback) ? fallback : "auto";
}

/** Normalize persisted capability metadata and discard every unknown field. */
export function normalizeReasoningCapability(raw) {
  const capabilitySource =
    raw?.capability && typeof raw.capability === "object" ? raw.capability : raw;
  const reasoningSource =
    capabilitySource?.reasoning && typeof capabilitySource.reasoning === "object"
      ? capabilitySource.reasoning
      : {};
  const adapter = REASONING_ADAPTERS.includes(reasoningSource.adapter)
    ? reasoningSource.adapter
    : "none";
  const toolCalling = capabilitySource?.toolCalling !== false;
  if (adapter === "none") {
    return Object.freeze({
      toolCalling,
      reasoning: Object.freeze({ adapter: "none", field: "", levels: Object.freeze({}) }),
    });
  }
  if (adapter === "openai-effort") {
    const levels = cleanLevels(reasoningSource.levels) || DEFAULT_EFFORT_LEVELS;
    return Object.freeze({
      toolCalling,
      reasoning: Object.freeze({
        adapter,
        field: "reasoning_effort",
        levels,
      }),
    });
  }
  const field = String(reasoningSource.field || "").trim();
  const levels = cleanLevels(reasoningSource.levels);
  if (!CUSTOM_REASONING_FIELDS.includes(field) || !levels) {
    return Object.freeze({
      toolCalling,
      reasoning: Object.freeze({ adapter: "none", field: "", levels: Object.freeze({}) }),
    });
  }
  return Object.freeze({
    toolCalling,
    reasoning: Object.freeze({ adapter, field, levels }),
  });
}

export function publicReasoningCapability(raw) {
  const capability = normalizeReasoningCapability(raw);
  return {
    toolCalling: capability.toolCalling,
    reasoning: {
      adapter: capability.reasoning.adapter,
      field: capability.reasoning.field,
      levels: { ...capability.reasoning.levels },
    },
  };
}

function autoLevel(task = {}) {
  const text = String(task.text || "").slice(0, 4_000);
  if (
    task.failedVerification ||
    task.crossModule ||
    /跨模块|重构|调试|复杂任务|复杂流程|根因/.test(text)
  ) {
    return { level: "deep", reason: "complex-task" };
  }
  if (
    task.workEnabled ||
    task.workspace ||
    task.desktop ||
    task.writesRequested ||
    task.requiresTools ||
    /工作区|代码|补丁|测试|桌面|多步/.test(text)
  ) {
    return { level: "balanced", reason: "multi-step-task" };
  }
  return { level: "fast", reason: "simple-task" };
}

function profileFor(level, requested, capability, reason) {
  const budget = REASONING_BUDGETS[level];
  const native = capability.reasoning.adapter !== "none";
  return {
    requested,
    level,
    native,
    adapter: capability.reasoning.adapter,
    field: capability.reasoning.field,
    levels: { ...capability.reasoning.levels },
    toolCalling: capability.toolCalling,
    budgetRounds: budget.rounds,
    rounds: budget.rounds,
    contextLines: budget.contextLines,
    maxReadChars: budget.maxReadChars,
    grepResults: budget.grepResults,
    globResults: budget.globResults,
    treeEntries: budget.treeEntries,
    timeoutMs: budget.timeoutMs,
    verification: budget.verification,
    escalated: false,
    escalationReasons: [],
    reason,
  };
}

/** Resolve one task profile. When disabled, callers must keep legacy budgets. */
export function resolveReasoning({ config = {}, task = {}, enabled = false } = {}) {
  const capability = normalizeReasoningCapability(config?.capability || config);
  const requested = normalizeReasoningLevel(task?.reasoningLevel ?? config?.reasoningLevel, "auto");
  let level;
  let reason;
  if (requested === "auto") {
    const inferred = autoLevel(task);
    level = inferred.level;
    reason = inferred.reason;
  } else {
    level = requested;
    reason = "explicit";
  }
  if (requested === "fast" && (task.writesRequested || task.desktop || task.failedVerification)) {
    level = "balanced";
    reason = "fast-raised-for-risk";
  }
  const resolved = {
    ...profileFor(level, requested, capability, reason),
    enabled: enabled === true,
  };
  return enabled === true
    ? resolved
    : {
        ...resolved,
        native: false,
        adapter: "none",
        field: "",
        levels: {},
      };
}

/** Re-resolve adapter metadata for a failover candidate without changing task level. */
export function withReasoningCapability(profile, capabilityRaw) {
  const capability = normalizeReasoningCapability(capabilityRaw);
  const next = profileFor(
    normalizeReasoningLevel(profile?.level, "balanced"),
    normalizeReasoningLevel(profile?.requested, "auto"),
    capability,
    String(profile?.reason || "failover"),
  );
  return {
    ...next,
    enabled: profile?.enabled === true,
    escalated: profile?.escalated === true,
    escalationReasons: Array.isArray(profile?.escalationReasons)
      ? profile.escalationReasons.slice(0, 8)
      : [],
  };
}

/** Controlled runtime escalation; explicit deep is never reduced and auto is never skipped. */
export function escalateReasoning(profile, { trigger = "", failures = 0 } = {}) {
  if (!profile || profile.enabled !== true) return profile;
  const t = String(trigger || "");
  let nextLevel = normalizeReasoningLevel(profile.level, "balanced");
  if (nextLevel === "fast" && (t === "write" || t === "failed-verification" || t === "desktop")) {
    nextLevel = "balanced";
  }
  if (
    nextLevel === "balanced" &&
    (t === "failed-verification" || t === "repeated-failure" || Number(failures) >= 2) &&
    profile.requested === "auto"
  ) {
    nextLevel = "deep";
  }
  if (nextLevel === profile.level) return profile;
  const capability = normalizeReasoningCapability({ reasoning: profile });
  const next = profileFor(nextLevel, profile.requested, capability, t || "runtime-escalation");
  return {
    ...next,
    enabled: true,
    escalated: true,
    escalationReasons: [
      ...(Array.isArray(profile.escalationReasons) ? profile.escalationReasons : []),
      t || "runtime-escalation",
    ].slice(-8),
  };
}

export function reasoningProfilePrompt(profile) {
  if (!profile || profile.enabled !== true) return "";
  return (
    "\n\n【推理运行档位】" +
    profile.level +
    "：最多 " +
    profile.budgetRounds +
    " 轮工具，上下文读取上限 " +
    profile.contextLines +
    " 行，验证强度 " +
    profile.verification +
    "。" +
    (profile.native
      ? "连接已声明原生推理参数。"
      : "当前连接仅调整本机运行强度，不发送未声明的思考参数。")
  );
}
