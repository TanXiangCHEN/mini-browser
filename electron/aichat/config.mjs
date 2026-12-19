/**
 * 内置 AI 对话 · 配置存储（多连接）
 *
 * 存什么：一条连接 = 一个 OpenAI 兼容端点 + 一个 API Key + 该 Key 下可选的多个模型。
 * 为什么按连接存：同一个 Key 常能接多个模型（智谱 GLM-4.7/5.3、DeepSeek chat/reasoner），
 * 用户会来回切换；把 Key 和模型绑在一起存，切换时不用重新粘贴密钥。
 *
 * 怎么存：
 *   - 配置文件 userData/aichat/config.json 只存 endpoint / model / vault 引用；
 *   - API Key 明文只进密钥保险库（复用圆桌的 DPAPI / AES-GCM 保险库），
 *     一条连接一个 keyRef，切换连接不影响其他密钥；
 *   - 渲染层只能拿到 maskedKey（脱敏显示），永远拿不到明文。
 *
 * 模型选择两种模式：
 *   - auto（自动）：用该连接的 autoModel（供应商推荐档，智谱优先免费）；
 *   - manual（手动）：用用户在该连接模型列表里指定的 model。
 * 模式切换与连接切换都不需要重新填 Key。
 *
 * 端点校验（与圆桌「仅回环」不同，这里允许公网 https——用户自己的密钥自己的配置）：
 *   - 公网必须 https（明文 http 会把 API Key 泄露给链路）；
 *   - 本机回环（127.0.0.1 / localhost）允许 http（本地模型服务惯例）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSecretVault } from "../roundtable/secrets.mjs";
import {
  normalizeReasoningCapability,
  normalizeReasoningLevel,
  publicReasoningCapability,
} from "./reasoning.mjs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);
const MAX_ENDPOINT = 300;
const MAX_MODEL = 120;
const MAX_LABEL = 60;
const MAX_CONNECTIONS = 20;
const MAX_MODELS = 30;
const ID_RE = /^[a-z0-9_-]{1,64}$/i;

function conservativeCapability() {
  return normalizeReasoningCapability({ toolCalling: true, reasoning: { adapter: "none" } });
}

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
    provider: "glm",
    short: "GLM-4.7-Flash（免费）",
    label: "智谱 GLM-4.7-Flash（免费）",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4.7-flash",
    note: "国内直连、OpenAI 兼容、支持工具调用；单价标免费，额度与模型名以官网控制台为准。",
    capability: conservativeCapability(),
  },
  {
    id: "glm-5.3-flash",
    provider: "glm",
    short: "GLM-5.3-Flash（低价）",
    label: "智谱 GLM-5.3-Flash（低价）",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
    note: "更强但非免费：输入约 0.8 元 / 输出约 2.8 元每百万 Tokens，以官网为准。",
    capability: conservativeCapability(),
  },
  {
    id: "deepseek-flash",
    provider: "deepseek",
    short: "V4.1-Flash-1017（快/省）",
    label: "DeepSeek-V4.1-Flash-1017（快省）",
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
    note: "日常对话、AI 操作网页、长文总结与看图默认用这档：1M 上下文 / 384K 输出，支持图片与工具调用，并发 2500；低峰约 $0.15 输入 / $0.60 输出每百万 tokens，高峰翻倍。",
    capability: conservativeCapability(),
  },
  {
    id: "deepseek-v4-pro",
    provider: "deepseek",
    short: "V4-Pro-0813（强推理）",
    label: "DeepSeek-V4-Pro-0813（强推理）",
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-v4-pro",
    note: "只在复杂推理、长链代码/数学、多步骤 Agent 任务时选它：更慢更贵、不支持图片，并发 500；低峰约 $0.66 输入 / $1.98 输出每百万 tokens，高峰翻倍。",
    capability: conservativeCapability(),
  },
  {
    id: "ark-deepseek-v41-flash",
    provider: "ark",
    short: "V4.1-Flash-1017（方舟）",
    label: "火山方舟 DeepSeek-V4.1-Flash-1017",
    endpoint: "https://ark.cn-beijing.volces.com/api/v3",
    model: "deepseek-v4-1-flash-261017",
    note: "火山方舟托管的 DeepSeek-V4.1-Flash 1017 升级版：1M 上下文、原生看图、支持工具调用（工作模式可直接操作网页）。需在方舟控制台用方舟 API Key 开通模型服务，模型名带日期后缀，别写成官网的 deepseek-flash。",
    capability: conservativeCapability(),
  },
  {
    id: "ark-deepseek-v41-flash-economy",
    provider: "ark",
    short: "V4.1-Flash-经济版（方舟）",
    label: "火山方舟 DeepSeek-V4.1-Flash 经济版",
    endpoint: "https://ark.cn-beijing.volces.com/api/v3",
    model: "deepseek-v4-1-flash-economy-261017",
    note: "与标准版完全相同的模型权重、能力一致，价格更低但生成稍慢；适合成本敏感、不急的工作模式批量任务。同样用方舟 API Key。",
    capability: conservativeCapability(),
  },
  {
    id: "deepseek",
    provider: "deepseek",
    short: "deepseek-chat（旧名兼容）",
    label: "DeepSeek Chat（旧名）",
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    note: "旧别名，实测仍可用但官方模型表已只列 deepseek-flash / deepseek-v4-pro；新任务建议改用快省档。",
    capability: conservativeCapability(),
  },
  {
    id: "deepseek-reasoner",
    provider: "deepseek",
    short: "deepseek-reasoner（旧名兼容）",
    label: "DeepSeek Reasoner（旧名）",
    endpoint: "https://api.deepseek.com/v1",
    model: "deepseek-reasoner",
    note: "旧别名，实测仍可用但官方已不列出；需要更强推理时建议改用 deepseek-v4-pro。",
    capability: conservativeCapability(),
  },
  {
    id: "kimi",
    provider: "kimi",
    short: "moonshot-v1-8k",
    label: "Kimi（月之暗面）",
    endpoint: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    note: "中文长文本见长；实名后发代金券。",
    capability: conservativeCapability(),
  },
  {
    id: "ollama",
    provider: "ollama",
    short: "qwen2.5:7b",
    label: "Ollama（本机模型）",
    endpoint: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
    note: "本机回环、无需 Key；模型名按本地已拉取的改。",
    capability: conservativeCapability(),
  },
];

/** 供应商 = 一个 Key 对应的一组模型；autoModel 是「自动选择」时用的推荐档 */
function providerModels(providerId) {
  return AI_CHAT_PRESETS.filter((p) => p.provider === providerId).map((p) => ({
    id: p.model,
    label: p.short || p.label,
    note: p.note || "",
  }));
}

export const AI_CHAT_PROVIDERS = [
  {
    id: "glm",
    label: "智谱 GLM",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    autoModel: "glm-4.7-flash",
    note: "同一 Key 可切换免费 / 低价模型；自动模式优先用免费档。",
    capability: conservativeCapability(),
    models: providerModels("glm"),
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    endpoint: "https://api.deepseek.com/v1",
    autoModel: "deepseek-flash",
    note: "同一 Key 可切换 V4.1-Flash-1017（快省）与 V4-Pro-0813（强推理）；自动模式用快省档，旧别名保留兼容。",
    capability: conservativeCapability(),
    models: providerModels("deepseek"),
  },
  {
    id: "ark",
    label: "火山方舟（DeepSeek V4.1）",
    endpoint: "https://ark.cn-beijing.volces.com/api/v3",
    autoModel: "deepseek-v4-1-flash-261017",
    note: "方舟托管 DeepSeek：同一方舟 Key 可切标准版 / 经济版；自动模式用 1017 标准版。模型名必须带日期后缀，工具调用与看图均可用。",
    capability: conservativeCapability(),
    models: providerModels("ark"),
  },
  {
    id: "kimi",
    label: "Kimi（月之暗面）",
    endpoint: "https://api.moonshot.cn/v1",
    autoModel: "moonshot-v1-8k",
    note: "同一 Key 下可改其他 moonshot 模型名。",
    capability: conservativeCapability(),
    models: providerModels("kimi"),
  },
  {
    id: "ollama",
    label: "Ollama（本机模型）",
    endpoint: "http://127.0.0.1:11434/v1",
    autoModel: "qwen2.5:7b",
    note: "本机回环无需 Key；按本地已拉取的模型改名字。",
    capability: conservativeCapability(),
    models: providerModels("ollama"),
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

function isLoopback(endpoint) {
  try {
    return LOOPBACK.has(new URL(String(endpoint || "")).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** 自动模式用推荐档；手动模式用用户指定档；两者都允许自由填写模型名兜底 */
export function effectiveModel(conn) {
  if (!conn) return "";
  if (conn.modelMode === "auto")
    return String(conn.autoModel || conn.models?.[0]?.id || conn.model || "").slice(0, MAX_MODEL);
  return String(conn.model || conn.autoModel || conn.models?.[0]?.id || "").slice(0, MAX_MODEL);
}

function normalizeModels(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const m of value.slice(0, MAX_MODELS)) {
    const id = String(m?.id ?? m?.model ?? "")
      .trim()
      .slice(0, MAX_MODEL);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: String(m?.label || id)
        .trim()
        .slice(0, MAX_LABEL),
      note: String(m?.note || "")
        .trim()
        .slice(0, 300),
    });
  }
  return out;
}

function normalizeConnection(raw) {
  const id = String(raw?.id || "")
    .trim()
    .slice(0, 64);
  if (!ID_RE.test(id)) return null;
  const capabilitySource =
    raw?.capability && typeof raw.capability === "object"
      ? raw.capability
      : { toolCalling: raw?.toolCalling, reasoning: raw?.reasoning };
  return {
    id,
    label:
      String(raw?.label || "")
        .trim()
        .slice(0, MAX_LABEL) || id,
    endpoint: String(raw?.endpoint || "")
      .trim()
      .slice(0, MAX_ENDPOINT)
      .replace(/\/+$/, ""),
    keyRef: String(raw?.keyRef || "").slice(0, 200),
    keyId: String(raw?.keyId || "")
      .trim()
      .slice(0, 120),
    models: normalizeModels(raw?.models),
    autoModel: String(raw?.autoModel || "")
      .trim()
      .slice(0, MAX_MODEL),
    modelMode: raw?.modelMode === "manual" ? "manual" : "auto",
    model: String(raw?.model || "")
      .trim()
      .slice(0, MAX_MODEL),
    capability: normalizeReasoningCapability(capabilitySource),
  };
}

export function createAiChatConfig({ dir, onLog } = {}) {
  if (!dir) throw new Error("aichat config 需要 dir");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const file = join(dir, "config.json");
  const vault = createSecretVault(dir, { onLog });
  const log = typeof onLog === "function" ? onLog : () => {};

  let cache = {
    version: 2,
    activeId: "",
    connections: [],
    cliAnything: true,
    webSearchEnabled: false, // S12b：联网开关默认关闭，零外发是默认承诺
    reasoningLevel: "auto",
  };

  function load() {
    try {
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(raw?.connections)) {
        const conns = raw.connections
          .slice(0, MAX_CONNECTIONS)
          .map(normalizeConnection)
          .filter(Boolean);
        const activeId = String(raw?.activeId || "");
        cache = {
          version: 2,
          connections: conns,
          activeId: conns.some((c) => c.id === activeId) ? activeId : conns[0]?.id || "",
          cliAnything: raw.cliAnything !== false,
          webSearchEnabled: raw.webSearchEnabled === true,
          reasoningLevel: normalizeReasoningLevel(raw.reasoningLevel, "auto"),
        };
        return;
      }
      // 旧版单份配置 → 一条 primary 连接，keyRef 直接复用，用户零迁移
      if (raw?.endpoint) {
        const c = normalizeConnection({
          id: "primary",
          label: "原有配置",
          endpoint: raw.endpoint,
          keyRef: raw.keyRef,
          model: raw.model,
          modelMode: "manual",
          models: [],
        });
        if (c)
          cache = {
            version: 2,
            activeId: "primary",
            connections: [c],
            cliAnything: raw.cliAnything !== false,
            webSearchEnabled: raw.webSearchEnabled === true,
            reasoningLevel: normalizeReasoningLevel(raw.reasoningLevel, "auto"),
          };
      }
    } catch (e) {
      log("读取 AI 对话配置失败：" + (e?.message || e));
    }
  }

  function persist() {
    try {
      writeFileSync(
        file,
        JSON.stringify(
          {
            version: 2,
            activeId: cache.activeId,
            connections: cache.connections,
            cliAnything: cache.cliAnything !== false,
            webSearchEnabled: cache.webSearchEnabled === true,
            reasoningLevel: cache.reasoningLevel,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
    } catch (e) {
      log("写入 AI 对话配置失败：" + (e?.message || e));
    }
  }

  function activeConn() {
    return cache.connections.find((c) => c.id === cache.activeId) || null;
  }

  /** 给 UI 的脱敏视图：永远不含明文 key（按 keyRef → 明文 的读取函数拼装） */
  function stateFromKeys(openKey) {
    const active = activeConn();
    const key = active ? openKey(active.keyRef) : "";
    return {
      version: 2,
      cliAnything: cache.cliAnything !== false,
      webSearchEnabled: cache.webSearchEnabled === true,
      reasoningLevel: cache.reasoningLevel,
      endpoint: active?.endpoint || "",
      model: effectiveModel(active),
      hasKey: !!key,
      maskedKey: maskKey(key),
      ready: !!(active?.endpoint && effectiveModel(active) && (key || isLoopback(active.endpoint))),
      capability: publicReasoningCapability(active?.capability),
      activeId: cache.activeId,
      connections: cache.connections.map((c) => {
        const k = openKey(c.keyRef);
        return {
          id: c.id,
          label: c.label,
          endpoint: c.endpoint,
          keyId: c.keyId,
          hasKey: !!k,
          maskedKey: maskKey(k),
          ready: !!(c.endpoint && effectiveModel(c) && (k || isLoopback(c.endpoint))),
          modelMode: c.modelMode,
          model: effectiveModel(c),
          autoModel: c.autoModel,
          models: c.models,
          capability: publicReasoningCapability(c.capability),
        };
      }),
      presets: AI_CHAT_PRESETS,
      providers: AI_CHAT_PROVIDERS,
    };
  }

  /** 给 UI 的脱敏视图：永远不含明文 key */
  function publicState() {
    return stateFromKeys((ref) => vault.open(ref));
  }

  /**
   * 异步脱敏视图：DPAPI 解密走异步子进程，不阻塞主进程事件循环。
   * 启动时渲染层查配置（aichat:config-get）走这条；同步 publicState 保留给内部/测试。
   */
  async function publicStateAsync() {
    const refs = new Set(cache.connections.map((c) => c.keyRef));
    const keyOf = new Map();
    await Promise.all(
      [...refs].map(async (ref) => {
        keyOf.set(String(ref ?? ""), await vault.openAsync(ref));
      }),
    );
    return stateFromKeys((ref) => keyOf.get(String(ref ?? "")) || "");
  }

  /**
   * 更新配置。支持三类操作，可一次传多个：
   *   - 旧式 endpoint/model/apiKey：作用于当前连接（兼容旧调用方）；
   *   - activeId：切换当前连接（不碰任何 Key）；
   *   - connection：新增或更新一条连接，apiKey undefined=不动/空串=清除/非空=覆盖；
   *   - removeConnectionId：删除一条连接（保险库密文保留，避免误删不可恢复）。
   * 返回 { ok, error?, state? }——校验失败不落盘。
   */
  function update(patch = {}) {
    const next = {
      version: 2,
      activeId: cache.activeId,
      connections: cache.connections.map((c) => ({ ...c, models: [...c.models] })),
      cliAnything: cache.cliAnything !== false,
      webSearchEnabled: cache.webSearchEnabled === true,
      reasoningLevel: cache.reasoningLevel,
    };
    if (patch.cliAnything !== undefined) next.cliAnything = !!patch.cliAnything;
    if (patch.webSearchEnabled !== undefined) next.webSearchEnabled = !!patch.webSearchEnabled;
    if (patch.reasoningLevel !== undefined) {
      const raw = String(patch.reasoningLevel || "")
        .trim()
        .toLowerCase();
      if (!["auto", "fast", "balanced", "deep"].includes(raw)) {
        return { ok: false, error: "推理档位只能是 auto、fast、balanced 或 deep" };
      }
      next.reasoningLevel = raw;
    }

    const legacy =
      patch.endpoint !== undefined || patch.model !== undefined || patch.apiKey !== undefined;
    if (legacy) {
      let c = next.connections.find((x) => x.id === next.activeId);
      if (!c) {
        c = normalizeConnection({ id: "primary", label: "原有配置", models: [] });
        next.connections.push(c);
        next.activeId = "primary";
      }
      if (patch.endpoint !== undefined) {
        const v = validateEndpoint(patch.endpoint);
        if (!v.ok) return { ok: false, error: v.error };
        c.endpoint = String(patch.endpoint).trim().replace(/\/+$/, "");
      }
      if (patch.model !== undefined) c.model = String(patch.model).trim().slice(0, MAX_MODEL);
      if (patch.apiKey !== undefined) {
        const k = String(patch.apiKey).trim();
        c.keyRef = k ? vault.seal(k) : "";
      }
    }

    if (patch.connection && typeof patch.connection === "object") {
      const p = patch.connection;
      let id = String(p.id || "")
        .trim()
        .slice(0, 64);
      if (!id) id = "c-" + Date.now().toString(36);
      if (!ID_RE.test(id)) return { ok: false, error: "连接标识只能用字母、数字、下划线和连字符" };
      let c = next.connections.find((x) => x.id === id);
      if (!c) {
        if (next.connections.length >= MAX_CONNECTIONS)
          return { ok: false, error: "连接数量已达上限（20）" };
        c = normalizeConnection({ id, label: id, models: [] });
        next.connections.push(c);
      }
      if (p.label !== undefined) c.label = String(p.label).trim().slice(0, MAX_LABEL) || id;
      if (p.keyId !== undefined) c.keyId = String(p.keyId).trim().slice(0, 120);
      if (p.endpoint !== undefined) {
        const v = validateEndpoint(p.endpoint);
        if (!v.ok) return { ok: false, error: v.error };
        c.endpoint = String(p.endpoint).trim().replace(/\/+$/, "");
      }
      if (p.models !== undefined) c.models = normalizeModels(p.models);
      if (p.autoModel !== undefined) c.autoModel = String(p.autoModel).trim().slice(0, MAX_MODEL);
      if (p.modelMode !== undefined) c.modelMode = p.modelMode === "manual" ? "manual" : "auto";
      if (p.model !== undefined) c.model = String(p.model).trim().slice(0, MAX_MODEL);
      if (p.capability !== undefined) {
        c.capability = normalizeReasoningCapability(p.capability);
      } else if (p.toolCalling !== undefined || p.reasoning !== undefined) {
        c.capability = normalizeReasoningCapability({
          toolCalling: p.toolCalling,
          reasoning: p.reasoning,
        });
      }
      // 只接受明文 apiKey 并当场 seal；不接收 UI 传来的 keyRef，防伪造引用
      if (p.apiKey !== undefined) {
        const k = String(p.apiKey).trim();
        c.keyRef = k ? vault.seal(k) : "";
      }
    }

    if (patch.removeConnectionId !== undefined) {
      const id = String(patch.removeConnectionId);
      const i = next.connections.findIndex((c) => c.id === id);
      if (i >= 0) next.connections.splice(i, 1);
      if (next.activeId === id) next.activeId = next.connections[0]?.id || "";
    }

    if (patch.activeId !== undefined) {
      const id = String(patch.activeId || "");
      if (!next.connections.some((c) => c.id === id))
        return { ok: false, error: "要切换的连接不存在" };
      next.activeId = id;
    }

    if (!next.connections.some((c) => c.id === next.activeId))
      next.activeId = next.connections[0]?.id || "";

    cache = next;
    persist();
    return { ok: true, state: publicState() };
  }

  /** 给主进程内部用：含明文 key，绝不交给渲染层 */
  function secrets() {
    const active = activeConn();
    return active
      ? {
          endpoint: active.endpoint,
          model: effectiveModel(active),
          apiKey: vault.open(active.keyRef),
          capability: normalizeReasoningCapability(active.capability),
          reasoningLevel: cache.reasoningLevel,
        }
      : {
          endpoint: "",
          model: "",
          apiKey: "",
          capability: conservativeCapability(),
          reasoningLevel: cache.reasoningLevel,
        };
  }

  /**
   * 给主进程内部用：failover 有序候选链（含明文 key，绝不交给渲染层）。
   * active 排第一，其余连接按配置顺序；只收「就绪」的连接（有地址、有模型、
   * 且公网有 key / 回环可无 key），避免把不可用档位放进链里白白浪费一次超时。
   * 去重按 endpoint+model+keyRef，防止误加重复连接导致同一档重试多次。
   * 单连接时返回长度 1 的链——调用方行为与旧的 secrets() 完全一致。
   */
  function failoverChain() {
    const order = [...cache.connections].sort((a, b) => {
      if (a.id === cache.activeId) return -1;
      if (b.id === cache.activeId) return 1;
      return 0;
    });
    const out = [];
    const seen = new Set();
    for (const c of order) {
      const model = effectiveModel(c);
      if (!c.endpoint || !model) continue;
      const key = vault.open(c.keyRef);
      if (!key && !isLoopback(c.endpoint)) continue;
      const dedup = c.endpoint + "\u0000" + model + "\u0000" + (key || "");
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      out.push({
        id: c.id,
        provider: c.id, // 事件只暴露 id/label，不暴露 endpoint 与 key
        label: c.label,
        endpoint: c.endpoint,
        model,
        apiKey: key,
        capability: normalizeReasoningCapability(c.capability),
        isActive: c.id === cache.activeId,
      });
    }
    return out;
  }

  load();
  return { publicState, publicStateAsync, update, secrets, failoverChain, file };
}
