export interface DistilledRule {
  readonly id: string;
  readonly layer: string;
  readonly scene: string;
  readonly text: string;
}

export interface DistillResult {
  readonly ok: boolean;
  readonly rules: import('./style-rules.mjs').StyleRule[];
  readonly distilled: DistilledRule[];
  readonly skipped: boolean;
  readonly reason: string;
}

export declare function distillConversation(input?: {
  turns?: any[];
  workEnabled?: unknown;
  goal?: unknown;
  origin?: unknown;
}): DistillResult;

export declare function distillRun(input?: {
  summary?: any;
  audit?: any[];
  goal?: unknown;
}): DistillResult;

export declare function distill(input?: { kind?: unknown; [key: string]: any }): DistillResult;
