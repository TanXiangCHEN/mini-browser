/** electron/manager/orchestrator.mjs 的类型声明。 */

export declare const RUN_STATES: readonly string[];
export declare const TASK_STATES: readonly string[];
export declare const CHANNELS: readonly string[];

export interface ManagerLimits {
  minDurationMs?: number;
  maxDurationMs?: number;
  defaultDurationMs?: number;
  minTickMs?: number;
  maxTickMs?: number;
  defaultTickMs?: number;
  maxMaxTasks?: number;
  defaultMaxTasks?: number;
  maxConcurrency?: number;
  defaultConcurrency?: number;
  minTaskTimeoutMs?: number;
  maxTaskTimeoutMs?: number;
  defaultTaskTimeoutMs?: number;
  maxGraceMs?: number;
  defaultGraceMs?: number;
  maxAttempts?: number;
  defaultMaxAttempts?: number;
  maxConsecutiveErrors?: number;
}

export declare const DEFAULT_LIMITS: Readonly<Required<ManagerLimits>>;

export interface StartInput {
  goal: string;
  durationMs?: number;
  groupId?: string;
  channels?: string[];
  tickMs?: number;
  maxTasks?: number;
  concurrency?: number;
  taskTimeoutMs?: number;
  graceMs?: number;
  maxAttempts?: number;
  adminStyle?: string;
  manualTasks?: Record<string, unknown>[];
  members?: Record<string, unknown>[];
  memberIds?: string[];
  rules?: Record<string, unknown>[];
}

export declare function validateStart(
  input?: StartInput,
  limits?: ManagerLimits,
  nowMs?: number,
): { ok: true; value: Record<string, unknown> } | { ok: false; code: string; error: string };

export interface OrchestratorDeps {
  now?: () => number;
  store?: import('./store.mjs').ManagerStore;
  // 注入接口的形状由编排器内部按鸭子类型使用；声明放宽以便测试注入窄签名假实现。
  planner?: { plan: (input: any) => Promise<any> };
  executor?: {
    dispatch: (task: any) => Promise<any>;
    collect: (input: any) => Promise<any>;
    finalize?: (input: any) => Promise<any>;
  };
  reviewer?: { review: (input: any) => Promise<any> };
  limits?: ManagerLimits;
  onLog?: (event: Record<string, unknown>) => void;
  idGen?: (kind: string) => string;
  // 鸭子类型：编排器只调用 quarantine / assertSingle，测试可注入窄签名假实现。
  workspace?: {
    assertSingle?: (topic: unknown) => { ok: boolean; code?: string | null; count?: number };
    quarantine?: (input: { topic?: unknown; name?: string }) => {
      ok: boolean;
      code?: string | null;
    };
  } | null;
  ruleSource?: () => any[];
  // Task 14：父 run 停止/失败时级联取消子委派（未注入时行为不变）。
  delegation?: { cancelParent?: (parentRunId: string, reason: string) => any } | null;
  ruleSink?: (input: {
    reason: string;
    title: string;
    goal: string;
    origin: string;
    runId: string;
  }) => { ok: boolean; added?: boolean; layer?: string; scene?: string; code?: string } | null;
}

export interface Orchestrator {
  start(input: StartInput): Record<string, unknown>;
  tick(): Promise<Record<string, unknown>>;
  stop(reason?: string, mode?: 'grace' | 'immediate'): Record<string, unknown>;
  rejectHuman(taskId: string, reason?: string, by?: string): Promise<Record<string, unknown>>;
  state(): Record<string, unknown>;
  tasks(): Record<string, unknown>[];
  audit(): Record<string, unknown>[];
}

export declare function createOrchestrator(deps?: OrchestratorDeps): Orchestrator;
