/**
 * 内容视图 preload（document_start 执行，sandbox:true / contextIsolation:true）。
 *
 * 三个职责必须写在同一个文件里：沙箱化 preload 的 require 只暴露 electron 等少量模块，
 * 不支持相对路径 require 自定义文件，所以去广告 + 资源拷贝 + 隐私防护都内联在此。
 *
 * 【去广告】沿用原 adblock/content-preload.cjs 的逻辑：document_start 插 style，
 *          DOMContentLoaded 后按最终 host 刷新规则并监听动态节点。行为完全不变。
 *
 * 【资源拷贝】开关开启后，在页面内挂一个 Shadow DOM 投放区（原生 WebContentsView
 *          永远盖在 UI 之上，跨视图的 HTML5 拖放收不到 drop，所以投放区必须在页面内）。
 *          用户把网页里的图片 / 视频拖进来，解析出「原图 / 原视频」地址，
 *          交给主进程用浏览器会话（Cookie / Referer / UA / 代理一致）下载原文件。
 *
 * 【隐私防护】转发主世界脚本的拦截计数；拦截「含密码框的表单提交到其它域名」。
 *
 * 【登录保存】只在表单真正 submit 时读取「恰好一个密码框 + 一个用户名字段」的值，
 *          经 IPC 交给主进程暂存；明文不进日志、不进 UI，用户确认后才加密落盘。
 *
 * 安全边界：只读取媒体元素属性、拖放数据与登录表单提交瞬间的两个字段；
 *          只接受 http(s) 地址；不改写页面脚本；所有 URL 都经主进程二次校验后才发起下载。
 *
 * 纯函数挂在 module.exports 上供 Node 自检直接 require（页面里由 document +
 * ipcRenderer 判定是否初始化，不依赖 module 是否存在）。
 */
const { ipcRenderer } = require('electron');

// ---------------------------------------------------------------------------
// 一、纯函数：地址 / srcset / 文件名 / 候选排序
// ---------------------------------------------------------------------------

const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|bmp|svg|heic|tiff?)(?:[?#]|$)/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|mkv|avi|flv|ogv)(?:[?#]|$)/i;
const PLAYLIST_EXT_RE = /\.(?:m3u8|mpd)(?:[?#]|$)/i;

/** 懒加载站点常见的「原图」属性，按可信度顺序 */
const ORIGINAL_ATTRS = [
  'data-original',
  'data-original-src',
  'data-hd-src',
  'data-big',
  'data-large',
  'data-full',
  'data-zoom',
  'data-lazy-src',
  'data-src',
  'data-echo',
  'data-url',
];
const SRCSET_ATTRS = ['srcset', 'data-srcset', 'data-original-set', 'data-lazy-srcset'];

/** 常见的图片缩放 / 压缩查询参数：去掉这些参数可尝试取回未缩放的原图 */
const THUMB_QUERY_RE =
  /^(?:x-oss-process|x-image-process|imageMogr2|imageView2|w|h|width|height|fw|fh|size|resize|thumb|thumbnail|q|quality|format)$/i;

function isHttpUrl(u) {
  return typeof u === 'string' && /^https?:\/\//i.test(u);
}

/**
 * 拷贝栏拖动位置钳制：按「栏自身尺寸」而非整个页面算边界，
 * 否则页面很高时 y 会被钳到顶部，实际拖不动（安卓端踩过这个坑）。
 * 返回值是视口左上角的 px，保证整栏至少留 4px 在视口内。
 */
function clampDockPos(x, y, vw, vh, w, h) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const maxX = Math.max(4, num(vw) - num(w) - 4);
  const maxY = Math.max(4, num(vh) - num(h) - 4);
  return {
    x: Math.round(Math.min(Math.max(4, num(x)), maxX)),
    y: Math.round(Math.min(Math.max(4, num(y)), maxY)),
  };
}

/**
 * 相对地址 → 绝对地址。协议白名单只允许 http(s)，blob:/data:/file:/javascript: 一律拒绝
 * （blob 由调用方单独走「流媒体候选」分支，data: 内嵌图不在本工具的下载范围内）。
 */
function absUrl(raw, base) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s, base || 'https://invalid.local/');
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.href;
  } catch {
    return '';
  }
}

/**
 * 解析 srcset。逗号既可能是候选分隔符，也可能出现在 data: URL 内部：
 * 只有「逗号后是空白 / 结尾 / 前一段以 1x、300w 描述符收尾」时才切分。
 */
function parseSrcset(text) {
  const src = String(text || '').trim();
  if (!src) return [];
  const segments = [];
  let buf = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === ',') {
      const trimmed = buf.trim();
      const next = src[i + 1];
      const inDataUrl = /^data:/i.test(trimmed) && !/\s/.test(trimmed);
      const endsWithDescriptor = /\d+(?:\.\d+)?[wx]\s*$/i.test(trimmed);
      if (!inDataUrl && (next === undefined || /\s/.test(next) || endsWithDescriptor)) {
        if (trimmed) segments.push(trimmed);
        buf = '';
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());

  return segments
    .map((seg) => {
      const withDescriptor = seg.match(/^(\S+)\s+(\d+(?:\.\d+)?)\s*([wx])?$/i);
      if (withDescriptor) {
        return {
          url: withDescriptor[1],
          width: Number(withDescriptor[2]),
          unit: (withDescriptor[3] || 'w').toLowerCase(),
        };
      }
      const plain = seg.match(/^(\S+)$/);
      return plain ? { url: plain[1], width: 0, unit: '' } : null;
    })
    .filter(Boolean);
}

/** srcset 里挑「最大」的那张：w 描述符直接比宽度，x 描述符按 DPR 折算 */
function bestSrcset(text, dpr) {
  const list = parseSrcset(text);
  if (!list.length) return '';
  const scale = Number(dpr) > 0 ? Number(dpr) : 1;
  let best = list[0];
  let bestScore = -1;
  for (const item of list) {
    const score = item.unit === 'x' ? item.width * scale : item.width;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best.url || '';
}

/** 从 URL 推一个安全文件名；CDN 常无扩展名，按类型补一个（后续还会用 MIME 校正） */
function filenameFromUrl(raw, kind) {
  let name = '';
  try {
    const u = new URL(String(raw));
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
  } catch {
    name = String(raw).split(/[?#]/)[0].split('/').pop() || '';
  }
  name =
    name
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 120) || 'media';
  if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += kind === 'video' ? '.mp4' : '.jpg';
  return name;
}

/**
 * 由缩略图 URL 生成「尝试原图」候选：只做确定性、可撤回的改写，
 * 无变化时返回空串（避免制造重复候选）。改写结果永远排在直接候选之后，
 * 下载失败会自动回退，所以不会把可用地址搞坏。
 */
function originalFromThumbnail(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return '';
  }
  let changed = false;

  if (u.search) {
    const params = new URLSearchParams(u.search);
    let removed = false;
    for (const key of Array.from(params.keys())) {
      if (THUMB_QUERY_RE.test(key)) {
        params.delete(key);
        removed = true;
      }
    }
    if (removed) {
      u.search = params.toString();
      changed = true;
    }
  }

  const before = u.pathname;
  let path = before;
  // 阿里云 OSS / 七牛样式：photo.jpg@300w_300h_1l.jpg、photo.jpg@!thumb
  const at = path.lastIndexOf('@');
  if (at > path.lastIndexOf('/')) path = path.slice(0, at);
  // 尺寸后缀：name_640x480.jpg / name-640x480.webp / name!thumb.jpg
  path = path.replace(/[_-]\d{2,4}x\d{2,4}(?=\.[a-z0-9]{2,5}$)/i, '');
  path = path.replace(/!(?:thumb|thumbnail|small|medium|tiny)(?=\.[a-z0-9]{2,5}$)/i, '');
  // 路径里的缩放段：/thumb/、/resize/
  path = path.replace(/\/(?:thumb|thumbnail|resize|small)\//gi, '/');
  if (path !== before) {
    u.pathname = path;
    changed = true;
  }

  return changed ? u.href : '';
}

function looksLikeImage(u) {
  return IMAGE_EXT_RE.test(String(u || ''));
}
function looksLikeVideo(u) {
  return VIDEO_EXT_RE.test(String(u || ''));
}
function isPlaylist(u) {
  return PLAYLIST_EXT_RE.test(String(u || ''));
}

/**
 * 候选排序：直接地址按可信度（rank 越小越优先）排前面，
 * 「尝试原图」的改写地址统一排后面，最后交给主进程做失败回退。
 */
function rankCandidates(list, max = 8) {
  const seen = new Set();
  const direct = [];
  const upgraded = [];
  for (const c of [...list].sort((a, b) => (a.rank ?? 50) - (b.rank ?? 50))) {
    const url = c.url;
    if (!url || !isHttpUrl(url) || seen.has(url)) continue;
    const kind = c.kind === 'video' ? 'video' : 'image';
    seen.add(url);
    direct.push({
      url,
      kind,
      label: String(c.label || '媒体'),
      filename: filenameFromUrl(url, kind),
    });
    if (kind === 'image') {
      const up = originalFromThumbnail(url);
      if (up && isHttpUrl(up) && !seen.has(up)) {
        seen.add(up);
        upgraded.push({
          url: up,
          kind: 'image',
          label: String(c.label || '媒体') + '（尝试原图）',
          filename: filenameFromUrl(up, 'image'),
        });
      }
    }
  }
  return direct.concat(upgraded).slice(0, max);
}

// ---------------------------------------------------------------------------
// 二、DOM 侧解析（只在页面里执行）
// ---------------------------------------------------------------------------

/** 从一个被拖动的元素里榨出所有可能的原图 / 原视频地址 */
function inspectElement(node, base, dpr) {
  const el = node && node.nodeType === 1 ? node : null;
  if (!el) return { items: [], stream: false, note: '' };

  const raw = [];
  const push = (value, kind, label, rank) => {
    const url = absUrl(value, base);
    if (url) raw.push({ url, kind, label, rank });
  };
  const matches = (sel) => {
    try {
      return !!el.matches && el.matches(sel);
    } catch {
      return false;
    }
  };
  const child = (sel) => {
    try {
      return el.querySelector ? el.querySelector(sel) : null;
    } catch {
      return null;
    }
  };
  const children = (sel) => {
    try {
      return el.querySelectorAll ? Array.from(el.querySelectorAll(sel)) : [];
    } catch {
      return [];
    }
  };
  const closest = (sel) => {
    try {
      return el.closest ? el.closest(sel) : null;
    } catch {
      return null;
    }
  };

  const img = matches('img') ? el : child('img');
  const video = matches('video') ? el : child('video');
  const scale = Number(dpr) > 0 ? Number(dpr) : 1;
  let blob = false;
  let playlist = false;

  if (video) {
    const sources = [];
    const main = video.getAttribute('src') || '';
    if (main) sources.push(main);
    for (const s of children('source[src]')) {
      const v = s.getAttribute('src');
      if (v) sources.push(v);
    }
    if (!sources.length && video.currentSrc) sources.push(video.currentSrc);
    for (const s of sources) {
      if (/^blob:/i.test(s)) {
        blob = true;
        continue;
      }
      if (isPlaylist(s)) {
        playlist = true;
        continue;
      }
      push(s, 'video', '视频直链', 10);
    }
  }

  if (img) {
    for (const attr of ORIGINAL_ATTRS) {
      const v = img.getAttribute(attr);
      if (v) push(v, 'image', '原图属性 ' + attr, 10);
    }
    for (const attr of SRCSET_ATTRS) {
      const best = bestSrcset(img.getAttribute(attr), scale);
      if (best) push(best, 'image', '最大 srcset', 20);
    }
    const picture = (function () {
      try {
        return el.closest('picture') || (img.closest ? img.closest('picture') : null);
      } catch {
        return null;
      }
    })();
    if (picture) {
      for (const s of picture.querySelectorAll('source[srcset]')) {
        const best = bestSrcset(s.getAttribute('srcset'), scale);
        if (best) push(best, 'image', 'picture 源', 22);
      }
    }
    if (img.currentSrc) push(img.currentSrc, 'image', '当前显示', 40);
    const src = img.getAttribute('src');
    if (src) push(src, 'image', 'img src', 45);
  }

  // 包着图片的链接常常指向未压缩大图；包着视频的链接可能就是直链
  const anchors = [];
  if (matches('a[href]')) anchors.push(el);
  const wrapping = closest('a[href]');
  if (wrapping && !anchors.includes(wrapping)) anchors.push(wrapping);
  for (const a of children('a[href]')) if (!anchors.includes(a)) anchors.push(a);
  for (const a of anchors) {
    const href = a.getAttribute('href');
    const url = absUrl(href, base);
    if (!url) continue;
    if (looksLikeVideo(url)) push(url, 'video', '链接视频', 12);
    else if (
      looksLikeImage(url) ||
      /\/(?:large|original|full|photo|image)\//i.test(url) ||
      a.getAttribute('data-original')
    ) {
      push(url, 'image', '链接大图', 15);
    }
  }

  // 没有 img/video 时再看 CSS 背景图（很多站点用 div 背景放图）
  if (!img && !video) {
    try {
      const bg = window.getComputedStyle(el).backgroundImage || '';
      const m = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(bg);
      if (m) push(m[1], 'image', '背景图', 30);
    } catch {
      /* 忽略 */
    }
  }

  const items = rankCandidates(raw, 8);
  let note = '';
  if (blob && !items.length) note = '该视频由网页动态加载（blob），请在检测到的视频地址中选择。';
  else if (playlist && !items.length)
    note = '检测到流媒体清单（m3u8/mpd），本工具只支持直接文件地址。';
  return { items, stream: blob && !items.length, note };
}

/** 拖入的是链接 / HTML 片段（跨页面拖放）时的解析 */
function inspectTransfer(dt, base, dpr) {
  const raw = [];
  try {
    const html = dt && dt.getData('text/html');
    if (html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      for (const node of doc.querySelectorAll('img[src],video[src],source[src],a[href]')) {
        const info = inspectElement(node, base, dpr);
        for (const it of info.items)
          raw.push({ url: it.url, kind: it.kind, label: '拖入的 ' + it.label, rank: 25 });
      }
    }
  } catch {
    /* 忽略 */
  }

  let sawUriList = false;
  for (const type of ['text/uri-list', 'text/plain']) {
    let txt = '';
    try {
      txt = (dt && dt.getData(type)) || '';
    } catch {
      /* 忽略 */
    }
    if (type === 'text/uri-list' && txt) sawUriList = true;
    for (const line of String(txt).split(/[\r\n]+/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const url = absUrl(s, base);
      if (!url) continue;
      let kind = null;
      if (looksLikeVideo(url)) kind = 'video';
      else if (looksLikeImage(url)) kind = 'image';
      else if (sawUriList) kind = 'image'; // 无扩展名的 CDN 地址，交给服务端 MIME 判定
      if (kind)
        raw.push({
          url,
          kind,
          label: kind === 'video' ? '拖入的视频链接' : '拖入的图片链接',
          rank: 25,
        });
    }
  }
  return { items: rankCandidates(raw, 8), stream: false, note: '' };
}

// ---------------------------------------------------------------------------
// 二·五、图片属性提示（P2）：纯函数 + document_start 注入
// ---------------------------------------------------------------------------

/**
 * P2 图片属性提示决策（纯函数，供自检直接调用）。
 * 保守规则：
 *   - 关闭（enabled=false）或非 http(s) 地址 → 什么都不加
 *   - 站点已显式设过对应属性 → 不覆盖（尊重站点意图，降低兼容风险）
 *   - decoding=async：只要没设就加（只影响解码调度，首屏也安全）
 *   - loading=lazy：只在布局已定、且图在视口下方缓冲外才加；
 *     首屏图绝不加（保护 LCP），布局未就绪时不猜、留待下次扫描重试。
 * @returns {{ decoding: boolean, lazy: boolean }}
 */
function imageHintPlan({ enabled, src, hasLoading, hasDecoding, inViewport, layoutReady } = {}) {
  const none = { decoding: false, lazy: false };
  if (!enabled) return none;
  if (typeof src !== 'string' || !(src.startsWith('http://') || src.startsWith('https://'))) {
    return none;
  }
  return {
    decoding: !hasDecoding,
    lazy: !hasLoading && layoutReady === true && inViewport !== true,
  };
}

function initImageHints() {
  let payload;
  try {
    payload = ipcRenderer.sendSync('image:hints-payload');
  } catch {
    return; // 主进程未注册 handler 时完全不注入
  }
  if (!payload || !payload.enabled) return;

  const MARK_D = 'data-omni-img-decoding';
  const MARK_L = 'data-omni-img-lazy';
  const VIEWPORT_BUFFER_PX = 300; // 视口下方 300px 内也算接近首屏，不加 lazy

  function applyOne(img) {
    try {
      if (!img || img.tagName !== 'IMG') return;
      const src = String(img.currentSrc || img.src || '');
      const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : null;
      const layoutReady = !!rect && (rect.height > 0 || rect.width > 0 || img.complete === true);
      const viewportH = (typeof window !== 'undefined' && window.innerHeight) || 0;
      const inViewport = !!rect && rect.top < viewportH + VIEWPORT_BUFFER_PX;
      const plan = imageHintPlan({
        enabled: true,
        src,
        hasLoading: img.hasAttribute('loading'),
        hasDecoding: img.hasAttribute('decoding'),
        inViewport,
        layoutReady,
      });
      // 两项独立打标：未加的那项下次扫描仍有机会补上（如布局从不稳定到稳定）
      if (plan.decoding && !img.hasAttribute(MARK_D)) {
        img.setAttribute('decoding', 'async');
        img.setAttribute(MARK_D, '1');
      }
      if (plan.lazy && !img.hasAttribute(MARK_L)) {
        img.setAttribute('loading', 'lazy');
        img.setAttribute(MARK_L, '1');
      }
    } catch {
      /* 第三方站点异常 DOM 一律静默跳过，绝不影响页面自身行为 */
    }
  }

  function scan(root) {
    try {
      const imgs = root && root.querySelectorAll ? root.querySelectorAll('img') : [];
      for (const img of imgs) applyOne(img);
    } catch {
      /* 忽略 */
    }
  }

  scan(document);
  try {
    document.addEventListener('DOMContentLoaded', () => scan(document), { once: true });
  } catch {
    /* 忽略 */
  }
  try {
    new MutationObserver((records) => {
      for (const rec of records) {
        if (!rec.addedNodes) continue;
        for (const node of rec.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IMG') applyOne(node);
          else scan(node);
        }
      }
    }).observe(document, { childList: true, subtree: true });
  } catch {
    /* 旧环境不支持 MutationObserver 时，仅靠初始扫描 + DOMContentLoaded 兜底 */
  }
}
// --- END initImageHints ---（自检据此从源码抠出函数体在 vm 里真实跑）

// ---------------------------------------------------------------------------
// 三、去广告（原 adblock/content-preload.cjs 逻辑，行为不变）
// ---------------------------------------------------------------------------

function initAdblock() {
  const STYLE_ID = 'omnibox-adblock-style';

  function fetchPayload() {
    try {
      return ipcRenderer.sendSync('adblock:inject-payload', { url: location.href });
    } catch {
      return { enabled: false, css: '', selectors: [] };
    }
  }

  const payload = fetchPayload();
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

  /** 人机验证 iframe（Turnstile / reCAPTCHA / hCaptcha / 极验）绝不能动 src：
   *  移除 src 会让挑战框加载不出来，验证必然失败。 */
  const VERIFY_IFRAME_RE =
    /^(?:https?:)?\/\/(?:[^/]*\.)?(?:challenges\.cloudflare\.com|cloudflarechallenge\.com|recaptcha\.net|grecaptcha\.net|hcaptcha\.com|geetest\.com)(?:[/:?]|$)/i;
  function isVerificationFrame(el) {
    try {
      var src = el.getAttribute('src') || '';
      return VERIFY_IFRAME_RE.test(src) || (/\/recaptcha\//i.test(src) && /google\.com/i.test(src));
    } catch {
      return false;
    }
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
        // 绝不移除验证 iframe 的 src，否则 Cloudflare 挑战框无法加载。
        if (el.tagName === 'IFRAME' && isVerificationFrame(el)) continue;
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
    try {
      style.dataset.hidden = String(stat.hidden);
      style.dataset.removed = String(stat.removed);
      style.dataset.selectors = String(stat.selectors);
      style.dataset.host = stat.host || '';
    } catch {
      /* 忽略 */
    }
  }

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
}

// ---------------------------------------------------------------------------
// 四、资源拷贝：页面内投放区
// ---------------------------------------------------------------------------

const DOCK_CSS = `
:host{position:fixed;right:18px;bottom:18px;z-index:2147483647;color:#eef3fa;
  font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
*{box-sizing:border-box}
.card{width:322px;border-radius:14px;padding:11px 12px 10px;background:rgba(15,21,30,.94);
  border:1px solid rgba(255,255,255,.16);box-shadow:0 12px 34px rgba(0,0,0,.46);
  backdrop-filter:blur(9px);transition:border-color .15s,box-shadow .15s,transform .15s}
.card.hot{border-color:#4da3ff;box-shadow:0 0 0 3px rgba(77,163,255,.26),0 12px 34px rgba(0,0,0,.46);transform:translateY(-2px)}
.hd{display:flex;align-items:center;gap:7px;margin-bottom:8px}
.dot{width:7px;height:7px;border-radius:50%;background:#2ee6b6;box-shadow:0 0 8px #2ee6b6}
.hd b{font-size:12.5px;font-weight:700;letter-spacing:.02em;flex:1}
.tag{font-size:9.5px;letter-spacing:.08em;color:#2ee6b6;border:1px solid rgba(46,230,182,.4);
  border-radius:999px;padding:1px 6px}
.x{border:0;background:transparent;color:#9aa8b8;cursor:pointer;font-size:16px;line-height:1;padding:0 2px}
.x:hover{color:#fff}
.drop{border:1px dashed rgba(255,255,255,.28);border-radius:10px;padding:10px 8px;text-align:center;
  color:#e8edf5;font-size:12px;font-weight:600;background:rgba(77,163,255,.07);cursor:pointer}
.drop:hover{border-color:#4da3ff;background:rgba(77,163,255,.14)}
.hot .drop{border-color:#4da3ff;background:rgba(77,163,255,.16)}
.drop small{display:block;font-weight:400;font-size:10.5px;color:#9aa8b8;margin-top:2px}
.status{margin-top:7px;font-size:10.5px;color:#9aa8b8;word-break:break-all;min-height:15px}
.status.ok{color:#2ee6b6}.status.warn{color:#ffb454}
.ctx{margin:2px 0 7px;padding:6px 8px;border-left:2px solid #4da3ff;border-radius:4px;
  background:rgba(77,163,255,.08);font-size:10.5px;line-height:1.45;color:#c8d4e2;word-break:break-word}
.ctx b{color:#eef3fa;font-weight:600}
.list{margin-top:6px;display:flex;flex-direction:column;gap:6px;max-height:238px;overflow:auto;padding-right:3px}
.list::-webkit-scrollbar{width:6px}
.list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.22);border-radius:99px}
/* all:unset 挡掉网页 button 样式渗透；两行结构避免文字被单行裁切成一条笔画 */
.cand{all:unset;display:block;box-sizing:border-box;width:100%;cursor:pointer;text-align:left;
  font-family:inherit;line-height:1.4;color:#e8edf5;padding:7px 9px;
  border:1px solid rgba(255,255,255,.16);border-radius:9px;background:rgba(255,255,255,.05)}
.cand:hover{border-color:#4da3ff;background:rgba(77,163,255,.14)}
.cand.best{border-color:rgba(46,230,182,.75);background:rgba(46,230,182,.10)}
.cand .t{display:block;font-size:11.5px;font-weight:600;white-space:normal;word-break:break-word}
.cand .s{display:block;margin-top:2px;font-size:10px;line-height:1.35;color:#9aa8b8;
  white-space:normal;word-break:break-all}
.cand.more{text-align:center;font-size:10.5px;color:#9aa8b8;border-style:dashed;background:transparent}
.cand.note{cursor:default;border-color:rgba(255,196,84,.42);background:rgba(255,196,84,.10)}
.cand.note:hover{border-color:rgba(255,196,84,.42);background:rgba(255,196,84,.10)}
.cand.note .t{font-weight:500;color:#ffce7a}
`;

function initGrabber() {
  const DOCK_ID = 'omnibox-grabber-dock';
  const HIGHLIGHT_ID = 'omnibox-grabber-highlight';
  /** 由我们补上的 draggable：值记录原始属性，关闭时按原样恢复 */
  const VIDEO_DRAG_ATTR = 'data-omnibox-video-drag';
  const ON_ATTR = 'data-omnibox-grabber-on';

  let enabled = false;
  let dock = null;
  let shadow = null;
  let card = null;
  let statusEl = null;
  let listEl = null;
  let dragInfo = null;
  let statusTimer = null;
  let hiddenOnPage = false;
  /** 拷贝栏停靠位置（视口左上角 px），null 表示尚未拖动、用 CSS 默认右下角 */
  let dockPos = null;
  let dockDrag = null;
  let observerInstalled = false;
  const watchedRoots = new WeakSet();
  /** P1 自有 pointer 拾取：不依赖原生 dragstart，自定义播放器也能拖 */
  let pickerEnabled = true;
  let pickerGesture = null;
  let pickerGhost = null;
  let swallowClick = false;
  let swallowClickAt = 0;
  let lastPickerSave = 0;
  /** 子 frame 起手时回传的待消费载荷：原生拖放会 pointercancel，commit 可能永远不到 */
  let framePending = null;
  let framePendingTimer = 0;
  const FRAME_DND_MIME = 'application/x-omnibox-grab';
  const FRAME_DND_TAG = 'mb-frame-grab';
  const FRAME_PENDING_MS = 12000;

  /** 递归遍历 document / 子树 / open shadow root 里匹配选择器的所有元素 */
  function eachMatch(root, selector, cb, seen) {
    if (!root) return;
    seen = seen || new Set();
    if (seen.has(root)) return;
    seen.add(root);
    try {
      if (root.nodeType === 1 && root.matches && root.matches(selector)) cb(root);
      if (!root.querySelectorAll) return;
      for (const el of root.querySelectorAll(selector)) cb(el);
      const hosts = root.shadowRoot ? [root] : [];
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) hosts.push(el);
      for (const h of hosts) eachMatch(h.shadowRoot, selector, cb, seen);
    } catch {
      /* 忽略 */
    }
  }

  const eachVideo = (root, cb) => eachMatch(root, 'video', cb);

  /** 记录原始 draggable 值，关闭时按原样恢复 */
  function markDraggable(el) {
    if (!el || el.nodeType !== 1) return;
    if (el === document.body || el === document.documentElement) return;
    try {
      // 已记录原始值：mount / MutationObserver 会重复扫描，绝不能把标记覆盖成当前值，
      // 否则关闭时会把 draggable「恢复」成 true，永久改变页面行为。
      if (el.hasAttribute(VIDEO_DRAG_ATTR)) return;
      if (el.getAttribute('draggable') === 'true') return; // 页面本来就可拖，无需接管
      const prev = el.getAttribute('draggable');
      el.setAttribute(VIDEO_DRAG_ATTR, prev === null ? '' : prev);
      el.setAttribute('draggable', 'true');
    } catch {
      /* 忽略 */
    }
  }

  function markVideo(v) {
    markDraggable(v);
    // 自定义播放器常用 div 盖住 video：命中覆盖层时，Chromium 会向上找最近的
    // 可拖祖先作为 drag source，所以播放器容器也要补（容器内可直接找到 video）。
    const p = v.parentElement;
    if (p && p !== document.body && p !== document.documentElement) markDraggable(p);
  }

  function restoreDraggable(el) {
    try {
      const prev = el.getAttribute(VIDEO_DRAG_ATTR);
      if (prev === '') el.removeAttribute('draggable');
      else if (prev !== null) el.setAttribute('draggable', prev);
      el.removeAttribute(VIDEO_DRAG_ATTR);
    } catch {
      /* 忽略 */
    }
  }

  /** 给新出现的 open shadow root 也挂监听，保证动态插入的播放器能补 draggable */
  function watchShadowRoots(root) {
    try {
      const hosts = root.nodeType === 1 && root.shadowRoot ? [root] : [];
      if (root.querySelectorAll) {
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) hosts.push(el);
      }
      for (const h of hosts) {
        const sr = h.shadowRoot;
        if (watchedRoots.has(sr)) continue;
        watchedRoots.add(sr);
        try {
          new MutationObserver((records) => {
            if (!enabled || hiddenOnPage) return;
            for (const r of records) for (const n of r.addedNodes) scanVideos(n);
          }).observe(sr, { childList: true, subtree: true });
        } catch {
          /* 忽略 */
        }
      }
    } catch {
      /* 忽略 */
    }
  }

  function scanVideos(root) {
    if (!enabled || hiddenOnPage || !root) return;
    eachVideo(root, markVideo);
    watchShadowRoots(root);
  }

  function enableVideoDrag() {
    try {
      document.documentElement.setAttribute(ON_ATTR, '1');
    } catch {
      /* 忽略 */
    }
    scanVideos(document);
  }

  function disableVideoDrag() {
    eachMatch(document, `[${VIDEO_DRAG_ATTR}]`, restoreDraggable);
    try {
      document.documentElement.removeAttribute(ON_ATTR);
    } catch {
      /* 忽略 */
    }
  }

  /** 命中点可能落在自定义播放器的覆盖层上，逐层向下钻 shadow DOM */
  function deepElementFromPoint(x, y) {
    try {
      let node = document.elementFromPoint(x, y);
      for (let i = 0; i < 6 && node && node.shadowRoot; i++) {
        const inner = node.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === node) break;
        node = inner;
      }
      return node;
    } catch {
      return null;
    }
  }

  /** 容器里取离命中点最近的可见 video，避免向上找到 body 时抓错视频 */
  function nearestVideo(container, x, y) {
    if (!container || !container.querySelectorAll) return null;
    let best = null;
    let bestDist = Infinity;
    for (const v of container.querySelectorAll('video')) {
      try {
        const r = v.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        const d = Math.hypot(dx, dy);
        if (d < bestDist) {
          bestDist = d;
          best = v;
        }
      } catch {
        /* 忽略 */
      }
    }
    return best ? { node: best, dist: bestDist } : null;
  }

  /** dragstart 目标不是媒体元素时（覆盖层 / 播放器外壳），反查真正的 video */
  function findMediaNear(node, x, y) {
    const el = node && node.nodeType === 1 ? node : (node && node.parentElement) || null;
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) {
      try {
        const r = (el || document.body).getBoundingClientRect();
        x = r.left + r.width / 2;
        y = r.top + r.height / 2;
      } catch {
        return null;
      }
    }
    const hit = deepElementFromPoint(x, y) || el;
    const scopes = [];
    let cur = hit && hit.nodeType === 1 ? hit : el;
    for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) scopes.push(cur);
    const root = hit && hit.getRootNode ? hit.getRootNode() : null;
    if (root && root !== document) scopes.push(root);
    scopes.push(document);
    for (const scope of scopes) {
      const found = nearestVideo(scope, x, y);
      if (found && found.dist <= 240) return found.node;
    }
    return null;
  }

  try {
    const state = ipcRenderer.sendSync('grabber:state', { url: location.href });
    enabled = !!(state && state.enabled);
    if (state && typeof state.picker === 'boolean') pickerEnabled = state.picker;
    if (state && state.dockPos && typeof state.dockPos === 'object')
      dockPos = {
        x: Number(state.dockPos.x),
        y: Number(state.dockPos.y),
      };
  } catch {
    enabled = false;
  }

  ipcRenderer.on('grabber:state-changed', (_event, payload) => {
    if (payload && typeof payload.picker === 'boolean') pickerEnabled = payload.picker;
    setEnabled(!!(payload && payload.enabled));
  });

  // 外部浏览器经 minibrowser:// 投回本页：加载完自动弹出候选面板（B 站会自动拉清单）
  ipcRenderer.on('grabber:auto-open', () => {
    void showStreamCandidates();
  });

  /** 播放器控制条 / 进度条 / 按钮区不接管，避免拖动进度时误触发拷贝 */
  function isPlayerControl(x, y, video) {
    const r = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
    if (r && y > r.bottom - Math.min(76, r.height * 0.24)) return true;
    let n = deepElementFromPoint(x, y);
    for (let i = 0; i < 5 && n; i++, n = n.parentElement) {
      const cls = String(n.className || '').toLowerCase();
      if (/control|progress|volume|seek|danmaku|barrage|slider|toolbar/.test(cls)) return true;
      if (n.getAttribute && n.getAttribute('role') === 'slider') return true;
      if (n.tagName === 'BUTTON') return true;
    }
    return false;
  }

  function showGhost() {
    removeGhost();
    try {
      const el = document.createElement('div');
      el.setAttribute('data-omnibox', '1');
      el.style.cssText =
        'position:fixed;z-index:2147483646;pointer-events:none;left:0;top:0;' +
        'transform:translate(-9999px,-9999px);padding:6px 10px;border-radius:999px;' +
        'background:rgba(15,21,30,.92);border:1px solid #4da3ff;color:#eef3fa;' +
        "font:12px/1.4 -apple-system,'Microsoft YaHei',sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.4)";
      el.textContent = '🧲 松手保存此视频';
      (document.body || document.documentElement).appendChild(el);
      pickerGhost = el;
    } catch {
      pickerGhost = null;
    }
  }

  function moveGhost(x, y) {
    if (pickerGhost) pickerGhost.style.transform = `translate(${x + 14}px,${y + 14}px)`;
  }

  function removeGhost() {
    if (pickerGhost) {
      try {
        pickerGhost.remove();
      } catch {
        /* 忽略 */
      }
    }
    pickerGhost = null;
  }

  function pickerDown(e) {
    if (!enabled || e.button !== 0 || e.isPrimary === false) return;
    // 投放区（含 shadow 内的候选按钮）里的点击 / 拖动一律不进入拾取，
    // 否则点「展开其余地址」可能被当成拖视频而误触发保存。
    if (inDock(e)) return;
    // 拾取模式开启时普通拖动即可；关闭时按住 Alt 仍可强制拾取
    if (!pickerEnabled && !e.altKey) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const near = findMediaNear(e.target, e.clientX, e.clientY);
    if (!near) return; // 图片继续走原生拖放，两者不重复
    if (isPlayerControl(e.clientX, e.clientY, near)) return;
    pickerGesture = { x: e.clientX, y: e.clientY, node: near, id: e.pointerId, started: false };
  }

  function pickerMove(e) {
    const g = pickerGesture;
    if (!g || (Number.isFinite(e.pointerId) && e.pointerId !== g.id)) return;
    if (!g.started) {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 10) return;
      g.started = true;
      showGhost();
      setStatus('拾取中 · 松手即拷贝当前视频', '');
    }
    moveGhost(e.clientX, e.clientY);
    try {
      e.preventDefault();
    } catch {
      /* 忽略 */
    }
  }

  function inDock(e) {
    try {
      return !!(e && e.composedPath && e.composedPath().some((n) => n && n.id === DOCK_ID));
    } catch {
      return false;
    }
  }

  function pickerUp(e) {
    const g = pickerGesture;
    pickerGesture = null;
    removeGhost();
    if (!g || !g.started || (e && Number.isFinite(e.pointerId) && e.pointerId !== g.id)) {
      // 手势起于 iframe：主 frame 没有自己的 gesture，但桥已回传 pending。
      // 松手落在主 frame 的任何位置都要消费 —— 尤其是「拖进虚线框里松手」。
      // 旧实现用 inDock 判断把面板内松手当成点击面板排除掉，导致用户拖到投放区
      // 松手时既没有 drop、也没有 commit，pending 静默超时，界面完全没反应。
      // pending 只在拖动超过 10px 后才回传，单纯点面板不会产生 pending，可安全区分。
      const d = takeFramePending();
      if (d) {
        if (Date.now() - lastPickerSave >= 800) {
          lastPickerSave = Date.now();
          if (!dock || !dock.isConnected) {
            hiddenOnPage = false;
            mount();
          }
          consumeFramePayload(d);
        }
      }
      return;
    }
    takeFramePending(); // 主 frame 自身拾取优先，丢弃子 frame 的 pending
    swallowClick = true; // 吞掉拖动末尾的 click，避免顺手暂停播放
    swallowClickAt = Date.now();
    lastPickerSave = swallowClickAt;
    // 投放区可能被用户点 × 隐藏了；拾取不依赖它，重新挂回来给状态反馈
    if (!dock || !dock.isConnected) {
      hiddenOnPage = false;
      mount();
    }
    try {
      document.documentElement.setAttribute('data-omnibox-grabber-drag', '1');
    } catch {
      /* 忽略 */
    }
    setTimeout(() => {
      try {
        document.documentElement.removeAttribute('data-omnibox-grabber-drag');
      } catch {
        /* 忽略 */
      }
    }, 300);
    let info = null;
    try {
      info = inspectElement(g.node, location.href, window.devicePixelRatio || 1);
    } catch {
      info = null;
    }
    if (info && info.items.length) void saveItems(info.items, 'video');
    else void showStreamCandidates(); // blob / MSE：列出真实地址与整片拷贝入口
  }

  function pickerCancel() {
    if (pickerGesture && pickerGesture.started) setStatus('已开启 · 拖图片或视频到这里', '');
    pickerGesture = null;
    removeGhost();
  }

  function setStatus(text, tone) {
    if (!statusEl) return;
    statusEl.textContent = String(text || '');
    statusEl.className = 'status' + (tone ? ' ' + tone : '');
    clearTimeout(statusTimer);
    if (tone === 'ok' || tone === 'warn') {
      statusTimer = setTimeout(() => setStatus('已开启 · 拖图片或视频到这里', ''), 5200);
    }
  }

  /** 把停靠位置应用到 dock：有存档就覆盖 CSS 默认的 right/bottom 为 left/top */
  function applyDockPos() {
    if (!dock || !dockPos) return;
    const w = dock.offsetWidth || 322;
    const h = dock.offsetHeight || 120;
    const p = clampDockPos(dockPos.x, dockPos.y, window.innerWidth, window.innerHeight, w, h);
    dock.style.left = p.x + 'px';
    dock.style.top = p.y + 'px';
    dock.style.right = 'auto';
    dock.style.bottom = 'auto';
  }

  /** 窗口缩放后重新钳制，避免栏被甩到屏外 */
  function reclampDockOnResize() {
    if (!dock || !dockPos || !dock.style.left) return;
    const p = clampDockPos(
      parseFloat(dock.style.left) || 0,
      parseFloat(dock.style.top) || 0,
      window.innerWidth,
      window.innerHeight,
      dock.offsetWidth || 322,
      dock.offsetHeight || 120,
    );
    dock.style.left = p.x + 'px';
    dock.style.top = p.y + 'px';
  }

  /** 标题栏拖动：按住 .hd 移动整张卡片；点 × 不触发（在按钮上直接返回） */
  function attachDockDrag(head) {
    if (!head) return;
    head.style.touchAction = 'none';
    head.style.cursor = 'move';
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      if (e.target.closest && e.target.closest('button')) return; // × 按钮保留点击
      if (!dock) return;
      const r = dock.getBoundingClientRect();
      dockDrag = {
        id: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        ox: r.left,
        oy: r.top,
        moved: false,
      };
      try {
        head.setPointerCapture(e.pointerId);
      } catch {
        /* 忽略 */
      }
    });
    head.addEventListener('pointermove', (e) => {
      if (!dockDrag || (Number.isFinite(e.pointerId) && e.pointerId !== dockDrag.id)) return;
      const dx = e.clientX - dockDrag.sx;
      const dy = e.clientY - dockDrag.sy;
      if (!dockDrag.moved && Math.hypot(dx, dy) < 4) return; // 4px 阈值：轻点不误判为拖动
      dockDrag.moved = true;
      const p = clampDockPos(
        dockDrag.ox + dx,
        dockDrag.oy + dy,
        window.innerWidth,
        window.innerHeight,
        dock.offsetWidth || 322,
        dock.offsetHeight || 120,
      );
      dock.style.left = p.x + 'px';
      dock.style.top = p.y + 'px';
      dock.style.right = 'auto';
      dock.style.bottom = 'auto';
      dockPos = p;
      try {
        e.preventDefault();
      } catch {
        /* 忽略 */
      }
    });
    const endDrag = (e) => {
      if (!dockDrag || (Number.isFinite(e.pointerId) && e.pointerId !== dockDrag.id)) return;
      const moved = dockDrag.moved;
      dockDrag = null;
      try {
        head.releasePointerCapture(e.pointerId);
      } catch {
        /* 忽略 */
      }
      if (moved && dockPos) {
        // 只回写坐标，走主进程配置（不写第三方网页 localStorage）
        try {
          ipcRenderer.send('grabber:set-dock-pos', { x: dockPos.x, y: dockPos.y });
        } catch {
          /* 忽略 */
        }
      }
    };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    // 双击标题栏复位到默认右下角（拖乱了能一键回位）
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest && e.target.closest('button')) return;
      if (!dock) return;
      dock.style.left = '';
      dock.style.top = '';
      dock.style.right = '';
      dock.style.bottom = '';
      dockPos = null;
      try {
        ipcRenderer.send('grabber:set-dock-pos', null);
      } catch {
        /* 忽略 */
      }
    });
  }

  function addHighlightStyle() {
    if (document.getElementById(HIGHLIGHT_ID)) return;
    // document_start 极早期（尤其独立窗口）head 与 documentElement 都还没建好，
    // 此时直接 appendChild 会抛错并中断整个 preload；DOMContentLoaded 时会再调用。
    const parent = document.head || document.documentElement;
    if (!parent) return;
    const style = document.createElement('style');
    style.id = HIGHLIGHT_ID;
    style.textContent =
      'html[data-omnibox-grabber-drag] img,html[data-omnibox-grabber-drag] video{' +
      'outline:2px dashed rgba(77,163,255,.8)!important;outline-offset:2px;cursor:grab!important}' +
      // 站点常把 video / 播放器容器的 -webkit-user-drag 设为 none，只补 draggable 不够
      `html[${ON_ATTR}] [${VIDEO_DRAG_ATTR}]{-webkit-user-drag:element!important}`;
    parent.appendChild(style);
  }

  function mount() {
    if (!enabled || hiddenOnPage) return;
    if (dock && dock.isConnected) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', mount, { once: true });
      return;
    }
    if (dock) {
      try {
        dock.remove();
      } catch {
        /* 忽略 */
      }
    }

    dock = document.createElement('div');
    dock.id = DOCK_ID;
    dock.setAttribute('data-omnibox', '1');
    shadow = dock.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      `<style>${DOCK_CSS}</style>` +
      '<div class="card" data-card>' +
      '<div class="hd"><span class="dot"></span><b>资源拷贝</b><span class="tag">ON</span>' +
      '<button class="x" type="button" data-hide title="在本页隐藏（工具栏可重新开启）">×</button></div>' +
      '<div class="drop" data-drop title="点击列出已嗅探到的视频地址，选「整片拷贝」">拖图片 / 视频到这里' +
      '<small>视频可拖动松手 · 点这里列出已播放的视频地址</small></div>' +
      '<div class="status" data-status></div><div class="list" data-list></div></div>';

    (document.body || document.documentElement).appendChild(dock);
    card = shadow.querySelector('[data-card]');
    statusEl = shadow.querySelector('[data-status]');
    listEl = shadow.querySelector('[data-list]');
    // 标题栏拖动（排除 × 按钮）；先应用已存位置再绑事件，避免首帧跳位
    attachDockDrag(shadow.querySelector('.hd'));
    applyDockPos();
    shadow.querySelector('[data-hide]').addEventListener('click', (e) => {
      e.stopPropagation();
      hiddenOnPage = true;
      disableVideoDrag();
      unmount();
    });
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      card.classList.add('hot');
    });
    card.addEventListener('dragleave', () => card.classList.remove('hot'));
    card.addEventListener('drop', (e) => {
      card.classList.remove('hot');
      void handleDrop(e);
    });
    // 兜底入口：iframe / 动态播放器常常吞掉拖动手势，但网络嗅探已记录 m3u8 / mp4 请求。
    // 点虚线框直接列出候选，用户选「整片拷贝」即可，完全不依赖拖动是否成功。
    const dropZone = shadow.querySelector('[data-drop]');
    if (dropZone) {
      dropZone.addEventListener('click', (e) => {
        e.stopPropagation();
        setStatus('正在查找已播放的视频地址…', '');
        void showStreamCandidates();
      });
    }
    // 让页面内按钮点击不触发拖动
    card.addEventListener('click', (e) => e.stopPropagation());

    addHighlightStyle();
    scanVideos(document); // DOMContentLoaded 后才挂载时，补齐这段时间里出现的 video
    setStatus('已开启 · 拖图片或视频到这里', '');
    requestFrameInject(); // 初始 iframe 可能先于 MutationObserver 就存在
    broadcastFrameState();

    if (!observerInstalled) {
      observerInstalled = true;
      try {
        new MutationObserver((records) => {
          if (enabled && !hiddenOnPage && dock && !dock.isConnected) setTimeout(mount, 0);
          // React / Vue 播放器、懒加载、SPA 换页都会动态插入 video
          if (enabled && !hiddenOnPage) {
            for (const r of records)
              for (const n of r.addedNodes) {
                scanVideos(n);
                // 影视站常在页面加载后才动态插入播放器 iframe，请主进程补注入桥脚本
                if (
                  n &&
                  n.nodeType === 1 &&
                  (n.tagName === 'IFRAME' ||
                    (n.querySelectorAll && n.querySelectorAll('iframe').length))
                )
                  requestFrameInject();
              }
          }
        }).observe(document.documentElement, { childList: true, subtree: true });
      } catch {
        /* 忽略 */
      }
      // 窗口缩放 / 屏幕变化后把停靠位置重新钳回视口（只装一次）
      try {
        window.addEventListener('resize', reclampDockOnResize, { passive: true });
      } catch {
        /* 忽略 */
      }
    }
  }

  function unmount() {
    if (dock) {
      try {
        dock.remove();
      } catch {
        /* 忽略 */
      }
    }
    dock = null;
    shadow = null;
    card = null;
    statusEl = null;
    listEl = null;
    const style = document.getElementById(HIGHLIGHT_ID);
    if (style) {
      try {
        style.remove();
      } catch {
        /* 忽略 */
      }
    }
    try {
      document.documentElement.removeAttribute('data-omnibox-grabber-drag');
    } catch {
      /* 忽略 */
    }
  }

  function setEnabled(next) {
    const wasEnabled = enabled;
    enabled = !!next;
    if (enabled) {
      hiddenOnPage = false;
      const start = () => {
        if (!enabled || hiddenOnPage) return;
        addHighlightStyle();
        enableVideoDrag();
        mount();
      };
      // document_start 时 DOM 可能尚未就绪，等 DOMContentLoaded 再补注入
      if (document.documentElement) start();
      else document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      disableVideoDrag();
      pickerCancel();
      unmount();
      dragInfo = null;
    }
    if (enabled && !wasEnabled) setStatus('已开启 · 拖图片或视频到这里', '');
    broadcastFrameState();
  }

  /** 把拷贝开关广播给直接子 frame（桥脚本自己会继续往深层传） */
  function broadcastFrameState() {
    try {
      for (let i = 0; i < window.frames.length; i += 1) {
        window.frames[i].postMessage({ __mbFrameState: 1, enabled: enabled && !hiddenOnPage }, '*');
      }
    } catch {
      /* 跨域 frame 枚举失败就放弃，postMessage 本身仍可用 */
    }
  }

  /** 页面里新插入 iframe 时，请主进程给这个子 frame 补注入桥脚本（节流） */
  let frameInjectTimer = 0;
  function requestFrameInject() {
    clearTimeout(frameInjectTimer);
    frameInjectTimer = setTimeout(() => {
      try {
        ipcRenderer.send('grabber:inject-frames');
      } catch {
        /* 忽略 */
      }
    }, 80);
  }

  /** 只放行 http(s) 绝对地址，字段收窄；主进程 normalizeGrabItems 还会再校验一次 */
  function normalizeFrameItems(items) {
    if (!Array.isArray(items)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of items.slice(0, 8)) {
      const url = String((raw && raw.url) || '');
      if (!isHttpUrl(url) || seen.has(url)) continue;
      seen.add(url);
      out.push({
        url,
        kind: 'video',
        label: String((raw && raw.label) || 'iframe 视频').slice(0, 40),
        filename: filenameFromUrl(url, 'video'),
      });
    }
    return out;
  }

  /** 读取子 frame 桥写在 dataTransfer 上的载荷（原生 drop 同步可读） */
  function readFrameDropPayload(dt) {
    let raw = '';
    try {
      raw = (dt && dt.getData(FRAME_DND_MIME)) || '';
    } catch {
      return null;
    }
    if (!raw || raw.length > 4096) return null;
    let d = null;
    try {
      d = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!d || d.tag !== FRAME_DND_TAG || d.__mbGrab !== 1) return null;
    if (d.type !== 'items' && d.type !== 'stream') return null;
    return d;
  }

  /**
   * 取走 pending 并清掉超时还原定时器。
   * 消费后若定时器还在，它会在 12 秒后把「已开始拷贝」覆盖回初始文案，看起来像没反应。
   */
  function takeFramePending() {
    const d =
      framePending && Date.now() - framePending.at < FRAME_PENDING_MS ? framePending.payload : null;
    framePending = null;
    clearTimeout(framePendingTimer);
    return d;
  }

  /** 统一消费子 frame 载荷：二次过滤 URL、用 iframe 地址当 Referer */
  function consumeFramePayload(d) {
    if (d.type === 'stream') {
      if (!dock || !dock.isConnected) {
        hiddenOnPage = false;
        mount();
      }
      setStatus('已列出子页面视频地址 · 选「整片拷贝」', '');
      void showStreamCandidates();
      return;
    }
    const items = normalizeFrameItems(d.items);
    if (!items.length) {
      setStatus('子页面没给出可下载的视频直链', 'warn');
      return;
    }
    void saveItems(items, 'video', d.frameUrl);
  }

  /** 接收子 frame 桥脚本的拾取结果；只信任自己的直接子 frame */
  function initFrameBridgeReceiver() {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object' || d.__mbGrab !== 1 || !enabled) return;
      let fromChild = false;
      try {
        for (let i = 0; i < window.frames.length; i += 1) {
          if (window.frames[i] === e.source) {
            fromChild = true;
            break;
          }
        }
      } catch {
        /* 忽略 */
      }
      if (!fromChild) return;
      // 起手阶段：只缓存不保存。原生 dragstart 会立刻 pointercancel，
      // 等松手（commit / 主 frame pointerup）或 drop 再消费。
      if (d.phase === 'pending') {
        framePending = { at: Date.now(), payload: d };
        setStatus('拾取中 · 松手即拷贝子页面视频', '');
        clearTimeout(framePendingTimer);
        framePendingTimer = setTimeout(() => {
          if (framePending && framePending.payload === d) {
            framePending = null;
            // 别静默还原成初始文案：用户需要知道这次拖动没被接住，以及还有一条可用路径
            setStatus('没接到这次拖动的松手事件 · 点虚线框可直接列出视频地址', 'warn');
          }
        }, FRAME_PENDING_MS + 200);
        return;
      }
      if (Date.now() - lastPickerSave < 800) return; // 与主 frame 自身拾取 / drop 去重
      lastPickerSave = Date.now();
      takeFramePending();
      consumeFramePayload(d);
    });
  }

  async function saveItems(items, kind, pageUrl) {
    const res = await ipcRenderer
      .invoke('grabber:save', {
        items,
        kind,
        // iframe 里拾取时用子 frame 的地址当 Referer，否则防盗链会 403
        pageUrl: isHttpUrl(String(pageUrl || '')) ? String(pageUrl) : location.href,
        pageTitle: document.title || '',
      })
      .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
    if (res && res.ok) {
      setStatus('已开始拷贝：' + res.filename, 'ok');
      if (listEl) listEl.innerHTML = '';
    } else {
      setStatus('拷贝失败：' + ((res && res.error) || '未知原因'), 'warn');
    }
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h) return `${h}时${m}分`;
    if (m) return `${m}分${s}秒`;
    return `${s}秒`;
  }
  function fmtBandwidth(bps) {
    bps = Number(bps) || 0;
    if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' Mbps';
    if (bps >= 1e3) return (bps / 1e3).toFixed(0) + ' Kbps';
    return bps + ' bps';
  }

  /** HTML 转义（B 站返回的剧名/提示可能带尖括号，直接拼 innerHTML 会破版） */
  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function showStreamCandidates() {
    if (!listEl) {
      hiddenOnPage = false;
      mount();
    } // 投放区被隐藏时重新挂回，否则候选无处可点
    const res = await ipcRenderer
      .invoke('grabber:stream-candidates')
      .catch(() => ({ items: [], groups: [] }));
    const list = Array.isArray(res && res.items) ? res.items : [];
    const groups = Array.isArray(res && res.groups) ? res.groups : [];
    if (!listEl) return;
    listEl.innerHTML = '';

    // B 站视频页：额外提供「完整视频（playurl 清单）」入口。
    // 与「边播边嗅探分片」不同，清单接口直接给每个画质的完整文件地址，长视频 / 8K 也能拿整片。
    const biliPage =
      location.hostname.includes('bilibili.com') &&
      /\/(?:video|bangumi\/play|cheese\/play)\//.test(location.pathname);
    if (biliPage) {
      const biliEntry = document.createElement('button');
      biliEntry.type = 'button';
      biliEntry.className = 'cand best';
      biliEntry.innerHTML =
        `<span class="t">⏳ 正在从 B 站清单接口获取完整视频…</span>` +
        `<span class="s">playurl · 可选画质 · 视频+音轨</span>`;
      listEl.appendChild(biliEntry);
      void (async () => {
        const m = await ipcRenderer
          .invoke('grabber:bilibili-manifest')
          .catch(() => ({ ok: false }));
        const okDash = !!(m && m.ok && m.type === 'dash' && m.video && m.video.length);
        const okDirect = !!(m && m.ok && (m.type === 'mp4' || m.type === 'flv'));
        if (okDash || okDirect) {
          biliEntry.remove();
          const wrap = document.createElement('div');
          wrap.className = 'bili-wrap';
          const dur =
            m.clipDuration || m.duration ? ` · ${fmtDur(m.clipDuration || m.duration)}` : '';
          const epTag = m.episode ? ` · 第${m.episode.title}集` : '';
          const save = (payload) => {
            void ipcRenderer
              .invoke('grabber:bilibili-save', {
                ...payload,
                pageTitle: document.title || '',
              })
              .then((r) => {
                if (r && r.ok) setStatus('已开始下载 B 站完整视频：' + r.filename, 'ok');
                else setStatus('下载失败：' + ((r && r.error) || '未知'), 'warn');
              });
          };

          // 页面停在「预告」上时，给出同名的正片入口（季内两条 title 相同，实测凡人修仙传第199集即是）
          if (m.mainAlt && m.mainAlt.epId) {
            const alt = document.createElement('button');
            alt.type = 'button';
            alt.className = 'cand best';
            alt.innerHTML =
              `<span class="t">★ B站正片 · 第${escHtml(m.mainAlt.title)}集` +
              `${m.mainAlt.badge ? '（' + escHtml(m.mainAlt.badge) + '）' : ''}</span>` +
              `<span class="s">当前页面是预告，这里是同名的完整正片 · ${fmtDur(m.mainAlt.duration)}</span>`;
            alt.addEventListener('click', (e) => {
              e.stopPropagation();
              save({ epId: m.mainAlt.epId, withAudio: true });
            });
            wrap.appendChild(alt);
          }

          if (okDash) {
            m.video.slice(0, 4).forEach((v, i) => {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = i === 0 ? 'cand best' : 'cand';
              const sub = `${v.width ? v.width + '×' + v.height + ' · ' : ''}${fmtBandwidth(v.bandwidth)} · 视频+音轨${dur}`;
              btn.innerHTML =
                `<span class="t">${i === 0 ? '★ B站完整视频 · ' : 'B站完整视频 · '}${escHtml(v.desc || v.id)}${epTag}</span>` +
                `<span class="s">${sub}</span>`;
              btn.addEventListener('click', (e) => {
                e.stopPropagation();
                save({ qn: v.id, withAudio: true });
              });
              wrap.appendChild(btn);
            });
          } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'cand best';
            btn.innerHTML =
              `<span class="t">★ B站完整视频（直链）${epTag}</span>` +
              `<span class="s">${dur}${m.preview ? ' · 仅试看片段' : ''}</span>`;
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              save({ withAudio: true });
            });
            wrap.appendChild(btn);
          }

          if (m.notice) {
            const note = document.createElement('div');
            note.className = 'cand note';
            const t = document.createElement('span');
            t.className = 't';
            t.textContent = '⚠ ' + m.notice;
            note.appendChild(t);
            wrap.appendChild(note);
          }
          listEl.insertBefore(wrap, listEl.firstChild);
        } else {
          biliEntry.className = 'cand';
          biliEntry.innerHTML =
            `<span class="t">B 站清单不可用</span>` +
            `<span class="s">${(m && (m.error || m.reason)) || '已回退到下方嗅探分片'} · 分片组同样可存整片</span>`;
        }
      })();
    }

    const streamSave = async (extra) => {
      const base = { pageUrl: location.href, pageTitle: document.title || '' };
      const payload = { ...base, ...extra };
      // 候选面板可能已经开了几分钟：点击的这一刻重新读取主进程最近观察到的地址。
      // 重新聚合后分组顺序可能变化，按 key 修正 id，避免点到另一条轨道。
      const fresh = await ipcRenderer.invoke('grabber:stream-candidates').catch(() => null);
      if (fresh && Array.isArray(fresh.groups)) {
        const byKey = (key) => key && fresh.groups.find((g) => g.key === key);
        const g = byKey(extra.groupKey);
        const a = byKey(extra.audioGroupKey);
        if (extra.groupId && g) payload.groupId = g.id;
        if (extra.audioGroupId && a) payload.audioGroupId = a.id;
      }
      if (fresh && Array.isArray(fresh.items) && extra.url) {
        const item = fresh.items.find((c) => c.url === extra.url);
        if (item && item.observedTs) payload.observedTs = item.observedTs;
      }
      const r = await ipcRenderer
        .invoke('grabber:stream-save', payload)
        .catch((err) => ({ ok: false, error: String((err && err.message) || err) }));
      if (r && r.ok) {
        setStatus('已开始整片拷贝：' + r.filename, 'ok');
        if (listEl) listEl.innerHTML = '';
      } else {
        setStatus('拷贝失败：' + ((r && r.error) || '未知原因'), 'warn');
      }
    };

    // 统一成「标题 + 说明」两行：标题说清是什么，说明给出片数 / 格式 / 域名 / 轨道编号。
    // 不再把整条 URL 截 42 字符当标签——B 站 / 抖音 URL 前半段相同，那样十几行看着一模一样。
    const options = [];
    // 分片组（B 站 DASH / 抖音 MSE）优先；第二组自动作为音频轨参与 ffmpeg 合并
    for (const g of groups.slice(0, 4)) {
      const audio = groups.find((x) => x.id !== g.id && x.count >= 2);
      const first = options.length === 0;
      options.push({
        best: first,
        title:
          (first ? '★ 完整视频（推荐）' : `整片 · 分片组 ${options.length + 1}`) +
          (g.track ? ' · 轨 ' + g.track : ''),
        sub:
          `${g.label || '分片'} · ${g.count} 片 · ${g.format || '分片'} · ${g.host || '本站'}` +
          (g.stale ? ' · 地址较旧' : '') +
          (g.cached
            ? ` · 已缓存 ${g.cached}/${g.cacheTotal || g.count} 片${g.cacheComplete ? '（签名过期也能保存）' : ''}`
            : '') +
          (first && audio ? ' · 自动合并音轨' : ''),
        tip: g.sample,
        onClick: () =>
          streamSave({
            groupId: g.id,
            groupKey: g.key,
            audioGroupId: audio ? audio.id : undefined,
            audioGroupKey: audio ? audio.key : undefined,
          }),
      });
    }
    for (const c of list.slice(0, 8)) {
      const star = c.recommended ? '★ 完整视频（推荐）· ' : '';
      options.push(
        c.playlist
          ? {
              best: !!c.recommended,
              title: star + (c.format || '清单') + (c.track ? ' · 轨 ' + c.track : '') + ' → 合并',
              sub: `${c.label || '清单'} · ${c.host || '本站'} · 自动合并全部分片`,
              tip: c.url,
              onClick: () =>
                streamSave({ url: c.url, observedTs: c.observedTs || 0, host: c.host }),
            }
          : {
              best: !!c.recommended,
              title: star + (c.format || '视频文件') + ' · 直链',
              sub: `${c.label || '视频'} · ${c.host || '本站'} · 单个完整文件`,
              tip: c.url,
              onClick: () =>
                saveItems(
                  [{ url: c.url, kind: 'video', label: '检测到的视频直链', filename: c.filename }],
                  'video',
                ),
            },
      );
    }

    const skipped = Number(res && res.skippedGroups) || 0;
    if (!options.length) {
      const why = skipped
        ? `检测到 ${skipped} 组地址，但里面只有图片 / 清单 / 字幕，不是可拼接的视频分片。` +
          '请先让视频真正播放并缓冲几秒，再点上方虚线框重试'
        : '未检测到视频地址：先让视频播放几秒，再点上方虚线框重试';
      setStatus(why, 'warn');
      return;
    }
    const observed = Number(res && res.observed) || options.length;
    // 分片地址带时效签名：播放过几分钟后再点虚线框，拿到的往往已是一串 403 / 404。
    // 这里把「地址多旧」直说出来，避免用户对着 0 B 反复重试。
    const freshness = res && res.freshness;
    const staleHint =
      freshness && freshness.stale
        ? ` · ⚠ 视频地址是 ${freshness.label}获取的；点击时会自动用最新地址重放，若仍失败请重新播放几秒后立刻重试`
        : '';
    const cacheInfo = res && res.cache;
    const cachedCount = groups.reduce((m, g) => m + (Number(g.cached) || 0), 0);
    const cacheHint = cachedCount
      ? ` · 本机已缓存 ${cachedCount} 片（共 ${Number(cacheInfo && cacheInfo.entries) || cachedCount} 条），签名过期也能直接保存`
      : ' · 播放时会自动缓存分片字节，之后即使地址过期也能续传';
    setStatus(
      `检测到 ${observed} 个来源 · 已归并为 ${options.length} 项` +
        (skipped ? ` · 已忽略 ${skipped} 个非视频分组` : '') +
        staleHint +
        cacheHint +
        ' · 点 ★ 推荐项即可保存完整视频：',
      '',
    );

    // 先告诉用户「这一组地址属于哪个视频」——页面标题是最可靠的辨识线索
    const ctx = document.createElement('div');
    ctx.className = 'ctx';
    ctx.textContent = '当前页面：' + (document.title || location.hostname || '未命名');
    listEl.appendChild(ctx);

    const add = (o) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cand' + (o.best ? ' best' : '');
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = o.title;
      const s = document.createElement('span');
      s.className = 's';
      s.textContent = o.sub;
      btn.append(t, s);
      btn.title = o.tip || o.title;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        void o.onClick();
      });
      return btn;
    };

    // 一键刷新：用户重新播放几秒后不必重新拖动，点这里重读最近观察到的地址。
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'cand';
    const refreshTitle = document.createElement('span');
    refreshTitle.className = 't';
    refreshTitle.textContent = '↻ 刷新候选（重新读取最新地址）';
    const refreshSub = document.createElement('span');
    refreshSub.className = 's';
    refreshSub.textContent = '刚重新播放过视频？点这里后再选，无需重新拖动';
    refreshBtn.append(refreshTitle, refreshSub);
    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void showStreamCandidates();
    });
    listEl.appendChild(refreshBtn);

    // 默认只铺开 4 项，其余折叠，避免十几行重复选项把列表塞满
    const VISIBLE = 4;
    for (const o of options.slice(0, VISIBLE)) listEl.appendChild(add(o));

    const firstUrl = (list[0] && list[0].url) || (groups[0] && groups[0].sample) || '';
    if (firstUrl) {
      listEl.appendChild(
        add({
          title: '📋 复制真实地址（给 yt-dlp / ffmpeg）',
          sub: firstUrl.slice(0, 76) + (firstUrl.length > 76 ? '…' : ''),
          tip: firstUrl,
          onClick: async () => {
            const r = await ipcRenderer
              .invoke('grabber:copy-url', { url: firstUrl })
              .catch(() => null);
            setStatus(r && r.ok ? '地址已复制到剪贴板' : '复制失败', r && r.ok ? 'ok' : 'warn');
          },
        }),
      );
    }

    const rest = options.slice(VISIBLE);
    if (rest.length) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'cand more';
      more.textContent = `▾ 展开其余 ${rest.length} 个地址（不同轨道 / 清晰度）`;
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        for (const o of rest) listEl.insertBefore(add(o), more);
        more.remove();
      });
      listEl.appendChild(more);
    }
  }

  async function handleDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - lastPickerSave < 800) {
      takeFramePending();
      return;
    } // 拾取已处理，避免重复保存
    try {
      document.documentElement.removeAttribute('data-omnibox-grabber-drag');
    } catch {
      /* 忽略 */
    }

    // 1) 子 frame 桥写在 dataTransfer 上的载荷：跨 frame 原生拖放最可靠的同步通道
    const fromFrame = readFrameDropPayload(e.dataTransfer);
    if (fromFrame) {
      lastPickerSave = Date.now();
      takeFramePending();
      consumeFramePayload(fromFrame);
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    let info = dragInfo;
    dragInfo = null;
    if (!info || (!info.items.length && !info.stream)) {
      info = inspectTransfer(e.dataTransfer, location.href, dpr);
    }
    if (info.stream) {
      takeFramePending();
      await showStreamCandidates();
      return;
    }
    if (!info.items || !info.items.length) {
      // 2) 自定义 MIME 被站点 / 浏览器剥掉时，用起手阶段回传的 pending 兜底
      const d = takeFramePending();
      if (d) {
        lastPickerSave = Date.now();
        consumeFramePayload(d);
        return;
      }
      // 拖动手势被 iframe / 自定义播放器吞掉时，别只留一句报错：把嗅探到的
      // 整片入口直接铺出来，用户点一下就能继续（不依赖桥接是否回传）。
      setStatus(info.note || '拖动没拿到直链 · 正在列出已嗅探到的视频地址', 'warn');
      await showStreamCandidates();
      return;
    }
    takeFramePending();
    await saveItems(info.items, info.items[0].kind);
  }

  // P1 自有拾取：捕获阶段接管视频拖动，不依赖浏览器原生 dragstart
  document.addEventListener('pointerdown', pickerDown, true);
  document.addEventListener('pointermove', pickerMove, true);
  document.addEventListener('pointerup', pickerUp, true);
  document.addEventListener('pointercancel', pickerCancel, true);
  document.addEventListener(
    'click',
    (e) => {
      if (!swallowClick) return;
      swallowClick = false;
      // 只吞「紧接拖动」的那一次 click；隔了一会儿的点击是用户主动操作，不能拦
      if (Date.now() - swallowClickAt > 350) return;
      try {
        e.preventDefault();
        e.stopPropagation();
      } catch {
        /* 忽略 */
      }
    },
    true,
  );

  document.addEventListener(
    'dragstart',
    (e) => {
      if (!enabled) return;
      // 自有拾取已接管：取消原生拖放，避免同一次手势触发两次保存
      if ((pickerGesture && pickerGesture.started) || Date.now() - lastPickerSave < 800) {
        try {
          e.preventDefault();
        } catch {
          /* 忽略 */
        }
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const href = location.href;
      let info = null;
      try {
        info = inspectElement(e.target, href, dpr);
      } catch {
        info = null;
      }
      // 覆盖层 / 播放器外壳：e.target 里没有 video，按坐标反查最近的媒体再解析
      if (!info || (!info.items.length && !info.stream)) {
        const near = findMediaNear(e.target, e.clientX, e.clientY);
        if (near) {
          try {
            info = inspectElement(near, href, dpr);
          } catch {
            info = null;
          }
        }
      }
      dragInfo = info || null;
      try {
        document.documentElement.setAttribute('data-omnibox-grabber-drag', '1');
      } catch {
        /* 忽略 */
      }
    },
    true,
  );

  document.addEventListener(
    'dragend',
    () => {
      setTimeout(() => {
        dragInfo = null;
      }, 300);
      try {
        document.documentElement.removeAttribute('data-omnibox-grabber-drag');
      } catch {
        /* 忽略 */
      }
    },
    true,
  );
  document.addEventListener(
    'drop',
    () => {
      try {
        document.documentElement.removeAttribute('data-omnibox-grabber-drag');
      } catch {
        /* 忽略 */
      }
    },
    true,
  );

  initFrameBridgeReceiver();
  if (enabled) {
    setEnabled(true);
    broadcastFrameState();
    requestFrameInject();
  }
}

// ---------------------------------------------------------------------------
// 五、隐私防护：主世界事件转发 + 跨站密码表单拦截
// ---------------------------------------------------------------------------

/** 可注册域名近似（与主进程 policy.mjs 的口径一致），用于判断「是不是同一个站」 */
function privacyDomain(host) {
  const h = String(host || '').toLowerCase();
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join('.');
  const multi = {
    'com.cn': 1,
    'net.cn': 1,
    'org.cn': 1,
    'gov.cn': 1,
    'edu.cn': 1,
    'co.uk': 1,
    'com.hk': 1,
    'co.jp': 1,
    'co.kr': 1,
    'com.au': 1,
  };
  return multi[last2] ? parts.slice(-3).join('.') : last2;
}

/** sendSync 同步取开关，避免首帧先放行、后才拦截 */
function privacyPayload() {
  const fallback = { enabled: false, blockCrossSitePasswordForms: false };
  try {
    const p = ipcRenderer.sendSync('privacy:inject-payload');
    return p && typeof p === 'object' ? p : fallback;
  } catch {
    return fallback;
  }
}

/** 页面内警示条：隔离世界可以写 DOM，但绝不读取任何输入框的值 */
function showPrivacyWarn(host) {
  try {
    const id = '__mb_privacy_warn__';
    if (document.getElementById(id)) return;
    const el = document.createElement('div');
    el.id = id;
    el.textContent =
      'Mini Browser 已阻止把密码提交到其它网站（' +
      String(host) +
      '）。如确需继续，可在「隐私防护」面板关闭「阻止密码跨站提交」。';
    el.setAttribute(
      'style',
      [
        'position:fixed',
        'z-index:2147483647',
        'left:50%',
        'top:12px',
        'transform:translateX(-50%)',
        'max-width:min(720px,92vw)',
        'padding:10px 14px',
        'border-radius:9px',
        'background:#7a1c1c',
        'color:#fff',
        'font:13px/1.5 system-ui,sans-serif',
        'box-shadow:0 8px 28px rgba(0,0,0,.35)',
        'text-align:center',
      ].join(';'),
    );
    (document.body || document.documentElement).appendChild(el);
    setTimeout(() => {
      try {
        el.remove();
      } catch {
        /* 忽略 */
      }
    }, 9000);
  } catch {
    /* 提示失败也不能影响拦截结果 */
  }
}

function initPrivacy() {
  if (!ipcRenderer || typeof window === 'undefined') return;

  // 1) 主世界 CDP 脚本用 postMessage 上报拦截类别（结构化克隆，跨隔离世界可读）
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.__mbPrivacy !== 1) return;
    const type = String(d.kind || '');
    if (type) ipcRenderer.send('privacy:event', { type });
  });

  // 2) 含密码框的表单不得提交到其它可注册域名（防钓鱼 / 防凭证外送）
  const cfg = privacyPayload();
  if (!cfg.enabled || !cfg.blockCrossSitePasswordForms) return;
  document.addEventListener(
    'submit',
    (e) => {
      try {
        const form = e.target;
        if (!form || form.tagName !== 'FORM') return;
        if (!form.querySelector('input[type="password"]')) return;
        let toHost = '';
        try {
          toHost = new URL(form.getAttribute('action') || location.href, location.href).hostname;
        } catch {
          return;
        }
        const from = privacyDomain(location.hostname);
        const to = privacyDomain(toHost);
        if (!to || from === to) return;
        e.preventDefault();
        e.stopPropagation();
        ipcRenderer.send('privacy:event', { type: 'cross-site-form' });
        showPrivacyWarn(toHost);
      } catch {
        /* 判定异常时按原行为放行，不能误伤正常提交 */
      }
    },
    true,
  );
}

// ---------------------------------------------------------------------------
// 五·P1：登录框提示（绝不读取输入）与划词离线翻译
// ---------------------------------------------------------------------------

/**
 * 只上报「这个页面有没有密码框」，用来在地址栏点亮钥匙角标。
 * 不读取 input.value、不监听输入、不拦截提交——凭据绝不能被内容脚本碰。
 */
function initVaultHint() {
  if (!ipcRenderer || typeof document === 'undefined') return;
  let reported = null;
  const scan = () => {
    try {
      const present = !!document.querySelector('input[type="password"]');
      if (present !== reported) {
        reported = present;
        ipcRenderer.send('vault:login-detected', { present, host: location.hostname });
      }
    } catch {
      /* 判定失败按无提示处理，不影响页面 */
    }
  };
  const start = () => {
    scan();
    try {
      new MutationObserver(scan).observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    } catch {
      /* 旧页面不支持 MutationObserver 时至少完成首次扫描 */
    }
  };
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

/**
 * 登录保存：仅在表单提交瞬间采集一个用户名 + 一个密码，交给主进程暂存。
 * 三重收敛：单密码框（避开改密页）、同站提交（避开钓鱼外送）、2 秒内同值去重。
 * 不监听输入、不读取其它字段、不碰 Cookie / 令牌，密码只经 IPC 交给主进程。
 */
function initVaultCapture() {
  if (!ipcRenderer || typeof document === 'undefined') return;
  let last = { at: 0, sig: '' };
  document.addEventListener(
    'submit',
    (e) => {
      try {
        const form = e.target;
        if (!form || form.tagName !== 'FORM') return;
        const pws = Array.from(form.querySelectorAll('input[type="password"]'));
        if (pws.length !== 1) return; // 改密/注册确认页可能有两个以上密码框，一律不采
        const pw = pws[0];
        const visible = (el) => {
          try {
            const r = el.getBoundingClientRect();
            return !!el.offsetParent && r.width > 0 && r.height > 0;
          } catch {
            return false;
          }
        };
        const users = Array.from(form.querySelectorAll('input')).filter(
          (el) =>
            el !== pw &&
            /^(text|email|tel|username)$/i.test(el.type || 'text') &&
            /user|name|mail|phone|account|login|id|email/i.test(
              (el.name || '') + (el.id || '') + (el.autocomplete || '')
            ),
        );
        const user = users.find(visible) || users[0];
        const username = String((user && user.value) || '').trim();
        const password = String(pw.value || '');
        if (!username || !password) return;
        // 跨站提交不采集，和隐私防护的跨站密码表单拦截保持同一边界
        let toHost = '';
        try {
          toHost = new URL(form.getAttribute('action') || location.href, location.href).hostname;
        } catch {
          return;
        }
        const from = privacyDomain(location.hostname);
        const to = privacyDomain(toHost);
        if (!from || (to && from !== to)) return;
        const sig = username + '\u0000' + password;
        const at = Date.now();
        if (sig === last.sig && at - last.at < 2000) return;
        last = { at, sig };
        ipcRenderer.send('vault:capture', { username, password, host: location.hostname });
      } catch {
        /* 判定异常时静默跳过，绝不影响页面正常提交 */
      }
    },
    true,
  );
}

/** 划词翻译浮层：选中文字 → 本地词典查询（translate:lookup），零网络请求。 */
function initTranslateSelection() {
  if (!ipcRenderer || typeof document === 'undefined') return;
  let card = null;
  let seq = 0;
  let timer = 0;

  const ensureCard = () => {
    if (card && card.isConnected) return card;
    card = document.createElement('div');
    card.setAttribute('data-mb-no-translate', '');
    card.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'max-width:300px',
      'display:none',
      'padding:10px 12px',
      'border-radius:10px',
      'border:1px solid rgba(128,128,128,.35)',
      'background:#fff',
      'color:#1b1b1f',
      'box-shadow:0 10px 32px rgba(0,0,0,.22)',
      "font:13px/1.55 system-ui,-apple-system,'Segoe UI',sans-serif",
      'pointer-events:auto',
      'user-select:text',
    ].join(';');
    (document.body || document.documentElement).appendChild(card);
    card.addEventListener('mousedown', (e) => e.stopPropagation());
    return card;
  };
  const hide = () => {
    if (card) card.style.display = 'none';
  };

  const show = async (text, rect) => {
    if (window.__mbScholarSelectionHandled) {
      hide();
      return;
    }
    const mine = ++seq;
    const res = await ipcRenderer.invoke('translate:lookup', { text }).catch(() => null);
    if (mine !== seq || !res || !res.results || !res.results.length) {
      hide();
      return;
    }
    const el = ensureCard();
    while (el.firstChild) el.removeChild(el.firstChild);
    const head = document.createElement('div');
    head.textContent = String(res.query || text).slice(0, 80);
    head.style.cssText = 'font-weight:700;margin-bottom:5px;word-break:break-all';
    el.appendChild(head);
    for (const r of res.results.slice(0, 5)) {
      const line = document.createElement('div');
      line.textContent = r.word + ' · ' + r.meaning;
      line.style.cssText = 'padding:2px 0;border-top:1px solid rgba(128,128,128,.16)';
      el.appendChild(line);
    }
    const foot = document.createElement('div');
    foot.textContent = '本地词典 · 未联网';
    foot.style.cssText = 'margin-top:6px;font-size:11px;opacity:.6';
    el.appendChild(foot);
    const x = Math.max(8, Math.min(rect.left || 20, (window.innerWidth || 1200) - 310));
    const below = (rect.bottom || 40) + 10;
    const y =
      below + 150 > (window.innerHeight || 800) ? Math.max(8, (rect.top || 20) - 150) : below;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.display = 'block';
  };

  document.addEventListener('mouseup', (e) => {
    if (card && card.contains(e.target)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      let sel = null;
      try {
        sel = window.getSelection ? window.getSelection() : document.getSelection();
      } catch {
        return;
      }
      const text = String(sel ? sel.toString() : '').trim();
      if (!text || text.length > 80 || !/[A-Za-z\u4e00-\u9fff]/.test(text)) {
        hide();
        return;
      }
      let rect = { left: 20, top: 20, bottom: 40 };
      try {
        if (sel.rangeCount) rect = sel.getRangeAt(0).getBoundingClientRect();
      } catch {
        /* 用默认位置 */
      }
      void show(text, rect);
    }, 140);
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hide();
    },
    true,
  );
  document.addEventListener('scroll', hide, { passive: true });
  window.addEventListener('resize', hide, { passive: true });
}

/** S1-2 学术划词：选区整段不外发，只把识别出的标识符交给主进程。 */
const SCHOLAR_SELECTION_LIMIT = 200;

/** 纯函数：从限长文本里提取 DOI / arXiv / PMID，取不到就返回 null（不硬造）。 */
function extractScholarIdentifier(raw) {
  const text = String(raw || '').slice(0, SCHOLAR_SELECTION_LIMIT);
  const doi = /(?:doi:\s*)?(10\.\d{4,9}\/[^\s<>"'）)]+)/i.exec(text);
  if (doi) return doi[1].replace(/[.,;:]+$/, '');
  const arxiv = /(?:arxiv:\s*)?(\d{4}\.\d{4,5})(?:v\d+)?/i.exec(text);
  if (arxiv) return arxiv[1];
  const arxivOld = /(?:arxiv:\s*)?([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i.exec(text);
  if (arxivOld) return arxivOld[1];
  const pmid = /(?:pmid:\s*|pubmed\/)(\d{1,9})(?![\d.])/i.exec(text);
  return pmid ? pmid[1] : null;
}

/** 内容视图里的学术卡片浮层：与划词翻译并存，标识符命中时优先。 */
function initScholarSelection() {
  if (!ipcRenderer || typeof document === 'undefined') return;
  let card = null;
  let seq = 0;
  let timer = 0;

  const ensureCard = () => {
    if (card && card.isConnected) return card;
    card = document.createElement('div');
    card.setAttribute('data-mb-scholar-selection', '');
    card.setAttribute('data-mb-no-translate', '');
    card.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'max-width:340px',
      'display:none',
      'padding:12px 14px',
      'border-radius:10px',
      'border:1px solid rgba(128,128,128,.35)',
      'background:#fff',
      'color:#1b1b1f',
      'box-shadow:0 12px 36px rgba(0,0,0,.24)',
      "font:13px/1.55 system-ui,-apple-system,'Segoe UI',sans-serif",
      'pointer-events:auto',
      'user-select:text',
    ].join(';');
    (document.body || document.documentElement).appendChild(card);
    card.addEventListener('mousedown', (e) => e.stopPropagation());
    return card;
  };
  const hide = () => {
    if (card) card.style.display = 'none';
  };

  const show = async (identifier, rect) => {
    const mine = ++seq;
    const res = await ipcRenderer
      .invoke('scholar:card-from-selection', {
        identifier,
        url: String(location.href || '').slice(0, 2000),
      })
      .catch(() => null);
    if (mine !== seq) return;
    const el = ensureCard();
    while (el.firstChild) el.removeChild(el.firstChild);
    const line = (text, bold) => {
      const row = document.createElement('div');
      row.textContent = String(text || '');
      row.style.cssText = bold
        ? 'font-weight:700;margin-bottom:5px;word-break:break-word'
        : 'padding:2px 0;border-top:1px solid rgba(128,128,128,.16)';
      el.appendChild(row);
    };
    if (!res?.ok) {
      line(res?.error || '未取到论文卡片（学术外发可能未开启）', true);
    } else {
      const c = res.card || {};
      line(c.title || '（无标题）', true);
      line([(c.authors || []).join('、'), c.year, c.venue].filter(Boolean).join(' · '));
      line('引用数：' + (c.citations ?? '未知'));
    }
    line('只读标识符 · 独立会话 · 本地卡片', false);
    const x = Math.max(8, Math.min(rect.left || 20, (window.innerWidth || 1200) - 350));
    const below = (rect.bottom || 40) + 10;
    const y =
      below + 170 > (window.innerHeight || 800) ? Math.max(8, (rect.top || 20) - 170) : below;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.display = 'block';
  };

  document.addEventListener('mouseup', (e) => {
    if (card && card.contains(e.target)) return;
    let identifier = null;
    let rect = { left: 20, top: 20, bottom: 40 };
    try {
      const sel = window.getSelection ? window.getSelection() : document.getSelection();
      identifier = extractScholarIdentifier(sel ? sel.toString() : '');
      if (sel && sel.rangeCount) rect = sel.getRangeAt(0).getBoundingClientRect();
    } catch {
      identifier = null;
    }
    // 命中标识符时抢占同一选区，避免划词翻译浮层重复弹出。
    window.__mbScholarSelectionHandled = Boolean(identifier);
    clearTimeout(timer);
    if (!identifier) return hide();
    timer = setTimeout(() => void show(identifier, rect), 120);
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hide();
    },
    true,
  );
  document.addEventListener('scroll', hide, { passive: true });
  window.addEventListener('resize', hide, { passive: true });
}

// ---------------------------------------------------------------------------
// 六、跨域 iframe 桥脚本
// ---------------------------------------------------------------------------
/**
 * 影视站常把播放器放进 iframe。实测 Electron 45.3.2 + sandbox:true +
 * nodeIntegrationInSubFrames:false 时，preload 只在主 frame 运行，子 frame 里
 * 连 require 都拿不到；强行打开 nodeIntegrationInSubFrames 会让渲染进程直接崩溃。
 * 因此由主进程用 WebFrameMain.executeJavaScript 把下面这段脚本注入每个子 frame
 * 的主世界，再用 window.parent.postMessage 把拾取结果交给主 frame 的 preload
 * 统一走既有的 grabber:save 链路（Cookie / Referer / UA 全部复用）。
 *
 * 必须完全自包含：函数会被 toString() 成字符串，在另一个 frame 的主世界执行，
 * 不能引用本文件的任何变量或函数。安全边界与主 frame 一致：只读 video 的 src，
 * 只放行 http(s)，不改页面脚本、不碰表单、Cookie 与本地存储。
 */
function frameBridgeMain() {
  if (window.__mbFrameBridge) return;
  window.__mbFrameBridge = true;
  var active = true;
  var isTop = true;
  try {
    isTop = window.top === window;
  } catch {
    isTop = true;
  }
  if (isTop) return; // 主 frame 由 preload 接管，这里只服务子 frame

  var TAG = '__mbGrab';
  var STATE = '__mbFrameState';
  var DIRECT_RE = /\.(?:mp4|webm|mov|m4v|mkv|avi|flv|ogv)(?:[?#]|$)/i;
  var MARK = 'data-mb-frame-video';
  /** 跨 frame 原生拖放的同步通道：drop 里可直接 getData，不依赖 postMessage 时序 */
  var DND_MIME = 'application/x-omnibox-grab';
  var DND_TAG = 'mb-frame-grab';

  function eachChildFrame(cb) {
    try {
      for (var i = 0; i < window.frames.length; i += 1) cb(window.frames[i]);
    } catch {
      /* 跨域 frame 列表偶尔不可枚举 */
    }
  }
  function isFromChild(e) {
    var ok = false;
    eachChildFrame(function (f) {
      if (f === e.source) ok = true;
    });
    return ok;
  }
  function isFromParent(e) {
    try {
      return e.source === window.parent;
    } catch {
      return false;
    }
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    // 开关广播：只认来自父 frame，并继续往自己的子 frame 传一层（支持多层 iframe）
    if (d[STATE] === 1 && isFromParent(e)) {
      active = !!d.enabled;
      eachChildFrame(function (f) {
        try {
          f.postMessage(d, '*');
        } catch {}
      });
      return;
    }
    // 拾取消息中继：深层 iframe → 逐层向上 → 顶层 preload 统一处理
    if (d[TAG] === 1 && isFromChild(e)) {
      try {
        window.parent.postMessage(d, '*');
      } catch {}
    }
  });

  function absUrl(raw) {
    try {
      var u = new URL(String(raw || '').trim(), location.href);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
    } catch {
      return '';
    }
  }
  function fileName(url) {
    var last = '';
    try {
      last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    } catch {
      last = String(url).split(/[?#]/)[0].split('/').pop() || '';
    }
    try {
      last = decodeURIComponent(last);
    } catch {
      /* 保留原样 */
    }
    last =
      last
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .trim()
        .slice(0, 120) || 'media';
    if (!/\.[a-z0-9]{2,5}$/i.test(last)) last += '.mp4';
    return last;
  }

  /** 站点常把 video 的 draggable / -webkit-user-drag 关掉，补上才能发起拖动 */
  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    var list = [];
    try {
      list = root.querySelectorAll('video');
    } catch {
      return;
    }
    for (var i = 0; i < list.length; i += 1) {
      var v = list[i];
      if (v.hasAttribute(MARK)) continue;
      var prev = v.getAttribute('draggable');
      if (prev !== 'true') {
        v.setAttribute(MARK, prev === null ? '' : prev);
        v.setAttribute('draggable', 'true');
      }
      try {
        v.style.setProperty('-webkit-user-drag', 'element', 'important');
      } catch {}
    }
  }
  scan(document);
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        var nodes = records[i].addedNodes;
        for (var j = 0; j < nodes.length; j += 1) {
          if (nodes[j] && nodes[j].nodeType === 1) scan(nodes[j]);
        }
      }
    }).observe(document.documentElement || document, { childList: true, subtree: true });
  } catch {}

  /** 播放器控制条 / 进度条不接管，避免拖动进度时误触发拷贝 */
  function isControl(x, y, video) {
    var r = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
    if (r && y > r.bottom - Math.min(76, r.height * 0.24)) return true;
    var n = null;
    try {
      n = document.elementFromPoint(x, y);
    } catch {}
    for (var i = 0; i < 5 && n; i += 1, n = n.parentElement) {
      if (
        String(n.className || '')
          .toLowerCase()
          .match(/control|progress|volume|seek|danmaku|barrage|slider|toolbar/)
      )
        return true;
      if (n.getAttribute && n.getAttribute('role') === 'slider') return true;
      if (n.tagName === 'BUTTON') return true;
    }
    return false;
  }

  /** 命中点常落在自定义播放器的覆盖层上：先向上找容器里的 video，再退到最近的 */
  function findVideo(x, y, target) {
    var n = target;
    for (var i = 0; i < 5 && n; i += 1, n = n.parentElement) {
      if (n.querySelector) {
        var v = n.querySelector('video');
        if (v) return v;
      }
    }
    try {
      var el = document.elementFromPoint(x, y);
      for (var k = 0; k < 5 && el; k += 1, el = el.parentElement) {
        if (el.querySelector) {
          var v2 = el.querySelector('video');
          if (v2) return v2;
        }
      }
    } catch {}
    var all = document.querySelectorAll('video');
    var best = null,
      bestD = 1e9;
    for (var m = 0; m < all.length; m += 1) {
      var r = all[m].getBoundingClientRect();
      if (!r.width || !r.height) continue;
      var d = Math.hypot(
        Math.max(r.left - x, 0, x - r.right),
        Math.max(r.top - y, 0, y - r.bottom),
      );
      if (d < bestD) {
        bestD = d;
        best = all[m];
      }
    }
    return bestD <= 240 ? best : null;
  }

  /** 起手就把结果算好：真实拖放里 pointercancel 会打断 pointerup，不能等松手再取 */
  function makePayload(v) {
    var url = absUrl(v.currentSrc || v.src || '');
    var p = { frameUrl: location.href, pageTitle: document.title || '', tag: DND_TAG };
    p[TAG] = 1;
    if (url && DIRECT_RE.test(url)) {
      p.type = 'items';
      p.items = [{ url: url, kind: 'video', label: 'iframe 视频', filename: fileName(url) }];
    } else {
      // blob: / MSE / m3u8：交给主 frame 的候选面板（网络嗅探已覆盖子 frame 请求）
      p.type = 'stream';
    }
    return p;
  }
  function emit(p, phase) {
    var d = {
      frameUrl: p.frameUrl,
      pageTitle: p.pageTitle,
      tag: DND_TAG,
      phase: phase,
      type: p.type,
      items: p.items,
    };
    d[TAG] = 1;
    try {
      window.parent.postMessage(d, '*');
    } catch {}
  }
  function sendPending(g) {
    if (!g || g.pendingSent) return;
    g.pendingSent = true;
    emit(g.payload, 'pending');
  }
  /** 一次手势只发一次 commit：pointerup 与 dragend 都可能是最后的松手信号 */
  function commit(g) {
    if (!g || !g.started || g.weak || g.committed) return;
    g.committed = true;
    emit(g.payload, 'commit');
  }
  /**
   * 不少影视站的播放页没有静态 <video>（canvas / 嵌套 iframe / 运行期注入），
   * 桥在这一层找不到元素。只要这个 frame 看起来像播放器，也允许「拖一下」
   * 回传一条 stream pending，由主 frame 列出网络嗅探到的整片地址，
   * 避免用户拖到虚线框里松手后界面完全静默。
   */
  function looksLikeMediaFrame() {
    try {
      if (document.querySelector && document.querySelector('video,source,audio')) return true;
      if (/(?:play|player|embed|vod|video|m3u8|hls)/i.test(location.href)) return true;
      var all = document.querySelectorAll ? document.querySelectorAll('[class],[id]') : [];
      for (var i = 0; i < Math.min(all.length, 200); i += 1) {
        var n = all[i];
        var s = String(n.className || '') + ' ' + String(n.id || '');
        if (/(?:player|plyr|dplayer|artplayer|jwplayer|video|hls|m3u8)/i.test(s)) return true;
      }
    } catch {}
    return false;
  }
  function weakPayload() {
    var p = {
      frameUrl: location.href,
      pageTitle: document.title || '',
      tag: DND_TAG,
      type: 'stream',
    };
    p[TAG] = 1;
    return p;
  }

  var gesture = null;
  var finished = null;
  document.addEventListener(
    'pointerdown',
    function (e) {
      if (!active || e.button !== 0 || e.isPrimary === false) return;
      var v = findVideo(e.clientX, e.clientY, e.target);
      var weak = false;
      if (!v) {
        if (!looksLikeMediaFrame()) return;
        weak = true;
      } else if (isControl(e.clientX, e.clientY, v)) return;
      gesture = {
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        video: v,
        weak: weak,
        payload: v ? makePayload(v) : weakPayload(),
        started: false,
        pendingSent: false,
        cancelled: false,
        committed: false,
      };
      finished = null;
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    function (e) {
      var g = gesture;
      if (!g || (Number.isFinite(e.pointerId) && e.pointerId !== g.id)) return;
      if (!g.started) {
        var threshold = g.weak ? 24 : 10; // 弱手势门槛更高，避免普通选词被当成拖视频
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < threshold) return;
        g.started = true;
        sendPending(g);
      }
      try {
        e.preventDefault();
      } catch {}
    },
    true,
  );

  /** 原生拖放启动时把载荷写进 dataTransfer：主 frame 的 drop 可同步读取 */
  document.addEventListener(
    'dragstart',
    function (e) {
      var g = gesture;
      if (!g) return;
      g.started = true;
      sendPending(g);
      try {
        var dt = e.dataTransfer;
        if (dt) {
          dt.setData(DND_MIME, JSON.stringify(g.payload));
          if (g.payload.type === 'items' && g.payload.items[0]) {
            dt.setData('text/uri-list', g.payload.items[0].url);
          }
          dt.effectAllowed = 'copy';
        }
      } catch {}
    },
    true,
  );
  document.addEventListener(
    'pointerup',
    function (e) {
      var g = gesture;
      gesture = null;
      finished = g;
      if (!g || !g.started) return;
      // 原生拖放后部分浏览器会换 pointerId，经历过 pointercancel 的手势不再按 id 过滤
      if (!g.cancelled && Number.isFinite(e.pointerId) && e.pointerId !== g.id) return;
      commit(g);
    },
    true,
  );
  /**
   * Chromium 在原生 dragstart 后会立刻派发 pointercancel。旧实现在这里把 gesture
   * 清空，松手时再也发不出结果，主 frame 只能显示「没识别到图片 / 视频」。
   * 这里只标记不清除：pending 已回传，由主 frame 的松手 / drop 消费。
   */
  document.addEventListener(
    'pointercancel',
    function () {
      if (!gesture) return;
      gesture.cancelled = true;
      sendPending(gesture);
    },
    true,
  );
  /**
   * 原生拖放结束时，pointerup 常常落在主 frame（投放区）而本 frame 收不到，
   * 只能靠 dragend 补一次 commit；commit() 内部去重，不会与 pointerup 重复保存。
   */
  document.addEventListener(
    'dragend',
    function () {
      commit(gesture || finished);
    },
    true,
  );
}

/** 主进程注入用的源码：函数体自包含，toString 后可直接 executeJavaScript */
const FRAME_BRIDGE_SOURCE = `(${frameBridgeMain.toString()})();`;

// ---------------------------------------------------------------------------
// 七、入口：页面里初始化；Node 自检里只导出纯函数
// ---------------------------------------------------------------------------

if (typeof document !== 'undefined' && ipcRenderer && typeof ipcRenderer.invoke === 'function') {
  initAdblock();
  initImageHints(); // P2 图片属性提示：首屏保护 + 可一键回退，失败静默
  initGrabber();
  initPrivacy();
  initVaultHint();
  initVaultCapture();
  initTranslateSelection();
  initScholarSelection();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    clampDockPos,
    isHttpUrl,
    absUrl,
    parseSrcset,
    bestSrcset,
    filenameFromUrl,
    originalFromThumbnail,
    rankCandidates,
    looksLikeImage,
    looksLikeVideo,
    isPlaylist,
    SCHOLAR_SELECTION_LIMIT,
    extractScholarIdentifier,
    imageHintPlan,
    frameBridgeMain,
    FRAME_BRIDGE_SOURCE,
  };
}
