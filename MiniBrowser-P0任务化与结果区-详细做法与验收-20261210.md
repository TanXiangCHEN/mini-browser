# MiniBrowser · P0 详细实施卡：任务化外壳 + 统一结果区

日期：2026-12-10
基线：`main` = `5b24d01`，安装版 0.1.153，`verify:all:fast` 61/61。
本文件是上一份《AI 工作模式对标 WorkBuddy 差距与完善规划》中 **P0-A / P0-B** 的展开版，**尚未实施**。

> 口径纪律不变：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收。
> 工程红线：确认闸语义不动；`shell:run` 不开；`main.mjs` 当前 6060 行 / 上限 6157，本轮净增 ≤ 3 行并通过 `main-line-budget`。

---

## 0. 实施后的目标形态

1. 用户在 AI 面板里看到的不再只是“聊天记录”，而是**带状态的任务**：进行中 / 已完成 / 失败 / 等待确认 / 已暂停 / 已归档，可按状态筛选、按标题搜索、按分组整理。
2. 工作模式产生的文档、补丁、检索终稿会**自动登记为产物**，在 AI 面板右侧的“产物 / 变更”页签里集中预览、验收、导出。
3. 产物与任务绑定（convId 作为 taskId），渲染层不能凭 id 读取别的任务的产物。

---

## 1. P0-A · 任务化外壳

### 1.1 数据模型：`electron/aichat/conv-store.mjs`

在 `createConversationStore()` 建表后增加**加法式迁移**（只 `ADD COLUMN`，不删列、不改旧值）：

```sql
ALTER TABLE convs ADD COLUMN status TEXT NOT NULL DEFAULT '';
ALTER TABLE convs ADD COLUMN taskGroup TEXT NOT NULL DEFAULT '';
ALTER TABLE convs ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE convs ADD COLUMN workspaceRef TEXT NOT NULL DEFAULT '';
UPDATE convs SET status = CASE WHEN turnCount > 0 THEN 'done' ELSE 'planning' END WHERE status = '';
```

落实要点：

- 迁移前用 `PRAGMA table_info(convs)` 判断列是否已存在，重复启动幂等。
- 状态白名单：`planning / running / paused / waiting / done / failed / archived`。
- 不非法升级旧库：`status=''` 只在迁移那一次回填；之后所有写入必须传白名单值，非法值 fail-closed 并保持原值。
- `workspaceRef` 只存本地路径字符串；**`list()` / `brief()` 只下发 `workspaceName: basename(workspaceRef)`**，完整路径不出主进程。

新增 store 方法：

| 方法 | 签名 | 行为 |
|---|---|---|
| `setStatus` | `(id, status)` | 白名单校验；更新后返回 `{ok:true,status}` |
| `setTaskGroup` | `(id, group)` | group ≤ 40 字，空串表示未分组 |
| `setTags` | `(id, tags[])` | 最多 6 个、每个 ≤ 20 字，JSON 存储 |
| `setWorkspaceRef` | `(id, path)` | 只接受绝对路径；渲染层不可见完整值 |
| `list` | `({status, group, q} = {})` | 无参数时行为与旧版完全一致；有参数时按三个条件过滤 |

修正一处旧口径：`list()` 当前硬编码 `archived: true`，改为 `archived: status === 'archived'`，避免筛选状态后全是归档。

### 1.2 状态机：`electron/aichat/conversations.mjs`

在 `makeSession(id, turns = [])` 的 `onEvent` 里增加状态映射，只在状态**变化时**落盘并 emit `conversations-changed`：

| 事件 | 条件 | 新状态 |
|---|---|---|
| 建对话 / `upsertConv` | 无 | `planning` |
| `user` | 任意 | `running` |
| `work` | `paused === true` | `paused` |
| `work` | `paused === false` | `running` |
| `notice` | `code === 'CONFIRM_PENDING'` | `waiting` |
| `cli-confirm` | `phase === 'pending'`（由主进程经事件通知） | `waiting` |
| 闸 `done` / `notice` | 终态 `OK / REJECTED / EXPIRED / TIMEOUT` | `running`（若本轮仍在）或 `done` |
| `done` | `endReason === 'abort'` | `done`，并置 `stopped:true` |
| `done` | 其它 | `done` |
| `error` | 任意 | `failed` |
| 新 IPC `aichat:conv-patch` | 用户主动归档 | `archived` |

关键接线修正：`makeSession` 调用 `factory({ onEvent, initialTurns })` 时**额外传 `convId: id`**。现有工厂忽略多余字段，向后兼容；这是 P0-B 能把产物归属到对话的前提。

`brief()` 每项新增字段：`status`、`stopped`、`taskGroup`、`tags`、`updatedAt`、`workspaceName`。`running` 字段保留，避免破坏现有 UI。

### 1.3 主进程事件与 IPC：`electron/aichat/wire.mjs`

1. 在 `browserActionGate` 与 `applyPatchPrepare` 投递 `cliGate.submit` 成功后，经会话注入的 `onPending()` 回调 emit：
   ```js
   { type: "notice", code: "CONFIRM_PENDING", gateId: submitted.id }
   ```
   `conversations.mjs` 收到后把该对话置 `waiting`。终态由现有闸 `done` 事件恢复，不新增确认语义。
2. `aichat:conv-list` 扩展为接受可选 `{status, group, q}`，旧调用无参数仍返回全量。
3. 新增 `aichat:conv-patch`：
   ```js
   { convId, patch: { status?, taskGroup?, tags?, archive? } }
   ```
   - 只允许白名单字段；`archive:true` 等价于 `status:'archived'`。
   - running 中的对话**不允许归档**（沿用 `switchTo/remove` 的运行中拒绝规则）。
4. 不新增删除/清空入口，复用 `aichat:conv-remove` / `aichat:clear`。

### 1.4 渲染层：`app.js` / `app.css`

1. `renderAiHistoryList()`（约 15527 行）已有标题搜索框，直接复用：
   - 搜索框旁增加状态下拉：`全部 / planning / running / paused / waiting / done / failed / archived`，中文标签另建映射表。
   - `ai-history__meta` 增加状态标签；`running` 显示“进行中”，`waiting` 显示“待确认”，`failed` 显示“失败”，`stopped` 显示“已停止”。
   - 行尾增加“归档”按钮，调 `aiChatConvPatch({convId, patch:{archive:true}})`；running 时置灰。
   - 分组用现有对话上下文菜单扩展，不新建分组管理页。
2. `renderAiConvBar()` 的顶部标签增加状态小圆点；颜色只用现有 `ui:tokens:check` 允许的变量，不硬编码主题色。
3. 模板入口复用现有 `#aiPaletteToggle`（“妙招”面板），加 4 条本地模板：调研 / 文档 / 代码 / 数据整理。点击只**填入输入框文本**，不自动开启工作模式、不自动发送。
4. `@` 引用：复用现有 `aiChatMention` 与 `refs` 传参；新增“当前工作区”条目，渲染层只传路径标签，正文仍由主进程 `workspace_read` / `local-read` 受控读取。
5. `conversations-changed` 事件处理（约 19727 行）保留 `active` 字段；新增状态时不要覆盖 `aiChatConvs.active`，否则回放会丢上下文。

### 1.5 安全边界（不可放宽）

- 状态是 UI/生命周期元数据，不是权限；不得用 `status` 决定是否执行工具。
- `workspaceRef` 完整路径不出主进程；`@` 引用不绕过 `local-files.mjs` 的 realpath 与大小上限。
- 模板是纯文本常量，不接受用户写入脚本或工具调用。
- 归档只改状态，不删对话、不删产物。

### 1.6 P0-A 验收口径

**A. 纯模块测试（`scripts/check-aichat.mjs` 新增 ≥ 12 项）**

1. 在临时 SQLite 建“旧版”convs 表（只有旧列），`createConversationStore` 打开后迁移成功；再次打开不重复加列。
2. 旧库 60 条：`turnCount>0` 回填 `done`，`turnCount=0` 回填 `planning`，标题/正文零丢失。
3. `setStatus` 非法值（如 `admin`）被拒且原值不变。
4. `list({status:'running'})` / `list({group:'论文'})` / `list({q:'报告'})` 分别只返回命中项；无参数调用返回全量。
5. `createConversationSet` 注入假 factory，依次发 `user → work(paused=true) → notice(CONFIRM_PENDING) → done`，断言 `conversations-changed` 中状态依次为 `running/paused/waiting/done`，且 `history.setStatus` 被调用。
6. `archived` 的对话仍可通过 `historyFor` 回放；`aichat:conv-patch` 拒绝 running 中归档。

**B. 静态断言（同一脚本）**

- `conv-store.mjs` 含 4 条 `ADD COLUMN` 与 `PRAGMA table_info`。
- `conversations.mjs` 的 `factory(...)` 调用含 `convId: id`。
- `wire.mjs` 注册了 `aichat:conv-patch`，且 `browserActionGate` 中含 `CONFIRM_PENDING`。
- `app.js` 含状态筛选与状态标签映射；`preload.cjs` 暴露 `aiChatConvPatch`。

**C. 真机 DOM 回读（扩展 `scripts/p4-ui-child.mjs` 或新建 `scripts/check-p0-ui.mjs`）**

- 用 stub 注入 3 条不同状态对话，回读 `.ai-history__row` 的标签文本与筛选后的行数。
- 断言：筛选 `waiting` 只剩 1 条；状态标签不是空白；归档按钮在 running 行上 disabled。
- 证据写入 `release/p0-ui-evidence/p0-ui-evidence.json`。

**D. 命令与通过线**

```
npm run aichat:check        # 新增断言全过，原 154 项不得回退
npm run app:check
npm run ui:tokens:check
node scripts/check-p0-ui.mjs
npm run verify:all:fast     # 61/61 保持
node scripts/main-line-budget.mjs
```

**修正上一版规划**：`eval:chat` 不需要新增 `task-state` 组——状态机在 `conv-store` / `conversations.mjs`，不在 `session.mjs` 的工具循环里。强塞进 eval 只会制造等价 Mock，不增加真实覆盖。

---

## 2. P0-B · 统一结果区与变更视图

### 2.1 新模块：`electron/aichat/artifact-bridge.mjs`（纯模块）

```js
export function createArtifactBridge({ artifacts, now = Date.now, log = () => {} }) { ... }
```

`artifacts` 用**惰性 getter**，解决 `registerAiChat`（main.mjs:4818）早于 `setupWorkbench`（main.mjs:5036）的初始化顺序。

`record(input)` 行为：

| 输入 | 约束 |
|---|---|
| `convId` | 非空，≤80 字，作为 `taskId` |
| `title` | ≤120 字，清洗换行/控制字符 |
| `kind` | 只允许 `report / csv / json / text / note`，非法回退 `report` |
| `content` | 文本，≤256 KiB；超出截断并在 `sourceLabel` 标注“已截断”，不报错阻塞主流程 |
| `source` | 归因字符串，如 `doc_save` / `apply_patch` / `web_fetch` |
| `sourceLabel` | ≤200 字，只当标签，绝不参与路径读写 |

内部调用现有 `artifacts.add({ taskId: convId, groupId: '', title, kind, by: 'aichat', source, sourceLabel, content })`，返回 `{ok:true, artifactId, status:'pending', version:1}`。失败返回 `{ok:false, code:'ARTIFACT_UNAVAILABLE'}` 并写日志，**绝不把异常抛回会话工具循环**。

只读门面：`list({convId})` 调 `artifacts.list({taskId: convId})`；`preview(id, convId)` / `review(id, action, convId)` 必须先确认 `id` 属于该 convId，否则返回 `NOT_FOUND`。

### 2.2 接线改动

1. `main.mjs`：新增 `let wbArtifacts = null;`；`registerAiChat` 传 `artifacts: () => wbArtifacts`；把 `setupWorkbench(...)` 结果赋给 `wbArtifacts`。净增 ≤3 行。
2. `electron/aichat/wire.mjs`：
   - `convSetFor` 的 factory 从 `{ onEvent, initialTurns }` 改为 `{ onEvent, initialTurns, convId }`。
   - 在 factory 内定义 `recordArtifact(payload) => bridge.record({convId, ...payload})`，成功后再 `onEvent({type:'artifact', artifactId, title, kind, source})`（事件经 conversations.mjs 自动补 convId）。
   - 把 `artifactRecord` 注入 `createAiChatSession` 依赖。
   - `docSave` 包装：原 `docgen.save(args)` 返回 `ok:true` 后，登记 `kind='report'`、title 取 `args.title || name`、`content` 取 `args.content`。
   - `aichat:doc-export` 同样在成功后登记（渲染层主动导出也进产物区）。
   - `applyPatch` 闸 `execute` 中 `applyPatchStore.commit(id)` 成功后，登记 `kind='text'`、title=`补丁：${r.file}`、content=`preview.removed/added` 拼成的短 diff；`turnId` 写进 sourceLabel 便于追溯。
   - `web_fetch` 终稿不自动登记（避免把任意网页正文当产物）；只有用户点“存为产物”才登记。
3. `electron/preload.cjs` 新增：`aiChatArtifactList`、`aiChatArtifactPreview`、`aiChatArtifactReview`，全部经 `ipcRenderer.invoke`。
4. `wire.mjs` 注册对应 IPC：
   - `aichat:artifact-list({convId})`
   - `aichat:artifact-preview({convId, id, limit})`
   - `aichat:artifact-review({convId, id, action, note})`，`action` 只允许 `accept / reject`

### 2.3 事件契约

```js
{ type: "artifact", convId, artifactId, title, kind, source, turnId }
```

- 事件只带 id 与元信息，不带正文；UI 收到后刷新产物页签。
- 与现有 `done` 事件的 `fileChanges` 计数并存，不互相替代。
- 非活动对话的 artifact 事件按现有分流规则只记未读、不插气泡。

### 2.4 渲染层：`app.js` / `app.css`

1. 在 composer foot（约 18979 行）新增按钮 `#aiArtifactToggle`（文案 `▤`，title“产物与变更”）和面板 `#aiArtifactPanel hidden`。
2. 把 `['aiArtifactPanel','aiArtifactToggle']` 加入 `closeAiSidePanels()` 列表，与 usage / ext / memory / auto 互斥，避免 WebContentsView 让位问题。
3. 面板两个页签：
   - **产物**：`aichat:artifact-list({convId: aiChatActiveId})`，每行显示标题 / 类型 / 状态 / 版本数；点击调 `aichat:artifact-preview` 显示截断预览；底部“另存为”走现有 `aichat:doc-pick-save` + `wbArtifactExport`。
   - **变更**：只列 `source==='apply_patch'` 的条目，显示 `removed/added` 行；提供“标记接受 / 标记拒绝”按钮（改的是产物验收状态，**不改目标文件**）；如需回退文件，仍走现有 `aichat:rollback` 的 S10b 受控文件恢复。
4. `ev.type === 'artifact'` 时：活动对话追加一条轻量卡片“已生成产物：标题”；非活动对话只增加未读计数。
5. 超 256 KiB 的产物预览显示“已截断”，并提示用“另存为”看完整内容。

### 2.5 安全边界（不可放宽）

- 产物落盘仍只用现有 `userData/workbench/rt-artifacts`；渲染层不能指定 artifact 文件路径。
- `artifact-preview/review` 必须按 convId 过滤；跨对话 id 一律 `NOT_FOUND`，不泄漏标题。
- `accept/reject` 只写产物状态，不触发任何文件写入或回滚。
- 桥接失败（artifact zone 不可用）时，docSave / patch 主流程照常成功，只是没有产物卡；诚实标注，不假装成功。

### 2.6 P0-B 验收口径

**A. 纯模块测试（`scripts/check-aichat.mjs` 新增 ≥ 10 项）**

1. 用 stub artifacts（内存实现 add/list/preview/review）验证 `record` 返回 artifactId 且 `taskId === convId`。
2. 超 256 KiB 内容被截断且不抛错；`sourceLabel` 含“已截断”。
3. 非法 `kind` 回退 `report`；标题换行/控制字符被清洗。
4. `artifacts.add` 抛错时 `record` 返回 `{ok:false,code:'ARTIFACT_UNAVAILABLE'}`，不 throw。
5. `preview(otherConvId, artifactId)` / `review(otherConvId, artifactId)` 返回 `NOT_FOUND`。
6. 静态断言：`wire.mjs` factory 参数含 `convId`；`docSave` 包装调用 `artifactRecord`；patch commit 分支调用 `artifactRecord`；`preload.cjs` 暴露 3 个 API；`app.js` 含 `aiArtifactPanel` 且 `closeAiSidePanels` 包含它。

**B. 真机 DOM 回读（扩展 `scripts/check-p0-ui.mjs`）**

- stub `aichat:conv-list` 返回 1 条活动对话；注入 `artifact` 事件；stub `aichat:artifact-list` 返回 2 条（一条 `doc_save`、一条 `apply_patch`）。
- 回读断言：
  - `#aiArtifactToggle` 存在；点击后 `#aiArtifactPanel` 不再 hidden。
  - 产物页签有 2 行；变更页签只有 1 行。
  - 变更行同时有“接受 / 拒绝 / 去回退”三个按钮。
  - 打开 usage 面板时产物面板自动关闭（互斥）。
- 证据写入 `release/p0-ui-evidence/`。

**C. 命令与通过线**

```
npm run aichat:check        # 新增 ≥10 项，原 154 项不得回退
npm run cli:check           # 96/96，闸语义未变
npm run app:check
npm run ui:tokens:check
node scripts/check-p0-ui.mjs
npm run eval:chat:gate      # 100/100 不变（桥接在会话外）
npm run verify:all:fast     # 61/61 保持
npm run typecheck
node scripts/main-line-budget.mjs   # 6060 + ≤3 ≤ 6157
```

---

## 3. 改动文件清单

| 文件 | 变更 |
|---|---|
| `electron/aichat/conv-store.mjs` | 加法式迁移 + 4 个 setter + `list()` 过滤 + 修正 `archived` |
| `electron/aichat/conversations.mjs` | factory 传 convId；状态映射；`brief()` 增字段；新 IPC 行为 |
| `electron/aichat/wire.mjs` | `CONFIRM_PENDING` 通知；`conv-patch`；artifact 桥接接线；docSave/patch 登记 |
| `electron/aichat/artifact-bridge.mjs` | **新建**，纯模块 |
| `electron/preload.cjs` | `aiChatConvPatch` + 3 个 artifact API |
| `electron/main.mjs` | `wbArtifacts` 惰性引用，净增 ≤3 行 |
| `app.js` / `app.css` | 状态筛选/标签/模板；产物按钮与面板；diff 视图 |
| `scripts/check-aichat.mjs` | 纯模块 + 静态断言（≥22 项新增） |
| `scripts/check-p0-ui.mjs` / `p0-ui-child.mjs` | **新建或扩展**，真机 DOM 回读 |
| `eval/chat/*` | **不改**，并在报告中说明原因 |

---

## 4. 风险与回滚

| 风险 | 处理 |
|---|---|
| SQLite 迁移失败 | 只做加法列；测试前复制 `conversations.db` 到临时目录；失败则恢复备份，不删列 |
| 状态卡在 `waiting` | 闸终态必发 `done`；若超时未确认，`EXPIRED` 终态把状态推回 `done`；不允许永久 waiting |
| 桥接不可用 | fail-open：docSave/patch 照常成功，只跳过产物登记，并在日志与 UI 标注 |
| 面板遮挡 WebContentsView | 新面板加入 `closeAiSidePanels`；不新建独立浮层体系 |
| convId 泄漏到错误对话 | factory 传 convId 后所有产物/状态事件都带 convId；非活动事件按现有分流只记未读 |
| 误把产物验收当文件回退 | UI 文案明确区分“标记接受/拒绝”与“去回退（S10b）”；验收脚本分别断言 |

---

## 5. 需要确认的三个细节

1. 状态中文标签用“等待确认”还是“待确认”？默认取“待确认”。
2. 模板放在“妙招”面板里，还是新增独立按钮？默认放“妙招”，减少顶部拥挤。
3. 产物正文上限取 256 KiB 还是 512 KiB（与 artifact zone 上限一致）？默认 256 KiB，留版本余量。

---

*本文件为实施卡，不是完成报告；全部改动尚未执行。*

---

## 6. 实施完成记录（2026-12-10）

本轮已按实施卡落地 P0-A / P0-B，三个待确认细节取默认值：状态文案「待确认」、模板放「妙招」面板、产物正文上限 256 KiB。

### 6.1 实际改动

- `conv-store.mjs`：4 列加法式迁移 + 状态白名单/setter + 状态/分组/标题过滤；`archived` 不再对未归档对话恒真。
- `conversations.mjs`：`convId` 透传工厂；`user/work/notice/done/error` 映射任务状态；闸终态从 `waiting` 回到 `running/done`；新增 `patch()` 归档，running 中拒绝。
- `wire.mjs` / `docgen-wire.mjs` / `preload.cjs`：新增 `aichat:conv-patch` 与 3 个产物 IPC；浏览器动作/补丁投递后发 `CONFIRM_PENDING`；`docSave`、UI 导出、补丁 commit 成功后登记产物；产物事件只带 id 与元信息。
- `artifact-bridge.mjs`（新建）：惰性取产物区，按 convId 归属，跨对话 `NOT_FOUND`，超 256 KiB 截断，任何桥接失败 fail-open。
- `main.mjs`：`wbArtifacts` 惰性引用，净增 2 行；行数预算同步下调 spare 97→95，上限仍 6157。
- `app.js` / `app.css`：历史状态筛选/标签/归档按钮、4 条任务模板、当前工作区引用、产物/变更面板与互斥、产物事件卡片。
- `scripts/check-aichat.mjs`：新增 22 项 P0 断言（154→176）；`scripts/check-p0-ui.mjs` / `p0-ui-child.mjs`（新建）：真机 DOM 回读 8/8。
- `eval/chat/*` 未改（桥接在会话工具循环外，强加评测只制造等价 Mock）。

### 6.2 验收结果

| 命令 | 结果 |
|---|---|
| `npm run aichat:check` | PASS · 176/176 |
| `npm run cli:check` | PASS · 96/96 |
| `npm run app:check` | PASS |
| `npm run ui:tokens:check` | PASS · 53/53 |
| `npm run eval:chat:gate` | PASS · 100/100 |
| `npm run verify:all:fast` | ALL_GREEN · 61/61 |
| `npm test` | 100 文件 / 954 测试 + 106 node 测试全过 |
| `npm run typecheck` | PASS |
| `node scripts/main-line-budget.mjs` | PASS（main.mjs 6062，预算 95，上限 6157） |
| `node scripts/check-p0-ui.mjs` | ALL PASS · 8/8，证据 `release/p0-ui-evidence/` |

### 6.3 边界与未覆盖

- 本轮未打包、未安装、未推送；只在本地源码与测试层完成。
- 真机 UI 回读只验证 DOM 状态与文案，不模拟真人点击链路和真实模型时序。
- 产物「接受/拒绝」只写产物验收状态，不触发文件写入或回滚；文件回退仍走 S10b 受控入口。
