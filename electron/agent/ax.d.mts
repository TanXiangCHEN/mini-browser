/** electron/agent/ax.mjs 的类型声明（P1 AX 语义快照）。只声明实际导出，保持最小面。 */

export declare const AX_INTERACTIVE_ROLES: ReadonlySet<string>;
export declare const AX_REF_PREFIX: string;

export interface AxItem {
  ref: string;
  role: string;
  name: string;
  backendNodeId: number | string;
  sensitive: boolean;
}

export interface AxParsed {
  items: AxItem[];
  count: number;
  truncated: boolean;
}

export interface AxObserve {
  mode: 'ax';
  n: number;
  i: string;
  more?: number;
}

export interface AxSnapshot extends AxParsed, AxObserve {
  url: string;
}

export declare function isAxRef(value: unknown): boolean;
export declare function parseAxTree(
  tree: { nodes?: unknown[] } | null | undefined,
  opts?: { limit?: number },
): AxParsed;
export declare function formatAxObserve(
  parsed: AxParsed | null | undefined,
  opts?: { limit?: number },
): AxObserve;

export interface AxSession {
  snapshot(limit?: number): Promise<AxSnapshot>;
  resolve(ref: string): AxItem;
  click(
    ref: string,
  ): Promise<{ ok: true; ref: string; role: string; name: string; sensitive: boolean }>;
  type(
    ref: string,
    value: unknown,
  ): Promise<{
    ok: true;
    ref: string;
    name: string;
    length: number;
    value: string;
    sensitive: boolean;
  }>;
  invalidate(): void;
  isFresh(): boolean;
}

export interface AxSessionDeps {
  send?: (method: string, params?: Record<string, unknown>) => Promise<any>;
  url?: () => string;
}

export declare function createAxSession(deps?: AxSessionDeps): AxSession;

/** 从 Electron WebContents 构造；wc 为运行时对象，声明为宽松 interface 避免引入 electron 类型 */
export declare function createAxFromWc(
  wc:
    | {
        debugger?: {
          isAttached?: () => boolean;
          attach?: (v?: string) => void;
          sendCommand: Function;
        };
        getURL?: () => string;
      }
    | null
    | undefined,
): AxSession;
