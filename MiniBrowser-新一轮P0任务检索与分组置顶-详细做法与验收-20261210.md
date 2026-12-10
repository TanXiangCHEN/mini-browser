# MiniBrowser · 新一轮 P0 方向：任务检索与分组置顶

日期：2026-12-10
基线：仓库 `main` = `1e12d84`，安装版 0.1.154（buildSeq 154）；上一轮 WorkBuddy 对标 P0–P3 已全部交付，`aichat:check` 211/211、`eval:chat:gate` 100/100、`verify:all:fast` 在场项全绿
本轮性质：**只读核对 + P0 方向规划**，未改产品代码、未提交、未打包、未安装、未推送

> 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**。
> 对标对象：WorkBuddy 官方[任务管理](https://www.workbuddy.cn/docs/workbuddy/Task-Management)公开文档，不使用内部信息。

---

## 0. 为什么下一轮 P0 是这两项（不是重做上一轮）

上一轮已把「单会话把活干完」的外壳补齐：任务状态机、统一结果区、@引用、按轮次回退、技能/专家/斜杠/项目上下文、委派/自动化、任务包与零依赖 Office 交付，均已随 0.1.154 交付。这些**不重做**。

对照 WorkBuddy 任务管理页逐条核对本机代码，发现两个高频、纯本地、且当前确实缺失的能力：

| WorkBuddy 能力（公开文档） | MiniBrowser 现状 | 缺口性质 | 判断 |
|---|---|---|---|
| **全局搜索**：检索任务、分组、产物、资料库内容，命中高亮、跳转定位 | 无。`conv-store.list({q})` 只按标题过滤；无跨任务正文/产物检索；无搜索 UI | 真缺失，且是「找回历史工作」的唯一入口 | **P0-A** |
| **置顶 / 最近 / 分组三段列表**：置顶拖动排序、分组关联本地文件夹、任务移入移出、状态标记逐层聚合 | 仅 `taskGroup` 字符串 + 状态筛选；**无 pinned 字段、无分组实体、无置顶区、无聚合状态** | 真缺失，任务一多就找不到、理不清 | **P0-B** |
| 继续处理已有任务 | 已有：切换对话 + 状态归一 + 上下文续跑 | 已覆盖 | 不重做 |
| 批量操作 / 分享链接 / 删除确认 | 批量归档、删除未做；分享是云端能力 | 分享属结构性取舍；批量为中频 | 本轮不做，留 P1 |
| 侧边栏「已完成未读 / 待确认」标记 | 状态标签有，但未读/待确认聚合无 | 依赖 P0-B 分组实体 | 并入 P0-B |

**结论**：新一轮 P0 = **P0-A 全局搜索** + **P0-B 置顶与分组管理**。理由是这两项都建立在已交付的 `conv-store` / `artifact-bridge` / 状态机之上，属于**纯加法接线**，不碰安全闸、不新增命令执行、不引入云端，能在 `verify:all:fast` 与真机 DOM 回读里被客观验收。

**明确不做（结构性取舍，延续总规划第 5 节）**：云同步、账号体系、任务公开链接与分享、跨设备流转、批量任务包、生图/画布、向量记忆、任意命令执行。

---

## 1. 通用边界（两项都遵守）

1. **不往 `main.mjs` 加行**：逻辑放 `electron/aichat/` 新模块，wire 里只接线；`main-line-budget` 预算 93 / 上限 6157 不变。
2. **不放宽安全闸**：不新增浏览器写动作入口、不加 shell/命令执行、不改 `cliGate` id/token/scope。
3. **只读/受控读取**：搜索只走主进程私有读，结果不回绝对路径、不含产物正文、不含密钥令牌；产物访问仍按 `convId` 隔离，跨对话 `NOT_FOUND`。
4. **加法迁移**：SQLite 表加字段一律 `ALTER TABLE ... ADD COLUMN ... DEFAULT`，旧库 60 条对话无丢失；`conv-store.get()/exportSummary()` 白名单同步扩展。
5. **门禁纪律**：新增断言并入 `aichat:check`（当前 211）、`app:check`、`ui:tokens:check`；`eval:chat:gate` 保持 100/100、13 组不变，**不加等价 Mock 组**；`verify:all:fast` 继续在场项全绿。
6. **交付动作**：本轮默认只出规划；实施时按前几轮惯例——本地提交，不推送/不打包/不安装，除非另行授权。

---

## 2. P0-A · 全局搜索（任务 / 产物 / 工作区）

**落点**：新 `electron/aichat/search.mjs`（纯模块）+ `conv-store.mjs` / `artifact-bridge.mjs` 只读门面 + `wire.mjs` / `preload.cjs` + `app.js` / `app.css`

### 2.1 纯模块 `search.mjs`

职责：关键词检索与结果投影，无 Electron / 网络依赖，便于自检。

- 输入：`{ q, scope: 'all'|'conv'|'group'|'artifact'|'workspace', limit, convId? }`；`q` 去控制字符、最长 120 字，空 query 返回「最近浏览」占位（只回 convId/title/updatedAt）。
- 数据源三类，统一投影：
  1. **任务**：`conv-store.summary()` 的 id/title/status/taskGroup/tags/updatedAt + `turns` 表文本（逐条 `screenTurnText` 已筛过；检索时再做一次敏感串 fail-closed）。
  2. **产物**：`artifact-bridge.list({convId})` 的 title/kind/source/sourceLabel/status/version，**不取 content 正文**。
  3. **工作区**：`workspace.filesForProject()` / `workspace.search()` 的文本命中，只回相对路径与短摘要（沿用 `workspace_read` 受控边界，不放宽）。
- 结果形状：`{ type, convId, artifactId?, title, snippet, hitStart, hitEnd, updatedAt }`。命中词做字符级高亮区间，高亮在渲染层按区间绘制，不回传整段正文。
- 上限：单源命中 ≤ 40、总结果 ≤ 100、snippet ≤ 200 字；超时/超量返回 `truncated: true`，不静默丢结果。
- 隔离：带 `convId` 时只在该对话内检索；产物结果经 `artifact-bridge.owned()` 校验，越权返回 `NOT_FOUND`。

### 2.2 IPC 与 UI

- 主进程 `aichat:search` 单一 handler，内部 `uiHandler` 包装；`preload.cjs` 加薄方法 `aiChatSearch({q,scope,limit,convId})`，渲染层不能指定落盘路径。
- AI 面板顶部搜索按钮 + `Ctrl+K` 打开搜索层（与浏览器地址栏 `Ctrl+K` 冲突时以 AI 面板聚焦态优先，非聚焦态仍走地址栏）。
- 分类页签「全部 / 任务 / 分组 / 产物 / 工作区」；点击结果：任务→切到该 `convId` 并定位命中轮次；产物→切对话并打开产物区对应条目；工作区→跳转该文件在只读面板的位置（不自动打开外部程序）。
- 无结果显示「没有找到相关结果」；未输入时显示最近 5 条浏览记录（按 `updatedAt` 倒序）。

### 2.3 验收

- `aichat:check` 新增 ≥6 项：空 query、跨任务正文命中、产物只出元数据不出正文、敏感串整条跳过、带 convId 隔离、跨对话产物 `NOT_FOUND`。
- `app:check` / `ui:tokens:check`：搜索层 DOM、分类页签、高亮区间渲染、无结果文案。
- 真机 Electron DOM 回读 `check-p5-ui.mjs`：注入搜索事件，回读命中高亮 class、分类计数、点击结果的 `convId` 跳转（IPC 用 stub，不写成真人点击）。
- `eval:chat:gate` 100/100 不变；`verify:all:fast` 在场项全绿。

---

## 3. P0-B · 置顶与分组管理

**落点**：`conv-store.mjs`（`pinned` 字段 + 分组实体表）、`conversations.mjs`（置顶/移动/聚合状态）、`wire.mjs` / `preload.cjs`、`app.js` / `app.css`

### 3.1 数据模型（加法迁移）

- `convs` 表加 `pinned INTEGER NOT NULL DEFAULT 0`、`lastViewedAt INTEGER NOT NULL DEFAULT 0`。
- 新建 `groups` 表：`id TEXT PRIMARY KEY, name TEXT, sortOrder INTEGER, pinned INTEGER DEFAULT 0, workspaceRef TEXT DEFAULT ''`（`workspaceRef` 只存目录名/标识，**不存绝对路径**；关联文件夹能力见「明确不做」，本轮只留字段不开放多目录绑定）。
- `taskGroup` 现为字符串分组名，迁移时按同名建 `groups` 行；旧对话保留原分组名，不丢数据。
- `conv-store` 白名单 setter 增 `setPinned(id, bool)` / `setLastViewedAt(id, ts)` / `moveToGroup(id, groupId|"")`；`get()/exportSummary()/importInto()` 同步带上新字段，任务包导入后 `pinned=0`（不把置顶状态带入新对话）。

### 3.2 状态标记与聚合

- 侧栏三段：**置顶**（含置顶的会话与分组，可拖动排序）→ **最近**（未分组、按 `updatedAt` 倒序）→ **分组**（有任务的组才显示，默认展开前 5 条，可「查看更多 / 收起」）。
- 每行状态标记沿用 P0 状态机：`running/paused/waiting/done/failed/archived`；未读判定 `updatedAt > lastViewedAt && status === 'done'`，显示「已完成未读」；`waiting` 显示「待确认」。
- 分组/置顶区收起时，在标题行右侧聚合最高优先级的一个标记：`待确认 > 已完成未读 > 失败 > 进行中`；`archived` 不参与聚合。点击聚合图标展开并定位到第一个带标记的任务。
- 进入对话（切换/继续处理）时写 `lastViewedAt`，清除未读；`running` 中不允许移动分组与置顶（主进程二次拒绝，UI 置灰）。

### 3.3 分组管理动作

- 新建 / 重命名 / 移除分组（移除只解除归属，不删对话与文件）；任务移入/移出分组；置顶/取消置顶会话与分组；标记全读。
- 名称校验：非空、不含 `\ / : * ? " < > |`、≤40 字、同级不重名；非法时按钮置灰并提示。
- 不开放批量操作、不开放分组关联多文件夹（见下）。

### 3.4 验收

- `aichat:check` 新增 ≥8 项：旧库迁移 60 条无丢失、`pinned` 白名单写入、置顶排序稳定、分组移入移出、`archived` 不聚合、未读判定、`running` 拒绝移动、`lastViewedAt` 清除未读。
- `app:check` / `ui:tokens:check`：三段列表 DOM、状态聚合图标、名称校验、置顶/移动按钮。
- 真机 DOM 回读并入 `check-p5-ui.mjs`：回读置顶区顺序、分组展开/收起、聚合图标优先级、未读清除后的 class 变化。
- `verify:all:fast` 在场项全绿；`main.mjs` 行数净增 0。

---

## 4. 明确不做（本轮）

- **不开放分组关联本地文件夹**：WorkBuddy 的「一个分组最多关联 16 个文件夹 / 主要文件夹」需要把 `workspace.mjs` 从单目录改造成多目录，牵动 `workspace_read` / `doc_save` / `docgen` 落点与确认闸边界，风险远大于收益；本轮 `groups.workspaceRef` 只留字段、不开放 UI，留 P1 单独立项。
- 不做批量勾选/批量归档/批量删除（中频，P1）。
- 不做任务分享链接、公开链接、云端流转（结构性取舍）。
- 不做「已完成未读」跨设备同步（local-first）。
- 不把搜索结果接进模型上下文（搜索只服务用户找回，不自动喂给 AI，避免绕过受控读取）。
- 不改 `eval:chat` 用例与基线，不加等价 Mock 组。
- 本轮不推送、不打包、不安装（除非另行授权）。

---

## 5. 建议执行顺序（实施时）

1. **P0-A1** `search.mjs` 纯模块 + `aichat:check` 自检（无 UI），先跑通检索投影与隔离边界。
2. **P0-A2** IPC / preload / 搜索层 UI + `app:check` / `ui:tokens:check` / 真机回读。
3. **P0-B1** SQLite 加法迁移 + `conv-store` / `conversations` 状态与置顶/分组动作 + 自检。
4. **P0-B2** 三段侧栏 / 聚合图标 / 分组管理 UI + 真机回读。
5. 全门禁（`aichat:check` / `cli:check` / `app:check` / `ui:tokens:check` / `typecheck` / `main-line-budget` / `eval:chat:gate` / `verify:all:fast` / `npm test`），更新本文件末尾为完成记录并本地提交。

---

## 6. 需要拍板（每项附默认口径）

1. **顺序**：默认 P0-A → P0-B（搜索先做，纯加法风险最低）；两块可独立提交。
2. **搜索快捷键**：默认 `Ctrl+K` 在 AI 面板聚焦时打开搜索层，非聚焦时仍走地址栏；不接受全局无条件劫持。
3. **搜索是否喂给模型**：默认否（只服务用户找回），避免绕过 `workspace_read` 受控读取。
4. **置顶/分组是否带入任务包**：默认否，导入新建对话 `pinned=0`、分组不随包恢复。
5. **旧 `taskGroup` 迁移**：默认按同名建 `groups` 行，保留原分组名，不改历史数据。
6. **本轮交付动作**：默认只规划；实施后本地提交，不推送/不打包/不安装。

---

---

## 7. P0-A 完成记录（2026-12-10）

**状态：P0-A 全局搜索已实施完成，本地提交；P0-B 尚未实施。未推送 / 未打包 / 未安装。**

### 7.1 验收结果

| 门禁 | 结果 |
|---|---|
| `aichat:check` | **219/219**（211 → +8 项 P0-A） |
| `cli:check` | 106/106（未回退） |
| `app:check` / `ui:tokens:check` | PASS / **53/53**（搜索层字号全部收敛到 `--fs-*`，0 处硬编码） |
| `typecheck` / `main-line-budget` | 0 error / 通过，`main.mjs` 行数净增 0 |
| `eval:chat:gate` | **100/100**，13 组不变（未加等价 Mock 组） |
| `verify:all:fast` | **61/61**，ALL_GREEN |
| `npm test` | 954 vitest + 109 node 全过 |
| `node scripts/check-p5-ui.mjs` | **11/11** 真机 Electron DOM 回读，证据 `release/p5-ui-evidence/` |

### 7.2 落地文件

- 新增：`electron/aichat/search.mjs`（纯模块）、`scripts/check-p5-ui.mjs`、`scripts/p5-ui-child.mjs`
- 主进程：`wire.mjs`（`aichat:search` handler + `searchFor(windowId)` 动态数据源注入，按窗口隔离）、`preload.cjs`（`aiChatSearch` 薄方法）
- UI：`app.js`（搜索层 HTML、`bindAiSearch`、高亮绘制、键盘导航、结果跳转）、`app.css`（搜索层样式，复用既有变量）
- 自检：`scripts/check-aichat.mjs` +8 项

### 7.3 实施中的四点修正

1. **sort 运算符优先级**：`(a||0) - (b||0)` 必须整体加括号，否则 `|| 0 - b` 会让排序失效，最近任务顺序错乱。
2. **`item()` 的字段覆盖顺序**：`...extra` 在 `type` 之后展开，workspace 结果用 `fileType` 而非 `type`，避免把结果类型覆盖成 `file`。
3. **truncated 判定**：单源上限 40 与总量上限 100 独立；加 `capped` 计数记录「达上限但仍有命中」，避免 `produced == items.length` 时漏标 truncated。
4. **真机跳转判据**：搜索首条命中就是当前对话，`switchAiConversation` 按既有逻辑跳过 IPC；判据改为「键盘选中态 + Enter 后搜索层关闭」，不伪造 IPC 调用。

### 7.4 明确未做（P0-A）

未做任务包内搜索、未做历史浏览记录持久化（最近 5 条按 updatedAt 现算）、未把搜索结果喂给模型、未做跨工作区搜索、未开 `Ctrl+K` 全局无条件劫持（仅 AI 面板可见时接管）。P0-B 置顶与分组管理未实施。

---

*P0-A 为只读核对 → 规划 → 实施的完整闭环；未推送、未打包、未安装。*

---

## 8. P0-B 完成记录（2026-12-10）

**状态：P0-B 置顶与分组管理已实施完成，本地提交；P0-A + P0-B 为本轮完整交付。未推送 / 未打包 / 未安装。**

### 8.1 验收结果

| 门禁 | 结果 |
|---|---|
| `aichat:check` | **227/227**（219 → +8 项 P0-B） |
| `cli:check` | 106/106（未回退） |
| `app:check` / `ui:tokens:check` | PASS / **53/53**（三段样式字号全部收敛，0 处硬编码） |
| `typecheck` / `main-line-budget` / `build:check` / `security:check` | 0 error / 净增 0 行 / PASS / 14 PASS+3 WARN |
| `eval:chat:gate` | **100/100**，13 组不变（未加等价 Mock 组） |
| `verify:all:fast` | **61/61**，ALL_GREEN |
| `npm test` | 954 vitest + 109 node 全过 |
| `node scripts/check-p5-ui.mjs` | **22/22**（P0-A 11 项 + P0-B 11 项）真机 Electron DOM 回读，证据 `release/p5-ui-evidence/` |

### 8.2 落地文件

- 新增：`electron/aichat/group-view.mjs`（纯计算：组名校验 / 未读判定 / 状态标记 / 聚合 / 三段投影）
- 数据层：`conv-store.mjs`（加法列 `pinned`/`lastViewedAt`、`groups` 表、旧 `taskGroup` 同名建组、白名单 setter + 分组 CRUD、投影扩字段）、`conversations.mjs`（brief 带新字段、patch 支持 `pinned`/`groupId`/`markRead`、running 拒绝、`switchTo` 写 `lastViewedAt`）
- 主进程：`wire.mjs`（`aichat:group-list/create/action` + `aichat:conv-pin/group/read` 六个 handler，分组走设备级单例、单对话走 patch 内 running 闸）、`preload.cjs`（六个薄方法）
- UI：`app.js`（`renderAiTaskSections` 三段渲染 + 聚合图标 + 分组 CRUD/置顶/移组/全读事件 + 组名校验、`renderAiHistoryList` 无筛选走三段有筛选走平铺）、`app.css`（三段样式，复用语义 token）
- 自检：`scripts/check-aichat.mjs` +8 项、`scripts/check-p5-ui.mjs` 与 `scripts/p5-ui-child.mjs` +11 项真机判据

### 8.3 实施中的四点修正

1. **`setTaskGroup` 需同步建组**：旧接口运行时写入的分组名不会进 `groups` 表，导致 `moveToGroup` 报 `GROUP_NOT_FOUND`；改为写 taskGroup 时幂等 `INSERT OR IGNORE groups`。
2. **聚合优先级口径**：`isUnread` 仅 `status==='done'` 且 `updatedAt>lastViewedAt`；`failed` 状态不算未读。真机「全读」判据据此选置顶段未读任务，而非失败任务。
3. **三段/平铺共存**：有状态筛选或关键词时保留原平铺列表，无筛选才走三段视图，避免筛选语义冲突。
4. **孤儿分组归最近**：`taskGroup` 指向已删组的对话归入「最近」段，不丢失、不隐藏。

### 8.4 明确未做（P0-B）

未开放分组关联多文件夹（`groups.workspaceRef` 只留字段）、未做置顶拖动排序（用按钮置顶 + updatedAt 稳定排序）、未做批量勾选/归档/删除、未做跨设备未读同步、置顶状态不带入任务包（导入 `pinned=0`）。

---

*P0-A + P0-B 均为只读核对 → 规划 → 实施的完整闭环。*

---

## 9. 打包收口记录（2026-12-10）

**状态：P0-A + P0-B 已随 0.1.155 打包、安装验证并推送远端，本轮完整闭环。**

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.155-20261210131440-nsis.exe`（224/224 包清单，sha256 `ee411d3e…a17e6`） |
| 打包前门禁 | `verify:all:fast` 61/61、`aichat:check` 227/227、`check-p5-ui` 22/22、npm test 954+109 全过 |
| 安装态 | `installed:check` / `installed:desktop` / `installed:mcp` PASS，`update:check` 9/9（buildSeq=155） |
| 提交 | `688207b`(P0-A) · `ab45b3a`(P0-B) · `f9e61af`(打包批) · `480d602`(报告回填)，均已 push |

详见 `MiniBrowser-0.1.155-新一轮P0搜索与分组置顶打包验证报告-20261210.md`。
