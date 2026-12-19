export const TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const PLAN_TOOL_DEF: Record<string, unknown>;
export const PLAN_TOOL_NAMES: ReadonlySet<string>;
export const PLAN_MAX_STEPS: number;
export const PLAN_STEP_CHARS: number;
export const MEMORY_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const S3_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const S3_TOOL_NAMES: ReadonlySet<string>;
export const WEB_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const WEB_TOOL_NAMES: ReadonlySet<string>;
export const WORKSPACE_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const WORKSPACE_TOOL_NAMES: ReadonlySet<string>;
export const DOC_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const DOC_TOOL_NAMES: ReadonlySet<string>;
export const AUTOMATION_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const AUTOMATION_TOOL_NAMES: ReadonlySet<string>;
export const CLI_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export const CLI_TOOL_NAMES: ReadonlySet<string>;
export const PAGE_TEXT_LIMIT: number;
export const COMPACT_THRESHOLD: number;
export const MAX_TOOL_ROUNDS: number;
export const BROWSER_WRITE_TOOLS: ReadonlySet<string>;
export function classifyBrowserRisk(
  name: string,
  args?: Record<string, unknown>,
): { needConfirm: boolean; tool: string; word: string };
export function compactToolResult(result: unknown, name: string): string;
export interface AiChatSession {
  send(input: {
    text: string;
    withPage?: boolean;
    refs?: Array<Record<string, unknown>>;
    reasoningLevel?: 'auto' | 'fast' | 'balanced' | 'deep';
    /** Task 13：控制面显式指定的 runId（合法字符集 [a-zA-Z0-9_-]{1,80}） */
    runId?: string;
    /** Task 13：控制面提交的工作配置（normalizeWorkConfig 结果） */
    workConfig?: Record<string, unknown> | null;
  }): Promise<Record<string, unknown>>;
  stop(): void;
  pause(): Record<string, unknown>;
  resume(): Record<string, unknown>;
  clear(): void;
  rollback(turnIndex: number): Record<string, unknown>;
  state(): {
    running: boolean;
    paused: boolean;
    workEnabled: boolean;
    workRunId?: string;
    workRuntime?: boolean;
    reasoning?: Record<string, unknown> | null;
    [key: string]: unknown;
  };
  setWorkEnabled(enabled: boolean): Record<string, unknown>;
  transcript(): Array<Record<string, unknown>>;
}
export function createAiChatSession(deps: Record<string, unknown>): AiChatSession;
