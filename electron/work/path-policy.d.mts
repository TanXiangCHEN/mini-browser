export type PathMode = 'read' | 'write';
export type PathScope = 'inside' | 'outside' | 'protected';

export interface PathPolicyFs {
  existsSync(path: string): boolean;
  realpathSync(path: string): string;
}

export interface PathPolicy {
  root(): string;
  canonicalize(
    target: string,
    options?: { mustExist?: boolean },
  ): { ok: true; path: string; existed: boolean } | { ok: false; code: string; error: string };
  classify(
    target: string,
    mode?: PathMode,
  ): { ok: true; path: string; scope: PathScope } | { ok: false; code: string; error: string };
  inside(target: string): boolean;
  snapshot(): {
    root: string;
    protectedRoots: string[];
    platform: string;
  };
}

export function createPathPolicy(options: {
  root: string;
  protectedRoots?: string[];
  fs?: PathPolicyFs;
  platform?: NodeJS.Platform;
}): PathPolicy;
