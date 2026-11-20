/**
 * AI 驾驶模式 · 页面动作助手
 *
 * 注入到 WebContentsView 的页面里，给外部 AI 提供一套「不用懂 DOM」的操作原语：
 * snapshot() 把按钮/链接/输入框列成 [1][2][3] 的中文清单，
 * click(3) / type(3, "文字") 直接按编号操作。
 *
 * 与 hud.mjs 一样是自包含脚本字符串：无外部依赖、幂等、可在 Node vm 里测。
 * 所有返回值都是可序列化的普通对象（主进程 executeJavaScript 要结构化克隆）。
 */
export const PAGE_HELPERS_VERSION = 1;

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
  if (window.__mbAgent && window.__mbAgent.v === 1) return;
  var doc = document;
  var map = {};
  var V = 1;

  function clip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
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

  function snapshot(limit) {
    limit = Math.max(1, Math.min(150, Number(limit) || 60));
    map = {};
    var items = [];
    var nodes = [];
    try { nodes = Array.prototype.slice.call(doc.querySelectorAll(${JSON.stringify(SEL)})); } catch (e) { nodes = []; }
    var n = 0;
    for (var i = 0; i < nodes.length && n < limit; i++) {
      var el = nodes[i];
      if (!el || !visible(el)) continue;
      n += 1;
      map[String(n)] = el;
      mark(el, n);
      items.push({ ref: n, tag: tagName(el), name: label(el), sensitive: sensitive(el) });
    }
    return {
      title: clip(doc.title || "", 120),
      url: String(location && location.href || ""),
      items: items,
      count: items.length,
      hint: "用编号调用 click / type；例如 click(3) 或 type(3, \"文字\")"
    };
  }

  function byText(text) {
    var q = String(text || "").trim().toLowerCase();
    if (!q) return null;
    for (var k in map) {
      if (String(label(map[k])).toLowerCase().indexOf(q) >= 0) return map[k];
    }
    try {
      var all = Array.prototype.slice.call(doc.querySelectorAll("a,button,input,span,div,[role=button]")).slice(0, 1200);
      for (var i = 0; i < all.length; i++) {
        var t = String(all[i].innerText || all[i].textContent || "").trim().toLowerCase();
        if (t && t.length < 80 && t.indexOf(q) >= 0) return all[i];
      }
    } catch (e) {}
    return null;
  }

  function resolve(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === "object") {
      if (t.ref !== undefined && t.ref !== null) return resolve(t.ref);
      if (t.selector) { try { return doc.querySelector(t.selector); } catch (e) { return null; } }
      if (t.text) return byText(t.text);
      return null;
    }
    if (typeof t === "number" || (typeof t === "string" && /^\d+$/.test(t))) {
      var hit = map[String(t)];
      if (hit && hit.isConnected !== false) return hit;
      try { return doc.querySelector("[data-mb-agent-ref=\"" + t + "\"]"); } catch (e) { return null; }
    }
    if (typeof t === "string") {
      if (/^[.#\[]/.test(t)) { try { return doc.querySelector(t); } catch (e) { return null; } }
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
    return { ok: true, ref: t, tag: tagName(el), name: label(el), sensitive: sensitive(el) };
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

  function read(limit) {
    limit = Math.max(200, Math.min(30000, Number(limit) || 6000));
    var t = "";
    try { t = String(doc.body && doc.body.innerText || doc.body && doc.body.textContent || ""); } catch (e) {}
    t = t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    return { title: clip(doc.title || "", 120), url: String(location && location.href || ""), text: t.slice(0, limit), length: t.length, truncated: t.length > limit };
  }

  function scroll(direction, amount) {
    var dy = Number(amount) || 600;
    if (String(direction || "down").toLowerCase() === "up") dy = -dy;
    try { window.scrollBy(0, dy); } catch (e) {}
    return { ok: true, y: Number(window.scrollY || 0), by: dy };
  }

  function find(selector) {
    try { return { ok: !!doc.querySelector(selector), selector: String(selector) }; }
    catch (e) { return { ok: false, selector: String(selector) }; }
  }

  function highlight(t) {
    ensureMap();
    var el = resolve(t);
    if (!el) return { ok: false };
    var r = { left: 0, top: 0, width: 0, height: 0 };
    try { r = el.getBoundingClientRect(); } catch (e) {}
    return { ok: true, name: label(el), tag: tagName(el), rect: r };
  }

  function clearMarks() {
    try {
      var all = doc.querySelectorAll("[data-mb-agent-ref]");
      for (var i = 0; i < all.length; i++) all[i].removeAttribute("data-mb-agent-ref");
    } catch (e) {}
    map = {};
    return { ok: true };
  }

  window.__mbAgent = {
    v: V, snapshot: snapshot, click: click, type: type, read: read,
    scroll: scroll, find: find, highlight: highlight, resolve: resolve,
    clearMarks: clearMarks, count: function () { return Object.keys(map).length; }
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
