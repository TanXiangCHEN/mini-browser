export interface VerificationCommand {
  command: string;
  args: string[];
  label: string;
}

export interface VerificationSelection {
  ok: boolean;
  source?: 'run' | 'agents' | 'package' | 'none';
  commands: VerificationCommand[];
  notices?: Array<{ code: string; message: string }>;
  code?: string;
  error?: string;
}

export declare function selectVerificationPlan(input?: {
  explicit?: unknown[];
  agentsText?: string;
  agents?: Array<{ path?: string; text?: string }>;
  packageJson?: { scripts?: Record<string, unknown> };
}): VerificationSelection;

export declare function extractAgentsVerification(
  input?: Record<string, unknown>,
): VerificationSelection;
export declare function sanitizeVerificationRecord(value: unknown): Record<string, unknown>;
export declare function recordVerification(input: {
  runStore: { update(runId: string, patch: Record<string, unknown>): unknown };
  runId: string;
  verification: unknown;
}): Record<string, unknown>;

export declare const MAX_VERIFICATION_COMMANDS: number;
export declare const MAX_VERIFICATION_FIELD_CHARS: number;
