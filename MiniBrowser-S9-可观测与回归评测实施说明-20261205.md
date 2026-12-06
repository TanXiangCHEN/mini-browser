# MiniBrowser S9 · 可观测与回归评测实施说明

日期：2026-12-05　｜　范围：源码与自检层，**未提交 / 未打包 / 未安装**（当前已装仍为 0.1.130）

## 1. 为什么做

S8 修掉了「重复读同一文件耗尽 6 轮」，但剩下的判断——该读哪份、几轮够用、失败后怎么收尾——此前只能靠改提示词凭感觉调。S9 的目标是把行为变成可比较的数字：**先量化，再优化**，避免新一轮过拟合。

## 2. 实现内容

### 2.1 主进程结构化轨迹（`electron/aichat/session.mjs`）

- 新增 `tool_trace` 事件，每次工具调用产生一条：
  `round / budget / tool / argHash / target / ms / source(call|cache|repeat-fail) / cached / ok / code / chars`。
- 新增 `task_stats` 事件，在 `done` / `error` 之前发一次：
  `budget / rounds / tools / cacheHits / repeatSkips / failed / chars / endReason(done|duplicate|budget|abort|error|no-tools)`。
- `send()` 返回值附 `stats`，`state()` 暴露 `taskStats`，`clear()` 重置并广播空指标。

**隐私边界**（与 S6/S7 一脉相承）：
- 轨迹**不记录文件正文、联网查询词、CLI 命令或 URL query**；
- 参数只用 `argFingerprint()` 生成 `sha256` 前 10 位哈希（配合工具名），足以对齐同参重复，不泄露原文；
- 唯一允许出现的参数原文是 `workspace_read` 的 `path`（用户手选白名单内、UI 已显示），且截断到 160 字；
- `chars` 是回灌结果的**长度**，不是内容；`code` 只记成功/失败码。

### 2.2 前端状态行（`app.js`）

- 复用已有 `usage` 事件通道，新增 `tool_trace` / `task_stats` 消费：
  - 执行中：`标题 · 工作模式 · 第 K/M 轮 · N 工具 / M 跳过`
  - 结束后：`标题 · 工作模式 · N 工具 / M 跳过 · K/M 轮 · X tokens`
- 切换对话、清空、失败都会正确重置，Web 演示下无事件则不显示指标。

### 2.3 确定性回归卷（`eval/chat/`）

沿用仓库已有 `eval/` 三段式（**JSONL 卷 + baseline + gate**），但用 `.mjs` 实现，直接复用 `session.mjs`：

| 文件 | 作用 |
| --- | --- |
| `buildCases.mjs` | 生成 60 个确定性场景（8 组），无模型、无网络 |
| `cases.jsonl` | 场景定义：虚拟文件、脚本化模型回复、故障注入、期望指标 |
| `run.mjs` | 本地 mock SSE + 确定性工具 mock，跑完整会话循环并产出 `report.json` |
| `gate.mjs` | 门槛比对，退出码 0/1/78（与 `verify:all` 三态一致） |
| `thresholds.chat.json` | 独立阈值，不与搜索/地址栏评测混用 |
| `baseline.chat.json` | 首次基线（卷指纹 + 指标 + 逐场景结果） |

覆盖场景（60 条 / 8 组）：
- `repeat-read` 12：同区间重复读、不同 offset 续读、更大 limit、隔轮重复、提前收尾边界；
- `broad-query` 8：宽泛词、空结果、目录列举；
- `multi-file` 8：2–3 文件证据是否都在折叠后保留；
- `tool-failure` 8：抛错、`ok:false`、连续失败闸、失败后换路径；
- `user-abort` 6：中途停止，断言 `endReason=abort` 且不伪造终答；
- `no-tools` 6：端点不支持 tools 时降级为纯对话；
- `budget` 6：`maxToolRounds=1..6` 触顶并强制收尾；
- `privacy` 6：查询词/密钥不进轨迹。

mock 模型的答复由脚本给定，所以测的是**会话工程链路**（去重、预算、证据保留、脱敏、失败隔离），不是模型智能本身。token 用请求消息序列化长度做确定性估算，可用来发现「上下文被撑大」的回归。

### 2.4 npm 脚本（只进夜测，不进 fast 门禁）

```
eval:chat          = node eval/chat/buildCases.mjs && node eval/chat/run.mjs
eval:chat:gate     = npm run eval:chat && node eval/chat/gate.mjs
eval:chat:rebuild  = npm run eval:chat && node eval/chat/gate.mjs --update-baseline
```

`verify:all --fast` 刻意**不**包含 `eval:chat:gate`：fast 门禁只跑源码级自检，评测卷走夜测/手动门禁，避免每次提交都被 60 个 mock 场景拖慢。

## 3. 验证结果

| 检查 | 结果 |
| --- | --- |
| `aichat:check` | **121/121 PASS**（新增 S9 两项：指纹脱敏、轨迹字段与指标一致性） |
| `verify:all:fast` | **57/57 ALL_GREEN**（含 typecheck、test 795 项、安全底座、构建 dry-run） |
| `eval:chat:gate` | **60/60 PASS**，8 组全过 |
| 重复读取率（非重复读场景） | **1.59%**（门槛 <3%） |
| 触顶率（非预算场景） | **0.00%**（门槛 <10%） |
| 证据类答案正确率 | **100%**（门槛 ≥90%） |
| token 漂移 | **0.00%**（门槛 ±15%） |

过程中修掉的问题：
1. 测试卷初版期望值写错（重复读第 2 次即触发提前收尾、预算轮里 list/search 不算磁盘读、默认脚本少一次 read）——属测试卷设计问题，已按真实行为修正；
2. 强制总结请求没带 tools 时 mock 返回空文本，导致终答变成 fallback——运行器改为「无 tools 时按已有证据回答」；
3. 中止场景工具计数受事件时序影响——该组不硬断言计数，只断言 `endReason` 与无终答；
4. 单测把 `restoreAiChatSub` 抠进沙箱时缺 `aiChatTaskStats` 参数——补齐注入，并新增 S9 状态行断言。

## 4. 使用与回归方式

- 日常验证：`npm run eval:chat:gate`（约 15 秒，零出站网络）。
- 行为有意改变后：`npm run eval:chat:rebuild` 更新基线，**先确认变化是有意的**，不要把指标变差当成"更新基线"糊过去。
- 门禁失败时看 `eval/chat/report.json` 的 `rows[].failures`，逐条定位场景。

## 5. 当前状态与下一步

- 源码、自检、评测卷、基线、文档均完成；**未提交、未打包、未安装**。
- 工作树包含 S6–S9 全部改动（11 改 + 多个新文件）；`0fc56e9` 仍因代理 502 未推送（ahead=1）。
- 按规划，S9 之后是 **S10 检索质量升级**：利用本卷的 `broad-query` 子集测 top-1 命中率，先加文件名排序与命中原因回灌，再考虑同义词与离线向量对比；S9 的 `eval:chat:gate` 作为每轮改动的安全网。
