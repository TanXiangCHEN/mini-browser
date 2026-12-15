/**
 * AI 驾驶模式 · 页面动作助手
 *
 * 注入到 WebContentsView 的页面里，给外部 AI 提供一套「不用懂 DOM」的操作原语：
 * snapshot() 把按钮/链接/输入框列成 [1][2][3] 的中文清单，
 * click(3) / type(3, "文字") 直接按编号操作。
 *
 * v2（P0 + P1）：一次递归**同源** iframe。主帧元素仍是纯数字 ref（完全兼容旧调用），
 * 帧内元素用 fN:M（帧号:帧内编号），snapshot/observe/read/probe/find/click/type/highlight
 * 全部走帧路由；跨域帧 contentDocument 不可读，跳过并计数，绝不静默当空页。
 * 同时提供就绪探针：hasText / probe.h（正文指纹） / net（fetch+XHR 在途计数）。
 *
 * 与 hud.mjs 一样是自包含脚本字符串：无外部依赖、幂等、可在 Node vm 里测。
 * 所有返回值都是可序列化的普通对象（主进程 executeJavaScript 要结构化克隆）。
 */
export const PAGE_HELPERS_VERSION = 2;

const SEL = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=textbox]",
  "[role=searchbox]",
  "[contenteditable=true]",
  "[onclick]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export const PAGE_HELPERS_SOURCE = String.raw`
(function () {
  if (window.__mbAgent && window.__mbAgent.v === 2) return;
  var doc = document;
  var V = 2;
  var MAX_DEPTH = 6;
  var MAX_FRAMES = 24;
  var MAX_NODES = 3000;
  var map = {};
  var frames = [];
  var skippedCrossOrigin = 0;

  function clip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h.toString(36).slice(0, 8);
  }
  function tagName(el) {
    var t = String(el.tagName || "").toUpperCase();
    var role = el.getAttribute && el.getAttribute("role");
    if (t === "A") return "链接";
    if (t === "BUTTON" || role === "button") return "按钮";
    if (t === "SELECT") return "下拉框";
    if (t === "TEXTAREA" || role === "textbox") return "文本域";
    if (t === "INPUT") {
      var ty = String(el.getAttribute("type") || "text").toLowerCase();
      if (ty === "checkbox") return "复选框";
      if (ty === "radio") return "单选框";
      if (ty === "submit" || ty === "button") return "按钮";
      if (ty === "password") return "密码框";
      return "输入框";
    }
    if (t === "SUMMARY") return "折叠项";
    return "可点击";
  }
  function label(el) {
    var attrs = ["aria-label", "alt", "placeholder", "title", "value"];
    for (var i = 0; i < attrs.length; i++) {
      var a = el.getAttribute && el.getAttribute(attrs[i]);
      if (a && String(a).trim()) return clip(a, 42);
    }
    var t = el.innerText || el.textContent || "";
    if (String(t).trim()) return clip(t, 42);
    var nm = el.getAttribute && el.getAttribute("name");
    return nm ? clip(nm, 42) : "（没有名字）";
  }
  function sensitive(el) {
    try {
      if (String(el.tagName).toUpperCase() !== "INPUT") return false;
      var ty = String(el.getAttribute("type") || "").toLowerCase();
      return ty === "password" || /pass|pwd|secret|token/i.test(String(el.getAttribute("name") || "") + " " + String(el.getAttribute("autocomplete") || ""));
    } catch (e) { return false; }
  }
  function visible(el) {
    try {
      var r = el.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) return false;
      if (window.getComputedStyle) {
        var s = window.getComputedStyle(el);
        if (s && (s.visibility === "hidden" || s.display === "none")) return false;
      }
      if (el.hasAttribute && el.hasAttribute("disabled")) return false;
      return true;
    } catch (e) { return true; }
  }
  function mark(el, ref) {
    try { el.setAttribute("data-mb-agent-ref", String(ref)); } catch (e) {}
  }

  /* ---------- 递归同源 iframe ---------- */
  function collectFrames() {
    frames = [];
    skippedCrossOrigin = 0;
    (function walk(d, key, depth, host, parent) {
      if (!d || depth > MAX_DEPTH || frames.length >= MAX_FRAMES) return;
      var fr = { key: key, doc: d, host: host || null, parent: parent || null };
      try { fr.win = d.defaultView || null; } catch (e) { fr.win = null; }
      frames.push(fr);
      if (depth >= MAX_DEPTH) return;
      var cand;
      try { cand = d.querySelectorAll("iframe"); } catch (e) { return; }
      for (var i = 0; i < cand.length && frames.length < MAX_FRAMES; i++) {
        var el = cand[i];
        // mock DOM 里 querySelectorAll 对任何选择器都返回全部元素——必须按 tagName 严格过滤
        if (String(el && el.tagName || "").toUpperCase() !== "IFRAME") continue;
        var inner = null;
        try { inner = el.contentDocument || (el.contentWindow && el.contentWindow.document); }
        catch (e) { inner = null; }
        if (!inner) { skippedCrossOrigin += 1; continue; } // 跨域：读不到，明确计数，不静默
        walk(inner, key ? key + ".f" + (i + 1) : "f" + (i + 1), depth + 1, el, fr);
      }
    })(doc, "", 0, null, null);
    return frames;
  }

  function nodesOf(fr) {
    try { return Array.prototype.slice.call(fr.doc.querySelectorAll(${JSON.stringify(SEL)})); }
    catch (e) { return []; }
  }
  function bodyText(fr) {
    try { return String(fr.doc.body && (fr.doc.body.innerText || fr.doc.body.textContent) || ""); }
    catch (e) { return ""; }
  }
  function rectOf(el, fr) {
    var r = { left: 0, top: 0, width: 0, height: 0 };
    try { r = el.getBoundingClientRect(); } catch (e) {}
    var cur = fr;
    while (cur && cur.host) {
      var hr = null;
      try { hr = cur.host.getBoundingClientRect(); } catch (e) {}
      if (hr) { r.left += hr.left; r.top += hr.top; }
      cur = cur.parent;
    }
    return r;
  }

  function snapshot(limit) {
    limit = Math.max(1, Math.min(150, Number(limit) || 60));
    map = {};
    var items = [];
    var total = 0;
    collectFrames();
    for (var fi = 0; fi < frames.length && items.length < limit && total < MAX_NODES; fi++) {
      var fr = frames[fi];
      var nodes = nodesOf(fr);
      var inFrame = 0;
      for (var i = 0; i < nodes.length && total < MAX_NODES; i++) {
        var el = nodes[i];
        if (!el || !visible(el)) continue;
        total += 1;
        inFrame += 1;
        var ref = fr.key ? fr.key + ":" + inFrame : String(inFrame);
        map[ref] = { el: el, fr: fr };
        mark(el, ref);
        if (items.length < limit)
          items.push({
            ref: fr.key ? ref : Number(ref),
            tag: tagName(el),
            name: label(el),
            sensitive: sensitive(el),
          });
      }
    }
    return {
      title: clip(doc.title || "", 120),
      url: String(location && location.href || ""),
      items: items,
      count: items.length,
      total: total,
      frames: frames.length,
      crossOrigin: skippedCrossOrigin,
      hint: "用编号调用 click / type；帧内编号形如 f1:2，例如 click('f1:2')",
    };
  }

  function byText(text) {
    var q = String(text || "").trim().toLowerCase();
    if (!q) return null;
    for (var k in map) {
      if (String(label(map[k].el)).toLowerCase().indexOf(q) >= 0) return map[k].el;
    }
    collectFrames();
    for (var fi = 0; fi < frames.length; fi++) {
      var all = [];
      try { all = Array.prototype.slice.call(frames[fi].doc.querySelectorAll("a,button,input,span,div,[role=button]")).slice(0, 1200); }
      catch (e) { all = []; }
      for (var i = 0; i < all.length; i++) {
        var t = String(all[i].innerText || all[i].textContent || "").trim().toLowerCase();
        if (t && t.length < 80 && t.indexOf(q) >= 0) return all[i];
      }
    }
    return null;
  }

  function resolve(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === "object") {
      if (t.ref !== undefined && t.ref !== null) return resolve(t.ref);
      if (t.selector) {
        collectFrames();
        for (var fi = 0; fi < frames.length; fi++) {
          try { var hit = frames[fi].doc.querySelector(t.selector); if (hit) return hit; }
          catch (e) {}
        }
        return null;
      }
      if (t.text) return byText(t.text);
      return null;
    }
    if (typeof t === "number" || (typeof t === "string" && /^\d+$/.test(t))) {
      var hit = map[String(t)];
      if (hit && hit.el.isConnected !== false) return hit.el;
      collectFrames();
      for (var fi = 0; fi < frames.length; fi++) {
        try {
          var byMark = frames[fi].doc.querySelector('[data-mb-agent-ref="' + t + '"]');
          if (byMark) return byMark;
        } catch (e) {}
      }
      return null;
    }
    if (typeof t === "string") {
      if (/^f\d+/.test(t)) { var fh = map[t]; return fh ? fh.el : null; }
      if (/^[.#\[]/.test(t)) {
        collectFrames();
        for (var fi = 0; fi < frames.length; fi++) {
          try { var sh = frames[fi].doc.querySelector(t); if (sh) return sh; }
          catch (e) {}
        }
        return null;
      }
      return byText(t);
    }
    return null;
  }

  function ensureMap() {
    var has = false;
    for (var k in map) { has = true; break; }
    if (!has) snapshot(80);
  }

  function click(t) {
    ensureMap();
    var el = resolve(t);
    if (!el) throw new Error("找不到这个元素，请先 snapshot 看看页面上有哪几项");
    try { if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" }); } catch (e) {}
    try { if (typeof el.focus === "function") el.focus(); } catch (e) {}
    try { if (typeof el.click === "function") el.click(); }
    catch (e) { try { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); } catch (e2) {} }
    var fk = "";
    for (var k in map) if (map[k].el === el) { fk = k.indexOf(":") >= 0 ? k.split(":")[0] : ""; break; }
    return { ok: true, ref: t, tag: tagName(el), name: label(el), sensitive: sensitive(el), frame: fk };
  }

  function type(t, value) {
    ensureMap();
    var el = resolve(t);
    if (!el) throw new Error("找不到这个输入框，请先 snapshot 看看页面上有哪几项");
    var v = String(value == null ? "" : value);
    try { if (typeof el.focus === "function") el.focus(); } catch (e) {}
    try {
      var proto = Object.getPrototypeOf(el);
      var d = proto && Object.getOwnPropertyDescriptor(proto, "value");
      if (d && d.set) d.set.call(el, v); else el.value = v;
    } catch (e) { try { el.value = v; } catch (e2) {} }
    try { el.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) {}
    try { el.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {}
    var sec = sensitive(el);
    return { ok: true, ref: t, name: label(el), length: v.length, value: sec ? "••••••" : clip(v, 60), sensitive: sec };
  }

  /* ---------- observe：snapshot 的紧凑版（给 AI 读，省 token） ---------- */
  var lastSet = null;

  function observe(limit, from, delta) {
    limit = Math.max(1, Math.min(150, Number(limit) || 60));
    from = Math.max(1, Number(from) || 1);
    map = {};
    var items = [];
    var total = 0;
    collectFrames();
    for (var fi = 0; fi < frames.length && total < MAX_NODES; fi++) {
      var fr = frames[fi];
      var nodes = nodesOf(fr);
      var vh = 0;
      try { vh = fr.win ? fr.win.innerHeight || 800 : 800; } catch (e) { vh = 800; }
      var vis = [];
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || !visible(el)) continue;
        var top = 0;
        try { top = el.getBoundingClientRect().top; } catch (e) {}
        vis.push({ el: el, inView: top >= -vh && top <= vh });
      }
      vis.sort(function (a, b) { return (b.inView ? 1 : 0) - (a.inView ? 1 : 0); });
      var inFrame = 0;
      for (var j = 0; j < vis.length && total < MAX_NODES; j++) {
        var node = vis[j].el;
        total += 1;
        inFrame += 1;
        var ref = fr.key ? fr.key + ":" + inFrame : String(inFrame);
        map[ref] = { el: node, fr: fr };
        mark(node, ref);
        var seq = Number(ref.split(":").pop());
        if (seq < from || items.length >= limit) continue;
        var sec = sensitive(node);
        items.push(ref + " " + tagName(node) + " " + label(node) + (sec ? " !" : ""));
      }
    }
    var sig = [];
    for (var k = 0; k < items.length; k++) sig.push(items[k]);
    var added = [];
    if (lastSet) {
      for (var m = 0; m < items.length; m++) {
        if (lastSet.indexOf(items[m]) === -1) added.push(items[m]);
      }
    }
    var out = {
      p: clip((doc.title || "") + " · " + hostOf(), 70),
      n: total,
      i: items.join("|"),
      frames: frames.length,
    };
    if (skippedCrossOrigin) out.x = skippedCrossOrigin;
    if (lastSet && (delta || added.length)) out.new = added.join("|");
    if (items.length < total) out.more = total - items.length;
    if (total === 0) out.i = "（没有可点的元素，可能是纯文页或还没加载完）";
    lastSet = sig.slice();
    return out;
  }

  /* ---------- probe：轻量页面指纹（含帧内正文 fn 指纹） ---------- */
  function probe() {
    var url = "", title = "", n = 0, err = "", textForHash = "";
    try { url = String(location.pathname || "") + String(location.search || ""); } catch (e) {}
    try { title = clip(doc.title || "", 60); } catch (e) {}
    collectFrames();
    for (var fi = 0; fi < frames.length; fi++) {
      var fr = frames[fi];
      try {
        var nodes = fr.doc.querySelectorAll(${JSON.stringify(SEL)});
        for (var i = 0; i < nodes.length; i++) if (visible(nodes[i])) n += 1;
      } catch (e) {}
      if (!err) {
        try {
          var errs = fr.doc.querySelectorAll("[role=alert], .error, .error-message, [aria-live=assertive]");
          for (var j = 0; j < errs.length && j < 3; j++) {
            if (!visible(errs[j])) continue;
            var t = String(errs[j].innerText || errs[j].textContent || "").trim();
            if (t) { err = clip(t, 60); break; }
          }
        } catch (e) {}
      }
      textForHash += fr.key + ":" + bodyText(fr).slice(0, 200);
    }
    return {
      u: url, t: title, n: n, err: err,
      h: hash(url + "|" + title + "|" + n + "|" + textForHash),
      f: frames.length, x: skippedCrossOrigin,
    };
  }

  function hasText(text) {
    var q = String(text || "");
    if (!q) return false;
    collectFrames();
    for (var fi = 0; fi < frames.length; fi++) if (bodyText(frames[fi]).indexOf(q) >= 0) return true;
    return false;
  }

  function hostOf() {
    try { return String(location.hostname || "").replace(/^www\./, ""); } catch (e) { return ""; }
  }

  function read(limit) {
    limit = Math.max(200, Math.min(30000, Number(limit) || 6000));
    collectFrames();
    var parts = [];
    for (var fi = 0; fi < frames.length; fi++) {
      var t = bodyText(frames[fi]).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      if (t) parts.push(frames[fi].key ? "[" + frames[fi].key + "] " + t : t);
    }
    var full = parts.join("\n\n");
    return {
      title: clip(doc.title || "", 120),
      url: String(location && location.href || ""),
      text: full.slice(0, limit),
      length: full.length,
      truncated: full.length > limit,
      frames: frames.length,
      crossOrigin: skippedCrossOrigin,
    };
  }

  function scroll(direction, amount) {
    var dy = Number(amount) || 600;
    if (String(direction || "down").toLowerCase() === "up") dy = -dy;
    try { window.scrollBy(0, dy); } catch (e) {}
    return { ok: true, y: Number(window.scrollY || 0), by: dy };
  }

  function find(selector) {
    collectFrames();
    for (var fi = 0; fi < frames.length; fi++) {
      try {
        if (frames[fi].doc.querySelector(selector))
          return { ok: true, selector: String(selector), frame: frames[fi].key || "" };
      } catch (e) {}
    }
    return { ok: false, selector: String(selector) };
  }

  function highlight(t) {
    ensureMap();
    var el = resolve(t);
    if (!el) return { ok: false };
    var fr = { key: "", host: null, parent: null };
    for (var k in map) if (map[k].el === el) { fr = map[k].fr; break; }
    var r = rectOf(el, fr);
    var vw = 0, vh = 0;
    try { vw = window.innerWidth || 0; vh = window.innerHeight || 0; } catch (e) {}
    return { ok: true, name: label(el), tag: tagName(el), rect: r, vw: vw, vh: vh, frame: fr.key || "" };
  }

  function clearMarks() {
    collectFrames();
    for (var fi = 0; fi < frames.length; fi++) {
      try {
        var all = frames[fi].doc.querySelectorAll("[data-mb-agent-ref]");
        for (var i = 0; i < all.length; i++) all[i].removeAttribute("data-mb-agent-ref");
      } catch (e) {}
    }
    map = {};
    return { ok: true };
  }

  /* ---------- 网络在途计数（就绪探针，不占 CDP 通道） ---------- */
  var net = { pending: 0, lastAt: 0 };
  try {
    if (typeof window.fetch === "function") {
      var origFetch = window.fetch;
      window.fetch = function () {
        net.pending += 1;
        return origFetch.apply(this, arguments).then(
          function (r) { net.pending -= 1; net.lastAt = Date.now(); return r; },
          function (e) { net.pending -= 1; net.lastAt = Date.now(); throw e; },
        );
      };
    }
  } catch (e) {}
  try {
    if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
      var origOpen = XMLHttpRequest.prototype.open;
      var origSend = XMLHttpRequest.prototype.send;
      if (origOpen) XMLHttpRequest.prototype.open = function () { this.__mbNetTracked = true; return origOpen.apply(this, arguments); };
      if (origSend) XMLHttpRequest.prototype.send = function () {
        var self = this;
        if (!self.__mbNetTracked) return origSend.apply(self, arguments);
        net.pending += 1;
        self.addEventListener("loadend", function () { net.pending -= 1; net.lastAt = Date.now(); });
        return origSend.apply(self, arguments);
      };
    }
  } catch (e) {}

  window.__mbAgent = {
    v: V,
    snapshot: snapshot, observe: observe, probe: probe, click: click, type: type,
    read: read, scroll: scroll, find: find, highlight: highlight, resolve: resolve,
    hasText: hasText, net: net,
    clearMarks: clearMarks, count: function () { return Object.keys(map).length; },
    frameCount: function () { collectFrames(); return frames.length; },
  };
})();
`;

/** 生成一次页面方法调用的代码（helpers 已由 actions 单独注入） */
export function pageCall(method, ...args) {
  return (
    "window.__mbAgent." +
    String(method) +
    "(" +
    args.map((a) => JSON.stringify(a ?? null)).join(",") +
    ")"
  );
}
