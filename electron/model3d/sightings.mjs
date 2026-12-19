/**
 * model3d · 网页 3D 模型候选观察
 *
 * 复用主进程 webRequest.onCompleted 的现有挂载点，记录页面加载过的
 * GLB / glTF 资源 URL（含签名参数），按 webContentsId 分组，供 3D 面板列出候选。
 *
 * 只存 URL / 大小 / 时间等元信息，不存响应正文；只保留最近若干条，避免内存膨胀。
 * 与 grabber 的媒体观察同构，但完全独立，不改动媒体抓取链路。
 */

const MAX_PER_WC = 12;
const MAX_WC = 32;
const TTL_MS = 30 * 60 * 1000; // 30 分钟：CDN 签名 URL 会过期，旧候选不再可用

export function createModelSightings({ now = () => Date.now(), log = () => {} } = {}) {
  /** @type {Map<number, Array<{url:string,host:string,bytes:number,seenAt:number,kind:string}>]} */
  const byWc = new Map();

  function isModelUrl(url, contentType = "") {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const path = u.pathname.toLowerCase();
    const ct = String(contentType || "").toLowerCase();
    const isGlb = path.endsWith(".glb") || ct.includes("model/gltf-binary");
    const isGltf = path.endsWith(".gltf") || ct.includes("model/gltf+json");
    if (!isGlb && !isGltf) return null;
    return { host: u.host, kind: isGlb ? "glb" : "gltf" };
  }

  /** 由主进程 onCompleted 回调调用；绝不影响页面 */
  function observe(details = {}) {
    const status = Number(details.statusCode) || 0;
    if (status < 200 || status >= 300) return;
    const wcId = Number(details.webContentsId);
    if (!Number.isFinite(wcId) || wcId <= 0) return; // 主进程自身请求不带 wcId
    const url = String(details.url || "");
    const headers = details.responseHeaders || {};
    const ct = (headers["Content-Type"] || headers["content-type"] || [])[0] || "";
    const len = Number((headers["Content-Length"] || headers["content-length"] || [])[0] || 0);
    const hit = isModelUrl(url, ct);
    if (!hit) return;
    if (len > 0 && len > 512 * 1024 * 1024) return;

    let list = byWc.get(wcId);
    if (!list) {
      if (byWc.size >= MAX_WC) {
        // 淘汰最旧的一个 wc
        let oldest = null, oldestAt = Infinity;
        for (const [k, v] of byWc) {
          const t = v[0]?.seenAt || 0;
          if (t < oldestAt) { oldestAt = t; oldest = k; }
        }
        if (oldest != null) byWc.delete(oldest);
      }
      list = [];
      byWc.set(wcId, list);
    }
    const existing = list.find((x) => x.url === url);
    if (existing) { existing.seenAt = now(); return; }
    list.push({ url, host: hit.host, bytes: len || 0, seenAt: now(), kind: hit.kind });
    if (list.length > MAX_PER_WC) list.splice(0, list.length - MAX_PER_WC);
  }

  /** 取某个 webContents 当前可见的候选（过滤过期） */
  function listFor(wcId) {
    const id = Number(wcId);
    const list = byWc.get(id) || [];
    const t = now();
    const fresh = list.filter((x) => t - x.seenAt <= TTL_MS);
    if (!fresh.length) return [];
    // 只回元信息，URL 保留签名（抓取时要用），host 做展示
    return fresh
      .slice()
      .sort((a, b) => b.seenAt - a.seenAt)
      .map((x) => ({ url: x.url, host: x.host, bytes: x.bytes, kind: x.kind, seenAt: x.seenAt }));
  }

  function isKnown(wcId, url) {
    return (byWc.get(Number(wcId)) || []).some((x) => x.url === url && now() - x.seenAt <= TTL_MS);
  }

  function clear(wcId) {
    if (wcId == null) byWc.clear();
    else byWc.delete(Number(wcId));
  }

  return { observe, listFor, isKnown, clear };
}
