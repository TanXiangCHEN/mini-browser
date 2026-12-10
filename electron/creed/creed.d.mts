export interface CreedLayer {
  readonly id: 'workspace' | 'checklist' | 'aesthetic' | 'style-guide' | 'final';
  readonly label: string;
  readonly rule: string;
}
export interface CreedRule {
  readonly id: 'language' | 'plan-first' | 'engineering' | 'security' | 'verify';
  readonly label: string;
  readonly rule: string;
}
export interface CreedScene {
  readonly id: 'writing' | 'visual' | 'video' | 'code' | 'academic' | 'automation';
  readonly label: string;
  readonly keywords: readonly string[];
  readonly creed: string;
}
export interface LayerClassification {
  layer: CreedLayer['id'];
  matched: boolean;
  scores: Record<string, number>;
  reason: string;
}
export interface SceneMatch {
  scene: CreedScene['id'] | 'general';
  matched: boolean;
  scores: Record<string, number>;
  reason: string;
}

export declare const LAYERS: readonly CreedLayer[];
export declare const RULES: readonly CreedRule[];
export declare const SCENES: readonly CreedScene[];
export declare const META_RULE: {
  readonly id: 'meta';
  readonly label: string;
  readonly rule: string;
};
export declare const DEFAULT_LAYER: 'checklist';
export declare const DEFAULT_SCENE: 'general';

export declare function resolveLayer(raw: unknown): CreedLayer['id'];
export declare function resolveScene(raw: unknown): CreedScene['id'] | 'general';
export declare function classifyLayer(text: unknown): LayerClassification;
export declare function matchScene(text: unknown): SceneMatch;
export interface SelfCheckItem {
  readonly id: string;
  readonly label: string;
  readonly rule: string;
}
export declare function selfCheckItems(scene?: string): SelfCheckItem[];
export declare function selfCheckList(scene?: string): string[];
export declare function projectRuleText(
  rules: readonly { kind?: unknown; text?: unknown }[] | null | undefined,
): string;
export declare function fullCreed(): string;
export declare function compact(): string;
export declare function sceneCreed(scene: unknown): string;
export declare function chatCreed(targetText?: unknown): string;
export declare function agentCreed(
  role: 'planner' | 'reviewer' | 'executor' | string,
  scene?: string,
  rules?: readonly { kind?: unknown; text?: unknown }[],
): string;
