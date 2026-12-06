/** electron/manager/reviewer.mjs 的类型声明。 */

export interface ReviewVerdict {
  verdict: 'pass' | 'fail';
  reasons: string[];
  ok: boolean;
  parsed?: boolean;
}

export declare function parseVerdict(text: string): {
  verdict: 'pass' | 'fail';
  reasons: string[];
  parsed: boolean;
};

export interface ReviewerOptions {
  send?: (messages: Record<string, unknown>[], temperature?: number) => Promise<{ text: string }>;
  onLog?: (message: string) => void;
}

export interface Reviewer {
  review(input: Record<string, unknown>): Promise<ReviewVerdict>;
}

export declare function createReviewer(options?: ReviewerOptions): Reviewer;
