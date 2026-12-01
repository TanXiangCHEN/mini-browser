/** vendor pdf.js 的最小类型声明（仅 S4 抽取所需；运行时不加载）。 */
export interface PdfDocument {
  numPages: number;
  getPage(pageNo: number): Promise<{
    getTextContent(): Promise<{
      items: Array<{ str?: string; transform?: number[]; width?: number; height?: number }>;
    }>;
  }>;
  destroy(): Promise<void>;
}
export interface PdfLoadingTask {
  promise: Promise<PdfDocument>;
}
export function getDocument(params: any): PdfLoadingTask;
export const GlobalWorkerOptions: { workerSrc: string };
export const version: string;
