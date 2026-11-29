/**
 * 内置 AI 对话 · 配置存储
 *
 * 存什么：OpenAI 兼容端点（baseUrl）、模型名、API Key。
 * 怎么存：
 *   - 配置文件 userData/aichat/config.json 里只有 endpoint / model / vault 引用；
 *   - API Key 明文只进密钥保险库（复用圆桌的 DPAPI / AES-GCM 保险库），
 *     独立子目录，避免与圆桌的 secrets.vault 互相覆盖；
 *   - 渲染层只能拿到 maskedKey（脱敏显示），永远拿不到明文。
 *
 * 端点校验（与圆桌「仅回环」不同，这里允许公网 https——用户自己的密钥自己的配置）：
 *   - 公网必须 https（明文 http 会把 API Key 泄露给链路）；
 *   - 本机回环（127.0.0.1 / localhost）允许 http（本地模型服务惯例）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSecretVault } from "../roundtable/secrets.mjs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);
const MAX_ENDPOINT = 300;
const MAX_MODEL = 120;

/**
 * 一键配置模板：只预填 endpoint + model，API Key 仍由用户自己填进保险库。
 *
 * 为什么模板放在配置层而不是写死在 UI：
 *   - 单一真相源，publicState() 直接带给渲染层，无需新增 IPC / 放宽 CSP；
 *   - 每个模板的 endpoint 都过 validateEndpoint（公网必须 https），不会诱导用户
 *     把 Key 发到明文 http；
 *   - 只做「预填地址与模型名」，绝不携带/回传任何 Key，模板数据安全可公开。
 *
 * 默认推荐 GLM-4.7-Flash：智谱开放平台的免费文本模型（200K 上下文、支持 Function
 * Calling），OpenAI 兼容、国内直连、无需信用卡。注意新一代 GLM-5.3-Flash 虽带
 * Flash 后缀却收费（约 0.8/2.8 元每百万 Tokens），单列为「低价」模板；
 * 免费档具体额度/模型名会变，UI 上标注「以官网为准」，避免把营销数字当承诺。
 */
export const AI_CHAT_PRESETS = [
  {
    id: "glm-4.7-flash",
    label: "智谱 GLM-4.7-Flash（免费）",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4.7-flash",
    note: "国内直连、OpenAI 兼容、支持工具调用；单价标免费，额度与模型名以官网控制台为准。",
  },
  {
    id: "glm-5.3-flash",
    label: "智谱 GLM-5.3-Flash（低价）",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
    note: "更强但非免费：输入约 0.8 元 / 输出约 2.8 元每百万 Tokens，以官网为准。",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    note: "国内直连，单价低；新用户额度会过期。",
  },
  {
    id: "kimi",
    label: "Kimi（月之暗面）",
    endpoint: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    note: "中文长文本见长；实名后发代金券。",
  },
  {
    id: "ollama",
    label: "Ollama（本机模型）",
    endpoint: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
    note: "本机回环、无需 Key；模型名按本地已拉取的改。",
  },
];

/** 端点合法性：https 任意主机；http 仅限回环。返回 { ok, error? } */
export function validateEndpoint(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return { ok: false, error: "请填写 API 地址" };
  if (raw.length > MAX_ENDPOINT) return { ok: false, error: "API 地址过长" };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "API 地址不是合法 URL" };
  }
  if (u.protocol === "https:") return { ok: true };
  if (u.protocol === "http:" && LOOPBACK.has(u.hostname.toLowerCase())) return { ok: true };
  if (u.protocol === "http:")
    return { ok: false, error: "公网地址必须用 https，明文 http 会泄露 API Key" };
  return { ok: false, error: "只支持 http(s) 地址" };
}

/** 脱敏显示：sk-abcdef...xyz → 「sk-***xyz」；短串全隐 */
export function maskKey(key) {
  const s = String(key || "");
  if (!s) return "";
  if (s.length <= 6) return "***";
  return s.slice(0, 3) + "***" + s.slice(-3);
}

export function createAiChatConfig({ dir, onLog } = {}) {
  if (!dir) throw new Error("aichat config 需要 dir");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const file = join(dir, "config.json");
  const vault = createSecretVault(dir, { onLog });
  const log = typeof onLog === "function" ? onLog : () => {};

  let cache = { endpoint: "", model: "", keyRef: "" };

  function load() {
    try {
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, "utf8"));
      cache = {
        endpoint: String(raw?.endpoint || "").slice(0, MAX_ENDPOINT),
        model: String(raw?.model || "").slice(0, MAX_MODEL),
        keyRef: String(raw?.keyRef || ""),
      };
    } catch (e) {
      log("读取 AI 对话配置失败：" + (e?.message || e));
    }
  }

  function persist() {
    try {
      writeFileSync(file, JSON.stringify({ version: 1, ...cache }, null, 2) + "\n", "utf8");
    } catch (e) {
      log("写入 AI 对话配置失败：" + (e?.message || e));
    }
  }

  /** 给 UI 的脱敏视图：永远不含明文 key */
  function publicState() {
    const key = vault.open(cache.keyRef);
    // 回环端点（Ollama / LM Studio）通常不需要 key；公网端点必须有 key 才算就绪
    let loopback = false;
    try {
      loopback = LOOPBACK.has(new URL(cache.endpoint).hostname.toLowerCase());
    } catch {
      loopback = false;
    }
    return {
      endpoint: cache.endpoint,
      model: cache.model,
      hasKey: !!key,
      maskedKey: maskKey(key),
      ready: !!(cache.endpoint && cache.model && (key || loopback)),
      presets: AI_CHAT_PRESETS,
    };
  }

  /**
   * 更新配置。apiKey 传 undefined 不动、空串清除、非空覆盖。
   * 返回 { ok, error?, state? }——校验失败不落盘。
   */
  function update(patch = {}) {
    const next = { ...cache };
    if (patch.endpoint !== undefined) {
      const v = validateEndpoint(patch.endpoint);
      if (!v.ok) return { ok: false, error: v.error };
      next.endpoint = String(patch.endpoint).trim().replace(/\/+$/, "");
    }
    if (patch.model !== undefined) next.model = String(patch.model).trim().slice(0, MAX_MODEL);
    if (patch.apiKey !== undefined) {
      const k = String(patch.apiKey).trim();
      next.keyRef = k ? vault.seal(k) : "";
    }
    cache = next;
    persist();
    return { ok: true, state: publicState() };
  }

  /** 给主进程内部用：含明文 key，绝不交给渲染层 */
  function secrets() {
    return { endpoint: cache.endpoint, model: cache.model, apiKey: vault.open(cache.keyRef) };
  }

  load();
  return { publicState, update, secrets, file };
}
