export interface WorkspaceIgnoreRule {
  base: string;
  pattern: string;
  regex: RegExp;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  hasSlash: boolean;
}

export const BUILTIN_IGNORED_DIRS: readonly string[];
export function parseGitignore(text: string, base?: string): WorkspaceIgnoreRule[];
export function createWorkspaceIgnore(options: {
  root: string;
  fs?: typeof import('node:fs');
  builtinDirs?: readonly string[];
}): {
  root(): string;
  match(
    path: string,
    options?: { isDirectory?: boolean },
  ): {
    ignored: boolean;
    reason: string;
    rule: WorkspaceIgnoreRule | string | null;
  };
  rulesForPath(path: string): WorkspaceIgnoreRule[];
  refresh(): void;
};
