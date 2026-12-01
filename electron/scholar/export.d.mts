/** S3-3 引文导出类型声明（TS strict 导入用；运行时不加载）。 */
export type ExportFormat = 'bibtex' | 'csl-json';
export const EXPORT_FORMATS: Readonly<{ BIBTEX: 'bibtex'; CSL_JSON: 'csl-json' }>;
export function renderExport(papers: any[], format?: ExportFormat): string;
export function parseBibtex(text: string): any[];
export function defaultFileName(format?: ExportFormat): string;
export function saveDialogFilters(
  format?: ExportFormat,
): Array<{ name: string; extensions: string[] }>;
export function assertSafeExportPath(target: string, format?: ExportFormat): string;
