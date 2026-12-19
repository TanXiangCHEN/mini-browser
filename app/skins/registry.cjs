(function (root) {
  'use strict';

  const GROUPS = Object.freeze({
    palette: Object.freeze({
      keys: Object.freeze(['argentina', 'aurora', 'dusk']),
      css: 'themes/palette.css',
      script: '',
    }),
    auroraPage: Object.freeze({
      keys: Object.freeze(['aurora-page']),
      css: 'themes/aurora-page.css',
      script: 'app/skins/aurora-page.cjs',
    }),
    skin8: Object.freeze({
      keys: Object.freeze(['swiss', 'glitch', 'ink', 'pixel', 'jelly', 'moss', 'air', 'brass']),
      css: 'themes/skin8.css',
      script: 'app/skins/skin8.cjs',
    }),
    skin6: Object.freeze({
      keys: Object.freeze(['star', 'neonfox', 'magiclib', 'deepsea', 'sakura', 'pixelpub']),
      css: 'themes/skin6.css',
      script: 'app/skins/skin6.cjs',
    }),
    ui10: Object.freeze({
      keys: Object.freeze([
        'bento',
        'glass',
        'ainative',
        'brutal',
        'clay',
        'materialyou',
        'spatial',
        'editorial',
        'neon',
        'motion',
      ]),
      css: 'themes/ui10.css',
      script: 'app/skins/ui10.cjs',
    }),
  });

  const KEY_TO_GROUP = Object.freeze(
    Object.fromEntries(
      Object.entries(GROUPS).flatMap(([group, entry]) => entry.keys.map((key) => [key, group])),
    ),
  );

  function groupFor(key) {
    return KEY_TO_GROUP[String(key || '')] || '';
  }

  const api = {
    GROUPS,
    KEY_TO_GROUP,
    groupFor,
    isThemeKey: (key) => !!groupFor(key),
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MB_SKIN_REGISTRY = api;
})(typeof window !== 'undefined' ? window : globalThis);
