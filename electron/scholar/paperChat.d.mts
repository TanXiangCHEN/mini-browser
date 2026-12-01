/** S4-2 论文问答类型声明（TS strict 导入用；运行时不加载）。 */
export const PAPER_CHAT_SYSTEM: string;
export interface CitationVerdict {
  total: number;
  valid: number;
  invalid: string[];
  ok: boolean;
  unanchored: boolean;
}
export function verifyCitations(answer: string, validIds: string[] | Set<string>): CitationVerdict;
export function selectChunks(
  chunks: Array<{ index: number; text: string }>,
  question: string,
  opts?: { maxChunks?: number },
): Array<{ index: number; text: string }>;
export function createPaperChat(deps: {
  getSecrets: () => { endpoint: string; model: string; apiKey?: string } | null;
  chatCompletion?: (p: any) => Promise<{ text?: string }>;
}): {
  ask(opts: {
    question: string;
    chunks?: Array<{ index: number; text: string }>;
    anchors?: Array<{ id: string; page: number; block: string; text: string }>;
    history?: Array<{ role: string; content: string }>;
  }): Promise<{
    ok: boolean;
    error?: string;
    answer?: string;
    citations?: CitationVerdict;
    chunks?: number[];
    warned?: boolean;
  }>;
  verify: typeof verifyCitations;
  selectChunks: typeof selectChunks;
};
