export declare const USABLE_DIR: '可用';
export declare const QUARANTINE_DIR: '旧稿-不要用';
export declare function safeTopic(raw: unknown): string;
export declare function usableName(topic: unknown, ext?: string): string;

export interface MovedFile {
  from: string;
  to: string;
}
export interface WorkspaceResult {
  ok: boolean;
  code?: string | null;
  error?: string;
  topic?: string;
  name?: string;
  path?: string;
  quarantined?: MovedFile[];
  clean?: boolean;
}
export interface SingleCheck {
  ok: boolean;
  count: number;
  files: string[];
  code: string | null;
}
export interface WorkspaceStore {
  readonly dir: string;
  readonly usableDir: string;
  readonly quarantineDir: string;
  ensure(): void;
  listUsable(): string[];
  listQuarantine(): string[];
  assertSingle(topic: unknown): SingleCheck;
  commit(input: { topic: unknown; content: unknown; ext?: string }): WorkspaceResult;
  quarantine(input: { topic?: unknown; name?: string }): WorkspaceResult;
}
export declare function createWorkspaceStore(deps: {
  dir: string;
  fs?: any;
  now?: () => number;
}): WorkspaceStore;
