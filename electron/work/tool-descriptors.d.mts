import type { ToolRegistration } from './tool-registry.mjs';

export function createToolDescriptors(options: {
  dispatcher: {
    execute(
      call: { name: string; args: Record<string, unknown> },
      context: Record<string, unknown>,
    ): Promise<unknown>;
  };
}): ToolRegistration[];
