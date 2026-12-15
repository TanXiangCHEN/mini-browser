# MiniBrowser V4 · Task 数据模型拍板方案

日期：2026-12-15
状态：**方案待拍板，未改代码**
依据：`MiniBrowser-首页方案落地判定-20261215.md` §4/§5 + 当前源码实测

---

## 0. 一句话结论

**建议选 C：复用 `aichat` 会话作为 Task 载体，只在 `conv-store.mjs` 内加法新增 `task_steps` 表；不新建 `electron/task/` 域、不新建 `tasks` 表、main.mjs 一行不改。**

文档原文的"新建 tasks 表"会成为项目里**第四套**任务存储，且要消耗 main 行数棘轮余量、新增 IPC 通道、重写双写一致性——收益不抵成本。

---

## 1. 勘察事实（拍板依据）

### 1.1 项目里已有三套任务/步骤存储

| 存储 | 位置 | 实际职责 |
|---|---|---|
| `convs` + `turns` | `electron/aichat/conv-store.mjs:75-84` | AI 对话；**已带任务状态机**（`status/taskGroup/workspaceRef/tags/pinned`） |
| `jobs` + `runs` | `electron/automation/store.mjs:145-151` | 定时任务与运行归因（`id/name/plugin/cmd/schedule` + `runs` 只记归因） |
| `runs` + `tasks` + `audit` | `electron/manager/sqlite-store.mjs:31-44` | 项目群自动化任务，payload JSON，审计只存归因 |

### 1.2 `convs` 表已经具备 Task 的大部分字段

实测 schema（`conv-store.mjs:75-94`，P0-A 加法式迁移惯例）：

```sql
convs(id, title, createdAt, updatedAt, workEnabled, turnCount,
      status, taskGroup, tags, workspaceRef, pinned, lastViewedAt)
turns(convId, seq, role, text)   -- 只有对话文本，无步骤结构
groups(id, name, sortOrder, pinned, workspaceRef)
```

`TASK_STATUSES`（`conv-store.mjs:24`）= `planning / running / paused / waiting / ... / done`，**与文档 Task.status 语义直接对齐**，不是从零造。

### 1.3 计划与确认闸已经现成

- `ai-plan` 渲染（`app.js:19957`）：读 `entry.steps` + `entry.progress`，已有 `is-done / is-fail / is-current` 三态样式。
- plan entry 来源（`app.js:25970`）：AI 回答流产出 `kind:'plan'`。
- `confirm` 闸（`app.js:19985+`）：已有 `pending / running / done / expired` 四态、能力等级 `read / write-sandbox / network / write-user / system`，来自 `electron/cli/gate.mjs` 的真实能力判定。
- `task-pack.mjs`：任务包导入导出已存在，且 `normalizeImportedStatus()` 会把活跃态回落到 `planning`（本机没有活会话）——**权限/状态恢复的安全口径已经定好**。

### 1.4 行数棘轮现状

`electron/main.mjs` = **6075 行**，上限 6160，`S_LINE_WIRING_BUDGET = 85`。
新域方案要加接线，直接吃掉本就紧张的余量；复用方案零接线。

---

## 2. 三个候选方案

| | A. 文档原案：新建 `electron/task/` + `tasks` 表 | B. 纯复用会话（零新表） | **C. 复用会话 + 加法式 `task_steps`（推荐）** |
|---|---|---|---|
| Task 语义 | 干净独立 | 与对话混在一起 | 用 `kind` 列区分，列表只筛任务 |
| TaskStep 结构化 | 有新表 | ❌ 只能塞进 turn 文本，丢 `status/input/output/error` | ✅ 有独立步骤表 |
| 任务状态机 | 要重造 | ✅ 复用 `TASK_STATUSES` | ✅ 复用 |
| `ai-plan` / confirm UI | 要重写接线 | ✅ 现成 | ✅ 现成 |
| 主进程接线 | 新域 + main 一行（吃棘轮） | 零 | **零** |
| IPC 通道 | 新增全套 | 零 | 在现有 `aichat:*` 内加 3 个 handler，preload 补 3 个暴露 |
| 双写一致性 | 会话↔任务两库要同步 | 无 | 同一 db，事务保证 |
| 隐私口径 | 要重新设计 | 沿用对话 | 沿用对话 + 步骤只存归因 |
| 已有门禁覆盖 | 几乎为零，要补几百项 | `check-aichat` 243 项直接覆盖 | 243 项覆盖主体，只补步骤表断言 |
| 最近工作卡（V2a） | 要加第四源 | ✅ 自动覆盖 | ✅ 自动覆盖 |

**B 的问题致命**：没有结构化步骤落点，V4 就退化成"给聊天记录打个任务标签"，不满足 `TaskStep { type,description,status,input,output,error }`。

**A 的问题在工程量与一致性**：第四套存储、新域、新 IPC、双写、重写 UI 接线，且 `check-aichat` 那 243 项保护完全够不到。

---

## 3. 推荐方案 C 的详细设计

### 3.1 Task ↔ conv 字段映射

| 文档 Task 字段 | 落点 | 状态 |
|---|---|---|
| `id` | `convs.id` | 现成 |
| `title` | `convs.title` | 现成 |
| `prompt` | `turns(convId, 0, 'user').text` | 现成（首轮用户话即目标描述） |
| `status` | `convs.status`（`TASK_STATUSES`） | 现成 |
| `steps[]` | 新增 `task_steps` 表 | **本次唯一新增** |
| `permissions` | 不落表，走 `cli/gate.mjs` 运行时能力判定 | 有意不落（安全：落库即过期/可篡改） |

新增一个加法式列区分任务与闲聊：

```sql
ALTER TABLE convs ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat';  -- chat | task
```

旧库默认 `chat`，不改历史数据；任务列表只筛 `kind='task'`，普通对话行为完全不变。这符合项目 P0-A「只 ADD COLUMN、幂等、不删列不改旧值」的迁移惯例。

### 3.2 `task_steps` 表（唯一新表，放在 conv-store 同一 db）

```sql
CREATE TABLE IF NOT EXISTS task_steps (
  convId      TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  type        TEXT NOT NULL,   -- plan | action | observe | artifact
  description TEXT NOT NULL,
  status      TEXT NOT NULL,   -- pending | running | done | fail | skipped
  input       TEXT NOT NULL DEFAULT '',
  output      TEXT NOT NULL DEFAULT '',
  error       TEXT NOT NULL DEFAULT '',
  at          INTEGER NOT NULL,
  PRIMARY KEY (convId, seq)
);
CREATE INDEX IF NOT EXISTS idx_task_steps_conv ON task_steps(convId, seq);
```

**隐私纪律**（沿用 automation `runs` / manager `audit` 口径）：
- `input` / `output` 只存**短摘要或引用键**，不存原始 prompt、命令正文、模型正文、绝对路径；
- 写入前过 `screenTurnText()` + 字段白名单 + 长度上限，命中敏感样式整条拒绝；
- `error` 只存错误码，不存堆栈。

### 3.3 新增 API（都在 `conv-store.mjs`，纯 Node、零 electron import）

- `saveSteps(convId, steps)` — 事务替换，校验 `type/status` 枚举
- `listSteps(convId)` — 深拷贝返回，防绕过状态机直改
- `updateStep(convId, seq, patch)` — 状态推进，只允许改 `status/output/error`
- `createTask({ title, prompt })` — 建 `kind='task'` 的 conv + 首轮 user turn

沿用现有 `createChatStore(...)` 依赖注入，测试可直接塞内存 db。

### 3.4 接线（零 main 改动）

- `electron/aichat/wire.mjs`：在现有 `setupAiChat(...)` 内加 3 个 handler（`task:steps-save` / `task:steps-list` / `task:step-update`），沿用 `assertTrustedSender`；
- `electron/preload.cjs`：暴露 3 个方法；
- `main.mjs`：**不动一行**，行数保持 6075，棘轮余量 85 不动；
- 渲染层：起始页"描述目标 → 生成计划 → 确认执行"复用 V1b 的 AI 预填入侧栏；`ai-plan` 渲染与 confirm 闸都不重写，只在 plan 产出时 `saveSteps`、confirm 通过后 `updateStep`、任务完成推进 `convs.status`。

### 3.5 任务日志归因

不新建日志表。步骤状态变化写 `task_steps.status + at` 即为时序；跨任务审计沿用 `electron/aichat/process-log.mjs`（已有 `plan/steps/reasoning/artifactIds` 清洗）与 automation `runs` 的归因字段口径。

---

## 4. 风险与边界（必须写进验收）

1. **会话与任务共表**：靠 `kind` 列区分；所有任务列表/统计查询必须带 `kind='task'`，漏一处就会把闲聊显示成任务。门禁要锁这一点。
2. **权限不落库**：导入任务包后权限需运行时重判（复用 `task-pack.mjs` 的活跃态回落 planning），不能把 gate level 缓存进 SQLite。
3. **步骤与轮次 seq 独立**：`task_steps.seq` 是步骤序号，不是 `turns.seq`；UI 对齐靠 `entry.steps` 顺序，不要混用。
4. **迁移幂等**：`kind` 列用 `PRAGMA table_info` 判断后再 ADD；`task_steps` 用 `IF NOT EXISTS`；旧库零数据变更。
5. **不做的事**（本轮明确排除）：跨页上下文、页面关系图、自动执行高风险任务、Task 表与 automation jobs 的互操作、专业模式分层 UI（可留 V4b）。

---

## 5. 验收设计

新增 `scripts/check-task-model.mjs`，锁住这些契约：

- `convs` 只加法新增 `kind`，不删列不改旧值，`kind` 默认 `chat`
- 不出现 `electron/task/` 域、`CREATE TABLE tasks`、`main.mjs` 接线新增
- `task_steps` 字段白名单与枚举校验存在；无原始正文/绝对路径字段
- `saveSteps` 走事务、`listSteps` 返回深拷贝
- 权限不落库（schema 中无 `permissions`/`level`/`apiKey` 等字段）
- 任务查询必须带 `kind='task'`（防止闲聊串进任务列表）
- 复用 `TASK_STATUSES`，不新造状态枚举

回归：`check-aichat`（243 项，主体覆盖）、`task:model:check`（新）、`app:check`、`manager:*:e2e`、`verify:all:fast`（80 → 81）。
真机回读：建任务 → 计划落库 → confirm 闸通过 → 步骤状态推进 → 最近工作卡可见 → 重启后状态不丢。

---

## 6. 待拍板

请选 A / B / C。若选 C，下一步我会按 §3 实现，并在动手前把 `kind` 列的命名和步骤枚举再和你确认一次（这两个一旦落库就难改）。
