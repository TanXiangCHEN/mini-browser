export type WorkEffect =
  | 'fs.read'
  | 'fs.write'
  | 'process'
  | 'network'
  | 'browser.read'
  | 'browser.write'
  | 'desktop.read'
  | 'desktop.write'
  | 'external.read'
  | 'external.write'
  | 'task.read'
  | 'system';

export type WorkToolRisk = 'read' | 'write' | 'destructive';

export interface WorkToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  effects: WorkEffect[];
  risk: WorkToolRisk;
}

export interface WorkToolVisibilityConfig {
  sandbox?: 'read-only' | 'workspace-write' | 'full-access';
  network?: 'off' | 'allowlist' | 'on';
  desktop?: 'off' | 'read' | 'write-approved';
}

export const WORK_EFFECTS: Readonly<{
  FS_READ: 'fs.read';
  FS_WRITE: 'fs.write';
  PROCESS: 'process';
  NETWORK: 'network';
  BROWSER_READ: 'browser.read';
  BROWSER_WRITE: 'browser.write';
  DESKTOP_READ: 'desktop.read';
  DESKTOP_WRITE: 'desktop.write';
  EXTERNAL_READ: 'external.read';
  EXTERNAL_WRITE: 'external.write';
  TASK_READ: 'task.read';
  SYSTEM: 'system';
}>;
export const WORK_TOOL_RISKS: Readonly<{
  READ: 'read';
  WRITE: 'write';
  DESTRUCTIVE: 'destructive';
}>;

export function validateToolDefinition(
  def: unknown,
): { ok: true; value: Readonly<WorkToolDefinition> } | { ok: false; code: string; error: string };
export function toOpenAiTool(def: WorkToolDefinition): {
  type: 'function';
  function: Pick<WorkToolDefinition, 'name' | 'description' | 'parameters'>;
};
export function toolVisible(def: WorkToolDefinition, config?: WorkToolVisibilityConfig): boolean;
export function validateToolCatalog(
  defs: WorkToolDefinition[],
  config?: WorkToolVisibilityConfig,
):
  | {
      ok: true;
      exposed: WorkToolDefinition[];
      hidden: Array<{ name: string; reason: string }>;
    }
  | { ok: false; code: string; error: string };
