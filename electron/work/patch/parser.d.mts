export interface PatchLimitOptions {
  maxFiles?: number;
  maxLines?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface ParsedPatchFile {
  operation: 'add' | 'update' | 'delete';
  path: string;
  hunks: Array<{
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: Array<{ op: '+' | '-' | ' '; text: string }>;
    noNewlineOld: boolean;
    noNewlineNew: boolean;
  }>;
}

export interface PreparedPatchFile extends ParsedPatchFile {
  target: string;
  before: string;
  after: string;
  beforeBytes: number;
  afterBytes: number;
  beforeHash: string;
  afterHash: string;
}

export interface PatchPreview {
  files: Array<Record<string, unknown>>;
  totalFiles: number;
  totalAdded: number;
  totalDeleted: number;
  truncated: boolean;
}

export declare function parseMultiFilePatch(
  raw: string,
  limits?: PatchLimitOptions,
): { ok: true; files: ParsedPatchFile[] } | { ok: false; code: string; error: string };

export declare function preparePatch(input: {
  patch: string;
  pathPolicy: PathPolicy;
  fs?: typeof import('node:fs');
  limits?: PatchLimitOptions;
}):
  | { ok: true; files: PreparedPatchFile[]; preview: PatchPreview }
  | { ok: false; code: string; error: string };

export declare const PATCH_LIMITS: Readonly<{
  maxFiles: number;
  maxLines: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}>;
import type { PathPolicy } from '../path-policy.mjs';
