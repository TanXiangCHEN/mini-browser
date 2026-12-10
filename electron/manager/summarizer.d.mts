/** electron/manager/summarizer.mjs 的类型声明。 */

export interface ReportResult {
  ok: boolean;
  runId?: string;
  dir?: string;
  summaryPath?: string;
  evidencePath?: string;
  error?: string;
}

export interface AnnounceResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

export interface SummarizerDeps {
  dir: string;
  fs?: {
    mkdirSync: (p: string, o?: Record<string, unknown>) => void;
    writeFileSync: (p: string, d: string, o?: string) => void;
    renameSync?: (from: string, to: string) => void;
    existsSync?: (p: string) => boolean;
    readdirSync?: (p: string) => string[];
  };
  report?: (input: Record<string, unknown>) => unknown;
  now?: () => number;
  workspace?: import('../creed/workspace-store.mjs').WorkspaceStore | null;
}

export interface Summarizer {
  writeReport(summary: Record<string, unknown>, audit?: Record<string, unknown>[]): ReportResult;
  announce(summary: Record<string, unknown>): AnnounceResult | Promise<AnnounceResult>;
  reportDir: string;
}

export declare function createSummarizer(deps: SummarizerDeps): Summarizer;
