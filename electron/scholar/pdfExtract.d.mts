/** S4-0 PDF 文本抽取类型声明（TS strict 导入用；运行时不加载）。 */
export const MAX_PDF_BYTES: number;
export const MAX_PAGES: number;
export const MAX_ANCHORS: number;
export const MAX_TEXT_CHARS: number;
export const VENDOR_FILE: string;
export const VENDOR_WORKER_FILE: string;

export interface PdfAnchor {
  id: string;
  page: number;
  block: string;
  text: string;
}
export interface PdfExtractResult {
  ok: boolean;
  reason?: string;
  message?: string;
  pages?: Array<{
    page: number;
    blocks: Array<{ id: string; page: number; text: string; sentences: string[] }>;
  }>;
  anchors?: PdfAnchor[];
  text?: string;
  stats?: {
    pages: number;
    totalPages: number;
    blocks: number;
    anchors: number;
    chars: number;
    truncated: boolean;
  };
}
export interface PdfExtractor {
  extract(filePath: string, opts?: { maxPages?: number }): Promise<PdfExtractResult>;
  chunk(
    result: PdfExtractResult,
    opts?: { maxChars?: number },
  ): Array<{ index: number; text: string }>;
}
export function createPdfExtractor(deps?: {
  loadPdfjs?: () => Promise<any>;
  fs?: any;
  log?: (line: string) => void;
}): PdfExtractor;
export function humanizePdfError(reason: string): string;
