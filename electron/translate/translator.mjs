/**
 * 内置翻译端点的执行层：两条来源，一套接口。
 *
 *  A) 离线词典（默认）：glossText()，零网络请求、零模型、不外发。
 *  B) 上游转发（可选）：用户自己的 LibreTranslate / OpenAI 兼容服务，
 *     带 Authorization、超时、协议适配与错误归一化。
 *
 * 重要：是否走上游只取决于 upstream.enabled，**不取决于浏览器是否启用了整页翻译**。
 * 这样端点待命期间外部工具直接 POST 也能得到一致行为，而浏览器自身在 builtin=false
 * 时根本不会调用端点（默认完全离线的隐私语义不变）。
 *
 * 纯 Node 模块，fetchImpl 可注入，自检用 mock，不触网。
 */
import { glossText } from "./dictionary.mjs";
import { parseTranslation, validateEndpoint } from "./engine.mjs";

export const UPSTREAM_PROTOCOLS = Object.freeze(["libre", "openai"]);

/** 上游响应解析：OpenAI chat/completions 与 LibreTranslate / Google 风格 / 纯文本。 */
export function parseUpstreamResponse(body, protocol = "libre") {
  if (protocol === "openai" && body && typeof body === "object") {
    const choice = Array.isArray(body.choices) ? body.choices[0] : null;
    const direct = choice?.message?.content ?? choice?.text ?? body.output_text ?? body.response;
    if (typeof direct === "string" && direct.trim()) return direct.trim().slice(0, 8000);
    if (typeof body.output === "string" && body.output.trim())
      return body.output.trim().slice(0, 8000);
  }
  return parseTranslation(body, "");
}

/** 构造上游请求体（导出便于自检断言形状）。 */
export function upstreamBody(protocol, q, source, target, model) {
  if (protocol === "openai") {
    const lang = String(target || "zh");
    return {
      model: String(model || "translator"),
      temperature: 0,
      messages: [
        {
          role: "system",
          content: `You are a translator. Translate the user's text into ${lang}. Return only the translation, no notes.`,
        },
        { role: "user", content: String(q) },
      ],
    };
  }
  return {
    q: String(q),
    source: String(source || "auto"),
    target: String(target || "zh"),
    format: "text",
  };
}

/**
 * 调一次上游。up = { url, protocol, apiKey, model, timeoutMs, headerName, headerValue }。
 * 超时用 AbortController（兼容不提供 AbortSignal.timeout 的运行环境）。
 */
export async function callUpstream(text, up = {}, lang = {}, fetchImpl = globalThis.fetch) {
  const ep = validateEndpoint(up.url);
  if (!ep.ok) throw new Error(ep.error);
  if (!ep.url) throw new Error("上游端点未配置");
  if (typeof fetchImpl !== "function") throw new Error("当前环境不支持 fetch");
  const protocol = UPSTREAM_PROTOCOLS.includes(up.protocol) ? up.protocol : "libre";
  const headers = { "Content-Type": "application/json" };
  if (up.apiKey) headers.Authorization = "Bearer " + String(up.apiKey);
  if (up.headerName && up.headerValue) headers[String(up.headerName)] = String(up.headerValue);
  const timeoutMs = Math.max(500, Math.min(60000, Number(up.timeoutMs) || 8000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(ep.url, {
      method: "POST",
      headers,
      body: JSON.stringify(upstreamBody(protocol, text, lang.source, lang.target, up.model)),
      signal: controller.signal,
    });
    if (!res || typeof res.text !== "function") throw new Error("上游返回异常");
    if (res.ok === false) throw new Error("上游 HTTP " + res.status);
    const raw = await res.text();
    let parsed = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      /* 允许纯文本响应 */
    }
    const out = parseUpstreamResponse(parsed, protocol);
    if (!out) throw new Error("上游未返回译文");
    return {
      text: out,
      engine: protocol,
      external: ep.external,
      endpointHost: new URL(ep.url).host,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * getConfig 必须返回**含 apiKey 的私有配置**（由 engine.getPrivateConfig 提供）。
 * 这个回调只在主进程内部使用，绝不经过 IPC / 渲染进程。
 */
export function createTranslator({
  getConfig,
  fetchImpl = globalThis.fetch,
  getGlossary = null,
} = {}) {
  if (typeof getConfig !== "function") throw new Error("translator: 缺少 getConfig");
  const mode = () => {
    const cfg = getConfig() || {};
    const up = cfg.upstream || {};
    return {
      engine:
        up.enabled && up.url
          ? `upstream:${UPSTREAM_PROTOCOLS.includes(up.protocol) ? up.protocol : "libre"}`
          : "local-dictionary",
      upstream: !!(up.enabled && up.url),
      protocol: up.protocol === "openai" ? "openai" : "libre",
      external: up.enabled && up.url ? validateEndpoint(up.url).external : false,
      target: cfg.target || "zh",
    };
  };

  async function translate(q, source, target) {
    const text = String(q ?? "").slice(0, 8000);
    const cfg = getConfig() || {};
    const up = cfg.upstream || {};
    if (up.enabled && up.url) {
      const r = await callUpstream(
        text,
        up,
        {
          source: source || cfg.source || "auto",
          target: target || cfg.target || "zh",
        },
        fetchImpl,
      );
      return {
        text: r.text,
        engine: r.engine,
        external: r.external,
        endpointHost: r.endpointHost,
        partial: false,
      };
    }
    const g = glossText(text, typeof getGlossary === "function" ? getGlossary() : null);
    return {
      text: g.text,
      engine: "local-dictionary",
      external: false,
      partial: g.partial,
      hits: g.hits,
      total: g.total,
    };
  }

  return { translate, mode };
}
