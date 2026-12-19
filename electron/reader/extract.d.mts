export interface TabContext {
  ok: boolean;
  reason?: string;
  url: string;
  title: string;
  text: string;
  chars: number;
  truncated: boolean;
  container?: string;
  message?: string;
}

export declare const TAB_CONTEXT_CHAR_LIMIT: number;
export declare const TAB_CONTEXT_TITLE_LIMIT: number;
export declare const TAB_CONTEXT_URL_LIMIT: number;

export declare function buildExtractScript(): string;
export declare function buildTabContextScript(maxChars?: number): string;
export declare function normalizeTabContext(
  raw: unknown,
  options?: { maxChars?: number },
): TabContext;
