import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const registry = require('../app/skins/registry.cjs') as {
  GROUPS: Record<string, { keys: string[]; css: string; script: string }>;
  groupFor: (key: string) => string;
  isThemeKey: (key: string) => boolean;
};

describe('skin registry', () => {
  it('28 个按需主题 key 唯一且分组数量正确', () => {
    const groups = Object.fromEntries(
      Object.entries(registry.GROUPS).map(([name, entry]) => [name, entry.keys.length]),
    );
    expect(groups).toEqual({ palette: 3, auroraPage: 1, skin8: 8, skin6: 6, ui10: 10 });
    const keys = Object.values(registry.GROUPS).flatMap((entry) => entry.keys);
    expect(keys).toHaveLength(28);
    expect(new Set(keys).size).toBe(28);
  });

  it('所有 key 都能映射到组，default 不走外部主题资源', () => {
    for (const entry of Object.values(registry.GROUPS)) {
      for (const key of entry.keys) expect(registry.groupFor(key)).toBeTruthy();
    }
    expect(registry.groupFor('default')).toBe('');
    expect(registry.isThemeKey('default')).toBe(false);
  });

  it('注册表与 app.js SKINS 的 29 个 key 完全一致', () => {
    const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
    const start = app.indexOf('const SKINS = {');
    const end = app.indexOf('\n};', start);
    expect(start).toBeGreaterThan(0);
    const block = app.slice(start, end);
    const appKeys = [...block.matchAll(/^\s{2}'?([a-z0-9-]+)'?: \{/gm)].map((match) => match[1]);
    const registryKeys = Object.values(registry.GROUPS).flatMap((entry) => entry.keys);
    expect(appKeys).toHaveLength(29);
    expect(['default', ...registryKeys]).toEqual(appKeys);
  });
});
