import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 快捷键注册表契约：唯一真相源 + 保留键黑名单 + 双焦点路径一致。
 * 与 app/ui-pure.cjs 同款 UMD，require() 与渲染层 <script> 拿同一份导出。
 */
const require = createRequire(import.meta.url);
const registry = require('../app/shortcuts-registry.cjs') as {
  SHORTCUTS: ReadonlyArray<{
    combo: string;
    action: string;
    scope: string;
    kind: string;
    why?: string;
  }>;
  RESERVED: ReadonlyArray<string>;
  normalizeCombo: (e: Record<string, unknown>) => string;
  resolve: (combo: string) => { action: string } | null;
  validate: () => string[];
  actionsFor: (scope: string) => string[];
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const fs = require('node:fs') as typeof import('node:fs');
const ui = fs.readFileSync(join(ROOT, 'app.js'), 'utf8');
const main = fs.readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');

describe('快捷键注册表（单一真相源）', () => {
  it('表自身合法：无重复 / 无未授权保留键 / 枚举合法', () => {
    expect(registry.validate()).toEqual([]);
    expect(registry.SHORTCUTS.length).toBeGreaterThanOrEqual(25);
  });

  it('系统保留键黑名单覆盖 Alt+F4 等窗口级语义', () => {
    expect(registry.RESERVED).toContain('Alt+F4');
    expect(registry.RESERVED).toContain('Ctrl+Shift+W');
    expect(registry.resolve('Alt+F4')).toBeNull();
  });

  it('normalizeCombo 按修饰键排序，且忽略纯修饰键', () => {
    expect(registry.normalizeCombo({ ctrlKey: true, key: 't' })).toBe('Ctrl+T');
    expect(registry.normalizeCombo({ shiftKey: true, ctrlKey: true, key: 'Tab' })).toBe(
      'Ctrl+Shift+Tab',
    );
    expect(registry.normalizeCombo({ key: 'Shift' })).toBe('');
    expect(registry.normalizeCombo({ ctrlKey: true, control: true, key: 'R' })).toBe('Ctrl+R');
  });

  it('resolve 命中精确键与 Ctrl+1..9 别名', () => {
    expect(registry.resolve('Alt+I')?.action).toBe('scholar-quick-import');
    expect(registry.resolve('Ctrl+7')?.action).toBe('switch-tab:N');
    expect(registry.resolve('Ctrl+0')?.action).toBe('zoom-reset-native');
    expect(registry.resolve('Alt+F4')).toBeNull();
  });

  it('双焦点路径：每个 both forward action 在 UI 与主进程都有分派', () => {
    const forwarded = registry.SHORTCUTS.filter((s) => s.scope === 'both' && s.kind === 'forward');
    expect(forwarded.length).toBeGreaterThan(10);
    for (const s of forwarded) {
      const base = s.action.endsWith(':N') ? s.action.slice(0, -1) : s.action;
      const uiHit =
        ui.includes(`action === '${s.action}'`) || ui.includes(`action.startsWith('${base}')`);
      const mainHit = main.includes(`"${s.action}"`) || main.includes(`"${base}`);
      expect(uiHit, `UI 缺 ${s.action}`).toBe(true);
      expect(mainHit, `主进程缺 ${s.action}`).toBe(true);
    }
  });

  it('两条路径的关键自定义键都接了 UI keydown', () => {
    for (const needle of ["key === 'v'", "key === 'i'", "key === 't'", "key === 'w'"]) {
      expect(ui).toContain(needle);
    }
    expect(main).toContain('before-input-event');
    expect(main).toContain('omnibox:shortcut');
  });

  it('actionsFor 去重且包含 both 作用域', () => {
    const both = registry.actionsFor('both');
    expect(new Set(both).size).toBe(both.length);
    expect(both).toContain('new-tab');
    expect(both).toContain('scholar-quick-import');
  });
});
