/** S1-3 论文卡片类型声明（TS strict 导入用；运行时不加载）。 */
export interface PaperCard {
  ok: boolean;
  identifier: { kind: string; value: string };
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  citations: number | null;
  oaUrl: string;
  source: string;
  url: string;
  cached: boolean;
  stale: boolean;
  fetchedAt: number;
  error?: string;
  oaSource?: string;
}
export interface PaperCardApi {
  fromIdentifier(input: string): Promise<PaperCard>;
  fromText(text: string): Promise<PaperCard | null>;
  enrichOa(card: PaperCard): Promise<PaperCard>;
  kinds(): string[];
}
export function createPaperCard(deps?: { fetchers?: any }): PaperCardApi;
