/**
 * 页面翻译（P1）—— 两档能力，隐私优先。
 *
 * A) 划词翻译：完全离线。选中文本 → dictionary.lookup()，不产生任何网络请求。
 * B) 整页翻译：可选自建端点，默认关闭。只有用户主动填入 endpoint 才会启用，
 *    且 http:// 端点只允许回环地址（本机 LibreTranslate 之类），外网段必须 https。
 *    未配置端点时直接拒绝，绝不悄悄把页面文本发给第三方。
 *
 * 整页翻译分三步，都在页面主世界里执行：
 *   extract → 收集可见文本节点并保存原文 → 分批送端点 → apply 原位替换 → restore 一键还原。
 * 脚本以字符串形式返回，便于 Node 自检用极简 DOM stub 跑往返，不需要 jsdom。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lookup } from "./dictionary.mjs";

const FILE = "translate.json";
const PROTOCOLS = ["libre", "openai"];

/** 上游服务配置（内置端点转发用）。apiKey 只存主进程，绝不回显到渲染进程。 */
const UPSTREAM_DEFAULT = Object.freeze({
  enabled: false,
  protocol: "libre",
  url: "",
  apiKey: "",
  model: "",
  headerName: "",
  headerValue: "",
  timeoutMs: 8000,
});

const DEFAULT = Object.freeze({
  selection: true, // 划词翻译（纯本地）
  endpoint: "", // 自定义端点，来源 = custom 时生效；空 = 完全离线
  builtin: false, // 是否启用内置端点（默认关，保持完全离线）
  upstream: UPSTREAM_DEFAULT,
  source: "auto",
  target: "zh",
  maxChars: 20000, // 单页送翻总字符上限，防止整本小说被外发
  minLength: 2,
});

/** endpoint 合法性：空 / https / 回环 http。其它一律拒绝。 */
export function validateEndpoint(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: true, url: "", external: false };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "端点不是合法 URL" };
  }
  if (u.protocol === "https:") return { ok: true, url: u.toString(), external: true };
  if (u.protocol === "http:") {
    const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname);
    return loopback
      ? { ok: true, url: u.toString(), external: false }
      : { ok: false, error: "http:// 端点只能是本机回环地址；外网段必须用 https" };
  }
  return { ok: false, error: "端点只支持 http / https" };
}

/** 从多种常见响应格式里取译文（LibreTranslate / 自建服务 / 纯文本）。 */
export function parseTranslation(body, rawText) {
  if (body == null) return "";
  if (typeof body === "string") {
    const s = body.trim();
    if (!s) return "";
    if (s[0] === "{" || s[0] === "[") {
      try {
        return parseTranslation(JSON.parse(s), rawText);
      } catch {
        return s.slice(0, 4000);
      }
    }
    return s.slice(0, 4000);
  }
  if (typeof body === "object") {
    if (typeof body.translatedText === "string") return body.translatedText;
    if (typeof body.translation === "string") return body.translation;
    if (typeof body.text === "string") return body.text;
    if (typeof body.result === "string") return body.result;
    const list = body.data?.translations;
    if (Array.isArray(list)) return list.map((x) => x?.translatedText || "").join("\n");
    if (Array.isArray(body))
      return body.map((x) => (typeof x === "string" ? x : x?.translatedText || "")).join("\n");
  }
  return "";
}

/** 单条翻译请求。fetchImpl 可注入，自检用本地 mock，不触网。 */
export async function translateText(text, cfg, fetchImpl = globalThis.fetch) {
  const ep = validateEndpoint(cfg.endpoint);
  if (!ep.ok) throw new Error(ep.error);
  if (!ep.url) throw new Error("未配置翻译端点（默认完全离线，不外发页面文本）");
  if (typeof fetchImpl !== "function") throw new Error("当前环境不支持 fetch");
  const res = await fetchImpl(ep.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      q: String(text),
      source: cfg.source || "auto",
      target: cfg.target || "zh",
      format: "text",
    }),
  });
  if (!res || typeof res.text !== "function") throw new Error("端点返回异常");
  const raw = await res.text();
  let parsed = raw;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* 允许纯文本响应 */
  }
  return parseTranslation(parsed, raw);
}

/** 抽取页面可见文本节点，返回 { alreadyTranslated, items:[{id,text}] }。 */
export function extractScript() {
  return `(() => {
  if (document.documentElement && document.documentElement.getAttribute('data-mb-translated') === '1') {
    return { alreadyTranslated: true, items: [] };
  }
  var SKIP = { SCRIPT:1, STYLE:1, NOSCRIPT:1, SVG:1, CANVAS:1, IFRAME:1,
               TEXTAREA:1, INPUT:1, SELECT:1, OPTION:1, CODE:1, PRE:1, BUTTON:0 };
  var store = { nodes: [], originals: [] };
  window.__mbTranslateStore = store;
  var items = [];
  var walker = document.createTreeWalker(document.body, 4, null);
  var node;
  while ((node = walker.nextNode())) {
    var raw = node.nodeValue || '';
    var text = raw.trim();
    if (!text || text.length < 2) continue;
    var parent = node.parentElement;
    if (!parent || SKIP[parent.tagName]) continue;
    if (parent.getAttribute && parent.getAttribute('data-mb-no-translate') !== null) continue;
    if (parent.closest && parent.closest('[data-mb-no-translate]')) continue;
    var idx = store.nodes.length;
    store.nodes.push(node);
    store.originals.push(raw);
    if (!/[A-Za-z]/.test(text)) continue;
    items.push({ id: idx, text: text.slice(0, 800) });
  }
  return { alreadyTranslated: false, items: items };
})()`;
}

/** 把译文写回原文本节点。 */
export function applyScript(items = []) {
  return `(() => {
  var items = ${JSON.stringify(items)};
  var store = window.__mbTranslateStore;
  if (!store) return { ok: false, reason: '页面已刷新，请先重新抽取' };
  var applied = 0;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var node = store.nodes[it.id];
    if (node && typeof it.text === 'string' && it.text) { node.nodeValue = it.text; applied++; }
  }
  if (document.documentElement) document.documentElement.setAttribute('data-mb-translated', '1');
  return { ok: true, applied: applied };
})()`;
}

/** 一键还原原文。 */
export function restoreScript() {
  return `(() => {
  var store = window.__mbTranslateStore;
  if (!store) return { ok: false, reason: '没有可还原的译文' };
  var n = 0;
  for (var i = 0; i < store.nodes.length; i++) { store.nodes[i].nodeValue = store.originals[i]; n++; }
  if (document.documentElement) document.documentElement.removeAttribute('data-mb-translated');
  window.__mbTranslateStore = null;
  return { ok: true, restored: n };
})()`;
}

export function createTranslateEngine({ dir, fetchImpl = globalThis.fetch } = {}) {
  if (!dir) throw new Error("translate: 缺少 dir");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, FILE);
  let cfg = { ...DEFAULT, upstream: { ...UPSTREAM_DEFAULT } };
  /** 主进程在内置端点启动后注入（含每次启动更换的 token），不落盘、不跨重启复用。 */
  let builtinUrl = "";
  try {
    if (existsSync(file)) {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      cfg = {
        ...DEFAULT,
        ...raw,
        endpoint: validateEndpoint(raw?.endpoint).ok ? String(raw?.endpoint || "").trim() : "",
        builtin: raw?.builtin === true,
        upstream: {
          ...UPSTREAM_DEFAULT,
          ...(raw?.upstream && typeof raw.upstream === "object" ? raw.upstream : {}),
        },
      };
      const up = cfg.upstream;
      up.protocol = PROTOCOLS.includes(up.protocol) ? up.protocol : "libre";
      up.apiKey = typeof up.apiKey === "string" ? up.apiKey.slice(0, 512) : "";
      up.url = typeof up.url === "string" ? up.url.trim() : "";
      up.timeoutMs = Math.max(500, Math.min(60000, Number(up.timeoutMs) || 8000));
      // 配置被手改/损坏时一律退回离线，绝不因此把页面文本发到非法地址
      if (up.url && !validateEndpoint(up.url).ok) up.url = "";
      if (!up.url) up.enabled = false;
    }
  } catch {
    /* 配置损坏时回到默认，绝不因此阻断浏览 */
  }

  function persist() {
    writeFileSync(file, JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  /** 由主进程在内置端点 listen 成功后注入；URL 自带 token，每次启动更换。 */
  function setBuiltinUrl(url) {
    const ep = validateEndpoint(url);
    builtinUrl = ep.ok ? ep.url : "";
    return builtinUrl;
  }

  /** 当前真正会被使用的端点：内置优先，否则用户自定义。 */
  function effectiveEndpoint() {
    if (cfg.builtin) {
      return builtinUrl
        ? { ok: true, url: builtinUrl, external: false }
        : { ok: false, url: "", error: "内置端点尚未就绪，请稍后重试或改用自定义端点" };
    }
    const ep = validateEndpoint(cfg.endpoint);
    return { ok: ep.ok, url: ep.ok ? ep.url : "", external: !!ep.external, error: ep.error || "" };
  }

  /** 仅主进程内部使用：含 apiKey 的完整配置，绝不经过 IPC / 渲染进程。 */
  function getPrivateConfig() {
    return { ...cfg, upstream: { ...cfg.upstream } };
  }

  function getConfig() {
    const ep = effectiveEndpoint();
    const up = cfg.upstream;
    const upstreamExternal = !!(up.enabled && up.url && validateEndpoint(up.url).external);
    return {
      ...cfg,
      // 对外只给「有没有密钥」，不给密钥本身
      upstream: {
        enabled: !!up.enabled,
        protocol: up.protocol,
        url: up.url,
        model: up.model,
        timeoutMs: up.timeoutMs,
        headerName: up.headerName,
        headerValue: up.headerValue,
        hasApiKey: !!up.apiKey,
      },
      builtinUrl,
      mode: cfg.builtin ? "builtin" : cfg.endpoint ? "custom" : "off",
      effectiveEndpoint: ep.url || "",
      upstreamExternal,
      external: !!ep.url && (!!ep.external || upstreamExternal),
      pageTranslateEnabled: !!ep.url,
      offlineOnly: !ep.url,
      selection: !!cfg.selection,
    };
  }

  function setConfig(patch = {}) {
    const wantBuiltin =
      patch.builtin !== undefined
        ? !!patch.builtin
        : patch.mode !== undefined
          ? patch.mode === "builtin"
          : cfg.builtin;
    if (wantBuiltin && !builtinUrl) {
      return {
        ok: false,
        error: "内置端点尚未就绪，请稍后重试或改用自定义端点",
        config: getConfig(),
      };
    }
    if (patch.mode !== undefined) {
      const m = String(patch.mode);
      if (!["off", "builtin", "custom"].includes(m)) {
        return { ok: false, error: "未知翻译来源", config: getConfig() };
      }
      cfg.builtin = m === "builtin";
      if (m === "off") cfg.endpoint = "";
    }
    if (patch.builtin !== undefined) cfg.builtin = !!patch.builtin;
    if (patch.endpoint !== undefined) {
      const ep = validateEndpoint(patch.endpoint);
      if (!ep.ok) return { ok: false, error: ep.error, config: getConfig() };
      cfg.endpoint = String(patch.endpoint || "").trim();
    }
    if (patch.upstream !== undefined && patch.upstream && typeof patch.upstream === "object") {
      const p = patch.upstream;
      const next = { ...cfg.upstream };
      if (p.enabled !== undefined) next.enabled = !!p.enabled;
      if (p.protocol !== undefined)
        next.protocol = PROTOCOLS.includes(String(p.protocol)) ? String(p.protocol) : "libre";
      if (p.url !== undefined) {
        const rawUrl = String(p.url || "").trim();
        if (rawUrl) {
          const v = validateEndpoint(rawUrl);
          if (!v.ok) return { ok: false, error: v.error, config: getConfig() };
          next.url = v.url;
        } else next.url = "";
      }
      // 空字符串 = 不改动已保存的密钥；clearApiKey 才真正清除
      if (p.apiKey !== undefined && String(p.apiKey) !== "")
        next.apiKey = String(p.apiKey).slice(0, 512);
      if (p.clearApiKey === true) next.apiKey = "";
      if (p.model !== undefined) next.model = String(p.model || "").slice(0, 120);
      if (p.headerName !== undefined) next.headerName = String(p.headerName || "").slice(0, 80);
      if (p.headerValue !== undefined) next.headerValue = String(p.headerValue || "").slice(0, 512);
      const t = Number(p.timeoutMs);
      if (Number.isFinite(t) && t > 0)
        next.timeoutMs = Math.max(500, Math.min(60000, Math.floor(t)));
      if (!next.url) next.enabled = false; // 没有上游地址就不允许开启转发
      cfg.upstream = next;
    }
    if (patch.selection !== undefined) cfg.selection = !!patch.selection;
    if (patch.target !== undefined) cfg.target = String(patch.target).slice(0, 8) || "zh";
    if (patch.source !== undefined) cfg.source = String(patch.source).slice(0, 8) || "auto";
    const n = Number(patch.maxChars);
    if (Number.isFinite(n) && n >= 500 && n <= 200000) cfg.maxChars = Math.floor(n);
    persist();
    return { ok: true, config: getConfig() };
  }

  /** 划词翻译（永远离线）。 */
  function lookupText(text) {
    if (!cfg.selection)
      return { query: String(text || ""), kind: "disabled", results: [], offline: true };
    return lookup(text);
  }

  /** 整页翻译：端点未配置时明确拒绝，不外发一个字。 */
  async function translatePage(wc, opts = {}) {
    const ep = effectiveEndpoint();
    if (!ep.ok) return { ok: false, error: ep.error };
    if (!ep.url)
      return {
        ok: false,
        error:
          "未配置翻译端点：整页翻译默认关闭（完全离线）。请在设置 → 翻译里启用内置端点或填入自建端点。",
      };
    if (!wc || typeof wc.executeJavaScript !== "function")
      return { ok: false, error: "当前标签页不可翻译" };

    const extracted = await wc.executeJavaScript(extractScript());
    if (!extracted || !Array.isArray(extracted.items))
      return { ok: false, error: "页面文本抽取失败" };
    if (extracted.alreadyTranslated)
      return { ok: false, error: "该页面已翻译，请先点「还原原文」" };

    let budget = Number(opts.maxChars) || cfg.maxChars;
    const items = [];
    for (const it of extracted.items) {
      if (budget - String(it.text).length < 0) break;
      budget -= String(it.text).length;
      items.push(it);
    }
    if (!items.length) return { ok: false, error: "本页没有可翻译的英文文本" };

    const out = new Array(items.length);
    let index = 0;
    let failures = 0;
    const concurrency = Math.min(4, items.length);
    const worker = async () => {
      while (index < items.length) {
        const i = index++;
        try {
          const t = await translateText(items[i].text, { ...cfg, endpoint: ep.url }, fetchImpl);
          out[i] = t ? { id: items[i].id, text: t } : null;
        } catch {
          out[i] = null;
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    const translated = out.filter((x) => x && String(x.text).trim());
    failures = items.length - translated.length;
    if (!translated.length) return { ok: false, error: "翻译端点未返回任何译文" };

    const applied = await wc.executeJavaScript(applyScript(translated));
    return {
      ok: !!applied?.ok,
      total: extracted.items.length,
      selected: items.length,
      applied: applied?.applied ?? translated.length,
      skipped: failures,
      external: ep.external,
      endpointHost: new URL(ep.url).host,
    };
  }

  async function restorePage(wc) {
    if (!wc || typeof wc.executeJavaScript !== "function")
      return { ok: false, error: "当前标签页不可用" };
    const r = await wc.executeJavaScript(restoreScript());
    return r || { ok: false, error: "还原失败" };
  }

  /**
   * 连通性测试：只发一句固定短文本，绝不读取或发送当前页面内容。
   * 返回耗时、示例译文、当前来源与是否外发，便于设置面板一眼看懂。
   */
  async function testEndpoint() {
    const ep = effectiveEndpoint();
    if (!ep.ok) return { ok: false, error: ep.error };
    if (!ep.url) return { ok: false, error: "未配置翻译端点：先启用内置端点或填入自建端点" };
    const started = Date.now();
    try {
      const t = await translateText("Open settings", { ...cfg, endpoint: ep.url }, fetchImpl);
      if (!t) return { ok: false, error: "端点未返回译文", latencyMs: Date.now() - started };
      const up = cfg.upstream;
      return {
        ok: true,
        latencyMs: Date.now() - started,
        sample: String(t).slice(0, 120),
        mode: cfg.builtin ? "builtin" : "custom",
        upstream: !!(up.enabled && up.url),
        external: !!ep.external || !!(up.enabled && up.url && validateEndpoint(up.url).external),
        endpointHost: new URL(ep.url).host,
      };
    } catch (err) {
      return { ok: false, error: err?.message || "端点不可达", latencyMs: Date.now() - started };
    }
  }

  return {
    getConfig,
    getPrivateConfig,
    setBuiltinUrl,
    setConfig,
    lookupText,
    translatePage,
    restorePage,
    testEndpoint,
    validateEndpoint,
  };
}
