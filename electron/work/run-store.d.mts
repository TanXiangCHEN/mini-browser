import type { NormalizedWorkConfig } from './contracts.mjs';

export type RunStatus =
  | 'preparing'
  | 'running'
  | 'paused'
  | 'waiting-approval'
  | 'done'
  | 'failed'
  | 'interrupted'
  | 'stopped';

export interface WorkRun {
  version: 1;
  runId: string;
  convId: string;
  turnId: string;
  goalPreview: string;
  status: RunStatus;
  config: NormalizedWorkConfig;
  plan: string[];
  stepIndex: number;
  toolCalls: number;
  approvals: number;
  errorCode: string;
  verification?: Record<string, unknown> | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkRunSummary {
  runId: string;
  convId: string;
  turnId: string;
  status: RunStatus;
  goalPreview: string;
  createdAt: number;
  updatedAt: number;
}

export interface WorkEvent {
  type: string;
  at?: number;
  round?: number;
  tool?: string;
  argHash?: string;
  ok?: boolean;
  code?: string;
  chars?: number;
  ms?: number;
  approvalId?: string;
}

export const RUN_STORE_VERSION: 1;
export const RUN_STATUS: Readonly<{
  PREPARING: 'preparing';
  RUNNING: 'running';
  PAUSED: 'paused';
  WAITING_APPROVAL: 'waiting-approval';
  DONE: 'done';
  FAILED: 'failed';
  INTERRUPTED: 'interrupted';
  STOPPED: 'stopped';
}>;

export function createRunStore(options: {
  dir: string;
  fs?: typeof import('node:fs');
  now?: () => number;
  log?: (message: string) => void;
}): {
  readonly dir: string;
  readonly runsDir: string;
  readonly eventsDir: string;
  readonly indexPath: string;
  init(): { ok: true; runs: number };
  createRun(input: {
    runId: string;
    convId?: string;
    turnId?: string;
    goalPreview?: string;
    config: NormalizedWorkConfig;
  }): WorkRun | { ok: false; code: string; error: string };
  update(
    runId: string,
    patch: Partial<
      Pick<WorkRun, 'status' | 'plan' | 'stepIndex' | 'toolCalls' | 'approvals' | 'errorCode'>
    >,
  ): { ok: true; run: WorkRun; ignored?: boolean } | { ok: false; code: string; error: string };
  finish(
    runId: string,
    input: { status: 'done' | 'failed' | 'interrupted' | 'stopped'; errorCode?: string },
  ): { ok: true; run: WorkRun; ignored?: boolean } | { ok: false; code: string; error: string };
  appendEvent(
    runId: string,
    event: WorkEvent & Record<string, unknown>,
  ): { ok: true; event: WorkEvent } | { ok: false; code: string; error: string };
  get(runId: string): WorkRun | null;
  list(options?: { convId?: string; status?: RunStatus; limit?: number }): WorkRunSummary[];
  markInterrupted(): { ok: true; count: number };
};
