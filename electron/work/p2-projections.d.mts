export declare const P2_TOOL_NAMES: ReadonlySet<string>;

export declare function projectP2ToolResult(
  name: string,
  result: unknown,
): Record<string, unknown> | null;

export declare function projectP2TraceArguments(
  name: string,
  args?: Record<string, unknown>,
): Record<string, unknown> | null;

export declare function p2ToolResultLimit(name: string): number;
