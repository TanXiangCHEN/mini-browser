/**
 * 多 AI 圆桌 · 本地模型路由
 *
 * 每位嘉宾可配置多个候选端点（routes）。按「角色 → 能力偏好」排序候选，
 * 再用 /models（OpenAI 兼容）或 /api/tags（Ollama）做轻量能力探测；
 * 某端点失败时标记冷却，下一轮自动改用其他候选，不让所有嘉宾挤一个端点。
 *
 * 只发本机回环地址；探测失败不影响发言，仅影响排序。
 */
import { isLoopbackUrl, sanitizeText } from "./adapters.mjs";

const PROBE_TTL = 60_000;
const FAILURE_COOLDOWN = 30_000;
const PROBE_TIMEOUT = 2500;

const CAPABILITY_PATTERNS = [
  ["reasoning", /r1|o1|deepseek|qwq|think|reason|推理/i],
  ["code", /coder|codeg|starcoder|代码/i],
  ["vision", /vl|vision|llava|视觉/i],
  ["fast", /0\.5b|1b|1\.5b|tiny|mini|phi|fast|轻量/i],
];

/** 从模型名推断能力；显式 capability 优先 */
export function capabilityOf(candidate = {}) {
  const explicit = sanitizeText(candidate.capability, 30).toLowerCase();
  if (explicit) return explicit;
  const name = String(candidate.model || "");
  for (const [capability, re] of CAPABILITY_PATTERNS) if (re.test(name)) return capability;
  return "general";
}

/** 职务 / 风格 → 能力偏好。审阅与摘要用小模型，架构与规划用推理模型 */
export function preferredCapabilities(p = {}) {
  const text = String((p.role || "") + " " + (p.hint || ""));
  const prefs = [];
  if (/审|查|review|质检|校验/i.test(text)) prefs.push("fast");
  if (/摘要|总结|汇总|summary/i.test(text)) prefs.push("fast");
  if (/推理|架构|规划|方案|reason/i.test(text)) prefs.push("reasoning");
  if (/代码|开发|编码|code/i.test(text)) prefs.push("code");
  if (/图|视觉|截图|vision/i.test(text)) prefs.push("vision");
  return prefs.length ? prefs : ["general"];
}

function probeUrl(candidate) {
  const base = String(candidate.endpoint || "").replace(/\/+$/, "");
  if (!isLoopbackUrl(base)) return "";
  if (candidate.adapter === "ollama-http") return base + "/api/tags";
  return base.endsWith("/v1") ? base + "/v1/models" : base + "/models";
}

/**
 * @param {Function} fetchImpl 网络实现
 * @param {Function} onLog 日志
 * @param {object} [persistence] 可选冷却持久化适配器 { load(): object, save(obj): void }
 *   传入后，端点失败冷却写入磁盘，进程重启不会立刻重试坏端点。
 */
export function createModelRouter(fetchImpl, onLog = () => {}, persistence = null) {
  const probes = new Map();
  const failures = new Map();

  // 从磁盘恢复尚未过期的冷却；过期项直接丢弃，避免长期占用
  if (persistence?.load) {
    try {
      const saved = persistence.load() || {};
      const now = Date.now();
      for (const [k, until] of Object.entries(saved)) {
        if (Number.isFinite(until) && until > now) failures.set(k, until);
      }
    } catch (e) {
      onLog("恢复路由冷却失败：" + (e?.message || e));
    }
  }
  const persistFailures = () => {
    if (!persistence?.save) return;
    try {
      persistence.save(Object.fromEntries(failures));
    } catch (e) {
      onLog("保存路由冷却失败：" + (e?.message || e));
    }
  };

  function keyOf(candidate) {
    return [candidate.adapter || "", candidate.endpoint || "", candidate.model || ""].join("|");
  }

  function health(candidate) {
    return (failures.get(keyOf(candidate)) || 0) <= Date.now();
  }

  function markFailure(candidate) {
    failures.set(keyOf(candidate), Date.now() + FAILURE_COOLDOWN);
    persistFailures();
  }

  function clearFailure(candidate) {
    failures.delete(keyOf(candidate));
    persistFailures();
  }

  /** 探测模型清单，只缓存能力标签，不缓存令牌 */
  async function probe(candidate) {
    const url = probeUrl(candidate);
    if (!url) return null;
    const key = keyOf(candidate);
    const cached = probes.get(key);
    if (cached && Date.now() - cached.at < PROBE_TTL) return cached;
    try {
      const headers = {};
      if (candidate.apiKey) headers.Authorization = "Bearer " + candidate.apiKey;
      const res = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      const ids = [
        ...(Array.isArray(json?.data) ? json.data.map((m) => m.id) : []),
        ...(Array.isArray(json?.models) ? json.models.map((m) => m.name) : []),
      ].filter(Boolean);
      const result = { at: Date.now(), models: ids.slice(0, 50) };
      probes.set(key, result);
      return result;
    } catch (e) {
      probes.set(key, { at: Date.now(), models: [], error: String(e?.message || e) });
      return null;
    }
  }

  async function probeAll(candidates) {
    await Promise.all(candidates.map((c) => probe(c)));
  }

  /** 排序：能力偏好优先 → 健康端点优先 → 原配置顺序稳定 */
  function orderCandidates(candidates, p = {}) {
    const prefs = preferredCapabilities(p);
    const scored = candidates.map((c, index) => {
      const cap = capabilityOf(c);
      const prefIndex = prefs.indexOf(cap);
      const probeHit = (probes.get(keyOf(c))?.models || []).some((id) =>
        String(c.model || "")
          .toLowerCase()
          .includes(String(id).toLowerCase()),
      );
      return {
        c,
        index,
        score:
          (prefIndex >= 0 ? 100 - prefIndex * 10 : 0) + (probeHit ? 5 : 0) + (health(c) ? 0 : -80),
      };
    });
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored.map((x) => x.c);
  }

  function describe(candidates) {
    return candidates.map((c) => ({
      label: sanitizeText(c.label, 40) || c.model || c.adapter,
      adapter: c.adapter,
      endpoint: c.endpoint,
      model: c.model,
      capability: capabilityOf(c),
      healthy: health(c),
    }));
  }

  return {
    probeAll,
    probes,
    health,
    markFailure,
    clearFailure,
    /** 仅自检：读取当前冷却表（key -> 到期时间戳） */
    cooldowns: () => Object.fromEntries(failures),
    orderCandidates,
    capabilityOf,
    describe,
    probeUrl,
    keyOf,
  };
}
