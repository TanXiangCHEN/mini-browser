#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const registry = require('../app/skins/registry.cjs');
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const coreCss = readFileSync(join(ROOT, 'app.css'), 'utf8');
const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
const security = readFileSync(join(ROOT, 'scripts/check-security.mjs'), 'utf8');
const failures = [];
const check = (condition, label) => {
  if (!condition) failures.push(label);
};

const groups = Object.fromEntries(
  Object.entries(registry.GROUPS).map(([name, entry]) => [name, entry.keys.length]),
);
check(
  JSON.stringify(groups) ===
    JSON.stringify({ palette: 3, auroraPage: 1, skin8: 8, skin6: 6, ui10: 10 }),
  '主题分组数量必须为 3/1/8/6/10',
);

const keys = Object.values(registry.GROUPS).flatMap((entry) => entry.keys);
check(keys.length === 28 && new Set(keys).size === 28, '外部主题 key 必须为 28 个且唯一');

for (const [name, entry] of Object.entries(registry.GROUPS)) {
  for (const file of [entry.css, entry.script].filter(Boolean)) {
    check(existsSync(join(ROOT, file)), `${name} 资源缺失：${file}`);
  }
}

const registryAt = html.indexOf('app/skins/registry.cjs');
const loaderAt = html.indexOf('app/skin-loader.cjs');
const appAt = html.indexOf('src="app.js"');
check(
  registryAt > 0 && loaderAt > registryAt && appAt > loaderAt,
  '注册表/加载器必须在 app.js 前加载',
);
for (const script of ['skin8.cjs', 'skin6.cjs', 'ui10.cjs']) {
  check(!html.includes(`app/skins/${script}`), `${script} 不应在启动 HTML 中静态加载`);
}

check(!/function themeStartHtml(?:6|10)?\(/.test(app), 'app.js 仍包含主题 DOM 构建器');
check(!/TS_SKINS|UI10_SKINS/.test(app), 'app.js 仍包含主题 key 列表');
check(
  /function applySkin\([\s\S]{0,1200}?MB_SKINS\.ensureAndMount/.test(app),
  'applySkin 未走按需加载',
);
check(app.includes('MB_SKINS.htmlForLoaded()'), '起始页未复用已加载主题 HTML');
check(!html.includes('<script src="liquid-start.js"></script>'), '装饰粒子场仍阻塞首屏');
check(app.includes('function ensureLiquidLoaded()'), '粒子场缺少按需加载器');

// 精确匹配「主题定义块」：`html[data-skin='x']` 后带多行声明体（含 --bg/--paper 等）。
// R3 在 MBX-CSS 段保留了单行 `html[data-skin='x'] { --mbx-on: #xxx; }` 令牌行，属核心 CSS，
// 不应被误判为未拆分的主题块。
const themeBlockLeaked = (key) =>
  new RegExp(`html\\[data-skin='${key}'\\]\\s*\\{[^}]*--(bg|paper|ink|chrome|an-bg)\\b`).test(
    coreCss,
  );
check(!themeBlockLeaked('swiss'), 'SKIN8 CSS 仍留在 app.css');
check(!themeBlockLeaked('star'), 'SKIN6 CSS 仍留在 app.css');
check(!themeBlockLeaked('bento'), 'UI10 CSS 仍留在 app.css');
check(coreCss.includes('.skin-seg {'), '共享主题选择网格未留在核心 CSS');

check(builder.includes('- app/**/*'), 'builder missing app glob');
check(builder.includes('- themes/**/*'), 'builder missing themes glob');
check(security.includes('按需主题资源完整'), 'security:check 缺少按需主题断言');

if (failures.length) {
  console.error(`[skins] ${failures.length} 项失败`);
  for (const failure of failures) console.error('  FAIL ' + failure);
  process.exit(1);
}
console.log(`[skins] ALL PASS · 29 套主题，按需分组 ${JSON.stringify(groups)}`);
