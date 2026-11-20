/**
 * 自定义协议 deep link：让外部浏览器把页面「投回」Mini Browser 抓取。
 *
 * 触发方（Chrome 里的书签/插件）构造：
 *   minibrowser://capture?url=<编码后的目标页>&referer=<...>&title=<...>
 * Mini Browser 解析后只放开 http/https 目标，杜绝 javascript:/file:/data: 等。
 */

export const CAPTURE_PROTOCOL = "minibrowser";

/** 解析 deep link，返回已校验的 http/https 目标 URL；非法/非 http(s) 一律返回 null */
export function parseCaptureUrl(raw, protocol = CAPTURE_PROTOCOL) {
  if (typeof raw !== "string" || !raw.startsWith(`${protocol}://`)) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.host !== "capture") return null; // 仅接受 minibrowser://capture/...
  const target = u.searchParams.get("url");
  if (!target) return null;
  if (!/^https?:\/\//i.test(target)) return null; // 只接受 http/https
  return target;
}

/** 反向构造 deep link（书签/插件用） */
export function makeCaptureUrl(
  target,
  { referer = "", title = "" } = {},
  protocol = CAPTURE_PROTOCOL,
) {
  const p = new URLSearchParams();
  p.set("url", target);
  if (referer) p.set("referer", referer);
  if (title) p.set("title", title);
  return `${protocol}://capture?${p.toString()}`;
}
