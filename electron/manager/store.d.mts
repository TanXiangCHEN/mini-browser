/** electron/manager/store.mjs 的类型声明（M1 内存实现，M5 可换 SQLite）。 */

export interface ManagerStore {
  createRun(run: Record<string, unknown>): Record<string, unknown>;
  getRun(runId: string): Record<string, unknown> | null;
  updateRun(runId: string, patch: Record<string, unknown>): Record<string, unknown> | null;
  listRuns(): Record<string, unknown>[];
  saveTasks(runId: string, tasks: Record<string, unknown>[]): Record<string, unknown>[];
  getTasks(runId: string): Record<string, unknown>[];
  appendAudit(runId: string, entry: Record<string, unknown>): Record<string, unknown>;
  auditFor(runId: string): Record<string, unknown>[];
  clear(): void;
}

export declare function createMemoryStore(): ManagerStore;
