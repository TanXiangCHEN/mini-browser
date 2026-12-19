import type { NormalizedWorkConfig } from './contracts.mjs';
import type { WorkRuntime } from './runtime.mjs';
import type { WorkRun } from './run-store.mjs';
import type { ToolRegistration } from './tool-registry.mjs';

export function createWorkRuntimeProvider(options: {
  dir: string | (() => string);
  protectedRoots?: string[] | (() => string[]);
  approval?: Record<string, unknown>;
  turnFiles?: object | null;
  workGateRunners?: Map<string, any>;
  events?: { emit(event: Record<string, unknown>): void };
  extensionFactories?: Array<
    (context: {
      config: NormalizedWorkConfig;
      pathPolicy: Record<string, unknown>;
      dispatcher: Record<string, unknown>;
      registry: Record<string, unknown>;
      approval?: Record<string, unknown>;
      turnFiles?: object | null;
      workGateRunners?: Map<string, any>;
      runStore?: Record<string, any>;
    }) =>
      ToolRegistration[] | { extensions?: ToolRegistration[]; services?: Record<string, unknown> }
  >;
  log?: (message: string) => void;
  fs?: typeof import('node:fs');
}): {
  getStore(): {
    get(runId: string): WorkRun | null;
    markInterrupted(): { ok: true; count: number };
  };
  createRuntime(input: {
    config: NormalizedWorkConfig;
    dispatcher: {
      execute(
        call: { name: string; args: Record<string, unknown> },
        context: Record<string, unknown>,
      ): Promise<unknown>;
    };
    extensions?: ToolRegistration[];
  }): WorkRuntime;
  getRuntime(runId: string): {
    runtime: WorkRuntime;
    services: Record<string, unknown>;
    rollback: ((runId: string) => Record<string, unknown>) | null;
  } | null;
  listRuntimes(): string[];
};

export const WORK_CHANNELS: readonly string[];

export function registerWorkHandlers(input: {
  registerUiHandler: (channel: string, handler: (event: unknown, arg?: unknown) => unknown) => void;
  uiHandler: (
    fn: (arg: Record<string, unknown>, windowId: number) => unknown,
  ) => (event: unknown, arg?: unknown) => Promise<unknown>;
  control: Record<string, (...args: any[]) => unknown>;
}): string[];
