/**
 * electron/work/check-work-mode.mjs 的类型声明（Task 15 静态门禁 / U5）。
 */

export const WORK_FLAGS_DEFAULT_OFF: readonly string[];
export const WORK_LINE_BUDGET: Readonly<Record<string, number>>;

export interface WorkModeCheckItem {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface WorkModeCheckResult {
  ok: boolean;
  failed: number;
  passed: number;
  checks: WorkModeCheckItem[];
}

export interface WorkModeCheckOptions {
  root?: string;
  fs?: any;
  loadModule?: ((rel: string) => Promise<any>) | null;
  flags?: string[];
  lineBudget?: Record<string, number>;
}

export function runWorkModeCheck(opts?: WorkModeCheckOptions): Promise<WorkModeCheckResult>;
export function main(argv?: string[]): Promise<number>;
