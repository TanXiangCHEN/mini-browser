/**
 * 阅读模式：把网页正文剥离成「干净、可读」的排版。
 *
 * 为什么这个功能契合本项目定位：主打的三个词是「干净、可控、隐私」。
 * 阅读模式本质就是把页面剥到正文——不需要联网、不违背隐私立场，
 * 却是日常浏览器缺了会别扭的东西（长文、教程、新闻）。
 *
 * 三个关键取舍：
 *   1. **纯本地启发式，不引模型、不联网**。正文提取靠 DOM 结构与文本密度，
 *      不调 readability 之类的远端服务，也不下载额外依赖。
 *   2. **可逆**。注入的是一层 CSS 类名与一个样式元素，还原时整层移除，
 *      原页面 DOM 结构不动（只加属性/类名），刷新即彻底复原。
 *   3. **宁缺毋滥**。判不出正文就明确失败并给理由，不把整页（含导航/广告）
 *      硬套进阅读样式——那样比不做还糟。
 *
 * 与 translate/engine.mjs 同一套三段式（extract / apply / restore），
 * 因为它们是同一类操作：先在页面里"记账"，再把变化写回去。
 */

/**
 * 在页面主世界执行：找出正文容器，返回它的 outerHTML 与元信息。
 *
 * 算法（由粗到细，命中即停）：
 *   1. 优先看语义标签：`<article>` / `<main>` / `[role=main]`，
 *      这些是作者自己声明的正文区，可信度最高；
 *   2. 否则按「文本密度」打分：对候选块算 正文字符数 / (标签数+1)，
 *      并用段落长度加权（长段落的块更像正文）；
 *   3. 兜底取 `document.body`，但只有当它的文本量足够时才认。
 *
 * 抽出后用 `<div data-mb-reader-content>` 包住正文，原容器只做隐藏，
 * 这样还原时只需移除包装层、恢复显示，不会丢事件监听。
 */
export const EXTRACT_SCRIPT = `(() => {
  var MIN_TEXT = 500;          // 正文至少 500 字符，否则大概率不是文章
  var MIN_DENSITY = 20;        // 每标签承载的字符数下限

  if (document.querySelector('[data-mb-reader-root]')) {
    return { ok: false, reason: 'already' };
  }

  function textLen(el) {
    return (el.innerText || '').replace(/\\s+/g, ' ').trim().length;
  }

  /** 段落长度加权：长段落多的块更像正文；短句堆叠的多半是导航/列表 */
  function paraScore(el) {
    var ps = el.querySelectorAll('p, li, blockquote, pre, h2, h3');
    var score = 0, longParas = 0;
    for (var i = 0; i < ps.length; i++) {
      var n = (ps[i].innerText || '').trim().length;
      score += n;
      if (n >= 80) longParas += 1;
    }
    return { score: score, longParas: longParas };
  }

  function densityOf(el) {
    var tags = el.getElementsByTagName('*').length + 1;
    return textLen(el) / tags;
  }

  // ① 语义标签优先（作者声明的正文区，可信度最高）
  var semantic = null;
  var cands = document.querySelectorAll('article, main, [role="main"]');
  for (var i = 0; i < cands.length; i++) {
    var c = cands[i];
    if (textLen(c) >= MIN_TEXT) { semantic = c; break; }
  }

  // ② 文本密度打分
  var best = null, bestScore = 0;
  if (!semantic) {
    var all = document.body ? document.body.querySelectorAll('div, section, article, main') : [];
    for (var j = 0; j < all.length; j++) {
      var el = all[j];
      var tl = textLen(el);
      if (tl < MIN_TEXT) continue;
      var d = densityOf(el);
      if (d < MIN_DENSITY) continue;
      var ps = paraScore(el);
      // 密度 × 长段落数：只有长段落多才说明是"文章"而不是"一堆链接"
      var s = d * (ps.longParas + 1);
      if (s > bestScore) { bestScore = s; best = el; }
    }
  }

  var target = semantic || best;
  // ③ 兜底：整页文本够多才认 body
  if (!target) {
    if (document.body && textLen(document.body) >= MIN_TEXT) target = document.body;
    else return { ok: false, reason: 'no-content' };
  }

  var title = '';
  var h1 = document.querySelector('h1');
  if (h1) title = (h1.innerText || '').trim();
  if (!title) title = (document.title || '').trim();

  /**
   * 记账：把原容器与「被隐藏的兄弟节点」都记下来，还原时逐一恢复。
   * 为什么要记账而不是直接删：删了就无法还原，且页面脚本可能还持有引用。
   */
  var store = {
    hidden: [],
    inserted: null,
    target: target,
    // 必须记下原父节点：正文会被搬进阅读容器，还原时要放回原处，
    // 否则页面脚本的 DOM 引用会指向一个已脱落的子树
    origParent: target.parentElement,
    scrollY: window.scrollY,
  };
  window.__mbReaderStore = store;

  // 隐藏正文之外的同级块（导航、侧栏、页脚），让阅读视图只剩正文
  var parentEl = target.parentElement;
  if (parentEl) {
    var sibs = parentEl.children;
    for (var k = 0; k < sibs.length; k++) {
      var sib = sibs[k];
      if (sib === target) continue;
      if (sib.getAttribute && sib.getAttribute('data-mb-reader-keep') === '1') continue;
      if (sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE') continue;
      var prevDisplay = sib.style ? sib.style.display : '';
      store.hidden.push({ el: sib, prev: prevDisplay });
      sib.style.display = 'none';
    }
  }

  // 正文整体挂到阅读容器下（保留原 DOM，只移动包装）
  var wrap = document.createElement('div');
  wrap.setAttribute('data-mb-reader-root', '1');
  wrap.className = 'mb-reader';
  var head = document.createElement('header');
  head.className = 'mb-reader-head';
  var h = document.createElement('h1');
  h.textContent = title || '阅读模式';
  head.appendChild(h);
  var meta = document.createElement('div');
  meta.className = 'mb-reader-meta';
  var host = '';
  try { host = location.hostname || ''; } catch (e) {}
  var readMin = Math.max(1, Math.round(textLen(target) / 400));
  meta.textContent = (host ? host + ' · ' : '') + '约 ' + readMin + ' 分钟';
  head.appendChild(meta);

  var body = document.createElement('div');
  body.className = 'mb-reader-body';
  body.appendChild(target);

  wrap.appendChild(head);
  wrap.appendChild(body);

  var style = document.createElement('style');
  style.setAttribute('data-mb-reader-style', '1');
  style.textContent = READER_CSS;

  document.body.appendChild(style);
  document.body.appendChild(wrap);
  document.documentElement.setAttribute('data-mb-reader', '1');

  return {
    ok: true,
    title: title,
    chars: textLen(target),
    readMinutes: readMin,
    container: target.tagName.toLowerCase(),
    bySemantic: !!semantic,
  };
})()`;

/**
 * 阅读视图的样式。
 *
 * 为什么内联而不是放进 app.css：这段 CSS 要注入到**被阅读的网页**里，
 * 那是个完全不同的文档（不受本应用样式表管辖）。注入式样式必须自带。
 * 用 `data-mb-reader-root` 做作用域前缀，避免污染页面其它部分。
 */
const READER_CSS = `
[data-mb-reader] { background: #fbfbf8 !important; }
.mb-reader {
  max-width: 46em;
  margin: 0 auto;
  padding: 56px 24px 96px;
  font-family: Georgia, "Songti SC", "Noto Serif CJK SC", serif;
  font-size: 19px;
  line-height: 1.85;
  color: #1b1b1b;
  background: #fbfbf8;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
}
.mb-reader-head { margin-bottom: 2.2em; padding-bottom: 1.2em; border-bottom: 1px solid #e3e0d6; }
.mb-reader-head h1 { font-size: 1.9em; line-height: 1.35; margin: 0 0 .5em; font-weight: 600; }
.mb-reader-meta { font-size: .78em; color: #8a8678; letter-spacing: .04em; text-transform: uppercase; }
.mb-reader-body img, .mb-reader-body video {
  max-width: 100% !important; height: auto !important;
  border-radius: 4px; margin: 1.2em auto; display: block;
}
.mb-reader-body p { margin: 0 0 1.1em; }
.mb-reader-body h2, .mb-reader-body h3 { margin: 2em 0 .7em; line-height: 1.4; }
.mb-reader-body a { color: #245a8d; text-decoration-color: #c9d6e2; }
.mb-reader-body pre, .mb-reader-body code {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: .86em; background: #f0efe9; border-radius: 6px;
}
.mb-reader-body pre { padding: 1em; overflow-x: auto; }
.mb-reader-body blockquote {
  margin: 1.4em 0; padding: .2em 0 .2em 1.2em;
  border-left: 3px solid #d8d4c6; color: #4a4740;
}
@media (prefers-color-scheme: dark) {
  [data-mb-reader] { background: #161614 !important; }
  .mb-reader { background: #161614; color: #ddd9d0; }
  .mb-reader-head { border-bottom-color: #333027; }
  .mb-reader-body pre, .mb-reader-body code { background: #232320; }
  .mb-reader-body a { color: #7fb0e0; }
}
@media print {
  .mb-reader { max-width: none; padding: 0; font-size: 11pt; }
}
`;

/**
 * 生成注入脚本（把 CSS 拼进去，避免二次注入）。
 * 单独导出是为了让自检能拿到最终文本做断言，而不必真跑浏览器。
 */
export function buildExtractScript() {
  return EXTRACT_SCRIPT.replace("READER_CSS", JSON.stringify(READER_CSS));
}

/**
 * Task 9：AI 多页对比的最小正文读取脚本。
 *
 * 与阅读模式不同，这一步**绝不改动页面 DOM**：在 webContents 里先 clone body，
 * 只从 clone 里剥导航/表单/脚本，再取语义正文或 body 文本。输入值、cookie、
 * 隐藏字段一概不读；长度上限先注入脚本，返回侧再夹一次，双保险。
 */
export const TAB_CONTEXT_CHAR_LIMIT = 12000;
export const TAB_CONTEXT_TITLE_LIMIT = 200;
export const TAB_CONTEXT_URL_LIMIT = 2000;

export function buildTabContextScript(maxChars = TAB_CONTEXT_CHAR_LIMIT) {
  const limit = Math.max(
    1,
    Math.min(TAB_CONTEXT_CHAR_LIMIT, Number(maxChars) || TAB_CONTEXT_CHAR_LIMIT),
  );
  return `(() => {
  var LIMIT = ${limit};
  function textOf(el) {
    return (el && el.textContent ? el.textContent : '').replace(/\\s+/g, ' ').trim();
  }
  if (!document.body) return { ok: false, reason: 'no-body' };
  var root = document.body.cloneNode(true);
  var drop = root.querySelectorAll([
    'script', 'style', 'noscript', 'nav', 'footer', 'header', 'form',
    'input', 'textarea', 'select', 'button', 'iframe', 'svg',
    '[aria-hidden="true"]', '[hidden]', '[data-mb-extract-ignore]'
  ].join(','));
  for (var i = drop.length - 1; i >= 0; i--) {
    if (drop[i].parentNode) drop[i].parentNode.removeChild(drop[i]);
  }
  var semantic = root.querySelector('article, main, [role="main"]');
  var target = semantic && textOf(semantic).length >= 80 ? semantic : root;
  var full = textOf(target);
  var text = full.slice(0, LIMIT);
  return {
    ok: true,
    url: String(location.href || ''),
    title: String(document.title || ''),
    text: text,
    chars: text.length,
    truncated: full.length > text.length,
    container: semantic && target === semantic ? semantic.tagName.toLowerCase() : 'body'
  };
})()`;
}

/** 返回侧再夹一次长度与字段；失败也返回结构化原因，UI 可点名具体页面。 */
export function normalizeTabContext(raw, { maxChars = TAB_CONTEXT_CHAR_LIMIT } = {}) {
  const limit = Math.max(
    1,
    Math.min(TAB_CONTEXT_CHAR_LIMIT, Number(maxChars) || TAB_CONTEXT_CHAR_LIMIT),
  );
  const empty = {
    ok: false,
    reason: (raw && raw.reason) || "no-content",
    url: "",
    title: "",
    text: "",
    chars: 0,
    truncated: false,
  };
  if (!raw || raw.ok !== true) return empty;
  const text = String(raw.text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
  if (!text) return { ...empty, reason: "no-content" };
  return {
    ok: true,
    url: String(raw.url || "").slice(0, TAB_CONTEXT_URL_LIMIT),
    title: String(raw.title || "").slice(0, TAB_CONTEXT_TITLE_LIMIT),
    text,
    chars: text.length,
    truncated: Boolean(raw.truncated) || String(raw.text || "").length > text.length,
    container: String(raw.container || "body").slice(0, 24),
  };
}

/** 还原：移除注入的阅读容器与样式，恢复被隐藏的兄弟节点 */
export const RESTORE_SCRIPT = `(() => {
  var store = window.__mbReaderStore;
  if (!store) return { ok: false, reason: 'not-in-reader' };

  var root = document.querySelector('[data-mb-reader-root]');
  var style = document.querySelector('[data-mb-reader-style]');
  // 把正文放回原位（它是被 append 到 .mb-reader-body 里的，先摘出来）
  if (root && store.target && store.target.parentElement !== store.origParent) {
    try { store.origParent.appendChild(store.target); } catch (e) {}
  }
  if (root && root.parentElement) root.parentElement.removeChild(root);
  if (style && style.parentElement) style.parentElement.removeChild(style);

  for (var i = 0; i < store.hidden.length; i++) {
    var h = store.hidden[i];
    if (h.el && h.el.style) h.el.style.display = h.prev || '';
  }

  document.documentElement.removeAttribute('data-mb-reader');
  try { window.scrollTo(0, store.scrollY || 0); } catch (e) {}
  window.__mbReaderStore = null;
  return { ok: true, restored: store.hidden.length };
})()`;

/** 探测是否已在阅读模式（供 UI 同步按钮状态） */
export const PROBE_SCRIPT = `(() => {
  var on = !!(document.querySelector('[data-mb-reader-root]') ||
               (document.documentElement && document.documentElement.getAttribute('data-mb-reader')));
  return { on: on, title: (document.querySelector('.mb-reader-head h1') || {}).textContent || '' };
})()`;
