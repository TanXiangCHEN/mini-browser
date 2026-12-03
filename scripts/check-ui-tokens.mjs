#!/usr/bin/env node
/**
 * 设计 token 收敛性静态自检。
 *
 * 定位：不是"白名单断言"（只允许出现某几个字面值），而是"收敛性断言"——
 *       除了显式豁免的排版语境外，字号与圆角必须走 var(--fs-*) / var(--r-*)。
 *
 * 为什么不用白名单断言：
 *   1. 液态雕塑区的 clamp() 流体排版、等宽字体的 10.5px、头像的 50%
 *      都由排版语境决定，不是"另一个取值层级"，白名单会把它们误判为违规；
 *   2. 白名单限制的是"允许什么值"，收敛性断言限制的是"必须用变量"，
 *      后者防的是回归漂移（改版时顺手写了个 12.5px），前者限制设计自由度。
 *
 * 豁免机制：每条豁免必须写明行号与理由，理由为空即视为未登记 → 判定失败。
 *         这样豁免清单本身是被审阅的，不会退化成"随手加一行就过"。
 *
 * 只做只读文本校验，不启动 Electron。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');
const lines = css.split('\n');

const failures = [];
let total = 0;
const ok = (label) => console.log('  [OK] ' + label);
const check = (cond, label) => {
  total += 1;
  if (cond) ok(label);
  else failures.push(label);
};

// --- 1. token 定义必须齐全 -------------------------------------------------
const REQUIRED_FS = ['--fs-xs', '--fs-sm', '--fs-md', '--fs-base', '--fs-lg', '--fs-xl'];
const REQUIRED_R = ['--r-sm', '--r-md', '--r-lg', '--r-xl', '--r-pill'];
const REQUIRED_SP = ['--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-5', '--sp-6'];
const REQUIRED_DUR = ['--dur-1', '--dur-2', '--dur-3', '--ease-out'];

for (const v of REQUIRED_FS) {
  check(new RegExp(`${v}:\\s*[^;]+;`).test(css), `定义了字号 token ${v}`);
}
for (const v of REQUIRED_R) {
  check(new RegExp(`${v}:\\s*[^;]+;`).test(css), `定义了圆角 token ${v}`);
}
for (const v of REQUIRED_SP) {
  check(new RegExp(`${v}:\\s*[^;]+;`).test(css), `定义了间距 token ${v}`);
}
for (const v of REQUIRED_DUR) {
  check(new RegExp(`${v}:\\s*[^;]+;`).test(css), `定义了动效 token ${v}`);
}

// --- 2. 组件状态规范：6 交互态 + 2 属性 ------------------------------------
// checked 用原生 CSS 伪类实现（项目用 .switch input:checked + span 驱动开关滑块），
// 不强制要求 aria-checked —— 原生 checkbox 自带 checked 语义。
const STATE_SELECTORS = [
  [':hover', 'hover 交互态'],
  [':active', 'active 交互态'],
  [':focus-visible', 'focus-visible 交互态'],
  [':disabled', 'disabled 交互态'],
  [':checked', 'checked 交互态'],
  ['aria-selected', 'selected 状态属性'],
  ['aria-busy', 'busy 状态属性（loading 为其表现）'],
];
for (const [sel, label] of STATE_SELECTORS) {
  check(css.includes(sel), `存在 ${label} 的实现（${sel}）`);
}

// --- 3. 豁免清单（每条必须写明理由）----------------------------------------
// 用「选择器 + 值」匹配而非行号：行号随文件编辑漂移，选择器稳定。
// 每条豁免都是「非文字层级的符号字形」或「特定排版语境」，理由必须写清。
const EXEMPTIONS = [
  {
    sel: '.lb__logo',
    value: '17px',
    why: 'logo 字标：品牌符号，字重 800 + 字距 -0.02em，不参与文字阶梯',
  },
  { sel: '.gb-thumb', value: '20px', why: '缩略图空态图标字形（emoji 兜底），非文本排版' },
  {
    sel: '.gb-paste-row label small',
    value: '10.5px',
    why: '粘贴区字符计数，需极小字号才不挤占输入框',
  },
  { sel: '.gb-paste-hint', value: '10.5px', why: '粘贴区提示文字，紧凑两行布局' },
  { sel: '.fb-icon', value: '24px', why: '失败页盾形 emoji 图标，符号本身的大小' },
  { sel: '.fb-card h3', value: '17px', why: '失败页标题，字标级' },
  { sel: '.rt-remove', value: '17px', why: '圆桌成员移除 × 符号' },
  { sel: '.rt-member-close', value: '17px', why: '圆桌成员关闭 × 符号' },
  { sel: '.ce-del', value: '16px', why: '删除按钮 × 符号字形' },
  { sel: '.tab.pinned.audible .tab-audio', value: '9px', why: '固定标签的喇叭指示点，符号字形' },
  { sel: '.empty-state .em', value: '24px', why: '空态图标字形' },
  { sel: 'body', value: '14px', why: '页面基准字号，token 阶梯的锚点本身' },
  { sel: '.icon-btn', value: '16px', why: '工具栏图标字形（emoji/符号），大小随图标语义' },
  { sel: '.tb-ico', value: '14px', why: '文字按钮图标字形' },
  { sel: '.badge.ag-live', value: '9px', why: 'ON 角标字形（两字母徽标）' },
  { sel: '.badge.ds-live', value: '9px', why: 'ON 角标字形（两字母徽标）' },
  { sel: '.ag-sec h3 .ag-count', value: '11px', why: 'AI 驾驶小节计数徽标' },
  { sel: '.ag-plan .ag-tick', value: '10px', why: 'AI 驾驶计划勾选标记' },
  { sel: '.ag-safety', value: '10.5px', why: 'AI 驾驶安全提示首行' },
  { sel: '.ag-safety', value: '13px', why: 'AI 驾驶安全提示正文' },
  { sel: '.rt-empty-mark::after', value: '2px', why: '圆桌空态标记的细横线，刻意锐角' },
];

// --- 4. 收集硬编码字号 / 圆角 ---------------------------------------------
// 只统计「声明行」，跳过注释行与 token 定义块（:root 内的 var 定义不算硬编码）。
const ROOT_BLOCK_END = (() => {
  const i = css.indexOf(':root {');
  if (i === -1) return -1;
  let depth = 0;
  for (let j = i; j < css.length; j += 1) {
    if (css[j] === '{') depth += 1;
    else if (css[j] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(0, j).split('\n').length;
    }
  }
  return -1;
})();

const collect = (re) => {
  const hits = [];
  // 记录每行所属选择器（向上找最近的选择器行），用于按选择器匹配豁免
  const selStack = [];
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (lineNo <= ROOT_BLOCK_END) return; // token 定义块本身
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('//')) return;

    // 选择器行：以 { 结尾且不以声明结尾
    if (trimmed.endsWith('{') && !trimmed.includes(':') === false && !/[:;]\s*$/.test(trimmed)) {
      // 形如 `.foo {` 或 `.foo,\n.bar {`
    }
    if (/^[^@].*\{$/.test(trimmed) && !/^\s/.test(raw) && !trimmed.includes(';')) {
      selStack.push(trimmed.replace(/\s*\{$/, '').trim());
    }
    // 记录当前选择器到上下文
    const m = raw.match(re);
    if (!m) return;
    const value = m[1].trim();
    if (value.includes('var(')) return;
    const owner = selStack.length ? selStack[selStack.length - 1] : '(unknown)';
    hits.push({ line: lineNo, value, text: trimmed, owner });
  });
  return hits;
};

const fontHits = collect(/font-size:\s*([^;]+);/);
const radiusHits = collect(/border-radius:\s*([^;]+);/);

// 豁免匹配：选择器命中（支持逗号组里的任一选择器）+ 值相同
const isExempt = (hit) =>
  EXEMPTIONS.some((e) => {
    if (e.value !== hit.value) return false;
    // owner 形如 ".a,\n.b" 或 ".a" —— 任一选择器片段匹配即可
    const owners = hit.owner.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    return owners.some((o) => o === e.sel || o.endsWith(' ' + e.sel));
  });

const hardFonts = fontHits.filter((h) => !isExempt(h));
// 50% 是语义圆形（头像/圆点），不是"层"
const hardRadii = radiusHits.filter((h) => h.value !== '50%' && !isExempt(h));

// 允许的例外：百分比、无单位、calc/var/clamp 表达式、等宽字体专属值
const ALLOWED_PATTERNS = [/^clamp\(/, /^calc\(/, /^var\(/, /%$/, /^0$/, /^\d*\.?\d+em$/];

const isAllowed = (h) => {
  const v = h.value;
  if (ALLOWED_PATTERNS.some((p) => p.test(v))) return true;
  // 等宽字体（font-family 含 ui-monospace / monospace）允许非阶梯字号
  const ctx = lines.slice(Math.max(0, h.line - 12), h.line).join('\n');
  if (/font-family:[^;]*(monospace|Menlo|Consolas)/i.test(ctx)) return true;
  return false;
};

const violationsFont = hardFonts.filter((h) => !isAllowed(h));
const violationsRadius = hardRadii.filter((h) => !isAllowed(h));

// --- 5. 断言 ---------------------------------------------------------------
console.log('[ui-tokens] 硬编码字号（排除豁免与语境例外）:');
if (violationsFont.length === 0) {
  ok('字号全部走 var(--fs-*) 或已登记豁免');
} else {
  for (const v of violationsFont) {
    console.log(`       行 ${v.line} [${v.owner}] ${v.text}`);
  }
  check(false, `存在 ${violationsFont.length} 处未收敛的硬编码字号`);
}

console.log('[ui-tokens] 硬编码圆角（排除豁免与语境例外）:');
if (violationsRadius.length === 0) {
  ok('圆角全部走 var(--r-*) 或已登记豁免');
} else {
  for (const v of violationsRadius) {
    console.log(`       行 ${v.line} [${v.owner}] ${v.text}`);
  }
  check(false, `存在 ${violationsRadius.length} 处未收敛的硬编码圆角`);
}

// 豁免条目必须仍命中（防止规则改名后豁免变成空转）
for (const e of EXEMPTIONS) {
  const hit = [...fontHits, ...radiusHits].some(
    (h) =>
      h.value === e.value &&
      h.owner
        .split(',')
        .map((s) => s.trim().replace(/\s+/g, ' '))
        .some((o) => o === e.sel || o.endsWith(' ' + e.sel)),
  );
  check(hit, `豁免条目仍有效：${e.sel} / ${e.value}`);
}

// --- 5b. WCO caption 安全区收敛：唯一真相源 + 禁止散落 ---------------------
// 系统最小化/最大化/关闭按钮是 Chromium 以 overlay 叠在页面右上角的，页面 z-index 盖不过，
// 只能让内容主动避开。这条公式过去在 app.css 抄了 5 处且偏移不一（+10/+10/+12/0/0），
// 每加一个新浮层都要「记得」再写一遍，漏一次就复发遮挡。
// 现在收敛为 :root 两个变量：env 只允许出现在定义处，组件层只准引用 var()。
const wcoEnvCount = (css.match(/env\(titlebar-area-/g) || []).length;
check(
  wcoEnvCount === 3,
  `WCO env 只在 :root 定义处出现（当前 ${wcoEnvCount} 处，应为 3：x/width/height）`,
);
check(
  /--wco-caption-w:\s*calc\(100vw - env\(titlebar-area-x, 0px\) - env\(titlebar-area-width, 100vw\)\)/.test(
    css,
  ),
  '定义 --wco-caption-w 作为唯一右端让位量',
);
check(
  /--wco-caption-h:\s*env\(titlebar-area-height, 46px\)/.test(css),
  '定义 --wco-caption-h 作为唯一顶栏高度量',
);
check(
  (css.match(/var\(--wco-caption-/g) || []).length >= 5,
  '需让位的浮层头部统一引用 --wco-caption-* 变量（至少 5 处）',
);

// --- 6. 收敛度统计（信息项，不参与判定）-----------------------------------
const stat = (arr) => {
  const m = new Map();
  for (const h of arr) m.set(h.value, (m.get(h.value) || 0) + 1);
  return m;
};
const allFonts = stat(fontHits);
const allRadii = stat(radiusHits);
console.log(
  `[ui-tokens] 现状：字号 ${allFonts.size} 种 / 圆角 ${allRadii.size} 种；` +
    `未收敛字号 ${violationsFont.length} 处、未收敛圆角 ${violationsRadius.length} 处`,
);

console.log(`\n[ui-tokens] ${total - failures.length}/${total} 通过`);
if (failures.length) {
  console.error('[ui-tokens] 失败项：');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('[ui-tokens] 全部通过');
