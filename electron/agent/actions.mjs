/**
 * AI 驾驶模式 · 动作执行层
 *
 * 只负责「把一个机器动作落到实处」：导航走 UI 的标签/历史逻辑，页面操作走
 * webContents.executeJavaScript + 注入的页面助手，按键走 Chromium 原生输入事件。
 * 记账（人话 / 时间线 / 状态）全部由 bridge 负责，这里通过 ctx.refine / ctx.hud
 * 把「实际点到了什么」回传给播报层，让围观的人看到的是准确的人话。
 */
import { PAGE_HELPERS_SOURCE, pageCall } from "./page.mjs";
import { ACTION_NAMES, clip, hostLabel } from "./language.mjs";
import { fail } from "./failure.mjs";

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

/** 网址 / 搜索词 → 可导航 URL；协议白名单仍由主进程 canNavigate 最终把关 */
export function normalizeAgentUrl(input) {
  const s = String(input ?? "").trim();
  if (!s) throw new Error("没给网址");
  if (/^(https?:\/\/|view-source:https?:\/\/|about:blank)/i.test(s)) return s;
  if (!/\s/.test(s) && /^[\w-]+(\.[\w-]+)+/.test(s)) return "https://" + s;
  return "https://www.bing.com/search?q=" + encodeURIComponent(s);
}

export function targetOf(p = {}) {
  if (p.ref !== undefined && p.ref !== null) return Number(p.ref);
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

  async function inject(wc) {
    const has = await wc
      .executeJavaScript("!!(window.__mbAgent && window.__mbAgent.v === 1)")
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
    const action = String(name || "").toLowerCase();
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
        const r = await call(wc, "snapshot", Number(p.limit) || 60);
        ctx.refine?.({ detail: "看到 " + r.count + " 个能点的地方，已编号" });
        return r;
      }

      case "observe": {
        const wc = needWc();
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
        await beforeVisibleAction(ctx, target, wc);
        const before = await snapshotProbe(wc);
        let r;
        try {
          r = await call(wc, "click", target);
        } catch (e) {
          // 页面还在跳转时先等一等，而不是让 AI 反复重试
          if (isLoading(wc)) throw fail("NOT_READY", "页面正在加载，稍后再点这个元素");
          throw fail("NO_TARGET", "没找到要点的元素，先看看页面上有哪些可选项");
        }
        ctx.refine?.({
          title: "点击「" + clip(r.name, 30) + "」",
          detail:
            r.tag + " · " + (typeof target === "number" ? "第 " + target + " 项" : "按名字找到"),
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
        await beforeVisibleAction(ctx, target, wc);
        const before = await snapshotProbe(wc);
        let r;
        try {
          r = await call(wc, "type", target, value);
        } catch (e) {
          if (isLoading(wc)) throw fail("NOT_READY", "页面正在加载，稍后再输入");
          throw fail("NO_TARGET", "没找到这个输入框，先看看页面上有哪些可选项");
        }
        const shown = r.sensitive ? "••••••" : "「" + clip(value, 22) + "」";
        ctx.refine?.({
          title: "在「" + clip(r.name, 22) + "」里输入 " + shown,
          detail: r.sensitive
            ? "密码内容已自动隐藏，不会显示给旁观者"
            : "输入了 " + value.length + " 个字",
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
        if (p.selector && wc) {
          const limit = Date.now() + Math.min(Number(p.ms) || 10000, 10000);
          while (Date.now() < limit) {
            const r = await call(wc, "find", String(p.selector));
            if (r?.ok) return { ok: true, found: true, selector: p.selector };
            await sleep(200);
          }
          return { ok: false, found: false, selector: p.selector };
        }
        await sleep(Math.min(Number(p.ms) || 800, 10000));
        return { ok: true, waited: Math.min(Number(p.ms) || 800, 10000) };
      }

      case "screenshot": {
        const wc = needWc();
        const r = await deps.screenshot?.(wc);
        if (!r?.dataURL) throw new Error("截图失败");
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
