# MiniBrowser · P2 详细实施卡：工作模式内委派 / 对话化自动化

日期：2026-12-10
基线：`main` = `419dfcd`（P0 任务化与结果区 `f63039e`、P1 本地技能/专家/项目上下文 `419dfcd` 均已本地提交），安装版 0.1.153。
本文件是《AI 工作模式对标 WorkBuddy 差距与完善规划》中 **P2-A / P2-B** 的展开版，**尚未实施**。

> 口径纪律不变：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收。
> 工程红线：确认闸语义不动、不新增执行入口、`main.mjs` 净增 ≤ 3 行并通过 `main-line-budget`、每次改动进 `verify:all:fast`、`eval:chat` 保持 100/100 不增删组。
> 相对优势保留：本地优先、零外发默认、确认闸、隐私 fail-closed、不依赖云端/第三方服务。

---

## 0. 先修正四处旧口径（避免照抄差距规划走弯路）

1. **manager 不是“未接线”，而是“缺编程式入口”。** `electron/manager/wire.mjs` 已完整装配 planner/executor/reviewer + SQLite store + tick 定时器 + 多 run 隔离（M7）+ 6 个 IPC + `omnibox:manager-event` 事件 + 人工否决。它的 IPC handler 需要 `event.sender` 做可信校验，**工具循环在主进程内没有 event**，不能直接调。P2-A 要做的是把 handler 内部实现抽成受控函数并从 `setupManager` 返回，不是重写编排器。
2. **子任务写动作不走 aichat 的 cliGate，不要照抄“子任务写动作仍走同一确认闸”。** `manager/executor.mjs` 通过 roundtable 外部嘉宾 / CLI Agent 派单，全文无 gate 接线；roundtable 自身靠“默认关闭 + 仅监听 127.0.0.1 + 用户显式开启”约束。因此 P2-A 的闸点改为：**委派启动本身进闸**（启动会消耗额度并可能触发外部执行），子任务验收走 manager 已有的 `rejectHuman` + P0-B 产物区，不把子模型 tool_call 回灌主会话。
3. **automation 调度内核与 UI 主体已完成，不要重做。** `electron/automation/store.mjs` 已有 once/every/cron + IANA 时区 + `missedPolicy` + 独享 `origin='automation'` 闸队列；实例在 `aichat/wire.mjs:519` 创建，15 秒 tick + 启动漏跑恢复；`app.js:17709` 的面板已显示状态、下次触发时间、待确认入口、历史失败原因。P2-B 只补**对话工具**与**可选本地通知**。
4. **不给 `eval:chat` 加 delegate / automation 等价 Mock 组。** P0/P1 已确立：这类能力在工具/编排层，零模型 Mock 组只是等价替换，不能证明接线正确。改用「纯模块断言（`aichat:check` / `cli:check` / `manager:check`）+ 真机 DOM 回读」，评测集保持 100/100。

**建议实施顺序：P2-B → P2-A。** P2-B 的 automation 实例已在 `wire.mjs` 内，改动最小；P2-A 需要改 manager 返回契约、main 惰性接线与 session 停止级联，放在后面。

---

## 1. 实施后的目标形态

1. 用户在 AI 工作模式里能说“每个工作日早上 9 点跑一次系统检查”，模型通过 `automation_create` 创建任务；模型**只能给 plugin/cmd 引用与调度描述**，给任意命令串一律拒绝。
2. 用户能在对话里查任务列表、暂停/启用、立即运行、看最近失败原因；面板与对话看到的是同一个 SQLite 实例。
3. 可选的本地系统通知：产物生成 / 执行失败 / 待确认三类，默认关闭；不接企微、云端、远程推送。
4. 用户在 AI 工作模式里能说“把这份竞品分析拆给项目群做”，模型通过 `delegate` 启动 manager run；启动前弹一次确认卡，确认后才真正派单。
5. 主会话只收到结构化结果（runId + 状态 + 摘要 + 产物 id），**不接受子模型的 tool_call**；点“停止”级联终止子 run，子 run 超时回灌明确失败，不让主模型假装成功。
6. 默认串行 1 个子 run，并发开关关闭；委派关闭或 run 结束后，工具表与 UI 都不留残留入口。

---

## 2. P2-B · 对话化自动化（先做）

### 2.1 新建纯模块 `electron/aichat/automation-tools.mjs`

职责：**工具定义 + 参数整形 + 结果投影**，不碰 SQLite、不碰 IPC、不 import Electron。所有校验委托给既有纯函数。

| 导出 | 说明 |
|---|---|
| `AUTOMATION_TOOL_DEFS` | 5 个工具定义（见下表），`type:"function"` 格式，加入工具表 |
| `AUTOMATION_TOOL_NAMES` | `Set(["automation_list","automation_create","automation_pause","automation_run","automation_history"])` |
| `shapeAutomationArgs(name, args)` | 参数白名单整形；未知字段丢弃，不做字符串拼接 |
| `projectAutomationResult(name, result)` | 结果投影：只回 `ok/code/id/name/status/nextAt/lastStatus/items`，**不回 argv 原文与 run 返回值正文** |

五个工具的参数契约：

| 工具 | 入参 | 后端调用 | 备注 |
|---|---|---|---|
| `automation_list` | `{}` | `automation.list()` | 只回 id/name/plugin/cmd/enabled/nextAt/lastStatus |
| `automation_create` | `{name, plugin, cmd, schedule:{kind,expr,tz,at,everyMs,missedPolicy}}` | `automation.add(shape)` | **不接受 argv 自由文本**；`@引用` 由用户在面板补，工具只建骨架 |
| `automation_pause` | `{id, enabled}` | `automation.toggle(id, enabled)` | `enabled` 强制布尔 |
| `automation_run` | `{id}` | `automation.fire(id)` | 走同一 executor/gate，mutating 仍 pending |
| `automation_history` | `{id, limit}` | `automation.history(id, clamp(limit,1,10))` | 只回状态与短归因，不回正文 |

安全不变量（写进文件头注释并进自检）：

1. `automation_create` 的参数里出现 `cmdText` / `command` / `argv` 任意字符串 → 直接 `code:"ARGS_REJECTED"`，**不传给 store**。
2. `plugin` / `cmd` 只允许 `/^[a-z][a-z0-9_-]{0,31}$/`，最终由 `validateJobCommand` 对照 `skillBindings` 二次拒绝（`UNKNOWN_SKILL` / `UNKNOWN_SKILL_COMMAND`）。
3. `schedule.tz` 必须是合法 IANA 时区，交给 `validateSchedule` → `nextCronAt` 判；模型给 `Mars/Olympus` 得到 `BAD_TIMEZONE`。
4. 工具不持有 `confirm` / `reject`；`automation_run` 的 mutating 结果原样回 `pending`，由 UI 确认卡处理。

### 2.2 修改 `electron/aichat/session.mjs`

1. 顶部 `import { AUTOMATION_TOOL_DEFS, AUTOMATION_TOOL_NAMES, shapeAutomationArgs, projectAutomationResult }`。
2. 工具分发在 CLI 分支之前加一段（与 `DOC_TOOL_NAMES` 并列）：

```js
if (AUTOMATION_TOOL_NAMES.has(call.name)) {
  if (typeof deps.automationCall !== "function")
    return { ok: false, code: "TOOL_UNAVAILABLE", error: "定时自动化工具在当前环境不可用" };
  const shaped = shapeAutomationArgs(call.name, call.args || {});
  if (!shaped.ok) return shaped;
  const r = await deps.automationCall(call.name, shaped.value);
  return projectAutomationResult(call.name, r);
}
```

3. 工具表（`session.mjs:1578` 的 `toolDefs`）在 `browserReady` 分支末尾追加：

```js
...(typeof deps.automationCall === "function" ? AUTOMATION_TOOL_DEFS : []),
```

只在**工作模式**挂；纯聊天模式不挂，避免误创建定时任务。`actionTitle` 加 5 个 case，文案与面板一致。

### 2.3 修改 `electron/aichat/wire.mjs`

在 `automation` 实例创建之后、factory 之前定义一个统一入口：

```js
const automationCall = (name, args = {}) => {
  if (!automation) return { ok: false, code: "AUTOMATION_UNAVAILABLE", error: "本机定时自动化不可用" };
  switch (name) {
    case "automation_list":    return { ok: true, jobs: automation.list().map(publicJob) };
    case "automation_create":  return automation.add(args);
    case "automation_pause":   return automation.toggle(args.id, args.enabled);
    case "automation_run":     return automation.fire(args.id);
    case "automation_history": return automation.history(args.id, args.limit);
    default: return { ok: false, code: "UNKNOWN_TOOL" };
  }
};
```

`publicJob` 只保留 `{id,name,plugin,cmd,enabled,nextAt,lastStatus,scheduleLabel}`，不回 argv / 命令正文。
在 `factory({...})` 的 deps 里注入 `automationCall`（与 `docSave`、`memorySearch` 同级）。既有 6 个 `automation:*` IPC 保持不动——它们是面板入口，与工具共用同一实例。

### 2.4 本地系统通知（可选开关）

1. 新建 `electron/aichat/notify.mjs`：纯函数 `shouldNotify(result)` + 主进程 `notify()` 薄封装（`Notification` 可用性检测，不可用返回 `{ok:false,code:"UNSUPPORTED"}`）。只处理三类：`lastStatus='done'` 且产物登记成功、`failed`、`pending`。
2. 开关存 `userData/aichat/notify.json`，格式 `{version:1, enabled:false}`；默认关闭，渲染层只读状态 + 显式切换。
3. 接线点：`automationCall` 的 `automation_run` 分支返回后与 `automation` 的 15 秒 tick 回调里各调一次 `maybeNotify(result)`；不能重复通知同一 run（用 `jobId + lastRunAt` 去重，内存 Set 上限 200）。
4. `preload.cjs` 加 `aiNotifyState` / `aiNotifySet` 两个薄方法；`registerUiHandler("aichat:notify-state" / "aichat:notify-set")`。
5. **不做**企微 / 云端 / 远程推送，不做系统开机自启。

### 2.5 UI 增量（`app.js` / `app.css`）

- 在 `renderAiAutomationPanel` 顶部加一行通知开关（ checkbox + 一行说明“仅本机通知，默认关闭”），复用 `.ai-ext-item` 样式。
- 对话里 `automation_create` 成功后插一条 action 气泡：“已创建定时任务 · <name> · 下次 <time>”，点击跳到自动化面板；失败时显示后端 code（如 `UNKNOWN_SKILL`），不显示模型原文。
- 不改现有历史/详情/待确认按钮逻辑。

---

## 3. P2-A · 工作模式内委派（后做）

### 3.1 修改 `electron/manager/wire.mjs`：暴露受控编程 API

把现有 4 个 IPC handler 的实现体抽成内部函数 `doStart(input)` / `doStop(input)` / `doStatus(input)` / `doSummary(input)`（行为逐字保留，含 `assertTrustedSender` 之外的全部校验），handler 只保留可信校验 + 转调。

`setupManager` 返回值新增（不暴露裸 orchestrator / store / run ctx）：

| 方法 | 签名 | 说明 |
|---|---|---|
| `delegateStart` | `(input) => doStart(input)` | 只接受 `{goal, groupId?, memberIds?, policy?, manualTasks?, maxTasks?, durationMs?}`，内部丢弃 `argv` / 路径类字段 |
| `delegateStop` | `(runId, mode) => doStop({runId, reason:"aichat-delegate", mode})` | `mode` 仅 `grace` / `immediate` |
| `delegateStatus` | `(runId) => doStatus({runId})` | 回 status/stats/tasks 摘要，不含审计正文与密钥 |
| `delegateSummary` | `(runId) => doSummary({runId})` | 回 summary + report 路径 id，**不回报告正文** |

不接受渲染层传来的 `send` / `executor` / `report` 回调；`runId` 由主进程生成并回灌。

### 3.2 新建纯模块 `electron/aichat/delegate.mjs`

职责：参数整形、结果投影、委派状态映射、run 归属校验。无 Electron / 网络依赖。

常量与导出：

| 导出 | 值 / 说明 |
|---|---|
| `MAX_DELEGATE_GOAL = 300` | 与 `manager/wire.mjs:394` 的 goal 截断一致 |
| `MAX_DELEGATE_RUNS = 1` | 默认串行；并发开关不开放 |
| `DELEGATE_TIMEOUT_MS = 8 * 60 * 60 * 1000` | 与 orchestrator `maxDurationMs` 对齐 |
| `shapeDelegateArgs(args)` | 只收 `{action, goal, runId, role, reason}`；`action ∈ start/stop/status` |
| `projectDelegateResult(result)` | 只回 `{ok, code, runId, status, summary, artifactIds, reason}` |
| `mapDelegateTerminal(state)` | `done → ok:true`；`failed / interrupted / timeout → ok:false, code`；**未终态一律 `pending`，绝不报成功** |

安全不变量：

1. `goal` 为空或 >300 字 → `BAD_GOAL`，不进闸、不调 manager。
2. `role` 只用于 `manualTasks[].assigneeName` 之类的**展示字段**，不得转成 endpoint / apiKey / command。
3. 主会话只拿结构化结果，`summary` 截 1000 字，`artifactIds` 来自 P0-B 产物区 id，**不回报告文件绝对路径**。
4. `projectDelegateResult` 对 `state.status !== done` 的结果强制 `ok:false, code:"PENDING"`，防止模型把“已派单”说成“已完成”。

### 3.3 修改 `electron/aichat/session.mjs`

1. 新增 `DELEGATE_TOOL_DEF`（单一工具，减少工具表膨胀）：

```js
{
  type: "function",
  function: {
    name: "delegate",
    description: "把子目标派给本机项目群执行；启动需用户确认，只回结构化摘要，不回子模型工具调用。",
    parameters: {
      type: "object",
      properties: {
        action:  { type: "string", enum: ["start", "status", "stop"] },
        goal:    { type: "string", description: "子目标，不超过 300 字" },
        runId:   { type: "string", description: "status/stop 时使用" },
        role:    { type: "string", description: "可选：期望执行角色名" },
        reason:  { type: "string", description: "stop 原因" }
      },
      required: ["action"]
    }
  }
}
```

2. 分发在 CLI 分支前加：

```js
if (call.name === "delegate") {
  if (typeof deps.delegateCall !== "function")
    return { ok: false, code: "TOOL_UNAVAILABLE", error: "项目群委派未接线" };
  const shaped = shapeDelegateArgs(call.args || {});
  if (!shaped.ok) return shaped;
  if (shaped.value.action === "start" && typeof deps.delegateGate !== "function")
    return { ok: false, code: "GATE_UNAVAILABLE", error: "委派启动需确认闸" };
  const granted = shaped.value.action === "start"
    ? await deps.delegateGate({ goal: shaped.value.goal, turnId: currentTurnId })
    : { ok: true };
  if (!granted.ok) return granted;
  return deps.delegateCall(shaped.value);
}
```

3. `stop()`（`session.mjs:2020`）在 `abortCtrl.abort()` 之后调用 `deps.onStop?.()`，用于级联终止子 run；`pause()` 不级联（已派单的子任务继续在 manager 域跑，主会话暂停不影响它的验收流程）。

4. `actionTitle` 加 `delegate` case：`委派子任务 · <goal 前 40 字>` / `查询委派状态 · <runId>` / `停止委派 · <runId>`。

### 3.4 修改 `electron/aichat/wire.mjs`：闸、惰性引用与事件

1. `let managerApi = null;`（与 `wbArtifacts` 同款惰性模式；`setupManager` 在 `registerAiChat` 之后调用）。
2. 在 factory 之外的合适位置定义 `activeDelegateRunId = null`，并注入：

```js
delegateCall: async (args) => {
  if (!managerApi) return { ok: false, code: "DELEGATE_UNAVAILABLE", error: "项目群委派不可用" };
  if (args.action === "start") {
    if (activeDelegateRunId) return { ok: false, code: "DELEGATE_BUSY", error: "已有委派任务在进行" };
    const r = await managerApi.delegateStart({ goal: args.goal, ...(args.role ? {manualTasks:[{title:args.goal, assigneeName:args.role}]} : {}) });
    if (r?.ok) activeDelegateRunId = r.runId;
    return projectDelegateResult(r);
  }
  if (args.action === "status") return projectDelegateResult(managerApi.delegateStatus(args.runId || activeDelegateRunId));
  if (args.action === "stop") {
    const r = await managerApi.delegateStop(args.runId || activeDelegateRunId, "immediate");
    activeDelegateRunId = null;
    return projectDelegateResult(r);
  }
  return { ok: false, code: "BAD_ACTION" };
},
delegateGate: async ({ goal, turnId }) => {
  const submitted = cliGate.submit({
    browserAction: { action: "delegate-start", params: { goal } },
    mutating: true,
    app: "manager",
    cmd: "delegate-start",
    cmdText: "委派子任务 · " + goal.slice(0, 60),
    label: "委派子任务到项目群",
    source: "delegate",
    capability: "write-user",
    level: "write-user",
    reason: "委派会启动项目群自动化并可能触发外部执行，需你确认",
    origin: "aichat:" + id,
    turnId,
    convId,
    argv: ["delegate-start"],
  });
  if (!submitted.ok) return submitted;
  onEvent({ type: "notice", code: "CONFIRM_PENDING", gateId: submitted.id, turnId });
  const terminal = await cliGate.waitTerminal(submitted.id, 330000, signalForTurn || null);
  if (terminal.code === "ABORTED") cliGate.reject({ id: submitted.id, reason: "用户已停止任务" });
  return terminal.ok === false
    ? { ok: false, code: terminal.code || "REJECTED", msg: terminal.msg }
    : { ok: true, gateId: submitted.id };
},
onStop: () => {
  if (!activeDelegateRunId || !managerApi) return;
  void managerApi.delegateStop(activeDelegateRunId, "immediate");
  activeDelegateRunId = null;
},
```

> `signalForTurn` 从现有 `signal` 作用域取（见 P4-D 的 abort 联动），确保用户点“停止”时正在等待的闸立即解除并 reject pending，避免“幽灵委派”。

3. 工具表在 `browserReady` 分支末尾追加 `...(typeof deps.delegateCall === "function" ? [DELEGATE_TOOL_DEF] : [])`。
4. 委派终态时推 `onEvent({type:"delegate", convId, runId, status, summary, artifactIds})`，供 UI 渲染委派卡片。事件只带摘要，不带报告正文。

### 3.5 修改 `electron/main.mjs`（净增 ≤ 3 行）

```js
let managerApi = null; // P2-A：项目群委派在 setupManager 之后才就绪，惰性引用
// registerAiChat deps 内 +1 行：
delegateApi: () => managerApi,
// 调用行只改不增：
managerApi = setupManager({ ... });
```

`main-line-budget.mjs` 同步：`S_LINE_WIRING_BUDGET` 从 95 下调到 93，注释追加“P2-A 委派惰性引用 +2 行 → 实测 6064”，`MAIN_LINE_LIMIT` 仍 6157，**只降不升**。

### 3.6 UI 增量（`app.js` / `app.css`）

1. 在 `handleAiChatEvent` 的 `artifact` 分支前加 `delegate` 分支：渲染一张委派卡片（runId 短码、状态、摘要前 160 字、产物 id 列表、停止按钮），复用 `.ai-confirm` / `.ai-ext-item` 样式。
2. 卡片状态随 `delegate` 事件更新；终态为 `failed / interrupted / timeout` 时显示红色“未成功”，给出失败 code，不让用户误以为完成。
3. 复用 `aiArtifactPanel` 的产物 id 跳转（P0-B 已支持跨对话 `NOT_FOUND` 校验），不新增产物库。
4. `preload.cjs` 不需要为新事件加方法——它走现有 `onAiChatEvent` 通道；若需要 UI 主动查状态，加 `aiDelegateStatus(runId)` 一个薄方法即可。

---

## 4. 事件与字段契约

| 通道 | 事件/工具 | 关键字段 | 禁止字段 |
|---|---|---|---|
| 模型→主进程 | `automation_create` | `name/plugin/cmd/schedule` | `cmdText/command/argv/shell` |
| 模型→主进程 | `delegate` | `action/goal/runId/role/reason` | `endpoint/apiKey/path/command` |
| 主进程→UI | `delegate` | `convId/runId/status/summary(≤1000)/artifactIds` | 报告正文、绝对路径、密钥、子模型 tool_call |
| 闸 | `cliGate.submit` | `source:"delegate"`, `origin:"aichat:<id>"`, `turnId/convId` | 自定义 origin |
| 产物 | P0-B `recordArtifact` | 由 manager 报告落盘时登记，id 回灌 | 跨对话正文 |

---

## 5. 验收口径

### 5.1 命令

```bash
cd D:/hhhhhhhhh
npm run aichat:check          # 新增 ≥ 14 项，全绿
npm run cli:check             # 原有自动化用例不回退，新增 ≥ 6 项
npm run manager:check         # 新增编程 API 断言 ≥ 6 项，全绿
npm run creed:check           # 不回退
npm run app:check && npm run ui:tokens:check && npm run typecheck
node scripts/main-line-budget.mjs
npm run eval:chat:gate        # 必须 100/100，组分布不变
npm run verify:all:fast       # 必须 61/61
npm test
node scripts/check-p2-ui.mjs  # 新建，真机 DOM 回读 ≥ 10 项
```

### 5.2 关键断言（逐条可验）

**P2-B**
1. `shapeAutomationArgs("automation_create", {cmdText:"shell ..."})` → `{ok:false, code:"ARGS_REJECTED"}`。
2. `automation_create` 传 `plugin:"sys-check", cmd:"system", schedule:{kind:"cron", expr:"0 9 * * 1-5", tz:"Asia/Shanghai"}` → `ok:true`，`nextAt` 落在该时区的工作日 9 点。
3. 传 `tz:"Mars/Olympus"` → `BAD_TIMEZONE`；传 `expr:"* * * *"` → `BAD_CRON`；传 `plugin:"shell"` → `UNKNOWN_SKILL`。
4. `automation_run` 的 mutating job 返回 `pending`，工具不调 `cliGate.confirm`；`history` 里 `detail` 只含短归因。
5. `projectAutomationResult` 不回 `argv` 与 run 返回值正文；`automation:*` IPC 与工具共用同一实例（自检里断言注入源相同）。
6. 通知默认关闭；`shouldNotify` 对 `missed` 与重复 `jobId+lastRunAt` 返回 false。

**P2-A**
1. `shapeDelegateArgs({action:"start", goal:""})` → `BAD_GOAL`；goal 301 字 → `BAD_GOAL`。
2. `projectDelegateResult({status:"running"})` → `ok:false, code:"PENDING"`；`{status:"done"}` → `ok:true`；`{status:"failed"}` → `code` 非空。
3. `managerApi.delegateStart` 存在且返回 `{ok, runId}`；`delegateStatus(runId)` 与 IPC `manager:status` 同源；返回体不含 `apiKey` / `endpoint` / 报告绝对路径。
4. 两个并发 `delegate start`：第二个得到 `DELEGATE_BUSY`，manager 的 `runs.size` 仍为 1。
5. 闸拒绝时 `delegateCall` **不执行**（mock managerApi 的调用计数为 0）；闸通过才调用一次。
6. 主会话 `stop()` 后 `delegateStop(runId,"immediate")` 被调用一次；`activeDelegateRunId` 清空；等待中的闸 pending 被 reject（无幽灵委派）。
7. 子 run 超时 → 回灌 `TIMEOUT` 失败，主模型不得宣称完成（终检 `workFinalCheck` 仍生效）。
8. 真机 DOM：委派卡片状态/失败文案/停止按钮、自动化面板通知开关、对话创建后的 action 气泡均可回读。

### 5.3 不回退清单

- `eval:chat` 100/100，13 个分组分布不变（**不新增 delegate / automation 组**）。
- `manager:check` / `cli:check` 既有断言全绿；`manager/wire` 抽函数后 6 个 IPC 行为逐字不变。
- `main.mjs` 实测 ≤ 6064，上限 6157 不变，`S_LINE_WIRING_BUDGET` 下调到 93。
- P0 产物隔离、P1 技能/专家/项目上下文的断言不回退。

---

## 6. 明确不做

- 不给子任务新增浏览器执行入口、shell 执行入口、webhook 或远程节点。
- 不做委派并发开关（默认串行 1 个），不做跨窗口/跨设备的委派状态同步。
- 不做企微 / 云端 / 系统外的通知推送，不做开机自启。
- 不让模型创建任意命令的定时任务（只引用已注册技能命令），不把 `SKILL.md` 变成可执行脚本。
- 不改 roundtable 的 127.0.0.1 约束与“用户显式开启”策略；委派只投任务，不自动 `roundtable.start()`。
- 不重做 P0 产物区、P1 上下文包；只复用它们暴露的 id 与事件。

---

## 7. 需要拍板（每项附默认口径）

1. **委派对象先接哪个？** 默认先接 `manager` 项目群编排（差距规划也建议先 manager）；roundtable 本轮只做“投任务、不自动启动”的只读桥，或在 P2-A 验收后再补。
2. **闸点放在哪里？** 默认“委派启动进闸一次”，不是每个子步进闸——子任务由 manager 的验收/人工否决负责，避免双重确认打断流程。
3. **委派工具形态？** 默认单一 `delegate` + `action`（start/status/stop），不铺三个工具，控制工具表膨胀。
4. **本地通知默认开关？** 默认关闭，用户显式打开；三类事件去重。
5. **定时任务工具挂载范围？** 默认只在工作模式（`browserReady`）挂；纯聊天不挂，避免误创建。
6. **报告正文是否回灌主会话？** 默认不回，只回摘要 + 产物 id，用户去产物区看全文。

---

## 8. 与 P0 / P1 的关系与完成后动作

- P0 提供 `convId` 与产物区：P2-A 的委派事件按 `convId` 隔离，产物 id 由 P0-B 校验；P2-B 的通知复用产物登记结果。
- P1 提供技能/专家/项目上下文：P2-B 的定时任务只能引用 P1 未触碰的**代码绑定表内技能**（`SKILL_BINDINGS`），本地提示词技能依然不可执行；P2-A 的 goal 注入继承当前 persona / project 规则，但 **system 拼接点不变**，不新增上下文层。
- 完成后：本地提交（不推送、不打包、不安装），更新本文件末尾为“已完成 + 验收结果”，并附 `release/p2-ui-evidence/`。
- 下一阶段 P3（Excel/PPT、任务包导入导出）需另行拍板，不在本卡范围。

---

## 9. 完成记录（2026-12-10）

**状态：已实施完成，本地提交，未推送 / 未打包 / 未安装。**

### 9.1 验收结果

| 门禁 | 结果 |
|---|---|
| `aichat:check` | **203/203**（+14 项 P2 断言） |
| `cli:check` | **106/106**（+6 项自动化边界断言） |
| `manager:check` | **44/44**（+6 项受控 API 断言） |
| `creed:check` | 20/20（P1 基线未回退） |
| `verify:all:fast` | **61/61** |
| `eval:chat:gate` | **100/100**，13 个分组分布不变（未加 delegate / automation 等价 Mock 组） |
| `app:check` / `ui:tokens:check` | PASS / 53/53 |
| `typecheck` / `main-line-budget` | 通过；`main.mjs` 实测 6064 行，`S_LINE_WIRING_BUDGET` 95→93，上限 6157 不变 |
| `npm test` | 954 项 vitest + 106 项 node 全过 |
| `node scripts/check-p2-ui.mjs` | **12/12** 真机 Electron DOM 回读，证据 `release/p2-ui-evidence/` |

### 9.2 落地文件

- 新增：`electron/aichat/automation-tools.mjs`、`notify.mjs`、`delegate.mjs`、`scripts/check-p2-ui.mjs`、`scripts/p2-ui-child.mjs`
- 主进程：`session.mjs`（5+1 个工具、两处闸/委派分发、stop 级联）、`wire.mjs`（automationCall / delegateCall / delegateGate / 3 个 IPC）、`manager/wire.mjs`（4 个 handler 抽函数 + 4 个受控入口）、`main.mjs`（+2 行惰性引用）、`preload.cjs`
- UI：`app.js`（通知开关、动作条跳转、委派卡片、停止与产物入口）、`app.css`
- 测试：三个既有自检脚本 + 新的真机回读脚本；本文件状态改为已完成

### 9.3 实施中对实施卡的五处修正

1. **委派状态改为按对话隔离。** 实施卡写 `activeDelegateRunId` 在 factory 外；实际把它与 `delegateCall` / `delegateGate` / `onStop` 一起放进 `convSetFor` 的 factory 内，因为 `convId` 与 `onEvent` 只在该作用域可用，按对话隔离也更安全。
2. **manager 惰性引用走回调。** `main.mjs` 注入 `delegateApi: () => managerApi`（+2 行），wire 每次调用时取最新值；不再在 wire 内另持 `managerApi` 变量，行数预算按 95→93 下调。
3. **done 通知的产物条件放宽。** 实施卡写「done 且产物登记成功」；实际为 `artifactOk === false` 才抑制，未带产物的只读任务在开关打开时仍告知跑完，避免多数只读定时任务永远静默。
4. **UI 停止按钮补了 IPC。** 新增 `aichat:delegate-stop` + `aiDelegateStop`；`delegateCall` 的 start 分支在遇到 `DELEGATE_BUSY` 时先查终态，已终态就清空占位，避免 UI 直接停止后残留 BUSY。
5. **roundtable 本轮未动。** 按待拍板项 1 的默认口径只接 manager 项目群编排；roundtable 只读桥留到 P2-A 真机验收之后再评估，不影响本阶段交付。

### 9.4 明确未做

未给子任务新增浏览器 / shell / webhook / 远程节点入口；未开放委派并发；未接企微 / 云端推送与开机自启；未把 `SKILL.md` 变成可执行脚本；未改 roundtable 的 127.0.0.1 约束；未重做 P0 产物区与 P1 上下文包。
