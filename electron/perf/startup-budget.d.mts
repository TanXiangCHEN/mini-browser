/**
 * electron/perf/startup-budget.mjs 的类型声明（U3 启动性能预算判定）。
 */

export interface StartupSample {
  total: number;
  toReady: number;
  toWindow: number;
  toFirstPaint: number;
  degraded?: boolean;
  [key: string]: any;
}

export interface StartupBudgetSpec {
  total: { p50Hard: number; p50Target: number; p95Hard: number };
  segmentHints: Record<string, Record<string, unknown>>;
  segments: readonly string[];
  minSamples: number;
}

export interface CleanResult {
  samples: StartupSample[];
  dropped: { degraded: number; incomplete: number; invalid: number };
  total: number;
}

export interface BudgetResult {
  status: string;
  stat: { n: number; p50: number; p95: number; [key: string]: any };
  dropped: CleanResult['dropped'] | null;
  notes: string[];
  budget?: { p50Hard: number; p50Target: number; p95Hard: number };
  reason?: string;
}

export interface CompareResult {
  status: string;
  enough: boolean;
  threshold: number;
  deltaP50: number;
  deltaP95: number;
  baseline: { n: number; p50: number; p95: number; sigma: number };
  after: { n: number; p50: number; p95: number };
  reason: string;
}

export const STARTUP_BUDGET: Readonly<StartupBudgetSpec>;

export function cleanSamples(rows: unknown, opts?: { includeDegraded?: boolean }): CleanResult;
export function analyzeSegments(rows: StartupSample[]): {
  n: number;
  total: { n: number; p50: number; p95: number; [key: string]: any };
  segments: Record<string, any>;
  bottleneck: string | null;
};
export function checkBudget(rows: unknown, budget?: any, opts?: any): BudgetResult;
export function compareRuns(baselineRows: unknown, afterRows: unknown, opts?: any): CompareResult;
export function formatReport(input: {
  budget?: BudgetResult;
  segments?: ReturnType<typeof analyzeSegments>;
  compare?: CompareResult;
}): string;
export function main(
  argv?: string[],
  deps?: { readFileSync?: (path: string) => string; print?: (text: string) => void },
): { ok: boolean; [key: string]: any };
