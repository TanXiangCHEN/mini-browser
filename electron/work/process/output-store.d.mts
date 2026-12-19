export interface ProcessOutputStore {
  root(): string;
  prepare(input: { runId: string; processId: string }): Record<string, unknown>;
  append(input: {
    runId: string;
    processId: string;
    stream: 'stdout' | 'stderr';
    chunk: Buffer | string;
  }): Record<string, unknown>;
  read(input: {
    runId: string;
    id: string;
    stream?: 'stdout' | 'stderr';
    offset?: number;
    limit?: number;
  }): Record<string, unknown>;
  fileFor(runId: string, processId: string, stream: 'stdout' | 'stderr'): string;
}

export declare function createProcessOutputStore(options: {
  root: string;
  fs?: typeof import('node:fs');
  maxBytes?: number;
  maxReadBytes?: number;
}): ProcessOutputStore;
