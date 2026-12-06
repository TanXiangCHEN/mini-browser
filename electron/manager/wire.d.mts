/** electron/manager/wire.mjs 的类型声明。 */

export interface ManagerWireDeps {
  ipcMain: unknown;
  app: { getPath(name: string): string };
  assertTrustedSender?: (event: unknown) => { ok: boolean; error?: string };
  aiChat?: { config?: { failoverChain?: () => unknown[] } } | null;
  roundtable?: {
    taskAction?: (input: Record<string, unknown>) => unknown;
    taskList?: () => Record<string, unknown>[];
    reportWork?: (input: Record<string, unknown>) => unknown;
  } | null;
  sendToUI?: (channel: string, payload: unknown) => void;
  log?: (message: string) => void;
}

export interface ManagerWire {
  store: import('./sqlite-store.mjs').SqliteStore;
  summarizer: import('./summarizer.mjs').Summarizer;
  state(): Record<string, unknown>;
  dispose(): void;
}

export declare function setupManager(deps?: ManagerWireDeps): ManagerWire;
