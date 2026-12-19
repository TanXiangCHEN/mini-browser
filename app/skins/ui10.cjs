(function () {
  'use strict';
  const TS_SKINS = [];
  const tsSiteData = (count = 6) => window.MB_SKIN_TS_SITE_DATA(count);
  const UI10_SKINS = [
    'bento',
    'glass',
    'ainative',
    'brutal',
    'clay',
    'materialyou',
    'spatial',
    'editorial',
    'neon',
    'motion',
  ];
  for (const key of UI10_SKINS) {
    if (!TS_SKINS.includes(key)) TS_SKINS.push(key);
  }

  function u10SiteList(sites, cls = '') {
    return sites
      .map(
        (s) => `<button class="u10-site ${cls}" type="button" data-ts-url="${escapeHtml(s.url)}">
      <span class="u10-site-no">${s.i}</span>
      <span class="u10-site-letter">${escapeHtml(s.letter)}</span>
      <span class="u10-site-copy"><b>${escapeHtml(s.title)}</b><small>${escapeHtml(s.host)}</small></span>
      <span class="u10-site-go">→</span>
    </button>`,
      )
      .join('');
  }

  function u10Form(action, placeholder, cls = '') {
    return `<form class="u10-form ${cls}" data-ts-form autocomplete="off">
      <input data-ts-input type="text" spellcheck="false" placeholder="${placeholder}" aria-label="搜索或输入网址">
      <button type="submit">${action}</button>
    </form>`;
  }

  function u10Head(brand, cn, pillBookmarks, pillSkin, pillSettings, extraClass = '') {
    return `<header class="an6-top u10-top ${extraClass}">
      <div class="an6-brand u10-brand"><i class="an6-mark u10-mark"></i><b>${brand}</b><small>${cn}</small></div>
      <div class="an6-actions">${themeNavPills()}${pillBookmarks}${pillSkin}${pillSettings}</div>
    </header>`;
  }

  function themeStartHtml10() {
    const sites = tsSiteData(6);
    const engine = SEARCH_ENGINES[state.settings.engine] || SEARCH_ENGINES.bing;
    const skinName = (SKINS[state.settings.skin] || SKINS.default).name;
    const pillSkin = `<button class="skin8-pill" type="button" data-ts-skin>配色 · ${escapeHtml(skinName)}</button>`;
    const pillSettings = `<button class="skin8-pill" type="button" data-ts-settings>设置</button>`;
    const pillBookmarks = `<button class="skin8-pill" type="button" data-ts-bookmarks>书签</button>`;
    const count = String(sites.length).padStart(2, '0');
    const clock = `<div class="u10-meta"><span data-ts-time>--:--</span><span data-ts-date>—</span><span>ENGINE · ${escapeHtml(engine.name)}</span></div>`;
    const siteClass = 'u10-generic-site';

    const bento = `<div class="skin8-page an6-page u10-page u10-bento" data-ts="bento">
      <div class="an6-bg u10-bg u10-bento-bg" aria-hidden="true"></div>
      ${u10Head('BENTO / OS', '便当盒', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-bento-main">
        <div class="u10-bento-grid">
          <article class="u10-bento-card u10-bento-hero">
            <p class="u10-kicker">BENTO GRID / AREA = PRIORITY</p>
            <h1 class="u10-title u10-bento-title">便当<br><em>工作台</em></h1>
            <p class="u10-sub">卡片面积就是优先级。搜索占最大格，常用站点占次格，状态只留一条。</p>
            ${u10Form('查找 →', '搜索，或输入网址', 'u10-bento-form')}
            ${clock}
          </article>
          <article class="u10-bento-card u10-bento-stat"><span>THEMES</span><b>29</b><small>本地主题</small></article>
          <article class="u10-bento-card u10-bento-stat u10-bento-stat-b"><span>NODES</span><b>${count}</b><small>快捷入口</small></article>
          <article class="u10-bento-card u10-bento-sites">
            <header class="u10-card-head"><span>QUICK TILES</span><b>${count}</b></header>
            <div class="u10-bento-sitegrid">${u10SiteList(sites, 'u10-bento-site')}</div>
          </article>
          <article class="u10-bento-card u10-bento-note"><span>LOCAL FIRST</span><b>0 上传</b><small>历史与书签只留本机</small></article>
          <article class="u10-bento-card u10-bento-note u10-bento-note-b"><span>GRID</span><b>12 COL</b><small>8px 间距 / 6px 圆角</small></article>
        </div>
      </main>
      <footer class="an6-foot u10-foot"><span>BENTO / OS · 便当盒</span><span>LAYOUT BY AREA / NO CLOUD</span></footer>
    </div>`;

    const glass = `<div class="skin8-page an6-page u10-page u10-glass" data-ts="glass">
      <div class="an6-bg u10-bg u10-glass-bg" aria-hidden="true"></div>
      <div class="u10-glass-aura" aria-hidden="true"><i></i><i></i><i></i></div>
      ${u10Head('GLASS / LAYER', '玻璃拟态', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-glass-main">
        <section class="u10-glass-panel">
          <p class="u10-kicker">FROSTED LAYER / LIGHT DEPTH</p>
          <h1 class="u10-title">玻璃<br><em>拟态</em></h1>
          <p class="u10-sub">一层雾面、一层折射、一层细边。背景永远在动，前景永远可读。</p>
          ${u10Form('穿透 →', '搜索，或输入网址', 'u10-glass-form')}
          ${clock}
        </section>
        <aside class="u10-glass-dock">
          <header class="u10-card-head"><span>LAYER / 02</span><b>${count}</b></header>
          <div class="u10-glass-sites">${u10SiteList(sites, 'u10-glass-site')}</div>
        </aside>
      </main>
      <footer class="an6-foot u10-foot"><span>GLASS / LAYER · 玻璃拟态</span><span>BLUR 22PX / BORDER 1PX</span></footer>
    </div>`;

    const ainative = `<div class="skin8-page an6-page u10-page u10-ai" data-ts="ainative">
      <div class="an6-bg u10-bg u10-ai-bg" aria-hidden="true"></div>
      ${u10Head('INTENT / LOCAL', 'AI 原生', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-ai-main">
        <section class="u10-ai-thread">
          <article class="u10-ai-msg u10-ai-assistant"><span>INTENT</span><p>今天想找什么？直接说一句，界面会把结果排成卡片。</p></article>
          <article class="u10-ai-msg u10-ai-user"><span>YOU</span><p>“把常用站点整理成一张工作台。”</p></article>
          <article class="u10-ai-result">
            <header><span>RESULT / 01</span><b>${count} CARDS</b></header>
            <h1 class="u10-title u10-ai-title">意图<br><em>工作台</em></h1>
            <p class="u10-sub">输入框就是主界面。下面的卡片是这次意图的可视结果，不是聊天气泡的堆叠。</p>
            ${u10Form('发送 ↵', '说一句，或输入网址', 'u10-ai-form')}
            <div class="u10-ai-chips"><button type="button">整理书签</button><button type="button">继续上次</button><button type="button">本地搜索</button></div>
            ${clock}
          </article>
        </section>
        <aside class="u10-ai-rail">
          <header class="u10-card-head"><span>SUGGESTED</span><b>${count}</b></header>
          <div class="u10-ai-sites">${u10SiteList(sites, 'u10-ai-site')}</div>
        </aside>
      </main>
      <footer class="an6-foot u10-foot"><span>INTENT / LOCAL · AI 原生</span><span>PROMPT → CARD / NO CLOUD</span></footer>
    </div>`;

    const brutal = `<div class="skin8-page an6-page u10-page u10-brutal" data-ts="brutal">
      <div class="an6-bg u10-bg u10-brutal-bg" aria-hidden="true"></div>
      ${u10Head('RAW / UI', '新粗野', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-brutal-main">
        <section class="u10-brutal-left">
          <p class="u10-kicker">NO GRADIENT / NO GLASS / NO EXCUSE</p>
          <h1 class="u10-title u10-brutal-title">粗野<br><em>但好用</em></h1>
          <p class="u10-brutal-note">3px 黑边、8px 硬阴影、直给排版。所有按钮都落在同一个 32px 栅格上。</p>
          <div class="u10-brutal-stamp">UI<br>10</div>
        </section>
        <section class="u10-brutal-box">
          <div class="u10-brutal-label">INPUT / TERMINAL</div>
          ${u10Form('GO →', '输入网址 / 关键词', 'u10-brutal-form')}
          ${clock}
        </section>
        <section class="u10-brutal-sites">
          <header class="u10-card-head"><span>INDEX / ${count}</span><b>LOCAL</b></header>
          <div class="u10-brutal-grid">${u10SiteList(sites, 'u10-brutal-site')}</div>
        </section>
      </main>
      <footer class="an6-foot u10-foot"><span>RAW / UI · 新粗野</span><span>BORDER 3PX / SHADOW 8PX</span></footer>
    </div>`;

    const clay = `<div class="skin8-page an6-page u10-page u10-clay" data-ts="clay">
      <div class="an6-bg u10-bg u10-clay-bg" aria-hidden="true"></div>
      <div class="u10-clay-shapes" aria-hidden="true"><i></i><i></i><i></i></div>
      ${u10Head('CLAY / SOFT', '黏土拟态', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-clay-main">
        <section class="u10-clay-hero">
          <div class="u10-clay-pill">SOFT / 32PX RADIUS</div>
          <h1 class="u10-title u10-clay-title">黏土<br><em>小站</em></h1>
          <p class="u10-sub">像按进一块软泥：大圆角、内阴影、粉彩表面，但文字仍是硬边。</p>
          ${u10Form('按一下 →', '搜索，或输入网址', 'u10-clay-form')}
          ${clock}
        </section>
        <aside class="u10-clay-dock">
          <header class="u10-card-head"><span>SOFT NODES</span><b>${count}</b></header>
          <div class="u10-clay-sites">${u10SiteList(sites, 'u10-clay-site')}</div>
        </aside>
      </main>
      <footer class="an6-foot u10-foot"><span>CLAY / SOFT · 黏土拟态</span><span>INSET 2PX / BLUR 0</span></footer>
    </div>`;

    const materialyou = `<div class="skin8-page an6-page u10-page u10-my" data-ts="materialyou">
      <div class="an6-bg u10-bg u10-my-bg" aria-hidden="true"></div>
      <div class="u10-my-wallpaper" aria-hidden="true"><i></i><i></i><i></i></div>
      ${u10Head('TONAL / YOU', '动态色彩', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-my-main">
        <section class="u10-my-hero">
          <div class="u10-my-swatch"><i></i><i></i><i></i><i></i></div>
          <p class="u10-kicker">DYNAMIC COLOR / ROLE BASED</p>
          <h1 class="u10-title u10-my-title">动态<br><em>色彩</em></h1>
          <p class="u10-sub">从壁纸取一组色，再按 surface、primary、secondary 的角色分配到界面。</p>
          ${u10Form('进入 →', '搜索，或输入网址', 'u10-my-form')}
          <div class="u10-my-tones"><span>PRIMARY</span><span>CONTAINER</span><span>TONAL</span></div>
          ${clock}
        </section>
        <aside class="u10-my-panel">
          <header class="u10-card-head"><span>TONAL SURFACES</span><b>${count}</b></header>
          <div class="u10-my-grid">${u10SiteList(sites, 'u10-my-site')}</div>
          <div class="u10-my-banner"><b>28</b><small>spacing / 4dp baseline</small></div>
        </aside>
      </main>
      <footer class="an6-foot u10-foot"><span>TONAL / YOU · 动态色彩</span><span>WALLPAPER → ROLES</span></footer>
    </div>`;

    const spatial = `<div class="skin8-page an6-page u10-page u10-spatial" data-ts="spatial">
      <div class="an6-bg u10-bg u10-spatial-bg" aria-hidden="true"></div>
      <div class="u10-spatial-stage" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
      ${u10Head('DEPTH / 07', '空间感', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-spatial-main">
        <section class="u10-spatial-panel">
          <div class="u10-spatial-chip">visionOS / LAYER 01</div>
          <p class="u10-kicker">FLOATING PANEL / PARALLAX DEPTH</p>
          <h1 class="u10-title u10-spatial-title">空间<br><em>层级</em></h1>
          <p class="u10-sub">前景是搜索，中景是站点，远景是环境。层级靠遮挡与阴影建立，不靠装饰线。</p>
          ${u10Form('进入空间 →', '搜索，或输入网址', 'u10-spatial-form')}
          ${clock}
        </section>
        <aside class="u10-spatial-rail">
          <header class="u10-card-head"><span>FLOATING NODES</span><b>${count}</b></header>
          <div class="u10-spatial-sites">${u10SiteList(sites, 'u10-spatial-site')}</div>
        </aside>
        <div class="u10-spatial-floor" aria-hidden="true"></div>
      </main>
      <footer class="an6-foot u10-foot"><span>DEPTH / 07 · 空间感</span><span>PARALLAX 3 LAYERS / 0 BLOOM</span></footer>
    </div>`;

    const editorial = `<div class="skin8-page an6-page u10-page u10-edit" data-ts="editorial">
      <div class="an6-bg u10-bg u10-edit-bg" aria-hidden="true"></div>
      ${u10Head('TYPE / 08', '编辑极简', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-edit-main">
        <header class="u10-edit-head">
          <p class="u10-kicker">ISSUE 29 / LOCAL DESIGN / 2026</p>
          <h1 class="u10-title u10-edit-title">阅读<br><em>是一种界面</em></h1>
        </header>
        <section class="u10-edit-body">
          <p class="u10-edit-lead">大字号、强留白、细分割线。界面像一本杂志，搜索是目录，站点是索引。</p>
          ${u10Form('翻阅 →', '搜索，或输入网址', 'u10-edit-form')}
          ${clock}
        </section>
        <section class="u10-edit-index">
          <header class="u10-card-head"><span>INDEX / ${count}</span><b>LOCAL</b></header>
          <div class="u10-edit-list">${u10SiteList(sites, 'u10-edit-site')}</div>
        </section>
        <aside class="u10-edit-aside"><span>“</span><p>留白不是空的，是让文字有地方呼吸。</p></aside>
      </main>
      <footer class="an6-foot u10-foot"><span>TYPE / 08 · 编辑极简</span><span>GRID 12 / RULE 1PX</span></footer>
    </div>`;

    const neon = `<div class="skin8-page an6-page u10-page u10-neon" data-ts="neon">
      <div class="an6-bg u10-bg u10-neon-bg" aria-hidden="true"></div>
      <div class="u10-neon-scan" aria-hidden="true"></div>
      ${u10Head('NIGHT / NEON', '暗黑霓虹', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-neon-main">
        <section class="u10-neon-term">
          <div class="u10-neon-bar"><span>LOCAL://NIGHT</span><span class="u10-neon-dot">●</span></div>
          <p class="u10-kicker">DARK BASE / ACCENT ONLY ON STATE</p>
          <h1 class="u10-title u10-neon-title">暗黑<br><em>霓虹</em></h1>
          <p class="u10-sub">深色底，霓虹只出现在输入焦点、选中态与状态点。长文本永远回到冷白。</p>
          ${u10Form('EXEC →', '输入网址 / 关键词', 'u10-neon-form')}
          ${clock}
        </section>
        <aside class="u10-neon-log">
          <header class="u10-card-head"><span>PROCESS LOG</span><b>${count}</b></header>
          <div class="u10-neon-rows">${u10SiteList(sites, 'u10-neon-site')}</div>
        </aside>
      </main>
      <footer class="an6-foot u10-foot"><span>NIGHT / NEON · 暗黑霓虹</span><span>GLOW = STATE / NOT DECOR</span></footer>
    </div>`;

    const motion = `<div class="skin8-page an6-page u10-page u10-motion" data-ts="motion">
      <div class="an6-bg u10-bg u10-motion-bg" aria-hidden="true"></div>
      ${u10Head('MOTION / 10', '动效叙事', pillBookmarks, pillSkin, pillSettings)}
      <main class="an6-main u10-main u10-motion-main">
        <section class="u10-motion-hero">
          <div class="u10-motion-index">01 / 03</div>
          <p class="u10-kicker">SCROLL STORY / STATE CHANGE</p>
          <h1 class="u10-title u10-motion-title">动效<br><em>叙事</em></h1>
          <p class="u10-sub">滚动不是装饰。每过一屏，界面解释一次状态：输入、解析、落盘。</p>
          ${u10Form('开始 →', '搜索，或输入网址', 'u10-motion-form')}
          <div class="u10-motion-meter"><i></i></div>
        </section>
        <section class="u10-motion-chapters">
          <article class="u10-motion-step"><b>01</b><span>INPUT</span><h2>把意图写进输入框</h2><p>光标先亮，按钮再亮。180ms 的先后差，让动作有因果。</p></article>
          <article class="u10-motion-step"><b>02</b><span>PARSE</span><h2>让结果按层级展开</h2><p>卡片从下方 12px 浮起，错峰 40ms。不是一起弹，是依次到场。</p></article>
          <article class="u10-motion-step"><b>03</b><span>LOCAL</span><h2>把痕迹留在本机</h2><p>进度条走到 100% 后静止，不循环。完成态要明确结束。</p></article>
          <div class="u10-motion-cta">
            <div class="u10-motion-sites">${u10SiteList(sites, 'u10-motion-site')}</div>
            ${clock}
          </div>
        </section>
      </main>
      <footer class="an6-foot u10-foot"><span>MOTION / 10 · 动效叙事</span><span>180MS / 40MS STAGGER</span></footer>
    </div>`;

    return `${bento}${glass}${ainative}${brutal}${clay}${materialyou}${spatial}${editorial}${neon}${motion}`;
  }
  /* UI10-JS-END */
  window.MB_SKINS.register('ui10', themeStartHtml10);
})();
