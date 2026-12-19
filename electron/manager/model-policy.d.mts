export const MODEL_POLICIES: Readonly<
  Record<
    string,
    {
      id: string;
      label: string;
      hint: string;
    }
  >
>;
export const DEFAULT_MODEL_POLICY: string;
export function resolvePolicy(raw: unknown): { id: string; label: string; hint: string };
export function publicPolicies(): Array<{ id: string; label: string; hint: string }>;
export function rankChain(
  chain: unknown[],
  policy: unknown,
  role?: string,
  reasoningLevel?: string,
): any[];
