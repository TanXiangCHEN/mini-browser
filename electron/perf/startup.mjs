/**
 * 启动三段埋点（默认零开销）。
 *
 * 为什么需要：0.1.48 只做过「启动 6 秒进程存活」的冒烟——那只证明"能起"，不证明"起得快"。
 * 而启动性能这类指标有个特点：**退化是无声的**。每次加一个 `await` 就慢一点，
 * 没人会察觉，直到某天用户开始抱怨「打开要等一下」。
 *
 * 三段定义（都取墙钟毫秒，相对进程启动）：
 *   process → ready      Electron 自身初始化（含 app ready 前的主进程代码）
 *   ready → window       本进程在 whenReady 里串行 await 的启动工作量
 *                        （翻译端点 / 媒体中继 / DNS / 会话配置 / 隐私 ready）
 *   window → firstPaint  窗口创建到 UI 首帧真正画出来
 *
 * 只有 OMNIBOX_PERF=1 时才写盘；普通启动只多几个 Date.now()，可忽略。
 * 输出 `userData/perf/startup.jsonl`，每行一次启动。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const STARTUP_ENV = "OMNIBOX_PERF";

export function startupMeterEnabled(env = process.env) {
  return env?.[STARTUP_ENV] === "1";
}

/**
 * @param {object} opts
 * @param {() => string} opts.userDataDir 懒求值：app ready 之后才有效
 * @param {object} [opts.env]
 * @param {number} [opts.t0] 进程起点（默认用 performance.timeOrigin，退化到 Date.now）
 * @param {() => number} [opts.now]
 */
export function createStartupMeter({
  userDataDir,
  env = process.env,
  t0 = defaultOrigin(),
  now = Date.now,
} = {}) {
  const enabled = startupMeterEnabled(env);
  /** 各段打点：name -> ms（相对进程起点） */
  const marks = {};
  let written = false;

  function mark(name) {
    if (!enabled) return;
    if (marks[name] !== undefined) return; // 同名只记第一次，避免重复打点失真
    marks[name] = Math.round(now() - t0);
  }

  function dirPath() {
    const root = env?.OMNIBOX_PERF_DIR
      ? String(env.OMNIBOX_PERF_DIR)
      : typeof userDataDir === "function"
        ? userDataDir()
        : userDataDir;
    return join(String(root || "."), "perf");
  }

  /**
   * 落盘并返回本次记录。
   * 只有拿到 firstPaint（或显式调用 finish）才写——缺段的数据不该进基线。
   */
  function finish(extra = {}) {
    if (!enabled) return null;
    if (written) return null;
    written = true;
    const ready = marks.ready;
    const win = marks.window;
    const paint = marks.firstPaint;
    const row = {
      ts: now(),
      label: env?.OMNIBOX_PERF_LABEL || "run",
      pid: process.pid,
      // 相对进程起点的绝对时刻
      ready,
      window: win,
      firstPaint: paint,
      // 三段增量：缺少任一段就是 null，不用 0 冒充（0 会被误算进基线）
      toReady: ready ?? null,
      toWindow: ready !== undefined && win !== undefined ? win - ready : null,
      toFirstPaint: win !== undefined && paint !== undefined ? paint - win : null,
      total: paint ?? null,
      ...extra,
    };
    try {
      const dir = dirPath();
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "startup.jsonl"), JSON.stringify(row) + "\n", "utf8");
    } catch (err) {
      // 埋点失败绝不能影响启动
      console.warn(`[startup] 写入失败：${err?.message ?? err}`);
    }
    return row;
  }

  return {
    enabled,
    mark,
    marks: () => ({ ...marks }),
    finish,
    dir: () => (enabled ? dirPath() : ""),
  };
}

/** 进程起点：performance.timeOrigin 在 Electron 主进程里可用且更接近真实起点 */
function defaultOrigin() {
  try {
    if (typeof performance !== "undefined" && Number.isFinite(performance.timeOrigin)) {
      return performance.timeOrigin;
    }
  } catch {
    /* 退化 */
  }
  return Date.now();
}
