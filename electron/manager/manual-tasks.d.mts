/** electron/manager/manual-tasks.mjs 的类型声明。 */

export interface ManualTask {
  id: string;
  title: string;
  project: string;
  label: string;
  channel: 'local' | 'peer';
  acceptance: string;
  origin: 'user' | 'admin';
  assignee: string;
  assigneeName: string;
}

export declare const MANUAL_TASK_LIMIT: number;

export declare function normalizeManualTasks(
  raw?: readonly unknown[],
  members?: readonly unknown[],
): ManualTask[];
export declare function markAdminTasks(
  specs?: readonly unknown[],
  assignments?: Map<string, unknown>,
): ManualTask[];
export declare function mergeTasks(
  manual?: readonly unknown[],
  planned?: readonly unknown[],
  maxTasks?: number,
): Record<string, unknown>[];
