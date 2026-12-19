#!/usr/bin/env node
/**
 * P0 回答 Markdown 安全渲染门禁（静态 + happy-dom 行为断言，不启 Electron）。
 *
 * 守护的红线：
 *   1. 渲染器零 innerHTML——模型文本只能经 createTextNode / textContent 落地；
 *   2. 恶意样本（<script>、javascript: URL）必须被当文本/被白名单挡掉；
 *   3. 回答里实际出现的语法子集（加粗/表格/标题/列表/行内码/角标）确实渲染成 DOM；
 *   4. 引用角标 [n] 不丢，仍是 .ai-cite 且只接受 http(s)；
 *   5. 流式 delta 仍走纯文本、done 落定才切 Markdown（typeof 守卫兼容单测沙箱）。
 *
 * 口径：这里证明「结构正确、不注入」，不证明「排版好看」；观感仍需真机人眼确认。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');

const failures = [];
let total = 0;
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};

// --- 1. 静态契约 -----------------------------------------------------------
check(
  /function renderAnswerMarkdown\(node, text, sources\)/.test(app),
  'renderAnswerMarkdown 入口存在',
);
check(
  /function renderCitedText\(node, text, sources\)/.test(app),
  'renderCitedText 保留（check-aichat 契约）',
);
check(
  /function renderCitedText[\s\S]{0,240}?renderAnswerMarkdown\(node, text, sources\)/.test(app),
  'renderCitedText 转发到 Markdown 渲染',
);
check(
  /bubble\.textContent = aiChatStreamEntry\.text \|\| '…'/.test(app),
  '流式 delta 仍是纯文本（不逐字重排）',
);
check(/typeof renderAnswerMarkdown === 'function'/.test(app), 'done 落定渲染有 typeof 沙箱守卫');
check(
  /\.ai-bubble\.ai-md\s*\{\s*white-space:\s*normal\s*;?\s*\}/.test(css),
  'CSS 覆盖 .rt-bubble 的 pre-wrap',
);
check(/\.ai-md \.ai-md-table-wrap[\s\S]{0,220}?overflow-x: auto/.test(css), '表格横向可滚动');
check(/\.ai-md \.ai-md-code/.test(css), '行内码有样式');

// --- 2. 抽取渲染器源码 ------------------------------------------------------
const start = app.indexOf('function mdSourceMap(sources) {');
const end = app.indexOf('/** 引用角标 + Markdown 统一入口');
if (start < 0 || end < 0 || end <= start) {
  console.error('[md-render] 抽取渲染器失败，门禁无法运行');
  process.exit(1);
}
const renderSrc = app.slice(start, end);
check(!/innerHTML/.test(renderSrc), '渲染器源码零 innerHTML（安全红线）');
check(/createTextNode\(/.test(renderSrc), '用 createTextNode 落地文本');
check(/new URL\(/.test(renderSrc) && /\^https\?:\$/.test(renderSrc), '链接沿用 http(s) 白名单');

const citeStart = app.indexOf('function renderCitedText(node, text, sources) {');
const citeEnd = app.indexOf('\nfunction ', citeStart + 20);
const citeSrc = app.slice(citeStart, citeEnd > 0 ? citeEnd : app.length);
const win = new Window({ url: 'http://localhost/' });
const factory = new Function(
  'document',
  'window',
  `${renderSrc}\n${citeSrc}\nreturn { renderAnswerMarkdown, renderCitedText };`,
);
const { renderAnswerMarkdown, renderCitedText } = factory(win.document, win);

// --- 3. happy-dom 行为断言 --------------------------------------------------
const render = (text, sources) => {
  const node = win.document.createElement('div');
  node.className = 'rt-bubble ai-bubble';
  renderAnswerMarkdown(node, text, sources);
  return node;
};

const bold = render('结论：**明早检查**，按计划走。');
check(
  !!bold.querySelector('strong.ai-md-b') &&
    bold.querySelector('strong.ai-md-b').textContent === '明早检查',
  '**加粗** → strong.ai-md-b',
);
check(bold.classList.contains('ai-md'), '渲染后挂 .ai-md class（供 CSS 覆盖 pre-wrap）');

const tableText = '| 时间 | 内容 |\n| --- | --- |\n| 22:10 | 复习 |\n| 22:30 | 休息 |';
const table = render(tableText);
const ths = table.querySelectorAll('thead th');
const trs = table.querySelectorAll('tbody tr');
const wrap = table.querySelector('.ai-md-table-wrap');
check(ths.length === 2 && trs.length === 2, '表格 → thead 2 列 / tbody 2 行');
check(!!wrap, '表格包横向可滚动容器 .ai-md-table-wrap');
check(
  ths[0]?.textContent === '时间' && trs[1]?.querySelectorAll('td')[1]?.textContent === '休息',
  '表格单元格文本正确',
);

const cited = render('见资料 [1] 与 [2]。', [
  { ref: 1, url: 'https://example.com/a', title: '资料 A' },
  { ref: 2, url: 'https://example.com/b', title: '资料 B' },
]);
const cites = cited.querySelectorAll('a.ai-cite');
check(
  cites.length === 2 && cites[0].textContent === '[1]' && cites[1].textContent === '[2]',
  '角标 [1][2] → 两个 .ai-cite',
);
check(
  cites[0].getAttribute('href') === 'https://example.com/a' &&
    cites[0].getAttribute('target') === '_blank',
  '角标链接与 target 正确',
);

const badUrl = render('危险 [1]', [{ ref: 1, url: 'javascript:alert(1)', title: 'x' }]);
check(
  badUrl.querySelectorAll('a.ai-cite').length === 0 && badUrl.textContent.includes('[1]'),
  'javascript: URL 被白名单挡掉，角标退化为文本',
);

const evil = render('<script>alert(1)</script> 与 **<img src=x onerror=alert(2)>**');
check(
  evil.querySelector('script') === null && evil.querySelector('img') === null,
  '恶意 <script>/<img> 标签不生成 DOM',
);
check(evil.textContent.includes('<script>alert(1)</script>'), '恶意标签原文作为文本保留');

const inline = render('用 `git status` 看状态');
check(
  inline.querySelector('code.ai-md-code')?.textContent === 'git status',
  '行内代码 → code.ai-md-code',
);

const heading = render('## 小节\n- 第一项\n- 第二项');
check(heading.querySelector('h4.ai-md-h')?.textContent === '小节', '## 标题 → h4.ai-md-h');
check(
  heading.querySelector('ul.ai-md-list')?.querySelectorAll('li').length === 2,
  '- 列表 → ul 两个 li',
);

const viaCited = win.document.createElement('div');
renderCitedText(viaCited, '旧入口 **也渲染**', []);
check(
  viaCited.querySelector('strong.ai-md-b')?.textContent === '也渲染',
  'renderCitedText 旧入口同样渲染 Markdown（历史回放不漏）',
);

const empty = render('');
check(empty.textContent === '…', '空文本回退为 …');

console.log(`\n[md-render] ${total - failures.length}/${total} 通过`);
if (failures.length) {
  console.error('[md-render] 失败项：');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('[md-render] 全部通过（结构安全护栏；排版观感仍需真机人眼确认）');
