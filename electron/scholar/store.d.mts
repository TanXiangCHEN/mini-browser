/** S3-1 文献库存储类型声明（TS strict 导入用；运行时不加载）。 */
export const LIBRARY_SCHEMA_VERSION: number;
export const DB_FILE: string;
export interface LibraryStore {
  version(): number;
  dbPath(): string;
  filesDir(): string;
  list(opts?: {
    query?: string;
    tag?: string;
    limit?: number;
    offset?: number;
    sort?: string;
  }): any[];
  count(opts?: { query?: string; tag?: string }): number;
  get(id: string): any | null;
  searchLibrary(opts?: { query?: string; includeNotes?: boolean; limit?: number }): {
    ok: boolean;
    code?: string;
    query: string;
    includeNotes?: boolean;
    items: Array<{
      type: string;
      kind: string;
      paperId: string;
      noteId: string;
      refId: string;
      title: string;
      anchor: string;
      at: number;
      snippet: string;
      score: number;
      sourceScore: number;
      why: string[];
    }>;
    total: number;
    engine?: string;
  };
  add(card: any): { ok: boolean; duplicate?: boolean; paper?: any };
  update(id: string, patch: any): any;
  remove(id: string): any;
  addTag(id: string, tag: string): any;
  removeTag(id: string, tag: string): any;
  addNote(id: string, text: string, anchor?: string): any;
  removeNote(id: string, noteId: string): any;
  qaList(paperId: string): any[];
  qaAdd(paperId: string, input?: { question?: string; answer?: string; citations?: any }): any;
  duplicates(): any[];
  merge(primaryId: string, duplicateIds?: string[]): any;
  attachPdf(id: string, sourcePath: string): any;
  verifyFiles(): Array<{ id: string; name: string; ok: boolean }>;
  fileInfo(name: string): any | null;
  glossaryList(): Array<{ term: string; translation: string; at: number }>;
  glossaryAdd(term: string, translation: string): any;
  glossaryRemove(term: string): any;
  applyGlossary(text: string): string;
  stats(): { papers: number; tags: number; notes: number; files: number; version: number };
  close(): void;
}
export function createLibraryStore(deps?: {
  dir: string;
  fs?: any;
  openDatabase?: (path: string) => any;
  now?: () => number;
}): LibraryStore;
