import type { PathPolicy } from '../path-policy.mjs';
import type { ProcessOutputStore } from './output-store.mjs';

export interface ProcessRunRequest {
  runId: string;
  command: string;
  args?: unknown[];
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal | null;
}

export interface ProcessRegistry {
  preview(input: ProcessRunRequest): Record<string, unknown>;
  run(input: ProcessRunRequest): Promise<Record<string, unknown>>;
  stop(id: string, runId?: string, reason?: string): Record<string, unknown>;
  stopRun(runId: string, reason?: string): Record<string, unknown>;
  state(id: string, runId?: string): Record<string, unknown> | null;
  list(runId?: string): Array<Record<string, unknown>>;
  readOutput(input: {
    runId: string;
    id: string;
    offset?: number;
    limit?: number;
  }): Record<string, unknown>;
  activeCount(runId: string): number;
  isolationMode(): 'guarded' | 'sandbox-pending' | 'isolated';
  sandboxSnapshot(): Record<string, unknown>;
  output: ProcessOutputStore;
}

export declare function createProcessRegistry(options: {
  workspaceRoot: string;
  pathPolicy: PathPolicy;
  outputStore?: ProcessOutputStore;
  outputRoot?: string;
  fs?: typeof import('node:fs');
  spawn?: (...args: any[]) => any;
  killTree?: (child: any, info: Record<string, unknown>) => boolean;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  sandboxHost?: {
    run(
      plan: Record<string, unknown>,
      sink?: (event: Record<string, unknown>) => void,
      options?: { signal?: AbortSignal | null },
    ): Promise<Record<string, any>>;
    snapshot?(): Record<string, unknown>;
  } | null;
  sandbox?: {
    enabled: boolean;
    scratchRoot: string;
    readRoots?: string[];
    writeRoots?: string[];
    dependenciesRoot?: string;
    network?: 'off' | 'allowlist' | 'on';
    memoryMb?: number;
    cpuPercent?: number;
  } | null;
  trustedExecutables?: string[];
  maxConcurrent?: number;
  maxOutputBytes?: number;
  maxPreviewChars?: number;
  createId?: () => string;
  now?: () => number;
  log?: (message: string) => void;
}): ProcessRegistry;
