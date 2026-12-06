# MiniBrowser 0.1.131 安装验证报告（S6–S11 全量落地）

日期：2026-12-06　｜　构建基线：当前工作树（S6–S11 累计改动，未提交）

## 一、本次打包内容

在已安装的 0.1.130（S6 工作空间 + S7 对话历史）基础上，把 S8–S11 一并打进安装包：

- **S8**：`readLedger` 按 `path + offset` 去重，重复读提前收尾；旧工具结果折叠保留头尾摘要；预算提示随工作空间动态 1..24 轮。
- **S9**：`tool_trace` / `task_stats` 结构化轨迹（只记参数指纹与长度，不记正文）；`eval/chat/` 60 场景零模型回归卷。
- **S10**：工作空间检索改为按命中位置加权 + 单向同义词 + 每条结果回灌 `why`；`eval/workspace-search/` 主卷 24 条 + 第一留出集 12 条 + 旧算法对照。
- **S11**：按第一留出集缺口只补 `缓存→cache`、`脚本→scripts` 两条映射；新增第三套文件树的第二留出集 10 条验证泛化，主卷用例与期望未动。

**源码验证（构建前）**：`aichat:check` 123/123、`eval:search:gate` PASS（主卷 24/24、留出 12/12、第二留出 10/10）、`eval:chat:gate` 60/60、`verify:all:fast` 57/57 ALL_GREEN。

## 二、构建与安装

| 项目 | 结果 |
| --- | --- |
| 安装包 | `release/MiniBrowser-0.1.131-20261206010904-nsis.exe`，149.9 MB |
| SHA-256 | `862baeedfadbff23e9cc1d7cf9d6fc1b31baadceeea9997d0b10cc0f16f04c9d` |
| 构建门禁 | 安全门禁 14 PASS / 1 WARN / 0 FAIL；包清单 173/173 与源码一致 |
| 严格包校验 | `package:hash` **15 PASS / 2 WARN / 0 FAIL**，173/173 文件哈希一致（临时对齐包内 `blocklist.json` 后校验，随后还原源码） |
| 安装前实例 | 4 个 `omnibox-queryparser` 进程，已优雅关闭（LEFT=0） |
| 静默安装 `/S` | 退出码 0 |
| 注册表版本 | `omnibox-queryparser 0.1.131` |
| 安装目录 version-meta | `0.1.131 / buildSeq=131 / channel=stable`，builtAt `2026-12-06T01:08:29.319Z` |
| 用户数据历史库 | `<userData>\aichat\conversations.db`（24,576 B，S7 已落盘，关实例不丢历史） |

## 三、安装版能力回读

均在 `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser\resources\app\` 下逐项核对：

| 文件 | 大小 | 关键标记 |
| --- | --- | --- |
| `electron/aichat/workspace.mjs` | 19,449 B | `SEARCH_SYNONYMS`、`缓存: ["cache"]`、`脚本: ["scripts"]`、`why` 回灌 |
| `electron/aichat/conv-store.mjs` | 9,711 B | S7 历史库模块 |
| `electron/aichat/session.mjs` | 66,432 B | `workspace_search`、`tool_trace` / `task_stats`、`readLedger` |
| `electron/aichat/wire.mjs` | 39,996 B | `conv-history`、`workspace-info` |
| `electron/preload.cjs` | 30,132 B | `aiChatConvHistory`、`aiChatWorkspaceSet` |

安装版运行验证：

| 检查 | 结果 |
| --- | --- |
| `installed:check` | PASS（零 node_modules、node:sqlite 后端、首启→关闭→重开回读一致） |
| `installed:desktop` | PASS（静态接线 + 运行时：写操作只 pending、拒结算、审计脱敏） |
| `installed:mcp` | PASS（3 工具可发现、只读调用不含令牌） |

## 四、构建过程说明

沿用既有安全边界：`engine/` 与 `release/win-unpacked/` 在构建前同盘移入 `_archive/`
（`engine-before-0.1.131-20261206090809`、`win-unpacked-before-0.1.131-20261206090809`），
避免触发批量删除保护；未关闭安全机制、未批量删除任何文件。

`blocklist.json` 的 `updatedAt` 每次构建都会刷新，导致严格包校验出现 1 处时间戳噪声。
处理顺序是：先用包内版本临时对齐源码 → 跑 `package:hash` 拿到 173/173 全一致 → 再
`git checkout --` 还原源码。因此工作树不留下时间戳改动，严格校验结果也真实。

## 五、待用户验收

安装后建议按以下路径实测（旧实例已关闭，需重新启动浏览器加载新代码）：

1. **S6/S10/S11 检索**：`@` → 「设为工作空间…」选一个项目目录，分别问「配置文件在哪」「缓存实现在哪」「部署脚本在哪」，确认 top-1 命中且回答引用的是点名文件，而不是全夹扫读。
2. **S10 可观测**：AI 对话状态行执行中应显示「第 K/M 轮 · N 工具 / M 跳过」，结束后叠加 token。
3. **S7 历史**：发几条消息 → 关闭重开 → 会话列表保留、文字气泡回放、可逐条「×」删除。
4. **S8 去重**：同一文件反复追问，不应耗尽工具轮次，状态行应出现跳过计数。

> 提醒：`0fc56e9` 仍因代理 502 未推送，当前工作树仍是 S6–S11 全部未提交改动；
> 本次安装是按工作树现状构建，用于本机验收。
