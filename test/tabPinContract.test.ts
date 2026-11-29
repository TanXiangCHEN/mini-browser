import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 标签固定 + 数量提示的契约。
 *
 * 背景：`pinTab` / `MAX_TABS` 在代码里此前**零命中**——11-20 的优化清单提过「固定标签」，
 * 但一直没有实现，而右键菜单的注释里却已经写着「固定 / 复制 / 静音」（注释先行于实现）。
 *
 * 固定的价值不是「加一个小小的图钉」，而是四条**可被验证的承诺**：
 *   1. 压成图标宽（视觉上真的变窄，不是只改状态）；
 *   2. 永远排在最左（肌肉记忆依赖固定位置）；
 *   3. 不参与 Ctrl+Tab 循环（否则每轮都要多按几次越过它们）；
 *   4. 「关闭其他」与「关闭右侧」不波及它（否则固定了也会被一并关掉）。
 * 少任何一条，用户都会认为「固定没用」。这组断言逐条锁住，并在 app:check 里有 UI 级实测。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');
/**
 * 主自检已迁到 electron/selftest/self-test.mjs（2026-11-25 拆 main.mjs）。
 * 这里读「合并源码」，断言语义不变，也不会因将来再拆而失配
 * （与 scripts/main-source.mjs 同一思路）。
 */
const main = [
  readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8'),
  readFileSync(join(ROOT, 'electron', 'selftest', 'self-test.mjs'), 'utf8'),
].join('\n');

describe('状态与持久化', () => {
  it('createTab 接受 pinned 选项', () => {
    expect(app).toMatch(/pinned:\s*!!opts\.pinned/);
  });

  it('pinned 被写入持久化', () => {
    const block = app.slice(
      app.indexOf('tabs: state.tabs.map'),
      app.indexOf('activeId: state.activeId'),
    );
    expect(block).toMatch(/pinned:\s*!!t\.pinned/);
  });

  it('恢复时旧存档缺字段不会被误判为已固定', () => {
    // 必须严格判断 === true，而不是 !!t.pinned（后者对 undefined 也成立）
    expect(app).toMatch(/pinned:\s*t\.pinned === true/);
    expect(app).not.toMatch(/pinned:\s*!!t\.pinned,\s*\n\s*hist/);
  });
});

describe('四条承诺', () => {
  it('① 视觉：CSS 把固定标签压到图标宽并隐藏标题与关闭按钮', () => {
    expect(css).toMatch(/\.tab\.pinned\s*\{[\s\S]*?width:\s*40px/);
    expect(css).toMatch(/\.tab\.pinned\s*\.tab-title/);
    expect(css).toMatch(/\.tab\.pinned\s*\.tab-close/);
  });

  it('② 位置：固定后重排到最左', () => {
    expect(app).toContain('function reorderPinnedFirst');
    const fn = app.slice(
      app.indexOf('function reorderPinnedFirst'),
      app.indexOf('function toggleTabPin'),
    );
    expect(fn).toMatch(/\[\.\.\.pinned,\s*\.\.\.rest\]/);
    // toggleTabPin 必须调用它，否则状态改了但顺序没变
    const toggle = app.slice(
      app.indexOf('function toggleTabPin'),
      app.indexOf('function noteTabCount'),
    );
    expect(toggle).toContain('reorderPinnedFirst()');
  });

  it('③ Ctrl+Tab 跳过固定标签', () => {
    const fn = app.slice(app.indexOf('function switchTabBy'), app.indexOf('/** F11 全屏'));
    expect(fn).toMatch(/filter\(\(t\)\s*=>\s*!t\.pinned\)/);
    // 边界：全部固定时必须退回全体循环，否则 Ctrl+Tab 彻底失效
    expect(fn).toMatch(/movable\.length\s*>=\s*2\s*\?\s*movable\s*:\s*state\.tabs/);
  });

  it('④ 「关闭其他」与「关闭右侧」不波及固定标签', () => {
    const closeOther = app.slice(
      app.indexOf('function closeOtherTabs'),
      app.indexOf('function closeTabsToRight'),
    );
    expect(closeOther).toMatch(/t\.id !== keepId && !t\.pinned/);
    const toRight = app.slice(
      app.indexOf('function closeTabsToRight'),
      app.indexOf('/** 只更新发生变化的属性'),
    );
    expect(toRight).toMatch(/filter\(\(t\)\s*=>\s*!t\.pinned\)/);
  });
});

describe('右键菜单', () => {
  it('菜单项按当前状态切换「固定 / 取消固定」', () => {
    const fn = app.slice(
      app.indexOf('function openTabMenu'),
      app.indexOf('function openTabMenu') + 3000,
    );
    expect(fn).toMatch(/tab\.pinned\s*\?\s*'取消固定'\s*:\s*'固定标签页'/);
  });

  it('「关闭其他」的禁用条件按「非固定且非自身」计数', () => {
    const fn = app.slice(
      app.indexOf('function openTabMenu'),
      app.indexOf('function openTabMenu') + 3000,
    );
    // 全都被固定时，「关闭其他」实际无事可做，应禁用而不是让用户点了没反应
    expect(fn).toMatch(/filter\(\(t\)\s*=>\s*t\.id !== id && !t\.pinned\)\.length === 0/);
  });
});

describe('数量提示', () => {
  it('不会每次新建都提示（只在越线时一次）', () => {
    expect(app).toContain('tabLimitHinted');
    const fn = app.slice(app.indexOf('function noteTabCount'), app.indexOf('/** 静音切换'));
    expect(fn).toMatch(/if\s*\(tabLimitHinted\)\s*return/);
    // 降到阈值以下要复位，否则用户清理后再超限就永远不再提醒
    expect(fn).toMatch(/tabLimitHinted\s*=\s*false/);
  });

  it('createTab 会调用 noteTabCount', () => {
    const fn = app.slice(
      app.indexOf('function createTab'),
      app.indexOf('async function openNewWindow'),
    );
    expect(fn).toContain('noteTabCount()');
  });

  it('上限值合理（固定最多 12、软上限 20）', () => {
    expect(app).toMatch(/const MAX_PINNED = 12/);
    expect(app).toMatch(/const TAB_SOFT_LIMIT = 20/);
  });
});

describe('无障碍', () => {
  it('固定后标题不可见，必须有 aria-label 兜底', () => {
    expect(app).toMatch(/setAttribute\('aria-label', label\)/);
    const fn = app.slice(
      app.indexOf('function updateTabEl'),
      app.indexOf('function updateTabEl') + 3000,
    );
    expect(fn).toMatch(/isPinned\s*\?\s*'已固定：'/);
  });
});

describe('标签关闭即彻底销毁', () => {
  it('closeTab 不再把关闭的标签压入「最近关闭」栈', () => {
    const start = app.indexOf('function closeTab(id)');
    const end = app.indexOf('function ', start + 10);
    const block = app.slice(start, end);
    expect(block).not.toMatch(/pushClosedTab/);
    expect(block).toMatch(/不进「最近关闭」栈/);
  });

  it('最近关闭栈已移除，Ctrl+Shift+T 只给明确反馈不复活标签', () => {
    expect(app).not.toMatch(/const closedTabs\s*=\s*\[\]/);
    expect(app).not.toMatch(/function pushClosedTab/);
    const start = app.indexOf('function reopenClosedTab()');
    const block = app.slice(start, start + 260);
    expect(block).toMatch(/不支持恢复|彻底销毁/);
    expect(block).not.toMatch(/createTab/);
  });

  it('站点登录态不被波及（不清 cookie / session）', () => {
    const start = app.indexOf('function closeTab(id)');
    const block = app.slice(start, start + 700);
    expect(block).toMatch(/Cookie \/ 登录态/);
    expect(block).not.toMatch(/clearData|clearCookies|session\.clear/);
  });
});

describe('真实 UI 自检已接线（app:check）', () => {
  it('阶段1 有四条固定承诺的实测断言', () => {
    expect(main).toContain('out.pinApplied');
    expect(main).toContain('out.pinFirst');
    expect(main).toContain('out.pinSkipSwitch');
    expect(main).toContain('out.pinSurvivesCloseOthers');
    expect(main).toContain('out.pinRemoved');
  });

  it('量的是真实像素，而不是只读 CSS 声明', () => {
    // CSS 写 40px ≠ 屏幕上是 40px（flex 收缩/min-width 都会改变最终值）
    expect(main).toContain('getBoundingClientRect().width');
    expect(main).toContain('out.pinWidthBefore');
    expect(main).toContain('out.pinWidthAfter');
    expect(main).toContain('out.pinWidthNarrowed');
    // 隐藏必须按计算后的样式判断，而不是看类名
    expect(main).toContain('out.pinTitleHidden');
    expect(main).toContain('out.pinCloseHidden');
  });

  it('这些断言进入了门禁判定列表', () => {
    // 文案在 prettier 格式化后可能换行，所以只匹配稳定的前缀片段
    expect(main).toContain('固定标签生效（真实像素变窄');
    expect(main).toContain('"固定标签排最左"');
    expect(main).toContain('"固定标签跳过 Ctrl+Tab"');
    expect(main).toContain('"固定标签不被关闭其他波及"');
    expect(main).toContain('"取消固定可复原"');
    expect(main).toContain('固定标签有无障碍名称');
  });
});
