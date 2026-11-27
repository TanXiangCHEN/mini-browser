/**
 * AI 驾驶模式 · 页面内可见 HUD
 *
 * 浏览器外壳的 UI 层会被 WebContentsView（原生图层）盖住，所以「AI 正在做什么」
 * 除了顶栏播报，还要在网页里自己浮一张卡片 + 把目标元素圈出来 + 画一个虚拟光标。
 *
 * 本文件导出一个自包含脚本字符串，由主进程经 webContents.executeJavaScript 注入。
 * 约束：
 *  - 不用 <style> 标签、不用 innerHTML 拼接样式（很多站点 CSP 会拦）；
 *  - 全部用 CSSOM 的 el.style.* 赋值，文字用 textContent（杜绝注入）；
 *  - 幂等：重复注入不会叠加 DOM；页面导航后重新注入即可；
 *  - pointer-events:none，绝不挡住人或 AI 的点击。
 */
export const HUD_VERSION = 1;

export const HUD_SOURCE = String.raw`
(function () {
  if (window.__mbAgentHud && window.__mbAgentHud.v === 1) return;
  var doc = document;
  if (!doc || !doc.body) return;

  var box = doc.createElement("div");
  var dot = doc.createElement("span");
  var head = doc.createElement("div");
  var step = doc.createElement("span");
  var clock = doc.createElement("span");
  var title = doc.createElement("div");
  var detail = doc.createElement("div");
  var foot = doc.createElement("div");
  var cursor = doc.createElement("div");

  function css(el, o) { for (var k in o) { try { el.style[k] = o[k]; } catch (e) {} } }

  css(box, {
    position: "fixed", right: "18px", top: "18px", zIndex: "2147483647",
    maxWidth: "360px", minWidth: "230px", padding: "13px 15px 12px",
    borderRadius: "14px", border: "1px solid rgba(125,170,255,.42)",
    background: "rgba(16,21,30,.93)", color: "#eef4ff",
    boxShadow: "0 14px 42px rgba(0,0,0,.42), 0 0 0 1px rgba(255,255,255,.04) inset",
    backdropFilter: "blur(12px)", fontFamily: "system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif",
    pointerEvents: "none", opacity: "0", transform: "translateY(-8px)",
    transition: "opacity .22s ease, transform .22s ease, border-color .22s ease"
  });
  css(head, { display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", letterSpacing: ".08em", color: "#9fb6d6", marginBottom: "8px" });
  css(dot, { width: "8px", height: "8px", borderRadius: "50%", background: "#4da3ff", display: "inline-block", boxShadow: "0 0 0 0 rgba(77,163,255,.7)", animation: "none" });
  css(step, { marginLeft: "auto", color: "#7f93ad", letterSpacing: "0", fontSize: "11px" });
  /* 计时：长动作（wait / 等页面）期间画面是静止的，没有它就像卡死 */
  css(clock, { color: "#6f829c", fontSize: "11px", fontVariantNumeric: "tabular-nums", marginLeft: "8px" });
  css(title, { fontSize: "15px", lineHeight: "1.45", fontWeight: "600", color: "#f2f7ff", wordBreak: "break-word" });
  css(detail, { fontSize: "11.5px", lineHeight: "1.5", color: "#93a6c0", marginTop: "5px", wordBreak: "break-all", display: "none" });
  css(foot, { fontSize: "10.5px", lineHeight: "1.4", color: "#6f829c", marginTop: "9px", paddingTop: "8px", borderTop: "1px solid rgba(255,255,255,.09)" });
  css(cursor, {
    position: "fixed", zIndex: "2147483646", width: "26px", height: "26px",
    borderRadius: "50%", border: "2px solid #4da3ff", background: "rgba(77,163,255,.16)",
    boxShadow: "0 0 18px rgba(77,163,255,.75)", pointerEvents: "none",
    left: "-100px", top: "-100px", opacity: "0",
    transition: "left .28s ease, top .28s ease, opacity .2s ease", display: "none"
  });

  head.appendChild(dot);
  head.appendChild(doc.createTextNode("AI 正在操作这个浏览器"));
  head.appendChild(step);
  head.appendChild(clock);
  foot.textContent = "每一步都记在浏览器里 · 想自己来，点顶部「我来接管」";
  box.appendChild(head);
  box.appendChild(title);
  box.appendChild(detail);
  box.appendChild(foot);
  doc.body.appendChild(box);
  doc.body.appendChild(cursor);

  var marked = null, savedOutline = "", savedShadow = "", timer = null, blinkTimer = null;

  function pulse(on) {
    if (blinkTimer) { clearInterval(blinkTimer); blinkTimer = null; }
    if (!on) { css(dot, { boxShadow: "0 0 0 0 rgba(77,163,255,0)" }); return; }
    var grow = false;
    blinkTimer = setInterval(function () {
      grow = !grow;
      css(dot, { boxShadow: grow ? "0 0 0 6px rgba(77,163,255,.18)" : "0 0 0 0 rgba(77,163,255,.55)" });
    }, 700);
  }

  function clearMark() {
    if (marked && marked.isConnected !== false) {
      try { marked.style.outline = savedOutline; marked.style.boxShadow = savedShadow; } catch (e) {}
    }
    marked = null;
    css(cursor, { opacity: "0", display: "none" });
  }

  function resolve(t) {
    if (!t) return null;
    try {
      if (window.__mbAgent && typeof window.__mbAgent.resolve === "function") {
        var el = window.__mbAgent.resolve(t);
        if (el) return el;
      }
      if (typeof t === "object" && t.selector) return doc.querySelector(t.selector);
      if (typeof t === "string" && /^[.#\[]/.test(t)) return doc.querySelector(t);
    } catch (e) {}
    return null;
  }

  function highlight(t) {
    var el = resolve(t);
    if (!el) return false;
    clearMark();
    marked = el;
    try {
      savedOutline = el.style.outline || "";
      savedShadow = el.style.boxShadow || "";
      css(el, { outline: "3px solid #4da3ff", boxShadow: "0 0 22px rgba(77,163,255,.55)" });
      var r = el.getBoundingClientRect();
      css(cursor, { left: (r.left + r.width / 2 - 13) + "px", top: (r.top + r.height / 2 - 13) + "px", opacity: "1", display: "block" });
      if (timer) clearTimeout(timer);
      timer = setTimeout(clearMark, 3200);
      return true;
    } catch (e) { return false; }
  }

  function show(p) {
    p = p || {};
    if (p.enabled === false) { hide(); return; }
    var st = p.status || "running";
    var color = st === "done" ? "#2ee6b6" : st === "error" ? "#ff6b6b" : "#4da3ff";
    css(box, { opacity: "1", transform: "translateY(0)", borderColor: st === "done" ? "rgba(46,230,182,.5)" : st === "error" ? "rgba(255,107,107,.55)" : "rgba(125,170,255,.42)" });
    css(dot, { background: color });
    step.textContent = p.step || "";
    title.textContent = p.title || "AI 正在待命";
    if (p.detail) { detail.textContent = String(p.detail); css(detail, { display: "block" }); }
    else css(detail, { display: "none" });
    pulse(st === "running");
    if (p.highlight) highlight(p.highlight);
    // 只有「正在做」才显示计时；完成/出错立刻停表，避免数字继续爬
    if (timer2) { clearInterval(timer2); timer2 = null; }
    if (st === "running" && p.at) {
      tickClock(p.at);
      timer2 = setInterval(function () { tickClock(p.at); }, 200);
    } else {
      clock.textContent = "";
    }
  }

  var timer2 = null;
  function tickClock(startAt) {
    var sec = Math.max(0, (Date.now() - startAt) / 1000);
    clock.textContent = sec < 1 ? "" : sec.toFixed(1) + "s";
  }

  function hide() {
    css(box, { opacity: "0", transform: "translateY(-8px)" });
    pulse(false);
    if (timer2) { clearInterval(timer2); timer2 = null; }
    clock.textContent = "";
    clearMark();
  }

  window.__mbAgentHud = {
    v: 1, show: show, hide: hide, highlight: highlight, clearMark: clearMark,
    // 只读测试钩子：让自检能断言「计时到底有没有在跑」，不额外暴露能力
    clockText: function () { return clock.textContent; },
    destroy: function () {
      if (timer) clearTimeout(timer);
      if (timer2) { clearInterval(timer2); timer2 = null; }
      pulse(false);
      clearMark();
      try { box.remove(); cursor.remove(); } catch (e) {}
      delete window.__mbAgentHud;
    }
  };
})();
`;

/** 生成一段「在页面里调用 HUD 方法」的代码（主进程用） */
export function hudCall(method, payload) {
  return (
    "(() => { if (!window.__mbAgentHud) return null; return window.__mbAgentHud." +
    String(method) +
    "(" +
    JSON.stringify(payload ?? null) +
    "); })()"
  );
}
