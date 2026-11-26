/* global URL */
/**
 * 渲染层纯函数（第一批）。
 *
 * 为什么单独一个文件：app.js 是 8.5k 行的传统脚本（0 个 import），
 * 里面的逻辑全凭 `function` 声明互相可见，改动只能靠 Electron 端到端回归。
 * 这批函数**不碰 DOM、不读 state**，抽出来就能被 vitest 直接测。
 *
 * 为什么用 .cjs + UMD：
 * - 浏览器里当普通脚本加载（`<script src="app/ui-pure.cjs">`），挂到 window.MB_PURE；
 * - 测试里 `require()` 拿到同一份导出。
 * 不用 ESM 是为了避免 app.js（传统脚本）与模块脚本的执行顺序陷阱：
 * 模块脚本是 defer 的，app.js 在解析时就会执行，取不到 window.MB_PURE。
 *
 * 迁移约定：app.js 里保留同名函数作为**一行包装**，调用点与门禁断言都不用改。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MB_PURE = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** HTML 转义：地址栏下拉、下载备注等一切拼 innerHTML 的位置都走这里 */
  function escapeHtml(str) {
    return String(str).replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[c],
    );
  }

  /** 取域名（去掉 www.），用于标题占位与头像颜色 */
  function hostOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol === 'file:') return '本地文件';
      return u.hostname.replace(/^www\./, '') || url;
    } catch (e) {
      return String(url || '');
    }
  }

  /**
   * 转义后高亮命中的子串（地址栏下拉的安全渲染）。
   *
   * 安全语义：**先转义再拼 `<mark>`**，而不是先拼标签再转义整串——
   * 后者会把 `<mark>` 也转义掉；前者保证页面标题里的 `<img onerror>` 只会是文本。
   */
  function omniMark(text, q) {
    const s = String(text == null ? '' : text);
    if (!q) return escapeHtml(s);
    const idx = s.toLowerCase().indexOf(q);
    if (idx < 0) return escapeHtml(s);
    return (
      escapeHtml(s.slice(0, idx)) +
      '<mark>' +
      escapeHtml(s.slice(idx, idx + q.length)) +
      '</mark>' +
      escapeHtml(s.slice(idx + q.length))
    );
  }

  /** 人类可读体积；下载面板每帧都会调用，保持无分配的分支写法 */
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  /**
   * 下载面板筛选。
   *
   * 与旧实现唯一的区别：`filter` 由调用方传入，而不是直接读模块级变量。
   * 这是「隐式依赖 → 显式参数」——否则这个函数在生产里成立、在测试里必须
   * 先摆一个全局状态出来，测的就不是函数本身了。
   *
   * @param {{state?: string, filename?: string, url?: string, note?: string}} d
   * @param {boolean} isLive 是否还有活跃的 session 在下载
   * @param {{q?: string, state?: string}} filter
   */
  function matchDlFilter(d, isLive, filter) {
    const f = filter || {};
    const st = d.state || '';
    if (f.state === 'completed' && st !== 'completed') return false;
    if (f.state === 'failed' && st !== 'failed') return false;
    if (f.state === 'active') {
      const activeish =
        isLive ||
        st === 'progressing' ||
        st === 'paused' ||
        st === 'interrupted' ||
        st === 'cancelled';
      if (!activeish) return false;
    }
    const q = String(f.q || '')
      .trim()
      .toLowerCase();
    if (!q) return true;
    // 文件名为主，附带给 URL 与备注里的原因，方便用「403」「bilibili」这类词捞
    const hay = `${d.filename || ''} ${d.url || ''} ${d.note || ''}`.toLowerCase();
    return hay.includes(q);
  }

  return { escapeHtml, hostOf, omniMark, fmtBytes, matchDlFilter };
});
