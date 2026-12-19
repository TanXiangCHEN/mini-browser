export type FlagStage = 'stable' | 'rollout' | 'canary' | 'off';

export interface FlagDefinition {
  key: string;
  rollout: number;
  stage: FlagStage;
  group: string;
  description: string;
}

export interface ResolvedFlag extends FlagDefinition {
  enabled: boolean;
  bucket: number;
  source: 'rollout' | 'env-config' | 'env' | 'user';
}

export interface FlagManager {
  dir: string;
  stateFile: string;
  installId: string;
  status(): {
    ok: true;
    installHash: string;
    flags: ResolvedFlag[];
  };
  isEnabled(key: string): boolean;
  setOverride(
    key: string,
    value: boolean | null,
  ): { ok: true; flag: ResolvedFlag | undefined } | { ok: false; error: string };
  resetOverrides(): { ok: true; flags: ResolvedFlag[] };
}

export const FLAG_DEFINITIONS: ReadonlyArray<FlagDefinition>;
export function envKeyFor(key: string): string;
export function bucketFor(installId: string, key: string): number;
export function parseRolloutConfig(
  raw: unknown,
  definitions?: ReadonlyArray<FlagDefinition>,
): Record<string, number>;
export function createFlagManager(options: {
  dir: string;
  fs?: unknown;
  env?: Record<string, string | boolean | undefined>;
  definitions?: ReadonlyArray<FlagDefinition>;
  idFactory?: () => string;
}): FlagManager;
