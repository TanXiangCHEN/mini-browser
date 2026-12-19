import type { TabContext } from './extract.mjs';

export declare function createReaderEngine(): {
  enter: (wc: unknown) => Promise<Record<string, unknown>>;
  exit: (wc: unknown) => Promise<Record<string, unknown>>;
  probe: (wc: unknown) => Promise<Record<string, unknown>>;
  extractContext: (
    wc: unknown,
    options?: { maxChars?: number; expectedUrl?: string },
  ) => Promise<TabContext>;
};

export declare function humanize(reason: string, detail?: string): string;
