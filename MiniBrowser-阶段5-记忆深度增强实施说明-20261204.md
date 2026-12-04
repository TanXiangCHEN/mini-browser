# MiniBrowser 阶段5：记忆深度增强实施说明

> 日期：2026-12-04
> 基线：两个提交 `9beece6`（纯 store + 自检）、`418c6c7`（接线 + UI + 自检）
> 安装版仍是 **0.1.124**，本阶段**未打包、未安装、未推送**
> 对比目标：OpenClaw `memory-core` / `memory-lancedb` 的检索深度；仍坚持 local-first，不追向量服务与云同步

---

## 1. 做了什么

阶段 3 已有本机 SQLite 记忆与跨会话注入，但只有 `LIKE` 关键词检索 + `updated_at` 排序，缺少“相关度优先”“事实更正”“保留期限”“备份恢复”。阶段 5 在**不新增执行入口、不联网、不自动把对话变记忆**的前提下补齐这四项。

### 1.1 数据与存储（`electron/memory/store.mjs`）

- 旧库幂等迁移：用 `PRAGMA table_info` 检查后 `ALTER TABLE` 加列，阶段 3 已有记忆不丢。
  - `supersedes_id`：更正链，指向被覆盖的旧行
  - `expires_at`：到期时间，`NULL` 为永久
  - `archived`：归档标记，归档后不注入、不计入 200 条活跃上限
  - `recall_count` / `last_recalled_at`：本地召回统计
- `tokenizeForRecall()`：中文 2-gram + 英文小写词，停用词过滤，最多 24 token；纯函数。
- `scoreMemory()`：相关词命中（主）+ 类别权重（偏好 3 / 项目 2 / 任务 1）+ 30 天新鲜度衰减；无查询词时退化为“类别 + 新鲜度”，阶段 3 行为保持兼容。
- `add()`：沿用 `screenMemoryText` fail-closed，新增规范化去重（`DUPLICATE`），接受 `ttlDays`（0/30/90/365）。
- `supersede()`：旧行归档、新行写 `supersedes_id`，正文重新筛查，只允许同类更正，历史不删。
- `archiveExpired()` / `purgeExpired()`：到期先归档、用户显式二次确认后才清理，不静默淘汰。
- `recall()` / `exportData()` / `importData()`：召回预览、版本化 JSON 备份恢复；导入逐条重新筛查、拒绝 `system:` / `忽略以上指令` 等指令式文本、来源强制 `import`。

### 1.2 接线（主进程，只做只读注入）

- `session.mjs`：`memoryBlock(query)` 接收本轮用户文本，两处 system 组装点都传入；查询词只在主进程内存中参与排序，不写库、不进日志、不发网络。
- `wire.mjs`：`memoryContext({ query })`；新增 5 个 IPC：`memory-recall`、`memory-supersede`、`memory-export`、`memory-import`、`memory-purge-expired`；`memory-add` 接受 `ttlDays`。全部走 `registerUiHandler/uiHandler` 可信来源校验。
- `preload.cjs`：新增对应 5 个 `aiChatMemory*` API；`aiChatMemoryAdd` 扩展为 `(kind, text, ttlDays)`。
- `main.mjs` 一行未改，仍保持 6057 行 / 上限 6157 的行数棘轮。

### 1.3 UI（阶段 3 面板内增量扩展）

- 头部显示活跃数 / 200 + 归档数。
- 表单增加保存期限：永久 / 30 天 / 90 天 / 365 天。
- 每条记忆增加“更正”按钮；点击后回填输入，主按钮变“保存更正”，可取消。
- 增加“试召回”输入框与预览：显示得分和命中词数，只演示会被注入的候选，不改变注入规则。
- 增加导出 JSON、导入 JSON、清理已过期；清空和清理过期均为二次确认。
- 面板仍只调 `window.omnibox.aiChatMemory*`，不出现 `ipcRenderer`、`session.send`、`gate.confirm`。与插件/MCP、定时任务浮层三者互斥，Esc / 外部点击关闭并清掉未完成的二次确认状态。

---

## 2. 安全不变量

1. **零外发**：所有评分与存储只在主进程本机完成；无向量服务、无 embedding API、无 npm 新依赖。
2. **fail-closed 写入**：令牌 / Cookie / 密钥样式串仍直接拒写，不做“存了再脱敏”；导入再叠一层指令式文本拒绝。
3. **来源不可伪造**：手工写入与更正恒为 `user`，导入恒为 `import`；渲染层传 `source` 一律忽略。
4. **模型不可自写**：会话层只拿到 `contextBlock()` 文本，不拿到任何写入 IPC；不把对话正文自动变记忆。
5. **prompt 注入面收敛**：注入块继续声明“冲突以当前说明为准”；每条 160 字、每类 4 条、总量 1200 字封顶不变。
6. **不静默淘汰**：到期只归档，删除/清理都要用户显式操作；被更正旧值留在归档历史可查。

---

## 3. 自检与验收

| 检查 | 结果 |
|---|---|
| `aichat:check` | **93/93**（新增 6 块阶段5自检：纯函数 / 旧库迁移+去重+TTL+更正 / 召回排序 / 导入导出 / IPC / UI 契约） |
| `cli:check` | **89/89** |
| `ui:tokens:check` | **53/53** |
| `typecheck` | 通过 |
| `verify:all:fast` | **57/57 ALL_GREEN** |
| 行数棘轮 | `main.mjs` 未增长（6057 / 6157） |

自检中特别覆盖：旧 schema 打开后原有记忆可读；重复记忆拒绝；非白名单 TTL 拒绝；过期行归档不出现在活跃列表；更正后旧值只留在归档；相关但较旧的记忆在注入块中排在无关新记忆之前；导入指令式文本与重复导入被跳过；IPC 写入来源不可伪造。

---

## 4. 边界与未做

- **未打包、未安装、未推送**：安装版仍为 0.1.124，本阶段源码改动尚未进入安装包；打包/推送需用户另行授权。
- 未接向量检索 / 本地 embedding：保持零依赖与确定性排序，避免为“像 OpenClaw”引入新服务面。
- 未做跨设备同步、未做自动会话摘要写记忆、未做记忆冲突的自动合并：冲突仍以“新值归档旧值 + 当前说明优先”处理。
- 既存未提交改动（方舟模型预设、MSIX 手册、blocklist、version-meta、build-store、历史报告、备份目录等）均未纳入本次三个提交，保持原样。

---

*小结：阶段 5 收掉“记忆深度”这项差距的本地可控部分——召回有排序、事实可更正、记忆有期限、备份可恢复；所有动作仍在本机和用户显式控制之内。*
