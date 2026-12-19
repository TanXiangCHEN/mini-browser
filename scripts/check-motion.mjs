#!/usr/bin/env node
/**
 * Q3–Q4 静态门禁（动效编排 + 排版精度）
 * 用法：node scripts/check-motion.mjs
 * 口径：只审 app.css 末尾 Q3–Q4 覆盖块的结构与数值，不跑浏览器；
 *       真机 computed-style 回读见 scripts/check-motion-ui.mjs。
 * 解析逐块进行并剥离注释，避免注释文本被当成选择器造成误判。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CSS_PATH = resolve(process.cwd(), 'app.css');
const css = readFileSync(CSS_PATH, 'utf8');
const MARK = 'Q3–Q4 · 质感世界级升级';
const at = css.indexOf(MARK);
let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) {
    pass++;
    console.log('  PASS ' + label + (detail ? ' — ' + detail : ''));
  } else {
    fail++;
    console.error('  FAIL ' + label + (detail ? ' — ' + detail : ''));
  }
};

console.log('[motion] Q3–Q4 静态门禁：' + CSS_PATH);
check(at > 0, 'Q3–Q4 覆盖块存在');
if (at < 0) {
  console.error('[motion] 结论：FAIL（0/' + (pass + fail) + '）');
  process.exit(1);
}
// 起点回退到块注释起始 '/*'：MARK 位于注释内部，直接从 MARK 切会留下半截注释正文
const commentStart = css.lastIndexOf('/*', at);
let blk = css.slice(commentStart > 0 && commentStart < at ? commentStart : at);
// 块边界：只取本覆盖块，避免后续追加的新块被误扫进断言
const nextBlock = blk.indexOf('\n/* =');
if (nextBlock > 0) blk = blk.slice(0, nextBlock);
const clean = blk.replace(/\/\*[\s\S]*?\*\//g, '');

// --- 结构 -------------------------------------------------------------------
let depth = 0;
let minDepth = 0;
for (const c of clean) {
  if (c === '{') depth++;
  else if (c === '}') depth--;
  minDepth = Math.min(minDepth, depth);
}
check(depth === 0 && minDepth === 0, '覆盖块大括号平衡', 'depth=' + depth + ' min=' + minDepth);

const blocks = [];
for (const m of clean.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
  const sel = m[1].trim().replace(/\s+/g, ' ');
  if (sel.startsWith('@keyframes')) continue;
  if (sel) blocks.push({ sel, body: m[2].trim() });
}
const rule = (needle) => blocks.find((b) => b.sel.includes(needle) && b.body.length > 0);

// --- Q3 编排 -----------------------------------------------------------------
const kf = clean.match(/@keyframes q-row-in\s*\{([\s\S]*?)\}/);
check(!!kf, 'Q3 q-row-in keyframes 定义');
check(
  kf && !/[^a-z-](left|right|top|bottom|width|height|margin|padding)\s*:/i.test(kf[1]),
  'Q3 关键帧只动 transform/opacity',
  '无布局属性',
);
check(
  kf && /opacity/.test(kf[1]) && /translateY\(4px\)/.test(kf[1]),
  'Q3 入场位移 4px + 渐入',
  '规划值',
);

const base = rule('.ai-log > .rt-bubble-row');
check(
  !!base && /q-row-in/.test(base.body) && /--dur-2/.test(base.body),
  'Q3 消息行基础动画 = q-row-in + --dur-2',
);
check(!!base && /--ease-out/.test(base.body), 'Q3 复用统一缓动 --ease-out');

const delays = [];
for (let i = 1; i <= 5; i++) {
  const b = blocks.find((x) => x.sel === '.ai-log > .rt-bubble-row:nth-child(' + i + ')');
  const m = b && b.body.match(/animation-delay:\s*(\d+)ms/);
  delays.push(m ? Number(m[1]) : -1);
  check(!!m, 'Q3 错峰 nth-child(' + i + ') 有显式 delay');
}
const cap = blocks.find(
  (x) => x.sel.replace(/\s+/g, '') === '.ai-log>.rt-bubble-row:nth-child(n+6)',
);
const capDelay = cap && cap.body.match(/animation-delay:\s*(\d+)ms/);
check(
  !!capDelay && Number(capDelay[1]) === 150,
  'Q3 第 6 条起封顶 150ms',
  capDelay ? capDelay[1] + 'ms' : '缺失',
);
check(delays.join(',') === '0,30,60,90,120', 'Q3 错峰序列 0/30/60/90/120ms', delays.join('/'));
check(
  delays.every((d, i) => i === 0 || d - delays[i - 1] === 30),
  'Q3 每条错开 30ms',
);

const fresh = blocks.find(
  (b) => b.sel === '.ai-log > .rt-bubble-row[data-fresh]' && /q-row-in/.test(b.body),
);
check(!!fresh && /--dur-1/.test(fresh.body), 'Q3 流式追加用 --dur-1 短落位');
check(!!fresh && /animation-delay:\s*0ms\s*!important/.test(fresh.body), 'Q3 流式追加强制零错峰');
const anyFresh = rule('.ai-log [data-fresh]');
check(!!anyFresh && /--dur-2/.test(anyFresh.body), 'Q3 非行 fresh 节点用 --dur-2');

const evt = blocks.find((b) => b.sel === '.ai-log .ai-action, .ai-log .rt-bubble-sys');
check(!!evt && /q-row-in/.test(evt.body) && /--dur-2/.test(evt.body), 'Q3 事件卡收敛到 --dur-2');
check(!!evt && /animation-delay:\s*0ms\s*!important/.test(evt.body), 'Q3 事件卡取消旧 90ms 错峰');
check(!/420ms|460ms/.test(clean), 'Q3 无遗留长动画（420/460ms）');
check(!!evt && !/animation-delay:\s*90ms/.test(evt.body), 'Q3 事件卡无遗留 90ms 错峰');

const press = blocks.find((b) => b.sel.includes('.ai-send:active'));
check(!!press && /scale\(0\.98\)/.test(press.body), 'Q3 按压微缩 .98');
check(!/scale\(0\.9\)/.test(clean), 'Q3 已移除过猛 scale(.9)');
const hover = blocks.find((b) => b.sel.includes('.ai-confirm:not(.done)'));
check(
  !!hover && /translateY\(-1px\)/.test(hover.body) && /--el-3/.test(hover.body),
  'Q3 可点确认卡 hover 升一级阴影',
);

check(!/requestAnimationFrame|\brAF\b/.test(clean), 'Q3 零 rAF');
check(!/liquid-start/.test(clean), 'Q3 未触及起始页视觉层');

// --- reduced-motion ----------------------------------------------------------
const rm = blocks.find((b) => b.sel.includes('prefers-reduced-motion'));
check(!!rm, 'Q3 reduced-motion 兜底块存在');
check(!!rm && /animation:\s*none\s*!important/.test(rm.body), 'Q3 降效关闭 animation');
check(!!rm && /transform:\s*none\s*!important/.test(rm.body), 'Q3 降效关闭位移/缩放');
check(!!rm && /transition:\s*none\s*!important/.test(rm.body), 'Q3 降效关闭 transition');

// --- Q4 排版精度 -------------------------------------------------------------
const num = blocks.find((b) => /font-variant-numeric:\s*tabular-nums/.test(b.body));
check(!!num, 'Q4 tabular-nums 规则存在');
check(
  !!num &&
    [
      '.find-count',
      '.ai-file-change',
      "[class*='count']",
      "[class*='token']",
      "[class*='timer']",
    ].every((s) => num.sel.includes(s)),
  'Q4 覆盖计数/文件变更/token/计时',
  num ? num.sel.replace(/\s+/g, ' ').slice(0, 100) : '',
);
const bal = blocks.find((b) => /text-wrap:\s*balance/.test(b.body));
check(
  !!bal &&
    [
      '.ai-preview-win__title',
      '.ag-title',
      '.as-title',
      '.wb-companion-title',
      '.ai-main h1',
    ].every((s) => bal.sel.includes(s)),
  'Q4 标题 text-wrap: balance',
);
const pretty = blocks.find((b) => /text-wrap:\s*pretty/.test(b.body));
check(
  !!pretty &&
    ['.ai-log .rt-bubble p', '.ai-rich p', '.ai-md p'].every((s) => pretty.sel.includes(s)),
  'Q4 正文 text-wrap: pretty',
);
check(
  !/font-size\s*:|line-height\s*:|font-family\s*:/.test(clean),
  'Q4 未改字号/行宽/字体栈（L 系列已定）',
);

// 所有新动画时长不超过 --dur-3(280ms)：块内不得出现大于 280 的毫秒字面量
const ms = [...clean.matchAll(/\b(\d{3,})ms/g)].map((m) => Number(m[1]));
check(
  ms.every((v) => v <= 280),
  'Q3 新动效时长 ≤ 280ms',
  ms.length ? '最大 ' + Math.max(...ms) + 'ms' : '全走 token',
);

console.log(
  '[motion] 结论：' + (fail === 0 ? 'ALL PASS' : 'FAIL') + '（' + pass + '/' + (pass + fail) + '）',
);
process.exitCode = fail === 0 ? 0 : 1;
