import type { ToolRegistration } from '../tool-registry.mjs';
import type { createWorkspaceService } from './service.mjs';

export function createWorkspaceReadDescriptors(options: {
  service: ReturnType<typeof createWorkspaceService>;
}): ToolRegistration[];
