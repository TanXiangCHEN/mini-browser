#!/usr/bin/env node
/**
 * 快捷键注册表门禁：让 app/shortcuts-registry.cjs 成为唯一真相源。
 *
 * 四道校验：
 *   1. 表自身合法（combo 唯一 / 撞保留键写明授权 / scope+kind 枚举）
 *   2. 每个 both-scope 的 forward action 都在 app.js 的 onShortcut 分派里
 *   3. 每个 both-scope 的 forward action 都在 main.mjs 的 before-input-event 转发里
 *   4. UI 焦点 keydown 与网页视图转发路径的关键 action 对齐（防只接一条路径）
 *
 * 不解析 HTML 结构，只做稳定的源码文本匹配——与 check-p1 / check-workbench 同风格，
 * 避免 DOM 改动导致误报。真正的端到端按键由 selftest 真机验证。
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const registry = require('../app/shortcuts-registry.cjs');
const ui = readFileSync(join(ROOT, 'app.js'), 'utf8');
const main = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');

let total = 0;
const failures = [];
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};
const has = (src, needle) => src.includes(needle);

// 1. 表自身
const problems = registry.validate();
check(
  problems.length === 0,
  `注册表自校验（${problems.length ? problems.join('; ') : '唯一性/保留键/枚举全通过'}）`,
);
check(registry.SHORTCUTS.length >= 25, `组合键登记齐全（当前 ${registry.SHORTCUTS.length} 条）`);
check(registry.RESERVED.length >= 5, `系统保留键黑名单存在（${registry.RESERVED.length} 条）`);

// 归一化与别名解析真跑
check(registry.normalizeCombo({ ctrlKey: true, key: 't' }) === 'Ctrl+T', 'normalizeCombo：Ctrl+T');
check(registry.normalizeCombo({ altKey: true, key: 'i' }) === 'Alt+I', 'normalizeCombo：Alt+I');
check(
  registry.normalizeCombo({ ctrlKey: true, shiftKey: true, key: 'Tab' }) === 'Ctrl+Shift+Tab',
  'normalizeCombo：Ctrl+Shift+Tab',
);
check(registry.resolve('Ctrl+7')?.action === 'switch-tab:N', 'resolve：Ctrl+1..9 别名命中');
check(registry.resolve('Alt+F4') === null, 'resolve：未登记的系统键不解析');

// 2+3. 双焦点路径覆盖：转发类 action 必须在 UI onShortcut 与主进程转发里都出现
const forwarded = registry.SHORTCUTS.filter((s) => s.scope === 'both' && s.kind === 'forward');
for (const s of forwarded) {
  // 参数化 action（如 switch-tab:N）在源码里是带冒号的前缀，用基名匹配。
  const base = s.action.endsWith(':N') ? s.action.slice(0, -1) : s.action;
  const uiHit = has(ui, `action === '${s.action}'`) || has(ui, `action.startsWith('${base}')`);
  const mainHit = has(main, `"${s.action}"`) || has(main, `"${base}`);
  check(uiHit, `UI 转发分派存在：${s.action}`);
  check(mainHit, `主进程转发存在：${s.action}`);
}

// 4. 关键自定义键的 UI 焦点 keydown 分支（防主进程有、UI 没有）
const uiKeydown = [
  ["key === 'v'", 'Alt+V 直填'],
  ["key === 'i'", 'Alt+I 入库'],
  ["key === 't'", 'Ctrl+T 新标签'],
  ["key === 'w'", 'Ctrl+W 关标签'],
  ["key === 'l'", 'Ctrl+L 地址栏'],
];
for (const [needle, label] of uiKeydown) {
  check(has(ui, needle), `UI 焦点 keydown：${label}`);
}
// 主进程 before-input-event 的转发出口必须存在
check(
  has(main, 'before-input-event') && has(main, 'omnibox:shortcut'),
  '主进程网页焦点转发出口存在',
);

console.log(`\n[shortcuts] ${total - failures.length}/${total} 通过`);
if (failures.length) {
  console.error('[shortcuts] 失败项：');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('[shortcuts] 全部通过');
