export interface RejectionInput {
  reason: unknown;
  title?: unknown;
  goal?: unknown;
  scene?: unknown;
  origin?: unknown;
}

export interface RecordedRule {
  readonly id: string;
  readonly kind: 'aesthetic' | 'style-guide';
  readonly scene: string;
  readonly text: string;
  readonly source: string;
  readonly layer: string;
}

export declare function sanitizeReason(text: unknown): string;
export declare function layerToKind(layer: unknown): 'aesthetic' | 'style-guide';
export declare function rejectionToRule(input?: RejectionInput): RecordedRule | null;
export declare function recordRejection(
  input?: RejectionInput,
  existing?: unknown[],
): {
  ok: boolean;
  added: boolean;
  code?: string;
  rule?: RecordedRule;
  rules: import('./style-rules.mjs').StyleRule[];
  layer?: string;
  scene?: string;
  reasonLayer?: string;
};
