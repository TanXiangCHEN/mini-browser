import type { ToolRegistration } from '../tool-registry.mjs';
import type { PatchTransactionStore } from './transaction.mjs';

export declare function createPatchToolDescriptors(options: {
  transaction: PatchTransactionStore;
  gateRunners: Map<string, Record<string, unknown>>;
}): ToolRegistration[];
