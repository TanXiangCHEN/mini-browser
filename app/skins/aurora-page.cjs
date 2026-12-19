(function () {
  'use strict';
  let auroraClockTimer = 0;
  let auroraKeyBound = false;

  function auroraGreeting(hour) {
    if (hour < 5) return '夜深了，早点休息。';
    if (hour < 9) return '早上好，欢迎回来。';
    if (hour < 12) return '上午好，慢慢来。';
    if (hour < 14) return '中午好，歇一会儿。';
    if (hour < 18) return '下午好，继续向前。';
    if (hour < 23) return '晚上好，欢迎回来。';
    return '夜深了，早点休息。';
  }

  /** AURORA 版面：全部数据来自 state（本机），不请求外部接口 */
  /** 整页主题头部统一导航胶囊：退出当前整页皮肤 → AI 模式 / 工作台 / 默认主页。
   *  整页皮肤以独立 DOM 盖在常规起始页之上，模式切换条被 CSS 隐藏，
   *  故每个整页主题都要有这三个入口；cls 传各自胶囊样式类以套用主题视觉。
   *  data-ts-view 统一走 bindThemeStarts 的 page 级事件代理（含 AURORA）。 */

  function auroraStartHtml() {
    const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
    const shortcuts = (Array.isArray(state.shortcuts) ? state.shortcuts : []).slice(0, 8);
    const cards = shortcuts
      .map((s) => {
        const host = hostOf(s.url);
        const letter = letterFor(s.title || host || '?');
        return `<button class="au__card" type="button" data-au-url="${escapeHtml(s.url)}" title="${escapeHtml(s.title)} · ${escapeHtml(s.url)}">
        <span class="au__ico" aria-hidden="true">${escapeHtml(letter)}</span>
        <span class="au__card-main">
          <span class="au__card-t">${escapeHtml(s.title)}</span>
          <span class="au__card-u">${escapeHtml(host)}</span>
        </span>
        <svg class="au__go" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.2 13.8 13.8 6.2M7.4 6.2h6.4v6.4"/></svg>
      </button>`;
      })
      .join('');
    const skinName = (SKINS[state.settings.skin] || SKINS.default).name;
    const cardCount = String(shortcuts.length).padStart(2, '0');
    return `
    <div class="au" id="auroraStart">
      <div class="au__bg" aria-hidden="true">
        <i class="au__blob au__blob--a"></i>
        <i class="au__blob au__blob--b"></i>
        <i class="au__blob au__blob--c"></i>
        <i class="au__grid"></i>
      </div>
      <header class="au__top">
        <div class="au__brand">
          <span class="au__mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3c5 0 9 2.6 9 5.4 0 2.5-3.6 4.2-9 4.2S3 10.9 3 8.4C3 5.6 7 3 12 3Z"/><path d="M3.6 14.6c2.4 2.6 5.4 4 8.4 4s6-1.4 8.4-4"/></svg></span>
          <span class="au__word">AURORA<small>START PAGE</small></span>
        </div>
        <div class="au__badge"><i></i>本地优先<span>｜</span>不上传 · 不追踪</div>
        <div class="au__acts">
          ${themeNavPills('au__ghost')}
          <button class="au__ghost" id="auSkin" type="button">配色 · ${escapeHtml(skinName)}</button>
          <button class="au__ghost" id="auSettings" type="button">设置</button>
        </div>
      </header>
      <main class="au__main">
        <div class="au__hero">
          <section class="au__left">
            <p class="au__date"><span id="auDate">—</span><b></b><span>本地 · UTC+8</span></p>
            <div class="au__clock"><span id="auClock">--:--</span><em id="auSec">00</em></div>
            <h1 class="au__hello" id="auGreet">晚上好，欢迎回来。</h1>
            <p class="au__lede">把搜索、常用站点和一点灵感，收进同一个入口。<br>页面很安静，信息很准确，剩下的时间留给重要的事。</p>
            <form class="au__search" id="auForm" autocomplete="off">
              <span class="au__engine" aria-hidden="true"><i></i>${escapeHtml(engine.name)}<svg viewBox="0 0 12 12"><path d="m3 4.6 3 3 3-3"/></svg></span>
              <i class="au__div" aria-hidden="true"></i>
              <input id="auInput" type="text" spellcheck="false" placeholder="搜索，或输入网址…" aria-label="搜索或输入网址" />
              <kbd class="au__kbd" aria-hidden="true">Enter</kbd>
              <button class="au__submit" type="submit" aria-label="搜索">
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M6.6 5h8.4v8.4"/></svg>
              </button>
            </form>
            <p class="au__hint"><kbd>/</kbd> 聚焦搜索 <b>·</b> 直接输入网址也能打开</p>
          </section>
          <aside class="au__today" aria-label="今日概览">
            <div class="au__today-head"><span>TODAY / 今日</span><i><b></b>LIVE</i></div>
            <div class="au__rows">
              <div class="au__row"><span>标签</span><b data-au-hud="tabs">${state.tabs.length}</b></div>
              <div class="au__row"><span>书签</span><b>${state.bookmarks.length}</b></div>
              <div class="au__row"><span>历史</span><b>${state.history.length}</b></div>
              <div class="au__row"><span>引擎</span><b>${escapeHtml(engine.name)}</b></div>
            </div>
            <p class="au__quote">“ 慢一点，也是在前进。 ”</p>
          </aside>
        </div>
        <section class="au__quick">
          <div class="au__quick-head">
            <div><i>01 / QUICK ACCESS</i><h2>常用站点</h2></div>
            <span>${cardCount} CARDS</span>
          </div>
          <div class="au__cards">${cards || '<p class="au__empty">还没有常用站点，在设置里加几个吧。</p>'}</div>
        </section>
      </main>
      <footer class="au__foot"><span>AURORA · 本地优先</span><span>输入不上传 · 浏览不追踪</span></footer>
    </div>`;
  }

  function auroraTick() {
    const clock = document.getElementById('auClock');
    if (!clock) return;
    const d = new Date();
    clock.textContent =
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const secEl = document.getElementById('auSec');
    if (secEl) secEl.textContent = String(d.getSeconds()).padStart(2, '0');
    const dateEl = document.getElementById('auDate');
    if (dateEl) {
      const wk = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
      dateEl.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${wk}`;
    }
    const greetEl = document.getElementById('auGreet');
    if (greetEl) greetEl.textContent = auroraGreeting(d.getHours());
  }

  function bindAuroraStart(page) {
    const au = page.querySelector('#auroraStart');
    if (!au) return;
    const form = au.querySelector('#auForm');
    const input = au.querySelector('#auInput');
    if (form && input) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = input.value.trim();
        if (!raw) return;
        const url = normalizeInput(raw);
        if (url) navigateActiveUrl(url);
      });
      if (!auroraKeyBound) {
        auroraKeyBound = true;
        // 「/」聚焦搜索，和多数起始页一致；输入框里不重复触发
        document.addEventListener('keydown', (e) => {
          if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
          if (document.documentElement.dataset.skin !== 'aurora-page') return;
          const el = document.getElementById('auInput');
          if (!el) return;
          const tag = (e.target && e.target.tagName) || '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable))
            return;
          e.preventDefault();
          el.focus();
        });
      }
    }
    au.querySelectorAll('[data-au-url]').forEach((btn) => {
      btn.addEventListener('click', () => navigateActiveUrl(btn.dataset.auUrl));
    });
    au.querySelector('#auSkin')?.addEventListener('click', () => {
      const keys = Object.keys(SKINS);
      const idx = keys.indexOf(state.settings.skin);
      applySkin(keys[(idx + 1) % keys.length], { save: true });
    });
    au.querySelector('#auSettings')?.addEventListener('click', () => openDrawer('settings'));
    auroraTick();
    if (auroraClockTimer) clearInterval(auroraClockTimer);
    auroraClockTimer = setInterval(auroraTick, 1000);
  }
  window.MB_SKINS.register('auroraPage', auroraStartHtml, bindAuroraStart);
})();
