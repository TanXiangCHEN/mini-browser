/** 离线词典类型声明（TS strict 导入用；运行时不加载）。 */
export interface GlossResult {
  text: string;
  hits: number;
  total: number;
  partial: boolean;
  offline: boolean;
}
export function glossText(
  rawText: string,
  customGlossary?: Array<{ term: string; translation: string }> | Record<string, string> | null,
): GlossResult;
export function lookup(rawText: string): {
  query: string;
  kind: string;
  results: Array<{ word: string; meaning: string }>;
  offline: boolean;
};
export function dictionarySize(): number;
export const WORDS: Readonly<Record<string, string>>;
export const PHRASES: Readonly<Record<string, string>>;
