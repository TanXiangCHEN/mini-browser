/**
 * AI 驾驶模式 · 视觉兜底（P2）
 *
 * 用途：AX 语义树（P1）拿不到或选错时，用截图 + 坐标点击兜底。
 * 真实通道是 Electron WebContents（与 P1 的 AX 同一条 wc.debugger）：
 *   - 取帧：wc.capturePage()（Page.screencastFrame 属于 headless 内核，这里用不上）
 *   - 标注：注入 pointer-events:none 的只读网格，截完立刻移除
 *   - 点击：wc.debugger 的 Input.dispatchMouseEvent 三段事件
 *   - 回读：elementFromPoint + URL/指纹对比，绝不只看 CDP 的 ok:true
 *
 * 设计边界（刻意保持，不要放宽）：
 *  1. 零 Electron import；CDP / 页面执行 / 截图全部由 deps 注入，可纯 Node 自检；
 *  2. 不新增执行入口——clickAt 与 click(ref) 同级，走动作层同一条审计时间线，
 *     不碰桌面写操作的确认闸；
 *  3. 会话按 URL 失效，旧 ref 一律报 VIEW_CHANGED，要求重新 see()，绝不静默点错；
 *  4. 长边缩到 VISION_MAX_EDGE 再回传，AI 给的是缩略图坐标，内部按 imageScale 换算；
 *     换算统一用 imageScale（≈ dpr×zoom 除以缩放比），不从截图高度反推 Y——
 *     真机实测 scaleX=2.5 / scaleY=2.4037，两个轴不相等。
 */
import { fail } from "./failure.mjs";

/** 标注图长边上限：再大就只是在烧 token */
export const VISION_MAX_EDGE = 1024;
export const VISION_REF_PREFIX = "v";
const VISION_REF_RE = /^v\d+$/;
const CAPTURE_RETRIES = 4;

export function isVisionRef(value) {
  return typeof value === "string" && VISION_REF_RE.test(value) && Number(value.slice(1)) > 0;
}

function clip(s, n) {
  return String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
}

/** 只读网格：标出 CSS 像素坐标，pointer-events:none 不改变页面行为 */
export const GRID_SCRIPT = `(() => {
  const old = document.getElementById('__mb_vision_grid');
  if (old) old.remove();
  const o = document.createElement('div');
  o.id = '__mb_vision_grid';
  o.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;pointer-events:none;z-index:99999';
  let h = '';
  for (let x = 0; x < innerWidth; x += 50) {
    h += '<div style="position:absolute;left:' + x + 'px;top:0;width:1px;height:100%;background:rgba(220,30,30,.28)"></div>';
    h += '<span style="position:absolute;left:' + (x + 2) + 'px;top:2px;color:#d00;font:11px monospace;background:#fff9">' + x + '</span>';
  }
  for (let y = 0; y < innerHeight; y += 50) {
    h += '<div style="position:absolute;left:0;top:' + y + 'px;width:100%;height:1px;background:rgba(220,30,30,.28)"></div>';
    h += '<span style="position:absolute;left:2px;top:' + (y + 2) + 'px;color:#d00;font:11px monospace;background:#fff9">' + y + '</span>';
  }
  o.innerHTML = h;
  document.body.appendChild(o);
  return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio };
})()`;

export const REMOVE_GRID_SCRIPT = `(() => {
  const o = document.getElementById('__mb_vision_grid');
  if (o) o.remove();
  return true;
})()`;

/** 读当前视口 + 一个轻量页面指纹（用于发现导航/重排）；含同源 iframe 内文本 */
export const PROBE_SCRIPT = `(() => {
  var t = document.body ? (document.body.innerText || '') : '';
  var frames = 0, more = '';
  try {
    var fs = document.querySelectorAll('iframe');
    for (var i = 0; i < fs.length; i++) {
      var d = null;
      try { d = fs[i].contentDocument || (fs[i].contentWindow && fs[i].contentWindow.document); } catch (e) {}
      if (!d) continue;
      frames++;
      var s = d.body ? (d.body.innerText || '') : '';
      more += s.slice(-80);
    }
  } catch (e) {}
  return {
    w: innerWidth,
    h: innerHeight,
    dpr: devicePixelRatio,
    scrollY: Math.round(scrollY || 0),
    nodes: document.querySelectorAll('*').length,
    url: location.href,
    textLen: t.length + more.length,
    textTail: (t + more).slice(-80),
    frames: frames
  };
})()`;

/**
 * P0：命中 iframe 时按坐标下钻到 contentDocument 再 elementFromPoint，
 * 让视觉回读能验证帧内元素（截图本来就含 iframe，缺的只是回读这一步）。
 * 跨域帧 contentDocument 不可读，返回 frameBlocked:true，不假装命中。
 */
export const HIT_SCRIPT = (x, y) =>
  `(() => {
    var px = ${x}, py = ${y};
    var e = document.elementFromPoint(px, py);
    if (!e) return null;
    var desc = function (el, frame) {
      if (!el) return null;
      return { tag: el.tagName, id: el.id || '', cls: String(el.className || '').slice(0, 80),
        text: (el.textContent || '').trim().slice(0, 40), frame: frame || '' };
    };
    if (String(e.tagName || '').toUpperCase() === 'IFRAME') {
      var d = null;
      try { d = e.contentDocument || (e.contentWindow && e.contentWindow.document); } catch (err) {}
      if (!d) return { tag: 'IFRAME', id: e.id || '', cls: '', text: '', frame: 'blocked', frameBlocked: true };
      var r = e.getBoundingClientRect();
      var inner = d.elementFromPoint ? d.elementFromPoint(px - r.left, py - r.top) : null;
      return desc(inner, 'frame') || desc(e, '');
    }
    return desc(e, '');
  })()`;

/**
 * 缩略图坐标 → CDP(CSS) 坐标。纯函数，便于单测。
 * geometry = { imageScale, cssW, cssH, scale, imageW, imageH, dpr, zoom }
 */
export function toCdpPoint(imageX, imageY, geometry) {
  const s = Number(geometry?.imageScale);
  if (!Number.isFinite(s) || s <= 0)
    throw fail("VISION_UNAVAILABLE", "没有可用的截图几何参数，请先 see()");
  const x = Number(imageX);
  const y = Number(imageY);
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw fail("PICK_OUT_OF_VIEWPORT", "选点坐标必须是数字", { action: "see" });
  const cssX = x / s;
  const cssY = y / s;
  const w = Number(geometry.cssW);
  const h = Number(geometry.cssH);
  if (Number.isFinite(w) && Number.isFinite(h) && (cssX < 0 || cssY < 0 || cssX > w || cssY > h)) {
    throw fail(
      "PICK_OUT_OF_VIEWPORT",
      "这个点不在当前视口内（" + Math.round(cssX) + "," + Math.round(cssY) + "）",
      { action: "see" },
    );
  }
  return { x: Number(cssX.toFixed(2)), y: Number(cssY.toFixed(2)) };
}

/** 命中元素看起来是不是遮挡层（真机 overlay 场景的 id=com 是 veil） */
export function looksBlocked(hit) {
  if (!hit) return true;
  const s = [hit.id, hit.tag, hit.cls].join(" ").toLowerCase();
  return /veil|overlay|mask|shade|backdrop|遮罩/.test(s);
}

/** 页面指纹变了 = 截图之后布局/页面已经变了，旧坐标不能直接信 */
export function fingerprintChanged(a, b) {
  if (!a || !b) return false;
  // 只看结构/位置，不含文本：点击改一个字的文本不应该被误判成"布局已变"。
  return (
    String(a.url) !== String(b.url) ||
    Number(a.scrollY) !== Number(b.scrollY) ||
    Number(a.nodes) !== Number(b.nodes)
  );
}

/** 点击前后的可见文本证据：按钮点中后常见的是文本变了，命中元素签名未必变 */
export function readbackChanged(a, b) {
  if (!a || !b) return false;
  return Number(a.textLen) !== Number(b.textLen) || String(a.textTail) !== String(b.textTail);
}

/**
 * 创建视觉会话。deps：
 *   send(method, params)  CDP 命令（负责 attach）
 *   execute(code)         页面执行（注入网格 / 读探针 / 读命中元素）
 *   capture({maxEdge})    截图，返回 { dataURL, width, height, origW, origH }
 *   url() / zoom()        当前地址 / 缩放系数
 */
export function createVisionSession(deps = {}) {
  const send = typeof deps.send === "function" ? deps.send : null;
  const execute = typeof deps.execute === "function" ? deps.execute : null;
  const capture = typeof deps.capture === "function" ? deps.capture : null;
  const urlOf = typeof deps.url === "function" ? deps.url : () => "";
  const zoomOf = typeof deps.zoom === "function" ? deps.zoom : () => 1;
  let cache = null; // { url, ref, geometry, fp }
  let seq = 0;

  function invalidate() {
    cache = null;
  }

  function fresh() {
    if (!cache) return null;
    if (String(urlOf()) !== cache.url) {
      invalidate();
      return null;
    }
    return cache;
  }

  /** 取一张带网格的缩略图 + 几何参数，并开启一个坐标会话 */
  async function see({ maxEdge = VISION_MAX_EDGE } = {}) {
    if (!send || !execute || !capture)
      throw fail("VISION_UNAVAILABLE", "视觉通道未接线到当前视图", { action: "observe" });
    let grid = null;
    try {
      grid = await execute(GRID_SCRIPT);
    } catch (e) {
      throw fail("VISION_UNAVAILABLE", "无法给页面叠加标注网格：" + clip(e?.message || e, 60), {
        action: "observe",
      });
    }
    let shot;
    try {
      // 两帧之后截图，确保 overlay 已合成
      await execute(
        "new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))",
      );
      shot = await capture({ maxEdge: Number(maxEdge) || VISION_MAX_EDGE });
    } catch (e) {
      throw fail("VISION_UNAVAILABLE", "截图失败：" + clip(e?.message || e, 60), {
        action: "observe",
      });
    } finally {
      await execute(REMOVE_GRID_SCRIPT).catch(() => false);
    }
    if (!shot?.dataURL)
      throw fail("VISION_UNAVAILABLE", "截图是空的，请确认页面可见", { action: "observe" });

    const cssW = Number(grid?.w) || Number(shot.cssW) || 0;
    const cssH = Number(grid?.h) || Number(shot.cssH) || 0;
    const dpr = Number(grid?.dpr) || 1;
    const zoom = Number(zoomOf()) || 1;
    const imageW = Number(shot.width) || 0;
    const imageH = Number(shot.height) || 0;
    // 统一用缩略图宽 / CSS 宽换算两个轴；不从 imageH/cssH 反推 Y。
    const imageScale = cssW > 0 && imageW > 0 ? imageW / cssW : dpr * zoom;
    let fp = null;
    try {
      fp = await execute(PROBE_SCRIPT);
    } catch {
      fp = null;
    }
    seq += 1;
    const ref = VISION_REF_PREFIX + seq;
    cache = {
      url: String(urlOf()),
      ref,
      fp,
      geometry: {
        cssW,
        cssH,
        dpr,
        zoom,
        scale: Number((dpr * zoom).toFixed(4)),
        imageW,
        imageH,
        origW: Number(shot.origW) || imageW,
        origH: Number(shot.origH) || imageH,
        imageScale: Number(imageScale.toFixed(4)),
      },
    };
    return {
      ok: true,
      ref,
      image: shot.dataURL,
      w: imageW,
      h: imageH,
      geometry: cache.geometry,
      note: "图上红色网格标的是 CSS 像素坐标；请按图像像素给出目标中心 (x,y)，clickAt 会自己换算",
    };
  }

  async function hitAt(point) {
    if (!execute) return null;
    try {
      return await execute(HIT_SCRIPT(point.x, point.y));
    } catch {
      return null;
    }
  }

  /** 按缩略图坐标（或显式 css 坐标）点击，并回读验证 */
  async function clickAt({ ref, x, y, source = "image" } = {}) {
    const c = fresh();
    if (!c) throw fail("VIEW_CHANGED", "截图会话已失效，请重新 see()", { action: "see" });
    if (ref !== undefined && ref !== null && String(ref) !== c.ref)
      throw fail("VIEW_CHANGED", "这个截图编号已过期，请重新 see()", { action: "see" });
    if (!send) throw fail("VISION_UNAVAILABLE", "当前视图没有可用的 CDP 调试通道");

    const point =
      String(source) === "css"
        ? toCdpPoint(
            Number(x) * c.geometry.imageScale,
            Number(y) * c.geometry.imageScale,
            c.geometry,
          )
        : toCdpPoint(x, y, c.geometry);

    const before = await hitAt(point);
    if (looksBlocked(before))
      throw fail("PICK_OCCLUDED", "这个位置被遮挡层盖住或点空了，请重新看看页面", {
        action: "see",
      });

    const nowFp = await execute(PROBE_SCRIPT).catch(() => null);
    const stale = fingerprintChanged(c.fp, nowFp);

    try {
      if (typeof send === "function") {
        if (typeof deps.attach === "function") await deps.attach();
        await send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: point.x,
          y: point.y,
          button: "none",
          buttons: 0,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: point.x,
          y: point.y,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: point.x,
          y: point.y,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
      }
    } catch (e) {
      throw fail("VISION_UNAVAILABLE", "坐标点击没有发出去：" + clip(e?.message || e, 60), {
        action: "see",
      });
    }

    // 回读：不能只看 CDP 的 ok:true。命中变化 / 文本变化 / URL 变化都算证据。
    const after = await hitAt(point);
    const afterFp = await execute(PROBE_SCRIPT).catch(() => null);
    const navigated = String(afterFp?.url || "") !== String(nowFp?.url || "");
    const textChanged = readbackChanged(nowFp, afterFp);
    const hitChanged =
      before && after
        ? [before.tag, before.id, before.cls, before.text].join("|") !==
          [after.tag, after.id, after.cls, after.text].join("|")
        : false;
    const evidence = [
      navigated ? "url" : null,
      textChanged ? "text" : null,
      hitChanged ? "element" : null,
    ].filter(Boolean);
    // 页面 navigation 会销毁执行上下文，返回时只能给已有证据，不假装读到了什么。
    return {
      ok: true,
      ref: c.ref,
      source: String(source) === "css" ? "css" : "image",
      pick: { x, y },
      point,
      hit: before,
      after,
      navigated,
      textChanged,
      hitChanged,
      evidence,
      staleBeforeClick: stale,
      // 明确告诉 AI 有没有可验证的变化；没变化不等于失败，但不允许当成"已证明生效"。
      verified: evidence.length > 0,
    };
  }

  return { see, clickAt, invalidate, isFresh: () => !!fresh() };
}

/**
 * 从 Electron WebContents 构造视觉会话（真实接线，零 Electron import）。
 * debugger 由 attach 回调懒附加，复用已有 attach，绝不 detach。
 */
export function createVisionFromWc(wc) {
  if (!wc || typeof wc.executeJavaScript !== "function" || typeof wc.capturePage !== "function") {
    throw fail("VISION_UNAVAILABLE", "当前视图不支持截图", { action: "observe" });
  }
  const dbg = wc?.debugger;
  const send = async (method, params) => {
    if (!dbg || typeof dbg.sendCommand !== "function") throw new Error("当前视图没有 CDP 调试通道");
    return dbg.sendCommand(method, params || {});
  };
  const attach = async () => {
    if (!dbg) return;
    try {
      if (
        typeof dbg.isAttached === "function" &&
        !dbg.isAttached() &&
        typeof dbg.attach === "function"
      )
        dbg.attach("1.3");
    } catch {
      // 已经被别的模块 attach 时继续复用，不打断对方
    }
  };
  const capture = async ({ maxEdge = VISION_MAX_EDGE } = {}) => {
    let last = null;
    for (let i = 0; i < CAPTURE_RETRIES; i += 1) {
      try {
        const img = await wc.capturePage();
        const size = img.getSize();
        const edge = Math.max(size.width, size.height);
        const ratio = edge > maxEdge ? maxEdge / edge : 1;
        const out =
          ratio < 1 && typeof img.resize === "function"
            ? img.resize({
                width: Math.max(1, Math.round(size.width * ratio)),
                height: Math.max(1, Math.round(size.height * ratio)),
              })
            : img;
        const outSize = out.getSize ? out.getSize() : { width: size.width, height: size.height };
        const dataURL =
          typeof out.toDataURL === "function"
            ? out.toDataURL({ type: "jpeg", quality: 65 })
            : out.toDataURL();
        if (!dataURL || dataURL.length < 100)
          throw new Error("截图数据过小：" + (dataURL ? dataURL.length : 0));
        return {
          dataURL,
          width: outSize.width,
          height: outSize.height,
          origW: size.width,
          origH: size.height,
        };
      } catch (e) {
        last = e;
        if (i < CAPTURE_RETRIES - 1) await new Promise((r) => setTimeout(r, 180 + i * 180));
      }
    }
    throw last || new Error("截图失败");
  };
  return createVisionSession({
    send,
    attach,
    execute: (code) => wc.executeJavaScript(code),
    capture,
    url: () => (typeof wc.getURL === "function" ? wc.getURL() : ""),
    zoom: () => (typeof wc.getZoomFactor === "function" ? wc.getZoomFactor() : 1),
  });
}
