export interface ModelPolicy {
  id: string;
  label: string;
  hint: string;
}
export declare const MODEL_POLICIES: Record<string, ModelPolicy>;
export declare const DEFAULT_MODEL_POLICY: string;
export declare function resolvePolicy(raw?: unknown): ModelPolicy;
export declare function publicPolicies(): ModelPolicy[];
export declare function rankChain<T>(chain: T[], policy?: unknown, role?: string): T[];
