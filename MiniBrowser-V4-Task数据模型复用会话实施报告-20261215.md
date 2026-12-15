# MiniBrowser V4 · Task 数据模型实施报告

日期：2026-12-15
状态：**源码已实现，未打包、未安装、未提交**
拍板结果：**方案 C — 复用 aichat 会话作为 Task 载体 + 加法式 `task_steps` 表**

---

## 0. 决策摘要

判定文档 §5 第 3 问「Task 用新表还是复用会话」，实测后发现项目里已有三套任务/步骤存储（`convs+turns`、`jobs+runs`、`manager runs/tasks`），按文档原文新建 `tasks` 会成为第四套。用户拍板选 C：

- **不新建** `electron/task/` 域、**不新建** `tasks` 主表；
- `convs` 只加法新增 `kind` 列（默认 `chat`），旧库零数据变更；
- 唯一新表 `task_steps` 放在 `conv-store.mjs` 同一个 db 里；
- `main.mjs` **零改动**，行数保持 6075，棘轮余量 85 不动。

---

## 1. 改动清单

### 1.1 `electron/aichat/conv-store.mjs`（数据层核心）

- 新增枚举：`TASK_KINDS`、`STEP_TYPES`（plan/action/observe/artifact）、`STEP_STATUSES`（pending/running/done/fail/skipped）、`MAX_STEPS=40`、`MAX_STEP_CHARS=500`。
- 加法迁移：`ALTER TABLE convs ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'`（幂等判断复用 `PRAGMA table_info`）。
- 新表：`task_steps(convId, seq, type, description, status, input, output, error, at)` + 索引，同库同事务边界。
- 新 API：`setKind` / `createTask` / `saveSteps` / `listSteps` / `updateStep`。
- `list()` / `get()` 均返回 `kind`。
- 隐私纪律：`cleanStepField()` 拒绝绝对路径与敏感串（复用 `screenTurnText`），`error` 只存错误码；schema 里没有 `permissions` / `level` / `token` 等字段——权限仍走 `cli/gate.mjs` 运行时判定，不落库。
- 状态机：`saveSteps` 同一事务替换步骤并把会话标 `task`、推进 `running`；`updateStep` 只允许改 `status/output/error`，全部步骤终态时自动把 `conv.status` 推进为 `done` / `failed`。

### 1.2 `electron/aichat/wire.mjs` + `electron/preload.cjs`（接线）

在现有 `registerAiChat` 内注册 3 个 handler，全部走 `uiHandler` + `assertTrustedSender`：

| IPC | preload 方法 | 作用 |
|---|---|---|
| `task:steps-save` | `aiTaskStepsSave(convId, steps)` | 替换步骤 + 自动标 task |
| `task:steps-list` | `aiTaskStepsList(convId)` | 深拷贝读取步骤 |
| `task:step-update` | `aiTaskStepUpdate(convId, seq, patch)` | 推进一步状态 |

没有暴露 `task:create`：任务载体由现有 `aichat:conv-create` 创建，避免两处状态不同步。

### 1.3 `app.js`（渲染层，三处接入）

- `ev.type==='plan'`：计划落库（步骤结构化，会话自动标 task）。
- `ev.type==='plan-progress'`：同步推进库中对应步骤状态。
- `ev.type==='done'`：把剩余 `pending/running` 步骤统一置终态，末步写入时数据层自动推进 `conv.status`。

三处都带 `typeof window !== 'undefined'` 守卫 + IPC 失败静默——`aiChatMultiConv.test.ts` 会用 `new Function` 抠出 `handleAiChatEvent` 单独跑，沙箱里没有这些全局。`ai-plan` 渲染与 confirm 闸**一行未改**。

### 1.4 门禁

- 新增 `scripts/check-task-model.mjs`：**22 项**，其中 17 项静态契约（无第四套存储、加法迁移、枚举、隐私、事务、深拷贝、白名单、wire/preload/main 接线、沙箱守卫）+ 5 项真实 store 行为（旧库迁移、全链路 CRUD、敏感串/绝对路径拒绝、末步推进、重建 store 不丢）。
- `package.json` 加 `task:model:check`；`scripts/verify-all.mjs` 接入（80 → 81）。

---

## 2. 验证结果

| 门禁 | 结果 |
|---|---|
| `task:model:check` | **22/22** |
| `aichat:check` | **243/243** |
| `app:check` | **PASS** |
| `verify:all:fast` | **81/81 ALL_GREEN** |
| `npm test`（vitest） | **109/109，0 fail** |

**真机 DOM 回读**（Electron 加载真实页面，`task:*` 走真实 store，证据 `.tmp/v4-out.log` / `v4-evidence.json`）：

- preload 三个方法齐全；
- 建任务 → `saveSteps` 落 2 步 → `listSteps` 读回 2 步；
- 逐步 `done` → `convStatus=done`、库中 `kind=task` / `status=done`；
- 重建 store 后步骤与状态均不丢（**持久化验证**）；
- 5/5 检查通过。

---

## 3. 边界与未做

1. **任务与闲聊共表**：靠 `kind` 区分；`saveSteps` 会把会话自动标成 task。任务列表查询必须带 `kind='task'`，否则闲聊会串进来。
2. **权限不落库**：导入任务包后权限需运行时重判（可复用 `task-pack.mjs` 的活跃态回落 `planning`），不能把 gate level 缓存进 SQLite。
3. **`task_steps.seq` 与 `turns.seq` 独立**：步骤序号与对话轮次不是一回事，UI 对齐靠 `entry.steps` 顺序。
4. **本轮未做**：任务列表 UI、专业模式分层展示、跨页上下文、页面关系图、自动执行高风险任务、与 automation `jobs` 的互操作。这些属于 V4b 或更后。
5. **未打包、未安装、未提交**；真机当前仍是 0.1.192，源码 `version-meta.json` 仍是 192（本轮未跑出包，无漂移）。

---

## 4. 相关文档

- 拍板方案：`MiniBrowser-V4-Task数据模型拍板方案-20261215.md`
- 判定依据：`MiniBrowser-首页方案落地判定-20261215.md` §4/§5
