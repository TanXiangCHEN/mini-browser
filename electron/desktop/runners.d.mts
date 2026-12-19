export declare function registerRealRunners(
  controller: Record<string, any>,
  options?: Record<string, unknown>,
): Record<string, any>;
export declare function createSemanticBridge(options?: Record<string, unknown>): {
  run(
    task: Record<string, unknown>,
    context?: { signal?: AbortSignal | null },
  ): Promise<Record<string, any>>;
  stopAll(reason?: string): Promise<{ ok: true }>;
  close(reason?: string): Promise<{ ok: true }>;
};
