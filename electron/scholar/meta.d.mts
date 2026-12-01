/**
 * electron/scholar/meta.mjs 的类型声明。
 *
 * 为什么需要：tsconfig 的 strict 覆盖 test/，测试要真正调用这些纯函数，
 * 而 .mjs 在 allowJs=false 下会触发 TS7016。只声明实际导出，保持最小面。
 */

export declare const IDENTIFIER_KINDS: Readonly<{
  DOI: 'doi';
  ARXIV: 'arxiv';
  PMID: 'pmid';
  PMCID: 'pmcid';
}>;

export interface Identifier {
  kind: 'doi' | 'arxiv' | 'pmid' | 'pmcid';
  value: string;
}

export interface DetectedIdentifiers {
  doi: string | null;
  arxiv: string | null;
  pmid: string | null;
  pmcid: string | null;
  identifiers: Identifier[];
}

export function detectIdentifiers(input: unknown): DetectedIdentifiers;
export function normalizeIdentifier(raw: unknown): Identifier | null;
export function identifierUrl(identifier: Identifier | string): string | null;
export function isIdentifier(raw: unknown): boolean;
