export declare const P4_DESKTOP_READ_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export declare const P4_DESKTOP_WRITE_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export declare const P4_TOOL_DEFS: ReadonlyArray<Record<string, unknown>>;
export declare const P4_WRITE_TOOL_NAMES: ReadonlySet<string>;
export declare const P4_TOOL_NAMES: ReadonlySet<string>;
export declare function selectP4ToolDefinitions(input?: {
  enabled?: boolean;
  desktop?: 'off' | 'read' | 'write-approved';
}): Array<Record<string, unknown>>;
export declare function projectP4TraceArguments(
  name: string,
  args?: Record<string, unknown>,
): Record<string, unknown> | null;
