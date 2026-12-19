export interface DesktopSemanticService {
  listWindows(input: { runId: string; appIds?: string[] }): Promise<Record<string, unknown>>;
  inspect(input: {
    runId: string;
    windowId: string;
    maxNodes?: number;
  }): Promise<Record<string, unknown>>;
  invoke(input: { runId: string; windowId: string; ref: string }): Promise<Record<string, unknown>>;
  setValue(input: {
    runId: string;
    windowId: string;
    ref: string;
    value: string;
  }): Promise<Record<string, unknown>>;
  key(input: { runId: string; windowId: string; keys: string[] }): Promise<Record<string, unknown>>;
  screenshot(input: { runId: string; windowId: string }): Promise<Record<string, unknown>>;
  launch(input: { runId: string; appId: string }): Promise<Record<string, unknown>>;
  result(input: { id: number | string; waitMs?: number }): Promise<Record<string, unknown>>;
  releaseRun(runId: string): boolean;
}

export declare function createDesktopSemanticService(
  options: Record<string, unknown>,
): DesktopSemanticService;
