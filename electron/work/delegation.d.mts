/**
 * electron/work/delegation.mjs 的类型声明（Task 14 / U6）。
 * 纯逻辑模块，测试直接调用；只声明被测试与实际接线用到的导出。
 */

export interface DelegationLimits {
  MIN_CONCURRENT_INCLUDING_PARENT: number;
  MAX_CONCURRENT_INCLUDING_PARENT: number;
  DEFAULT_CONCURRENT_INCLUDING_PARENT: number;
  MAX_CHILDREN: number;
  MAX_CLAIMS_PER_RUN: number;
  MAX_PATH_CHARS: number;
  MAX_GOAL_CHARS: number;
  MAX_ROLE_CHARS: number;
  MAX_ID_CHARS: number;
}

export const DELEGATION_LIMITS: Readonly<DelegationLimits>;
export const PERMISSION_RANK: Readonly<Record<string, Readonly<Record<string, number>>>>;
export const CHILD_STATUSES: readonly string[];

export interface DelegationResult {
  ok: boolean;
  code?: string;
  error?: string;
  [key: string]: any;
}

export interface DelegationRun {
  runId: string;
  parentRunId: string;
  goal: string;
  role: string;
  status: string;
  endReason: string;
  workspaceRoot: string;
  worktree: string;
  namespace: string;
  writePaths: string[];
  reviewerId: string;
  authorId: string;
  startedAt: number;
  endedAt: number;
  review: Record<string, unknown> | null;
  [key: string]: any;
}

export interface DelegationSnapshot {
  maxConcurrent: number;
  active: number;
  runs: DelegationRun[];
}

export interface Delegation {
  start(input?: any): DelegationResult;
  status(runId: string): DelegationResult;
  cancelParent(parentRunId: string, reason?: string): DelegationResult & { cancelled: string[] };
  cancelChild(runId: string, reason?: string): DelegationResult;
  finish(runId: string, opts?: { ok?: boolean; reason?: string }): DelegationResult;
  submitReview(input?: any): DelegationResult;
  snapshot(): DelegationSnapshot;
  audit(): Array<Record<string, unknown>>;
  limits(): { maxConcurrent: number; childSlots: number };
}

export function canonicalPath(value: unknown, opts?: { platform?: string }): string;
export function pathsOverlap(a: unknown, b: unknown, opts?: { platform?: string }): boolean;
export function checkPermissionEscalation(parentConfig?: any, childConfig?: any): DelegationResult;
export function allocateWorktree(root: string, runId: string, opts?: { platform?: string }): string;
export function createDelegation(deps?: any): Delegation;
