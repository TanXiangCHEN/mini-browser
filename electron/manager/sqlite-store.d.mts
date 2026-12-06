/** electron/manager/sqlite-store.mjs 的类型声明。 */

export interface SqliteStoreDeps {
  dir: string;
  openDatabase?: (path: string) => unknown;
  mkdir?: (p: string, o?: Record<string, unknown>) => void;
}

export interface SqliteStore {
  createRun(run: Record<string, unknown>): Record<string, unknown>;
  getRun(runId: string): Record<string, unknown> | null;
  updateRun(runId: string, patch: Record<string, unknown>): Record<string, unknown> | null;
  listRuns(): Record<string, unknown>[];
  saveTasks(runId: string, tasks: Record<string, unknown>[]): Record<string, unknown>[];
  getTasks(runId: string): Record<string, unknown>[];
  appendAudit(runId: string, entry: Record<string, unknown>): Record<string, unknown>;
  auditFor(runId: string): Record<string, unknown>[];
  clear(): void;
  close(): void;
  backendKind(): string;
}

export declare function createSqliteStore(deps: SqliteStoreDeps): SqliteStore;
