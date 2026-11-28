/**
 * 地址栏「联网建议」可插拔 provider（P2 长板差异化）。
 *
 * 设计底线（与账号 sync / vault 一致）：
 * - 默认 offline：零配置、零请求。用户不显式开启且不给 endpoint，绝不发一个字节。
 * - http 模式需要显式 endpoint + 仅 https（或本机回路），主进程代理请求，
 *   UI 的 CSP connect-src 不放宽（仍只有 localhost:4321）。
 * - 返回值是纯数据（{url,title,kind}），渲染层只做展示；不接收网页传入的任意 URL。
 * - 有超时、条数上限与字节上限，避免慢/大响应拖住地址栏。
 *
 * 这与内核 queryParser.ts 的 plan.remote 是两件事：那条是召回融合里预留的
 * remote source 权重（当前无通道）；这里是用户可见的地址栏建议来源。
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import * as nodeFs from "node:fs";
import { join as joinPath } from "node:path";

export const DEFAULT_TIMEOUT_MS = 2500;
export const MAX_ITEMS = 6;
export const MAX_RESPONSE_BYTES = 128 * 1024;

/** 仅允许 https；http 只放行本机回路（测试与本地模型服务用） */
export function isAllowedEndpoint(raw) {
  let u;
  try {
    u = new URL(String(raw || ""));
  } catch {
    return { ok: false, reason: "地址格式不正确" };
  }
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(u.hostname);
  if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return { ok: true, url: u };
  return { ok: false, reason: "建议服务必须使用 https 或本机地址" };
}

/** URL 模板：把 %s 换成编码后的查询词；没有 %s 时把查询词作为 q 参数追加 */
export function buildSuggestUrl(endpoint, query) {
  const u = new URL(endpoint);
  const q = String(query || "");
  if (endpoint.includes("%s")) return endpoint.replace(/%s/g, encodeURIComponent(q));
  u.searchParams.set("q", q);
  return u.toString();
}

/**
 * 解析建议响应。接受两种常见形态：
 *  1) ["词一","词二",...]                        （OpenSearch 简版）
 *  2) { suggestions: [{ text }] } / { data: [...] } / { candidates:[{title,url}] }
 * 统一产出 {url,title}，url 缺省时用传入的 searchUrlFactory 生成外跳搜索。
 */
export function parseSuggestPayload(payload, { searchUrlFactory } = {}) {
  if (payload == null) return [];
  let raw = payload;
  if (Array.isArray(payload)) raw = payload;
  else if (Array.isArray(payload.suggestions)) raw = payload.suggestions;
  else if (Array.isArray(payload.data)) raw = payload.data;
  else if (Array.isArray(payload.candidates)) raw = payload.candidates;
  else if (Array.isArray(payload.result)) raw = payload.result;
  if (!Array.isArray(raw)) return [];

  const out = [];
  const seen = new Set();
  for (const item of raw) {
    let text = "";
    let url = "";
    if (typeof item === "string") text = item;
    else if (item && typeof item === "object") {
      text = String(item.text ?? item.title ?? item.label ?? item.value ?? "");
      url = String(item.url ?? item.href ?? "");
    }
    text = text.trim();
    if (!text || text.length > 200 || seen.has(text)) continue;
    seen.add(text);
    out.push({
      text,
      url: url || (typeof searchUrlFactory === "function" ? searchUrlFactory(text) : ""),
    });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** 单次受控 GET：超时 + 字节上限 + 仅 https/回路，由调用方保证 endpoint 合规 */
export function fetchSuggestText(url, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error("建议地址格式不正确"));
      return;
    }
    const mod = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const req = mod(
      url,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: { accept: "application/json", "user-agent": "MiniBrowser-Suggest/1.0" },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error("建议服务 HTTP " + status));
          return;
        }
        const chunks = [];
        let size = 0;
        let done = false;
        const finish = (err, value) => {
          if (done) return;
          done = true;
          if (err) reject(err);
          else resolve(value);
        };
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(new Error("建议响应过大"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => finish(null, Buffer.concat(chunks).toString("utf8")));
        res.on("error", (e) => finish(e));
      },
    );
    req.on("timeout", () => req.destroy(new Error("建议服务超时")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * 工厂：注入配置读取与搜索 URL 生成，返回可供 registerUiHandler 使用的 handler。
 * getConfig() 应返回 { enabled, endpoint }；默认 {} 即离线。
 */
export function createSuggestProvider({ getConfig = () => ({}), searchUrlFactory } = {}) {
  return async function suggest(input) {
    const q = String(input || "").trim();
    if (!q) return { ok: true, enabled: false, items: [] };
    const cfg = getConfig() || {};
    if (cfg.enabled !== true || !cfg.endpoint) {
      // 离线默认值：即便被调用也不发任何请求
      return { ok: true, enabled: false, items: [], reason: "offline" };
    }
    const verdict = isAllowedEndpoint(cfg.endpoint);
    if (!verdict.ok) return { ok: false, enabled: true, items: [], error: verdict.reason };
    try {
      const text = await fetchSuggestText(buildSuggestUrl(cfg.endpoint, q));
      const items = parseSuggestPayload(JSON.parse(text), { searchUrlFactory });
      return { ok: true, enabled: true, items };
    } catch (e) {
      return { ok: false, enabled: true, items: [], error: e?.message || String(e) };
    }
  };
}

/**
 * IPC 注册：配置持久化 + 守卫，全部封装在模块内，主进程只调用一行。
 * 配置文件落在 userData/suggest.json：{ enabled:boolean, endpoint:string }。
 * 默认不存在时即离线，绝不发请求。
 */
export function registerSuggest({
  ipcMain,
  userData,
  assertTrustedSender = null,
  deny = { ok: false, error: "untrusted sender" },
  searchUrlFactory,
  env = {},
} = {}) {
  if (!ipcMain || !userData) throw new Error("suggest: 缺少 ipcMain / userData");
  const f = nodeFs;
  const configFile = joinPath(userData, "suggest.json");

  function readConfig() {
    try {
      const raw = JSON.parse(f.readFileSync(configFile, "utf8"));
      return { enabled: raw?.enabled === true, endpoint: String(raw?.endpoint || "") };
    } catch {
      return { enabled: false, endpoint: "" };
    }
  }
  function writeConfig(patch) {
    const next = { ...readConfig(), ...(patch || {}) };
    next.enabled = next.enabled === true;
    next.endpoint = String(next.endpoint || "");
    try {
      f.writeFileSync(configFile, JSON.stringify(next));
    } catch {
      /* 配置写失败不影响本次建议结果 */
    }
    return next;
  }

  const handler = createSuggestProvider({ getConfig: readConfig, searchUrlFactory });
  const trusted = (event) =>
    typeof assertTrustedSender !== "function" ? { ok: true } : assertTrustedSender(event);
  const guard = (fn) => async (event, arg) => {
    if (!trusted(event).ok) return deny;
    try {
      return await fn(arg || {});
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  };

  ipcMain.handle(
    "suggest:query",
    guard(({ input }) => handler(input)),
  );
  ipcMain.handle(
    "suggest:status",
    guard(() => {
      const cfg = readConfig();
      // 不外泄 endpoint 以外的信息；密码类字段永不进入配置
      return {
        ok: true,
        enabled: cfg.enabled,
        hasEndpoint: !!cfg.endpoint,
        endpoint: cfg.endpoint,
      };
    }),
  );
  ipcMain.handle(
    "suggest:configure",
    guard((patch) => {
      const cfg =
        patch && patch.endpoint && String(patch.endpoint) !== ""
          ? isAllowedEndpoint(patch.endpoint)
          : { ok: true };
      if (!cfg.ok) return { ok: false, error: cfg.reason };
      const next = writeConfig({
        enabled: !!patch?.enabled,
        endpoint: String(patch?.endpoint || ""),
      });
      return {
        ok: true,
        enabled: next.enabled,
        hasEndpoint: !!next.endpoint,
        endpoint: next.endpoint,
      };
    }),
  );

  // 环境变量只能作为默认离线配置的初始种子，仍受 isAllowedEndpoint 校验
  if (env.SUGGEST_ENDPOINT) {
    const seed = isAllowedEndpoint(env.SUGGEST_ENDPOINT);
    if (seed.ok && !f.existsSync(configFile)) {
      writeConfig({ enabled: true, endpoint: env.SUGGEST_ENDPOINT });
    }
  }
  return { readConfig, writeConfig, handler, configFile };
}
