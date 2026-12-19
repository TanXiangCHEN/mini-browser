import type { PathPolicy } from '../path-policy.mjs';

export function loadWorkspaceRules(options: {
  root: string;
  targetPath?: string;
  pathPolicy: PathPolicy;
  fs?: typeof import('node:fs');
  maxChars?: number;
}):
  | {
      ok: true;
      blocks: Array<{ path: string; text: string }>;
      chars: number;
      truncated: boolean;
      rejected: Array<{ path: string; code: string }>;
    }
  | { ok: false; code: string; error: string };
