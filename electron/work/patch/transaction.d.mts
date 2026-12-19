export interface PreparedPatchPreview {
  totalFiles: number;
  totalAdded: number;
  totalDeleted: number;
  truncated: boolean;
  files: Array<{
    path: string;
    operation: 'add' | 'update' | 'delete';
    added: number;
    deleted: number;
    beforeHash: string;
    afterHash: string;
    changes: Array<{ kind: '+' | '-'; text: string }>;
  }>;
}

export interface PatchTransactionCommit {
  ok: boolean;
  previewId?: string;
  runId?: string;
  turnId?: string;
  changed?: number;
  files?: Array<{
    path: string;
    operation: string;
    added: number;
    deleted: number;
    beforeHash: string;
    afterHash: string;
  }>;
  code?: string;
  error?: string;
}

export interface PatchTransactionStore {
  prepare(input: { patch: string; runId: string; turnId: string }): {
    ok: boolean;
    id?: string;
    previewId?: string;
    preview?: PreparedPatchPreview;
    code?: string;
    error?: string;
  };
  commit(input: { previewId: string; runId: string }): PatchTransactionCommit;
  rollbackRun(input: { runId: string }): Record<string, unknown>;
  discard(previewId: string): boolean;
  count(): number;
  journal(): string;
}

export declare function createPatchTransactionStore(
  options: Record<string, unknown>,
): PatchTransactionStore;
