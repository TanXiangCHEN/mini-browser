(function () {
  'use strict';
  const TS_SKINS = [];
  const tsSiteData = (count = 6) => window.MB_SKIN_TS_SITE_DATA(count);
  /* ==================== 6 套二次元主题 · SKIN6 ====================
     与 SKIN8 同一套覆盖层机制：6 个 .skin8-page.an6-page 常驻 DOM，
     由 html[data-skin] 控制显示；切换只改显示，不重建页面。
     新增键追加到 TS_SKINS，复用已有的 data-ts-* 事件代理。 */
  for (const key of ['star', 'neonfox', 'magiclib', 'deepsea', 'sakura', 'pixelpub']) {
    if (!TS_SKINS.includes(key)) TS_SKINS.push(key);
  }

  function an6Sites(sites, cls) {
    return sites
      .map(
        (s, i) => `<button class="an6-site ${cls}" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="an6-site-badge">${escapeHtml(s.letter)}</span>
      <span class="an6-site-copy"><b>${escapeHtml(s.title)}</b><small>${escapeHtml(s.host)}</small></span>
      <span class="an6-site-no">${s.i}</span></button>`,
      )
      .join('');
  }

  function bindAn6Pointer() {
    if (window.__an6PointerBound) return;
    window.__an6PointerBound = true;
    document.addEventListener(
      'pointermove',
      (ev) => {
        const page = document.querySelector('.sk6-page');
        if (!page || !page.offsetParent) return;
        const r = page.getBoundingClientRect();
        const nx = (ev.clientX - r.left) / Math.max(1, r.width);
        const ny = (ev.clientY - r.top) / Math.max(1, r.height);
        page.style.setProperty('--sk6-mx', `${(nx - 0.5) * 12}px`);
        page.style.setProperty('--sk6-my', `${(ny - 0.5) * 8}px`);
      },
      { passive: true },
    );
  }

  function themeStartHtml6() {
    bindAn6Pointer();
    const sites = tsSiteData(6);
    const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
    const skinName = (SKINS[state.settings.skin] || SKINS.default).name;
    const pillSkin = `<button class="skin8-pill" type="button" data-ts-skin>配色 · ${escapeHtml(skinName)}</button>`;
    const pillNav = themeNavPills();
    const pillSettings = `<button class="skin8-pill" type="button" data-ts-settings>设置</button>`;
    const pillBookmarks = `<button class="skin8-pill" type="button" data-ts-bookmarks>书签</button>`;
    const count = String(sites.length).padStart(2, '0');
    const sitesStar = an6Sites(sites, 'st6-site');
    const sitesNeon = an6Sites(sites, 'nf6-site');
    const sitesMagic = an6Sites(sites, 'mg6-site');
    const sitesDeep = an6Sites(sites, 'ds6-site');
    const sitesSakura = an6Sites(sites, 'sk6-site');
    const sitesPixel = an6Sites(sites, 'pg6-site');

    return `
    <!-- 09 · 星轨观测站 -->
    <div class="skin8-page an6-page st6-page" data-ts="star">
      <div class="an6-bg st6-bg" aria-hidden="true"></div>
      <div class="an6-veil st6-veil" aria-hidden="true"></div>
      <div class="st6-stars" aria-hidden="true"></div>
      <header class="an6-top">
        <div class="an6-brand st6-brand"><i class="an6-mark st6-mark"></i><b>STAR ORBIT</b><small>星轨观测站</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main st6-main">
        <section class="an6-copy st6-copy">
          <p class="an6-kicker">CONSTRUCTIVIST ORBIT / LOCAL FIRST</p>
          <h1 class="an6-title st6-title">星轨<br><em>观测站</em></h1>
          <p class="an6-sub">把噪音留在观测台外。搜索、书签与历史，只在这台机器上发光。</p>
          <form class="an6-form st6-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址">
            <button type="submit">观测 →</button>
          </form>
          <div class="an6-meta st6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name).toUpperCase()}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>ORBIT INDEX</span><b>${count}</b></header>
            <div class="an6-sites">${sitesStar}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>STAR ORBIT · 本地优先</span><span>NO TRACKING / NO UPLOAD</span></footer>
    </div>
  
    <!-- 10 · 霓虹神狐 -->
    <div class="skin8-page an6-page nf6-page" data-ts="neonfox">
      <div class="an6-bg nf6-bg" aria-hidden="true"></div>
      <div class="an6-veil nf6-veil" aria-hidden="true"></div>
      <div class="nf6-rain" aria-hidden="true"></div>
      <header class="an6-top">
        <div class="an6-brand nf6-brand"><i class="an6-mark nf6-mark"></i><b>NEON FOX</b><small>霓虹神狐</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main nf6-main">
        <section class="an6-copy nf6-copy">
          <p class="an6-kicker">ART DECO NEON / SIGNAL OPEN</p>
          <h1 class="an6-title nf6-title">霓虹<br><em>神狐</em></h1>
          <p class="an6-sub">雨落在赛博鸟居上。输入只在本机解码，不留下香火以外的痕迹。</p>
          <form class="an6-form nf6-form" data-ts-form autocomplete="off">
            <span class="nf6-prompt">&gt;_</span>
            <input data-ts-input type="text" spellcheck="false" placeholder="输入网址 / 关键词" aria-label="搜索或输入网址">
            <button type="submit">ENTER</button>
          </form>
          <div class="an6-meta nf6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name).toUpperCase()}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>TORII NODES</span><b>${count}</b></header>
            <div class="an6-sites">${sitesNeon}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>NEON FOX · LOCAL SHRINE</span><span>NO TRACE / NO UPLOAD</span></footer>
    </div>
  
    <!-- 11 · 魔法书库 -->
    <div class="skin8-page an6-page mg6-page" data-ts="magiclib">
      <div class="an6-bg mg6-bg" aria-hidden="true"></div>
      <div class="an6-veil mg6-veil" aria-hidden="true"></div>
      <div class="mg6-dust" aria-hidden="true"></div>
      <header class="an6-top">
        <div class="an6-brand mg6-brand"><i class="an6-mark mg6-mark"></i><b>ARCANE LIBRARY</b><small>魔法书库</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main mg6-main">
        <section class="mg6-card">
          <p class="an6-kicker">ART NOUVEAU / OPEN ARCHIVE</p>
          <h1 class="an6-title mg6-title">魔法<br><em>书库</em></h1>
          <p class="an6-sub">每一页都是一本会漂浮的书。搜索、笔记与历史，只落在本机书桌上。</p>
          <form class="an6-form mg6-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或写下网址" aria-label="搜索或输入网址">
            <button type="submit">翻阅 →</button>
          </form>
          <div class="an6-meta mg6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name).toUpperCase()}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>BOOK SPINES</span><b>${count}</b></header>
            <div class="an6-sites">${sitesMagic}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>ARCANE LIBRARY · 本地优先</span><span>NO CLOUD / NO TRACE</span></footer>
    </div>
  
    <!-- 12 · 深海回声 -->
    <div class="skin8-page an6-page ds6-page" data-ts="deepsea">
      <div class="an6-bg ds6-bg" aria-hidden="true"></div>
      <div class="an6-veil ds6-veil" aria-hidden="true"></div>
      <div class="ds6-bubbles" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <header class="an6-top">
        <div class="an6-brand ds6-brand"><i class="an6-mark ds6-mark"></i><b>DEEP ECHO</b><small>深海回声</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main ds6-main">
        <section class="ds6-card">
          <p class="an6-kicker">UKIYO-E TIDE / SLOW SIGNAL</p>
          <h1 class="an6-title ds6-title">深海<br><em>回声</em></h1>
          <p class="an6-sub">让页面沉进一层蓝。搜索像气泡上升，数据只留在本机水面之下。</p>
          <form class="an6-form ds6-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址">
            <button type="submit">下潜 →</button>
          </form>
          <div class="an6-meta ds6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name).toUpperCase()}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>TIDE LINKS</span><b>${count}</b></header>
            <div class="an6-sites">${sitesDeep}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>DEEP ECHO · 本地优先</span><span>NO TRACKING / NO UPLOAD</span></footer>
    </div>
  
    <!-- 13 · 樱花通学路 -->
    <div class="skin8-page an6-page sk6-page" data-ts="sakura">
      <div class="an6-bg sk6-bg" aria-hidden="true"></div>
      <div class="an6-veil sk6-veil" aria-hidden="true"></div>
      <div class="sk6-spot" aria-hidden="true"></div>
      <div class="sk6-petals" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <header class="an6-top">
        <div class="an6-brand sk6-brand"><i class="an6-mark sk6-mark"></i><b>SAKURA WALK</b><small>樱花通学路</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main sk6-main">
        <section class="an6-copy sk6-copy">
          <p class="an6-kicker">IMPRESSION / SPRING LIGHT</p>
          <h1 class="an6-title sk6-title">樱花<br><em>通学路</em></h1>
          <p class="an6-sub">清晨的第一班电车还没到。搜索与站点，像书包一样只背在自己身上。</p>
          <form class="an6-form sk6-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址">
            <button type="submit">出发 →</button>
          </form>
          <div class="an6-meta sk6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name)}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>AFTER SCHOOL</span><b>${count}</b></header>
            <div class="an6-sites">${sitesSakura}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>SAKURA WALK · 本地优先</span><span>NO TRACKING / NO UPLOAD</span></footer>
    </div>
  
    <!-- 14 · 像素勇者酒馆 -->
    <div class="skin8-page an6-page pg6-page" data-ts="pixelpub">
      <div class="an6-bg pg6-bg" aria-hidden="true"></div>
      <div class="an6-veil pg6-veil" aria-hidden="true"></div>
      <div class="pg6-scan" aria-hidden="true"></div>
      <header class="an6-top">
        <div class="an6-brand pg6-brand"><i class="an6-mark pg6-mark"></i><b>PIXEL GUILD</b><small>像素勇者酒馆</small></div>
        <div class="an6-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="an6-main pg6-main">
        <section class="pg6-panel">
          <p class="an6-kicker">PIXEL PRINT / LOCAL SAVE</p>
          <h1 class="an6-title pg6-title">像素勇者<br><em>酒馆</em></h1>
          <p class="an6-sub">接一个任务，打开一个页面。所有进度只写在这台机器的存档里。</p>
          <form class="an6-form pg6-form" data-ts-form autocomplete="off">
            <span class="pg6-prompt">&gt;</span>
            <input data-ts-input type="text" spellcheck="false" placeholder="输入网址 / 关键词" aria-label="搜索或输入网址">
            <button type="submit">START</button>
          </form>
          <div class="an6-meta pg6-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name).toUpperCase()}</span></div>
          <section class="an6-siteblock">
            <header class="an6-sitehead"><span>QUEST LOG</span><b>${count}</b></header>
            <div class="an6-sites">${sitesPixel}</div>
          </section>
        </section>
      </main>
      <footer class="an6-foot"><span>PIXEL GUILD · LOCAL SAVE</span><span>NO CLOUD / NO TRACE</span></footer>
    </div>`;
  }
  window.MB_SKINS.register('skin6', themeStartHtml6);
})();
