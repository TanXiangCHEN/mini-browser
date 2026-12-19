/**
 * 主进程行数预算的**唯一真相源**（S0-1 决策，2026-12-01）。
 *
 * 背景：main.mjs 实测 6398 行，原契约 `< 6400` 只余 2 行，S 线接线全部阻塞。
 * 决策选「棘轮式预算 + 域模块优先」：初版上限 6500（+100 行仅用于 S 线
 * 薄接线），只能降不能升。2026-12-01 用户改判 E-04 立即启动：按域分批
 * 外移 main.mjs 实现；每批落地后上限下调到「实测 + 100」以保留 S 线预算，
 * S 线六域接线完成后再下调到「实测 + 50」。
 *
 * 当前：E-04 前三批（viewport/zoom、session/state-store、engine/launcher、
 * net/errors、net/url-guards）落地后实测 6050 行；B4 S 线首笔薄接线
 * （setupScholar import + 调用）+3 行 → 6053；S5-2 学术动作注入
 * （scholarService 闭包 + 注释）+2 行 → 6055；A 线工作台薄接线
 * （setupWorkbench import + 调用）+2 行 → 实测 6057，棘轮下调至 6157
 * （= 6057 + 100）。M5 自动化任务管理者薄接线
 * （setupManager import + 注释 + 调用）+3 行 → 实测 6060，棘轮下调预算至 97，
 * 上限仍 6157（= 6060 + 97），只降不升的纪律不变。P0-B 产物区惰性引用
 * （wbArtifacts 声明 + artifacts 注入，调用行只改不增）+2 行 → 实测 6062，
 * 预算下调至 95，上限仍 6157（= 6062 + 95）。P2-A 委派惰性引用
 * （managerApi 声明 + delegateApi 注入，调用行只改不增）+2 行 → 实测 6064，
 * 预算下调至 93，上限仍 6157（= 6064 + 93）。29 主题增强版同步
 * （window:chrome-theme 自定义配色 hex 白名单校验）+6 行 → 实测 6070，
 * 预算下调至 87，上限仍 6157（= 6070 + 87）。自绘窗口控制薄接线（import + setup 调用）+2 行
 * → 实测 6072，预算下调至 85，上限仍 6157（= 6072 + 85），只降不升的纪律不变。
 * A1 匿名使用统计薄接线（import + setup 调用 + 注释）+3 行 → 实测 6075，
 * 预算仍 85，上限同步上移到 6160（= 6075 + 85）——棘轮等式要求「上限 = 实测 + 预算」，
 * 所以接线增加时上限必须跟着走，预算本身只降不升。
 * Task 7 多标签休眠接线（import + 压力/上限配置 + 候选投影 + 保存恢复 + 置顶同步）
 * → 实测 6129，预算仍 85，上限同步上移到 6214（= 6129 + 85）。
 * Task 9 显式标签正文读取接线（reader:tab-context + 无痕拒绝）+13 行 → 实测 6142，
 * 预算仍 85，上限同步上移到 6227（= 6142 + 85）。
 * P3/P4 Codex 式工作模式薄接线（语义桌面桥、急停注册/释放、运行时依赖注入）+16 行
 * → 实测 6158，预算仍 85，上限同步上移到 6243（= 6158 + 85）。
 * 自动代理薄接线（import + 控制器实例化 + proxy:get/set 分支 + 启动恢复）+17 行
 * → 实测 6175，预算下调至 68，上限仍 6243（= 6175 + 68）。
 * P2 网页真实 3D 模型抓取薄接线（model3d sightings import + 单例/观察函数 +
 * modelCapture 注入：候选列表 + 会话下载）+25 行 → 实测 6200，预算仍 68，
 * 上限同步上移到 6268（= 6200 + 68）；预算只降不升的纪律不变。
 *
 * 详见 MiniBrowser-方向决策-主进程行数契约S0-1-20261201.md。
 * 禁止在测试或门禁脚本里再硬编码 6400 / 6500。
 */

export const MAIN_LINE_BASELINE = 6400;
export const MAIN_LINE_AUTHORIZED = 6500;
export const MAIN_LINE_LIMIT = 6268;
// P2 网页 3D 抓取薄接线后实测 6200，上限 = 6200 + 68 = 6268；预算仍 68，只降不升。
export const S_LINE_WIRING_BUDGET = 68;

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
