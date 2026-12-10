/** electron/manager/executor.mjs 的类型声明。 */

export declare function isLoopbackEndpoint(value: string): boolean;

export interface SendFn {
  (messages: Record<string, unknown>[], temperature?: number): Promise<{ text: string }>;
}

export interface RoundtablePort {
  taskAction?: (input: Record<string, unknown>) => any;
  taskList?: () => any[];
  stateForUI?: () => { participants?: Record<string, unknown>[] } | undefined;
}

export interface ExecutorDeps {
  send?: SendFn;
  roundtable?: RoundtablePort;
  onLog?: (message: string) => void;
  autoMatch?: boolean;
  /** 桌面 CLI 成员执行器：返回 null 表示不适用，继续走本地模型。 */
  agentDispatch?: (task: Record<string, unknown>) => Promise<{
    ok: boolean; text?: string; agent?: string; code?: string;
  } | null>;
  /** 同步探测实际执行者名，供派单结果立刻显示。 */
  agentOwner?: (task: Record<string, unknown>) => string;
}

export interface DispatchResult {
  ok: boolean;
  channel?: 'local' | 'peer';
  owner?: string;
  guest?: { id: string; name: string; role: string };
  code?: string;
  error?: string;
}

export interface CollectResult {
  artifact: string;
  status: 'done';
  channel: 'local' | 'peer';
}

export interface FinalizeResult {
  ok: boolean;
  synced: boolean;
  channel: 'local' | 'peer';
  verdict: 'pass' | 'fail';
  origin: 'model' | 'human';
  action: 'accept' | 'reject' | null;
  rtTaskId: string;
  status?: string;
  code?: string;
  error?: string;
}

export interface Executor {
  dispatch(input?: Record<string, unknown>): Promise<DispatchResult>;
  collect(input?: Record<string, unknown>): Promise<CollectResult | null>;
  finalize(input?: Record<string, unknown>): Promise<FinalizeResult>;
  pendingCount(): number;
}

export declare function createExecutor(deps?: ExecutorDeps): Executor;
