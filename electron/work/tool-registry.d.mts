import type { WorkToolDefinition, WorkToolVisibilityConfig } from './tool-contract.mjs';

export interface ModelFunctionTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolRegistration {
  definition: WorkToolDefinition;
  modelDefinition: ModelFunctionTool;
  handler: (args: Record<string, unknown>, context: Record<string, unknown>) => Promise<unknown>;
  project: (result: unknown) => unknown;
  policyHint?: (
    args: Record<string, unknown>,
    context: Record<string, unknown>,
  ) => Record<string, unknown>;
  approvalMode?: 'none' | 'await' | 'pending' | 'legacy-gate';
  approvalTask?: (
    args: Record<string, unknown>,
    context: Record<string, unknown>,
  ) => Record<string, unknown> | null;
  shape?: (
    args: Record<string, unknown>,
  ) => { ok: true; value: Record<string, unknown> } | { ok: false; code: string; error: string };
}

export function createToolRegistry(options: {
  policy: { decide(invocation: Record<string, unknown>): Record<string, unknown> };
  approval?: {
    submitAwait?(
      task: Record<string, unknown>,
      options?: { signal?: AbortSignal | null },
    ): Promise<Record<string, unknown>>;
    submitPending?(task: Record<string, unknown>): Record<string, unknown>;
  };
  events?: { emit(event: Record<string, unknown>): void };
  log?: (message: string) => void;
}): {
  register(registration: ToolRegistration): Record<string, unknown>;
  list(config?: WorkToolVisibilityConfig): ModelFunctionTool[];
  shape(name: string, args?: Record<string, unknown>): Record<string, unknown>;
  execute(input: {
    runId?: string;
    call: { name: string; args?: Record<string, unknown> };
    context?: Record<string, unknown>;
    signal?: AbortSignal | null;
  }): Promise<unknown>;
  seal(): { ok: true; count: number };
  isSealed(): boolean;
  names(): string[];
};
