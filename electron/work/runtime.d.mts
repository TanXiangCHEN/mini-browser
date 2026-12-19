import type { NormalizedWorkConfig } from './contracts.mjs';
import type { WorkRun } from './run-store.mjs';

export interface WorkRuntime {
  begin(input: {
    runId: string;
    convId?: string;
    turnId?: string;
    goalPreview?: string;
    config: NormalizedWorkConfig;
  }): WorkRun | { ok: false; code: string; error: string };
  executeTool(input: {
    runId: string;
    call: { name: string; args?: Record<string, unknown> };
    context?: Record<string, unknown>;
    signal?: AbortSignal | null;
  }): Promise<unknown>;
  pause(runId: string): { ok: true; status: 'paused' } | { ok: false; code: string; error: string };
  resume(
    runId: string,
  ): { ok: true; status: 'running' } | { ok: false; code: string; error: string };
  finish(
    runId: string,
    input?: { status?: 'done' | 'failed' | 'interrupted' | 'stopped'; errorCode?: string },
  ): Record<string, unknown>;
  recordVerification(runId: string, verification: Record<string, unknown>): Record<string, unknown>;
  stop(runId: string, reason?: string): Record<string, unknown>;
  cancelAll(reason?: string): Record<string, unknown>;
  state(runId: string): WorkRun | null;
  markInterrupted(): Record<string, unknown>;
  activeIds(): string[];
}

export function createWorkRuntime(options: {
  runStore: {
    createRun(input: Record<string, unknown>): WorkRun | Record<string, unknown>;
    update(runId: string, patch: Record<string, unknown>): unknown;
    appendEvent(runId: string, event: Record<string, unknown>): unknown;
    get(runId: string): WorkRun | null;
    markInterrupted(): Record<string, unknown>;
  };
  registry: {
    execute(input: {
      runId: string;
      call: { name: string; args?: Record<string, unknown> };
      signal?: AbortSignal | null;
      context?: Record<string, unknown>;
    }): Promise<unknown>;
  };
  approval?: {
    cancelRun?(runId: string, reason?: string): Record<string, unknown>;
  };
  processRegistry?: { stopRun(runId: string, reason?: string): Record<string, unknown> };
  runCleanup?: (runId: string) => void;
  events?: { emit(event: Record<string, unknown>): void };
  log?: (message: string) => void;
}): WorkRuntime;
