export type AssetKind =
  | "conversation"
  | "report"
  | "csv"
  | "json"
  | "text"
  | "note"
  | "binary";

export type AssetSource = "aichat" | "workbench" | "doc" | "file";

export interface AssetProjection {
  id: string;
  convId: string;
  artifactId?: string;
  kind: AssetKind;
  title: string;
  label: string;
  source: AssetSource;
  sourceLabel: string;
  updatedAt: number;
  pinned: boolean;
  archived: boolean;
  status: string;
  messageCount?: number;
  hasFile: boolean;
  bytes?: number;
}

export interface AssetListResult {
  ok: true;
  items: AssetProjection[];
  truncated: boolean;
  total: number;
}

export interface AssetIndex {
  list(): AssetListResult;
  kinds: readonly AssetKind[];
  sources: readonly AssetSource[];
}

export declare function createAssetIndex(deps?: {
  listConversations?: () => Array<Record<string, unknown>>;
  listArtifacts?: (convId: string) => { ok: boolean; items?: Array<Record<string, unknown>> };
  listBinaryMeta?: () => Array<Record<string, unknown>>;
  now?: () => number;
  log?: (msg: string) => void;
}): AssetIndex;

export declare function assetKind(kind: unknown): AssetKind;
export declare function binaryLabel(name?: string, mime?: string): string;
export declare const ASSET_KINDS: readonly AssetKind[];
export declare const ASSET_SOURCES: readonly AssetSource[];
