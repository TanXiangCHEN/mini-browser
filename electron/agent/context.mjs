/**
 * AI 驾驶「当前页上下文」读取器（P2 长板差异化）。
 *
 * 边界：
 * - 只读当前活动标签的 title / url / 正文摘要，不读任何输入值、cookie、令牌；
 * - 摘要有长度上限，且只取可见正文的文本，绝不把整页 HTML 交给渲染层或外部 AI；
 * - 纯函数模块，不碰 Electron / ipcMain，便于单测与在 check-agent 里直接验证。
 *
 * 它由 p1/register.mjs 挂到 agent:context IPC（走 assertTrustedSender 守卫），
 * 渲染层拿到的是纯数据，只用于「AI 在做什么」面板与侧栏展示。
 */
export const CONTEXT_TEXT_LIMIT = 1200;
export const CONTEXT_TITLE_LIMIT = 200;

/** 从 wc 安全读取当前页上下文；任何异常都退化为「空上下文」而不是抛错 */
export async function readPageContext(wc, { textLimit = CONTEXT_TEXT_LIMIT } = {}) {
  const empty = { ok: false, title: "", url: "", text: "", reason: "no-page" };
  if (!wc || typeof wc.getURL !== "function" || wc.isDestroyed?.()) return empty;
  let url = "";
  let title = "";
  try {
    url = String(wc.getURL() || "");
    title = String(wc.getTitle() || "");
  } catch {
    return empty;
  }
  if (!url || url === "about:blank") return { ...empty, reason: "blank" };

  // 上限必须在页面读取和返回处取同一个值：旧调用方默认 1200，
  // 内置 AI 对话显式传 PAGE_TEXT_LIMIT(6000)，两处口径不能分叉。
  const limit = Math.max(1, Math.min(Number(textLimit) || CONTEXT_TEXT_LIMIT, 8000));
  let text = "";
  try {
    if (typeof wc.executeJavaScript === "function") {
      text = await wc.executeJavaScript(
        `String(document.body && document.body.innerText || '').replace(/\\s+/g,' ').trim().slice(0, ${limit})`,
      );
    }
  } catch {
    text = ""; // 读取失败不影响标题/URL 返回
  }
  return {
    ok: true,
    title: title.slice(0, CONTEXT_TITLE_LIMIT),
    url,
    text: String(text || "").slice(0, limit),
    at: Date.now(),
  };
}

/**
 * 供外部 AI 的紧凑上下文行（沿袭 11-27 的 ≤60 字 briefResult 口径）：
 * 只保留 host + 标题 + 摘要前若干字，避免把整页文本塞进报文。
 */
export function compactContext(ctx, maxChars = 180) {
  if (!ctx || !ctx.ok) return "";
  let host = "";
  try {
    host = new URL(ctx.url).hostname;
  } catch {
    host = ctx.url;
  }
  const head = [ctx.title, host].filter(Boolean).join(" · ");
  const body = ctx.text ? "｜" + ctx.text : "";
  return (head + body).slice(0, Math.max(1, maxChars));
}
