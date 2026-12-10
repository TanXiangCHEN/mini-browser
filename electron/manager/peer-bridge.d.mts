export interface PeerBridgeDeps {
  baseUrl?: string;
  fetchImpl?: (
    url: string,
    init: Record<string, unknown>,
  ) => Promise<{
    ok: boolean;
    status?: number;
    json?: () => Promise<any>;
    text?: () => Promise<string>;
  }>;
}

export interface ReportInput {
  token?: string;
  name?: string;
  role?: string;
  project?: string;
  content?: string;
  taskId?: string;
  artifact?: string;
  group?: string;
}

export interface ReadTaskInput {
  token?: string;
  taskId?: string;
  group?: string;
}

export interface PeerResult {
  ok: boolean;
  code?: string;
  status?: number;
  error?: string;
  taskId?: string;
  artifact?: string | null;
}

export declare function isLoopbackUrl(value: string): boolean;
export declare function createPeerBridge(deps?: PeerBridgeDeps): {
  report(input?: ReportInput): Promise<PeerResult>;
  complete(input?: ReportInput & { note?: string }): Promise<PeerResult>;
  readTask(input?: ReadTaskInput): Promise<PeerResult>;
};
