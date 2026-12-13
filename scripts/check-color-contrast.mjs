#!/usr/bin/env node
/**
 * K1–K3 配色系统对比度门禁（只读静态校验，不启动 Electron）。
 *
 * 定位：把「世界级配色」里可客观判定的部分写死成断言——
 *   1. WCAG 对比度：主/次文字 ≥7:1 / ≥4.5:1，正文链接 ≥4.5:1；
 *   2. 用途约束：浅色实心蓝/能量橙对比 <4.5，只许做图形/实心背景，
 *      正文链接必须由 --brand-text 承担（防止有人拿 --brand 写正文）；
 *   3. 阶梯健全：中性阶 --ng-1..12 明暗各 12 个、无重复、明度严格单调；
 *   4. 同源去重：--accent 必须引用 --brand（消除两种蓝）；
 *   5. 品牌语义：蓝=结构、橙=点亮 AI 的 token 仍存在。
 *
 * 色值来源：app.css 末尾 K1–K3 覆盖块（唯一真相源）。HEX 由 OKLCH 精确转换，
 * 门禁直接读 HEX——不依赖浏览器 oklch() 支持度。
 *
 * 口径：对比度是「客观护栏」，证明不了「好看」；观感仍需安装版真机人眼确认。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');

const failures = [];
let total = 0;
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};

// --- 只取 K1–K3 覆盖块，避免误读前面的旧主题块 -----------------------------
const kStart = css.indexOf('K1–K3 · 配色世界级升级');
if (kStart < 0) {
  console.error('[color-contrast] 找不到 K1–K3 覆盖块，门禁无法运行');
  process.exit(1);
}
let kBlock = css.slice(kStart);
// 块边界：只取本覆盖块，避免后续追加的新块被误扫进断言
const kBlockEnd = kBlock.indexOf('\n/* =');
if (kBlockEnd > 0) kBlock = kBlock.slice(0, kBlockEnd);

/** 取某个选择器块内的变量表：dark = :root,dark 块；light = light 块 */
function blockOf(which) {
  const anchor = which === 'dark'
    ? ':root,\nhtml[data-theme=\'dark\'] {'
    : "html[data-theme='light'] {";
  const start = kBlock.indexOf(anchor);
  if (start < 0) return '';
  const open = kBlock.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < kBlock.length; end++) {
    if (kBlock[end] === '{') depth += 1;
    if (kBlock[end] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return kBlock.slice(open + 1, end);
}
const DARK = blockOf('dark');
const LIGHT = blockOf('light');

/** 解析 --name: value;，只认字面量（含 var() 原样保留） */
function tokenMap(block) {
  const map = new Map();
  for (const line of block.split('\n')) {
    const m = line.match(/--([a-z0-9-]+):\s*([^;]+);/i);
    if (m) map.set('--' + m[1], m[2].trim());
  }
  return map;
}
const dm = tokenMap(DARK);
const lm = tokenMap(LIGHT);

// --- 色值与 WCAG 相对亮度 ---------------------------------------------------
function hexToRgb(hex) {
  const m = String(hex).match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function relLum(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const f = (x) => {
    x /= 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb.map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(hexA, hexB) {
  const la = relLum(hexA);
  const lb = relLum(hexB);
  if (la == null || lb == null) return null;
  const [hi, lo] = [la, lb].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
const val = (map, name) => map.get(name) || '';
const hexOf = (map, name) => hexToRgb(val(map, name)) ? val(map, name) : null;

// --- 1. 明暗同名同构 --------------------------------------------------------
const CORE = [
  '--ng-1', '--ng-6', '--ng-12', '--ok-success', '--ok-warning', '--ok-danger', '--ok-info',
  '--brand', '--brand-text', '--brand-strong', '--warm', '--warm-strong', '--bg', '--text', '--muted',
];
for (const name of CORE) {
  check(dm.has(name) && lm.has(name), `明暗同名同构：${name}（两套均定义）`);
}

// --- 2. 中性阶 12 级齐全 + 明度严格单调 -------------------------------------
for (const [label, map, ascending] of [['深色', dm, true], ['浅色', lm, false]]) {
  const lums = [];
  let allHex = true;
  for (let i = 1; i <= 12; i++) {
    const name = '--ng-' + i;
    const hex = hexOf(map, name);
    if (!hex) { allHex = false; break; }
    lums.push(relLum(hex));
  }
  check(allHex, `${label}中性阶 --ng-1..12 全部为合法 HEX 字面量`);
  if (allHex) {
    const unique = new Set(lums.map((x) => x.toFixed(4))).size === 12;
    check(unique, `${label}中性阶 12 级明度互不重复`);
    let mono = true;
    for (let i = 1; i < 12; i++) {
      if (ascending ? !(lums[i] > lums[i - 1]) : !(lums[i] < lums[i - 1])) mono = false;
    }
    check(mono, `${label}中性阶明度严格${ascending ? '递增' : '递减'}`);
  }
}

// --- 3. WCAG 对比度护栏 -----------------------------------------------------
const pairs = [
  ['深色 主文字/底', dm, '--ng-12', dm, '--ng-1', 7.0],
  ['深色 次文字/底', dm, '--ng-11', dm, '--ng-1', 4.5],
  ['深色 正文链接/底', dm, '--brand-text', dm, '--ng-1', 4.5],
  ['浅色 主文字/底', lm, '--ng-12', lm, '--ng-2', 7.0],
  ['浅色 次文字/底', lm, '--ng-10', lm, '--ng-2', 4.5],
  ['浅色 正文链接/底', lm, '--brand-text', lm, '--ng-2', 4.5],
];
for (const [label, m1, fg, m2, bg, min] of pairs) {
  const a = hexOf(m1, fg);
  const b = hexOf(m2, bg);
  const c = a && b ? contrast(a, b) : null;
  check(c != null && c >= min, `${label} = ${c ? c.toFixed(2) : 'N/A'}:1（≥${min}）`);
}

// --- 4. 用途约束：浅色实心蓝/橙不得当正文 -----------------------------------
const lBrand = hexOf(lm, '--brand');
const lWarm = hexOf(lm, '--warm');
const lBg = hexOf(lm, '--ng-2');
const lBrandText = hexOf(lm, '--brand-text');
if (lBrand && lWarm && lBg && lBrandText) {
  const cBrand = contrast(lBrand, lBg);
  const cWarm = contrast(lWarm, lBg);
  const cText = contrast(lBrandText, lBg);
  check(cText > cBrand && cText >= 4.5,
    `浅色正文必须用 --brand-text(${cText.toFixed(2)}) 而非 --brand(${cBrand.toFixed(2)})`);
  check(cBrand < 4.5 && cWarm < 4.5,
    `浅色 --brand(${cBrand.toFixed(2)})/--warm(${cWarm.toFixed(2)}) 对比不足，注释已限定仅图形用途`);
  check(/只可做图形\/实心背景|图形\/实心背景/.test(kBlock),
    'K 块注释注明不足 4.5 的色值只做图形/实心背景（用途约束可追溯）');
}

// --- 5. 同源去重 + 品牌语义保留 ---------------------------------------------
check(/--accent:\s*var\(--brand\)/.test(DARK) && /--accent:\s*var\(--brand\)/.test(LIGHT),
  '--accent 明暗均引用 --brand（消除两种蓝）');
check(dm.has('--brand') && dm.has('--warm') && lm.has('--brand') && lm.has('--warm'),
  '蓝=结构、橙=点亮 AI 的品牌语义 token 明暗均保留');
check(/--energy-gradient/.test(css), '蓝→橙能量渐变仍被引用（品牌资产未删）');

// --- 6. 色相迁移可验证：新蓝不同于旧蓝字面量 --------------------------------
check(!/#4da3ff|#0b6cf0/i.test(kBlock), 'K 块内不再出现旧蓝 #4da3ff/#0b6cf0');
check(!/#ff8a3d|#d96819/i.test(kBlock), 'K 块内不再出现旧橙 #ff8a3d/#d96819');

console.log(`\n[color-contrast] ${total - failures.length}/${total} 通过`);
if (failures.length) {
  console.error('[color-contrast] 失败项：');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('[color-contrast] 全部通过（客观对比度护栏；观感仍需真机人眼确认）');
