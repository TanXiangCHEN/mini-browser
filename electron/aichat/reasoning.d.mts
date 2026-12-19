export const REASONING_LEVELS: readonly string[];
export const CONCRETE_REASONING_LEVELS: readonly string[];
export const REASONING_ADAPTERS: readonly string[];
export const CUSTOM_REASONING_FIELDS: readonly string[];
export const REASONING_BUDGETS: Record<string, Record<string, unknown>>;
export function normalizeReasoningLevel(value: unknown, fallback?: string): string;
export function normalizeReasoningCapability(raw: unknown): Record<string, unknown>;
export function publicReasoningCapability(raw: unknown): Record<string, unknown>;
export function resolveReasoning(input?: Record<string, unknown>): Record<string, unknown>;
export function withReasoningCapability(
  profile: Record<string, unknown>,
  capability: unknown,
): Record<string, unknown>;
export function escalateReasoning(
  profile: Record<string, unknown>,
  event?: Record<string, unknown>,
): Record<string, unknown>;
export function reasoningProfilePrompt(profile: Record<string, unknown>): string;
