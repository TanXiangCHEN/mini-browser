export interface CliGateTask {
  app?: string;
  cmd?: string;
  cmdText?: string;
  label?: string;
  mutating?: boolean;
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

export interface CliGate {
  submit(task: CliGateTask): Record<string, unknown>;
  confirm(
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
  reject(options?: Record<string, unknown>): Record<string, unknown>;
  halt(reason?: string): Record<string, unknown>;
  resume(): Record<string, unknown>;
  cancelRun(runId: string, reason?: string): Record<string, unknown>;
  cancelAll(reason?: string): Record<string, unknown>;
  result(id: string): Record<string, unknown>;
  waitTerminal(
    id: string,
    timeoutMs?: number,
    signal?: AbortSignal | null,
  ): Promise<Record<string, unknown>>;
  state(): Record<string, unknown>;
  isHalted(): boolean;
  expireDue(): void;
  audit(): Array<Record<string, unknown>>;
}

export function createCliGate(options?: {
  run: (task: Record<string, unknown>) => Promise<unknown>;
  onEvent?: (event: Record<string, unknown>) => void;
  log?: (message: string) => void;
  auditDir?: string | null;
  auditSink?: (entry: Record<string, unknown>) => void;
  isAllowed?: (source: string, capability?: string) => boolean;
  now?: () => number;
  expiresMs?: number;
  multiQueue?: boolean;
  strictMismatch?: boolean;
  requireToken?: boolean;
  maxPending?: number;
}): CliGate;
