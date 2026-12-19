/**
 * 多标签休眠决策（纯逻辑，不依赖 Electron / DOM）。
 *
 * 主进程只负责把标签状态投影成 entries，再调用 chooseHibernationCandidates；
 * 候选选择本身必须可单测、可解释：活动页、出声页、加载中、置顶页和 AI 驾驶
 * 保活页永远不休眠；其余后台页按最久未访问优先回收。
 *
 * 两条触发线：
 *  1. 活动视图数超过 OMNIBOX_MAX_LIVE_TABS（默认 24）→ 回收最久未访问的后台页；
 *  2. 30 分钟空闲兜底（原行为）或整机内存压力 → 提前回收普通后台页。
 */
import { totalmem } from "node:os";

export const DEFAULT_MAX_LIVE_TABS = 24;
export const DEFAULT_IDLE_MS = 30 * 60_000;
export const DEFAULT_PRESSURE_COOLDOWN_MS = 120_000;
export const DEFAULT_PRESSURE_RATIO = 0.35;
export const DEFAULT_PRESSURE_MIN_BYTES = 1024 ** 3;
export const DEFAULT_PRESSURE_MAX_BYTES = Math.round(5.5 * 1024 ** 3);

/** 休眠前抓取的最小页面上下文；失败时只退化为「只记 URL」，不影响休眠本身。 */
export const TAB_CONTEXT_SCRIPT = `(() => {
  try {
    return {
      url: location.href,
      title: document.title,
      scrollX: Math.max(0, window.scrollX || 0),
      scrollY: Math.max(0, window.scrollY || 0)
    };
  } catch (_) {
    return null;
  }
})()`;

const finite = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const lastActiveOf = (entry, now) => finite(entry?.lastActiveAt ?? entry?.createdAt ?? now, now);

/** 这些标签一旦休眠就会造成可感知的功能中断，任何触发线都不得回收。 */
export function isProtectedEntry(entry) {
  return !!(
    entry &&
    (entry.active ||
      entry.audible ||
      entry.loading ||
      entry.pinned ||
      entry.keepAlive ||
      entry.suspended)
  );
}

/**
 * 选出本轮应该休眠的标签 id（字符串）。
 *
 * @param {Array<{id: string|number, active?: boolean, audible?: boolean, loading?: boolean,
 *   pinned?: boolean, keepAlive?: boolean, suspended?: boolean, hibernated?: boolean,
 *   lastActiveAt?: number, createdAt?: number}>} entries 当前标签状态
 * @param {{maxLiveTabs?: number, idleMs?: number, pressure?: boolean, now?: number,
 *   limit?: number}} options 触发参数
 */
export function chooseHibernationCandidates(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const now = finite(options.now, Date.now());
  const maxLiveTabs = Math.max(1, Math.floor(finite(options.maxLiveTabs, DEFAULT_MAX_LIVE_TABS)));
  const idleMs = Math.max(0, finite(options.idleMs, DEFAULT_IDLE_MS));
  const pressure = options.pressure === true;
  const limit = finite(options.limit, Infinity);

  const alive = list.filter((entry) => entry && !entry.hibernated);
  const background = alive.filter((entry) => !isProtectedEntry(entry));
  if (!background.length) return [];

  // 最久未访问优先；相同时间用创建时间和 id 打破平局，保证结果可复现。
  const byAge = [...background].sort(
    (a, b) =>
      lastActiveOf(a, now) - lastActiveOf(b, now) ||
      finite(a?.createdAt, 0) - finite(b?.createdAt, 0) ||
      String(a?.id).localeCompare(String(b?.id)),
  );

  const picked = [];
  const add = (entry) => {
    if (!picked.includes(entry)) picked.push(entry);
  };

  if (pressure) {
    // 内存压力下不再等空闲阈值：所有可回收的后台页都进入候选。
    byAge.forEach(add);
  } else {
    byAge.filter((entry) => now - lastActiveOf(entry, now) >= idleMs).forEach(add);

    // 数量上限：受保护页即使超过上限也保留，只压缩普通后台页。
    const protectedCount = alive.length - background.length;
    const targetLive = Math.max(maxLiveTabs, protectedCount);
    const need = Math.max(0, alive.length - targetLive);
    for (const entry of byAge) {
      if (picked.length >= need) break;
      add(entry);
    }
  }

  return picked.slice(0, Math.max(0, limit)).map((entry) => String(entry.id));
}

/**
 * 内存压力判定：用 app.getAppMetrics() 的工作集之和与系统总内存推导阈值。
 * 触发后进入冷却期，避免每轮定时器都把刚恢复的后台页再次回收。
 */
export function createMemoryPressureMonitor(options = {}) {
  const getMetrics = typeof options.getMetrics === "function" ? options.getMetrics : () => [];
  const now = typeof options.now === "function" ? options.now : Date.now;
  const totalBytes = Math.max(1, finite(options.totalMemoryBytes, totalmem()));
  const ratio = Math.min(1, Math.max(0.01, finite(options.ratio, DEFAULT_PRESSURE_RATIO)));
  const minBytes = Math.max(0, finite(options.minBytes, DEFAULT_PRESSURE_MIN_BYTES));
  const maxBytes = Math.max(minBytes, finite(options.maxBytes, DEFAULT_PRESSURE_MAX_BYTES));
  const thresholdBytes = Math.min(maxBytes, Math.max(minBytes, totalBytes * ratio));
  const cooldownMs = Math.max(0, finite(options.cooldownMs, DEFAULT_PRESSURE_COOLDOWN_MS));
  let lastTriggerAt = -Infinity;

  const sample = () => {
    let usedBytes = 0;
    for (const metric of getMetrics() || []) {
      usedBytes += finite(metric?.memory?.workingSetSize, 0) * 1024;
    }
    return { usedBytes, thresholdBytes, underPressure: usedBytes >= thresholdBytes };
  };

  /** 返回本轮是否应触发压力休眠；冷却期内返回 false。 */
  const take = (at = now()) => {
    const state = sample();
    if (!state.underPressure || at - lastTriggerAt < cooldownMs) return false;
    lastTriggerAt = at;
    return true;
  };

  return { thresholdBytes, sample, take, reset: () => (lastTriggerAt = -Infinity) };
}

/** 抓取页面上下文；超时只影响滚动恢复，不阻塞休眠主流程。 */
export async function captureTabContext(wc, timeoutMs = 300) {
  if (!wc || wc.isDestroyed?.()) return null;
  let timer = null;
  try {
    const value = await Promise.race([
      wc.executeJavaScript(TAB_CONTEXT_SCRIPT),
      new Promise((resolveValue) => {
        timer = setTimeout(() => resolveValue(null), Math.max(1, finite(timeoutMs, 300)));
      }),
    ]);
    if (!value || typeof value !== "object") return null;
    return {
      url: typeof value.url === "string" ? value.url : "",
      title: typeof value.title === "string" ? value.title : "",
      scrollX: Math.max(0, Math.floor(finite(value.scrollX, 0))),
      scrollY: Math.max(0, Math.floor(finite(value.scrollY, 0))),
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 唤醒后恢复滚动位置；任何失败都静默忽略。 */
export async function restoreTabContext(wc, context) {
  if (!wc || wc.isDestroyed?.() || !context) return false;
  const x = Math.max(0, Math.floor(finite(context.scrollX, 0)));
  const y = Math.max(0, Math.floor(finite(context.scrollY, 0)));
  try {
    await wc.executeJavaScript(`window.scrollTo(${x}, ${y});`);
    return true;
  } catch {
    return false;
  }
}
