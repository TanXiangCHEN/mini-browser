# MiniBrowser 阶段4 · 本地定时自动化实施说明

> 日期：2026-12-04
> 基线：源码 HEAD `deed4b9` / 安装版 0.1.123（阶段1/2/3 + UI 已进包）
> 对比对象：OpenClaw `2026.3.13` 的 cron / heartbeat / hooks / webhook
> 口径纪律：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收
> 本阶段只落源码 + 自检，未打包、未安装、未推送（与前几阶段一致）

---

## 1. 为什么做、做到哪

差距规划写于 0.1.120 时代，列出的三项真差距（failover / 技能 / 记忆）已在本轮全部消除并打进 0.1.123。核对后**唯一剩下的能力差距是「自动化」**。OpenClaw 的自动化是一整套：cron 调度器 + heartbeat + hooks + webhook + 多渠道投递。

本阶段只取其中**性价比最高、且完全落在现有安全边界内**的一块：

> **本地定时触发已注册受控动作**——到点执行一条已注册技能命令，复用同一确认闸。

明确不做（维持既定取舍）：cron 表达式解析、任意命令调度、`shell:run`、webhook 外部触发、远程节点、多渠道投递。这些要么放大攻击面，要么属于另一个量级的工程。

---

## 2. 落点与链路

新增独立模块 `electron/automation/store.mjs`（纯模块，只依赖 `node:fs` / `node:path` + 复用 `roundtable/sqlite.mjs`），不 import electron、不往 `main.mjs` 加行（仍 6057 行，上限 6157）。

```
定时到点（wire 的 15s setInterval，unref）
  → automation.tick() → due()  [once 到 at / every 到 nextAt]
  → fire(id) → 注入的 run(job) 回调
  → cliExecutor.call("cli_run", {cmd: job.cmdText}, {origin:"automation"})
  → runOne → parseCommand → sources.resolve → capabilityFor
  → security.classify → gate.submit → bundled.run → runner.run
  → 只读直跑 / 写操作进 pending（用户 UI 确认）
```

关键：**零新执行入口**。定时任务和模型对话、手动工具调用走的是同一个 executor、同一个 gate、同一批 runner 模板。`origin:"automation"` 让确认闸的按通道隔离多队列把定时通道与 `ui` 通道分开，互不阻塞。

---

## 3. 五条安全不变量（均有自检覆盖）

1. **任务只能引用已注册技能命令**：`validateJobCommand()` 要求 `plugin/cmd` 命中注入的 `skillBindings`（即 `createSkillBindings({allowedTargets: runner.templates})` 的产物），且命令是 `skill:true`。非技能 app（`shell.*`）、未声明命令、任意命令字符串一律 fail-closed。`argv` 走 `validateSkillArgs` 白名单——只收 `@引用`，拒位置参数 / 额外 flag / shell 元字符。`cmdText` 由已校验字段拼出，不读任务的原始字符串。
2. **到点只经 executor 复用闸**：模块不 spawn、不 import runner、不拼 exe。注入的 `run()` 回调调 `cliExecutor.call('cli_run', ..., {origin:'automation'})`，能力分级、来源总闸、确认判定全部复用既有链路。
3. **无法自确认**：模块不持有 `gate.confirm/reject`（自检显式断言 `!('confirm' in store)`）。mutating 任务到点进 `pending`，`lastStatus='pending'`，只能由用户在 UI 点确认；origin 固定 `automation`，任务不可自定义来源。
4. **调度防滥用**：`once` 时间必须在未来（立即执行走手动 `automation:run`）；`every` 间隔限定 60s~30天，防高频轰炸确认闸；`once` 执行后自动停用、`every` 推进 `nextAt` 到未来，重复 tick 不重跑；任务上限 50 条。
5. **零外发 + 本地持久化**：任务存 `userData/automation/jobs.db`（复用 node:sqlite 适配层），不记录正文 / Cookie / 令牌；IPC 全部走 `uiHandler` 可信来源校验；`close()` 同时停表关库，避免句柄残留。

---

## 4. 改动文件（7 个）

| 文件 | 变更 |
|---|---|
| `electron/automation/store.mjs` | **新增**：任务库 + 命令/调度校验 + tick/fire/CRUD + 统计 |
| `electron/aichat/wire.mjs` | import + 设备级单例 + 15s 定时器 + 6 个 `automation:*` IPC + 返回对象暴露 |
| `electron/preload.cjs` | 暴露 `automationList/Add/Remove/Toggle/Stats/Run` |
| `scripts/check-cli-anything.mjs` | +5 块阶段4自检（fail-closed / 调度校验 / 到期执行 / mutating 进闸 / 持久化 + 接线） |
| `scripts/check-aichat.mjs` | +1 块真实 IPC 端到端自检；两处 teardown 补 `automation.close()`；后补 1 块定时任务 UI 自检 |
| `app.js` | 后补：右下角「定时任务」折叠区，审阅 / 添加 / 启停 / 立即执行 / 删除（二次确认） |
| `app.css` | 后补：`.ai-auto-*` 样式，复用 `.ai-ext-panel` 浮层与互斥规则 |

（另：本次实施说明文档 1 个）

---

## 5. 验收

- `cli:check` **89/89**（阶段4 +5 项）
- `aichat:check` **87/87**（阶段4 +1 项真实 IPC 端到端，后补 +1 项定时任务 UI 自检）
- `typecheck` 通过
- `verify:all:fast` **57/57 ALL_GREEN**，无回归
- 真实 IPC 探针：`automation:add`（非法技能拒绝 / 合法任务 cmdText 正确）→ `list` → `toggle` → `remove` 闭环；6 个 handler 注册齐全
- `main.mjs` 仍 6057 行，行数棘轮契约保住

踩的坑（测试基建，非实现问题）：wire 持有 automation 的 SQLite 句柄，Windows 下测试 `finally` 直接 `rmSync` 报 EBUSY——让 `automation.close()` 同时清定时器并关库，两处 teardown 补调用后解决；一次性任务时间点校验最初漏了"必须未来"，补上（立即执行由手动 run 覆盖）。

---

## 6. 已知边界与后续

- **UI 管理面已接**：见文末第 7 节。面板纯调用 `window.omnibox.automation*`，不新增 IPC、不碰确认闸，不涉安全边界变化。
- **未打包 / 未安装**：安装版仍是 0.1.123（不含阶段4）。要进安装版需另行授权走 build + 静默安装 + 真机复验。
- **未推送**：功能提交留在本地，不推送。
- **不做 cron 表达式 / webhook / 远程**：维持既定取舍——本地定时触发受控动作是本阶段的边界，放大到任意调度或外部触发需要重做安全设计。

---

## 7. 后补：UI 定时任务折叠区

在 AI 输入条右下角新增「◷」按钮，打开 `aiAutoPanel`，与「插件 / MCP」「长期记忆」两个浮层三者互斥（打开一个自动收起其余两个，Esc / 外部点击关闭）。面板全部通过 `window.omnibox.automationList/Add/Toggle/Stats/Run/Remove` 读写，不新增 IPC、不 import 主进程、不碰 `gate.confirm/reject`。

- **审阅**：列出任务名、技能命令、`once` 时间或 `every` 间隔、启用状态、最近状态（未运行 / 已完成 / 待确认 / 失败）与总数上限；Web 演示环境给出降级提示。
- **添加**：固定命令候选对应当前 `SKILL_BINDINGS`（只读的 `sys-check:*` 与写沙箱的 `doc-tools:*`），只收可选 `@引用`；周期按分钟填写（1 分钟~30 天），一次性要求未来时点。候选只是填写提示，真正的命令/参数/调度校验仍由 `automation:add` 后端的 fail-closed 规则执行。
- **操作**：启用 / 停用、立即执行一次、删除（按任务 id 的二次确认）。写任务到点或手动执行只进入 `origin=automation` 的 pending，面板明确提示需在确认卡手动批准；`once` 执行后自动停用，`every` 推进 `nextAt`。
- **安全口径**：面板不拼原始命令串，不传 `origin`，不自行确认；`aria-live` 回显操作结果。渲染文本统一走 `escapeHtml`，消息只显示后端结构化 `error/msg`。
- **验证**：`node --check app.js` 通过；`aichat:check` 87/87（新增 1 块 UI 静态契约：纯 automation* 调用、不出现 `ipcRenderer/cliToolCall/session.send/gate.confirm`、三浮层互斥、调度填写校验）；`ui:tokens:check` 53/53；`verify:all:fast` 57/57 ALL_GREEN。

---

*本阶段只落源码与自检，未打包、未安装、未推送。UI 折叠区只是既有 automation API 的本机管理面，确认闸、白名单、令牌回环、审计脱敏等既有安全边界均未触碰；新增的定时通道在原有 executor/gate 内运行，不新开执行入口。*
