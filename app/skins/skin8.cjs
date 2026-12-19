(function () {
  'use strict';
  const TS_SKINS = ['swiss', 'glitch', 'ink', 'pixel', 'jelly', 'moss', 'air', 'brass'];
  let tsClockTimer = 0;
  let tsKeyBound = false;

  function tsSiteData(n = 6) {
    return (Array.isArray(state.shortcuts) ? state.shortcuts : []).slice(0, n).map((s, i) => {
      const host = hostOf(s.url);
      return {
        i: String(i + 1).padStart(2, '0'),
        title: s.title || host || '未命名',
        url: s.url,
        host,
        letter: letterFor(s.title || host || '?'),
      };
    });
  }

  function tsSitesSwiss(sites) {
    return sites
      .map(
        (s) => `<button class="sw8-row" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="sw8-idx">${s.i}</span><span class="sw8-name">${escapeHtml(s.title)}</span>
      <span class="sw8-host">${escapeHtml(s.host)}</span><span class="sw8-arrow">↗</span></button>`,
      )
      .join('');
  }
  function tsSitesGlitch(sites) {
    return sites
      .map(
        (s) => `<button class="gl8-node" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="gl8-node-id">CH ${s.i}</span><b>${escapeHtml(s.title)}</b><small>${escapeHtml(s.host)}</small>
      <i class="gl8-node-bar"></i></button>`,
      )
      .join('');
  }
  function tsSitesInk(sites) {
    return sites
      .map(
        (s) => `<button class="ik8-link" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="ik8-no">${s.i}</span><b>${escapeHtml(s.title)}</b><em>${escapeHtml(s.host)}</em></button>`,
      )
      .join('');
  }
  function tsSitesPixel(sites) {
    return sites
      .map(
        (s) => `<button class="px8-cart" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="px8-cart-top">${s.i}</span><b>${escapeHtml(s.title)}</b><small>${escapeHtml(s.host)}</small></button>`,
      )
      .join('');
  }
  function tsSitesJelly(sites) {
    return sites
      .map(
        (
          s,
          i,
        ) => `<button class="jl8-card jl8-c${(i % 3) + 1}" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="jl8-chip">${escapeHtml(s.letter)}</span><b>${escapeHtml(s.title)}</b>
      <small>${escapeHtml(s.host)}</small><span class="jl8-arrow">→</span></button>`,
      )
      .join('');
  }
  function tsSitesMoss(sites) {
    return sites
      .map(
        (s) => `<button class="ms8-leaf" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="ms8-dot">${escapeHtml(s.letter)}</span><b>${escapeHtml(s.title)}</b>
      <small>${escapeHtml(s.host)}</small></button>`,
      )
      .join('');
  }
  function tsSitesAir(sites) {
    return sites
      .map(
        (s) => `<button class="ar8-tile" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="ar8-fav">${escapeHtml(s.letter)}</span><b>${escapeHtml(s.title)}</b>
      <small>${escapeHtml(s.host)}</small></button>`,
      )
      .join('');
  }
  function tsSitesBrass(sites) {
    return sites
      .map(
        (s) => `<button class="br8-coin" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="br8-ring"><i>${escapeHtml(s.letter)}</i></span><b>${escapeHtml(s.title)}</b>
      <small>${escapeHtml(s.host)}</small></button>`,
      )
      .join('');
  }

  function tsPill(label, attr) {
    return `<button class="skin8-pill" type="button" ${attr}>${label}</button>`;
  }

  function themeStartHtml() {
    const sites = tsSiteData(6);
    const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
    const skinName = (SKINS[state.settings.skin] || SKINS.default).name;
    const pillSkin = `<button class="skin8-pill" type="button" data-ts-skin>配色 · ${escapeHtml(skinName)}</button>`;
    const pillNav = themeNavPills();
    const pillSettings = `<button class="skin8-pill" type="button" data-ts-settings>设置</button>`;
    const pillBookmarks = `<button class="skin8-pill" type="button" data-ts-bookmarks>书签</button>`;
    const count = String(sites.length).padStart(2, '0');

    return `
    <!-- 01 · 网格宣言 -->
    <div class="skin8-page sw8-page" data-ts="swiss">
      <div class="sw8-grid" aria-hidden="true"></div>
      <div class="sw8-rule" aria-hidden="true"></div>
      <header class="sw8-top">
        <div class="sw8-brand">MINI<span>BROWSER</span></div>
        <div class="sw8-topmeta"><span>START PAGE</span><b>01</b><em>LOCAL ENGINE</em></div>
        <div class="sw8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="sw8-main">
        <aside class="sw8-index" aria-hidden="true"><span>01</span><i></i><span>08</span><em>INDEX</em></aside>
        <section class="sw8-lead">
          <p class="sw8-kicker">A BROWSER THAT GETS OUT OF THE WAY</p>
          <h1>EVERYTHING<br><em>NEED,</em><br>ANSWERED.</h1>
          <p class="sw8-sub">本地引擎先分流：直达、搜索、本地、命令、站内。答案再交到你手上。</p>
          <div class="sw8-clock"><b data-ts-time>--:--</b><span data-ts-date>—</span></div>
        </section>
        <section class="sw8-searchbox">
          <span class="sw8-no">01 / SEARCH</span>
          <form class="sw8-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="输入网址，或搜索词" aria-label="搜索或输入网址">
            <button type="submit">ENTER ↗</button>
          </form>
          <p class="sw8-hint">引擎 · ${escapeHtml(engine.name)} · 直接输入网址也可打开</p>
        </section>
        <section class="sw8-sites">
          <header><span>02 / QUICK ACCESS</span><b>${count} ENTRIES</b></header>
          <div class="sw8-list">${tsSitesSwiss(sites)}</div>
        </section>
        <div class="sw8-footnote"><span>MINI BROWSER / LOCAL FIRST</span><span>不上传 · 不追踪</span></div>
      </main>
    </div>
  
    <!-- 02 · 故障频道 -->
    <div class="skin8-page gl8-page" data-ts="glitch">
      <div class="gl8-scan" aria-hidden="true"></div><div class="gl8-noise" aria-hidden="true"></div>
      <header class="gl8-top">
        <div class="gl8-logo">MINI<span>//OS</span></div>
        <div class="gl8-live"><i></i>CH-08 · SIGNAL LOCKED</div>
        <div class="gl8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="gl8-main">
        <section class="gl8-left">
          <p class="gl8-kicker">&gt; BOOT SEQUENCE COMPLETE</p>
          <h1 class="gl8-title" data-text="CONNECT TO THE WEB">CONNECT<br>TO THE<br>WEB<span class="gl8-caret">_</span></h1>
          <p class="gl8-sub">本地引擎 · 零上传 · 5 种分流。信号只在这台机器上解码。</p>
          <form class="gl8-form" data-ts-form autocomplete="off">
            <span class="gl8-prompt">$</span>
            <input data-ts-input type="text" spellcheck="false" placeholder="输入命令 / 网址 / 关键词" aria-label="搜索或输入网址">
            <button type="submit">EXEC</button>
          </form>
          <p class="gl8-hint">[ / ] FOCUS · [ENTER] EXECUTE · ENGINE: ${escapeHtml(engine.name).toUpperCase()}</p>
        </section>
        <aside class="gl8-side">
          <div class="gl8-stat"><span>SIGNAL</span><b>98.2%</b><i><u></u></i></div>
          <div class="gl8-readout">
            <div><span>TABS</span><b data-ts-hud="tabs">${state.tabs.length}</b></div>
            <div><span>BOOKMARKS</span><b>${state.bookmarks.length}</b></div>
            <div><span>HISTORY</span><b>${state.history.length}</b></div>
            <div><span>ENGINE</span><b>${escapeHtml(engine.name)}</b></div>
          </div>
          <div class="gl8-log"><p>&gt; local engine online</p><p>&gt; telemetry: none</p><p>&gt; awaiting input<span class="gl8-blink">_</span></p></div>
        </aside>
      </main>
      <section class="gl8-nodes">
        <header><span>CHANNEL INDEX</span><b>${count} NODES</b></header>
        <div class="gl8-nodegrid">${tsSitesGlitch(sites)}</div>
      </section>
      <footer class="gl8-foot"><span>GLITCH CHANNEL · LOCAL FIRST</span><span>NO TRACKING / NO UPLOAD</span></footer>
    </div>
  
    <!-- 03 · 留白帖 -->
    <div class="skin8-page ik8-page" data-ts="ink">
      <div class="ik8-wash" aria-hidden="true"></div><div class="ik8-grain" aria-hidden="true"></div>
      <header class="ik8-top">
        <div class="ik8-brand">留白帖<small>BLANK SCROLL</small></div>
        <div class="ik8-season">二〇二六 · 冬</div>
        <div class="ik8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="ik8-main">
        <div class="ik8-vertical" aria-hidden="true">留白</div>
        <section class="ik8-lead">
          <p class="ik8-kicker">MINI BROWSER · 本地优先</p>
          <h1>留白，<br><em>才能看见。</em></h1>
          <p class="ik8-sub">把噪音关在纸外。搜索、书签与历史，都只留在这台机器上。</p>
        </section>
        <div class="ik8-searchwrap">
          <form class="ik8-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或写下网址" aria-label="搜索或输入网址">
            <button type="submit">搜</button>
          </form>
          <span class="ik8-seal" aria-hidden="true">印</span>
        </div>
        <div class="ik8-links">${tsSitesInk(sites)}</div>
        <aside class="ik8-note">
          <b data-ts-time>--:--</b><span data-ts-date>—</span>
          <p>“ 少一点，反而更清楚。 ”</p>
          <small>引擎 · ${escapeHtml(engine.name)}</small>
        </aside>
      </main>
      <footer class="ik8-foot"><span>BLANK SCROLL · 只留白，不留痕</span><span>本机处理 · 零上传</span></footer>
    </div>
  
    <!-- 04 · 像素驿站 -->
    <div class="skin8-page px8-page" data-ts="pixel">
      <div class="px8-grid" aria-hidden="true"></div>
      <header class="px8-top">
        <div class="px8-logo">PIXEL DEPOT</div>
        <div class="px8-live">&#9679; ONLINE</div>
        <div class="px8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="px8-main">
        <div class="px8-crt">
          <div class="px8-bezel">
            <div class="px8-screen">
              <div class="px8-scan" aria-hidden="true"></div>
              <p class="px8-kicker">MINI-OS / INSERT COIN</p>
              <h1>PRESS START<br>TO BROWSE</h1>
              <form class="px8-form" data-ts-form autocomplete="off">
                <span>&gt;</span><input data-ts-input type="text" spellcheck="false" placeholder="TYPE URL OR QUERY" aria-label="搜索或输入网址"><button type="submit">GO</button>
              </form>
              <div class="px8-menu"><p>1 PLAYER · LOCAL ENGINE</p><p>2 PLAYER · PRIVATE WINDOW</p><p>HI-SCORE 000000</p></div>
              <div class="px8-status"><span>TABS <b data-ts-hud="tabs">${state.tabs.length}</b></span><span>BOOKMARKS ${state.bookmarks.length}</span><span>HISTORY ${state.history.length}</span></div>
            </div>
          </div>
          <p class="px8-crtcap">640 × 360 · CRT SAFE AREA</p>
        </div>
        <section class="px8-carts">
          <header><span>SELECT CARTRIDGE</span><b>${count}</b></header>
          <div class="px8-cartgrid">${tsSitesPixel(sites)}</div>
        </section>
      </main>
      <footer class="px8-foot"><span>PIXEL DEPOT · 8-BIT LOCAL</span><span>NO CLOUD / NO SAVE STATE</span></footer>
    </div>
  
    <!-- 05 · 果冻泳池 -->
    <div class="skin8-page jl8-page" data-ts="jelly">
      <div class="jl8-shapes" aria-hidden="true">
        <span class="jl8-shape jl8-s1"></span><span class="jl8-shape jl8-s2"></span>
        <span class="jl8-shape jl8-s3"></span><span class="jl8-shape jl8-s4"></span>
        <svg class="jl8-squiggle" viewBox="0 0 120 60"><path d="M4 40c12-34 22 18 34-8s22 26 34 0 22 14 34-14 14-2 10-12"/></svg>
      </div>
      <header class="jl8-top">
        <div class="jl8-brand"><span>JELLY</span> POOL</div>
        <div class="jl8-tag">MINI® / SOFT EDITION</div>
        <div class="jl8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="jl8-main">
        <section class="jl8-hero"><span class="jl8-sticker">MINI®</span><h1>JELLY<br>POOL</h1><p>搜索是甜的，颜色是亮的，数据是自己的。</p></section>
        <form class="jl8-form" data-ts-form autocomplete="off">
          <input data-ts-input type="text" spellcheck="false" placeholder="搜点什么，甜一点" aria-label="搜索或输入网址">
          <button type="submit">GO</button>
        </form>
        <div class="jl8-note"><span data-ts-time>--:--</span><span data-ts-date>—</span><small>ENGINE · ${escapeHtml(engine.name)}</small></div>
        <section class="jl8-cards">${tsSitesJelly(sites)}</section>
      </main>
      <footer class="jl8-foot"><span>JELLY POOL · LOCAL FIRST</span><span>SOFT / BRIGHT / YOURS</span></footer>
    </div>
  
    <!-- 06 · 苔原呼吸 -->
    <div class="skin8-page ms8-page" data-ts="moss">
      <div class="ms8-fog" aria-hidden="true"><i></i><i></i></div>
      <header class="ms8-top">
        <div class="ms8-brand"><span class="ms8-mark"></span>MOSS BREATH</div>
        <div class="ms8-season">GROW SLOW / STAY LOCAL</div>
        <div class="ms8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="ms8-main">
        <section class="ms8-orbwrap"><div class="ms8-orb">
          <span class="ms8-kicker">TAKE A DEEP BREATH</span>
          <h1>苔原<br><em>呼吸</em></h1>
          <p>让页面慢下来。搜索、站点与历史，像苔藓一样只长在本机。</p>
          <form class="ms8-form" data-ts-form autocomplete="off">
            <input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址"><button type="submit">→</button>
          </form>
          <div class="ms8-readout"><span>标签 <b data-ts-hud="tabs">${state.tabs.length}</b></span><span>书签 <b>${state.bookmarks.length}</b></span><span>历史 <b>${state.history.length}</b></span></div>
        </div></section>
        <aside class="ms8-side"><b data-ts-time>--:--</b><span data-ts-date>—</span><p>“ 慢一点，也是在前进。 ”</p><small>ENGINE · ${escapeHtml(engine.name)}</small></aside>
        <section class="ms8-sites"><header><span>QUIET LINKS</span><b>${count}</b></header><div class="ms8-leaves">${tsSitesMoss(sites)}</div></section>
      </main>
      <footer class="ms8-foot"><span>MOSS BREATH · 本地优先</span><span>不采集 · 不外发</span></footer>
    </div>
  
    <!-- 07 · 空气层 -->
    <div class="skin8-page ar8-page" data-ts="air">
      <div class="ar8-bg" aria-hidden="true"><i class="ar8-sheet ar8-s1"></i><i class="ar8-sheet ar8-s2"></i><i class="ar8-sheet ar8-s3"></i><i class="ar8-orb"></i></div>
      <header class="ar8-top">
        <div class="ar8-brand">AIR LAYERS<small>SYSTEM ADAPTIVE</small></div>
        <div class="ar8-topmeta">GLASS / LIGHT / LOCAL</div>
        <div class="ar8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="ar8-main">
        <section class="ar8-card">
          <div class="ar8-clock"><b data-ts-time>--:--</b><span data-ts-date>—</span></div>
          <p class="ar8-kicker">A CALMER SURFACE FOR THE WEB</p>
          <h1>空气层</h1>
          <p>把界面做成一层薄玻璃：背景透出来，内容浮上来，数据留在本机。</p>
          <form class="ar8-form" data-ts-form autocomplete="off"><input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址"><button type="submit">→</button></form>
          <div class="ar8-meta"><span>引擎 · ${escapeHtml(engine.name)}</span><span>标签 · <b data-ts-hud="tabs">${state.tabs.length}</b></span><span>跟随系统明暗</span></div>
        </section>
        <section class="ar8-tiles">${tsSitesAir(sites)}</section>
        <aside class="ar8-note"><span>LOCAL FIRST</span><p>输入不上传，浏览不追踪。系统切换浅色 / 深色时，这一页会自己跟上。</p></aside>
      </main>
      <footer class="ar8-foot"><span>AIR LAYERS · 本地优先</span><span>GLASS / ADAPTIVE / PRIVATE</span></footer>
    </div>
  
    <!-- 08 · 黄铜弥撒 -->
    <div class="skin8-page br8-page" data-ts="brass">
      <div class="br8-vignette" aria-hidden="true"></div>
      <i class="br8-gear br8-g1" aria-hidden="true"></i><i class="br8-gear br8-g2" aria-hidden="true"></i>
      <i class="br8-gear br8-g3" aria-hidden="true"></i><i class="br8-gear br8-g4" aria-hidden="true"></i>
      <header class="br8-top">
        <div class="br8-brand">BRASS MASS<small>ORDO LOCALIS</small></div>
        <div class="br8-topmeta">ANNO MMXXVI · CANDLELIGHT</div>
        <div class="br8-actions">${pillNav}${pillBookmarks}${pillSkin}${pillSettings}</div>
      </header>
      <main class="br8-main">
        <section class="br8-altar"><div class="br8-arch">
          <span class="br8-kicker">MINI BROWSER · 本机圣所</span>
          <h1>BRASS<br><em>MASS</em></h1>
          <p>在烛光与黄铜之间打开网页。所有输入只留在本机。</p>
          <form class="br8-form" data-ts-form autocomplete="off"><input data-ts-input type="text" spellcheck="false" placeholder="搜索，或输入网址" aria-label="搜索或输入网址"><button type="submit">→</button></form>
          <div class="br8-meta"><span>ENGINE · ${escapeHtml(engine.name)}</span><span>TABS · <b data-ts-hud="tabs">${state.tabs.length}</b></span></div>
        </div></section>
        <section class="br8-coins"><header><span>RELIQUARY</span><b>${count}</b></header><div class="br8-coingrid">${tsSitesBrass(sites)}</div></section>
        <aside class="br8-side"><b data-ts-time>--:--</b><span data-ts-date>—</span><p>“ 光在铜上，路在本机。 ”</p></aside>
      </main>
      <footer class="br8-foot"><span>BRASS MASS · LOCAL FIRST</span><span>NO UPLOAD / NO TRACE</span></footer>
    </div>`;
  }
  window.MB_SKINS.register('skin8', themeStartHtml);
})();
