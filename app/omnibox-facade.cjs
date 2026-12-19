'use strict';

/**
 * Task 10 渲染层 IPC 门面。
 *
 * preload 现在只暴露 12 个顶层键（4 元信息 + 7 域 + legacy）；
 * contextBridge 不能透传 Proxy，也不能重定义已暴露的 window.omnibox，
 * 所以旧平铺名的兼容只能在渲染层做：这里的 Proxy 把 legacy.* 投影回顶层，
 * 现有 window.omnibox.foo() 调用改成 omni.foo() 后无需逐处重写即可继续工作。
 *
 * 约束：
 * - 不扩大 preload 的顶层键（Object.keys(omni) 仍是 12 个）。
 * - 不缓存、不改写任何函数：调用仍直达主进程原通道与原来源守卫。
 * - 测试 stub / Web 模式没有 legacy 字段，原样返回，既有自动化无需改造。
 */
(function installOmniboxFacade() {
  /** preload 真实暴露的命名空间（用于门禁与调试，不参与路由） */
  const NAMESPACE_KEYS = Object.freeze([
    'tabs',
    'search',
    'library',
    'ai',
    'workspace',
    'settings',
    'remaining',
    'legacy',
  ]);

  function create(raw) {
    if (!raw) return {};
    // 真机 preload：legacy 是显式兼容命名空间，用渲染层 Proxy 投影旧键。
    if (raw.legacy && typeof raw.legacy === 'object') {
      return new Proxy(raw, {
        get(target, prop, receiver) {
          if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver);
          const legacy = target.legacy;
          if (legacy && Reflect.has(legacy, prop)) return Reflect.get(legacy, prop);
          return undefined;
        },
        has(target, prop) {
          return Reflect.has(target, prop) || Reflect.has(target.legacy, prop);
        },
        ownKeys(target) {
          // 只暴露真实的 12 个键；旧平铺名可在 get/has 命中，但不进入枚举面。
          return Reflect.ownKeys(target);
        },
        getOwnPropertyDescriptor(target, prop) {
          const own = Reflect.getOwnPropertyDescriptor(target, prop);
          if (own) return own;
          if (Reflect.has(target.legacy, prop)) {
            return {
              value: Reflect.get(target.legacy, prop),
              writable: false,
              enumerable: false,
              configurable: false,
            };
          }
          return undefined;
        },
      });
    }
    // 测试 stub / Web 模式：没有 legacy，平铺对象本身已经可用。
    return raw;
  }

  window.MB_OMNI = Object.freeze({ create, NAMESPACE_KEYS });
})();
