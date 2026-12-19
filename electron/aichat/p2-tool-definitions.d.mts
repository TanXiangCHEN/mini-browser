export interface P2ModelTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const P2_WORKSPACE_TOOL_DEFS: ReadonlyArray<P2ModelTool>;
export const P2_PATCH_TOOL_DEFS: ReadonlyArray<P2ModelTool>;
export const P2_PROCESS_TOOL_DEFS: ReadonlyArray<P2ModelTool>;
export const P2_TOOL_DEFS: ReadonlyArray<P2ModelTool>;
export function selectP2ToolDefinitions(input?: {
  flags?: Record<string, boolean>;
  workspaceReady?: boolean;
  groups?: Array<'workspace' | 'patch' | 'process'>;
}): P2ModelTool[];
