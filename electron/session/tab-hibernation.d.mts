/** electron/session/tab-hibernation.mjs 的类型声明（Task 7 多标签休眠）。只声明实际导出。 */

export declare const DEFAULT_MAX_LIVE_TABS: number;
export declare const DEFAULT_IDLE_MS: number;
export declare const DEFAULT_PRESSURE_COOLDOWN_MS: number;
export declare const DEFAULT_PRESSURE_RATIO: number;
export declare const DEFAULT_PRESSURE_MIN_BYTES: number;
export declare const DEFAULT_PRESSURE_MAX_BYTES: number;
export declare const TAB_CONTEXT_SCRIPT: string;

export interface SleepEntry {
  id: string | number;
  active?: boolean;
  audible?: boolean;
  loading?: boolean;
  pinned?: boolean;
  keepAlive?: boolean;
  suspended?: boolean;
  hibernated?: boolean;
  lastActiveAt?: number;
  createdAt?: number;
}

export interface CandidateOptions {
  maxLiveTabs?: number;
  idleMs?: number;
  pressure?: boolean;
  now?: number;
  limit?: number;
}

export declare function isProtectedEntry(entry: SleepEntry | null | undefined): boolean;
export declare function chooseHibernationCandidates(
  entries: SleepEntry[],
  options?: CandidateOptions,
): string[];

export interface MemorySample {
  usedBytes: number;
  thresholdBytes: number;
  underPressure: boolean;
}

export interface MemoryPressureMonitor {
  readonly thresholdBytes: number;
  sample(): MemorySample;
  take(at?: number): boolean;
  reset(): void;
}

export declare function createMemoryPressureMonitor(options?: {
  getMetrics?: () => Array<{ memory?: { workingSetSize?: number } }>;
  now?: () => number;
  totalMemoryBytes?: number;
  ratio?: number;
  minBytes?: number;
  maxBytes?: number;
  cooldownMs?: number;
}): MemoryPressureMonitor;

export interface TabContext {
  url: string;
  title: string;
  scrollX: number;
  scrollY: number;
}

export declare function captureTabContext(
  wc: unknown,
  timeoutMs?: number,
): Promise<TabContext | null>;
export declare function restoreTabContext(
  wc: unknown,
  context: Pick<TabContext, 'scrollX' | 'scrollY'> | null | undefined,
): Promise<boolean>;
