/** S0-3 学术隐私门类型声明（TS strict 导入用；运行时不加载）。 */
export const SCHOLAR_HOSTS: Readonly<Record<string, string>>;
export const ALLOWED_HOSTS: readonly string[];
export const PAYLOAD_KINDS: Readonly<{ QUERY: 'query'; IDENTIFIER: 'identifier' }>;

export interface OutboundPayload {
  kind: 'query' | 'identifier';
  value: string;
}
export interface PrivacyStatus {
  enabled: boolean;
  changedAt: number;
  hosts: string[];
  payloadKinds: string[];
}
export interface ScholarPrivacy {
  status(): PrivacyStatus;
  setEnabled(next: boolean): { ok: boolean; unchanged?: boolean } & PrivacyStatus;
  assertOutbound(args: { host?: string; payload?: OutboundPayload }): {
    ok: true;
    host: string;
    payload: OutboundPayload;
  };
  auditList(limit?: number): Array<Record<string, unknown>>;
  rollback(): { ok: boolean } & PrivacyStatus;
  isEnabled(): boolean;
  hosts(): string[];
}
export function isAllowedHost(host: unknown): boolean;
export function validatePayload(payload: unknown): {
  ok: boolean;
  reason?: string;
  kind?: 'query' | 'identifier';
  value?: string;
};
export function createScholarPrivacy(deps?: {
  file?: string;
  auditFile?: string;
  fs?: unknown;
  now?: () => number;
  log?: (line: string) => void;
}): ScholarPrivacy;
