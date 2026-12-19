/**
 * 内置 AI 对话 · OpenAI 兼容流式客户端
 *
 * 只做一件事：POST {endpoint}/chat/completions（stream: true），把 SSE 增量
 * 解析成统一事件回调：
 *   onDelta(text)      —— 正文增量
 *   onToolCall(calls)  —— 一轮结束时的完整工具调用清单（增量已合并）
 *   onDone()           —— 正常结束
 *
 * 兼容三种真实端点行为：
 *   1. 标准 SSE：data: {...}\n\n，delta.content / delta.tool_calls 分片；
 *   2. 端点忽略 stream 直接回整块 JSON（本地小模型常见）；
 *   3. tool_calls 分片按 index 合并，arguments 是字符串需最后 JSON.parse。
 *
 * 安全：Authorization 头由调用方传入；本模块不持久化任何内容；AbortSignal 可随时中断。
 */
import { buildChatRequest } from "./request-shape.mjs";
import { withReasoningCapability } from "./reasoning.mjs";

const HTTP_TIMEOUT_MS = 120_000;
const MAX_SSE_LINE = 1_000_000; // 防御异常端点刷超长行

/**
 * 限流自动重试。工作模式一轮会产生多次模型请求（6 轮工具循环），
 * 免费模型（如 GLM-4.7-Flash）很容易撞频率上限，直接报错会中断整个任务。
 * 策略：只重试「临时限流」，不重试「额度用尽」（重试也无意义）。
 */
const DEFAULT_RETRY_MAX = 3; // 最多重试次数（不含首次请求）
const RETRY_BASE_MS = 1_200; // 首次等待，之后指数翻倍
const RETRY_MAX_DELAY_MS = 8_000;
const RETRY_AFTER_MAX_MS = 60_000;
const RETRY_AFTER_MAX_WAIT_MS = 15_000;

/** 从错误详情里抽智谱错误码（如 1305），没有则返回空串 */
export function errorCodeOf(detail) {
  const m = String(detail || "").match(/["']?code["']?\s*[:：]\s*["']?(\d{4})["']?/);
  return m ? m[1] : "";
}

/**
 * 区分三类错误，决定能不能重试。
 * 智谱码：1301 并发限制 / 1305 访问量过大 / 1306 频率过高 → 临时限流；
 *        1302 余额不足 / 1303 欠费 → 额度类，重试无意义。
 * @returns {{kind:'retry'|'quota'|'none', code:string}}
 */
export function rateLimitKind(status, detail) {
  const d = String(detail || "");
  const code = errorCodeOf(d);
  // 额度类优先：HTTP 429 也可能携带余额不足码，别误判成可重试。
  // SetLimitExceeded 是火山方舟「安心体验模式额度耗尽 / 模型用量上限」的码（HTTP 429），
  // 属于额度类，重试无意义——必须判成 quota，否则会白重试并让 UI 误显示成「临时限流」。
  if (
    /1302|1303|余额不足|额度用尽|欠费|insufficient\s*quota|quota\s*exceeded|exhausted|set\s*limit\s*exceeded/i.test(
      d,
    )
  )
    return { kind: "quota", code };
  if (
    /1301|1305|1306|rate.?limit|too\s*many\s*requests|concurrent\s*limit|访问量过大|请求频率过高|稍后再试/i.test(
      d,
    )
  )
    return { kind: "retry", code };
  if (status === 429) return { kind: "retry", code };
  return { kind: "none", code };
}

/** 指数退避 + jitter，避免多窗口同时撞限流后同步重试打第二次 */
export function retryDelayMs(attempt, seed = 0.5) {
  const raw = RETRY_BASE_MS * Math.pow(2, Math.max(0, attempt - 1));
  const capped = Math.min(raw, RETRY_MAX_DELAY_MS);
  const jitter = 0.75 + Math.min(1, Math.max(0, seed)) * 0.5; // 0.75~1.25
  return Math.round(capped * jitter);
}

/** Parse standard Retry-After and common rate-limit reset hints. */
export function retryAfterMsOf(headers, detail = "", now = Date.now()) {
  const get = (name) => {
    try {
      return typeof headers?.get === "function" ? headers.get(name) : "";
    } catch {
      return "";
    }
  };
  for (const name of ["retry-after", "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
    const raw = String(get(name) || "").trim();
    if (!raw) continue;
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, Math.ceil(Number(raw) * 1000)));
    }
    const ms = /^(\d+(?:\.\d+)?)ms$/i.exec(raw);
    if (ms) return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, Math.ceil(Number(ms[1]))));
    const seconds = /^(\d+(?:\.\d+)?)s$/i.exec(raw);
    if (seconds)
      return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, Math.ceil(Number(seconds[1]) * 1000)));
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, at - now));
  }
  const hinted = /(?:retry|reset)[^\d]{0,20}(\d+(?:\.\d+)?)\s*(ms|s)?/i.exec(String(detail || ""));
  if (hinted) {
    const amount = Number(hinted[1]) * (String(hinted[2] || "s").toLowerCase() === "ms" ? 1 : 1000);
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, Math.ceil(amount)));
  }
  return 0;
}

/**
 * 给错误打上结构化 code（消息文案保持原样，不影响既有 UI 与测试）。
 * failover 包装层只读这个 code 决定是否切换，不靠匹配中文文案猜测。
 */
function taggedError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** HTTP 失败对应的 failover code：只有 401/403/5xx 可切，额度/限流/400 不可切 */
function failoverCodeFor(status, kind) {
  if (status === 401 || status === 403) return "AUTH_FAILED";
  if (status === 404) return "ENDPOINT_NOT_FOUND";
  if (status === 400) return "BAD_REQUEST";
  if (kind?.kind === "quota") return "QUOTA_EXHAUSTED";
  if (status === 429 || kind?.kind === "retry") return "RATE_LIMITED";
  if (status >= 500) return "SERVER_ERROR";
  return "HTTP_ERROR";
}

/**
 * 判断一个失败是否值得切到下一条连接。
 * 只切「故障」：网络错/超时/5xx/认证失效/端点路径不存在（404，换 provider 可能就好了）。
 * 不切：额度用尽、限流已重试耗尽、400 参数不支持、用户主动停止——这些换一条也不会更好，
 * 且额度类切换可能带来未预期的费用。
 */
export function failoverErrorOf(err) {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  if (code === "ABORTED" || /已停止/.test(msg)) return { switchable: false, code: "ABORTED" };
  if (code === "TIMEOUT" || /请求超时/.test(msg)) return { switchable: true, code: "TIMEOUT" };
  if (code === "NETWORK" || /连不上模型服务/.test(msg))
    return { switchable: true, code: "NETWORK" };
  if (code === "AUTH_FAILED") return { switchable: true, code };
  if (code === "ENDPOINT_NOT_FOUND") return { switchable: true, code };
  if (code === "SERVER_ERROR") return { switchable: true, code };
  return { switchable: false, code: code || "NON_SWITCHABLE" };
}

/** 可中断的等待：用户点「停止」时立即返回，不干等到退避结束 */
function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener?.("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener?.("abort", done, { once: true });
  });
}

/** 从单个 SSE JSON 块取正文增量（兼容 OpenAI / 部分兼容端点的整块回包） */
export function contentDeltaOf(json) {
  if (!json || typeof json !== "object") return "";
  return String(
    json.choices?.[0]?.delta?.content ??
      json.choices?.[0]?.message?.content ??
      json.message?.content ??
      "",
  );
}

/**
 * 从单个 SSE JSON 块取推理增量（DeepSeek reasoner / 带 think 的兼容端点）。
 * 兼容三种常见字段：delta.reasoning_content / delta.reasoning / message.reasoning_content。
 * 非推理模型这些字段缺失，返回空串，调用方行为完全不变。
 */
export function reasoningDeltaOf(json) {
  if (!json || typeof json !== "object") return "";
  const d = json.choices?.[0]?.delta ?? {};
  return String(
    d.reasoning_content ?? d.reasoning ?? json.choices?.[0]?.message?.reasoning_content ?? "",
  );
}

/**
 * 把 delta.tool_calls 分片合并进 acc（按 OpenAI 的 index 语义）。
 * acc: [{ id, name, argsText }]；返回是否发生变化。
 */
export function mergeToolCallDeltas(acc, deltas) {
  if (!Array.isArray(deltas)) return false;
  let changed = false;
  for (const d of deltas) {
    if (!d || typeof d !== "object") continue;
    const idx = Number.isInteger(d.index) ? d.index : acc.length ? acc.length - 1 : 0;
    while (acc.length <= idx) acc.push({ id: "", name: "", argsText: "" });
    const slot = acc[idx];
    if (d.id) slot.id = String(d.id);
    if (d.function?.name) slot.name += String(d.function.name);
    if (d.function?.arguments) slot.argsText += String(d.function.arguments);
    changed = true;
  }
  return changed;
}

/** 整块 JSON 里的 message.tool_calls → 统一结构 */
export function toolCallsFromMessage(json) {
  const list = json?.choices?.[0]?.message?.tool_calls ?? json?.message?.tool_calls;
  if (!Array.isArray(list)) return [];
  return list
    .filter((t) => t && typeof t === "object")
    .map((t) => ({
      id: String(t.id || ""),
      name: String(t.function?.name || t.name || ""),
      argsText: typeof t.function?.arguments === "string" ? t.function.arguments : "",
    }));
}

/** 合并后的 argsText → 参数对象；坏 JSON 不炸，回 {} 由工具层报参数错 */
function parseArgs(argsText) {
  if (!argsText) return {};
  try {
    const v = JSON.parse(argsText);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** 端点 URL 归一：允许用户填到 /v1 或更浅的一层 */
export function chatCompletionsUrl(endpoint) {
  const base = String(endpoint || "").replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) return base;
  return base + "/chat/completions";
}

/**
 * 发起一轮流式对话。
 * @param {object} p
 *   endpoint / apiKey / model 必填；messages 为 OpenAI 消息数组；
 *   tools 可选（OpenAI tools schema）；signal 可中断；
 *   retry 可选 {max,baseMs,seed,sleep} 覆盖重试参数（测试/高级用法）。
 * @param {object} opts
 *   onDelta(text) 正文增量；onRetry(info) 每次限流重试前回调（供 UI 提示）。
 * @returns {Promise<{ text, toolCalls: [{id,name,args}], finishReason }>}
 */
export async function chatCompletion(p, { onDelta, onRetry, onUsage, onReasoning } = {}) {
  const url = chatCompletionsUrl(p.endpoint);
  // 请求 usage：OpenAI 兼容端点在流末尾回 token 计数（不认识的字段端点会忽略，
  // 不会导致请求失败）。仅在调用方要统计时附加，避免给老端点增加无谓字段。
  const body = buildChatRequest({
    model: p.model,
    messages: p.messages,
    stream: true,
    temperature: p.temperature ?? 0.7,
    includeUsage: typeof onUsage === "function",
    tools: p.tools,
    capability: p.capability,
    reasoning: p.reasoning,
    reasoningLevel: p.reasoningLevel,
  });

  const ctrl = new AbortController();
  const outer = p.signal;
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);

  // 重试参数：p.retry 可覆盖（测试用 0 等待加速）
  const retryOpt = p.retry && typeof p.retry === "object" ? p.retry : {};
  const retryMax = Math.max(0, Math.min(6, Number(retryOpt.max ?? DEFAULT_RETRY_MAX)));
  const retryBaseMs = Math.max(0, Number(retryOpt.baseMs ?? RETRY_BASE_MS));
  const retrySeed = Number(retryOpt.seed ?? 0.5);
  const sleep = typeof retryOpt.sleep === "function" ? retryOpt.sleep : abortableSleep;

  /** 发一次请求；只把「非 200 响应」交回循环判定，网络异常直接抛 */
  async function requestOnce() {
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        ...(p.apiKey ? { Authorization: "Bearer " + p.apiKey } : {}),
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  }

  let res;
  try {
    // 请求阶段循环：临时限流 → 退避重试；额度/其它错误 → 立即抛
    for (let attempt = 0; ; attempt++) {
      try {
        res = await requestOnce();
      } catch (e) {
        if (ctrl.signal.aborted && outer?.aborted) throw taggedError("ABORTED", "已停止");
        if (ctrl.signal.aborted) throw taggedError("TIMEOUT", "请求超时（120 秒无响应）");
        throw taggedError("NETWORK", "连不上模型服务：" + (e?.message || e));
      }
      if (res.ok) break;

      const detail = (await res.text().catch(() => "")).slice(0, 300);
      const kind = rateLimitKind(res.status, detail);
      const retryAfterMs = retryAfterMsOf(res.headers, detail);
      if (kind.kind === "retry" && attempt < retryMax && !ctrl.signal.aborted) {
        const backoffMs =
          retryBaseMs === 0
            ? 0
            : retryDelayMs(attempt + 1, retrySeed) * (retryBaseMs / RETRY_BASE_MS);
        if (retryAfterMs > RETRY_AFTER_MAX_WAIT_MS) {
          const limited = taggedError(
            failoverCodeFor(res.status, kind),
            classifyHttpError(res.status, detail, kind),
          );
          limited.retryAfterMs = retryAfterMs;
          limited.status = res.status;
          throw limited;
        }
        const waitMs = Math.max(backoffMs, retryAfterMs);
        if (onRetry) {
          try {
            onRetry({
              attempt: attempt + 1,
              max: retryMax,
              waitMs,
              code: kind.code,
              retryAfterMs,
            });
          } catch {}
        }
        await sleep(waitMs, ctrl.signal);
        if (outer?.aborted) throw taggedError("ABORTED", "已停止");
        continue;
      }
      const limited = taggedError(
        failoverCodeFor(res.status, kind),
        classifyHttpError(res.status, detail, kind),
      );
      limited.retryAfterMs = retryAfterMs || (res.status === 429 ? 30_000 : 0);
      limited.status = res.status;
      throw limited;
    }

    const contentType = String(res.headers.get("content-type") || "");
    let text = "";
    let finishReason = "";
    const acc = [];
    const reportUsage = (json) => {
      if (typeof onUsage !== "function") return;
      const u = json?.usage;
      if (u && Number.isFinite(Number(u.prompt_tokens || u.total_tokens))) {
        try {
          onUsage({
            prompt: Number(u.prompt_tokens || 0),
            completion: Number(u.completion_tokens || 0),
          });
        } catch {}
      }
    };

    if (!contentType.includes("text/event-stream")) {
      // 端点忽略 stream：整块 JSON
      const json = await res.json().catch(() => null);
      reportUsage(json);
      text = String(contentDeltaOf(json) || "");
      finishReason = String(json?.choices?.[0]?.finish_reason || "");
      for (const t of toolCallsFromMessage(json)) acc.push(t);
      if (text && onDelta) onDelta(text);
      // P8-B：整块回包里的推理内容（同样受脱敏在 session 层约束）
      const wholeReasoning = reasoningDeltaOf(json);
      if (wholeReasoning && typeof onReasoning === "function") {
        try {
          onReasoning(wholeReasoning);
        } catch {}
      }
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (e) {
          if (ctrl.signal.aborted && outer?.aborted) throw taggedError("ABORTED", "已停止");
          throw taggedError("NETWORK", "读取模型回复中断：" + (e?.message || e));
        }
        const { done, value } = chunk;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > MAX_SSE_LINE * 4) throw new Error("端点返回异常（超长数据）");
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data) continue;
          if (data === "[DONE]") continue;
          let json;
          try {
            json = JSON.parse(data);
          } catch {
            continue; // 容忍半行 / 心跳垃圾
          }
          reportUsage(json);
          const delta = contentDeltaOf(json);
          if (delta) {
            text += delta;
            if (onDelta) onDelta(delta);
          }
          const reasoning = reasoningDeltaOf(json);
          if (reasoning && typeof onReasoning === "function") {
            try {
              onReasoning(reasoning);
            } catch {}
          }
          mergeToolCallDeltas(acc, json?.choices?.[0]?.delta?.tool_calls);
          const fr = json?.choices?.[0]?.finish_reason;
          if (fr) finishReason = String(fr);
        }
      }
    }

    const toolCalls = acc
      .filter((t) => t.name)
      .map((t, i) => ({
        id: t.id || "call_" + i,
        name: t.name,
        args: parseArgs(t.argsText),
        // 历史回灌要用原始 JSON 字符串（OpenAI 要求 function.arguments 是 string）
        argsText: t.argsText || "{}",
      }));
    return { text, toolCalls, finishReason };
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener("abort", onAbort);
  }
}

/**
 * 多连接 failover：按有序候选链依次尝试，遇到「故障类」错误切下一条。
 *
 * 三条不可越过的边界：
 *   1. 只在【请求阶段、尚未发出任何正文】失败时切换——流中途断开若切换会让
 *      用户看到两段拼接的正文，这种失败按原样抛出；
 *   2. 额度用尽 / 限流耗尽 / 400 / 用户主动停止一律不切（见 failoverErrorOf）；
 *   3. 候选链长度 ≤1 时退化为单次 chatCompletion，单连接行为完全不变。
 *
 * @param {object} p 同 chatCompletion，另加：
 *   chain: [{ endpoint, apiKey, model, id?, label? }] 有序候选（active 优先）；
 *   startIndex: 上次成功的档位下标，本轮从它开始（会话内锁定，不改持久化配置）。
 * @param {object} opts 同 chatCompletion，另加 onFailover(info) 切换事件。
 */
export async function chatCompletionWithFailover(p, opts = {}) {
  const indexedChain = Array.isArray(p?.chain)
    ? p.chain
        .map((cand, index) => ({ cand, index }))
        .filter((entry) => entry.cand && entry.cand.endpoint && entry.cand.model)
    : [];
  const requiresToolCalling = p?.requiresToolCalling === true;
  const compatible = indexedChain.filter(
    ({ cand }) => !requiresToolCalling || cand.capability?.toolCalling !== false,
  );
  if (requiresToolCalling && compatible.length === 0) {
    throw taggedError("TOOL_CALLING_UNAVAILABLE", "当前模型连接没有声明工具调用能力");
  }
  if (indexedChain.length <= 1) {
    const only = indexedChain[0]?.cand || p;
    const capability = only.capability || p.capability;
    const reasoning =
      p?.reasoning && capability ? withReasoningCapability(p.reasoning, capability) : p.reasoning;
    return chatCompletion(
      {
        ...p,
        endpoint: only.endpoint,
        apiKey: only.apiKey,
        model: only.model,
        capability: only.capability || p.capability,
        reasoning,
      },
      opts,
    );
  }

  const { onDelta, onFailover, ...restOpts } = opts;
  const n = indexedChain.length;
  const start = Math.max(0, Math.min(n - 1, Number(p.startIndex) || 0));
  // P2-A：冷却档跳过，但保留其在原链中的下标，持久化的 startIndex 才不会错位。
  const slots = compatible.map(({ cand, index }) => ({ cand, idx: index }));
  const ready = slots.filter((s) => !s.cand.cooling);
  const pool = ready.length ? ready : slots; // 全冷却 fail-open
  const pos = Math.max(
    0,
    Math.min(
      pool.length - 1,
      pool.findIndex((s) => s.idx === start),
    ),
  );
  // 旋转：上次成功档排第一，其余按原顺序兜底，保证每档一轮且只一轮
  const order = [...pool.slice(pos), ...pool.slice(0, pos)];

  let lastErr = null;
  for (let i = 0; i < order.length; i++) {
    const cand = order[i].cand;
    const realIndex = order[i].idx;
    let emitted = false;
    try {
      const candidateCapability = cand.capability || p.capability;
      const reasoning =
        p?.reasoning && candidateCapability
          ? withReasoningCapability(p.reasoning, candidateCapability)
          : p.reasoning;
      const r = await chatCompletion(
        {
          ...p,
          endpoint: cand.endpoint,
          apiKey: cand.apiKey || "",
          model: cand.model,
          chain: undefined,
          startIndex: undefined,
          capability: cand.capability || p.capability,
          reasoning,
        },
        {
          ...restOpts,
          onDelta: (d) => {
            if (d) emitted = true;
            if (typeof onDelta === "function") onDelta(d);
          },
        },
      );
      if (typeof onFailover === "function") {
        try {
          onFailover({ type: "used", index: realIndex, label: cand.label || cand.id || "" });
        } catch {}
      }
      return r;
    } catch (e) {
      lastErr = e;
      const verdict = failoverErrorOf(e);
      const next = order[i + 1];
      if (!next || !verdict.switchable || emitted || p?.signal?.aborted) throw e;
      if (typeof onFailover === "function") {
        try {
          onFailover({
            type: "switched",
            from: cand.label || cand.id || "#" + i,
            to: next.cand.label || next.cand.id || "#" + (i + 1),
            reason: verdict.code,
          });
        } catch {}
      }
    }
  }
  throw lastErr || new Error("所有模型连接均不可用");
}

function classifyHttpError(status, detail, kind) {
  const d = detail ? "：" + detail : "";
  const k = kind || rateLimitKind(status, detail);
  if (res401or403(status)) return "API Key 无效或没有权限（HTTP " + status + "）" + d;
  if (status === 404) return "端点路径不对（HTTP 404），检查 API 地址是否填到 /v1 一层" + d;
  if (status === 400) return "请求被拒绝（HTTP 400），可能是模型名不对或不支持工具调用" + d;
  if (k.kind === "quota")
    return "模型额度已用尽或账户欠费，免费模型可换其它渠道或稍后再试（HTTP " + status + "）" + d;
  if (status === 429 || k.kind === "retry")
    return (
      "模型访问量过大，已自动重试仍被限流；请稍后再试或换用其它模型（HTTP " + status + "）" + d
    );
  if (status >= 500) return "模型服务内部错误（HTTP " + status + "），稍后再试" + d;
  return "模型服务返回 HTTP " + status + d;
}

function res401or403(status) {
  return status === 401 || status === 403;
}
