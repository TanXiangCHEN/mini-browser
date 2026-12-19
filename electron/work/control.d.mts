import type { NormalizedWorkConfig } from './contracts.mjs';

export interface WorkControlEvent {
  type: string;
  runId?: string;
  [key: string]: unknown;
}

export interface WorkControlResult {
  ok: boolean;
  code?: string;
  error?: string;
  runId?: string;
  convId?: string;
  status?: string;
  id?: string;
  state?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface WorkControlOptions {
  provider?: unknown;
  gate?: {
    state?(): { pendings?: Array<Record<string, unknown>> };
    confirm?(input: Record<string, unknown>): Promise<Record<string, unknown>>;
    reject?(input: Record<string, unknown>): Record<string, unknown>;
  } | null;
  isEnabled?: () => boolean;
  isolation?: () => boolean;
  startRun?: (input: {
    windowId: number;
    runId: string;
    goal: string;
    config: NormalizedWorkConfig;
    convId: string;
  }) => Promise<WorkControlResult> | WorkControlResult;
  activeRun?: (windowId: number) => { runId: string; convId?: string } | null;
  findSession?: (runId: string) => Record<string, any> | null;
  workspaceRootFor?: (windowId: number, convId: string) => string;
  changedFiles?: (run: Record<string, unknown>) => Array<{ path: string; change?: string }>;
  emit?: (event: WorkControlEvent) => void;
  now?: () => number;
  log?: (message: string) => void;
}

export interface WorkControl {
  start(input: Record<string, unknown>, windowId?: number): Promise<WorkControlResult>;
  state(runId: string, windowId?: number): WorkControlResult;
  pause(runId: string): WorkControlResult;
  resume(runId: string): WorkControlResult;
  stop(runId: string): WorkControlResult;
  approve(input: Record<string, unknown>): Promise<WorkControlResult>;
  reject(input: Record<string, unknown>): WorkControlResult;
  rollback(runId: string): WorkControlResult;
  onRuntimeEvent(event: Record<string, unknown>): void;
  onGateEvent(event: Record<string, unknown>): void;
  activeIds(): string[];
}

export function effectsForTool(tool: string): string[];

export function createWorkControl(options?: WorkControlOptions): WorkControl;
