/** electron/manager/failures.mjs 的类型声明（任务级失败，独立于浏览器快照族）。 */

export interface TaskFailSpec {
  retry: boolean;
  hint: { action: string; [key: string]: unknown };
  text: string;
}

export declare const TASK_FAIL_CODES: Readonly<Record<string, TaskFailSpec>>;

export declare function taskFail(
  code: string,
  detail?: string,
  hint?: Record<string, unknown>,
): Error & { code: string; hint: Record<string, unknown>; retryable: boolean };

export declare function recoverTask(error: unknown): {
  code: string;
  retryable: boolean;
  hint: Record<string, unknown>;
  text: string;
};
