import type { StyleRule } from './style-rules.mjs';

export interface RuleFs {
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
  readFileSync(path: string, encoding: string): string;
  writeFileSync(path: string, data: string, encoding: string): void;
}

export declare function createRuleStore(input: { file: string; fs?: RuleFs | null }): {
  readonly file: string;
  load(): StyleRule[];
  persist(rules: unknown[]): StyleRule[];
};
