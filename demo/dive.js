/**
 * dive.js —— demo 页首屏的轻量控制器
 *
 * 液态雕塑由 /liquid-start.js 负责（与迷你浏览器起始页共用同一套实现）。
 * 这里只做三件事：
 *   1) 顶栏在滚动后转为实底
 *   2) 首屏底部进度条随滚动推进
 *   3) 初始化粒子雕塑
 */
(function () {
  'use strict';

  var nav = document.getElementById('topnav');
  var bar = document.getElementById('lbScrollBar');
  var hero = document.getElementById('dive');
  var ticking = false;

  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      var y = window.scrollY || 0;
      if (nav) nav.classList.toggle('solid', y > 24);
      if (bar && hero) {
        var h = hero.offsetHeight || 1;
        var p = Math.max(0, Math.min(1, y / h));
        bar.style.transform = 'scaleX(' + p.toFixed(4) + ')';
      }
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();

  // 初始化粒子雕塑（canvas#lbCanvas / hint#lbHint）
  if (window.initLiquid) window.initLiquid();
})();
