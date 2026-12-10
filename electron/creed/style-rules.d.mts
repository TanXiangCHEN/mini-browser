export declare const RULE_KINDS: readonly ['aesthetic', 'style-guide'];
export declare const MAX_RULES: 12;
export declare const MAX_RULE_TEXT: 240;
export interface StyleRule {
  readonly id: string;
  readonly kind: 'aesthetic' | 'style-guide';
  readonly scene: string;
  readonly text: string;
  readonly source: string;
  readonly layer?: 'workspace' | 'checklist' | 'aesthetic' | 'style-guide' | 'final';
}
export declare function normalizeRule(raw: unknown): StyleRule | null;
export declare function mergeRules(raw: unknown): StyleRule[];
export declare function rulesForScene(rules: unknown, scene?: unknown): StyleRule[];
export declare function styleRulesText(rules: unknown, scene?: unknown): string;
export declare function parseRulesJson(text: unknown): StyleRule[];
export declare function toRulesJson(rules: unknown): string;
