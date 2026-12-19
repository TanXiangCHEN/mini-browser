export interface WorkApprovalTask {
  app: string;
  cmd: string;
  cmdText?: string;
  label?: string;
  mutating: boolean;
  source?: string;
  capability?: string;
  level?: string;
  reason?: string;
  origin?: string;
  runId?: string;
  turnId?: string;
  argv?: string[];
  [key: string]: unknown;
}

export interface WorkApprovalProjection {
  ok: boolean;
  pending?: boolean;
  id?: string;
  runId?: string;
  state?: string;
  app?: string;
  cmd?: string;
  text?: string;
  code?: string;
  msg?: string;
  confirmed?: boolean;
  note?: string;
  cancelled?: number | boolean;
}

export function createWorkApproval(options: {
  cliGate: {
    submit(task: WorkApprovalTask): Record<string, unknown>;
    waitTerminal(
      id: string,
      timeoutMs?: number,
      signal?: AbortSignal | null,
    ): Promise<Record<string, unknown>>;
    cancelRun?(runId: string, reason?: string): Record<string, unknown>;
    cancelAll?(reason?: string): Record<string, unknown>;
    result(id: string): Record<string, unknown>;
    state(): Record<string, unknown>;
  };
}): {
  submitPending(task?: WorkApprovalTask): WorkApprovalProjection;
  submitAwait(
    task?: WorkApprovalTask,
    options?: { signal?: AbortSignal | null; timeoutMs?: number },
  ): Promise<WorkApprovalProjection>;
  cancelRun(runId: string, reason?: string): Record<string, unknown>;
  cancelAll(reason?: string): Record<string, unknown>;
  result(id: string): WorkApprovalProjection;
  state(): Record<string, unknown>;
};
