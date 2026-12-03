/** electron/agent/failure.mjs 的类型声明。 */

export interface FailSpec {
  retry: boolean;
  hint: { action: string; [key: string]: unknown };
  text: string;
}

export declare const FAIL_CODES: Readonly<Record<string, FailSpec>>;

/** 「重新取快照即可恢复」的统一语义族：AX_STALE / PICK_OCCLUDED / VIEW_CHANGED。 */
export declare const RESNAPSHOT_CODES: readonly string[];

export declare function isResnapshotCode(code: unknown): boolean;

export declare function fail(
  code: string,
  detail?: string,
  hint?: Record<string, unknown>,
): Error & { code: string; hint: Record<string, unknown>; retryable: boolean };

export declare function recoverFrom(error: unknown): {
  code: string;
  retryable: boolean;
  hint: Record<string, unknown>;
  text: string;
  resnapshot: boolean;
};
