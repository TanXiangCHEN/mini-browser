/** Pure OpenAI-compatible request body builder. */
import {
  CUSTOM_REASONING_FIELDS,
  normalizeReasoningCapability,
  normalizeReasoningLevel,
} from "./reasoning.mjs";

const DEFAULT_EFFORT_LEVELS = Object.freeze({
  fast: "low",
  balanced: "medium",
  deep: "high",
});

function requestCapability(base) {
  if (base?.reasoning && typeof base.reasoning === "object") {
    return normalizeReasoningCapability({ reasoning: base.reasoning });
  }
  return normalizeReasoningCapability(base?.capability || {});
}

export function nativeReasoningField(base = {}) {
  const capability = requestCapability(base);
  const adapter = capability.reasoning.adapter;
  const level = normalizeReasoningLevel(base?.reasoning?.level ?? base?.reasoningLevel, "balanced");
  if (level === "auto") return null;
  if (adapter === "openai-effort") {
    return {
      field: "reasoning_effort",
      value: DEFAULT_EFFORT_LEVELS[level],
    };
  }
  if (adapter === "custom-json") {
    const field = capability.reasoning.field;
    if (!CUSTOM_REASONING_FIELDS.includes(field)) return null;
    const value = capability.reasoning.levels?.[level];
    if (typeof value !== "string" && typeof value !== "number") return null;
    return { field, value };
  }
  return null;
}

/** Build only the OpenAI-compatible fields this app already supports. */
export function buildChatRequest(base = {}) {
  const body = {
    model: String(base.model || ""),
    messages: Array.isArray(base.messages) ? base.messages : [],
    stream: base.stream !== false,
    temperature: Number.isFinite(Number(base.temperature)) ? Number(base.temperature) : 0.7,
  };
  if (base.includeUsage === true) body.stream_options = { include_usage: true };
  if (Array.isArray(base.tools) && base.tools.length) {
    body.tools = base.tools;
    body.tool_choice = "auto";
  }
  const native = nativeReasoningField(base);
  if (native) body[native.field] = native.value;
  return body;
}
