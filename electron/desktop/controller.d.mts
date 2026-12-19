export declare function classifyFailure(error: unknown): string;
export declare function createDesktopController(options?: Record<string, unknown>): {
  snapshot(): Record<string, any>;
  setEnabled(value: boolean): Record<string, any>;
  stop(reason?: string): Record<string, any>;
  resume(): Record<string, any>;
  run(task: Record<string, unknown>): Record<string, any>;
  confirm(input: Record<string, unknown>): Record<string, any>;
  rejectPending(reason?: string): Record<string, any>;
  waitFor(id: number, timeoutMs?: number): Promise<Record<string, any>>;
  isHalted(): boolean;
  isEnabled(): boolean;
  registerSemanticBridge(bridge: Record<string, any>): Record<string, any>;
  runSemantic(task: Record<string, unknown>): Promise<Record<string, any>>;
};
