export interface ChatterDeps {
  report?: (input: Record<string, unknown>) => unknown;
  styleId?: string;
  runId?: string;
  lookupTask?: (taskId: string) => Record<string, unknown> | null;
  onLog?: (msg: string) => void;
}
export declare function adminPrefix(styleId?: string): string;
export declare function createChatter(deps?: ChatterDeps): {
  onEvent(event?: Record<string, unknown>): void;
  count(): number;
};
