/** model3d 域公开类型（供 typecheck 与调用方提示；实现为零依赖 ESM）。 */

export interface GeometryGroups {
  material: number;
  start: number;
  count: number;
}

export interface ModelGeometry {
  kind: "panel" | "cube" | "card" | "book" | "book-page";
  width: number;
  height: number;
  thickness: number;
  border: number;
  imageWidth: number;
  imageHeight: number;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  groups?: GeometryGroups[];
  vertexCount: number;
  triangleCount: number;
  [key: string]: unknown;
}

export interface MaterialParams {
  borderColor?: string;
  roughness?: number;
  opacity?: number;
  doubleSided?: boolean;
  transparent?: boolean;
  groups?: GeometryGroups[];
}

export type GeometryKind = "panel" | "cube" | "card" | "book";
export const GEOMETRY_KINDS: readonly GeometryKind[];

export function buildPanel(opts?: {
  imageWidth?: number;
  imageHeight?: number;
  thickness?: number;
  border?: number;
}): ModelGeometry;
export function buildCube(opts?: { size?: number; depth?: number; border?: number }): ModelGeometry;
export function buildCard(opts?: {
  imageWidth?: number;
  imageHeight?: number;
  thickness?: number;
  border?: number;
  corner?: number;
  bevel?: number;
  segments?: number;
}): ModelGeometry;
export function buildBook(opts?: {
  imageWidth?: number;
  imageHeight?: number;
  thickness?: number;
  openAngle?: number;
}): ModelGeometry;
export function buildGeometry(kind?: GeometryKind | string, opts?: Record<string, unknown>): ModelGeometry;
export function validateGeometry(g: ModelGeometry): string[];
export function validateWinding(g: ModelGeometry): string[];

export function hexToFactor(value: string, alpha?: number): number[];
export function buildGlb(opts: {
  geometry: ModelGeometry;
  imageBuffer: Buffer;
  mimeType?: "image/png" | "image/jpeg";
  name?: string;
  material?: MaterialParams | null;
}): Buffer;
export function parseGlb(buffer: Buffer): {
  version: number;
  json: Record<string, any>;
  chunks: Array<{ type: number; data: Buffer }>;
  bin: Buffer;
  embeddedImage: boolean;
};

export function buildObj(opts: {
  geometry: ModelGeometry;
  textureName?: string;
  name?: string;
  material?: MaterialParams | null;
}): Buffer;
export function buildMtl(opts?: { textureName?: string; material?: MaterialParams | null }): Buffer;

export function createModel3DService(deps: {
  workspacePath: () => string | null;
  now?: () => Date;
  log?: (message: string) => void;
  onExported?: (entry: {
    name: string;
    kind: string;
    format: string;
    bytes: number;
    files: string[];
    createdAt: string;
  }) => void;
}): {
  exportModel(args: {
    dataUrl: string;
    format?: "glb" | "obj";
    filename?: string;
    params?: {
      kind?: GeometryKind | string;
      thickness?: number;
      border?: number;
      corner?: number;
      bevel?: number;
      openAngle?: number;
      segments?: number;
      imageWidth?: number;
      imageHeight?: number;
      material?: MaterialParams;
    };
  }): {
    ok: boolean;
    error?: string;
    format?: "glb" | "obj";
    path?: string;
    name?: string;
    bytes?: number;
    files?: Array<{ name: string; bytes: number }>;
    createdAt?: string;
    geometry?: { kind: string; width: number; height: number; thickness: number };
  };
  previewGeometry(args: { dataUrl: string; params?: Record<string, unknown> }): {
    ok: boolean;
    error?: string;
    geometry?: ModelGeometry;
    material?: MaterialParams;
  };
  status(): { ok: boolean; workspaceReady: boolean; formats: string[]; online: boolean; note: string };
};

export function assertNoNetwork(intent?: unknown, reason?: string): true;
export function auditRecord(opts?: {
  format?: string;
  bytes?: number;
  ok?: boolean;
  now?: () => Date;
}): { at: string; event: string; format: string; bytes: number; ok: boolean };
