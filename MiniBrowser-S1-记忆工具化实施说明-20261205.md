# MiniBrowser S1｜记忆工具化 + 压缩前沉淀 实施说明（2026-12-05）

## 一句话结论

S1 已落地：模型获得两个**只读**记忆工具（工作模式两种工具表都挂载），上下文压缩前会把用户明确说出口的偏好/项目/任务短句以 `source=flush` 静默沉淀；记忆面板可审阅、更正、删除这些新记忆。**未打包、未安装，本机安装版仍是 0.1.126。**

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `electron/memory/store.mjs` | 来源白名单加 `flush`；新增 `get(id)`、`rankedSearch(query,{limit})` 门面；新增 `extractFlushCandidates()` / `flushFromMessages()` 纯函数 |
| `electron/aichat/session.mjs` | 新增 `MEMORY_TOOL_DEFS`；工具表两种模式都拼接；`runTool` 只读调度；结果走 `compactToolResult` 字段白名单；新增原始输入队列 `userTexts` 与压缩前 `flushBeforeCompact()` |
| `electron/aichat/wire.mjs` | 会话注入 `memorySearch` / `memoryGet` / `memoryFlush`；注册 `aichat:memory-get`；`aichat:memory-search` 支持 `ranked=true` |
| `electron/preload.cjs` | 暴露 `aiChatMemoryGet(id)`；`aiChatMemorySearch(query, kind, ranked)` 增加 ranked 参数 |
| `app.js` | 记忆面板对 `source=flush` 显示「自动沉淀」标签，沿用既有更正/删除按钮 |
| `scripts/check-aichat.mjs` | 新增 6 项 S1 断言（门面命中、句式提取、敏感串、写入删除闭环、工具端到端、压缩前沉淀） |
| `scripts/check-cli-anything.mjs` | 更新两处工具数量契约：核心工具数不变，额外 2 个只读记忆工具显式校验 |

## 关键设计与安全边界

1. **UI 检索语义不变**：原 `aichat:memory-search` 是 LIKE 精确检索，供面板使用；工具走新增的 `rankedSearch`（复用 `tokenizeForRecall` + `scoreMemory`），两种语义并存，不覆盖老行为。
2. **模型只读**：工具表只有 `memory_search` / `memory_get`，没有写工具；写仍只走 UI 的独立 IPC 与内部静默沉淀，模型无法自行改写长期记忆。
3. **只扫用户原话**：会话维护 `userTexts` 队列，只收集用户原始输入；拼接进消息的网页正文、`@` 引用、工具结果、助手推测、压缩摘要都不参与沉淀。每条只抽 120 字内的明确句式，每类每次最多 1 条、每次最多 3 条。
4. **敏感串 fail-closed**：候选仍走 `screenMemoryText`；令牌 / Cookie / 密钥样式串整条拒绝，不做脱敏后写入。
5. **静默但不隐藏**：沉淀不推 UI 事件、不插对话气泡；`flush` 来源在记忆面板明确标出，用户可更正或删除。写入失败只记日志，不阻塞压缩或回答。

## 验收结果

- `npm run aichat:check`：**101/101 PASS**（含 6 项 S1 新断言）
- `npm run cli:check`：**92/92 PASS**
- `npm run verify:all:fast`：**57/57 ALL_GREEN（148.3s）**
- `npm run typecheck`：通过
- `node scripts/main-line-budget.mjs`：通过，`main.mjs` 保持 **6057 行**（未增长）

验收覆盖报告 S1 原定四条：200 条记忆里按相关度命中第 180 条；压缩后出现 flush 来源记忆且 UI 可审阅/删除；令牌 / Cookie / 指令式负例仍被拒；门禁全绿且主进程行数不变。

## 已知取舍

- 记忆工具只在**工作模式**（用户手动开启）下出现，对话模式不挂载，延续既有安全边界。
- 静默沉淀目前是**句式白名单**抽取，不做模型生成式总结——可预测、可审计，代价是只覆盖明确说出口的偏好/项目/任务。
- `rankedSearch` 上限 20 条（复用 `recall` 的既有上限），足够本地长期记忆规模（全局上限 200 条）。

## 未做

未打包、未安装、未改版本号；本机安装版仍为 0.1.126。S2 自动化深度与 S3 技能发现/工具层未启动。
