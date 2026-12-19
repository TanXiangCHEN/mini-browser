import type { ToolRegistration } from '../tool-registry.mjs';
export declare function createProcessToolDescriptors(options: {
  processRegistry: Record<string, any>;
  workspaceRoot: string;
  workspaceService?: Record<string, unknown> | null;
  runStore?: Record<string, unknown> | null;
  gateRunners: Map<string, any>;
  fs?: typeof import('node:fs');
}): ToolRegistration[];
