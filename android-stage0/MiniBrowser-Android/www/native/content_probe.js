(() => {
  "use strict";
  if (window.__miniBrowserStage0Probe) return;

  // 0.1.12：在内容 WebView 内注入「资源拷贝栏」。桌面版靠主进程往页面里塞投放区，
  // 安卓没有那一层，所以这里用 document-start 脚本自建一个 fixed 悬浮栏：
  //  - 接收拖入的图片 / 视频，postMessage 给原生交给系统下载器保存；
  //  - 列出本页嗅探到的候选，点一下即可保存（触屏没有 HTML5 drag，这条是主路径）；
  //  - 可收起成小圆标、可拖动位置，状态本地持久化。
  // 0.1.14：默认位置从右下角移到左上角，避开安卓手势导航的返回键。
  const BAR_VERSION = 2;
  const MAX_CANDIDATES = 60;
  const STORE_KEY = '__mbCopyBarState';
  const seen = new Set();
  const found = [];
  let pending = [];

  const post = (message) => {
    try { if (window.miniBrowserContent) window.miniBrowserContent.postMessage(JSON.stringify(message)); } catch (_) {}
  };
  const normalize = (value) => {
    if (typeof value !== "string") return "";
    try { return new URL(value, location.href).href; } catch (_) { return ""; }
  };
  const kindOf = (url) => {
    const u = (url || "").toLowerCase();
    if (/\.(m3u8|mpd|m4s|mp4|webm|flv|ts|mov|m4v|3gp)(?:[?#]|$)/.test(u)) return "video";
    if (/\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:[?#]|$)/.test(u)) return "image";
    return "unknown";
  };
  const shortName = (url) => {
    try {
      const s = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'media');
      return s.length > 26 ? s.slice(0, 23) + '…' : s;
    } catch (_) { return 'media'; }
  };

  const inspect = (value) => {
    const url = normalize(value);
    if (!/^https?:\/\//i.test(url) || seen.has(url) || found.length >= MAX_CANDIDATES) return;
    const kind = kindOf(url);
    if (kind === "unknown") return;
    seen.add(url);
    const item = { url: url.slice(0, 4096), kind };
    found.push(item);
    pending.push(item);
  };
  const scanDom = () => {
    try {
      document.querySelectorAll("img,video,source,a[download]").forEach((node) => {
        const attrs = ["src", "currentSrc", "data-src", "data-original", "srcset", "href"];
        for (const a of attrs) {
          const raw = node.getAttribute && node.getAttribute(a);
          if (!raw) continue;
          String(raw).split(",").forEach((part) => inspect(part.trim().split(/\s+/)[0]));
        }
      });
    } catch (_) {}
  };
  const flush = () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    post({ type: "media", items: batch, page: location.href, bar: BAR_VERSION,
           barMounted: !!document.getElementById('__mbCopyBarRoot') });
    renderBar();
  };

  // ---- 悬浮拷贝栏（只在主框架挂载，避免 iframe 里出现多个） ----
  let root = null, chipEl = null, panelEl = null, listEl = null, countEl = null, statusEl = null, dropEl = null;
  // v2 起默认左上角；v1 持久化的是右下角坐标，升级后必须丢弃，否则老用户仍在右下角。
  let barState = { minimized: false, panel: false, x: null, y: null, v: BAR_VERSION };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) || {};
      if (saved.v !== BAR_VERSION) { saved.x = null; saved.y = null; }
      barState = Object.assign(barState, saved);
      barState.v = BAR_VERSION;
    }
  } catch (_) {}
  const persistBar = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(barState)); } catch (_) {} };

  const isTop = () => { try { return window.top === window; } catch (_) { return false; } };
  const el = (tag, css, parent) => {
    const n = document.createElement(tag);
    n.style.cssText = css;
    if (parent) parent.appendChild(n);
    return n;
  };
  const flash = (text) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    try {
      clearTimeout(flash._t);
      flash._t = setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 4200);
    } catch (_) {}
  };
  const saveOne = (item) => {
    if (!item || !/^https?:\/\//i.test(item.url)) return;
    const kind = item.kind === 'video' ? 'video' : 'image';
    post({ type: 'save', url: item.url, kind: kind, name: shortName(item.url), page: location.href });
    flash('已提交：' + shortName(item.url));
  };
  const urlsFromDrag = (dt) => {
    const out = [];
    const add = (u) => {
      const n = normalize(u);
      if (/^https?:\/\//i.test(n) && out.indexOf(n) < 0) out.push(n);
    };
    try {
      (dt.getData('text/uri-list') || '').split(/\r?\n/).forEach((line) => {
        const v = line.trim();
        if (v && v.charAt(0) !== '#') add(v);
      });
    } catch (_) {}
    try { add(dt.getData('text/plain')); } catch (_) {}
    try {
      const html = dt.getData('text/html') || '';
      const re = /<(?:img|video|source)[^>]+(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi;
      let m;
      while ((m = re.exec(html))) add(m[1]);
    } catch (_) {}
    return out;
  };
  const updateChip = () => {
    if (!chipEl) return;
    chipEl.textContent = barState.minimized ? '📎' : ('📎 拷贝 ' + (found.length ? found.length : ''));
    chipEl.style.minWidth = barState.minimized ? '34px' : '92px';
    chipEl.style.borderRadius = barState.minimized ? '50%' : '10px';
  };
  const renderBar = () => {
    if (!countEl || !listEl) return;
    countEl.textContent = String(found.length);
    updateChip(); // 候选数变化要同步到悬浮条，否则用户看到的是空标签
    listEl.textContent = '';
    if (!found.length) {
      const empty = el('div', 'padding:14px 8px!important;color:#94a3b8!important;font-size:12px!important;text-align:center!important;', listEl);
      empty.textContent = '还没发现图片/视频，点「重扫本页」试试';
      return;
    }
    found.slice(-24).reverse().forEach((item) => {
      const row = el('div', 'display:flex!important;align-items:center!important;gap:7px!important;padding:6px 4px!important;border-bottom:1px solid rgba(148,163,184,.16)!important;cursor:pointer!important;');
      const badge = el('span', 'flex:0 0 auto!important;font-size:10px!important;padding:1px 5px!important;border-radius:5px!important;background:rgba(56,189,248,.18)!important;color:#7dd3fc!important;', row);
      badge.textContent = item.kind === 'video' ? '视频' : '图片';
      const name = el('span', 'flex:1 1 auto!important;min-width:0!important;overflow:hidden!important;white-space:nowrap!important;text-overflow:ellipsis!important;color:#e8edf5!important;', row);
      name.textContent = shortName(item.url);
      name.title = item.url;
      const btn = el('button', 'flex:0 0 auto!important;border:0!important;border-radius:6px!important;padding:3px 8px!important;font-size:11px!important;color:#fff!important;background:#0ea5e9!important;cursor:pointer!important;', row);
      btn.textContent = '保存';
      btn.addEventListener('click', (e) => { e.stopPropagation(); saveOne(item); }, false);
      row.addEventListener('click', () => saveOne(item), false);
      listEl.appendChild(row);
    });
  };
  const viewport = () => ({
    w: document.documentElement.clientWidth || window.innerWidth,
    h: document.documentElement.clientHeight || window.innerHeight,
  });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // 位置对根节点与收起圆标共用，但各自按自身尺寸钳制，避免展开后面板被挤出屏幕。
  const place = (node, w, h) => {
    if (!node) return;
    const vp = viewport();
    const x = Math.round(clamp(barState.x == null ? 10 : barState.x, 4, Math.max(4, vp.w - w - 4)));
    const y = Math.round(clamp(barState.y == null ? 12 : barState.y, 4, Math.max(4, vp.h - h - 4)));
    node.style.left = x + 'px';
    node.style.top = y + 'px';
    node.style.right = 'auto';
    node.style.bottom = 'auto';
  };
  // 通用拖动：handle 是把柄，target 是被移动元素；未发生移动时调用 onTap。
  // 边界按把柄自身尺寸算（不是整个面板），所以面板展开时也能拖到任意位置。
  const attachDrag = (handle, target, onTap) => {
    if (!handle || !target) return;
    let sx = null, sy = null, ox = 0, oy = 0, hx = 0, hy = 0, hw = 0, hh = 0;
    let moved = false, active = false;
    handle.style.touchAction = 'none';
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      e.stopPropagation();
      const tr = target.getBoundingClientRect();
      const hr = handle.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY;
      ox = tr.left; oy = tr.top;
      hx = hr.left - tr.left; hy = hr.top - tr.top;
      hw = hr.width; hh = hr.height;
      moved = false; active = true;
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    }, false);
    handle.addEventListener('pointermove', (e) => {
      if (!active) return;
      e.stopPropagation();
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 7) moved = true;
      if (!moved) return;
      const vp = viewport();
      const x = clamp(ox + dx, 4 - hx, Math.max(4 - hx, vp.w - 4 - hw - hx));
      const y = clamp(oy + dy, 4 - hy, Math.max(4 - hy, vp.h - 4 - hh - hy));
      barState.x = Math.round(x); barState.y = Math.round(y);
      target.style.left = x + 'px'; target.style.top = y + 'px';
      target.style.right = 'auto'; target.style.bottom = 'auto';
    }, false);
    const finish = (e) => {
      if (!active) return;
      e.stopPropagation();
      active = false;
      const wasMoved = moved;
      moved = false;
      if (wasMoved) { persistBar(); return; }
      if (onTap) onTap();
    };
    handle.addEventListener('pointerup', finish, false);
    handle.addEventListener('pointercancel', (e) => { active = false; moved = false; e.stopPropagation(); }, false);
  };
  const applyBar = () => {
    if (!root) return;
    root.style.display = barState.minimized ? 'none' : 'flex';
    panelEl.style.display = barState.panel ? 'block' : 'none';
    updateChip();
    place(root, root.offsetWidth || Math.min(340, viewport().w * 0.86), 40);
    renderBar();
  };
  const restoreBar = () => { barState.minimized = false; persistBar(); applyBar(); };

  const mountMini = () => {
    // document-start 阶段 documentElement 可能还没建立，交给定时器重试。
    if (!document.documentElement || !document.getElementById) return;
    if (document.getElementById('__mbCopyBarMini')) return;
    const mini = el('div', 'position:fixed!important;z-index:2147483647!important;left:10px!important;top:12px!important;width:34px!important;height:34px!important;border-radius:50%!important;background:rgba(15,23,42,.88)!important;color:#fff!important;font-size:17px!important;line-height:34px!important;text-align:center!important;box-shadow:0 3px 12px rgba(0,0,0,.35)!important;cursor:pointer!important;');
    mini.id = '__mbCopyBarMini';
    mini.textContent = '📎';
    document.documentElement.appendChild(mini);
    place(mini, 34, 34);
    // 收起后的圆标也能拖动，位置与展开栏共用。
    attachDrag(mini, mini, () => { unmountMini(); restoreBar(); });
  };
  const unmountMini = () => {
    const mini = document.getElementById('__mbCopyBarMini');
    if (mini && mini.parentNode) mini.parentNode.removeChild(mini);
  };

  const mountBar = () => {
    if (!document.documentElement || !document.getElementById) return;
    if (!isTop() || document.getElementById('__mbCopyBarRoot')) return;
    unmountMini();
    // display 刻意不写进 cssText：后面要用 style.display 切换，!important 会盖掉它。
    root = el('div', 'position:fixed!important;z-index:2147483647!important;left:10px!important;top:12px!important;width:min(340px,86vw)!important;flex-direction:column!important;align-items:flex-start!important;gap:7px!important;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif!important;font-size:13px!important;line-height:1.4!important;color:#e8edf5!important;box-sizing:border-box!important;');
    root.id = '__mbCopyBarRoot';

    panelEl = el('div', 'width:100%!important;box-sizing:border-box!important;background:rgba(15,23,42,.94)!important;border:1px solid rgba(148,163,184,.35)!important;border-radius:12px!important;box-shadow:0 6px 24px rgba(0,0,0,.4)!important;overflow:hidden!important;');
    panelEl.id = '__mbCopyBarPanel';
    const head = el('div', 'display:flex!important;align-items:center!important;gap:6px!important;padding:8px 10px!important;border-bottom:1px solid rgba(148,163,184,.2)!important;');
    const title = el('span', 'flex:1 1 auto!important;font-weight:600!important;color:#fff!important;');
    title.textContent = '资源拷贝';
    countEl = el('span', 'font-size:11px!important;padding:1px 7px!important;border-radius:9px!important;background:#f43f5e!important;color:#fff!important;');
    countEl.textContent = '0';
    const rescan = el('button', 'border:0!important;background:rgba(148,163,184,.18)!important;color:#e8edf5!important;border-radius:6px!important;padding:3px 7px!important;font-size:11px!important;cursor:pointer!important;');
    rescan.textContent = '重扫本页';
    rescan.addEventListener('click', (e) => { e.stopPropagation(); scanDom(); flush(); flash('已重新扫描本页'); }, false);
    const hide = el('button', 'border:0!important;background:rgba(148,163,184,.18)!important;color:#e8edf5!important;border-radius:6px!important;padding:3px 7px!important;font-size:11px!important;cursor:pointer!important;');
    hide.textContent = '隐藏';
    hide.addEventListener('click', (e) => {
      e.stopPropagation();
      barState.panel = false;
      barState.minimized = true;
      persistBar();
      applyBar();
      mountMini();
    }, false);
    head.appendChild(title); head.appendChild(countEl); head.appendChild(rescan); head.appendChild(hide);
    panelEl.appendChild(head);
    // 展开面板时按住标题栏也能拖动整个拷贝栏（按钮点击不受影响）。
    attachDrag(head, root, null);

    dropEl = el('div', 'margin:8px 10px 4px!important;padding:11px 8px!important;border:1px dashed rgba(125,211,252,.7)!important;border-radius:9px!important;text-align:center!important;color:#bae6fd!important;font-size:12px!important;background:rgba(14,165,233,.08)!important;');
    dropEl.textContent = '把图片 / 视频拖到这里松手即保存';
    panelEl.appendChild(dropEl);

    listEl = el('div', 'max-height:34vh!important;overflow:auto!important;padding:0 8px 6px!important;');
    panelEl.appendChild(listEl);

    statusEl = el('div', 'min-height:16px!important;padding:0 10px 8px!important;color:#fbbf24!important;font-size:11px!important;');
    panelEl.appendChild(statusEl);

    // 左上角模式：chip 置顶、面板向下展开，面板不会盖住 chip。
    chipEl = el('div', 'align-self:flex-start!important;padding:7px 10px!important;border-radius:10px!important;background:rgba(15,23,42,.9)!important;color:#fff!important;border:1px solid rgba(148,163,184,.4)!important;box-shadow:0 3px 12px rgba(0,0,0,.35)!important;cursor:pointer!important;white-space:nowrap!important;user-select:none!important;');
    chipEl.id = '__mbCopyBarChip';
    root.appendChild(chipEl);
    root.appendChild(panelEl);

    // 拖放接收：外接鼠标可直接拖入；触屏走候选列表点保存。
    const highlight = (on) => { if (dropEl) dropEl.style.background = on ? 'rgba(14,165,233,.3)' : 'rgba(14,165,233,.08)'; };
    panelEl.addEventListener('dragenter', (e) => { e.preventDefault(); highlight(true); }, false);
    panelEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) { try { e.dataTransfer.dropEffect = 'copy'; } catch (_) {} }
      highlight(true);
    }, false);
    panelEl.addEventListener('dragleave', (e) => { if (!panelEl.contains(e.relatedTarget)) highlight(false); }, false);
    panelEl.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); highlight(false);
      const urls = urlsFromDrag(e.dataTransfer);
      urls.forEach((u) => saveOne({ url: u, kind: kindOf(u) === 'video' ? 'video' : 'image' }));
      if (!urls.length) flash('没识别到地址，可点列表里的保存');
    }, false);

    // 点 chip 展开 / 收起；按住 chip 拖动换位置。
    attachDrag(chipEl, root, () => {
      barState.panel = !barState.panel;
      persistBar();
      panelEl.style.display = barState.panel ? 'block' : 'none';
    });

    document.documentElement.appendChild(root);
    applyBar();
    if (barState.minimized) mountMini();
  };

  if (isTop()) {
    mountBar();
    // SPA 路由会替换 body，掉线后自动重挂。
    try {
      setInterval(() => {
        if (barState.minimized) { if (!document.getElementById('__mbCopyBarMini')) mountMini(); }
        else if (!document.getElementById('__mbCopyBarRoot')) mountBar();
      }, 1200);
    } catch (_) {}
    // 用户展开栏时滚动页面，顺带补扫懒加载图片（收起状态不扫描，避免性能开销）。
    try {
      let lastScan = 0;
      window.addEventListener('scroll', () => {
        if (!barState.panel) return;
        const now = Date.now();
        if (now - lastScan < 2500) return;
        lastScan = now;
        scanDom(); flush();
      }, { passive: true });
    } catch (_) {}
  }

  const schedule = () => {
    try { setTimeout(() => { scanDom(); flush(); }, 250); } catch (_) { scanDom(); flush(); }
  };
  window.__miniBrowserStage0Probe = Object.freeze({
    version: 4, barVersion: BAR_VERSION, scan: scanDom, rescan: () => { scanDom(); flush(); },
    note: 'batched media probe + copy bar'
  });
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
  // 兜底：某些 SPA 的 load 很晚，5 秒后无论如何发一次，避免面板一直空。
  try { setTimeout(flush, 5000); } catch (_) {}
})();
