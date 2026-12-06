/** electron/manager/executor.mjs 的类型声明。 */

export declare function isLoopbackEndpoint(value: string): boolean;

export interface SendFn {
  (messages: Record<string, unknown>[], temperature?: number): Promise<{ text: string }>;
}

export interface RoundtablePort {
  taskAction?: (input: Record<string, unknown>) => any;
  taskList?: () => any[];
}

export interface ExecutorDeps {
  send?: SendFn;
  roundtable?: RoundtablePort;
  onLog?: (message: string) => void;
}

export interface DispatchResult {
  ok: boolean;
  channel?: 'local' | 'peer';
  owner?: string;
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
