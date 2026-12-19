export interface WorkToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface ToolDispatchContext {
  turnId?: string;
  signal?: AbortSignal | null;
}

export function createToolDispatcher(options: {
  deps?: Record<string, unknown>;
  getTurnId?: () => string;
  getSignal?: () => AbortSignal | null;
  getCli?: () => {
    call(
      name: string,
      args: Record<string, unknown>,
      context: { turnId: string },
    ): Promise<unknown>;
  } | null;
  classifyBrowserRisk: (
    name: string,
    args: Record<string, unknown>,
  ) => { needConfirm: boolean; word: string };
  onPlan?: (steps: string[]) => void;
  timeoutMs?: number;
}): {
  execute(call: WorkToolCall, context?: ToolDispatchContext): Promise<unknown>;
};
