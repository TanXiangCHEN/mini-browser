# MiniBrowser · AI 工作模式对标 WorkBuddy 差距与完善规划

日期：2026-12-10
基线：仓库 `main` 已推送至 `5b24d01`，安装版 0.1.153（buildSeq 153），`verify:all:fast` 61/61、`aichat:check` 154/154、`cli:check` 96/96、`eval:chat` 100/100。
本轮性质：**只读核对 + 规划**，未改产品代码、未提交、未打包、未安装。

> 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**。
> 对标对象：WorkBuddy 官方公开文档（腾讯出品全场景 AI 工作台），不使用内部未公开信息。

---

## 0. 结论先行

MiniBrowser 的 AI 工作模式已经在“**单会话内安全地把活干完**”这条线上做得很深：浏览器语义动作、风险闸终态回灌、计划进度、暂停续跑、档位冷却、记忆工具、联网工具、补丁编辑、CLI/MCP、自动化 cron、usage 面板、100 例零模型评测，这些都已有代码与门禁证据。

与 WorkBuddy 的真实差距不在“工具够不够”，而在**产品外壳与能力复用**：

| 差距类别 | 典型项 | 判断 |
|---|---|---|
| **A. 任务与结果** | 没有任务状态/分组/搜索；AI 回答与产物没有统一的“结果区”，变更不可逐条验收 | 最高优先，直接决定“像工作台还是像聊天框” |
| **B. 能力生态** | 技能只能只读发现、不能本地创作/启用执行；没有专家人设、项目级规则包、斜杠命令 | 高优先，决定复用与长期使用成本 |
| **C. 编排与自动化** | 圆桌/项目群已存在但未接入 AI 工作模式；定时任务只能调已注册命令，不能从对话创建 | 中高优先，决定能否处理复杂任务 |
| **D. 交付形态** | 文档导出/转换有，但没有产物预览/变更视图/任务流转；多模态生成是空白 | 中低优先，视产品叙事决定 |
| **结构性取舍** | 云端项目、连接器中转、多端同步、专家市场、远程节点 | 不建议正面追，与 local-first 定位冲突 |

**建议顺序**：`P0 任务化 + 结果区` → `P1 本地技能/项目上下文` → `P2 委派 + 对话化自动化` → `P3 交付形态增强`。若只做一半，做 P0，因为它把“能力”变成“可验收的工作”。

---

## 1. WorkBuddy 能力基线（公开文档口径）

| 维度 | WorkBuddy 公开能力 | 文档来源 |
|---|---|---|
| 任务入口 | 场景胶囊/提示词模板、语音输入、`@` 引用文件/文档/规则、粘贴截图、拖拽上传、工作目录分组（一个分组最多关联 16 个本地文件夹） | [创建任务](https://www.workbuddy.cn/docs/workbuddy/Create-Task) |
| 任务管理 | 置顶/最近/分组、状态（进行中/已完成/失败/待处理/规划中/已归档）、按状态与日期筛选、跨任务/产物/资料库全局搜索、继续处理已有任务、分享/归档/删除 | [任务管理](https://www.workbuddy.cn/docs/workbuddy/Task-Management) |
| 结果区 | 产物/网页/文件夹/变更四类页签；预览、打开文件夹、另存为、上传到云端、分享；图片画布；代码/配置任务的变更逐项确认 | [结果查看](https://www.workbuddy.cn/docs/workbuddy/Results) |
| 扩展体系 | 技能市场（查找/安装/上传/创建/启停/卸载）、插件（技能 + MCP + 斜杠命令 + Hooks + Agents）、专家/专家团、连接器、MCP | [技能](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)、[插件](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Plug-In)、[专家](https://www.workbuddy.cn/docs/workbuddyapp/features/Expert) |
| 项目协作 | 项目指令、项目资料库 RAG、个人记忆注入；项目专家/技能/连接器共享；任务分享与“任务流转”（产物 + 进度摘要 + 附件）；公共/个人授权 | [项目](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Project) |
| 定时任务 | 对话/模板/手动三种创建方式；名称 + 提示词 + 频率 + 工作空间 + 权限；运行记录、失败原因、下次运行时间、系统通知、企业微信推送、云端执行选项 | [定时任务](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide) |
| 多 Agent | 专家团：团长自动拆解、分配给团员并行执行、整合交付 | [专家](https://www.workbuddy.cn/docs/workbuddyapp/features/Expert) |
| 多模态 | Word/Excel/PPT/Markdown/PDF、生图生视频、网页产物内置预览、图片画布 | [结果查看](https://www.workbuddy.cn/docs/workbuddy/Results) |

---

## 2. MiniBrowser 已闭环能力（不要重做）

| 能力 | 代码证据 | 与 WorkBuddy 的关系 |
|---|---|---|
| 浏览器语义动作层 | `electron/aichat/session.mjs` 11 个浏览器工具，不暴露截图/脚本/坐标 | 持平且更轻，无需 Playwright |
| 计划与进度 | `PLAN_TOOL_DEF`、`planState`、`plan-progress`、`app.js` `.ai-plan` | 与“自主规划”同源，WorkBuddy 无公开工具级 schema |
| 安全闸 | `electron/cli/gate.mjs` pending/confirm/settle/waiters；浏览器写动作命中风险词进闸；终态回灌模型 | 安全口径不弱于 WorkBuddy，属于相对优势 |
| 暂停/续跑/停止 | `session.mjs` `pause()/resume()/stop()`；abort 主动 reject pending | 比“停止后重来”更细 |
| 模型稳定性 | `client.mjs` failover 跳冷却；`model-state.mjs` 只存下标+时间戳；usage 汇总面板 | 已覆盖 WorkBuddy 的“模型下线自动切换”同类能力 |
| 记忆与联网 | `memory_search/memory_get`、`web_search/web_fetch`、`apply_patch`、`workspace_*`、`doc_save` | 工具层已齐，差的是项目级组织 |
| 自动化 | `automation/store.mjs` once/every/cron + IANA 时区 + 漏跑策略 + runs 历史 | 调度内核已达标，差的是入口与通知 |
| 多 Agent 底座 | `roundtable/engine.mjs` 多模型圆桌 + 任务状态机；`manager/orchestrator.mjs` 项目群编排 | 底座存在，但未接入 AI 工作模式 |
| 质量闭环 | `eval/chat` 100/100、fast 门禁、creed 终检、真机 DOM 回读 5/5、安装态校验 | 工程验收强于一般同类项目 |

---

## 3. 差距矩阵

| 编号 | 维度 | WorkBuddy 现状 | MiniBrowser 现状 | 影响 | 优先级 |
|---|---|---|---|---|---|
| **D1** | 任务化入口 | 场景模板、任务状态、分组、筛选、全局搜索、继续处理、关联本地文件夹 | `conv-store.mjs` 只有 id/title/workEnabled/turnCount/updatedAt；AI 面板是单会话聊天流；`workspace.mjs` 只支持单个工作目录 | 长任务与多项目用户找不到“工作对象”；产物与上下文散落 | **P0** |
| **D2** | 结果区与变更 | 产物/网页/文件/变更四页签，预览、分享、上传、逐项验收 | `doc_save`/`doc-export` 能导出；`workbench` 有独立 artifact 库，但 `electron/aichat/*` 未调用 `wbArtifact*`；`apply_patch` 无 diff 验收视图 | AI 工作模式“做完”后用户没有统一验收面 | **P0** |
| **D3** | 技能/专家/插件 | 技能市场、上传/创建/启停、插件打包、专家人设、斜杠命令 | `bundled.mjs` 5 包常量；`skills.mjs` 明确 `SKILL.md` 只读 name/description，不解析 allowed-tools；`cli:local-skills-list` 只读发现；无专家/斜杠命令 | 能力无法按项目复用，用户无法沉淀自己的工作流 | **P1** |
| **D4** | 多 Agent 委派 | 专家团团长拆解、并行、整合 | `roundtable`/`manager` 已存在，但 `electron/aichat/*` 无 `delegate` 接线；两者是独立抽屉 | 复杂任务仍靠单模型串行，已有编排算力闲置 | **P2** |
| **D5** | 项目级上下文 | 项目指令 + 资料库 RAG + 个人记忆 + `.codebuddy/{rules,agents,skills,commands,CODEBUDDY.md}` | creed 规则是 userData 全局；workspace 只有 search/list/read；无工作区级 manifest/资产索引 | 换项目要重新交代背景，规则不能随项目走 | **P1** |
| **D6** | 定时任务入口 | 对话创建、提示词 + 频率 + 权限 + 通知 + 运行记录 | cron 内核完备，但只能引用已注册技能命令；不从对话创建；无系统通知/失败原因 UI；仅应用运行时触发 | 强内核弱入口，用户感知像“高级开关”而非自动化 | **P2** |
| **D7** | 多模态交付 | Word/Excel/PPT/PDF、生图生视频、画布、分享到微信/企微/文档库 | 文档导出 + LibreOffice 转换（依赖本机）；语音转写 worker；无图表/PPT/Excel 生成、图片画布、分享链路 | 交付物形态单一，难覆盖办公场景 | **P3** |
| **D8** | 并行与协作 | 多任务并行、任务分享/流转、团队协作、云电脑 | 60 条本地对话历史，无状态分组/批量/导入导出；无协作 | 单用户本地场景够用，团队协作是结构性差距 | **P3 / 取舍** |

**不属于差距（刻意不做）**：云同步与账号体系、多渠道网关、远程节点、公共技能市场、向量记忆、任意 shell 执行、webhook/企微推送。这些需要服务端、信任模型或另一套安全设计，追平等于换产品。

---

## 4. 分阶段完善规划

> 沿用既有边界：**不往 `main.mjs` 加行**（走域模块接线）、不放宽确认闸、不新增任意命令执行入口、每次改动都进 `verify:all:fast`。

### P0-A · 任务化外壳（对应 D1，约 1–1.5 天）

**落点**：`electron/aichat/conv-store.mjs`、`conversations.mjs`、`wire.mjs`、`preload.cjs`、`app.js`、`app.css`、`eval/chat/buildCases.mjs`

1. `convs` 表增加 `status`、`group`、`tags`、`workspaceRef` 字段（旧库迁移给默认值，不丢历史）。状态取 `planning/running/paused/waiting/done/failed/archived`，由工作事件驱动。
2. 侧边栏 AI 对话列表支持按状态筛选、标题搜索、分组移动；复用现有对话切换，不新建任务系统。
3. 增加 3–4 个提示词模板（调研 / 文档 / 代码 / 数据整理），模板只预填输入与计划首轮，不自动开工作模式。
4. `@` 引用扩展：当前页 + 工作区文件 + 本地文件多选；引用只带路径与短摘要，正文仍走 `workspace_read`/`local-read` 受控读取。

**验收**：迁移 60 条旧对话无丢失；3 个任务并行切换上下文不串；`eval:chat` 新增 `task-state` 组 8 例；`aichat:check`、`app:check`、`verify:all:fast` 全绿；真机 DOM 回读状态标签。

---

### P0-B · 统一结果区与变更视图（对应 D2，约 1–1.5 天）

**落点**：`electron/aichat/wire.mjs`、`app.js`、`app.css`、复用 `electron/workbench/main-wire.mjs` 的产物库

1. 定义 AI 工作模式产物事件：`{convId, artifactId, type, title, path, mime, preview, source}`。在 `doc_save`、`apply_patch`、`web_fetch` 终稿、最终回答导出时 emit。
2. 主进程把事件写入现有 workbench artifact 库（`workbench:artifact-add` 或新增 `aichat:artifact-*` 只读门面），**渲染层不能指定落盘路径**。
3. AI 面板右侧增加“产物/变更”页签：产物可预览、打开文件夹、另存为；`apply_patch` 显示 diff，人工“接受/拒绝”，拒绝时文件回退到 quarantine 原状。
4. 复用现有确认闸严格 id/token；不新增弹窗体系。

**验收**：聊天里生成文档 → 产物出现在结果区 → 打开/另存为可用；补丁被拒绝后目标文件未改；真机回读产物列表与 diff 视图；`aichat:check` 新增接线断言。

---

### P1-A · 本地技能与专家（对应 D3，约 1.5–2 天）

**落点**：`electron/cli/skills.mjs`、`bundled.mjs`、`aichat/wire.mjs`、`preload.cjs`、`app.js`

1. 新增 `userData/skills/local/*/SKILL.md` 发现：只读 `name/description/allowed-tools` 做提示词清单；**可执行声明仍需代码绑定表命中**，SKILL.md 里写 `Bash(...)` / `shell:run` 一律不进执行面。
2. 增加“专家”轻量形态：本地 Markdown 角色文件（人设 + 工作流 + 输出约束），选择后叠加到 `system`，不改工具表；一次会话只挂一个专家。
3. 增加斜杠命令：`/日报`、`/调研`、`/周报` 等映射到提示词模板；命令表放代码常量，不接受用户注入脚本。
4. 技能/专家支持启用/关闭开关；状态写本地配置，不修改原文件。

**验收**：恶意 `allowed-tools: shell:run` 被拒；`realpath` 越界路径被拒；关闭技能后新会话不可调用；专家切换后 system hash 可追踪；`cli:check`、`aichat:check` 全绿。

---

### P1-B · 项目级上下文包（对应 D5，约 1–1.5 天）

**落点**：`electron/aichat/workspace.mjs`、`creed/*`、`session.mjs`、`app.js`

1. 工作区新增 `.omnibox/` manifest（兼容读取 `.codebuddy/` 的 rules/skills/commands/CODEBUDDY.md）：`rules.md`、`skills/`、`commands/`、`memory.md`。
2. 注入优先级：**项目级 > 全局 creed > 用户级**；同名规则按项目级覆盖，切换工作区立即重载。
3. 资产索引只收 `.md/.txt/.csv/.html` 等文本，关键词召回（不引 embedding）；索引只存路径 + 短摘要，敏感文件 fail-closed。
4. `workspace_read` 仍受现有字节上限与白名单约束，不因为“项目资产”放宽。

**验收**：项目规则覆盖全局规则；切换工作区后旧规则不再注入；含令牌文件不入索引；`main-line-budget` 通过；`creed:check` 全绿。

---

### P2-A · 工作模式内委派（对应 D4，约 1.5–2 天）

**落点**：`electron/aichat/session.mjs`、`wire.mjs`、`roundtable/*`、`manager/*`、`eval/chat/*`

1. 新增只读 `delegate` 工具：`{ goal, role, maxRounds }`，主进程注入适配器，把子目标投给 `manager` 或 `roundtable` 的既有 run，不新开执行入口。
2. 子任务写动作仍走同一确认闸；主会话只收到结构化结果（摘要 + 状态 + 产物 id），不直接拿子模型 tool_call。
3. 默认串行 1 个子任务；并发开关默认关闭，避免与现有额度/确认闸冲突。
4. `stop/abort` 级联到子任务；子任务超时回灌明确失败，不让主模型假装成功。

**验收**：`eval:chat` 新增 `delegate` 组 8 例（成功/拒绝/超时/abort）；子任务写操作进闸且只确认一次；`roundtable`/`manager` 原门禁不回归。

---

### P2-B · 对话化自动化（对应 D6，约 1 天）

**落点**：`electron/aichat/wire.mjs`、`automation/store.mjs`、`app.js`、`preload.cjs`

1. 工作模式增加 `automation_list/create/pause/run/history` 四个工具；创建仍只能引用**已注册技能命令**，提示词模板固定，拒绝任意命令字符串。
2. 运行记录 UI 显示状态、失败原因、下次触发时间、待确认入口；复用 `origin='automation'` 独立闸队列。
3. 本地系统通知（产物生成/失败/待确认）作为可选开关；不做企微/云端推送。

**验收**：对话创建 `0 9 * * 1-5` + `Asia/Shanghai` 任务成功；未确认的 mutating 任务不执行；关机漏跑按 `missedPolicy` 处理；`cli:check` 自动化用例全绿。

---

### P3-A · 交付形态增强（对应 D7，约 2 天，可选）

**落点**：`electron/aichat/docgen-wire.mjs`、新 `electron/aichat/office-wire.mjs`、`app.js`

1. 在现有 docgen 上补 Excel/PPT 模板生成（只读数据源来自工作区文件或对话表格），走用户选路径保存。
2. 图片/预览画布只做本地产物查看与下载，不接生图服务；视频保持空白。
3. 产物分享只做“复制路径 / 打开文件夹 / 另存为”，不接微信/企微/云盘。

**验收**：生成的 xlsx/pptx 可打开；产物区预览正常；不外发任何内容；`app:check` 全绿。

---

### P3-B · 任务包导入导出（对应 D8，约 0.5 天，可选）

**落点**：`electron/aichat/conversations.mjs`、`app.js`

导出任务包 = 可见对话 + 产物清单 + 项目 manifest 引用（不含正文缓存、不含密钥）；导入后按新 convId 恢复，可继续追问。**不做**多人协作、云端同步与 public 链接。

---

## 5. 明确不做（避免范围漂移）

- 公共技能市场、专家市场、插件审核后台。
- 云同步、账号体系、团队协作/任务流转的云端部分。
- 连接器 OAuth、第三方服务代理、Webhook、企微/微信推送。
- 远程节点、多渠道网关、移动端功能对等。
- 向量记忆/embedding；继续用关键词召回 + 打分。
- 任意 shell 执行、动态正则风险词、SKILL.md 自带脚本执行。
- 把 creed 终检升级为语义层“答案是否正确”判断。

---

## 6. 通用验收口径

任一阶段完成后必须同时满足：

1. 源码门禁：`verify:all:fast`、`aichat:check`、`cli:check`、`eval:chat:gate` 全绿；`npm run typecheck` 0 error；`node scripts/main-line-budget.mjs` 通过。
2. 行为评测：新增组不挤掉旧用例，重建基线后重复率、触顶率、token 漂移在阈值内。
3. 真机与安装版：`node scripts/check-p4-ui.mjs` 或等效 DOM 回读；若随包交付，再跑 `installed:check/desktop/mcp` 与 `update:check`。
4. 安全边界：确认闸 id/token/scope、敏感串 fail-closed、`shell:run` 不开、审计脱敏，逐项核对。
5. 口径诚实：未做真人点击/模型真实时序的项必须在报告里标注，不把 DOM 回读写成“真人体验验证”。

---

## 7. 需要你拍板

1. 是否按 `P0 → P1 → P2 → P3` 顺序全做，还是只做 P0（任务化 + 结果区）？
2. P1-A 是否授权“本地技能可执行声明仍需代码绑定表”这一安全折中？若希望 SKILL.md 自带脚本可执行，需要重新设计沙箱与信任模型。
3. P2-A 委派对象是接 `manager` 项目群编排、`roundtable` 圆桌，还是两者都接？建议先接 manager。
4. P1-B 的 manifest 用 `.omnibox/` 原生，还是兼容 `.codebuddy/` 目录？建议兼容读取、原生写入。
5. P3 的 Excel/PPT 生成与任务包导入导出是否纳入本轮？不纳入就从路线中删除，避免挂账。

---

## 8. 证据来源

**本机源码**：`electron/aichat/{session,wire,conversations,conv-store,workspace,client,model-state,docgen-wire}.mjs`、`electron/cli/{catalog,bundled,skills,gate}.mjs`、`electron/automation/{store,cron}.mjs`、`electron/roundtable/engine.mjs`、`electron/manager/orchestrator.mjs`、`electron/creed/*`、`electron/preload.cjs`、`app.js`、`app.css`、`eval/chat/*`、既有 P0–P4 规划与 0.1.153 打包报告。

**WorkBuddy 官方文档**：Overview、Create-Task、Task-Management、Results、Skills-Market、Plug-In、Project、Automation-Guide、Expert-Center（链接见第 1 节）。

*本轮只做只读核对与规划；未改产品代码、未提交、未打包、未安装、未推送。*
