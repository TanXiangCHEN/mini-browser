export declare const APP_PROFILES: Readonly<Record<string, Record<string, unknown>>>;
export declare function createAppProfileRegistry(
  profiles?: Record<string, Record<string, unknown>>,
): Record<string, any>;
export declare function normalizeShortcut(
  value: string | string[],
): { label: string; vk: number; mods: string[] } | null;
