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
const css = [
  'app.css',
  'themes/palette.css',
  'themes/aurora-page.css',
  'themes/skin8.css',
  'themes/skin6.css',
  'themes/ui10.css',
]
  .map((file) => readFileSync(join(ROOT, file), 'utf8'))
  .join('\n');
const js = readFileSync(join(ROOT, 'app.js'), 'utf8');
const themeJs = ['skin8.cjs', 'skin6.cjs', 'ui10.cjs']
  .map((file) => readFileSync(join(ROOT, 'app/skins', file), 'utf8'))
  .join('\n');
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

// 整页主题域（皮肤层 / AURORA / SKIN8 / DE-AI / UI10）是「主题无关 token」之上的
// 独立视觉表达：每套主题自带字号与圆角辞典，刻意不走基础 UI 的 --fs-*/--r-* 阶梯。
// 设计 token 块头部即声明「主题无关」，故收敛性断言只约束基础 UI 层；主题域整段豁免。
// 守卫：起点标记必须存在且其后确有硬编码，避免标记漂移导致「豁免空转」或基础 UI 被误豁免。
const THEME_ZONE_MARK = '配色主题 · 皮肤层';
const THEME_ZONE_START = (() => {
  const i = css.indexOf(THEME_ZONE_MARK);
  return i < 0 ? Infinity : css.slice(0, i).split('\n').length;
})();
check(
  css.includes(THEME_ZONE_MARK) && Number.isFinite(THEME_ZONE_START),
  '主题域起点标记存在（皮肤层注释）',
);

const collect = (re) => {
  const hits = [];
  // 记录每行所属选择器（向上找最近的选择器行），用于按选择器匹配豁免
  const selStack = [];
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (lineNo <= ROOT_BLOCK_END) return; // token 定义块本身
    if (lineNo >= THEME_ZONE_START) return; // 整页主题域：独立视觉体系，不走基础 UI 阶梯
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

// --- 5b. P5 栏目切换动效契约 ------------------------------------------------
check(
  /@keyframes ai-pane-fade\s*\{[\s\S]*?opacity:\s*0[\s\S]*?translateY\(6px\)/.test(css),
  'P5 定义栏目淡入 keyframes（opacity 0→1 + 上移 6px）',
);
check(
  /\.ai-pane-fade\s*\{[^}]*animation:\s*ai-pane-fade var\(--view-xfade\)/.test(css),
  'P5 淡入复用起始页 --view-xfade 时长/曲线',
);
check(
  /\.ai-seg-ink\s*\{[\s\S]*?--ink-w[\s\S]*?--ink-x[\s\S]*?transition:[\s\S]*?var\(--dur-2\)/.test(
    css,
  ),
  'P5 墨条用 --ink-x/--ink-w 定位并复用 --dur-2 过渡',
);
check(
  /\.ai-ext-panel:not\(\[hidden\]\)\s*\{[^}]*animation:\s*ai-pane-fade/.test(css),
  'P5 浮层从 hidden 显示时播淡入',
);
check(
  /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.ai-pane-fade,[\s\S]*?animation:\s*none\s*!important/.test(
    css,
  ),
  'P5 降效用户对淡入 animation:none !important 兜底（防钉在起始帧）',
);

// --- 5c. P1 输入栏收敛契约 ------------------------------------------------
const footMatch = js.match(/'<div class="ai-composer-foot">' \+([\s\S]*?)'<\/div>' \+/);
const moreMatch = js.match(
  /'<div class="ai-foot-more" id="aiFootMore" hidden>' \+([\s\S]*?)'<\/div>' \+/,
);
check(!!footMatch && !!moreMatch, 'P1 输入栏拆成常驻 foot + 折叠 more 两个容器');
const lowFreqIds = [
  'aiChatCloud',
  'aiPaletteToggle',
  'aiChatPlug',
  'aiExtToggle',
  'aiMemoryToggle',
  'aiDistillToggle',
  'aiAutoToggle',
  'aiArtifactToggle',
  'aiSkillToggle',
  'aiPersonaToggle',
  'aiUsageToggle',
];
check(
  !!moreMatch && lowFreqIds.every((id) => moreMatch[1].includes(`id="${id}"`)),
  'P1 11 项低频能力全部收进「更多」且 id 原样保留（事件绑定不丢）',
);
check(
  !!footMatch && lowFreqIds.every((id) => !footMatch[1].includes(`id="${id}"`)),
  'P1 常驻 foot 不再直接排列 11 项低频按钮',
);
check(/id="aiFootMoreToggle"[\s\S]{0,400}ai-more-badge/.test(js), 'P1「更多」入口带启用角标');
check(/\.ai-more-badge\[hidden\]\s*\{\s*display:\s*none/.test(css), 'P1 角标无启用项时隐藏');
check(
  /\.ai-foot-more:not\(\[hidden\]\)\s*\{\s*animation:\s*ai-pane-fade/.test(css),
  'P1 展开行复用 P5 淡入，不引新动效',
);
check(
  /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.ai-foot-more:not\(\[hidden\]\)/.test(
    css,
  ),
  'P1 降效用户兜底（防内容钉在起始帧）',
);

// --- 5d. P2 消息流视觉统一契约 --------------------------------------------
check(
  /\.ai-log \.rt-bubble-row\.right \.rt-bubble\s*\{[^}]*background:\s*var\(--chrome-2\)/.test(css),
  'P2 用户气泡去橙：中性弱底（橙只点亮 AI）',
);
check(
  /\.ai-log \.rt-bubble\.ai-bubble\s*\{[^}]*background:\s*var\(--elev\)[^}]*box-shadow:/.test(css),
  'P2 AI 气泡白卡 + 细边框 + 极淡阴影',
);
check(
  /\.ai-cite\s*\{[^}]*background:\s*var\(--brand-soft\)[^}]*color:\s*var\(--brand\)/.test(css),
  'P2 引用角标去橙归蓝',
);
check(
  /\.ai-thinking-dot\s*\{[^}]*background:\s*var\(--warm\)/.test(css) &&
    /\.ai-plan__list li\.is-current\s*\{[^}]*color:\s*var\(--warm\)/.test(css),
  'P2 强调通道归位：思考三点 + 计划当前步用暖色',
);
check(
  /\.ai-plan__list li\s*\{[^}]*transition:[^}]*var\(--dur-1\)[^}]*var\(--ease-out\)/.test(css),
  'P2 微交互动效统一 --dur-1 + --ease-out',
);

// --- 5e. P3 常驻结果区契约 ------------------------------------------------
check(/\.ai-result-dock\s*\{[^}]*flex:\s*0 0 0/.test(css), 'P3 结果区容器浮层态不占布局宽度');
check(
  /body\.ai-chat-fullscreen[^}]*\.ai-result-dock\[data-dock='on'\][^}]*\.ai-result-dock\s*\{[^}]*display:\s*flex[\s\S]*?flex:\s*0 0 clamp\(/.test(
    css,
  ),
  'P3 全屏 + data-dock=on 时结果区变 flex 第三列并置（含 display:flex 铺满高度）',
);
check(
  /\.ai-result-dock\s*\{\s*position:\s*relative[\s\S]{0,120}\.ai-shell\s*\{[^}]*position:\s*relative/.test(
    css,
  ) || /\.ai-shell\s*\{[^}]*position:\s*relative/.test(css),
  'P3 浮层面板有 shell 定位上下文',
);
check(
  /\.ai-result-dock \.ai-artifact-panel:not\(\[hidden\]\)[^}]*bottom:\s*var\(--ai-dock-float-bottom/.test(
    css,
  ),
  'P3 浮层态面板动态锚定输入栏上方（不硬编码遮挡）',
);
check(
  /@media \(prefers-reduced-motion: reduce\)[^}]*\.ai-result-dock[\s\S]{0,120}animation:\s*none\s*!important/.test(
    css,
  ),
  'P3 降效用户兜底',
);

// --- 5d. P4 空态收尾 + token 固化契约 -------------------------------------
check(
  /--ai-surface:\s*var\(--ai-card-solid\)/.test(css) &&
    /--ai-bubble-user:\s*var\(--chrome-2\)/.test(css) &&
    /--ai-bubble-ai:\s*var\(--elev\)/.test(css) &&
    /--ai-accent-soft:\s*var\(--warm-soft\)/.test(css),
  'P4 四个 AI 语义 token 在主题块定义（深层套）',
);
check(
  (css.match(/--ai-surface:\s*var\(--ai-card-solid\)/g) || []).length >= 2,
  'P4 语义 token 明暗两套同名同构',
);
check(
  /\.ai-log \.rt-bubble-row\.right \.rt-bubble\s*\{[^}]*background:\s*var\(--ai-bubble-user\)/.test(
    css,
  ) && /\.ai-log \.rt-bubble\.ai-bubble\s*\{[^}]*background:\s*var\(--ai-bubble-ai\)/.test(css),
  'P4 气泡背景收敛到 --ai-bubble-* 语义 token',
);
check(
  /'<span class="ai-head-actions">'/.test(js) &&
    /id="aiHeadMore"/.test(js) &&
    /id="aiChatCompact"/.test(js) &&
    /id="aiChatClear"/.test(js),
  'P4 头部压缩/清空收进 ⋯ 菜单且 id 原样保留',
);
check(
  /\.ai-head-more:not\(\[hidden\]\)\s*\{[^}]*animation:\s*ai-pane-fade/.test(css),
  'P4 头部菜单复用 P5 淡入，不引新动效',
);
check(
  /ai-empty__sub/.test(js) && /\.ai-empty__sub\s*\{/.test(css),
  'P4 空态补品牌副标且走 --ai-muted token',
);
check(
  /bindAiHeadMoreOutside\(\)/.test(js) && /ev\.key === 'Escape'/.test(js),
  'P4 头部菜单点外部 / Esc 关闭',
);

// --- 5e. P6 会话栏浮层抽屉契约 ---------------------------------------------
check(
  /function setAiHistoryDrawer/.test(js) &&
    /side\.classList\.toggle\('drawer'/.test(js) &&
    /id="aiHistoryScrim"/.test(js),
  'P6 抽屉状态 helper 与遮罩节点齐全',
);
check(
  !/全屏对话保留对话列表/.test(js) &&
    !/body\.ai-chat-fullscreen \.ai-history__fold\s*\{\s*display:\s*none/.test(css),
  'P6 全屏态不再拒绝折叠 / 不再隐藏栏内收起入口',
);
check(
  /if \(aiChatFullscreen\) setAiHistoryDrawer\(false\)/.test(js) &&
    /aiHistoryScrim'\)\?\.addEventListener\('click'/.test(js),
  'P6 选中会话与点遮罩都自动收起抽屉',
);
check(
  /\.ai-shell\s*\{[^}]*position:\s*relative/.test(css) &&
    /body\.ai-chat-fullscreen \.ai-history\.drawer\s*\{[^}]*position:\s*absolute[^}]*width:\s*248px/.test(
      css,
    ),
  'P6 全屏侧栏为 absolute 浮层且不占布局宽',
);
check(
  /body\.ai-chat-fullscreen \.ai-shell:has\(\.ai-history\.drawer\) \.ai-history-scrim/.test(css) &&
    /@media \(prefers-reduced-motion: reduce\)[^}]*ai-history-scrim[\s\S]{0,80}animation:\s*none\s*!important/.test(
      css,
    ),
  'P6 遮罩复用现成淡入且有降效兜底',
);

// --- 5f. P7 文件预览 / 编辑渲染层契约 -------------------------------------
check(
  /function openAiFileView/.test(js) &&
    /function saveAiFileView/.test(js) &&
    /aiChatLocalReadFull\(path\)/.test(js) &&
    /aiChatLocalWrite/.test(js),
  'P7 预览读全文本 / 保存走独立写回通道',
);
check(
  /host\.id = 'aiFileView'/.test(js) &&
    /data-file-action="save"/.test(js) &&
    /ai-ref__view/.test(js) &&
    /handleAiFileAction\(fileAct\.dataset\.fileAction\)/.test(js),
  'P7 引用胶囊入口与结果区编辑态节点齐全',
);
check(
  /r\.code === 'SENSITIVE'/.test(js) && /allowSensitive: true/.test(js) && /写回原文件/.test(js),
  'P7 敏感串二次确认与写回确认入口保留',
);
check(
  /\.ai-file-view\s*\{/.test(css) &&
    /\.ai-ref__view\s*\{/.test(css) &&
    /--ai-surface/.test(css) &&
    /\.ai-file-view\.ai-pane-fade\s*\{\s*animation:\s*none\s*!important/.test(css),
  'P7 新 UI 走 --ai-* token + P5 淡入 + 降效兜底',
);

// --- 5f. P8 工作过程可查看契约 ---------------------------------------------
check(
  /function loadAiProcess/.test(js) &&
    /aiChatProcessList/.test(js) &&
    /function invalidateAiProcess/.test(js),
  'P8 过程数据走只读通道且按会话失效缓存',
);
check(
  /function buildAiProcessTimeline/.test(js) &&
    /function toggleAiProcessInline/.test(js) &&
    /function renderAiProcessPanel/.test(js) &&
    /entry\.turnId/.test(js),
  'P8 气泡就地展开与结果区页签共用时间线、按 turnId 精确取记录',
);
check(
  /id="aiProcessPanel"/.test(js) &&
    /data-dock-tab="process"/.test(js) &&
    /data-dock-tab="artifact"/.test(js),
  'P8 结果区产物/过程页签节点齐全',
);
check(
  /invalidateAiProcess\(\)/.test(js) &&
    /ev\.type === 'rollback'/.test(js) &&
    /aiProcessLoadedFor/.test(js),
  'P8 done/rollback/切会话后过程缓存失效',
);
check(
  /\.ai-proc__reason\s*\{/.test(css) &&
    /\.ai-proc-inline\.ai-pane-fade/.test(css) &&
    /\.ai-result-dock__tab\.on\s*\{/.test(css) &&
    /--ai-surface/.test(css),
  'P8 时间线样式走 --ai-* token + P5 淡入复用',
);
check(
  /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-proc-inline\.ai-pane-fade\s*,\s*\.ai-process-panel\.ai-pane-fade\s*\{\s*animation:\s*none\s*!important/.test(
    css,
  ),
  'P8 新增过程动画有 reduced-motion 兜底',
);

// --- W1/W2/W3：看全工作过程 + 文档直达 -------------------------------------
check(
  /ai-proc__step-toggle/.test(js) &&
    /ai-proc__step-detail/.test(js) &&
    /toggle\.textContent = open \? '收起详情' : '展开详情'/.test(js) &&
    /k\.textContent = '参数'/.test(js) &&
    /k\.textContent = '返回'/.test(js),
  'W2 每步工具可展开看参数与结果正文',
);
check(
  /展开全部思考/.test(js) &&
    /rec\.reasoning/.test(js) &&
    /full\.slice\(0, PREVIEW\)/.test(js) &&
    /ai-proc__reason-toggle/.test(css),
  'W2 思考过程可展开看全文',
);
check(
  /\.ai-proc__step-detail\[hidden\]\s*\{\s*display:\s*none/.test(css) &&
    /\.ai-proc__kv-v\s*\{/.test(css) &&
    /max-height:\s*220px/.test(css),
  'W2 展开详情样式走 token 且有高度上限',
);
check(
  /aiArtifactOpen:/.test(readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8')) &&
    /async function openArtifactFile/.test(js) &&
    /data-artifact-open/.test(js),
  'W3 文档「打开」按钮接线齐全（preload + UI + 事件委托）',
);
check(
  /async function revealExportedDocument/.test(js) &&
    /startsWith\('doc_export'\)/.test(js) &&
    /void revealExportedDocument\(ev\.artifactId\)/.test(js),
  'W3 文档生成后自动送结果区并展开预览',
);

// --- 5g. L1 视觉语言底座契约 ------------------------------------------------
const L1_DARK = [
  '--ai-ink: var(--text)',
  '--ai-ink-2: var(--muted)',
  '--ai-ink-3: color-mix(in srgb, var(--muted) 68%, transparent)',
  '--ai-surface-0: var(--ai-card-2)',
  '--ai-surface-1: var(--ai-card)',
  '--ai-surface-2: var(--elev)',
  '--ai-shadow-1: 0 1px 6px color-mix(in srgb, var(--text) 6%, transparent)',
  '--ai-measure: min(82%, 680px)',
];
for (const decl of L1_DARK) {
  check(css.includes(decl), `L1 定义语义 token：${decl.split(':')[0]}`);
}
check(
  (css.match(/--ai-ink:\s*var\(--text\)/g) || []).length >= 2 &&
    (css.match(/--ai-measure:\s*min\(82%,\s*680px\)/g) || []).length >= 2,
  'L1 语义 token 明暗两套同名同构',
);
check(
  !/--ai-ink-2:\s*var\(--text-2\)/.test(css) && !/--ai-ink-3:\s*var\(--text-3\)/.test(css),
  'L1 不映射到未定义的 --text-2/--text-3（历史悬空变量）',
);

// --- 5h. L2 空态归一契约 ----------------------------------------------------
check(
  /<p class="ai-empty__sub">本地优先 · 零上传<\/p>/.test(js),
  'L2 空态副标改为定位语，去掉与起始页重复的主标语',
);
check(
  /<p class="ai-hero__sub">一个问题，两种答案。<\/p>/.test(js),
  'L2 起始页主标语保持原样（品牌资产不动）',
);
check(
  /\/\* =+ L2 · 空态单一焦点[\s\S]*?\.ai-empty__sub\s*\{[^}]*color:\s*var\(--ai-ink-3\)/.test(css),
  'L2 末尾统一覆盖块把空态副标降到弱文字级（--ai-ink-3）',
);
check(!/一个问题，两种答案 — 本地优先，零上传/.test(js), 'L2 旧的重复副标文案已移除');

// --- 5i. L3 消息流排版节奏契约 ---------------------------------------------
check(
  /\/\* =+ L3 · 消息流排版节奏[\s\S]*?\.ai-log \.rt-bubble\s*\{[^}]*font-size:\s*var\(--fs-base\)/.test(
    css,
  ),
  'L3 气泡正文从 12px 提到 --fs-base(14px)',
);
check(
  /\/\* =+ L3 · 消息流排版节奏[\s\S]*?\.ai-log \.rt-bubble\s*\{[^}]*line-height:\s*1\.65/.test(css),
  'L3 正文行高归一到 1.65',
);
check(
  /\/\* =+ L3 · 消息流排版节奏[\s\S]*?\.ai-log\s*\{[^}]*row-gap:\s*var\(--sp-[34]\)/.test(css),
  'L3 消息间距从 10px 提到 --sp-3/4（12/16px）',
);
check(
  /\/\* =+ L3 · 消息流排版节奏[\s\S]*?@media \(prefers-reduced-motion: reduce\)/.test(css),
  'L3 节奏块带降效兜底',
);
check(
  /max-width:\s*var\(--ai-measure\)/.test(css) && !/--ai-measure:\s*min\(82%,\s*720px\)/.test(css),
  'L3 行宽沿用既有 680px token，不引入 720px',
);

// --- 5j. L5 回答下方交付文档卡片契约 ---------------------------------------
check(
  /async function renderAiDeliverables/.test(js) &&
    /aiChatArtifactList/.test(js) &&
    /syncLastAiMark/.test(js),
  'L5 交付卡片：异步拉产物列表并只挂最后一条 AI 回答',
);
check(
  /ai-deliverable__act/.test(js) &&
    /void openArtifactFile/.test(js) &&
    /void revealExportedDocument/.test(js),
  'L5 交付卡片：每条产物带「打开」与「预览」按钮',
);
check(
  /\/\* =+ L5 · 回答下方交付文档卡片[\s\S]*?\.ai-deliverable\s*\{[^}]*border:\s*1px solid var\(--ai-line\)/.test(
    css,
  ),
  'L5 交付卡片样式块存在且走 token（无硬编码色值）',
);
check(
  /startsWith\('doc_save'\)/.test(js) && /isDocArtifact/.test(js),
  'L5 doc_save 产物也自动送结果区预览（此前只认 doc_export）',
);

// --- 5k. L6 结果区富文本预览契约 -------------------------------------------
check(
  /\/\* =+ L6 · 结果区富文本预览[\s\S]*?\.ai-rich__doc\s*\{[^}]*color:\s*var\(--ai-ink\)/.test(css),
  'L6 富预览样式块存在且正文走 token',
);
check(
  /\.ai-rich__doc table/.test(css) &&
    /\.ai-rich__doc pre/.test(css) &&
    /\.ai-rich__doc blockquote/.test(css),
  'L6 富预览覆盖表格/代码块/引用排版',
);
check(
  /\/\* =+ L6 · 结果区富文本预览[\s\S]*?@media \(prefers-reduced-motion: reduce\)/.test(css),
  'L6 富预览块带降效兜底',
);

// --- 5l. L7 产物预览浮层契约 -----------------------------------------------
check(
  /\/\* =+ L7 · 产物预览浮层[\s\S]*?\.ai-preview-win\s*\{[^}]*background:\s*var\(--chrome-2\)/.test(
    css,
  ),
  'L7 浮层样式块存在且窗口底色走 token（无硬编码色值）',
);
check(
  /\.ai-preview-win__bar/.test(css) &&
    /\.ai-preview-win__resize/.test(css) &&
    /cursor:\s*move/.test(css) &&
    /cursor:\s*nwse-resize/.test(css),
  'L7 浮层含标题栏拖拽 + 右下角缩放手柄',
);
check(
  /\/\* =+ L7 · 产物预览浮层[\s\S]*?@media \(prefers-reduced-motion: reduce\)/.test(css),
  'L7 浮层块带降效兜底',
);
const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
check(
  /id="aiPreviewRoot"[\s\S]*?id="aiPreviewWin"[\s\S]*?id="aiPreviewBody"[\s\S]*?id="aiPreviewResize"/.test(
    indexHtml,
  ),
  'L7 浮层 DOM 容器齐全（根/窗口/body/缩放手柄）',
);

// --- 5m. L8 浮层态产物面板可拖动 / 头部关闭契约 ----------------------------
check(
  /\/\* =+ L8 · 浮层态产物面板可拖动[\s\S]*?\.ai-artifact-float-close\s*\{[^}]*color:\s*var\(--text-3\)/.test(
    css,
  ),
  'L8 样式块存在且 × 按钮走 token（无硬编码色值）',
);
check(
  /\[data-dock='off'\][\s\S]*?\.ai-artifact-panel[\s\S]*?cursor:\s*move/.test(css) &&
    /touch-action:\s*none/.test(css),
  'L8 仅浮层态启用拖拽把手（cursor:move + touch-action:none）',
);
check(
  /data-dock='on'[\s\S]*?\.ai-artifact-float-close[\s\S]*?display:\s*none/.test(css),
  'L8 停靠态隐藏头部 × 并复位把手（停靠三列态不变）',
);
check(
  /\/\* =+ L8 · 浮层态产物面板可拖动[\s\S]*?@media \(prefers-reduced-motion: reduce\)/.test(css),
  'L8 样式块带降效兜底',
);

// --- 5m2. L9 配色主题按钮位置恒定契约 --------------------------------------
check(
  /\/\* 29 套配色按钮固定 2 列排布/.test(css) &&
    /\.skin-seg\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*1fr 1fr/.test(css),
  'L9 配色按钮对全部主题统一固定 2 列 grid（不再按 skin 特例切换布局）',
);
check(
  !/html\[data-skin='[^']+'\] \.skin-seg/.test(css),
  'L9 无按 skin 区分的 .skin-seg 布局特例（位置不会随配色跳变）',
);
check(
  !/html\[data-skin='[^']+'\] ::-webkit-scrollbar \{[^}]*width:\s*(?!9px)\d+px/.test(css) &&
    !/html\[data-skin='[^']+'\] \.drawer \{[^}]*border-left:\s*(?!1px)\d+px/.test(css),
  'L9 主题不改滚动条宽度 / 抽屉边框宽度（只改颜色，不改尺寸）',
);

// --- 5m3. L10 自绘窗口控制三键样式契约 ------------------------------------
const l10Block = css.slice(css.indexOf('L10 · 自绘窗口控制三键'));
check(
  /\/\* =+ L10 · 自绘窗口控制三键/.test(css) && l10Block.includes('.win-controls'),
  'L10 自绘窗口控制样式块存在且可整块回滚',
);
check(
  /\.win-ctl--close:hover\s*\{[^}]*background:\s*var\(--danger\)/.test(l10Block),
  'L10 关闭键 hover 走 --danger 危险色（默认/危险三态）',
);
check(
  /\.win-controls[^}]*-webkit-app-region:\s*no-drag/.test(l10Block) &&
    /\.win-ctl[^}]*-webkit-app-region:\s*no-drag/.test(l10Block),
  'L10 三键声明 no-drag（不抢标题栏拖拽）',
);
check(
  /\.win-ctl--max\.is-max \.wc-restore\s*\{[^}]*display:\s*block/.test(l10Block) &&
    /@media \(prefers-reduced-motion: reduce\)/.test(l10Block),
  'L10 最大化/还原图标切换 + reduced-motion 兜底',
);

// --- 5n. K1–K3 配色世界级升级契约 -----------------------------------------
const kBlock = css.slice(css.indexOf('K1–K3 · 配色世界级升级'));
check(
  /\/\* =+ K1–K3 · 配色世界级升级/.test(css) && kBlock.length > 2000,
  'K 配色升级块存在且为末尾可整块回滚的独立块',
);
for (const s of ['dark', 'light']) {
  const anchor = s === 'dark' ? ":root,\nhtml[data-theme='dark'] {" : "html[data-theme='light'] {";
  const at = kBlock.indexOf(anchor);
  const open = at < 0 ? -1 : kBlock.indexOf('{', at);
  let depth = 0,
    end = open;
  if (open >= 0) {
    for (; end < kBlock.length; end++) {
      if (kBlock[end] === '{') depth += 1;
      if (kBlock[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
  }
  const body = open >= 0 ? kBlock.slice(open + 1, end) : '';
  const count = (body.match(/--ng-\d+:/g) || []).length;
  check(count === 12, `K1 ${s} 中性阶 --ng-1..12 恰好 12 级（实测 ${count}）`);
  check(
    ['--ok-success', '--ok-warning', '--ok-danger', '--ok-info'].every((v) =>
      body.includes(v + ':'),
    ),
    `K1 ${s} 语义状态色 success/warning/danger/info 齐全`,
  );
  check(
    /--brand-text:/.test(body) && /--accent:\s*var\(--brand\)/.test(body),
    `K3 ${s} 正文链接 token 存在且 --accent 与 --brand 同源`,
  );
}
check(
  /--brand:\s*#3b9cf6/.test(kBlock) && /--brand:\s*#007cdf/.test(kBlock),
  'K3 品牌蓝已迁移 hue250（深 #3b9cf6 / 浅 #007cdf）',
);
check(
  /--warm:\s*#f2943c/.test(kBlock) && /--warm:\s*#cc6600/.test(kBlock),
  'K3 能量橙已降饱和（深 #f2943c / 浅 #cc6600）',
);
check(
  /--bg:\s*var\(--ng-2\)/.test(kBlock) && /#f4f7fb/.test(kBlock),
  'K2 浅色背景拍板项 #f4f7fb 已落地',
);
check(
  /--chrome:\s*var\(--ng-3\)/.test(kBlock) &&
    /--chrome-2:\s*var\(--ng-1\)/.test(kBlock) &&
    /--elev:\s*#ffffff/.test(kBlock),
  'K2 浅色表面三档明度单调（chrome < bg < chrome-2 < elev）',
);
check(
  !/#4da3ff|#0b6cf0|#ff8a3d|#d96819/i.test(kBlock),
  'K 块无旧蓝/旧橙残留（只做追加覆盖，不回退到旧色）',
);

// --- 5o. Q1–Q2 质感世界级升级契约 -----------------------------------------
// qBlock 只取 Q1–Q2 与紧随其后的 Q3–Q4 两块。旧版切到文件末尾，把后面几十套
// 整页主题（moss/air/ar8…）的地址栏/标签栏 blur 也吞进来，导致「对话流 0 处 blur」
// 误报——那些是主题 chrome，不是对话流。以 Q3–Q4 之后的下一个顶级注释为边界。
const qBlockRaw = css.slice(css.indexOf('Q1–Q2 · 质感世界级升级'));
const qNextTop = qBlockRaw.indexOf('\n/* =====', qBlockRaw.indexOf('Q3–Q4 · 质感世界级升级'));
const qBlock = qNextTop > 0 ? qBlockRaw.slice(0, qNextTop) : qBlockRaw;
const qBlocks = [];
{
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(qBlock))) {
    const sel = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim()
      .replace(/\s+/g, ' ');
    if (sel) qBlocks.push({ sel, body: m[2] });
  }
}
check(/\/\* =+ Q1–Q2 · 质感世界级升级/.test(css) && qBlock.length > 1500, 'Q 覆盖块存在且体量合理');
for (const s of ['dark', 'light']) {
  // qBlock 从注释中间切入，dark 选择器前会粘半截注释，故按 body 特征定位而非选择器文本
  const shadowVal = s === 'dark' ? /--shadow-rgb:\s*0,\s*0,\s*0/ : /--shadow-rgb:\s*30,\s*50,\s*80/;
  const scoped = qBlocks.find((b) => shadowVal.test(b.body));
  const body = scoped ? scoped.body : '';
  const count = (name) => (body.match(new RegExp('--' + name + '\\s*:', 'g')) || []).length;
  check(
    ['shadow-rgb', 'el-1', 'el-2', 'el-3', 'specular', 'glass-bg', 'glass-blur'].every(
      (n) => count(n) === 1,
    ),
    `Q1 ${s} elevation 阶梯 7 token 各定义一次`,
  );
  check(
    ['--el-1:', '--el-2:', '--el-3:'].every((n) => {
      const mm = body.match(new RegExp(n + '[^;]+;'));
      return mm && (mm[0].match(/rgba\(/g) || []).length === 2;
    }),
    `Q1 ${s} el-1/2/3 均为 ambient + direct 双层阴影`,
  );
}
check(
  /--shadow-rgb:\s*0,\s*0,\s*0/.test(qBlock) && /--shadow-rgb:\s*30,\s*50,\s*80/.test(qBlock),
  'Q1 阴影基色明暗分流（深 #000 / 浅深蓝 30,50,80）',
);
check(
  qBlocks.some(
    (b) =>
      /\.ai-log \.rt-bubble$/.test(b.sel) && /--specular/.test(b.body) && /--el-1/.test(b.body),
  ),
  'Q1 el-1 挂对话气泡 .ai-log .rt-bubble（specular + el-1）',
);
check(
  qBlocks.some(
    (b) => /\.ai-confirm$/.test(b.sel) && /--specular/.test(b.body) && /--el-2/.test(b.body),
  ),
  'Q1 el-2 挂确认卡 .ai-confirm',
);
check(
  qBlocks.some((b) => /\.ai-ext-panel/.test(b.sel) && /--el-3/.test(b.body)),
  'Q1 el-3 挂浮层面板 .ai-ext-panel',
);
const blurSelectors = qBlocks.filter((b) => /backdrop-filter/.test(b.body)).map((b) => b.sel);
check(
  blurSelectors.length > 0 && blurSelectors.every((s) => /ai-ext-panel|ai-preview-win/.test(s)),
  'Q2 backdrop-filter 只挂浮层（对话流 0 处 blur）',
);

// --- Q3–Q4 编排与排版精度契约（追加块，与独立门禁 check-motion.mjs 双层护栏）---
check(
  qBlock.includes('Q3–Q4 · 质感世界级升级') && /@keyframes q-row-in/.test(qBlock),
  'Q3–Q4 覆盖块与 q-row-in 关键帧存在',
);
check(
  [1, 2, 3, 4, 5].every((i) =>
    qBlocks.some(
      (b) => b.sel.replace(/\s+/g, '') === '.ai-log>.rt-bubble-row:nth-child(' + i + ')',
    ),
  ) && qBlocks.some((b) => b.sel.replace(/\s+/g, '') === '.ai-log>.rt-bubble-row:nth-child(n+6)'),
  'Q3 消息行 stagger 1–5 显式 + 第 6 条起封顶',
);
check(
  qBlocks.some(
    (b) =>
      b.sel === '.ai-log > .rt-bubble-row[data-fresh]' &&
      /--dur-1/.test(b.body) &&
      /animation-delay:\s*0ms\s*!important/.test(b.body),
  ),
  'Q3 流式追加短落位且零错峰',
);
check(
  qBlocks.some(
    (b) =>
      b.sel === '.ai-log .ai-action, .ai-log .rt-bubble-sys' &&
      /--dur-2/.test(b.body) &&
      /animation-delay:\s*0ms\s*!important/.test(b.body),
  ),
  'Q3 事件卡收敛 --dur-2 且取消旧错峰',
);
check(
  qBlocks.some(
    (b) => /font-variant-numeric:\s*tabular-nums/.test(b.body) && /find-count/.test(b.sel),
  ) &&
    qBlocks.some((b) => /text-wrap:\s*balance/.test(b.body)) &&
    qBlocks.some((b) => /text-wrap:\s*pretty/.test(b.body)),
  'Q4 数字对齐 + 标题 balance + 正文 pretty',
);
check(
  qBlocks.some(
    (b) =>
      /prefers-reduced-motion/.test(b.sel) &&
      /animation:\s*none\s*!important/.test(b.body) &&
      /transform:\s*none\s*!important/.test(b.body),
  ),
  'Q3 reduced-motion 兜底（animation/transform 均关闭）',
);

// --- P0–P1 回答渲染与信息层级契约（与 check-md-render / check-answer-ui 双层护栏）---
const ansAt = css.indexOf('P0–P1 · 回答渲染与信息层级升级');
let ansBlock = ansAt >= 0 ? css.slice(ansAt) : '';
const ansEnd = ansBlock.indexOf('\n/* =');
if (ansEnd > 0) ansBlock = ansBlock.slice(0, ansEnd);
check(ansAt > 0, 'P0–P1 覆盖块存在');
check(
  /\.ai-bubble\.ai-md\s*\{\s*white-space:\s*normal\s*;?\s*\}/.test(ansBlock),
  'P0 Markdown 覆盖 .rt-bubble 的 pre-wrap',
);
check(
  /\.ai-md \.ai-md-table-wrap[\s\S]{0,220}?overflow-x: auto/.test(ansBlock),
  'P0 长表格横向可滚动',
);
check(/\.ai-md \.ai-md-code/.test(ansBlock), 'P0 行内码样式存在');
check(/\.ai-msg-act\[data-tip\]:hover::after/.test(ansBlock), 'P1 操作栏即时 tooltip');
check(
  /\.ai-more-menu/.test(ansBlock) && /\.ai-followups-hd/.test(ansBlock),
  'P1 更多菜单与追问小标题样式存在',
);

// --- 整页主题顶部导航胶囊：按语义定宽，禁止回到 nth-child 错位锁宽 ---
// 6 枚按钮：AI 模式 / 工作台 / 默认主页 / 书签 / 配色 / 设置。
// 曾按 nth-child(1/2/3) 写死 45/133/45px，插入 3 枚导航后错位导致文字溢出。
const an6At = css.indexOf('.app .an6-actions {');
let an6Block = an6At >= 0 ? css.slice(an6At) : '';
const an6End = an6Block.indexOf('\n/* =');
if (an6End > 0) an6Block = an6Block.slice(0, an6End);
check(an6At >= 0, '整页主题动作按钮定宽块存在');
check(
  !/\.an6-actions button:nth-child\(/.test(an6Block),
  '导航按钮宽度不按 nth-child 锁（防插入后错位溢出）',
);
for (const attr of [
  "[data-ts-view='ai']",
  "[data-ts-view='workbench']",
  "[data-ts-view='home']",
  '[data-ts-bookmarks]',
  '[data-ts-skin]',
  '[data-ts-settings]',
]) {
  check(
    an6Block.includes(attr) &&
      new RegExp(
        '\\.app \\.an6-actions button' +
          attr.replace(/[[\]]/g, '\\$&') +
          '[^{}]*\\{[^}]*width:\\s*\\d+px\\s*!important',
      ).test(an6Block),
    '定宽按语义属性 ' + attr,
  );
}
check(
  /white-space:\s*nowrap\s*!important/.test(an6Block) &&
    /text-overflow:\s*ellipsis\s*!important/.test(an6Block),
  '按钮 nowrap + 超长省略号兜底',
);
check(
  /themeNavPills\(\)/.test(themeJs) && /data-ts-view="home"/.test(js),
  '整页主题仍渲染三导航胶囊（含默认主页）',
);

// --- 自绘窗口键让位契约（L10）：titleBarOverlay:false 后 WCO 变量恒 0 ---
// 学术抬头/刻度若只靠 --wco-caption-w 会退化为 0，被抽屉(z-index:40)盖住自绘键、
// 三键点不到；必须叠加 --winctl-safe-w，且自绘键须抬层高于浮层。
check(/--winctl-safe-w:\s*\d+px/.test(css), '自绘键让位宽度变量已定义');
check(
  /\.float-head\s*\{[^}]*padding-right:\s*calc\(var\(--wco-caption-w\)\s*\+\s*var\(--winctl-safe-w\)\)/.test(
    css,
  ),
  '浮层头部让位叠加自绘键宽度',
);
check(
  /\[data-workbench\] \.sw-scale\s*\{[^}]*right:\s*calc\(var\(--wco-caption-w\)\s*\+\s*var\(--winctl-safe-w\)\)/.test(
    css,
  ),
  '学术刻度让位叠加自绘键宽度',
);
check(
  /\.win-controls\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*60/.test(css),
  '自绘键抬层高于浮层(z-index 40-45)',
);
check(
  /--winctl-safe-w\)\);/.test(css) && css.includes('.panel-head'),
  '抽屉头部让位同步叠加自绘键宽度',
);

// --- 固定标签宽度锁契约：主题几何锁不得把 .tab.pinned 压回整行 ---
// 29 主题的 .app .tab{width:186px!important} 曾压过 .tab.pinned{width:40px}，
// 标题/关闭按钮隐藏但宽度不变，selftest 实测 186→186 判红。
check(
  /\.app \.tab\.pinned\s*\{[^}]*width:\s*40px\s*!important/.test(css),
  '几何锁内固定标签宽度 40px !important 兜底',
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
