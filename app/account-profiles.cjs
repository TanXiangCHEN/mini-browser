/* global localStorage */
/**
 * 渲染层 · 本地档案注册表（纯函数）
 *
 * 为什么要单独一个文件：app.js 是 8.5k 行的传统脚本，档案切换又涉及
 * 「先存旧档案 → 再切存储键 → 再读新档案」这种顺序敏感的布局，一旦和 UI 事件
 * 绞在一起就没法单测。这里把「注册表长什么样」「切换后该读哪个键」抽成纯函数，
 * 既不碰 DOM 也不碰 localStorage，读写全由 app.js 注入。
 *
 * 为什么用 .cjs + UMD：与 app/ui-pure.cjs 同因——传统脚本按 <script> 顺序执行，
 * 用 ESM 会被 defer，导致 app.js 解析时取不到 window.MB_ACCOUNTS。
 *
 * 数据模型（注册表 JSON，存在独立的 localStorage 键）：
 *   { version: 1, activeId: 'default', profiles: [{ id, name, createdAt }] }
 *
 * 关键兼容约定：默认档案固定 id='default'，其存储键就是原来的 'mini-browser.v1'。
 * 老用户升级后注册表缺失时会自动补出一份只有默认档案的注册表，
 * 原有书签 / 历史 / 设置原地可读——零迁移、零风险、不碰既有用户数据。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MB_ACCOUNTS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const REGISTRY_KEY = 'mini-browser.profiles.v1';
  const DEFAULT_ID = 'default';
  const LEGACY_KEY = 'mini-browser.v1';
  const VERSION = 1;
  const MAX_PROFILES = 12;
  const NAME_MAX = 20;

  /** 默认档案的存储键必须等于历史主键，否则老用户数据会「消失」 */
  function storageKeyFor(id) {
    return id === DEFAULT_ID ? LEGACY_KEY : LEGACY_KEY + '#p-' + String(id);
  }

  /** 叠加多窗口后缀：默认档案 + 主窗口仍是原来的键 */
  function withWindowSuffix(key, windowId) {
    const n = Number(windowId);
    return Number.isFinite(n) && n > 1 ? key + '#w' + n : key;
  }

  function sanitizeName(name) {
    return String(name == null ? '' : name)
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
      .slice(0, NAME_MAX);
  }

  function isDefault(id) {
    return String(id) === DEFAULT_ID;
  }

  /** 生成档案 id：时间戳 + 注入的随机种子，确定性可测 */
  function nextId(profiles, now, seed) {
    const stamp = Date.parse(now) || 0;
    const frac = Number.isFinite(seed) ? Math.abs(seed) : Math.random();
    const tail = Math.floor(frac * 0xffffff)
      .toString(36)
      .padStart(4, '0');
    let id = stamp.toString(36) + '-' + tail;
    const used = new Set((profiles || []).map((p) => p && p.id));
    let n = 1;
    while (used.has(id)) id = stamp.toString(36) + '-' + tail + '-' + n++;
    return id;
  }

  /** 全新注册表：只有默认档案，且默认档案处于激活态 */
  function makeRegistry(now) {
    return {
      version: VERSION,
      activeId: DEFAULT_ID,
      profiles: [{ id: DEFAULT_ID, name: '默认档案', createdAt: Date.parse(now) || 0 }],
    };
  }

  /**
   * 容错解析：任何脏数据都不能让浏览器打不开。
   * 保证：version 存在、profiles 是数组且含且仅含一个 default、activeId 指向存在的档案。
   */
  function normalizeRegistry(raw, now) {
    const base = makeRegistry(now);
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles)) return base;

    const seen = new Set();
    const profiles = [];
    // default 永远排第一，且名字/时间不接受外部脏数据覆盖
    profiles.push(base.profiles[0]);
    seen.add(DEFAULT_ID);

    for (const p of raw.profiles) {
      if (!p || typeof p !== 'object') continue;
      const id = String(p.id || '');
      if (!id || id === DEFAULT_ID || seen.has(id)) continue;
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
      seen.add(id);
      profiles.push({
        id,
        name: sanitizeName(p.name) || '未命名档案',
        createdAt: Number(p.createdAt) || Date.parse(now) || 0,
      });
      if (profiles.length >= MAX_PROFILES) break;
    }

    const wanted = String(raw.activeId || '');
    const activeId = seen.has(wanted) ? wanted : DEFAULT_ID;
    return { version: VERSION, activeId, profiles };
  }

  function findProfile(reg, id) {
    return ((reg && reg.profiles) || []).find((p) => p && p.id === id) || null;
  }

  /** 新建档案：满了或重名返回 null，由 UI 决定提示文案 */
  function addProfile(reg, name, now, seed) {
    const clean = sanitizeName(name);
    if (!clean) return null;
    if (!reg || !Array.isArray(reg.profiles)) return null;
    if (reg.profiles.length >= MAX_PROFILES) return null;
    if (reg.profiles.some((p) => p && p.name === clean)) return null;
    const id = nextId(reg.profiles, now, seed);
    const profile = { id, name: clean, createdAt: Date.parse(now) || 0 };
    return {
      id,
      reg: { version: VERSION, activeId: reg.activeId, profiles: reg.profiles.concat(profile) },
    };
  }

  /** 重命名：default 可改名；空名或撞名返回 null */
  function renameProfile(reg, id, name) {
    const clean = sanitizeName(name);
    if (!clean || !findProfile(reg, id)) return null;
    if ((reg.profiles || []).some((p) => p && p.id !== id && p.name === clean)) return null;
    return {
      version: VERSION,
      activeId: reg.activeId,
      profiles: reg.profiles.map((p) => (p.id === id ? { ...p, name: clean } : p)),
    };
  }

  /** 删除：默认档案不可删；删掉正在用的档案时回落到默认档案 */
  function removeProfile(reg, id) {
    if (isDefault(id) || !findProfile(reg, id)) return null;
    const profiles = reg.profiles.filter((p) => p.id !== id);
    return {
      version: VERSION,
      activeId: reg.activeId === id ? DEFAULT_ID : reg.activeId,
      profiles,
    };
  }

  /** 切换：目标不存在返回 null */
  function switchProfile(reg, id) {
    if (!findProfile(reg, id)) return null;
    return { version: VERSION, activeId: id, profiles: reg.profiles };
  }

  /** 当前档案的存储键（不含窗口后缀，窗口后缀由 app.js 叠加） */
  function currentKey(reg) {
    return storageKeyFor(reg && reg.activeId ? reg.activeId : DEFAULT_ID);
  }

  return {
    REGISTRY_KEY,
    DEFAULT_ID,
    LEGACY_KEY,
    MAX_PROFILES,
    NAME_MAX,
    storageKeyFor,
    withWindowSuffix,
    sanitizeName,
    isDefault,
    nextId,
    makeRegistry,
    normalizeRegistry,
    findProfile,
    addProfile,
    renameProfile,
    removeProfile,
    switchProfile,
    currentKey,
  };
});
