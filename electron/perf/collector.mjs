/**
 * 性能采集器（默认完全不启用）。
 *
 * 只有 OMNIBOX_PERF=1 时才创建目录、绑定事件、写文件；普通启动零开销。
 * 刻意不使用 CDP Network domain：隐私引擎已经占用了同一个 debugger
 * （Page.addScriptToEvaluateOnNewDocument），再 attach 会互相打架。
 * 导航耗时改由「主进程墙钟 + 页面 Performance API」组合得到。
 *
 * 产物（userData/perf/）：
 *   nav.jsonl     每行一次导航：wall / ttfb / dcl / load / 按域名聚合的资源耗时 / images 图片指标
 *   frames.jsonl  每行一秒 UI 帧采样：p50 / p95 / 超 50ms 帧数 / 长任务
 *
 * images 聚合（图片渲染速度基线）：count / bytes / cacheHit / total / max / avg。
 * 只从 PerformanceResourceTiming 只读取数，不新增 CDP 监听——隐私引擎已占用同一 debugger。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const PERF_ENV = "OMNIBOX_PERF";
export const PERF_LABEL_ENV = "OMNIBOX_PERF_LABEL";

export function perfEnabled(env = process.env) {
  return env?.[PERF_ENV] === "1";
}

/** 在页面主世界执行：只读 Performance API，不注册常驻监听 */
const NAV_SCRIPT = `(() => {
  try {
    const nav = performance.getEntriesByType('navigation')[0];
    const rs = performance.getEntriesByType('resource') || [];
    const byHost = {};
    for (const r of rs) {
      let host = 'other';
      try { host = new URL(r.name).host || 'other'; } catch (e) {}
      const e = byHost[host] || (byHost[host] = { count: 0, total: 0, max: 0 });
      const d = Math.max(0, Number(r.duration) || 0);
      e.count += 1; e.total += d; if (d > e.max) e.max = d;
    }
    const hosts = Object.keys(byHost).map((host) => ({
      host, count: byHost[host].count,
      avg: byHost[host].count ? byHost[host].total / byHost[host].count : 0,
      max: byHost[host].max,
    })).sort((a, b) => b.max - a.max).slice(0, 8);
    // 图片渲染基线：只从 PerformanceResourceTiming 只读聚合，不常驻监听。
    // 识别：initiatorType=img，或 URL 路径带图片扩展名（覆盖 css 背景图）。
    const IMG_EXT = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)(?:[?#]|$)/i;
    const imgs = [];
    for (const r of rs) {
      let isImg = r.initiatorType === 'img';
      if (!isImg) { try { isImg = IMG_EXT.test(new URL(r.name).pathname); } catch (e) {} }
      if (!isImg) continue;
      const transfer = Math.max(0, Number(r.transferSize) || 0);
      const encoded = Math.max(0, Number(r.encodedBodySize) || 0);
      const decoded = Math.max(0, Number(r.decodedBodySize) || 0);
      const dur = Math.max(0, Number(r.duration) || 0);
      // 缓存命中口径：transfer=0 但 encoded>0 才是真命中；三个全 0 说明
      // 跨域资源无 Timing-Allow-Origin，字节数被浏览器遮蔽——测不出，不算命中。
      let cache = 'miss';
      if (transfer === 0 && encoded > 0) cache = 'hit';
      else if (transfer === 0 && encoded === 0 && decoded === 0) cache = 'opaque';
      imgs.push({ dur, transfer, decoded, cache });
    }
    let imgBytes = 0, imgTotal = 0, imgMax = 0, imgHit = 0, imgOpaque = 0;
    for (const im of imgs) {
      imgBytes += im.transfer; imgTotal += im.dur;
      if (im.dur > imgMax) imgMax = im.dur;
      if (im.cache === 'hit') imgHit += 1;
      if (im.cache === 'opaque') imgOpaque += 1;
    }
    const images = {
      count: imgs.length,
      bytes: imgBytes,
      total: imgTotal,
      max: imgMax,
      avg: imgs.length ? imgTotal / imgs.length : 0,
      cacheHit: imgHit,
      opaque: imgOpaque,
    };
    return {
      ok: true,
      ttfb: nav ? nav.responseStart : 0,
      dcl: nav ? nav.domContentLoadedEventEnd : 0,
      load: nav ? nav.loadEventEnd : 0,
      resourceCount: rs.length,
      hosts,
      images,
    };
  } catch (err) { return { ok: false, error: String(err) }; }
})()`;

function safeHost(url) {
  try {
    return new URL(String(url || "")).host || "";
  } catch {
    return "";
  }
}

/**
 * @param {object} opts
 * @param {() => string} opts.userDataDir 懒求值：app ready 之后才有效
 * @param {object} [opts.env]
 * @param {string} [opts.label] 样本分组标签（baseline / after）
 * @param {() => number} [opts.now]
 * @param {function} [opts.execute] 可注入的 executeJavaScript（测试用）
 */
export function createPerfCollector({
  userDataDir,
  env = process.env,
  label,
  now = Date.now,
  execute,
} = {}) {
  const enabled = perfEnabled(env);
  const runLabel = label || env?.[PERF_LABEL_ENV] || "run";
  const pending = new Map(); // tabId -> { t0, url }
  let dir = "";

  function resolvePerfRoot() {
    if (env?.OMNIBOX_PERF_DIR) return String(env.OMNIBOX_PERF_DIR);
    return typeof userDataDir === "function" ? userDataDir() : userDataDir;
  }

  function pathOf(name) {
    if (!dir) {
      dir = join(String(resolvePerfRoot() || "."), "perf");
      mkdirSync(dir, { recursive: true });
    }
    return join(dir, name);
  }

  function write(name, row) {
    if (!enabled) return;
    try {
      appendFileSync(pathOf(name), JSON.stringify({ label: runLabel, ...row }) + "\n", "utf8");
    } catch (err) {
      console.warn(`[perf] 写入 ${name} 失败：${err?.message ?? err}`);
    }
  }

  function beginNav(tabId, url) {
    if (!enabled) return;
    pending.set(String(tabId), { t0: now(), url: String(url || "") });
  }

  function attach(wc, tabId) {
    if (!enabled) return;
    const key = String(tabId);
    wc.on("did-start-loading", () => {
      if (!pending.has(key)) pending.set(key, { t0: now(), url: wc.getURL() });
    });
    wc.on("did-stop-loading", () => void finishNav(wc, key));
  }

  async function finishNav(wc, tabId) {
    if (!enabled) return;
    const p = pending.get(tabId);
    if (!p) return;
    pending.delete(tabId);
    const wall = now() - p.t0;
    if (wall < 30) return; // 过滤 iframe 的重复 did-stop-loading
    const url = wc.getURL?.() || p.url;
    let detail = { ok: false, error: "no-executor" };
    try {
      if (typeof execute === "function") detail = await execute(NAV_SCRIPT);
      else if (wc && !wc.isDestroyed?.() && typeof wc.executeJavaScript === "function") {
        detail = await wc.executeJavaScript(NAV_SCRIPT);
      }
    } catch (err) {
      detail = { ok: false, error: String(err?.message ?? err) };
    }
    write("nav.jsonl", {
      ts: now(),
      tabId,
      url,
      host: safeHost(url),
      wall,
      ttfb: detail?.ttfb || 0,
      dcl: detail?.dcl || 0,
      load: detail?.load || 0,
      resourceCount: detail?.resourceCount || 0,
      hosts: detail?.hosts || [],
      images: detail?.images || null,
      detailOk: !!detail?.ok,
    });
  }

  function writeFrame(sample) {
    if (!enabled || !sample || typeof sample !== "object") return;
    write("frames.jsonl", { ts: now(), ...sample });
  }

  return {
    enabled,
    label: runLabel,
    dir: () => {
      if (!enabled) return "";
      if (!dir) dir = join(String(resolvePerfRoot() || "."), "perf");
      return dir;
    },
    beginNav,
    attach,
    finishNav,
    writeFrame,
    navScript: NAV_SCRIPT,
  };
}
