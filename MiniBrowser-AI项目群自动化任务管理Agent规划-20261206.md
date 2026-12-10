# AI 工作项目群 · 自动化任务管理 Agent 规划

> 日期：2026-12-06　状态：**规划稿，未写代码**
> 目标：给现有「AI 工作项目群」配一个**内置任务管理编排器**，自动拆任务 → 派给本地 AI / 外部带 key 的 agent → 审核成果 → 继续派单，到用户设定的倒计时后停止并交付总结。

---

## 0. 已确认的四项决策（本次问询结果）

| 决策点 | 你的选择 | 架构含义 |
|---|---|---|
| 管理者形态 | **内置编排器** | 新建 `electron/manager/` 域模块，复用 aichat 已存的 apikey 与 failover 链；主进程内直接调项目群内核，不把 admin 令牌交给渲染层或外部 agent。 |
| 执行通道 | **两者都要** | 本地 AI 走 aichat 模型连接（Ollama / 本机端点 / CLI agent）；外部带 key 的 agent 走项目群嘉宾（`openai-http` / `join`）。管理者按任务标签选通道。 |
| 审核方式 | **模型自动验收** | 管理者调模型读 artifact + 群内证据，自动 `accept`/`reject`，驳回回炉；保留人工否决与一键急停。 |
| 时长语义 | **倒计时窗口** | 用户选 30 分钟 / 1 小时 / 2 小时 / 自定义；到点停止新派单，等在途任务收尾后生成总结。 |

---

## 1. 现状核对（只读源码事实，不臆测）

### 已有能力（可直接复用，不要重造）

| 能力 | 落点 | 事实 |
|---|---|---|
| 项目群桥 | `electron/roundtable/hub.mjs` | 只监听 127.0.0.1；16 个 MCP 工具；三级令牌 admin/speaker/observer。 |
| 任务状态机 | `electron/roundtable/engine.mjs:135-136,607-719` | `open → claimed → done → accepted / rejected`；`rejected` 回到 `open`；`accept`/`reject` **需 admin 权限**（`hub.mjs:399-403`）。 |
| 汇报即完工 | `engine.mjs:737-742` | `/report` 带 `taskId` 自动推进到 `done`；归属冲突不吞汇报。 |
| 执行适配器 | `electron/roundtable/adapters.mjs:14` | `mock / openai-http / ollama-http / cli / manual / join` 六种；HTTP 端点强制回环校验；CLI 用 argv 数组 + 环境变量白名单。 |
| apikey 保管 | `electron/aichat/config.mjs:502-550` | `secrets()` / `failoverChain()` 只给主进程；key 经 DPAPI 保险库 seal，配置文件无明文。 |
| 模型调用 | `electron/aichat/client.mjs:192,371` | `chatCompletion` / `chatCompletionWithFailover`（限流、重试、failover、tool_calls 全已验证）。 |
| 定时存储 | `electron/automation/{store,cron}.mjs` | `once / every / cron`、5 字段 cron + IANA 时区、命令白名单、漏跑策略。**但 `main.mjs` 目前零接线**（grep `automation` 无命中）。 |

### 缺口（本次要补）

1. 没有编排器：没人把「目标」拆成任务、没人持续派单。
2. 没有 run 概念：没有倒计时窗口、没有在途任务收尾、没有到点总结。
3. 没有自动验收：`accept`/`reject` 只能由人拿 admin 令牌手动做。
4. 没有交付物：跑完没有报告文件/群内汇报/面板展示。
5. `automation` 模块尚未接进主进程——本规划**不依赖它**做倒计时（倒计时用 run 自己的单调时钟），只在未来「定时开始」可选复用其 `once` 调度。

### 硬约束（不可突破）

- `electron/main.mjs` 当前 **6057 行**，棘轮上限 6157（`" ≥ "` 判定，实际余量 99 行）。新逻辑全部放域模块，主进程只加 `import` + 一行 `setupManager(...)` + IPC 薄 handler。
- 所有新增 IPC 必须 `assertTrustedSender(e)`；渲染层永不接触 key、admin 令牌、模型端点明文。
- 沿用现有 `err` 码体系与人工确认闸；编排器**不新增任意命令执行入口**。
- 安装版当前 0.1.130；本规划阶段不打包、不发布，除非你另行确认。

---

## 2. 总体架构

```text
用户（面板）
  │ 选时长 + 填目标 + 选通道偏好
  ▼
IPC manager:start ──assertTrustedSender──▶ electron/manager/wire.mjs
                                             │
                                             ▼
                        ┌──────── orchestrator.mjs ────────┐
                        │  run 状态机 + 单调倒计时 + tick   │
                        └───┬──────────┬──────────┬────────┘
                            │          │          │
                   planner.mjs   executor.mjs  reviewer.mjs
                   (拆任务)      (双通道派单)   (模型验收)
                            │          │          │
              aichat failoverChain()    │          │
              (本地 AI / 带 key 连接)    │          │
                                        ▼          │
                        roundtable engine.taskAction()
                        create / claim / complete / accept / reject
                                        │          │
                        join / openai-http 嘉宾执行 ┘
                                        ▼
                            summarizer.mjs → 报告 + 群汇报 + UI
```

### 模块清单与职责

| 文件（新增） | 职责 | 依赖 |
|---|---|---|
| `electron/manager/orchestrator.mjs` | run 状态机、tick 循环、单调倒计时、在途收尾、并发/总数上限 | 注入 planner/executor/reviewer/store/clock |
| `electron/manager/planner.mjs` | 把目标拆成结构化任务清单；驳回后生成重试任务 | aichat `chatCompletionWithFailover` |
| `electron/manager/executor.mjs` | 按 `task.channel` 分流：本地走 aichat，外部走 roundtable 嘉宾 | aichat + roundtable engine + adapters |
| `electron/manager/reviewer.mjs` | 读 artifact + transcript，模型给 `accept/reject` + 理由 | aichat；输出严格 JSON |
| `electron/manager/summarizer.mjs` | 到点汇总：完成/驳回/超时/产物清单 | store + engine.taskList |
| `electron/manager/store.mjs` | run 记录、审计日志、报告落盘（SQLite，userData/manager/runs.db） | roundtable/sqlite.mjs（同款封装） |
| `electron/manager/failures.mjs` | 任务级失败分类（与 `agent/failure.mjs` 的 `RESNAPSHOT_CODES` 风格一致，但不混用） | 纯函数 |
| `electron/manager/wire.mjs` | IPC 注册（薄接线）、依赖注入、事件推 UI | main 传入的 deps |
| `electron/manager/*.d.mts` | 类型声明（否则 vitest typecheck 报 TS7016，P1 有过教训） | — |
| `scripts/check-manager.mjs` | 静态 + 纯函数门禁，进 `verify:all:fast` | — |
| `test/manager*.test.ts` | vitest：状态机、倒计时、双通道分流、审核回炉、总结 | 假 clock / 假模型 / 假 engine |

**主进程改动**：`main.mjs` 顶部加 1 行 `import { setupManager } from "./manager/wire.mjs"`，合适位置加 1 行 `setupManager({...})`。**仅此 2 行**。

---

## 3. 关键设计

### 3.1 Run 状态机

```text
idle ──start──▶ planning ──▶ running ──▶ draining ──▶ done
                  │             │            │          │
                  └─fail──▶ failed ◀─────────┴─cancel──┘
                                │
                            stop(人工急停) ─▶ draining（不再派新单）
```

- `start({goal, durationMs, groupId, channels, maxTasks})`：校验时长（5 min ~ 8 h）、目标非空、群存在；生成 `runId`。
- tick 间隔默认 **5 s**（可配 2–30 s）；每 tick 做：检查过期在途任务 → 收已完成待审核任务 → 审核 → 若有空位则派下一单。
- **单调时钟**：用注入的 `now()`（生产用 `Date.now()`），倒计时基于 `deadlineAt`，tick 只比大小，不依赖定时器精度。
- 到点：`running → draining`，停止 `planner`，等在途任务最多 `graceMs`（默认 120 s）；超时未完成的标记 `interrupted`，不误报完成。
- 人工 `stop` 立即进 `draining`，语义与到点一致；`kill` 预留急停（取消在途，仅关闭桥/子进程，不碰系统）。

### 3.2 任务结构与双通道派单

任务在 roundtable 原生字段（`id/title/project/status/owner/artifact/note`）之上，由 manager 侧维护扩展元数据（存自己的 store，**不改 roundtable schema**）：

```ts
type ManagedTask = {
  taskId: string;
  channel: "local" | "peer";
  label: string;            // 任务标签，用于匹配嘉宾 role / capability
  acceptance: string;       // 验收标准（给 reviewer 用）
  attempts: number;         // 驳回回炉次数，上限 3
  createdAt: number;
  deadlineAt: number;       // 单任务超时
};
```

- **本地通道 `local`**：`executor` 直接用 `chatCompletionWithFailover` 执行任务（把目标 + 验收标准 + 已有产物摘要作为 prompt），拿到结果后调 `engine.taskAction({action:"complete", artifact})`。适合 Ollama / 本机 OpenAI 兼容端点 / 不想进群聊的模型调用。
- **嘉宾通道 `peer`**：从 roundtable `participants` 里按 `role`/`capability` 匹配一个 `openai-http`（带 apiKey）或 `join` 嘉宾，调 `engine.taskAction({action:"create"})` + 群内 @点名派单；嘉宾 `/report` 带 `taskId` 自动 `done`。**管理者不替嘉宾写结果**。
- 派单前校验：通道可用、嘉宾在线、任务数未超上限、同一 `title` 不重复建（`engine` 已有 duplicate 短路）。

### 3.3 自动验收与回炉

```text
done ──reviewer(模型)──▶ pass ──▶ engine.taskAction("accept")
        │
        └─fail ──▶ engine.taskAction("reject") ──▶ open
                        └─ attempts<3 ─▶ planner 生成重试任务 ─▶ 重新派单
```

- reviewer 输出严格 JSON：`{"verdict":"pass|fail","reasons":["..."],"evidence":"..."}`，解析失败一律按 `fail` 处理（fail-closed）。
- 驳回必须带理由，理由写进 `task.note`，让下一次执行者知道哪里不达标。
- **人工否决**：面板可对待验收任务点「驳回」，语义等同模型 `reject`，但标记 `origin:human`。
- 任务级失败分类（新增，不与 AX/视觉族混用）：`TASK_TIMEOUT`（可重试）、`TASK_REJECTED`（可重试，带理由）、`CHANNEL_UNAVAILABLE`（可重试，切通道）、`RUN_CANCELLED`（不可重试）。

### 3.4 倒计时与总结交付

到点/`stop` 后进 `summarizer`，产出三份交付：

1. **报告文件**：`userData/manager/runs/<runId>/summary.md` + `evidence.json`
   - 内容：目标、时长、完成任务数、驳回/回炉次数、超时数、逐任务产物清单与验收理由、未完成任务、关键事件时间线。
   - `evidence.json` 只记归因（taskId / channel / verdict / 时间戳 / 耗时），**不记 apikey、不记 prompt 原文**。
2. **群内汇报**：以「任务管理者」署名 `/report` 一条 `项目：自动化任务总结 / 内容：…`，让其他 agent 看到全局。
3. **面板展示**：IPC `manager:summary` 读回，面板显示完成清单 + 「打开报告目录」。

### 3.5 安全边界（不要放宽）

- admin 权限**只在主进程内使用**：编排器直接调 `engine.taskAction`，不通过 HTTP 拿 admin 令牌，不把令牌写进 MCP 配置或 UI。
- apikey 只从 `aichat.failoverChain()` 在内存中取；日志只记 provider label 与 id，不记 key/endpoint 完整值。
- 嘉宾 HTTP 端点继续走 `isLoopbackUrl` 校验；CLI 继续走 argv + 环境变量白名单；管理者不绕过 `adapters.mjs`。
- 派单有上限：`maxTasks` 默认 20、并发默认 2、单任务超时默认 10 min、总时长 5 min–8 h。任一触顶即停止派新单，不无限烧 token。
- 人工急停始终可用；编排器不能开启/关闭项目群桥（那是人的按钮）。

---

## 4. 分阶段实施计划（每阶段可独立验收）

### M1 · 骨架与 run 状态机（纯逻辑，零模型零网络）

- **新增** `orchestrator.mjs`、`store.mjs`、`failures.mjs`、`.d.mts`
- **接口**：`createOrchestrator({now, timer, planner, executor, reviewer, store})` → `{start, stop, tick, state}`
- **测试**：假 clock 推进到 deadline，断言 `running → draining → done`；人工 stop 立即停止派单；在途超时标 `interrupted`；并发/总数上限生效。
- **门禁**：`npx vitest run test/managerOrchestrator.test.ts` + `scripts/check-manager.mjs`；`main.mjs` 不动。
- **验收口径**：状态迁移与倒计时行为可复现，不依赖真实时间。

### M2 · 管理者模型接入（planner + reviewer）

- **新增** `planner.mjs`、`reviewer.mjs`
- **接口**：`plan(goal, context, {send, model}) → ManagedTask[]`；`review(task, artifact, transcript, {send}) → {verdict, reasons}`
- **复用**：`chatCompletionWithFailover`；结构化输出解析失败 fail-closed；错误码沿用 aichat 现有分类。
- **测试**：假 SSE 响应覆盖正常/格式错/限流/failover；reviewer 对空 artifact 一律 `fail`。
- **验收口径**：主进程日志无 key 明文；渲染层状态里无 endpoint/key。

### M3 · 双通道执行

- **新增** `executor.mjs`
- **接口**：`dispatch(task, deps) → {ok, channel, taskId}`；`collect(taskId) → {artifact, status}`
- **本地**：aichat 直接执行 + 写 artifact；**嘉宾**：roundtable 参与者匹配 + 群内派单 + `/report` 回收。
- **测试**：两条通道分别跑通「建任务 → 执行 → complete」；非回环端点被拒；嘉宾不可用时切通道。
- **验收口径**：真机 mock 适配器 + 一个本地模型连接各跑一单。

### M4 · 自动验收与回炉闭环

- 接线 `reviewer` → `engine.taskAction(accept|reject)` → `planner` 重试
- **测试**：pass → accepted；fail → rejected 回 open 且 attempts+1；三次失败后进 `failed` 不再派；人工否决标记 `origin:human`。
- **验收口径**：完整闭环「派单 → 完成 → 审核 → 继续派单」在假 engine 上跑通，真机用 mock 嘉宾复验。

### M5 · 总结交付与面板

- **新增** `summarizer.mjs`、`wire.mjs`；改 `app.js` 加自动化面板、`main.mjs` 加 2 行接线
- **IPC**：`manager:start` / `manager:stop` / `manager:status` / `manager:summary` / `manager:approve`（全部 `assertTrustedSender`）
- **UI**：时长选择、目标输入、通道勾选、进度（N/M 任务、剩余时间）、停止按钮、总结查看。
- **测试**：app 沙箱测试补 IPC 存在性 + 状态渲染；`mainSplitContract.test.ts` 确认行数未涨。
- **验收口径**：面板发起 1 分钟窗口，到点能打开报告文件与群内汇报。

### M6 · 真机验收

- 起真实 Electron（复用现有 GUI 子进程范式）：mock 适配器跑 1 分钟倒计时闭环；再用已保存的火山方舟连接跑一次小任务（**key 取自保险库，不写进脚本**）。
- 跑 `npm run verify:all:fast`（当前 57/57）、`aichat:check`、`agent:check`、tsc/eslint/prettier。
- **不打包、不安装、不发布**——除非你明确要求。

---

## 5. 未决项与本次采用的默认值（可随时改）

| 项 | 默认值 | 说明 |
|---|---|---|
| tick 间隔 | 5 s | 可在 `manager:start` 传 2–30 s |
| 默认时长 | 30 min | 可选 30m/1h/2h/自定义 5m–8h |
| 并发上限 | 2 | 防止多嘉宾同时改同一任务 |
| 总任务上限 | 20 | 到顶停止派新单，等在途收尾 |
| 单任务超时 | 10 min | 超时按 `TASK_TIMEOUT` 回炉 |
| 驳回重试点 | 3 次 | 三次失败进 `failed`，需人工介入 |
| 审核模型 | 复用 aichat failover 链首档 | 若要独立 key，加一条 aichat 连接即可，不改代码 |
| 嘉宾匹配 | 按 `role`/`capability` 与任务 `label` 匹配 | 匹配不到则退回本地通道 |

---

## 6. 风险与边界（如实声明）

- **模型自动审核不可靠**：模型可能误判 artifact 质量。缓解：驳回理由入 note + 人工否决入口 + 全量审计日志；**不宣称准确率**，真机阶段只验闭环不验质量。
- **嘉宾执行不可控**：外部 agent 可能不按 `/report` 回报。缓解：单任务超时 + attempts 上限 + 群内可见，不静默等待。
- **倒计时不保证精确**：tick 有间隔、在途有 grace；总结时间可能比设定晚最多 `graceMs`。
- **`automation` 模块未接线**：本规划不复用其调度，未来「定时开始」可选接入，但需单独评估。
- **多群并发**：首版只支持单群 run；多群同时跑留到后续。
- **本轮没有写任何代码**：以上全部是规划；`main.mjs` 仍 6057 行，安装版仍 0.1.130。

---

## 7. 现在可以开始的第一步

按依赖关系，**从 M1 开始**（纯逻辑、零外部依赖、不碰主进程、可用假 clock 完整验收）。M1 过了再接模型，避免把模型不确定性带进状态机调试。

要开工时说一声，我就建 `electron/manager/` 与对应门禁，按 M1 → M2 顺序推进，每阶段结束跑门禁并如实报告未做的部分。

---

## 8. 实施记录

### M1 · run 状态机（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `electron/manager/orchestrator.mjs`（新增） | run 状态机 `idle → planning → running → draining → done / failed`；单调倒计时（注入 `now()`）；tick 为唯一推进入口；总数/并发/重试三重上限；在途超时、驳回回炉、人工急停、总结数据。 |
| `electron/manager/store.mjs`（新增） | 内存 store + 接口契约（深拷贝返回）；SQLite 版留到 M5。 |
| `electron/manager/failures.mjs`（新增） | 任务级失败分类 `TASK_TIMEOUT / TASK_REJECTED / CHANNEL_UNAVAILABLE / PLAN_FAILED / MAX_ATTEMPTS / RUN_CANCELLED / BAD_START / NO_*`，刻意不并入 `RESNAPSHOT_CODES`。 |
| `electron/manager/*.d.mts`（新增 3 个） | 类型声明，避免 vitest typecheck 报 TS7016（P1 的教训）。 |
| `test/managerOrchestrator.test.ts`（新增） | 13 项 vitest：启动校验、状态迁移、并发上限、通过/驳回/重试收敛、超时回炉、通道不可用、到点 draining、人工急停、总结与审计链、失败分类边界。 |
| `scripts/check-manager.mjs`（新增） | 9 项门禁；npm script `manager:check`，接入 `verify:all:fast`。 |
| `package.json` / `scripts/verify-all.mjs` | 各加 1 行登记；**`main.mjs` 保持 6057 行零改动**。 |

**实现中的一个口径调整**：驳回/超时回炉的任务要等**下一 tick** 才重派。原设计会在同一 tick 内立刻重派，执行者来不及看到驳回理由，且容易在假模型下形成无意义连击；现在用「本轮开始时的 pending 集合」作为派单候选，回炉项自然顺延一轮。

**验证**：vitest 13/13（全量 79 文件 809 测试通过）、`manager:check` 9/9、`tsc --noEmit` 0 error、`eslint` 0 error、`prettier --check` 全通过。`verify:all:fast` **57/58**，唯一红灯 `update:check` 与本轮无关：仓库 `release/latest.json` 是 05:13 构建的 0.1.133，本机 `AppData/Roaming/omnibox-queryparser/updates/latest.json` 已是 05:54 的 0.1.134，属此前会话构建/安装后的清单漂移；本轮 `git status` 无任何更新相关文件改动，**未擅自修复发布状态**。

**未做 / 边界（如实声明）**：M1 没有接 aichat 模型、没有接 roundtable 嘉宾、没有 SQLite 落盘、没有 IPC 与面板、没有定时器（由 M5 wire 层持有）、没有起真实 Electron。所有验证都在假 clock + 假 planner/executor/reviewer 下完成，证明的是状态机与恢复语义，**不是模型效果或真机闭环**。

### M2 · 真机模型验证 + planner / reviewer（2026-12-06 完成）

用户要求「先起真机 Electron 验证模型效果」。因 M2 模块当时尚未落地，先用真机探针确认模型这条路走得通，再按验证过的解析策略实现模块。

**真机探针（先于代码实现）**

| 文件 | 状态 |
|---|---|
| `scripts/manager-model-e2e-child.mjs`（新增） | 真实 Electron 主进程：只读真实 `userData/aichat/config.json` + DPAPI vault 解 key → `failoverChain` → `chatCompletionWithFailover` → 连通 / planner / reviewer 三次真实调用。key 只在内存，写盘前自检证据不含任何 key 明文，命中即拒写并 rc=2。 |
| `scripts/check-manager-model-e2e.mjs`（新增） | 驱动 + 脱敏判据：配置目录只读、证据写临时目录、结束后清理（不污染真实配置）；npm script `manager:model:e2e`，刻意不进 `verify:all:fast`（烧 token + 非确定性）。 |
| `package.json` | 新增 `manager:model:e2e` 1 行；**`main.mjs` 仍 6057 行零改动**。 |

**真机实测结果**（Electron / ark-v41 `deepseek-v4-1-flash`，连接链 3 档全部有 key）：

- 连通：`只回复两个字：收到` → 2 字 / ~0.85s / 35+15 token；
- planner：目标「本地文献库按主题分组生成综述目录」→ 拆出 **4 个任务**，各含 id/title/channel/acceptance，~3.3s；
- reviewer：空 artifact → 稳定判 **fail** 并给出 3 条理由，~1.3s；
- 6/6 判据全绿：`chainReady / connected / plannerStructured / reviewerStructured / reviewerRejectsEmpty / noKeyLeak`。

**踩到并修掉的一个问题**：子进程无 BrowserWindow，做完工作后 Electron 主进程不自动退出，`spawnSync` 等到 300s 超时被 SIGTERM（证据其实已落盘且模型判据全绿）。修法：子进程 `await main()` 后显式 `process.exit(0)`；驱动同时 `delete env.NODE_EXTRA_CA_CERTS` 消除证书告警。

**模块实现（按真机解析策略）**

| 文件 | 状态 |
|---|---|
| `electron/manager/planner.mjs`（新增） | `parsePlan`（裸数组 / ```json 围栏，fail-closed）+ `createPlanner({send})`：字段白名单收敛（丢弃模型塞的 key/endpoint 等额外字段）、channel 收敛 local/peer、重复 id 不易名冲突。 |
| `electron/manager/reviewer.mjs`（新增） | `parseVerdict`（verdict 枚举 pass/fail、reasons 截断≤5×200 字、解析不出保守 fail）+ `createReviewer({send})`：空 artifact 硬闸直接驳回不烧 token、模型抛错保守 fail 不中断编排。 |
| `electron/manager/*.d.mts`（新增 2 个） | planner/reviewer 类型声明。 |
| `test/managerModel.test.ts`（新增） | 8 项 vitest：字段白名单 / 围栏解析 / fail-closed / 重复 id / 注入 send / 空成果硬驳回 / 保守 fail / 模型抛错。 |
| `scripts/check-manager.mjs` | 从 9 项扩到 13 项：新增 M2 模块齐备、planner fail-closed+白名单、reviewer 空成果+枚举、注入假模型闭环。 |

**验证**：真机 `npm run manager:model:e2e` **PASS 6/6**（两轮：模块落地前用探针内解析、落地后自动走 `planner.parsePlan`/`reviewer.parseVerdict`，均全绿）；vitest 21/21（managerModel 8 + managerOrchestrator 13）、`manager:check` 13/13、`tsc --noEmit` 0 error、eslint 0 error、prettier PASS。`verify:all:fast` **57/58**（169.2s），唯一红灯仍是 `update:check` 的既有清单漂移（仓库 0.1.133 vs 本机 0.1.134），本轮 `git status` 无任何更新文件改动，**未擅自修复发布状态**。

**未做 / 边界（如实声明）**：真机只验了「模型能调通 + 结构化输出可解析 + 空成果正确驳回」，**不宣称验收准确率**（模型可能误判 artifact 质量）。本轮仍未接 roundtable 嘉宾派单（M3）、executor 双通道、SQLite 落盘、IPC/面板/定时器（M5）、完整 run 闭环真机（M6）。真机探针跑在独立 Electron 子进程，**没加载项目 `main.mjs`、没开 agent bridge、没走编排器真实 tick**。安装版未打包未发布。

### M3 · 双通道执行（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `electron/manager/executor.mjs`（新增） | 双通道 `dispatch`/`collect`：local 走注入的 `send`（aichat failover）执行任务并把 artifact 存内存；peer 走 `roundtable.taskAction('create')` 建单、外部 agent 经 `/report(带 taskId)` 回报、`taskList()` 回读 artifact。peer 不可用时自动降级 local 并回报实际 channel；公网端点硬拒绝（不降级，绕过安全边界）。零 Electron / 定时器依赖。 |
| `electron/manager/executor.d.mts`（新增） | 类型声明。 |
| `test/managerExecutor.test.ts`（新增） | 9 项 vitest：端点白名单、local 派单-回读、空成果/模型抛错、未接 send、artifact 截断、peer 建单-/report-回读、peer 降级 local、公网硬拒、peer 未完工不谎报。 |
| `scripts/check-manager.mjs` | 从 13 项扩到 16 项：M3 模块齐备、端点白名单、双通道闭环+降级+公网硬拒。 |
| `scripts/check-manager-executor-e2e.mjs`（新增） | 真机双通道验证（纯 Node，无需 Electron）：peer 走真实 roundtable 内核（临时 userData）+ mock 嘉宾 reportWork；local 走真实 aichat failover 作为 send。证据脱敏、写盘前自检无 key 明文。npm `manager:executor:e2e`，不进 `verify:all:fast`。 |
| `package.json` | 新增 `manager:executor:e2e` 1 行；**`main.mjs` 仍 6057 行零改动**。 |

**真机实测结果**：8/8 判据全绿——

- peer：真实内核建单 → 模拟外部 agent 带 taskId `reportWork` → `collect` 回读 artifact（30 字，channel=peer）；
- local：真实 failover 链执行任务 → 回读 artifact（111 字 / ~1.8s / 96+203 token）；
- 公网端点 `https://evil.example` 被拒且本地模型未被调用（sendCalled=0）；证据无 key 明文。

**关键设计决策**：peer 通道的 `admin` 令牌不进 executor——它只调注入的内核接口（`taskAction`/`taskList`），令牌留在未来 wire 层；report 的验收仍需 admin，由编排器通过后继节点执行。`accept/reject` 走编排器的 reviewer→内核，不在这里做。

**验证**：真机 `manager:executor:e2e` PASS 8/8（两轮）、vitest 30/30（executor 9 + model 8 + orchestrator 13）、`manager:check` 16/16、`tsc --noEmit` 0 error、eslint 0 error、prettier PASS。`verify:all:fast` **57/58**（164.7s），唯一红灯仍是 `update:check` 的既有清单漂移，本轮 `git status` 无更新文件改动，**未擅自修复发布状态**。

**未做 / 边界（如实声明）**：peer 通道的"嘉宾匹配"目前是占位（`owner` 用任务 owner/项目群默认值），**未实现按 role/capability 与 label 自动选嘉宾**；真机 peer 一单是模拟外部 agent 回报，没接真实外部带 key agent（需 M5 wire 接桥）。多群并发、真实 `/report` 跨进程回报、SQLite 落盘、IPC/面板/定时器（M5）、完整 run 真机闭环（M6）仍未做。**main.mjs 零接线**，安装版未打包未发布。

### M4 · 自动验收与回炉闭环（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `electron/manager/executor.mjs`（改） | 新增 `finalize({taskId, verdict, note, origin})` 审核回写口：peer 经注入的 `taskAction('accept'|'reject')` 同步内核，local 仅本地确认不谎报；内核动作失败一律 `ok:false` fail-closed；通过清映射、驳回留映射供 duplicate 复用；驳回理由写进内核 `task.note`，重派时进入本地执行 prompt。 |
| `electron/manager/orchestrator.mjs`（改） | 抽出 `applyVerdict`：模型结论先经 finalize 回写内核再做本地迁移；**内核回写失败时 pass 也降级为 fail 回炉**（fail-closed，绝不谎报 accepted）；新增 `rejectHuman(taskId, reason, by)` 人工否决入口（origin=human，落到 task/审计/总结）；`buildSummary` 增 `reviewOrigin` 字段。 |
| `electron/manager/failures.mjs`（改） | 新增 `GATE_FAILED`（可重试）、`BAD_TASK`（不可重试）分类，仍独立浏览器快照族。 |
| `electron/manager/executor.d.mts` / `orchestrator.d.mts`（改） | 补 `FinalizeResult` / `finalize` / `rejectHuman` 类型声明。 |
| `test/managerGate.test.ts`（新增） | 8 项 vitest：pass→内核accept、fail→内核reject回open+attempts+1+驳回理由进note/prompt、重派再过闭环、三次失败转failed、人工否决origin:human、内核accept失败/抛错 fail-closed、local finalize 不谎报、失败分类。 |
| `scripts/check-manager.mjs`（改） | 16→19 项：M4 失败分类、审核回写闭环、人工否决与 fail-closed。 |
| `scripts/check-manager-review-e2e.mjs`（新增） | 真机闭环（真实 roundtable 内核 + mock 嘉宾 reportWork）：派单→回报→审核驳回→内核reject回open→重派→审核通过→内核accept；人工否决与 fail-closed；证据只记归因、无 key 明文。npm `manager:review:e2e`，不进 `verify:all:fast`。 |
| `package.json`（改） | 新增 `manager:review:e2e` 1 行；**main.mjs 仍 6058 行零改动**。 |

**真机实测结果**：`manager:review:e2e` PASS **8/8**——内核 reject 后 `status=open` 且 `note=缺少验收要点`、编排任务回 `pending` 且 `attempts=1`；重派复用同一内核任务（`retryRtId == firstRtId`）；二次审核通过内核 `status=accepted`；人工否决 note=`[人工否决·alice] 客户要求重做（第 1 次重试）`；内核动作失败 fail-closed 生效。

**一个口径修正**：真机脚本最初在编排器派单前手动建单并回报，导致派单时内核 duplicate 判定另建了新任务、finalize 把驳回写到那个非 done 的新任务上而失败。改为"先由编排器派单建单、再由 mock 嘉宾回报使其 done"，映射入口唯一，闭环成立。这是真机脚本构造问题，非模块缺陷。

**验证**：vitest 38/38（gate 8 + executor 9 + model 8 + orchestrator 13）、`manager:check` 19/19、`tsc --noEmit` 0 error、eslint 0 error、prettier PASS。`verify:all:fast` 见本轮报告。

**未做 / 边界（如实声明）**：M4 的 admin 权限仍留在未来 wire 层，真机用内核直调模拟主进程受信任通道，**未接 IPC / 面板人工否决按钮 / 定时器**（M5）；验收用的是假 reviewer 与 mock 嘉宾，**不宣称模型审核准确率**；peer 按 role/capability 自动选嘉宾、真实外部带 key agent 跨进程回报、SQLite 落盘、完整 run 倒计时真机（M6）仍未做。**main.mjs 零接线**，安装版未打包未发布。

### M5 · 总结交付与面板（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `electron/manager/summarizer.mjs`（新增） | 到点产出 `summary.md` + `evidence.json`（evidence 只记归因，白名单字段逐一构造，不含 key / 端点 / prompt / 模型正文）；群内以「任务管理者」署名 `/report` 摘要，不回灌全文。 |
| `electron/manager/sqlite-store.mjs`（新增） | 持久化 store（userData/manager/runs.db），接口与内存版完全一致；复用 roundtable/sqlite.mjs 的 openDatabase（node:sqlite 优先、better-sqlite3 兜底），读方法深拷贝。 |
| `electron/manager/wire.mjs`（新增） | IPC `manager:start/stop/status/summary/approve/open-report` 全部经 assertTrustedSender；持有 tick 定时器（M1 不入编排器）；send 由 aichat failover 链惰性构造（key 只在主进程内存）；状态到 done/failed 自动落报告 + 群汇报 + 停表；事件推 `omnibox:manager-event`；人工只能否决，禁止 UI 直接 pass。 |
| `electron/main.mjs`（改 3 行） | import + 注释 + 一行 `setupManager(...)`（aiChat / roundtable / sendToUI 闭包传入）。行数 6057→6060（wc 口径）；棘轮预算 100→97，上限仍 6157，只降不升纪律不变。 |
| `electron/preload.cjs`（改） | 扁平暴露 managerStart/Status/Summary/Stop/Approve/OpenReport + onManagerEvent，无 key / 令牌出参。 |
| `app.js` / `app.css`（改） | 起始页「自动化任务」入口 + manager 抽屉面板：目标 / 时长 / 通道勾选 / 开始停止 / 进度 / 任务列表 / 人工否决 / 总结查看 / 打开报告目录；样式全走 `--r-*` / `--fs-*` token，零硬编码圆角字号。修了一个 UX 缺陷（填目标后开始按钮动态启用）。 |
| `scripts/main-line-budget.mjs` / 决策文档（改） | 棘轮真相源预算 97 + 注释；决策文档实测行数同步 6060。契约测试 14/14。 |
| `test/managerDelivery.test.ts` / `test/managerPanel.test.ts`（新增） | 5 + 4 项：报告落盘脱敏、群汇报摘要、SQLite 接口一致；面板沙箱用 new Function 抽真实源码（含 async 函数抽取修正），验降级 / 结构 / 启动 / 人工否决，DOM 无 key。 |
| `scripts/check-manager.mjs`（改） | 19→25 项：M5 模块、main 薄接线、wire IPC 白名单、preload 白名单、棘轮等式、evidence 脱敏。 |

**验证**：vitest 61/61（M1–M5 manager 相关 + mainSplitContract 14）、`manager:check` 25/25、`ui:tokens:check` 53/53、`tsc --noEmit` 0 error、eslint 0 error、prettier PASS。`verify:all:fast` 57/58，唯一红 `update:check` 仍是既有清单漂移，本轮无更新文件改动，未擅自修复发布状态。

**未做 / 边界（如实声明）**：SQLite 版 store 已实现并在 wire 默认使用，但真机 run 子进程为隔离用了内存 store；面板定时器 3s 轮询在抽屉打开期间运行，关闭后由 UI 自然停止（主进程 tick 定时器仍持有，由 settle 停）。人工否决按钮走 IPC，但真实 key 与 admin 令牌始终只在主进程。未打包未发布。

### M6 · 真机 Electron 验收（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `scripts/manager-run-e2e-child.mjs`（新增） | 真实 Electron 主进程：真实 config + DPAPI vault → failover 链 → 真实模型驱动 planner/reviewer → 真实 roundtable 内核建单 → mock 嘉宾 reportWork → orchestrator tick 到 done → summarizer 落盘 + 群汇报；假 clock 加速倒计时；key 写盘前自检。 |
| `scripts/check-manager-run-e2e.mjs`（新增） | 驱动 + 7 项脱敏判据；npm `manager:run:e2e`，不进 verify:all:fast（烧 token + 非确定性）。 |

**真机实测 PASS 7/7**：连接链 3 档（ark-v41 / primary / deepseek 全有 key）；planner 真实拆出 4 任务；`gateActions` 记录到一次真实内核 `reject` 回写（ok=true）、审核事件 `task:rejected`；run 到 `done`（endReason=deadline），落盘 `run-e2e-6/summary.md` + `evidence.json`，群内 `/report` 汇报成功；证据 0 key 明文。

**一个口径修正**：初版把 `reviewed` 判据写成「必须 accepted」，但真实模型基于验收标准把 4 个任务全判了 fail——这是模型的合理判断，不是闭环 bug。改为判「审核确实发生并回写内核」（gateActions 有 accept/reject + 有审核事件），这才是 M6 该验的机制口径；规划已声明不宣称模型审核准确率。

**验证**：`manager:run:e2e` PASS 7/7；全量 `verify:all:fast` 57/58（唯一红 `update:check` 既有漂移）。本轮无打包、无安装、无发布。

**未做 / 边界（如实声明）**：真机 run 用假 clock 加速（未真的等 5 分钟窗口）、用 mock 嘉宾回报（未接真实外部带 key agent 跨进程回报）、peer 嘉宾按 role/capability 自动选仍是占位、多群并发未做。真实模型审核可能误判，本轮只验闭环机制与落盘，不验准确率。

### M7 · 遗留边界补齐：嘉宾匹配 / 跨进程回报 / 多群并发（2026-12-06 完成）

| 文件 | 状态 |
|---|---|
| `electron/manager/matching.mjs`（新增） | 纯函数按任务 label/title/project 与嘉宾画像 role/hint/capability 确定性打分，偏好有 joinToken（可回报）者；复用 router 的 capability 语义但独立实现；只输出 id/name/role/owner 身份，绝不输出 key/token/endpoint 明文；无嘉宾或无匹配返回 null → executor 降级 local。 |
| `electron/manager/peer-bridge.mjs`（新增） | 真实跨进程回报桥客户端：注入 fetch + 回环地址，构造期硬拒公网；`report()` 走 `/report` 发群消息、`complete()` 走 `/task action=complete` 带 taskId 写 artifact、`readTask()` 走 `/tasks` 回读。token 只进 header（`X-MB-Roundtable-Token`），body.token 是嘉宾 joinToken 归属认证、两者不混用；新增 `PEER_UNREACHABLE`（可重试）/ `PEER_REJECTED`（不可重试）失败分类。 |
| `electron/manager/run-registry.mjs`（新增） | 并发 run 注册表纯函数：runId → ctx 隔离、不传 runId 取最近 active（兼容旧单 run UI）、并发上限 8 fail-closed。wire 持有真实定时器，上限常量共用。 |
| `electron/manager/executor.mjs`（改） | M7：peer 派单从注入的 `roundtable.stateForUI().participants` 自动匹配 owner（可 `autoMatch:false` 关闭）；**派单/回读/审核回写全程按 group 路由**（`task.group`），executor 内部 peerTasks/peerEndpoints/peerGuests/peerGroups 四张映射随通过终态一起清理。这是多群不串单的关键修复。 |
| `electron/manager/wire.mjs`（改） | 由单 orch+单 timer 改为 `runId → {orch, timer, lastSummary, lastReport, groupId}` Map：6 个 IPC 全部支持可选 runId，状态/summary/stop/approve/open-report 定向到目标 run；定时器按 run 独立持有并在终态停表；并发上限 `MAX_RUNS`；不传 runId 走 active，旧 UI 零改动。 |
| `scripts/check-manager-peer-e2e.mjs`（新增） | 纯 Node 真机：真实内核 + 真实 hub HTTP（系统分配回环端口）→ 嘉宾画像脱敏 → 匹配 owner → HTTP `/report` 群汇报 → HTTP `/task complete` 带 taskId 回报 → HTTP `/tasks` 回读 → executor 经内核回读；两群建单/回报/回读隔离不串。npm `manager:peer:e2e`，不进 verify:all:fast。 |

**验证**：vitest 81/81（M1–M7 全量 + 契约 14）、`manager:check` 31/31、`manager:peer:e2e` **12/12 真机全绿**、`tsc --noEmit` 0 error、eslint 0 warning、prettier PASS、`verify:all:fast` **58/58 ALL_GREEN**。

**一个真机口径修正**：hub 的 `/report` 端点不透传 taskId，带 taskId 的 artifact 回报必须走 `/task action=complete`（与 MCP `roundtable_task` 同路径）；初版把 taskId/artifact 塞进 `/report` 导致任务停在 open，改为 report 发群消息 + complete 写 artifact 后闭环成立。另修正一处安全细节：桥的 scope token 只进 header，绝不复制进 body（body.token 是另一套 joinToken 归属认证）。

**未做 / 边界（如实声明）**：真机用真实 HTTP 桥 + 内核签发 token，但没有真的接一个带 key 的外部 agent 进程（回报用脚本模拟），也未验证跨机器/跨网络（桥设计只允许回环，公网硬拒）；多群并发验证了内核级与 registry 级隔离，未做真实多窗口 UI 并发压测。peer 嘉宾的 role/capability 匹配是关键词启发式，不是语义向量匹配。本轮未打包未发布。
