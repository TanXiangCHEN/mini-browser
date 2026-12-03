/** electron/agent/vision.mjs 的类型声明。只声明测试与实际调用用到的导出。 */

export declare const VISION_MAX_EDGE: number;
export declare const VISION_REF_PREFIX: string;
export declare const GRID_SCRIPT: string;
export declare const REMOVE_GRID_SCRIPT: string;
export declare const PROBE_SCRIPT: string;

export declare function isVisionRef(value: unknown): boolean;
export declare function toCdpPoint(
  imageX: unknown,
  imageY: unknown,
  geometry: Record<string, unknown>,
): { x: number; y: number };
export declare function looksBlocked(hit: unknown): boolean;
export declare function fingerprintChanged(a: unknown, b: unknown): boolean;
export declare function readbackChanged(a: unknown, b: unknown): boolean;

export interface VisionGeometry {
  cssW: number;
  cssH: number;
  dpr: number;
  zoom: number;
  scale: number;
  imageW: number;
  imageH: number;
  origW: number;
  origH: number;
  imageScale: number;
}

export interface VisionResult {
  ok?: boolean;
  ref?: string;
  image?: string;
  w?: number;
  h?: number;
  geometry?: VisionGeometry;
  point?: { x: number; y: number };
  changed?: boolean;
  navigated?: boolean;
  verified?: boolean;
  [key: string]: unknown;
}

export interface VisionSession {
  see(params?: { maxEdge?: number }): Promise<VisionResult>;
  clickAt(params?: {
    ref?: string;
    x?: unknown;
    y?: unknown;
    source?: string;
  }): Promise<VisionResult>;
  invalidate(): void;
  isFresh(): boolean;
}

export interface VisionDeps {
  send?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  attach?: () => Promise<void>;
  execute?: (code: string) => Promise<unknown>;
  capture?: (opts?: { maxEdge?: number }) => Promise<Record<string, unknown>>;
  url?: () => string;
  zoom?: () => number;
}

export declare function createVisionSession(deps?: VisionDeps): VisionSession;
export declare function createVisionFromWc(wc: unknown): VisionSession;
