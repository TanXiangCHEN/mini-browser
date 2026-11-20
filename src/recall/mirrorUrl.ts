/**
 * URL 结构镜像归一化：把「同一页面」的不同 URL 形态归一到同一把键。
 *
 * 真实站点里镜像页的三条信号必须同时成立：
 * 1) host 只在 `www.` / `m.` / `mobile.` 这类站点前缀上有差别
 *    （`m.` 是移动版、`www.` 是默认主机名，指向的仍是同一个站点）；
 * 2) path 完全一致（`/zh/...` 与 `/en/...` 是不同语言版本，不在此列）；
 * 3) query 的差异只在跟踪参数（`utm_*`、`fbclid`、`ref` 等投放/统计参数）。
 *
 * 只有三条同时满足才得到相同的键；同 host 不同 path、或差异落在非跟踪参数上，
 * 键一定不同，因此不会被误并。这里刻意不碰正文相似度：镜像识别是 URL 语义，
 * 放宽 SimHash 距离阈值会把「同模板不同文章」也并进来。
 */

/**
 * 只影响投放/统计、不改变页面内容的参数名（小写）。
 * 刻意不收录 `source` / `from` / `page` 这类可能承载业务语义的参数，
 * 避免把「同 host 同 path、仅业务参数不同」的页面误判成镜像。
 */
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "msclkid",
  "yclid",
  "twclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
  "spm",
  "scm",
  "ref",
  "ref_src",
  "share_source",
  "sr_share",
  "mkt_tok",
  "trk",
]);

function isTrackingParam(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith("utm_") || TRACKING_PARAMS.has(n);
}

/** host 去掉可互换的站点前缀：www. / m. / mobile.（可叠加，如 www.m.） */
function stripHostPrefix(host: string): string {
  let h = host.toLowerCase();
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of ["www.", "m.", "mobile."]) {
      const rest = h.slice(prefix.length);
      // 剥完必须仍是域名（带点），避免把 m.com / mobile.cn 这种裸主机名剥成 com / cn
      if (h.startsWith(prefix) && rest.includes(".")) {
        h = rest;
        changed = true;
        break;
      }
    }
  }
  return h;
}

/**
 * 计算镜像键：`host + path + 非跟踪参数`。
 *
 * - 非 http(s) / 无法解析的输入返回 null（不参与镜像判定）；
 * - scheme 不参与键：同一页面走 http 还是 https 视为同一页；
 * - 参数按键值排序，避免 `?a=1&b=2` 与 `?b=2&a=1` 被当成两页。
 */
export function mirrorKeyOf(rawUrl: string): string | null {
  const s = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (s === "") return null;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = stripHostPrefix(url.hostname);
  if (host === "") return null;

  const kept = [...url.searchParams.entries()].filter(
    ([name]) => !isTrackingParam(name),
  );
  kept.sort(([a, av], [b, bv]) => {
    if (a !== b) return a < b ? -1 : 1;
    return av < bv ? -1 : av > bv ? 1 : 0;
  });
  const query = kept.length === 0 ? "" : `?${new URLSearchParams(kept).toString()}`;
  return `${host}${url.pathname}${query}`;
}
