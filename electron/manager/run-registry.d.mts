export interface RunContext {
  orch?: unknown;
  timer?: unknown;
  lastSummary?: unknown;
  lastReport?: unknown;
  groupId?: string;
  [key: string]: unknown;
}

export declare const MAX_RUNS: number;

export declare function createRunRegistry(options?: { maxRuns?: number }): {
  resolve(runId?: string): { id: string; ctx: RunContext } | null;
  add(id: string, ctx: RunContext): string | null;
  remove(id: string): boolean;
  clear(): void;
  ids(): string[];
  size(): number;
};
