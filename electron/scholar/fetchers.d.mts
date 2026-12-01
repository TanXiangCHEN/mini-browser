/** S0-2 学术 API 客户端类型声明（TS strict 导入用；运行时不加载）。 */
export const FETCHER_KINDS: Readonly<Record<string, string>>;
export const DEFAULT_TIMEOUT_MS: number;
export const DEFAULT_CACHE_TTL_MS: number;
export const DEFAULT_MAILTO: string;
export const DEFAULT_USER_AGENT: string;

export interface FetchResult {
  ok: boolean;
  kind?: string;
  source?: string;
  data?: any;
  cached?: boolean;
  stale?: boolean;
  at?: number;
  error?: string;
}
export interface ScholarFetchers {
  byDoi(doi: string): Promise<FetchResult>;
  byCrossref(doi: string): Promise<FetchResult>;
  byOpenAlex(query: string, opts?: { perPage?: number }): Promise<FetchResult>;
  byArxiv(id: string): Promise<FetchResult>;
  byUnpaywall(doi: string): Promise<FetchResult>;
  byPmid(pmid: string): Promise<FetchResult>;
  byPmidAbstracts(pmids: string[]): Promise<FetchResult>;
  searchArxiv(query: string, opts?: { maxResults?: number }): Promise<FetchResult>;
  searchPubMed(query: string, opts?: { retmax?: number }): Promise<FetchResult>;
  kinds(): string[];
  readCache(kind: string, identifier: string): any;
}
export function createFetchers(deps?: {
  fetch?: ((url: string, opts?: any) => Promise<any>) | null;
  privacy?: any;
  cacheDir?: string;
  mailto?: string;
  userAgent?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  fs?: unknown;
  now?: () => number;
}): ScholarFetchers;
