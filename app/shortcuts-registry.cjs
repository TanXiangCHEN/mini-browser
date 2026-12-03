/* global window */
/**
 * 键盘快捷键注册表（单一真相源）。
 *
 * 为什么要有这张表：快捷键过去在两处各写一遍——
 *   ① app.js 的全局 keydown（UI 有焦点）
 *   ② electron/main.mjs 的 before-input-event（网页视图有焦点，转发 omnibox:shortcut）
 * 新增一个键必须两处都改，且没有"保留键"概念，撞上 Ctrl+W / Alt+F4 等
 * 系统或浏览器原生语义全靠人肉记忆。这张表把 combo → action 收成一处，
 * 由 scripts/check-shortcuts.mjs 强制：
 *   - combo 唯一、action 作用域合法
 *   - 撞系统保留键必须显式写明授权理由
 *   - scope=both 的 action 必须同时在 UI 转发处理与主进程转发里出现（两条焦点路径一致）
 *
 * 为什么用 .cjs + UMD：与 app/ui-pure.cjs 同款——渲染层是传统脚本（非 ESM，
 * CSP 禁内联），浏览器里当普通脚本加载挂 window.MB_SHORTCUTS；Node 侧
 * 测试与门禁 require() 拿到同一份导出。一份源码，三端共用。
 *
 * 注意：这是"真相源 + 校验层"，不是运行时 handler 生成器。现有分派保留
 * `action === 'xxx'` / `key === 'i'` 字面量（check-p1 与 check-workbench 有静态断言），
 * 运行时代码不变；新增键必须先登记到这里，否则门禁失败。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MB_SHORTCUTS = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /**
   * 系统/浏览器原生保留键：项目永不占用。
   * 这里列的是"绝对不能抢"的窗口与系统级语义——抢了用户就没法关闭窗口、
   * 切换应用或呼出系统功能。浏览器标准标签键（Ctrl+W/T/N 等）项目已占用且
   * 已在 SHORTCUTS 登记，属于"显式授权"，不放在这里。
   */
  const RESERVED = Object.freeze([
    'Alt+F4', // 系统关闭窗口
    'Alt+Tab', // 系统切换应用
    'Ctrl+Alt+Delete', // 系统安全菜单
    'Ctrl+Shift+W', // 浏览器关闭所有窗口
    'Ctrl+Shift+Q', // 浏览器退出
    'Meta+D', // 系统显示桌面
    'Meta+L', // 系统锁屏
  ]);

  /**
   * 组合键表。字段：
   *   combo  规范组合键字符串（修饰键按 Ctrl+Alt+Shift+键 排序）
   *   action 语义动作；native 类以 -native 结尾表示主进程直接操作 webContents
   *   scope  both=两条焦点路径都要接 / ui=仅 UI / web=仅网页视图
   *   kind   forward=转发 action 给 UI / native=主进程直接处理
   *   why    撞 RESERVED 或有歧义时的授权理由（必填场景见 check-shortcuts）
   */
  const SHORTCUTS = Object.freeze([
    // --- 标签与窗口（浏览器标准，项目已授权实现同语义） ---
    {
      combo: 'Ctrl+T',
      action: 'new-tab',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：新建标签',
    },
    {
      combo: 'Ctrl+W',
      action: 'close-tab',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：关闭标签',
    },
    {
      combo: 'Ctrl+N',
      action: 'new-window',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：新建窗口',
    },
    {
      combo: 'Ctrl+Shift+T',
      action: 'reopen-tab',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：恢复标签',
    },
    {
      combo: 'Ctrl+Shift+N',
      action: 'incognito-tab',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：无痕窗口',
    },
    {
      combo: 'Ctrl+Tab',
      action: 'switch-tab-next',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：下一个标签',
    },
    {
      combo: 'Ctrl+Shift+Tab',
      action: 'switch-tab-prev',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：上一个标签',
    },
    {
      combo: 'Ctrl+1..9',
      action: 'switch-tab:N',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：跳第 N 个标签',
    },

    // --- 导航与地址 ---
    {
      combo: 'Ctrl+L',
      action: 'focus-address',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：聚焦地址栏',
    },
    { combo: 'Alt+Home', action: 'home', scope: 'both', kind: 'forward', why: '浏览器标准：主页' },
    {
      combo: 'Alt+ArrowLeft',
      action: 'back-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：后退',
    },
    {
      combo: 'Alt+ArrowRight',
      action: 'forward-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：前进',
    },

    // --- 页面操作（浏览器标准） ---
    {
      combo: 'Ctrl+F',
      action: 'find',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：页内查找',
    },
    { combo: 'Ctrl+P', action: 'print', scope: 'both', kind: 'forward', why: '浏览器标准：打印' },
    {
      combo: 'Ctrl+D',
      action: 'bookmark',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：收藏',
    },
    { combo: 'Ctrl+H', action: 'history', scope: 'both', kind: 'forward', why: '浏览器标准：历史' },
    {
      combo: 'Ctrl+J',
      action: 'downloads',
      scope: 'both',
      kind: 'forward',
      why: '浏览器标准：下载',
    },
    {
      combo: 'F5',
      action: 'reload-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：刷新',
    },
    {
      combo: 'Ctrl+R',
      action: 'reload-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：刷新',
    },

    // --- 缩放（浏览器标准） ---
    {
      combo: 'Ctrl+=',
      action: 'zoom-in-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：放大',
    },
    {
      combo: 'Ctrl+-',
      action: 'zoom-out-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：缩小',
    },
    {
      combo: 'Ctrl+0',
      action: 'zoom-reset-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：重置缩放',
    },

    // --- 开发者工具（浏览器标准） ---
    {
      combo: 'F12',
      action: 'devtools-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：开发者工具',
    },
    {
      combo: 'Ctrl+Shift+I',
      action: 'devtools-native',
      scope: 'both',
      kind: 'native',
      why: '浏览器标准：开发者工具',
    },

    // --- 项目自定义（非浏览器标准，无需豁免理由） ---
    { combo: 'Alt+V', action: 'vault-quick-fill', scope: 'both', kind: 'forward' },
    { combo: 'Alt+I', action: 'scholar-quick-import', scope: 'both', kind: 'forward' },
    { combo: 'Ctrl+Shift+Delete', action: 'clear-data', scope: 'both', kind: 'forward' },
    { combo: 'F11', action: 'fullscreen', scope: 'both', kind: 'forward', why: '浏览器标准：全屏' },
  ]);

  /** 把 KeyboardEvent / Electron before-input-event 的 input 归一成规范 combo。 */
  function normalizeCombo(e) {
    if (!e) return '';
    const ctrl = !!(e.ctrlKey || e.control || e.metaKey);
    const alt = !!(e.altKey || e.alt);
    const shift = !!(e.shiftKey || e.shift);
    const raw = e.key || '';
    if (!raw) return '';
    // 字母键规范成大写（Ctrl+T），数字与功能键原样（7 / Tab / F5）。
    // 注意：判定时调用方仍用自己的 e.key.toLowerCase()，这里只做展示/登记口径。
    let key = raw.length === 1 ? (/^[a-z]$/i.test(raw) ? raw.toUpperCase() : raw) : raw;
    if (key === ' ') key = 'Space';
    if (key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta') return '';
    const head = [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift'].filter(Boolean).join('+');
    return head ? head + '+' + key : key;
  }

  /** combo → 定义（含别名：Ctrl+1..9 匹配任意数字键）。 */
  function resolve(combo) {
    if (!combo) return null;
    const exact = SHORTCUTS.find((s) => s.combo === combo);
    if (exact) return exact;
    const alias = SHORTCUTS.find((s) => s.combo === 'Ctrl+1..9');
    if (alias && /^Ctrl\+[1-9]$/.test(combo)) return alias;
    return null;
  }

  /** 表自身合法性：唯一性、保留键授权、作用域枚举。返回问题数组。 */
  function validate() {
    const problems = [];
    const combos = new Set();
    const reserved = new Set(RESERVED);
    for (const s of SHORTCUTS) {
      if (combos.has(s.combo)) problems.push(`combo 重复：${s.combo}`);
      combos.add(s.combo);
      if (!['both', 'ui', 'web'].includes(s.scope))
        problems.push(`scope 非法：${s.combo} / ${s.scope}`);
      if (!['forward', 'native'].includes(s.kind))
        problems.push(`kind 非法：${s.combo} / ${s.kind}`);
      if (reserved.has(s.combo) && !s.why) problems.push(`撞系统保留键未写明授权：${s.combo}`);
    }
    return problems;
  }

  /** 取某作用域下的 action 集合（去重），供门禁比对两条焦点路径。 */
  function actionsFor(scope) {
    return [
      ...new Set(
        SHORTCUTS.filter((s) => s.scope === scope || s.scope === 'both').map((s) => s.action),
      ),
    ];
  }

  return { SHORTCUTS, RESERVED, normalizeCombo, resolve, validate, actionsFor };
});
