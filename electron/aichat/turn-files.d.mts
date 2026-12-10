export interface TurnFileChange {
  kind: 'patch';
  target: string;
  backup: string;
}

export interface TurnFileSandbox {
  kind: 'sandbox';
  path: string;
}

export interface TurnFileRollbackResult {
  ok: boolean;
  turnId: string;
  restored: string[];
  skipped: string[];
  errors: Array<{ path: string; error: string }>;
}

export interface TurnFileStore {
  record(
    turnId: string,
    change: TurnFileChange | TurnFileSandbox | Record<string, unknown>,
  ): { ok: boolean; code?: string; count?: number };
  list(turnId: string): Array<TurnFileChange | TurnFileSandbox>;
  rollback(turnId: string): TurnFileRollbackResult;
  drop(turnId: string): { ok: boolean };
  count(): number;
}

export declare function createTurnFileStore(deps?: {
  file: string;
  workspaceRoot: string;
  backupRoot: string;
  sandboxRoot: string;
  quarantineDir: string;
  fs?: Record<string, unknown>;
  log?: (msg: string) => void;
  now?: () => number;
}): TurnFileStore;

export declare const MAX_TURNS: number;
export declare const MAX_ITEMS_PER_TURN: number;
