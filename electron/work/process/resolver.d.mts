import type { PathPolicy } from '../path-policy.mjs';

export interface ResolvedProcessCommand {
  ok: boolean;
  kind?: 'exe' | 'comspec';
  resolvedPath?: string;
  cwd?: string;
  env?: Record<string, string>;
  launch?: {
    file: string;
    args: string[];
    shell: false;
    windowsHide: true;
  };
  code?: string;
  error?: string;
}

export declare function scrubProcessEnvironment(
  source?: Record<string, string | undefined>,
): Record<string, string>;

export declare function resolveProcessCommand(input: {
  command?: string;
  args?: unknown[];
  cwd?: string;
  pathPolicy: PathPolicy;
  fs?: typeof import('node:fs');
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  trustedExecutables?: string[];
}): ResolvedProcessCommand;

export declare const PROCESS_ENV_ALLOWLIST: readonly string[];
