# MiniBrowser 阶段 1 · 模型 failover 实施说明（2026-12-04）

> 目标：补上 OpenClaw 对比里的「单点故障」差距。落点严格按规划：`aichat/config.mjs` + `aichat/client.mjs` + `aichat/session.mjs` + `aichat/wire.mjs`。
> 口径（用户拍板）：**只切故障，不切额度**。网络错 / 超时 / 5xx / 401-403 / 404 按序切换；额度用尽、限流耗尽、400、用户主动停止一律不切。
> 安全：明文 key 只在主进程候选链里，绝不进 publicState / 事件 / 审计；切换事件只带 label 与原因码。

## 1. 改动清单

| 文件 | 动作 | 内容 |
|---|---|---|
| `electron/aichat/config.mjs` | 改 1 处 | 新增 `failoverChain()`：active 优先 + 其余按配置顺序；只收就绪连接（有地址/模型，公网有 key、回环可无 key）；按 endpoint+model+key 去重；单连接返回长度 1。与 `secrets()` 并列，均为**主进程专用**。 |
| `electron/aichat/client.mjs` | 改 3 处 + 新增 2 函数 | 错误对象打结构化 `code`（文案不变）：`ABORTED/TIMEOUT/NETWORK/AUTH_FAILED/ENDPOINT_NOT_FOUND/BAD_REQUEST/QUOTA_EXHAUSTED/RATE_LIMITED/SERVER_ERROR`；流式读取中断也打 `NETWORK`；新增 `failoverErrorOf()` 判定可切性；新增 `chatCompletionWithFailover()` 包装。 |
| `electron/aichat/session.mjs` | 改 5 处 | `callModel()` 统一入口：有链走 failover、无链退化为原 `chatCompletion`；4 处调用（自动压缩 / 工具循环 / 收尾 / 手动压缩）全改走它；`modelIndex` 会话内锁定档位，成功即记录；切换用 `notice` 事件显示一句人话。 |
| `electron/aichat/wire.mjs` | 改 1 处 | 注入 `config: () => ({ ...config.secrets(), chain: config.failoverChain() })`——`config.secrets()` 仍只出现一次，满足既有的「明文 key 单点使用」门禁。 |
| `scripts/check-aichat.mjs` | 改 2 处断言 + 新增 4 项自检 | 更新因调用形态变化的两条字符串断言；新增：5xx→备用成功且事件不泄 key、额度不切、停止不切+单连接退化、候选链 active 优先/去重/公共视图不泄 key。 |
| `test/aiChatFailover.test.ts` | 新增 | 4 个 vitest：可切/不可切错误分类、候选链顺序与脱敏、单连接回归。 |

## 2. 三条不可越过的边界

1. **只在请求阶段切换**：包装层用 `onDelta` 转发记录 `emitted`，一旦已向 UI 发出任何正文，即使后续流读取失败也不切——避免用户看到两段拼接的回复。可切换的故障（5xx/401/网络错/超时）本来就发生在请求阶段，流中断按原样抛。
2. **额度类绝不自动切**：用户明确选择「只切故障」。额度用尽（1302/1303/quota）保留原有「换渠道或稍后再试」报错，不产生未预期费用。
3. **key 不出主进程**：`failoverChain()` 与 `secrets()` 同级，只被 wire 的会话 config 回调调用一次；切换事件只给 `{type, from, to, reason}`，`from/to` 取 label/id，不含 endpoint、不含 key。

## 3. 切换语义

- 候选链按 `active → 其余配置顺序` 排列；`startIndex` 是本会话上次成功的档位，本轮从它开始并旋转链，保证每档一轮且只一轮。
- 遇到可切错误：发 `switched` 事件（label + 原因码），下一条重发同一份 messages/tools/temperature；备用档使用**自身的 endpoint 与 key**。
- 成功：发 `used` 事件带 `index`，session 记入 `modelIndex`；下一轮优先从成功档开始，不回退到已故障的档。锁定只在内存，不改持久化配置。
- 单连接（链长 ≤1）：直接调用原 `chatCompletion`，零额外逻辑、零事件，行为完全不变。

## 4. 验证结果

| 检查 | 结果 |
|---|---|
| `aichat:check` | **79/79**（含 4 项 failover 专项） |
| `vitest test/aiChatFailover.test.ts` | **4/4** |
| `typecheck` | 绿 |

真机 mock 证据（本机 127.0.0.1 两个 SSE 端点）：
- 主档 503 → 自动切备用，`text=来自备用`、主/备各命中 1 次、备用用了自身 `sk-backup-secret`、事件为 `{type:'switched', reason:'SERVER_ERROR'}` 且 JSON 串不含 `sk-`。
- 主档 429+1302 → 直接抛额度错误，备用命中 **0** 次。
- 停止后立即 abort → 备用命中 **0** 次；单连接链走原路径、零事件。

## 4b. 真机 UI 闭环（2026-12-04 追加，用户指定口径）

上面的 mock 证据是脚本级；按用户「先把阶段1跑通」的要求，补了一次**真实 UI + 真实主进程链路**的闭环验证，不动打包：

- 脚本：`npm run failover:ui`（`scripts/check-failover-ui.mjs` 驱动 + `scripts/failover-ui-child.mjs` Electron 子进程）
- 真实 `index.html/app.js/preload` + 真实 `registerAiChat`（wire → session → client），隔离 userData；两个 mock SSE 端点在 Electron 进程内起（本会话沙箱对 spawned 子进程网络隔离，跨进程 server 连不上）
- 经真实 IPC 配双连接 → UI 点发送 → 主档 503 → 切备用 → UI 显示切换提示 +「来自备用」
- **11/11 判据 true**：notice 含 `SERVER_ERROR`、主备各命中 1 次且各用自身 key、publicState/事件流不泄 key、截图可见切换提示与回复
- 产物：`release/failover-ui-evidence/`（截图 + 证据 JSON）
- 详细见 `MiniBrowser-阶段1-failover真机UI闭环验证报告-20261204.md`

沙箱排障记录：宿主 `ELECTRON_RUN_AS_NODE=1` 会让 electron.exe 退化成纯 Node（spawn 时删除）；Chromium 不读 `NO_PROXY`（加 `--no-proxy-server`）；spawn 子进程网络隔离（mock 移入同进程）。

## 5. 边界与未收口

- 未打包、未安装：本阶段只做源码 + 门禁验证。当前安装版仍是 0.1.122（不含本阶段改动）。
- 不改 UI 结构：切换提示复用既有 `notice` 事件分支；工具层、确认闸、桌面白名单均未触碰。
- 切换判定依赖错误对象的新 `code` 字段；旧调用方若自己包装错误（丢掉 code），`failoverErrorOf()` 仍按消息文案兜底识别网络错/超时/已停止，其余按不可切处理（保守方向）。
- 三个此前的功能提交仍未推送。
