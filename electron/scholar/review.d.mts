/** S5-3 综述流水线类型声明（TS strict 导入用；运行时不加载）。 */
export interface ReviewPipeline {
  collect(input: any): Promise<any>;
  extract(collected: any): { ok: boolean; rows: any[]; missing: number };
  toCsv(structured: any): string;
  draft(structured: any, collected: any): any;
  run(input: any): Promise<any>;
}
export function createReviewPipeline(deps: {
  search: { search(q: string, opts?: { limit?: number }): Promise<any> };
  artifacts?: any;
  trace?: any;
  scholarService?: any;
}): ReviewPipeline;
