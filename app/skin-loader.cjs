(function (root) {
  'use strict';

  const registry = root.MB_SKIN_REGISTRY;
  const renderers = new Map();
  const loaded = new Map();
  const styles = new Map();
  let clockTimer = 0;
  let keyBound = false;

  function loadStyle(group) {
    if (styles.has(group)) return styles.get(group);
    const entry = registry.GROUPS[group];
    if (!entry || !entry.css) {
      styles.set(group, Promise.resolve());
      return styles.get(group);
    }
    const promise = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = entry.css;
      link.dataset.skinStyle = group;
      link.onload = resolve;
      link.onerror = () => reject(new Error('主题样式加载失败：' + entry.css));
      document.head.appendChild(link);
    }).catch((error) => {
      styles.delete(group);
      throw error;
    });
    styles.set(group, promise);
    return promise;
  }

  function loadScript(group) {
    const entry = registry.GROUPS[group];
    if (!entry || !entry.script || renderers.has(group)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = entry.script;
      script.async = false;
      script.dataset.skinScript = group;
      script.onload = resolve;
      script.onerror = () => reject(new Error('主题脚本加载失败：' + entry.script));
      document.head.appendChild(script);
    });
  }

  function ensure(key) {
    const group = registry.groupFor(key);
    if (!group) return Promise.resolve('');
    if (!loaded.has(group)) {
      loaded.set(
        group,
        Promise.all([loadStyle(group), loadScript(group)])
          .then(() => group)
          .catch((error) => {
            loaded.delete(group);
            throw error;
          }),
      );
    }
    return loaded.get(group);
  }

  function register(group, renderer, activate) {
    if (!registry.GROUPS[group] || typeof renderer !== 'function') return false;
    renderers.set(group, {
      render: renderer,
      activate: typeof activate === 'function' ? activate : null,
    });
    return true;
  }

  function skinSiteData(count = 6) {
    return (Array.isArray(state.shortcuts) ? state.shortcuts : [])
      .slice(0, count)
      .map((shortcut, index) => {
        const host = hostOf(shortcut.url);
        return {
          i: String(index + 1).padStart(2, '0'),
          title: shortcut.title || host || '未命名',
          url: shortcut.url,
          host,
          letter: letterFor(shortcut.title || host || '?'),
        };
      });
  }

  function htmlForLoaded() {
    return [...renderers.values()].map((entry) => entry.render()).join('');
  }

  function themeGreeting(hour) {
    if (hour < 5) return '夜深了，早点休息。';
    if (hour < 9) return '早上好，慢慢开始。';
    if (hour < 12) return '上午好，先做重要的事。';
    if (hour < 14) return '中午好，记得歇一会儿。';
    if (hour < 19) return '下午好，继续推进。';
    if (hour < 23) return '晚上好，收一收今天。';
    return '夜深了，早点休息。';
  }

  function themeTick() {
    const date = new Date();
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][
      date.getDay()
    ];
    const dateText = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${week}`;
    document.querySelectorAll('[data-ts-time]').forEach((element) => {
      const next = `${hh}:${mm}`;
      if (element.textContent !== next) element.textContent = next;
    });
    document.querySelectorAll('[data-ts-date]').forEach((element) => {
      if (element.textContent !== dateText) element.textContent = dateText;
    });
    document.querySelectorAll('[data-ts-greet]').forEach((element) => {
      const next = themeGreeting(date.getHours());
      if (element.textContent !== next) element.textContent = next;
    });
  }

  function bind(page) {
    if (!page) return;
    if (!page.dataset.tsBound) {
      page.dataset.tsBound = '1';
      page.addEventListener('submit', (event) => {
        const form = event.target.closest('[data-ts-form]');
        if (!form) return;
        event.preventDefault();
        const input = form.querySelector('[data-ts-input]');
        const raw = ((input && input.value) || '').trim();
        if (!raw) return;
        const url = normalizeInput(raw);
        if (url) navigateActiveUrl(url);
      });
      page.addEventListener('click', (event) => {
        const card = event.target.closest('[data-ts-url]');
        if (card) {
          navigateActiveUrl(card.dataset.tsUrl);
          return;
        }
        const viewNav = event.target.closest('[data-ts-view]');
        if (viewNav) {
          const destination = viewNav.dataset.tsView;
          if (state.settings.skin !== 'default') applySkin('default', { save: true });
          if (destination === 'ai' || destination === 'workbench') {
            applyStartView(destination, true);
          }
          return;
        }
        const button = event.target.closest(
          '[data-ts-skin],[data-ts-settings],[data-ts-bookmarks],[data-ts-history]',
        );
        if (!button) return;
        if (button.hasAttribute('data-ts-skin')) {
          const keys = Object.keys(SKINS);
          const index = keys.indexOf(state.settings.skin);
          applySkin(keys[(index + 1) % keys.length], { save: true });
        } else if (button.hasAttribute('data-ts-settings')) openDrawer('settings');
        else if (button.hasAttribute('data-ts-bookmarks')) openDrawer('bookmarks');
        else if (button.hasAttribute('data-ts-history')) openDrawer('history');
      });
    }
    if (!keyBound) {
      keyBound = true;
      document.addEventListener('keydown', (event) => {
        if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
        if (!registry.isThemeKey(state.settings.skin)) return;
        const pane = document.querySelector(`.skin8-page[data-ts="${state.settings.skin}"]`);
        if (!pane) return;
        const input = pane.querySelector('[data-ts-input]');
        if (!input) return;
        const tag = (event.target && event.target.tagName) || '';
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          (event.target && event.target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        input.focus();
      });
    }
    themeTick();
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = setInterval(themeTick, 30000);
  }

  async function mount(key) {
    const group = registry.groupFor(key);
    const page = document.getElementById('startPage');
    if (!group || !page || page.querySelector(`[data-ts="${key}"]`)) return;
    const entry = renderers.get(group);
    if (entry) {
      page.insertAdjacentHTML('beforeend', entry.render());
      if (entry.activate) entry.activate(page);
      bind(page);
    }
  }

  async function ensureAndMount(key) {
    await ensure(key);
    await mount(key);
  }

  root.MB_SKINS = {
    register,
    ensure,
    ensureAndMount,
    htmlForLoaded,
    bind,
    tick: themeTick,
    isThemeKey: registry.isThemeKey,
  };
  root.MB_SKIN_TS_SITE_DATA = skinSiteData;
})(window);
