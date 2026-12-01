/**
 * 主进程行数预算的**唯一真相源**（S0-1 决策，2026-12-01）。
 *
 * 背景：main.mjs 实测 6398 行，原契约 `< 6400` 只余 2 行，S 线接线全部阻塞。
 * 决策选「棘轮式预算 + 域模块优先」：上限一次性上调到 6500（+100 行仅用于
 * S 线薄接线），但只能降不能升；E-04 冻结，S 线六域接线完成后才评估 E-04
 * 与棘轮下调（下调到实测 +50）。
 *
 * 详见 MiniBrowser-方向决策-主进程行数契约S0-1-20261201.md。
 * 禁止在测试或门禁脚本里再硬编码 6400 / 6500。
 */

export const MAIN_LINE_BASELINE = 6400;
export const MAIN_LINE_LIMIT = 6500;
export const S_LINE_WIRING_BUDGET = 100;

export const S_LINE_ALLOCATION = Object.freeze({
  S0: 20,
  S1: 20,
  S2: 10,
  S3: 20,
  S4: 15,
  S5: 15,
});

/** 门禁共用：超限直接抛错，错误里带实测值，便于归因。 */
export function assertMainLineLimit(lines, file = 'electron/main.mjs') {
  if (!Number.isFinite(lines) || lines >= MAIN_LINE_LIMIT) {
    throw new Error(`${file} 行数超限：${lines}（上限 ${MAIN_LINE_LIMIT}）`);
  }
  return lines;
}
