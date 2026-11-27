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

  /* ---------- observe：snapshot 的紧凑版（给 AI 读，省 token） ----------
     为什么另外造一个而不是改 snapshot：
       snapshot 每项 {ref, tag, name, sensitive} + 顶层 hint，60 项约 3774 字节；
       observe 把它压成一行 "1 按钮 登录|2 输入框 搜索"，同 60 项约 1030 字节。
     语义完全一致（编号同一套 map），只是输出形态不同。
     增量：只回上次之后新增的项，放在 new 里——AI 连续操作时不必重读整页。 */
  var lastSet = null;

  function observe(limit, from, delta) {
    limit = Math.max(1, Math.min(150, Number(limit) || 60));
    from = Math.max(1, Number(from) || 1);
    map = {};
    var items = [];
    var nodes = [];
    try { nodes = Array.prototype.slice.call(doc.querySelectorAll(${JSON.stringify(SEL)})); } catch (e) { nodes = []; }
    // 视口优先：AI 通常只关心眼前能点的东西，屏幕外的排到后面
    var vh = 0;
    try { vh = window.innerHeight || 800; } catch (e) {}
    var vis = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el || !visible(el)) continue;
      var top = 0;
      try { top = el.getBoundingClientRect().top; } catch (e) {}
      vis.push({ el: el, inView: top >= -vh && top <= vh });
    }
    vis.sort(function (a, b) { return (b.inView ? 1 : 0) - (a.inView ? 1 : 0); });

    var n = 0, total = 0;
    for (var j = 0; j < vis.length; j++) {
      var node = vis[j].el;
      total += 1;
      n += 1;
      map[String(n)] = node;
      mark(node, n);
      if (n < from || items.length >= limit) continue;
      var sec = sensitive(node);
      // 用 | 分隔、省略字段名：省掉的就是「ref/tag/name」这些重复的键
      items.push(n + " " + tagName(node) + " " + label(node) + (sec ? " !" : ""));
    }

    var sig = [];
    for (var k = 0; k < items.length; k++) sig.push(items[k]);
    var added = [];
    if (lastSet) {
      for (var m = 0; m < items.length; m++) {
        if (lastSet.indexOf(items[m]) === -1) added.push(items[m]);
      }
    }
    var setNow = sig.slice();

    var out = {
      p: clip((doc.title || "") + " · " + hostOf(), 70),
      n: total,
      i: items.join("|")
    };
    if (lastSet && (delta || added.length)) out.new = added.join("|");
    if (items.length < total) out.more = total - items.length;
    if (total === 0) out.i = "（没有可点的元素，可能是纯文页或还没加载完）";
    lastSet = setNow;
    return out;
  }

  /* ---------- probe：只取 4 个数的轻量页面指纹 ----------
     用来判断「这一步到底成没成」：ok:true 只代表代码没抛错，
     真正该看的是 URL/标题/元素数/有没有报错文案变了。
     刻意不遍历可点元素（那是 snapshot 的活），长页面上也只要几毫秒。 */
  function probe() {
    var url = "", title = "", n = 0, err = "";
    try { url = String(location.pathname || "") + String(location.search || ""); } catch (e) {}
    try { title = clip(doc.title || "", 60); } catch (e) {}
    try {
      var nodes = doc.querySelectorAll(${JSON.stringify(SEL)});
      for (var i = 0; i < nodes.length; i++) if (visible(nodes[i])) n += 1;
    } catch (e) {}
    try {
      // 只认「当前可见的」错误提示，避免命中模板里的隐藏节点
      var errs = doc.querySelectorAll("[role=alert], .error, .error-message, [aria-live=assertive]");
      for (var j = 0; j < errs.length && j < 3; j++) {
        if (!visible(errs[j])) continue;
        var t = String(errs[j].innerText || errs[j].textContent || "").trim();
        if (t) { err = clip(t, 60); break; }
      }
    } catch (e) {}
    return { u: url, t: title, n: n, err: err };
  }

  function hostOf() {
    try { return String(location.hostname || "").replace(/^www\./, ""); } catch (e) { return ""; }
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
    var vw = 0, vh = 0;
    try { vw = window.innerWidth || 0; vh = window.innerHeight || 0; } catch (e) {}
    return { ok: true, name: label(el), tag: tagName(el), rect: r, vw: vw, vh: vh };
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
    v: V, snapshot: snapshot, observe: observe, probe: probe, click: click, type: type, read: read,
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
