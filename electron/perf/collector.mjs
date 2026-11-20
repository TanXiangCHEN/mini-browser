/**
 * 性能采集器（默认完全不启用）。
 *
 * 只有 OMNIBOX_PERF=1 时才创建目录、绑定事件、写文件；普通启动零开销。
 * 刻意不使用 CDP Network domain：隐私引擎已经占用了同一个 debugger
 * （Page.addScriptToEvaluateOnNewDocument），再 attach 会互相打架。
 * 导航耗时改由「主进程墙钟 + 页面 Performance API」组合得到。
 *
 * 产物（userData/perf/）：
 *   nav.jsonl     每行一次导航：wall / ttfb / dcl / load / 按域名聚合的资源耗时
 *   frames.jsonl  每行一秒 UI 帧采样：p50 / p95 / 超 50ms 帧数 / 长任务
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
    return {
      ok: true,
      ttfb: nav ? nav.responseStart : 0,
      dcl: nav ? nav.domContentLoadedEventEnd : 0,
      load: nav ? nav.loadEventEnd : 0,
      resourceCount: rs.length,
      hosts,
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
