export interface VoiceWorkerState {
  readonly booted: boolean;
  readonly busy: boolean;
  readonly alive: boolean;
  readonly disposed: boolean;
  readonly idleMs: number;
  readonly bootTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly startedAt: number;
}

export interface VoiceWorker {
  transcribe(file: string): Promise<string>;
  dispose(): void;
  state(): VoiceWorkerState;
}

export interface VoiceWorkerOptions {
  py?: string;
  spawn?: (...args: any[]) => any;
  env?: Record<string, string>;
  now?: () => number;
  onLog?: (message: string) => void;
  bootTimeoutMs?: number;
  requestTimeoutMs?: number;
  idleMs?: number;
}

export declare function createVoiceWorker(options?: VoiceWorkerOptions): VoiceWorker;
export default createVoiceWorker;
