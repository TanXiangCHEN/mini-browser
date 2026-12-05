# MiniBrowser S2｜自动化 cron 与时区 实施说明（2026-12-05）

## 一句话结论

S2 的 cron 与 IANA 时区已落地：定时任务支持 `0 9 * * 1-5` + `Asia/Shanghai`，启动时会按漏跑策略处理关机期间积压（默认跳过不补跑），每次触发留下可审阅的运行历史。**未打包、未安装，本机安装版仍是 0.1.126。**

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `electron/automation/cron.mjs`（新增） | 纯函数 cron 解析与 IANA 时区计算：5 字段（星号、单值、范围、步进、列表），日/周 OR 语义，周 0/7 归一，`wallClockToUtc` 处理 DST |
| `electron/automation/store.mjs` | `SCHEDULE_KINDS` 增加 `cron`；`validateSchedule` 校验表达式/时区/漏跑策略并预计算 `nextAt`；`runs` 历史表 + `history()`；`recoverMissed()`；`nextFor()` 统一推进；`stats().runs` |
| `electron/aichat/wire.mjs` | 启动时调用一次 `recoverMissed()`；注册 `automation:history` |
| `electron/preload.cjs` | 暴露 `automationHistory(id, limit)` |
| `app.js` | 面板新增 Cron / 时区 / 漏跑策略输入，展示下次触发时间（按任务时区），pending 任务「去确认」入口，逐任务「历史」按钮 |
| `scripts/check-cli-anything.mjs` | 新增 cron 纯函数、连续 3 天命中、DST 跳过、漏跑策略与历史闭环断言；原「cron 应拒绝」契约改为「合法 cron 应通过、非法 fail-closed」 |
| `scripts/check-aichat.mjs` | 自动化 UI 断言补 cron/时区/历史/去确认 |

## 关键设计

1. **纯函数、零依赖**：cron 与时区计算独立成 `cron.mjs`，不引 npm 包、不碰 Electron/SQLite，`main.mjs` 保持 6057 行不变。
2. **时区与 DST**：只用 IANA 名称（默认 `Asia/Shanghai`），用 `Intl.DateTimeFormat` 做 wall-clock ↔ UTC 校正；春季跳过的时刻视为不存在并跳过，不制造误触发。
3. **漏跑默认不补跑**：启动扫描 `nextAt <= now` 的启用任务，`missedPolicy=skip`（默认）只写 `lastStatus='missed'`、推进 `nextAt` 并留痕；只有显式 `run` 才补跑一次，仍走 executor → gate 全链，不会「关机两天、开机连跑 48 次」。
4. **历史只存归因**：`runs` 表记录时间/状态/短标识（如 `PENDING`、`SKIPPED`），不记命令正文与返回值。
5. **安全不变量不变**：任务仍只能引用已注册技能命令；最短 1 分钟；mutating 到点只进 pending，模型与任务都无法自确认。UI 的「去确认」只滚动到确认卡并提示，不调用确认接口。

## 验收结果

- `npm run cli:check`：**94/94 PASS**（含 cron 3 天命中、DST、漏跑与历史）
- `npm run aichat:check`：**101/101 PASS**
- `npm run verify:all:fast`：**57/57 ALL_GREEN（152.1s）**
- `npm run typecheck`：通过
- `node scripts/main-line-budget.mjs`：通过，`main.mjs` 保持 6057 行

验收覆盖报告 S2 原定四条：`0 9 * * 1-5` + `Asia/Shanghai` 连续 3 天命中；模拟关机 2 小时后启动按 skip/run 策略分别处理；mutating 未确认不执行（原有 gate 断言仍绿）；自动化自检 + fast 全绿。

## 已知取舍

- 只支持 5 字段 cron，不支持秒级、特殊宏（`@daily`）或 `L/W/#` 扩展语法。
- `recoverMissed()` 是启动后异步执行一次，与 15 秒 `tick()` 并存；极端情况下若恢复尚未结束就到 tick，会由任务状态推进保证不重复执行。
- 面板的 cron 输入只做「5 字段」客户端初检，表达式/时区/策略的最终校验仍在主进程 fail-closed。

## 未做

未打包、未安装；本机安装版仍为 0.1.126。S2 中的 `runs` UI 是逐任务最近 5 条的轻量列表（非完整分页），webhook / 远程节点 / 任意命令调度仍明确不做。S3 技能发现与工具层未启动。
