/**
 * electron/scholar/cite.mjs 的类型声明。
 *
 * 为什么需要：tsconfig 的 strict 覆盖 test/，测试要真正调用这些纯函数，
 * 而 .mjs 在 allowJs=false 下会触发 TS7016。只声明实际导出，保持最小面。
 */

export declare const CITE_STYLES: readonly ['apa', 'gbt7714', 'bibtex', 'csl-json'];

export interface PaperAuthor {
  family?: string;
  given?: string;
  literal?: string;
  lastName?: string;
  firstName?: string;
}

export interface PaperRecord {
  authors?: Array<PaperAuthor | string>;
  title?: string;
  year?: number | string;
  venue?: string;
  journal?: string;
  volume?: number | string;
  issue?: number | string;
  pages?: string;
  doi?: string;
  url?: string;
  publisher?: string;
}

export interface CslAuthor {
  family: string;
  given?: string;
}

export interface CslJson {
  id: string;
  type: string;
  title: string;
  author?: CslAuthor[];
  issued?: { 'date-parts': Array<Array<number | string>> };
  'container-title'?: string;
  volume?: string;
  issue?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  publisher?: string;
}

export function formatApa(record?: PaperRecord): string;
export function formatGbt7714(record?: PaperRecord): string;
export function formatBibtex(record?: PaperRecord): string;
export function formatCSLJSON(record?: PaperRecord): CslJson;
export function formatCitation(record?: PaperRecord, style?: string): string;
