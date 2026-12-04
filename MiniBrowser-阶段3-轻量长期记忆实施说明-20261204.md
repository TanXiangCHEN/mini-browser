# MiniBrowser 阶段3 · 轻量长期记忆（local-first）实施说明

> 日期：2026-12-04
> 基线：`afbca08`（阶段2 已落）→ 本阶段提交
> 规划出处：`MiniBrowser-对比OpenClaw差距与完善规划-20261204.md` 阶段3
> 口径纪律：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收；本阶段只落源码 + 自检，**未打包、未安装、未推送**

---

## 0. 结论先行

补上规划里第三条真差距——**跨会话记忆沉淀**。做法是 local-first 的轻量 SQLite 记忆库，三类记忆（偏好 / 项目事实 / 任务摘要）在组装 system prompt 时只读注入，用户可在本机审阅 / 检索 / 删除，**零外发**。

设计上延续 P3 / 阶段1 / 阶段2 的纪律：**不新开执行入口、不放宽安全边界、不往 `main.mjs` 加行**。记忆模块完全独立成文件，注入走依赖注入，写入走既有的可信来源 IPC 闸。

---

## 1. 落点与链路

### 1.1 新增 / 改动文件

| 文件 | 性质 | 职责 |
|---|---|---|
| `electron/memory/store.mjs` | **新增** | 记忆库核心：三类存储、fail-closed 脱敏、本地检索、注入文本块封顶。复用 `roundtable/sqlite.mjs` 的 `openDatabase`（`node:sqlite` 优先 / `better-sqlite3` 兜底），零 npm 运行依赖 |
| `electron/aichat/session.mjs` | 改 | 组装 system prompt 处注入记忆块（两处：主循环 + 工具轮次收尾），经 `deps.memoryContext` 依赖注入，不直接碰 SQLite |
| `electron/aichat/wire.mjs` | 改 | 创建设备级记忆库单例（失败降级为空）、注入 session、注册 6 个记忆 IPC、返回对象暴露 `memory` |
| `electron/preload.cjs` | 改 | 暴露 `aiChatMemory*` 渲染层 API（list/search/add/remove/clear/stats） |
| `scripts/check-aichat.mjs` | 改 | +5 块阶段3自检 |

`main.mjs` **一行未改**，仍是 6057 行（上限 6157），行数棘轮契约保住。

### 1.2 注入链路

```
createAiChatSession({ memoryContext: () => memory.contextBlock() })
  → send() 组装 system = CHAT_SYSTEM + 工作后缀 + memoryBlock()
  → memoryBlock() 调 contextBlock()（只读本机库，失败降级空串）
  → 每轮请求都取一次 → 新会话可见旧会话写入的记忆
```

### 1.3 写入 / 审阅链路（全部走可信来源校验）

```
渲染层 aiChatMemoryAdd(kind, text)
  → ipcRenderer.invoke('aichat:memory-add')
  → wire uiHandler（assertTrustedSender）→ memory.add({ kind, text, source: 'user' })
  → screenMemoryText fail-closed 筛查 → SQLite 落盘（时间戳 + 来源）
```

写入来源**恒为 `user`**：渲染层即便传入 `source: 'import' / 'ui'` 也不采信，不能伪造系统来源。

---

## 2. 四类安全边界（均有自检覆盖）

1. **零外发**：记忆只写本机 SQLite（`userData/memory/memories.db`）；会话只读文本注入，不触发任何网络。模块无 Electron / 网络依赖，纯 Node 可自检。
2. **fail-closed 脱敏**：令牌（`sk-*` / `Bearer` / `api_key=...`）、Cookie（`document.cookie` / `Set-Cookie`）、长 hex / base64、大段正文（>500 字或 >8 行）**一律拒写**，不做「存了再脱敏」——拒绝比留残缺密文更安全、可审计。正常项目事实（如「主进程上限 6157」）放行。
3. **来源 + 时间戳 + 总量封顶**：每条写入带 `source` 与 `createdAt/updatedAt`；单库上限 200 条；注入块每类最多 4 条、每条截断 160 字、总量封顶 1200 字，防止记忆撑大 system prompt。
4. **降级不阻塞 + 幂等删除**：记忆库创建失败（无 SQLite 后端）或 `contextBlock()` 抛错时降级为空串，对话照常；删除幂等（重复删返回 ok），清空需 UI 二次确认（本阶段先落 IPC，UI 交互见下）。

---

## 3. 三类记忆

| kind | 标签 | 典型内容 |
|---|---|---|
| `preference` | 偏好 | 「回答用简体中文」「别主动改配置」 |
| `project` | 项目 | 「主进程行数上限 6157」「SQLite 走 node:sqlite」 |
| `task` | 任务 | 用户显式记录的任务摘要（**不是**对话自动摘要） |

明确不做：不把对话正文自动变成记忆（隐私风险）；不接向量库（毕设阶段关键词检索足够）；不做云同步（local-first 刻意设计）。

---

## 4. 验收

| 门禁 | 结果 |
|---|---|
| `node --check`（4 个改动模块） | 全过 |
| `npm run typecheck` | 通过 |
| `npm run aichat:check` | **84/84**（阶段3 +5 项：脱敏 fail-closed、三类 CRUD/检索、跨会话注入 + 降级、IPC 端到端 + 来源不可伪造、接线 + 行数） |
| `npm run cli:check` | **83/83** |
| `npm run verify:all:fast` | **57/57 ALL_GREEN** |
| `main.mjs` 行数 | 6057（未变，上限 6157） |

跨会话自检要点：两个独立 `createAiChatSession` 共用一份 store，第二个会话发出的请求 system 里能看到第一个会话写入的记忆；`memoryContext` 抛错时对话仍成功。

---

## 5. UI 记忆管理折叠区（后续补上）

> 提交 `d5f3391`，在阶段3 主提交之后追加。

AI 面板 composer-foot 新增 `◈` 按钮（`aiMemoryToggle`）+ 折叠面板（`aiMemoryPanel`），样式复用 `.ai-ext-panel` 系列。功能：

- **审阅**：列出全部记忆，按类别标签 / 正文 / 更新日期展示，顶部显示 `总数 / 上限`。
- **添加**：类别下拉（偏好 / 项目 / 任务）+ 正文输入（maxlength 500），写入走 `aiChatMemoryAdd`，敏感串拒写时把错误显示面板内。
- **删除**：逐条删除；「清空全部」需二次点击确认（防误触）。
- **互斥**：与插件/MCP 扩展面板打开时互相关闭，避免浮层叠加；点外部或 Esc 关闭。

**纯 UI 调用**：只调 `window.omnibox.aiChatMemory*`，不碰对话正文、不自行拼 IPC、不触发对话发送——自检显式钉住这条（`记忆面板不得触发对话发送`）。改动 `app.js` / `app.css` / `check-aichat.mjs`（+1 块 UI 接线自检），`main.mjs` 仍 6057 行。`aichat:check` 85/85、`verify:all:fast` 57/57 全绿。

---

## 6. 已知边界与后续

- **未打包 / 未安装**：安装版仍是 0.1.122（含 P1/P2/P3 + 编码修复，不含阶段1 failover / 阶段2 技能 / 阶段3 记忆及 UI）。要把三阶段一起打进安装版真机复验，需另行授权。
- **未推送**：功能提交仍留在本地（`origin/main..HEAD` 累计 7 个）。

---

*本阶段落源码、自检与 UI 交互，未打包、未安装、未推送。安全边界（确认闸 / 白名单 / 令牌回环 / 审计脱敏）均未触碰，记忆库新增独立的 fail-closed 筛查。*
