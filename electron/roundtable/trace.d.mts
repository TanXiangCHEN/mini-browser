/** A-04 协作轨迹类型声明（TS strict 导入用；运行时不加载）。 */
export interface TraceEdge {
  edgeId: string;
  from: { type: string; id: string };
  to: { type: string; id: string };
  actor: string;
  role: string;
  basis: string;
  at: number;
}
export interface TraceQuery {
  ok: boolean;
  artifactId: string;
  claims: TraceEdge[];
  evidence: TraceEdge[];
  challenges: TraceEdge[];
  responses: TraceEdge[];
  acceptances: TraceEdge[];
  artifacts: TraceEdge[];
  total: number;
  truncated: boolean;
}
export interface Trace {
  record(input: any): { ok: boolean; edgeId?: string; error?: string };
  query(artifactId: string, opts?: { limit?: number }): TraceQuery;
  correct(edgeId: string, patch: any): any;
  verify(): { ok: boolean; edgeCount: number; correctionCount: number; dirty: any[] };
  stats(): any;
  list(): TraceEdge[];
  corrections(): any[];
  close(): void;
}
export function createTrace(deps?: {
  store?: { getJson(key: string, fallback: any): any; setJson(key: string, value: any): void };
  now?: () => number;
}): Trace;
