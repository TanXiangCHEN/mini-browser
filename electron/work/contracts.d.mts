export type WorkSandboxMode = 'read-only' | 'workspace-write' | 'full-access';
export type WorkApprovalMode = 'always' | 'on-risk' | 'never';
export type WorkNetworkMode = 'off' | 'allowlist' | 'on';
export type WorkDesktopMode = 'off' | 'read' | 'write-approved';
export type WorkReasoningLevel = 'auto' | 'fast' | 'balanced' | 'deep';

export interface WorkConfigInput {
  workspaceRoot?: string;
  sandbox?: WorkSandboxMode;
  approval?: WorkApprovalMode;
  network?: WorkNetworkMode;
  desktop?: WorkDesktopMode;
  reasoning?: WorkReasoningLevel;
}

export interface NormalizedWorkConfig {
  readonly version: 1;
  readonly workspaceRoot: string;
  readonly sandbox: WorkSandboxMode;
  readonly approval: WorkApprovalMode;
  readonly network: WorkNetworkMode;
  readonly desktop: WorkDesktopMode;
  readonly reasoning: WorkReasoningLevel;
}

export type WorkConfigResult =
  { ok: true; value: NormalizedWorkConfig } | { ok: false; code: string; error: string };

export const WORK_PROTOCOL_VERSION: 1;
export const WORK_SANDBOX_MODES: Readonly<{
  READ_ONLY: 'read-only';
  WORKSPACE_WRITE: 'workspace-write';
  FULL_ACCESS: 'full-access';
}>;
export const WORK_APPROVAL_MODES: Readonly<{
  ALWAYS: 'always';
  ON_RISK: 'on-risk';
  NEVER: 'never';
}>;
export const WORK_NETWORK_MODES: Readonly<{
  OFF: 'off';
  ALLOWLIST: 'allowlist';
  ON: 'on';
}>;
export const WORK_DESKTOP_MODES: Readonly<{
  OFF: 'off';
  READ: 'read';
  WRITE_APPROVED: 'write-approved';
}>;
export const WORK_REASONING_LEVELS: Readonly<{
  AUTO: 'auto';
  FAST: 'fast';
  BALANCED: 'balanced';
  DEEP: 'deep';
}>;

export function workConfigDefaults(): NormalizedWorkConfig & { workspaceRoot: string };
export function normalizeWorkConfig(
  input?: WorkConfigInput | Record<string, unknown>,
): WorkConfigResult;
