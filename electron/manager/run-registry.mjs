/**
 * AI 项目群 · 并发 run 注册表（M7）
 *
 * 把 wire 层的「多 run 隔离」抽成可单测的纯状态容器：
 *   - 每个 runId 对应独立的 ctx（编排器 / 定时器 / 报告缓存 / groupId）；
 *   - 不传 runId 时取最近启动的 active，兼容旧单 run UI；
 *   - 并发上限 fail-closed，不靠渲染层自觉。
 *
 * 零 Electron 依赖：定时器由调用方注入 startTimer/stopTimer，这里只管 Map 语义。
 */
export const MAX_RUNS = 8;

export function createRunRegistry({ maxRuns = MAX_RUNS } = {}) {
  const runs = new Map();
  let active = null;

  function resolve(runId) {
    const id = runId ? String(runId) : active;
    if (id && runs.has(id)) return { id, ctx: runs.get(id) };
    if (active && runs.has(active)) return { id: active, ctx: runs.get(active) };
    return null;
  }

  function add(id, ctx) {
    const key = String(id);
    if (runs.has(key) || runs.size >= maxRuns) return null;
    runs.set(key, ctx);
    active = key;
    return key;
  }

  function remove(id) {
    const key = String(id);
    const ok = runs.delete(key);
    if (active === key) active = runs.size ? [...runs.keys()][runs.size - 1] : null;
    return ok;
  }

  function clear() {
    runs.clear();
    active = null;
  }

  return { resolve, add, remove, clear, ids: () => [...runs.keys()], size: () => runs.size };
}
