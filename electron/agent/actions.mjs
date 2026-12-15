/**
 * AI 驾驶模式 · 动作执行层
 *
 * 只负责「把一个机器动作落到实处」：导航走 UI 的标签/历史逻辑，页面操作走
 * webContents.executeJavaScript + 注入的页面助手，按键走 Chromium 原生输入事件。
 * 记账（人话 / 时间线 / 状态）全部由 bridge 负责，这里通过 ctx.refine / ctx.hud
 * 把「实际点到了什么」回传给播报层，让围观的人看到的是准确的人话。
 */
import { PAGE_HELPERS_SOURCE, PAGE_HELPERS_VERSION, pageCall } from "./page.mjs";
import { ACTION_NAMES, clip, hostLabel } from "./language.mjs";
import { fail } from "./failure.mjs";
import { createAxFromWc, isAxRef } from "./ax.mjs";
import { createVisionFromWc } from "./vision.mjs";

const KEY_MAP = {
  enter: { keyCode: "Return", text: "\r" },
  return: { keyCode: "Return", text: "\r" },
  tab: { keyCode: "Tab", text: "\t" },
  escape: { keyCode: "Escape" },
  esc: { keyCode: "Escape" },
  backspace: { keyCode: "Backspace" },
  delete: { keyCode: "Delete" },
  space: { keyCode: "Space", text: " " },
  arrowup: { keyCode: "Up" },
  arrowdown: { keyCode: "Down" },
  arrowleft: { keyCode: "Left" },
  arrowright: { keyCode: "Right" },
  home: { keyCode: "Home" },
  end: { keyCode: "End" },
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
}

/**
 * P1 就绪判定（纯函数，便于单测）：给定条件与当前观测事实，判断是否就绪。
 * 条件 AND 关系；任一不满足返回卡住的原因串，全部满足返回 null。
 *
 * facts 形态：
 *   { n: 可见可点元素数, textSeen: hasText 结果, selectorSeen: find 结果,
 *     pending: 在途请求数, fingerprint: probe.h, err: 可见错误文案 }
 * until 支持：nodes / text / selector / stable / networkIdle；不含 err（错误单独作 blocked 返回）。
 */
export function readyReason(until = {}, facts = {}) {
  const cond = until && typeof until === "object" ? until : {};
  const n = Number(facts?.n) || 0;
  if (cond.nodes !== undefined && n < Number(cond.nodes)) return `nodes<${cond.nodes}(${n})`;
  if (cond.text && facts?.textSeen === false) return `text:${cond.text}`;
  if (cond.selector && facts?.selectorSeen === false) return `selector:${cond.selector}`;
  if (cond.networkIdle && (Number(facts?.pending) || 0) > 0)
    return `networkIdle(${facts.pending})`;
  return null;
}

/** 指纹是否连续 stable 轮一致（纯函数） */
export function isStable(history, stable) {
  const need = Math.max(1, Number(stable) || 1);
  const h = Array.isArray(history) ? history.slice(-need) : [];
  return h.length === need && h.every((v) => v === h[0]);
}

/** 网址 / 搜索词 → 可导航 URL；协议白名单仍由主进程 canNavigate 最终把关 */
export function normalizeAgentUrl(input) {
  const s = String(input ?? "").trim();
  if (!s) throw new Error("没给网址");
  if (/^(https?:\/\/|view-source:https?:\/\/|about:blank)/i.test(s)) return s;
  if (!/\s/.test(s) && /^[\w-]+(\.[\w-]+)+/.test(s)) return "https://" + s;
  return "https://www.bing.com/search?q=" + encodeURIComponent(s);
}

/** 帧内数字 ref（f1:2）同样必须保留字符串形态，不能被 Number() 吃掉 */
function isFrameRef(v) {
  return typeof v === "string" && /^f\d+(\.f\d+)*:\d+$/.test(v);
}

export function targetOf(p = {}) {
  // 角色 ref（e1/e2…）与帧内 ref（f1:2…）都必须保留字符串形态，不能 Number() 成 NaN；
  // 纯数字 ref 仍转数字，保持旧调用方完全兼容。
  if (isAxRef(p.ref) || isFrameRef(p.ref)) return p.ref;
  if (isAxRef(p.target) || isFrameRef(p.target)) return p.target;
  if (p.ref !== undefined && p.ref !== null) {
    return isFrameRef(p.ref) ? p.ref : Number(p.ref);
  }
  if (p.text !== undefined && p.text !== null) return { text: String(p.text) };
  if (p.selector !== undefined && p.selector !== null) return { selector: String(p.selector) };
  if (typeof p.target === "number" || typeof p.target === "string") return p.target;
  throw new Error("没说明要点哪里：请给 ref（snapshot 的编号）、text 或 selector");
}

export function createAgentActions(deps = {}) {
  const stepDelay = Number.isFinite(Number(deps.stepDelay)) ? Number(deps.stepDelay) : 300;
  // AI 接线：受控桌面适配器由主进程懒注入。未接线时明确报「未接线」，
  // 而不是回退到任何绕过确认/审计的直连 UIA 调用。
  const desktop = () => {
    if (typeof deps.desktopAgent !== "function") {
      throw new Error("桌面能力未接线到 AI 动作层");
    }
    const agent = deps.desktopAgent();
    if (!agent) throw new Error("桌面能力未就绪（受控控制器未加载）");
    return agent;
  };
  // 学术能力由主进程懒注入（setupScholar 在动作层创建之后才初始化）。
  // 同桌面能力：未接线时明确报错，绝不回退到任何绕过隐私门/确认闸的直连调用。
  const scholar = () => {
    if (typeof deps.scholarService !== "function") {
      throw new Error("学术能力未接线到 AI 动作层");
    }
    const svc = deps.scholarService();
    if (!svc) throw new Error("学术能力未就绪（学术工作台未加载）");
    return svc;
  };
  // AX 语义树会话按 webContents 缓存（导航由 session 自己按 URL 失效）。
  // deps.axSession 可注入假会话供纯 Node 自检，真机默认从 wc.debugger 构造。
  const axCache = new WeakMap();
  const axOf = (wc) => {
    if (typeof deps.axSession === "function") {
      const injected = deps.axSession(wc);
      if (injected) return injected;
    }
    let s = axCache.get(wc);
    if (!s) {
      s = createAxFromWc(wc);
      axCache.set(wc, s);
    }
    return s;
  };

  // P2 视觉会话按 webContents 缓存（导航由会话自己按 URL 失效）。
  // deps.visionSession 可注入假会话供纯 Node 自检，真机默认从 wc 构造。
  const visionCache = new WeakMap();
  const visionOf = (wc) => {
    if (typeof deps.visionSession === "function") {
      const injected = deps.visionSession(wc);
      if (injected) return injected;
    }
    let s = visionCache.get(wc);
    if (!s) {
      s = createVisionFromWc(wc);
      visionCache.set(wc, s);
    }
    return s;
  };
  const isVisionFailure = (e) =>
    e &&
    ["VISION_UNAVAILABLE", "PICK_OUT_OF_VIEWPORT", "PICK_OCCLUDED", "VIEW_CHANGED"].includes(
      e.code,
    );

  async function inject(wc) {
    const has = await wc
      .executeJavaScript("!!(window.__mbAgent && window.__mbAgent.v === " + PAGE_HELPERS_VERSION + ")")
      .catch(() => false);
    if (!has) await wc.executeJavaScript(PAGE_HELPERS_SOURCE);
  }

  async function call(wc, method, ...args) {
    await inject(wc);
    return await wc.executeJavaScript(pageCall(method, ...args), true);
  }

  function activeWc() {
    const wc = deps.activeWc?.();
    return wc && !wc.isDestroyed() ? wc : null;
  }

  function needWc() {
    const wc = activeWc();
    if (!wc)
      throw fail("NO_PAGE", "当前没有打开网页，请先 goto 打开一个页面", {
        action: "goto",
        url: "https://www.bing.com",
      });
    return wc;
  }

  /** 页面是否正在跳转：正在加载时，找不到元素十有八九是"还没到"而不是"不存在" */
  function isLoading(wc) {
    try {
      return !!wc && !wc.isDestroyed() && wc.isLoading();
    } catch {
      return false;
    }
  }

  async function waitForWc(tabId, ms = 5000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const wc = deps.wcFor?.(tabId) || activeWc();
      if (wc && !wc.isDestroyed()) return wc;
      await sleep(60);
    }
    return activeWc();
  }

  function waitLoad(wc, ms = 8000) {
    if (!wc || !wc.isLoading()) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        wc.removeListener("did-stop-loading", finish);
        wc.removeListener("did-fail-load", finish);
        resolve();
      };
      const t = setTimeout(finish, ms);
      wc.on("did-stop-loading", finish);
      wc.on("did-fail-load", finish);
    });
  }

  /** 动作前后各取一次轻量指纹，算出「页面变了什么」——给 UI 看，也给 AI 判断成没成 */
  async function snapshotProbe(wc) {
    if (!wc) return null;
    try {
      return await call(wc, "probe");
    } catch {
      return null;
    }
  }

  /** 把前后两次指纹压成一句人话（只在真有变化时返回，避免每条都写"无变化"） */
  function diffProbe(before, after) {
    if (!before || !after) return "";
    const parts = [];
    if (before.u !== after.u) parts.push("地址变了");
    if (before.t !== after.t) parts.push("标题变了");
    if (after.n - before.n !== 0) parts.push("可点元素 " + before.n + "→" + after.n);
    if (after.err && after.err !== before.err) parts.push("页面提示：" + after.err);
    return parts.join("，");
  }

  async function beforeVisibleAction(ctx, target, wc) {
    ctx?.hud?.({ highlight: target });
    // 顺手量一下目标在页面里的位置：给时间线画「目标在哪」的小示意，
    // 让旁观者不用盯着页面也能知道 AI 点的是左上还是右下。
    // highlight() 本来就返回 rect，原先这信息被整个丢掉了。
    if (wc && target !== null && target !== undefined) {
      try {
        const h = await call(wc, "highlight", target);
        if (h?.ok && h.rect && ctx?.setTarget) {
          ctx.setTarget({ name: h.name, tag: h.tag, rect: h.rect, vw: h.vw, vh: h.vh });
        }
      } catch {
        /* 量不到就跳过，不影响动作本身 */
      }
    }
    if (stepDelay > 0) await sleep(Math.min(stepDelay, 1200));
  }

  async function run(name, p = {}, ctx = {}) {
    const rawAction = String(name || "");
    // 动作名统一按字典里的规范写法匹配（clickAt 是驼峰），但入口仍容忍大小写差异。
    // 直接 toLowerCase() 会把 clickAt 变成 clickat 而找不到分支——P2 真机踩过。
    const canonical = new Map(ACTION_NAMES.map((n) => [n.toLowerCase(), n]));
    const action = canonical.get(rawAction.toLowerCase()) || rawAction.toLowerCase();
    switch (action) {
      case "goto":
      case "open":
      case "newtab": {
        const url = normalizeAgentUrl(p.url);
        if (!deps.canNavigate?.(url))
          throw fail("BAD_URL", "这个地址不安全或协议不受支持：" + clip(url, 100));
        const tabId = await deps.openInUI?.(url, !!p.newTab || action === "newtab");
        const wc = await waitForWc(tabId);
        if (!wc) throw fail("NOT_READY", "页面没能打开，请稍后重试");
        await waitLoad(wc);
        const title = wc.getTitle?.() || "";
        ctx.refine?.({
          title: "打开网页「" + hostLabel(url) + "」" + (title ? " · " + clip(title, 26) : ""),
          detail: clip(url, 160),
        });
        ctx.hud?.({}); // 新页面重新注入 HUD，保持播报连贯
        const after = await snapshotProbe(wc);
        if (ctx.setDelta) ctx.setDelta(after ? "打开后 " + after.n + " 个可点元素" : "");
        return { ok: true, url, tabId, title };
      }

      case "snapshot": {
        const wc = needWc();
        if (p.mode === "ax") {
          const r = await axOf(wc).snapshot(Number(p.limit) || 60);
          ctx.refine?.({
            detail: "语义树里 " + r.count + " 个可交互元素，已给角色编号 e1、e2…",
          });
          return r;
        }
        const r = await call(wc, "snapshot", Number(p.limit) || 60);
        ctx.refine?.({ detail: "看到 " + r.count + " 个能点的地方，已编号" });
        return r;
      }

      case "observe": {
        const wc = needWc();
        if (p.mode === "ax") {
          // AX 语义模式：role/name 型角色 ref，紧凑一行；数字 ref 走下面原路径。
          const r = await axOf(wc).snapshot(Number(p.limit) || 60);
          ctx.refine?.({
            detail: r.n + " 个可交互语义节点" + (r.more ? "（还有 " + r.more + " 个未列出）" : ""),
          });
          return r;
        }
        // 紧凑视图：编号体系与 snapshot 完全一致，只是输出压成一行
        const r = await call(wc, "observe", Number(p.limit) || 60, p.from, !!p.delta);
        ctx.refine?.({
          detail: r.n + " 个可点元素" + (r.more ? "（还有 " + r.more + " 个未列出）" : ""),
        });
        return r;
      }

      case "read": {
        const wc = needWc();
        return await call(wc, "read", Number(p.limit) || 6000);
      }

      case "click": {
        const wc = needWc();
        const target = targetOf(p);
        const ax = isAxRef(target) ? axOf(wc) : null;
        if (!ax) await beforeVisibleAction(ctx, target, wc);
        const before = await snapshotProbe(wc);
        let r;
        try {
          // 角色 ref 走 CDP objectId；数字/text/selector 仍走原页面助手，完全兼容。
          r = ax ? await ax.click(target) : await call(wc, "click", target);
        } catch (e) {
          if (ax && (e.code === "AX_STALE" || e.code === "AX_UNAVAILABLE")) throw e;
          // 页面还在跳转时先等一等，而不是让 AI 反复重试
          if (isLoading(wc)) throw fail("NOT_READY", "页面正在加载，稍后再点这个元素");
          throw fail("NO_TARGET", "没找到要点的元素，先看看页面上有哪些可选项");
        }
        ctx.refine?.({
          title: "点击「" + clip(r.name, 30) + "」",
          detail: ax
            ? "AX 角色 " + r.role + " · " + target
            : r.tag + " · " + (typeof target === "number" ? "第 " + target + " 项" : "按名字找到"),
        });
        await sleep(120);
        const ch = diffProbe(before, await snapshotProbe(wc));
        if (ctx.setDelta) ctx.setDelta(ch);
        return r;
      }

      case "type":
      case "fill": {
        const wc = needWc();
        const target = targetOf(p);
        const value = String(p.value ?? p.text ?? "");
        const ax = isAxRef(target) ? axOf(wc) : null;
        if (!ax) await beforeVisibleAction(ctx, target, wc);
        const before = await snapshotProbe(wc);
        let r;
        try {
          r = ax ? await ax.type(target, value) : await call(wc, "type", target, value);
        } catch (e) {
          if (ax && (e.code === "AX_STALE" || e.code === "AX_UNAVAILABLE")) throw e;
          if (isLoading(wc)) throw fail("NOT_READY", "页面正在加载，稍后再输入");
          throw fail("NO_TARGET", "没找到这个输入框，先看看页面上有哪些可选项");
        }
        const shown = r.sensitive ? "••••••" : "「" + clip(value, 22) + "」";
        ctx.refine?.({
          title: "在「" + clip(r.name, 22) + "」里输入 " + shown,
          detail: r.sensitive
            ? "密码内容已自动隐藏，不会显示给旁观者"
            : "输入了 " + value.length + " 个字" + (ax ? "（AX 角色 " + target + "）" : ""),
        });
        await sleep(100);
        const ch = diffProbe(before, await snapshotProbe(wc));
        if (ctx.setDelta) ctx.setDelta(ch);
        return r;
      }

      case "press": {
        const wc = needWc();
        const raw = String(p.key || "Enter");
        const low = raw.toLowerCase();
        let k = KEY_MAP[low];
        if (!k && /^[a-z0-9]$/i.test(raw)) k = { keyCode: raw.toUpperCase(), text: raw };
        if (!k) k = { keyCode: raw, text: raw.length === 1 ? raw : "" };
        const mods = Array.isArray(p.modifiers) ? p.modifiers : [];
        const base = { modifiers: mods.map(String) };
        wc.sendInputEvent({ type: "keyDown", keyCode: k.keyCode, ...base });
        if (k.text) wc.sendInputEvent({ type: "char", keyCode: k.keyCode, text: k.text, ...base });
        wc.sendInputEvent({ type: "keyUp", keyCode: k.keyCode, ...base });
        return { ok: true, key: raw };
      }

      case "scroll": {
        const wc = needWc();
        await beforeVisibleAction(ctx, null, wc);
        return await call(wc, "scroll", p.direction || "down", Number(p.amount) || 600);
      }

      case "highlight": {
        const wc = needWc();
        const target = targetOf(p);
        await beforeVisibleAction(ctx, target, wc);
        const r = await call(wc, "highlight", target);
        if (!r.ok) throw fail("NO_TARGET", "页面上没找到这个元素");
        ctx.refine?.({ title: "指向「" + clip(r.name, 30) + "」", detail: r.tag });
        await sleep(500);
        return r;
      }

      case "wait": {
        const wc = activeWc();
        const until = p.until && typeof p.until === "object" ? p.until : null;
        // ── 旧行为逐字保留：固定 sleep / 只给 selector 的轮询 ──────────────
        if (!until) {
          if (p.selector && wc) {
            const limit = Date.now() + Math.min(Number(p.ms) || 10000, 10000);
            while (Date.now() < limit) {
              const r = await call(wc, "find", String(p.selector));
              if (r?.ok) return { ok: true, found: true, selector: p.selector };
              await sleep(200);
            }
            return { ok: false, found: false, selector: p.selector };
          }
          const ms = Math.min(Number(p.ms) || 800, 10000);
          await sleep(ms);
          return { ok: true, waited: ms };
        }

        // ── P1 条件式等待：等条件，不等毫秒 ────────────────────────────────
        if (!wc) throw fail("NO_PAGE", "当前没有打开网页，无法等待页面就绪", { action: "goto" });
        const ms = Math.min(Number(p.ms) || 5000, 10000);
        const deadline = Date.now() + ms;
        const interval = Math.max(80, Math.min(Number(p.interval) || 200, 2000));
        const needStable = Math.max(1, Number(until.stable) || 1);
        const history = [];
        let lastReason = "starting";
        let found = false;
        let waited = 0;
        let facts = {};
        let probe = {};
        // 先给 DOM 一次更新机会，避免首帧骨架屏被当成稳定态
        await sleep(Math.min(interval, 200));
        while (Date.now() < deadline) {
          probe = {};
          try { probe = (await call(wc, "probe")) || {}; } catch { probe = {}; }
          facts = { n: Number(probe.n) || 0, pending: 0, fingerprint: probe.h || "" };
          if (until.text) {
            try {
              facts.textSeen = !!(await wc.executeJavaScript(
                pageCall("hasText", String(until.text)),
                true,
              ));
            } catch { facts.textSeen = false; }
          }
          if (until.selector) {
            try {
              const r = await call(wc, "find", String(until.selector));
              facts.selectorSeen = !!(r?.ok);
            } catch { facts.selectorSeen = false; }
          }
          if (until.networkIdle) {
            try {
              const net = await wc.executeJavaScript("window.__mbAgent && window.__mbAgent.net", true);
              facts.pending = Number(net?.pending) || 0;
            } catch { facts.pending = 0; }
          }
          lastReason = readyReason(until, facts);
          history.push(String(facts.fingerprint || ""));
          if (!lastReason && isStable(history, needStable)) { found = true; break; }
          // 条件满足但还没稳定 → 原因改写为稳定进度，便于 AI 诊断
          if (!lastReason) lastReason = `stable(${history.length}/${needStable})`;
          await sleep(interval);
        }
        waited = Math.min(ms, Date.now() - (deadline - ms));
        ctx.refine?.({
          detail: found
            ? "等到页面就绪（" + lastReason + "），用时 " + waited + "ms"
            : "等了 " + waited + "ms 仍未就绪：" + lastReason,
        });
        return {
          ok: true,
          ready: found,
          n: Number(facts?.n) || 0,
          waited,
          why: found ? "ready" : "timeout:" + lastReason,
          probe: { u: probe?.u || "", t: probe?.t || "", n: Number(probe?.n) || 0 },
          blocked: probe?.err || "",
          frames: Number(probe?.f) || 0,
          crossOrigin: Number(probe?.x) || 0,
        };
      }

      case "screenshot": {
        const wc = needWc();
        const r = await deps.screenshot?.(wc);
        if (!r?.dataURL) throw new Error("截图失败");
        return r;
      }

      case "see": {
        const wc = needWc();
        let r;
        try {
          r = await visionOf(wc).see({ maxEdge: p.maxEdge });
        } catch (e) {
          if (isVisionFailure(e)) throw e;
          throw fail("VISION_UNAVAILABLE", "看不清这一页：" + clip(e?.message || e, 80), {
            action: "observe",
          });
        }
        ctx.refine?.({
          title: "已给页面画出坐标网格",
          detail:
            "缩略图 " + r.w + "×" + r.h + " · 会话 " + r.ref + " · 请按图上坐标给 clickAt(x,y)",
        });
        return r;
      }

      case "clickAt": {
        const wc = needWc();
        const before = await snapshotProbe(wc);
        let r;
        try {
          r = await visionOf(wc).clickAt({
            ref: p.ref,
            x: p.x,
            y: p.y,
            source: p.source,
          });
        } catch (e) {
          if (isVisionFailure(e)) throw e;
          throw fail("VISION_UNAVAILABLE", "坐标点击没成功：" + clip(e?.message || e, 80), {
            action: "see",
          });
        }
        ctx.refine?.({
          title: "按图上坐标点击 (" + Math.round(r.point.x) + "," + Math.round(r.point.y) + ")",
          detail: r.verified
            ? "页面已回读到可见变化"
            : "CDP 已发出点击，但页面没有可验证的变化——别当成已生效",
        });
        await sleep(120);
        const ch = diffProbe(before, await snapshotProbe(wc));
        if (ctx.setDelta) ctx.setDelta(ch);
        return r;
      }

      case "back": {
        const wc = needWc();
        if (wc.navigationHistory?.canGoBack()) wc.navigationHistory.goBack();
        return { ok: true };
      }
      case "forward": {
        const wc = needWc();
        if (wc.navigationHistory?.canGoForward()) wc.navigationHistory.goForward();
        return { ok: true };
      }
      case "reload": {
        needWc().reload();
        return { ok: true };
      }
      case "stop": {
        needWc().stop();
        return { ok: true };
      }

      case "activate": {
        const id = String(p.tabId || "");
        if (!id) throw new Error("需要 tabId（见 GET /state 的 tabs）");
        await deps.activateInUI?.(id);
        return { ok: true, tabId: id };
      }
      case "closetab": {
        const id = String(p.tabId || deps.activeTabId?.() || "");
        await deps.closeInUI?.(id);
        return { ok: true, tabId: id };
      }

      case "say":
        return { ok: true, text: clip(p.text, 300) };

      case "plan": {
        const list = ctx.setPlan?.(p.steps) || [];
        return { ok: true, steps: list.map((s) => s.text) };
      }

      case "eval": {
        const wc = needWc();
        const code = String(p.code || "");
        if (!code) throw new Error("eval 需要 code");
        const out = await wc.executeJavaScript(code, true);
        let safe;
        try {
          safe = out === undefined ? null : JSON.parse(JSON.stringify(out));
        } catch {
          safe = String(out);
        }
        const text = typeof safe === "string" ? safe : JSON.stringify(safe);
        return {
          ok: true,
          value: text.length > 20000 ? text.slice(0, 20000) + "…（已截断）" : text,
        };
      }

      // ── AI 接线：桌面能力。全部经受控 controller，不直连 UIA 桥 ──────────
      case "scholar.search": {
        const svc = scholar();
        // 隐私门前置：关闭时零外发——fetchers 内部虽有 assertOutbound，
        // 这里再挡一次是为了让「关着的时候连请求都不拼」成为可断言的事实。
        if (typeof svc.privacy?.isEnabled === "function" && !svc.privacy.isEnabled()) {
          const status = svc.status?.() || {};
          ctx.refine?.({
            title: "学术检索未发出（零外发）",
            detail: "学术增强默认关闭；请由本人在 设置 → 学术增强 开启后再检索",
          });
          return {
            ok: false,
            code: "SCHOLAR_DISABLED",
            enabled: false,
            hosts: status.hosts || [],
            hint: "请人开启学术增强；只发查询词到白名单域名，绝不发页面正文。",
          };
        }
        const r = await svc.scholarSearch.search(p.query, {
          limit: Math.min(50, Math.max(1, Number(p.limit) || 15)),
        });
        ctx.refine?.({
          title: "检索论文「" + clip(p.query, 24) + "」：找到 " + (r.items?.length || 0) + " 篇",
          detail:
            (r.dedup?.removed ? "按 DOI 去重 " + r.dedup.removed + " 条 · " : "") +
            (r.sources || []).filter((s) => s.ok).length +
            " 个来源可用",
        });
        return r;
      }

      case "scholar.open": {
        const svc = scholar();
        let card = null;
        if (p.identifier) {
          card = await svc.paperCard.fromIdentifier(p.identifier);
        } else if (p.id) {
          const paper = svc.library.get(String(p.id));
          if (!paper) return { ok: false, code: "NOT_FOUND", error: "本地文献不存在" };
          card = { ok: true, id: paper.id, ...paper };
        } else {
          return { ok: false, code: "NO_IDENTIFIER", error: "请给 identifier 或本地文献 id" };
        }
        if (!card?.ok) {
          ctx.refine?.({
            title: "论文卡片没取到（未硬造）",
            detail: clip(card?.error || "标识符无效或离线无缓存", 100),
          });
          return { ok: false, code: "CARD_FAILED", error: card?.error || "取卡片失败" };
        }
        ctx.refine?.({
          title: "打开论文卡片：" + clip(card.title || card.identifier?.value, 40),
          detail: "只读：元数据来自学术接口或本地缓存，不改动文献库",
        });
        return card;
      }

      case "scholar.save": {
        const svc = scholar();
        const card = p.card;
        if (!card || typeof card !== "object") {
          return { ok: false, code: "INVALID_CARD", error: "请给 scholar.open 返回的卡片对象" };
        }
        const ident = card.identifier?.value;
        if (!ident) {
          return { ok: false, code: "NO_IDENTIFIER", error: "卡片缺少 identifier.value，不能入库" };
        }
        // 确认闸：confirmId 必须严格等于该卡片的标识符；不匹配只回待确认预览，
        // 绝不静默入库。确认只能来自可信 UI，AI 不能自行构造 confirmId 绕过。
        if (p.confirmId !== ident) {
          ctx.refine?.({
            title: "入库待确认（未写入）",
            detail: "标题「" + clip(card.title, 30) + "」· 需本人在界面点确认",
          });
          return {
            ok: true,
            pending: true,
            code: "CONFIRM_REQUIRED",
            confirmId: String(ident),
            preview: {
              title: card.title || "",
              identifier: String(ident),
              year: card.year || null,
            },
            hint: "请本人在学术面板确认后再提交 scholar.save(card, confirmId)。",
          };
        }
        const r = svc.library.add(card);
        if (!r?.ok) throw new Error(r?.error || "入库失败");
        ctx.refine?.({
          title: r.duplicate ? "这篇论文已在文献库" : "已存入本地文献库",
          detail: clip(card.title || String(ident), 60),
        });
        return { ok: true, duplicate: Boolean(r.duplicate), id: r.paper?.id, paper: r.paper };
      }

      case "desktop.status": {
        const r = desktop().status();
        ctx.refine?.({
          title: r.desktop.enabled ? "桌面：已开启受控执行" : "桌面：默认关闭（需人工开启）",
          detail:
            "允许动作 " +
            (r.desktop.actionList || []).length +
            " 项 · 待确认 " +
            (r.desktop.pending ? 1 : 0) +
            " · 近期审计 " +
            r.desktop.auditCount +
            " 条",
        });
        return r;
      }

      case "desktop.windows": {
        const r = await desktop().windows({ waitMs: p.waitMs });
        if (!r.ok) throw new Error(r.message || r.error || "读取窗口失败");
        const res = r.result || {};
        ctx.refine?.({
          title: "桌面窗口：已授权 " + (res.total ?? 0) + " 个",
          detail:
            Object.entries(res.byClass || {})
              .map(([k, v]) => k + " × " + v)
              .join(" · ") || "没有发现允许清单内的窗口",
        });
        return r;
      }

      case "desktop.explorer": {
        const r = await desktop().explorer({ window: p.window, waitMs: p.waitMs });
        if (!r.ok) throw new Error(r.message || r.error || "读取资源管理器失败");
        const res = r.result || {};
        ctx.refine?.({
          title: "资源管理器：当前目录 " + (res.count ?? 0) + " 项",
          detail: "状态栏计数 " + (res.declaredCount ?? "未知") + "（不返回文件名）",
        });
        return r;
      }

      case "desktop.notepad": {
        const r = await desktop().notepad({ text: p.text, waitMs: p.waitMs });
        if (!r.ok) throw new Error(r.message || r.error || "提交桌面写操作失败");
        if (r.pending) {
          ctx.refine?.({
            title: "已排队，等你在桌面面板确认",
            detail: "动作 id " + r.id + " · 记事本会在隔离临时文件里写入并回读",
          });
          // 明确标注 pending：模型不应把它当成已执行。
          return { ok: true, pending: true, id: r.id, note: r.note, desktop: r.desktop };
        }
        const res = r.result || {};
        ctx.refine?.({
          title: "记事本演示完成（已回读校验）",
          detail:
            "步骤 " +
            (res.steps || []).filter((s) => s.ok).length +
            "/" +
            (res.steps || []).length +
            " 通过",
        });
        return r;
      }

      case "desktop.result": {
        const r = await desktop().result({ id: p.id, waitMs: p.waitMs });
        ctx.refine?.({
          title: r.ok ? "桌面动作已完成" : "桌面动作未完成",
          detail: r.ok ? "结果已回读" : clip(r.message || r.error, 100),
        });
        return r;
      }

      default:
        throw new Error(
          "不认识的动作「" + clip(action, 24) + "」；可用：" + ACTION_NAMES.join(", "),
        );
    }
  }

  // 返回：run 是唯一执行入口；桌面能力只暴露这一个受控适配器，不导出 UIA 客户端。
  return { run, normalizeAgentUrl, targetOf };
}
