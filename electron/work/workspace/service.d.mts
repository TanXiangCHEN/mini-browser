import type { PathPolicy } from '../path-policy.mjs';

export const WORKSPACE_LIMITS: Readonly<{
  maxFiles: 20000;
  maxDepth: 12;
  maxGlobResults: 200;
  maxGrepMatches: 120;
  maxReadLines: 400;
  maxReadChars: 24000;
  maxFileBytes: 4194304;
  maxContextChars: 12000;
}>;

export interface WorkspaceFailure {
  ok: false;
  code: string;
  error: string;
}

export interface WorkspaceRefreshResult {
  ok: true;
  files: Array<{ path: string; size: number; mtimeMs: number }>;
  truncated: boolean;
  total: number;
}

export interface WorkspaceGlobResult {
  ok: true;
  paths: string[];
  total: number;
  truncated: boolean;
}

export interface WorkspaceGrepResult {
  ok: true;
  items: Array<{
    path: string;
    line: number;
    column: number;
    snippet: string;
    why: 'literal' | 'regex';
    before?: string[];
    after?: string[];
  }>;
  total: number;
  truncated: boolean;
}

export interface WorkspaceReadLinesResult {
  ok: true;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  chars: number;
  hasMore: boolean;
  nextLine?: number;
}

export function createWorkspaceService(options: {
  root: string;
  pathPolicy: PathPolicy;
  fs?: typeof import('node:fs');
  maxFiles?: number;
  maxDepth?: number;
  maxGlobResults?: number;
  maxGrepMatches?: number;
  maxReadLines?: number;
  maxReadChars?: number;
  maxFileBytes?: number;
  maxContextChars?: number;
  log?: (message: string) => void;
}): {
  root(): string;
  refresh(): WorkspaceRefreshResult | WorkspaceFailure;
  glob(input?: { pattern?: string; maxResults?: number }): WorkspaceGlobResult | WorkspaceFailure;
  grep(input?: {
    query?: string;
    mode?: 'literal' | 'regex';
    glob?: string;
    contextLines?: number;
    maxResults?: number;
  }): WorkspaceGrepResult | WorkspaceFailure;
  readLines(input: {
    path: string;
    startLine?: number;
    maxLines?: number;
  }): WorkspaceReadLinesResult | WorkspaceFailure;
  tree(input?: { dir?: string; depth?: number; maxEntries?: number }): Record<string, unknown>;
  rulesFor(targetPath?: string): Record<string, unknown>;
  readText(path: string): Record<string, unknown>;
  invalidate(): void;
  snapshot(): Record<string, unknown>;
};
