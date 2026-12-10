export declare const DELIVERY_READY: 'ready';
export declare const DELIVERY_PENDING: 'pending';
export interface FinalCheckItem {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly reason: string;
}
export interface DeliveryCheck {
  readonly status: 'ready' | 'pending';
  readonly checkedAt: number;
  readonly items: FinalCheckItem[];
  readonly failed: string[];
  readonly checklistTotal: number;
}
export declare function finalCheck(input: {
  tasks?: any[];
  summary?: any;
  workspace?: {
    assertSingle(topic: unknown): { ok: boolean; code?: string | null; count?: number };
  } | null;
  now?: () => number;
}): DeliveryCheck;
