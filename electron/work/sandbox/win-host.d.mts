export interface SandboxPlan {
  cwd: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  readRoots: string[];
  writeRoots: string[];
  network: 'off' | 'allowlist' | 'on';
  timeoutMs?: number;
  memoryMb?: number;
  cpuPercent?: number;
  maxOutputBytes?: number;
}

export interface WinSandboxHost {
  probe(): Promise<Record<string, unknown>>;
  run(
    plan: SandboxPlan,
    sink?: (event: Record<string, unknown>) => void,
    options?: { signal?: AbortSignal | null },
  ): Promise<Record<string, any>>;
  snapshot(): Record<string, unknown>;
}

export declare function createWinHost(options: Record<string, unknown>): WinSandboxHost;
export declare function validateSandboxPlan(
  plan: Record<string, unknown>,
  options?: { platform?: NodeJS.Platform },
): Record<string, any>;

export declare const SANDBOX_PROTOCOL_VERSION: 1;
export declare const SANDBOX_MAX_LINE_BYTES: number;
