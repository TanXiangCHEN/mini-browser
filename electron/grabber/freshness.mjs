/**
 * 签名地址重放（长期有效 · 第 1 期）
 *
 * 背景：maybeRecordMedia 记录的是「播放那一刻」的 URL，而 CDN 签名通常只活几分钟。
 * 用户在候选面板里挑一会儿再点整片拷贝，拿到的往往已是一串 403 / 404。
 *
 * 这里的做法不是伪造或猜测签名，而是**复用页面自己后来真实发起过的合法地址**：
 *   1) 同 host + 同 pathname 的最新观察：直接整条替换（query 里是页面刚拿到的新签名）；
 *   2) 没有精确匹配时，按segmentGroupKey（数字序号归一化）找同轨最新观察，
 *      只把它的 query 参数搬到旧路径上——路径与文件名不变，仍是页面用过的参数。
 *
 * 纯函数、无 Electron / 网络依赖，可被自检直接 import。
 * 只匹配已经观察到的地址，绝不拼接未出现过的 host / 路径。
 */
import { segmentGroupKey } from "./stream.mjs";

/** 超过这个时间的观察不再算「新地址」：与候选窗口一致，避免拿更旧的地址覆盖新的 */
export const REFRESH_MAX_AGE_MS = 5 * 60 * 1000;

function parseUrl(u) {
  try {
    return new URL(String(u));
  } catch {
    return null;
  }
}

/** 精确来源键：host + 完整 pathname（不含 query，签名一般都在 query 里） */
export function sourceKey(u) {
  const x = parseUrl(u);
  return x ? `${x.host}${x.pathname}` : "";
}

function httpOnly(u) {
  const x = parseUrl(u);
  return !!x && (x.protocol === "http:" || x.protocol === "https:");
}

function collect(sightings = [], opts = {}) {
  const now = Number(opts.now) || Date.now();
  const maxAge = Number(opts.maxAgeMs) > 0 ? Number(opts.maxAgeMs) : REFRESH_MAX_AGE_MS;
  const sinceTs = Number(opts.sinceTs) || 0;
  const wcId = Number.isFinite(Number(opts.wcId)) ? Number(opts.wcId) : null;
  const out = [];
  for (const raw of Array.isArray(sightings) ? sightings : []) {
    const s = typeof raw === "string" ? { url: raw } : raw || {};
    const url = String(s.url || "");
    const x = parseUrl(url);
    if (!x || !httpOnly(url)) continue;
    const ts = Number(s.ts) || 0;
    // 没有时间戳的观察（例如某些测试夹具）仍可用，但必须比旧地址更新
    if (ts && now - ts > maxAge) continue;
    if (sinceTs > 0 && ts + 1 < sinceTs) continue; // 比原地址还旧 → 不算新
    if (wcId !== null && Number.isFinite(Number(s.wcId)) && Number(s.wcId) !== wcId) continue;
    out.push({ url, x, ts, key: sourceKey(url), group: segmentGroupKey(url) });
  }
  return out;
}

/**
 * 把一条旧地址换成页面最近发起过的新地址。
 * @returns {{url: string, refreshed: boolean, mode: string}}
 */
export function refreshSignedUrl(url, sightings = [], opts = {}) {
  const original = String(url || "");
  const x = parseUrl(original);
  if (!x || !httpOnly(original)) return { url: original, refreshed: false, mode: "none" };
  const list = collect(sightings, opts);
  if (!list.length) return { url: original, refreshed: false, mode: "none" };

  const key = sourceKey(original);
  const exact = list
    .filter((s) => s.key === key && s.url !== original)
    .sort((a, b) => b.ts - a.ts)[0];
  if (exact) return { url: exact.url, refreshed: true, mode: "exact" };

  const group = segmentGroupKey(original);
  // 同轨复用 query 是启发式：只允许「比这一组最早观察更晚」的新请求参与。
  // 否则同一批观察里其它分片的旧签名（甚至 403 的参数）会被搬到本片，把本来
  // 有效的地址也弄坏——真实故障：面板里同批 expired 分片把有效分片也换成 403。
  // 精确匹配（同 host + 同 path）不受此限制，仍可替换成页面刚请求过的新地址。
  const templateSince = Number(opts.sinceTs) || 0;
  const sibling = list
    .filter(
      (s) =>
        s.group === group &&
        s.key !== key &&
        s.x.search &&
        s.x.search !== x.search &&
        (!templateSince || s.ts > templateSince),
    )
    .sort((a, b) => b.ts - a.ts)[0];
  if (sibling) {
    const next = new URL(original);
    next.search = sibling.x.search;
    return { url: next.href, refreshed: true, mode: "template" };
  }
  return { url: original, refreshed: false, mode: "none" };
}

/** 整组重放，返回替换后的 URL 列表与替换条数（顺序保持不变） */
export function refreshUrlList(urls, sightings = [], opts = {}) {
  const out = [];
  let refreshed = 0;
  for (const raw of Array.isArray(urls) ? urls : []) {
    const r = refreshSignedUrl(typeof raw === "string" ? raw : raw?.url, sightings, opts);
    out.push(r.url);
    if (r.refreshed) refreshed++;
  }
  return { urls: out, refreshed };
}

/**
 * 清单自身签名过期（401/403/404/410）时，找页面后来重新请求过的同源清单地址。
 * 优先同 host + 同 pathname；退而求其次同 host 下任意清单（换 CDN 节点的常见形态）。
 * 只返回已经真实观察过的地址，不构造新 URL。
 */
export function findFreshPlaylist(url, sightings = [], opts = {}) {
  const original = String(url || "");
  const x = parseUrl(original);
  if (!x) return "";
  const list = collect(sightings, opts).filter(
    (s) => /\.(?:m3u8|mpd)$/i.test(s.x.pathname) && s.url !== original,
  );
  if (!list.length) return "";
  const samePath = list.filter((s) => s.key === sourceKey(original)).sort((a, b) => b.ts - a.ts)[0];
  if (samePath) return samePath.url;
  const sameHost = list.filter((s) => s.x.host === x.host).sort((a, b) => b.ts - a.ts)[0];
  return sameHost ? sameHost.url : "";
}

/** 给 UI / 日志用的一句话，说明这轮用了多少条新地址 */
export function refreshLabel(count) {
  const n = Number(count) || 0;
  return n > 0 ? ` · 已重放 ${n} 条最新地址` : "";
}
