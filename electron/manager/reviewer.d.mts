/** electron/manager/reviewer.mjs 的类型声明。 */

export interface ReviewChecklist {
  total: number;
  failed: { id: string; reason: string }[];
  passed: number;
  complete: boolean;
  source: string;
}
export interface ReviewVerdict {
  verdict: 'pass' | 'fail';
  reasons: string[];
  ok: boolean;
  parsed?: boolean;
  checklist?: ReviewChecklist;
}

export declare function parseVerdict(
  text: string,
  opts?: { allowedIds?: Set<string> | string[] },
): {
  verdict: 'pass' | 'fail';
  reasons: string[];
  parsed: boolean;
  checklist: ReviewChecklist;
};
export declare function mechanicalChecklist(
  artifact: unknown,
  acceptance: unknown,
  items: { id: string }[],
): ReviewChecklist;

export interface ReviewerOptions {
  send?: (messages: Record<string, unknown>[], temperature?: number) => Promise<{ text: string }>;
  onLog?: (message: string) => void;
}

export interface Reviewer {
  review(input: Record<string, unknown>): Promise<ReviewVerdict>;
}

export declare function createReviewer(options?: ReviewerOptions): Reviewer;
