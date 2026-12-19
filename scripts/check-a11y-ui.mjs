#!/usr/bin/env node
/**
 * Task 8 静态门禁：导航收敛 + 可访问性契约。
 *
 * 锁住四件事：
 *   1) 研究 / 任务只作为工作台子入口，不与三态 tablist 并列；
 *   2) 三态按钮 roving tabindex，方向键 / Enter / Esc 行为仍在；
 *   3) 确认卡 aria-live，核心按钮命中区 ≥40×40px；
 *   4) AI 侧栏宽度按三个断点定义，抽屉 248px 旧契约不被顶掉。
 *
 * 纯静态、零网络 / 零 Electron。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
    console.log('  PASS ' + name);
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
    console.error('  FAIL ' + name + ' — ' + err.message);
  }
}

console.log('[a11y-ui] Task 8 静态门禁');

check('研究 / 任务不在三态 tablist 内，只作为工作台子入口', () => {
  const start = app.indexOf('<div class="start__modeswitch"');
  const end = app.indexOf('</div>', start);
  if (start < 0 || end < 0) throw new Error('找不到模式切换条');
  if (app.slice(start, end).includes('data-start-jump')) throw new Error('研究/任务仍与三态并列');
  const wb = app.slice(app.indexOf('<section class="wb-start"'));
  if (!wb.slice(0, 400).includes('data-start-jump="scholar"'))
    throw new Error('工作台缺研究子入口');
  if (!wb.slice(0, 400).includes('data-start-jump="manager"'))
    throw new Error('工作台缺任务子入口');
  if (!app.includes('class="start__jump wb-start__subnav"')) throw new Error('缺工作台子入口容器');
});

check('不得新增第四种 start-view', () => {
  const views = [...app.matchAll(/data-start-view="([a-z-]+)"/g)].map((m) => m[1]);
  const unique = [...new Set(views)].sort();
  if (unique.join(',') !== 'ai,browse,workbench') throw new Error('实际视图：' + unique.join(','));
});

check('三态按钮带 roving tabindex，applyStartView 切换时同步', () => {
  if (
    !/data-start-view="ai"[^>]*tabindex="\$\{page\.dataset\.view === 'ai' \? '0' : '-1'\}"/.test(
      app,
    )
  )
    throw new Error('AI 按钮缺 roving tabindex');
  if (
    !/data-start-view="workbench"[^>]*tabindex="\$\{page\.dataset\.view === 'workbench' \? '0' : '-1'\}"/.test(
      app,
    )
  )
    throw new Error('工作台按钮缺 roving tabindex');
  if (!app.includes('btn.tabIndex = on ? 0 : -1;'))
    throw new Error('applyStartView 未同步 tabindex');
});

check('左右方向键切三态并把焦点移到新 tab', () => {
  const at = app.indexOf("switcher.addEventListener('keydown'");
  if (at < 0) throw new Error('缺模式切换条键盘监听');
  const body = app.slice(at, at + 900);
  for (const k of [
    "e.key !== 'ArrowLeft'",
    "e.key !== 'ArrowRight'",
    'applyStartView(next, true)',
    'target.focus(',
  ]) {
    if (!body.includes(k)) throw new Error('缺 ' + k);
  }
});

check('Enter 由原生 button 触发；Esc 关闭抽屉', () => {
  if (!app.includes('type="button" role="tab" data-start-view="ai"'))
    throw new Error('模式按钮不是原生 button');
  if (!/if \(isDrawerOpen\(\)\) \{\s*closeDrawer\(\);/.test(app))
    throw new Error('Esc 关闭抽屉契约丢失');
});

check('确认卡带 aria-live，状态变化可被读屏感知', () => {
  const at = app.indexOf("if (entry.kind === 'confirm')");
  if (at < 0) throw new Error('找不到确认卡渲染');
  const body = app.slice(at, at + 1400);
  if (!body.includes("row.setAttribute('aria-live', 'polite')"))
    throw new Error('确认卡缺 aria-live');
});

check('核心按钮命中区 ≥40×40px', () => {
  for (const sel of ['.start__mode', '.start__jump button', '.ai-confirm button']) {
    if (!css.includes(sel)) throw new Error('CSS 缺选择器 ' + sel);
  }
  const at = css.indexOf('.start__mode,');
  const block = css.slice(at, css.indexOf('}', at));
  if (!block.includes('min-width: 40px') || !block.includes('min-height: 40px'))
    throw new Error('40px 命中区规则不完整');
});

check('AI 侧栏三个响应式断点齐全，抽屉宽度旧契约未被顶掉', () => {
  for (const query of [
    '@media (max-width: 1099px)',
    '@media (min-width: 1100px) and (max-width: 1439px)',
    '@media (min-width: 1440px)',
  ]) {
    if (!css.includes(query)) throw new Error('缺断点 ' + query);
  }
  const vars = [...css.matchAll(/--ai-side-width:\s*(\d+)px/g)].map((m) => Number(m[1]));
  for (const w of [360, 460, 560]) if (!vars.includes(w)) throw new Error('缺宽度 ' + w + 'px');
  if (!css.includes('body.ai-chat-fullscreen .ai-history:not(.drawer)'))
    throw new Error('侧栏宽度未落地');
  if (!css.includes('width: 248px')) throw new Error('抽屉 248px 旧契约丢失');
});

const passed = total - failures.length;
console.log('[a11y-ui] ' + passed + '/' + total + (failures.length ? ' FAIL' : ' ALL PASS'));
if (failures.length) process.exit(1);
