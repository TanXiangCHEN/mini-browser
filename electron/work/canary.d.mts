/**
 * electron/work/canary.mjs 的类型声明（Task 15 / U5）。
 * 纯逻辑放量控制与回滚演练状态机；测试直接调用。
 */

export const CANARY_STAGES: readonly string[];
export const STAGE_ROLLOUT: Readonly<Record<string, number>>;
export const DEFAULT_CYCLES_REQUIRED: number;
export const ROLLBACK_STATES: readonly string[];

export interface CanaryResult {
  ok: boolean;
  code?: string;
  error?: string;
  [key: string]: any;
}

export interface CanarySnapshot {
  key?: string;
  stage?: string;
  rollout?: number;
  cleanCycles?: number;
  cyclesRequired?: number;
  next?: string | null;
  history?: Array<Record<string, unknown>>;
  drills?: Array<Record<string, unknown>>;
  stages?: string[];
  flags?: Array<Record<string, unknown>>;
  [key: string]: any;
}

export interface Canary {
  snapshot(key?: string): CanarySnapshot | null;
  reportCycle(key: string, input?: any): CanaryResult;
  promote(key: string): CanaryResult;
  emergencyStop(key: string, reason?: string): CanaryResult;
  setInternal(key: string): CanaryResult;
  startDrill(key: string): CanaryResult;
  drillStep(key: string, action: string, observations?: any): CanaryResult;
  nextStageOf(stage: string): string | null;
  limits(): { cyclesRequired: number; stages: string[] };
}

export function createCanary(deps?: any): Canary;
