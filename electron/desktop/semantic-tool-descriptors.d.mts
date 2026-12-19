import type { ToolRegistration } from '../work/tool-registry.mjs';

export declare function createDesktopSemanticToolDescriptors(options: {
  service: Record<string, unknown>;
}): ToolRegistration[];
