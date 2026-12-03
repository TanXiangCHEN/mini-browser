/**
 * AI 驾驶模式 · CDP AX 语义快照（P1）
 *
 * 背景：page.mjs 的 ref 来自固定 CSS 选择器清单，语义层级偏低，iframe 内元素直接
 * err:IN_FRAME。本模块在 webContents 的 CDP 通路上调用 Accessibility.getFullAXTree，
 * 生成 role/name 型角色 ref（e1/e2…），与现有数字 ref 并存、互不覆盖。
 *
 * 通道归属（不要改成 kernelServer 的 CDP）：AI 驾驶模式操作的是 Electron
 * WebContentsView（actions.mjs 走 wc.executeJavaScript），AX 树必须来自同一个 wc 的
 * debugger。隐私反指纹模块也 attach 了这条通道，所以这里 isAttached() 复用、绝不
 * detach——谁 detach 谁就会打断对方的注入。
 *
 * 设计边界（刻意保持，不要放宽）：
 *  1. 依赖注入：CDP 由 deps.send 注入，模块本身零 Electron 依赖，可在 Node 自检里跑。
 *  2. 只产出「角色 ref + 语义信息」；点击/输入经 backendNodeId → DOM.resolveNode →
 *     Runtime.callFunctionOn，不新增任何绕过人工确认的能力，仍走同一条动作审计。
 *  3. 短期缓存按 wc 的 URL 失效（OpenClaw 的 aria-ref 也是导航间不稳定，这点不用改）。
 *     导航后旧 eN 一律报 AX_STALE，让 AI 重新 snapshot，绝不静默点错元素。
 *  4. 只收录「可交互且具名」的 AX 节点；密码框标记 sensitive，输出永不回显值。
 */
import { fail } from "./failure.mjs";

/** 可交互且值得给 AI 点的 AX 角色（大小写统一由 normalize 处理） */
export const AX_INTERACTIVE_ROLES = Object.freeze(
  new Set([
    "button",
    "link",
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "checkbox",
    "radio",
    "switch",
    "slider",
    "spinbutton",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "treeitem",
    "heading",
  ]),
);

/** 角色 ref 前缀：e1/e2…，与纯数字 ref 明确区分 */
export const AX_REF_PREFIX = "e";
const AX_REF_RE = /^e\d+$/;
const AX_MAX_ITEMS = 150;

export function isAxRef(value) {
  return typeof value === "string" && AX_REF_RE.test(value) && Number(value.slice(1)) > 0;
}

function clip(s, n) {
  return String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
}

function nodeValue(axValue) {
  if (axValue && typeof axValue === "object" && "value" in axValue) return axValue.value;
  return axValue ?? "";
}

function nodeRole(node) {
  return String(nodeValue(node?.role) || "")
    .trim()
    .toLowerCase();
}

function nodeName(node) {
  return clip(nodeValue(node?.name), 80);
}

function isPassword(node) {
  if (nodeRole(node) !== "textbox") return false;
  const props = Array.isArray(node?.properties) ? node.properties : [];
  if (
    props.some(
      (p) =>
        String(p?.name || "").toLowerCase() === "password" ||
        /pass|pwd|secret|token/i.test(String(nodeValue(p?.value) || "")),
    )
  )
    return true;
  // 真机补强：Chromium CDP 的 AX 节点对 <input type=password> 并不暴露 password
  // 属性（实测 properties 只有 focusable/editable/settable/…）。因此再用节点 HTML
  // 的 type 与可见名称兜底。宁可把普通输入框误标为敏感（只多一层掩码），也绝不回显密码。
  const html = String(nodeValue(node?.html) || "");
  if (/type\s*=\s*["']?password/i.test(html)) return true;
  return /密码|口令|pass(word)?|pwd|secret|token/i.test(nodeName(node));
}

/**
 * 把 Accessibility.getFullAXTree 的 nodes 压成角色 ref 清单（纯函数）。
 * 返回 { items, count, truncated }。item = { ref, role, name, backendNodeId, sensitive }。
 */
export function parseAxTree(tree, { limit = 60 } = {}) {
  const nodes = Array.isArray(tree?.nodes) ? tree.nodes : [];
  const cap = Math.max(1, Math.min(AX_MAX_ITEMS, Number(limit) || 60));
  const items = [];
  let seen = 0;
  for (const node of nodes) {
    if (!node || node.ignored === true) continue;
    const role = nodeRole(node);
    if (!AX_INTERACTIVE_ROLES.has(role)) continue;
    const name = nodeName(node);
    if (!name) continue;
    const backendNodeId = node.backendNodeId ?? node.backendDOMNodeId;
    if (backendNodeId === undefined || backendNodeId === null) continue;
    seen += 1;
    if (items.length >= cap) continue; // 仍统计总数，便于 more 提示
    items.push({
      ref: AX_REF_PREFIX + (items.length + 1),
      role,
      name,
      backendNodeId,
      sensitive: isPassword(node),
    });
  }
  return { items, count: seen, truncated: seen > items.length };
}

/** observe 的紧凑版：一行 "e1 button 登录|e2 textbox 搜索|…"，敏感项标 ! */
export function formatAxObserve(parsed, { limit = 60 } = {}) {
  const rows = (parsed?.items || []).slice(
    0,
    Math.max(1, Math.min(AX_MAX_ITEMS, Number(limit) || 60)),
  );
  const i = rows
    .map((it) => it.ref + " " + it.role + " " + (it.sensitive ? "密码框 !" : it.name))
    .join("|");
  const out = {
    mode: "ax",
    n: Number(parsed?.count) || 0,
    i: i || "（语义树里没有可交互的具名元素）",
  };
  if (parsed?.truncated || (Number(parsed?.count) || 0) > rows.length)
    out.more = out.n - rows.length;
  return out;
}

/**
 * 创建一个按 URL 失效的 AX 会话。
 * deps.send(method, params) → Promise<result>；deps.url() → 当前页面 URL。
 */
export function createAxSession(deps = {}) {
  const send = typeof deps.send === "function" ? deps.send : null;
  const urlOf = typeof deps.url === "function" ? deps.url : () => "";
  let cache = null; // { url, items, byRef }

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

  async function snapshot(limit = 60) {
    if (!send) throw fail("AX_UNAVAILABLE", "AX 的 CDP 通道未接线", { action: "observe" });
    let tree;
    try {
      tree = await send("Accessibility.getFullAXTree", {});
    } catch (e) {
      throw fail("AX_UNAVAILABLE", "读不到页面的无障碍语义树：" + clip(e?.message || e, 80), {
        action: "observe",
      });
    }
    const parsed = parseAxTree(tree, { limit });
    cache = {
      url: String(urlOf()),
      items: parsed.items,
      byRef: new Map(parsed.items.map((it) => [it.ref, it])),
    };
    return { ...parsed, ...formatAxObserve(parsed, { limit }), url: cache.url };
  }

  /** eN → AX item；导航后缓存失效，一律要求重新 snapshot */
  function resolve(ref) {
    const c = fresh();
    if (!c) {
      throw fail("AX_STALE", "页面已变化，请重新 observe(mode:'ax') 取角色编号", {
        action: "observe",
        mode: "ax",
      });
    }
    const key = isAxRef(ref) ? String(ref) : "";
    const item = c.byRef.get(key);
    if (!item) {
      throw fail("AX_STALE", "角色编号 " + clip(key, 12) + " 已失效，请重新 observe", {
        action: "observe",
        mode: "ax",
      });
    }
    return item;
  }

  /** 把 eN 解析成 CDP objectId；后续 Runtime.callFunctionOn 用它执行点击/输入 */
  async function objectIdOf(ref) {
    const item = resolve(ref);
    if (!send) throw fail("AX_UNAVAILABLE", "AX 的 CDP 通道未接线", { action: "observe" });
    try {
      await send("DOM.enable", {});
      const r = await send("DOM.resolveNode", { backendNodeId: item.backendNodeId });
      const objectId = r?.object?.objectId;
      if (!objectId) throw new Error("DOM.resolveNode 没返回 objectId");
      return { objectId, item };
    } catch (e) {
      throw fail("AX_STALE", "这个角色已经不在页面上了：" + clip(e?.message || e, 80), {
        action: "observe",
        mode: "ax",
      });
    }
  }

  /** eN → 点击。返回可序列化的 {ok, ref, role, name, sensitive} */
  async function click(ref) {
    const { objectId, item } = await objectIdOf(ref);
    try {
      await send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration:
          "function(){try{if(this.scrollIntoView)this.scrollIntoView({block:'center'});" +
          "if(this.focus)this.focus();if(this.click)this.click();return true;}catch(e){return false;}}",
        returnByValue: true,
      });
    } catch (e) {
      throw fail("AX_STALE", "点这个角色失败：" + clip(e?.message || e, 80), {
        action: "observe",
        mode: "ax",
      });
    }
    return { ok: true, ref: item.ref, role: item.role, name: item.name, sensitive: false };
  }

  /** eN → 输入。native setter + input/change，不回显密码原文 */
  async function type(ref, value) {
    const { objectId, item } = await objectIdOf(ref);
    const text = String(value ?? "");
    try {
      await send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration:
          "function(v){var e=this;try{if(e.focus)e.focus();" +
          "var p=Object.getPrototypeOf(e),d=p&&Object.getOwnPropertyDescriptor(p,'value');" +
          "if(d&&d.set)d.set.call(e,v);else e.value=v;" +
          "e.dispatchEvent(new Event('input',{bubbles:true}));" +
          "e.dispatchEvent(new Event('change',{bubbles:true}));" +
          "return true;}catch(e){return false;}}",
        arguments: [{ value: text }],
        returnByValue: true,
      });
    } catch (e) {
      throw fail("AX_STALE", "往这个角色输入失败：" + clip(e?.message || e, 80), {
        action: "observe",
        mode: "ax",
      });
    }
    return {
      ok: true,
      ref: item.ref,
      name: item.name,
      length: text.length,
      value: item.sensitive ? "••••••" : clip(text, 60),
      sensitive: item.sensitive,
    };
  }

  return {
    snapshot,
    resolve,
    click,
    type,
    invalidate,
    isFresh: () => !!fresh(),
  };
}

/**
 * 从 Electron WebContents 构造 AX 会话（真实接线，零 Electron import）。
 * 关键：隐私反指纹也 attach 了 wc.debugger——先 isAttached 再决定 attach，且永不 detach。
 */
export function createAxFromWc(wc) {
  if (!wc || typeof wc.debugger?.sendCommand !== "function") {
    throw fail("AX_UNAVAILABLE", "当前视图没有可用的 CDP 调试通道", { action: "observe" });
  }
  const dbg = wc.debugger;
  const send = async (method, params) => {
    try {
      if (typeof dbg.isAttached === "function" && !dbg.isAttached()) dbg.attach("1.3");
    } catch (e) {
      throw new Error("CDP attach 失败：" + (e?.message || e));
    }
    return dbg.sendCommand(method, params || {});
  };
  return createAxSession({ send, url: () => (typeof wc.getURL === "function" ? wc.getURL() : "") });
}
