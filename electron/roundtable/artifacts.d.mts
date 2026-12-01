/** A-03 交付物区类型声明（TS strict 导入用；运行时不加载）。 */
export function safeFileName(value: any, fallback?: string): string;
export function isUnsafeArtifactRef(ref: any): boolean;
export interface ArtifactZone {
  add(input?: {
    title?: string;
    kind?: string;
    taskId?: string;
    groupId?: string;
    by?: string;
    source?: string;
    sourceLabel?: string;
    artifactRef?: string;
    content?: any;
  }): { ok: boolean; artifactId?: string; status?: string; version?: number; error?: string };
  attach(id: string, input?: { by?: string; source?: string; content?: any }): any;
  get(id: string): any | null;
  versions(id: string): any;
  versionContent(id: string, version: number): any;
  list(opts?: { groupId?: string; taskId?: string }): any[];
  preview(id: string, limit?: number): any;
  exportPayload(id: string): any;
  review(id: string, action: string, input?: { by?: string; note?: string }): any;
  remove(id: string, confirmId?: string): any;
  isUnsafeArtifactRef(ref: any): boolean;
  root(): string;
  getJson(key: string, fallback?: any): any;
  setJson(key: string, value: any): void;
  close(): void;
}
export function createArtifactZone(deps?: {
  userDataDir: string | (() => string);
  fs?: any;
  now?: () => number;
  onLog?: (msg: string) => void;
}): ArtifactZone;
