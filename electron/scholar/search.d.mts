/** S2-2 聚合检索类型声明（TS strict 导入用；运行时不加载）。 */
export interface ScholarSourceState {
  name: string;
  ok: boolean;
  error?: string | null;
  count?: number;
  cached?: boolean;
  stale?: boolean;
}
export interface ScholarItem {
  doi: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  citations: number | null;
  abstract: string;
  source: string;
  url: string;
  oaUrl: string;
}
export interface ScholarSearchResult {
  ok: boolean;
  error?: string;
  query: string;
  items: ScholarItem[];
  sources: ScholarSourceState[];
  dedup: { before: number; after: number; removed: number };
  page?: { limit: number; offset: number; total: number; hasMore: boolean };
}
export interface ScholarSearchApi {
  search(query: string, opts?: { limit?: number; offset?: number }): Promise<ScholarSearchResult>;
  normalizeDoi(value: string): string;
  normalizeTitle(value: string): string;
  dedupItems<T extends { doi?: string; title: string }>(items: T[]): T[];
}
export function createScholarSearch(deps?: { fetchers?: any }): ScholarSearchApi;
export function reconstructAbstract(invertedIndex: any): string;
export function parsePubmedAbstract(xml: any): string;
export function parsePubmedAbstracts(xml: any): Map<string, string>;
export function normalizeDoi(value: string): string;
export function normalizeTitle(value: string): string;
export function dedupItems<T extends { doi?: string; title: string }>(items: T[]): T[];
