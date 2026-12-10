/**
 * AI 工作模式 → 工作台产物区的窄桥（P0-B）
 *
 * 纪律：
 *   - artifacts 用惰性 getter：registerAiChat 早于 setupWorkbench，不能构造期抓实例；
 *   - 只登记元信息 + 受控正文，不把任何路径交给渲染层当路径用；
 *   - list/preview/review 必须按 convId 过滤，跨对话 id 一律 NOT_FOUND；
 *   - 桥接失败一律 fail-open：返回结构化错误，不把异常抛回会话工具循环。
 */
const KINDS = new Set(["report", "csv", "json", "text", "note"]);
const MAX_CONV_ID = 80;
const MAX_TITLE = 120;
const MAX_SOURCE_LABEL = 200;
const MAX_SOURCE = 200;
export const MAX_ARTIFACT_BYTES = 256 * 1024;
const TRUNC_MARK = "…（已截断）";

function cleanText(value, max, fallback = "") {
  return String(value ?? "")
    // 只清洗控制字符，不拼接任何路径；sourceLabel 永远只是标签
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max) || fallback;
}

function clampContent(raw) {
  const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "", null, 2);
  const body = String(text ?? "");
  const buf = Buffer.from(body, "utf8");
  if (buf.length <= MAX_ARTIFACT_BYTES) return { content: body, truncated: false };
  const room = MAX_ARTIFACT_BYTES - Buffer.byteLength(TRUNC_MARK, "utf8");
  return {
    content: buf.subarray(0, Math.max(0, room)).toString("utf8") + TRUNC_MARK,
    truncated: true,
  };
}

export function createArtifactBridge({ artifacts, now = () => Date.now(), log = () => {} } = {}) {
  const zone = () => {
    try {
      const value = typeof artifacts === "function" ? artifacts() : artifacts;
      return value && typeof value.add === "function" ? value : null;
    } catch (e) {
      log("产物区不可用：" + (e?.message || e));
      return null;
    }
  };
  const unavailable = () => ({ ok: false, code: "ARTIFACT_UNAVAILABLE" });
  const notFound = () => ({ ok: false, code: "NOT_FOUND" });

  function record(input = {}) {
    const convId = cleanText(input.convId, MAX_CONV_ID);
    if (!convId) return { ok: false, code: "BAD_CONV_ID" };
    const store = zone();
    if (!store) return unavailable();
    const { content, truncated } = clampContent(input.content);
    const kind = KINDS.has(String(input.kind || "")) ? String(input.kind) : "report";
    const baseLabel = cleanText(
      input.sourceLabel || input.source || "AI 工作模式",
      MAX_SOURCE_LABEL - (truncated ? TRUNC_MARK.length : 0),
      "AI 工作模式",
    );
    const payload = {
      taskId: convId,
      groupId: "",
      title: cleanText(input.title, MAX_TITLE, "未命名产物"),
      kind,
      by: "aichat",
      source: cleanText(input.source, MAX_SOURCE),
      sourceLabel: truncated ? baseLabel + TRUNC_MARK : baseLabel,
      content,
    };
    try {
      const r = store.add(payload);
      if (!r || r.ok === false) return { ...(r || {}), ok: false, code: r?.code || "ARTIFACT_UNAVAILABLE" };
      return {
        ok: true,
        artifactId: r.artifactId,
        status: r.status || "pending",
        version: r.version || 1,
        truncated,
        at: now(),
      };
    } catch (e) {
      log("产物登记失败：" + (e?.message || e));
      return unavailable();
    }
  }

  function list({ convId } = {}) {
    const id = cleanText(convId, MAX_CONV_ID);
    if (!id) return { ok: false, code: "BAD_CONV_ID" };
    const store = zone();
    if (!store) return unavailable();
    try {
      return { ok: true, items: store.list({ taskId: id }) };
    } catch (e) {
      log("产物列表读取失败：" + (e?.message || e));
      return unavailable();
    }
  }

  function owned(store, id, convId) {
    try {
      const entry = typeof store.get === "function" ? store.get(String(id || "")) : null;
      return entry && entry.taskId === String(convId || "") ? entry : null;
    } catch {
      return null;
    }
  }

  function preview(id, convId, limit) {
    const store = zone();
    if (!store) return unavailable();
    if (!owned(store, id, convId)) return notFound();
    try {
      return store.preview(String(id), limit);
    } catch (e) {
      log("产物预览失败：" + (e?.message || e));
      return unavailable();
    }
  }

  function review(id, action, convId, note) {
    const act = String(action || "");
    if (act !== "accept" && act !== "reject") return { ok: false, code: "BAD_ACTION" };
    const store = zone();
    if (!store) return unavailable();
    if (!owned(store, id, convId)) return notFound();
    try {
      // 只写产物验收状态；不触发任何文件写入或回滚
      return store.review(String(id), act, { by: "aichat", note: cleanText(note, 500) });
    } catch (e) {
      log("产物验收失败：" + (e?.message || e));
      return unavailable();
    }
  }

  return { record, list, preview, review };
}
