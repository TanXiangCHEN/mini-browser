/**
 * 【已由 electron/grabber/content-preload.cjs 取代，保留仅作对照 / 回滚参考】
 * 沙箱化 preload 不支持相对 require，去广告与资源拷贝必须合并到同一文件，
 * 因此 main.mjs 的 CONTENT_PRELOAD 现在指向 grabber/content-preload.cjs。
 *
 * 内容视图 preload（document_start 执行，仅负责去广告注入）。
 *
 * 为什么用 preload 而不是 dom-ready 后 executeJavaScript：
 * 原生视图在 dom-ready 时广告往往已经渲染，会出现明显闪烁。preload 在文档创建阶段
 * 就能插入 <style>，配合 !important 让广告从第一帧起不可见。
 *
 * 安全边界：只做「插一条 style」和「给匹配节点加隐藏属性」，不改写页面脚本、
 * 不读取表单内容、不向外发送任何数据。规则由主进程按 host 下发。
 */
const { ipcRenderer } = require('electron');

(function initAdblock() {
  const STYLE_ID = 'omnibox-adblock-style';

  function fetchPayload() {
    try {
      return ipcRenderer.sendSync('adblock:inject-payload', { url: location.href });
    } catch {
      return { enabled: false, css: '', selectors: [] };
    }
  }

  const payload = fetchPayload();
  // 站点被关闭 / 命中安全白名单：完全不注入，页面行为与原版一致
  if (!payload || !payload.enabled) return;

  const selectors = Array.isArray(payload.selectors) ? [...payload.selectors] : [];
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = payload.css || '';

  function attachStyle() {
    if (style.parentNode) return;
    const parent = document.head || document.documentElement;
    if (parent) parent.appendChild(style);
  }
  try {
    attachStyle();
  } catch {
    /* DOMContentLoaded 时重试 */
  }

  const stat = { hidden: 0, removed: 0, selectors: selectors.length, host: payload.host || '' };
  try {
    Object.defineProperty(window, '__OMNIBOX_ADBLOCK__', {
      value: stat,
      configurable: true,
      writable: false,
    });
  } catch {
    /* 页面自定义了同名变量时忽略 */
  }

  /** 遍历已知选择器，标记命中节点；iframe 额外移除 src 阻止后台加载 */
  function sweep() {
    if (!selectors.length || !document.body) return;
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        if (el.hasAttribute('data-omnibox-adblock')) continue;
        el.setAttribute('data-omnibox-adblock', '1');
        stat.hidden += 1;
        if (el.tagName === 'IFRAME') {
          try {
            el.removeAttribute('src');
            stat.removed += 1;
          } catch {
            /* 忽略 */
          }
        } else {
          try {
            el.style.setProperty('display', 'none', 'important');
          } catch {
            /* 忽略 */
          }
        }
      }
    }
    // contextIsolation 下 preload 的 window 与页面隔离，但 DOM 是共享的：
    // 把统计写到 style 节点的 dataset，调试 / 自检才能从页面侧读到。
    try {
      style.dataset.hidden = String(stat.hidden);
      style.dataset.removed = String(stat.removed);
      style.dataset.selectors = String(selectors.length);
      style.dataset.host = stat.host || '';
    } catch {
      /* 忽略 */
    }
  }

  // 动态插入的广告：MutationObserver 节流到 120ms，避免无限滚动页吃满 CPU
  let timer = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      sweep();
    }, 120);
  };

  document.addEventListener(
    'DOMContentLoaded',
    () => {
      // 此刻 location 一定是最终 URL，按域名规则再取一次并覆盖样式
      try {
        const fresh = fetchPayload();
        if (fresh && fresh.enabled) {
          style.textContent = fresh.css || '';
          selectors.length = 0;
          selectors.push(...(Array.isArray(fresh.selectors) ? fresh.selectors : []));
          stat.selectors = selectors.length;
          stat.host = fresh.host || stat.host;
        }
      } catch {
        /* 沿用 document_start 的 payload */
      }

      try {
        attachStyle();
      } catch {
        /* 忽略 */
      }
      sweep();
      try {
        new MutationObserver(schedule).observe(document.documentElement, {
          childList: true,
          subtree: true,
        });
      } catch {
        /* 忽略 */
      }
    },
    { once: true },
  );
})();
