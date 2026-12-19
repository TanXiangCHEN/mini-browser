import type { NormalizedWorkConfig } from './contracts.mjs';
import type { PathPolicy } from './path-policy.mjs';
import type { WorkToolDefinition, WorkToolRisk } from './tool-contract.mjs';

export interface WorkInvocation {
  tool: WorkToolDefinition;
  readPaths?: string[];
  writePaths?: string[];
  networkHosts?: string[];
  desktopTarget?: {
    appId: string;
    windowId: string;
    action: string;
  } | null;
  destructive?: boolean;
}

export interface WorkNormalizedInvocation {
  readPaths: string[];
  writePaths: string[];
  networkHosts: string[];
  desktopTarget: WorkInvocation['desktopTarget'];
}

export type WorkDecision =
  | {
      decision: 'allow';
      code: 'ALLOW';
      reason: string;
      risk: WorkToolRisk;
      normalized: WorkNormalizedInvocation;
    }
  | {
      decision: 'confirm';
      code: string;
      reason: string;
      risk: WorkToolRisk;
      normalized: WorkNormalizedInvocation;
    }
  | {
      decision: 'deny';
      code: string;
      error: string;
      risk: WorkToolRisk;
    };

export interface WorkPolicy {
  decide(invocation: WorkInvocation | Record<string, unknown>): WorkDecision;
  snapshot(): {
    config: NormalizedWorkConfig | null;
    configError: null | {
      ok: false;
      code: string;
      error: string;
    };
    root: string;
  };
}

export function createWorkPolicy(options: {
  config: NormalizedWorkConfig | Record<string, unknown>;
  pathPolicy: PathPolicy;
}): WorkPolicy;
