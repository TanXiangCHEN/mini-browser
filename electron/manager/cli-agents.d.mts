export interface CliAgent {
  id: string;
  name: string;
  role: string;
  command: string;
  args: string[];
  cwd: string;
  envAllowlist: string[];
}
export interface CliRunResult {
  ok: boolean;
  text?: string;
  agent?: string;
  code?: string;
  error?: string;
}
export declare function listCliAgents(participants?: unknown[]): CliAgent[];
export declare function matchCliAgent(agents?: CliAgent[], task?: Record<string, unknown>): CliAgent | null;
export declare function buildCliPrompt(task?: Record<string, unknown>, goal?: string): string;
export declare function createCliRunner(deps?: {
  spawn?: (...args: any[]) => any;
  report?: (input: Record<string, unknown>) => unknown;
  onLog?: (msg: string) => void;
  timeoutMs?: number;
}): {
  run(agent: CliAgent, task: Record<string, unknown>, opts?: { goal?: string; group?: string }): Promise<CliRunResult>;
  killAll(): void;
  pending(): number;
};
