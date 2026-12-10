# MiniBrowser 0.1.141 · 对话回退打包验证报告

日期：2026-12-07　范围：AI 对话与工作模式共用一套「按轮回退 + 继续提问」能力，打包为 0.1.141 并做产物级校验。已获用户确认，静默安装完成（0.1.140 → 0.1.141）。

## 1. 实现内容

口径：点某条用户消息上的「↶ 回退到此处」，删除该轮用户消息 + AI 回答 + 之后所有消息（含工作模式动作条），本地 SQLite 历史同步截断，上下文回到干净状态后可继续提问；**不自动重新请求模型、不烧 token**。

| 层 | 落点 | 行为 |
|---|---|---|
| 会话内核 | `electron/aichat/session.mjs` 新增 `rollback(turnIndex)` | 运行中拒绝；严格数字下标校验；`turns` 与模型上下文同步重建为可见 user/assistant 文字；清 `userTexts`/`failures`/标签关联；重置本轮 stats、保留累计 token；发 `rollback {turnIndex, removed, turns}`；user/done 事件带 `turnIndex` |
| 本地历史 | `electron/aichat/conversations.mjs` | `rollback` 事件触发 `saveTurns` 整段替换，已删轮次不留残片 |
| IPC / API | `aichat:rollback` + `aiChatRollback` | 沿用 `registerUiHandler`（内部 `assertTrustedSender`），主进程零增长 |
| UI | `app.js` / `app.css` | 用户气泡 hover 出现回退按钮（二次确认）；回退事件按 retained turns 整段回放日志、清标签特效与流态；历史回放也带准确 `turnIndex`，避免用日志下标推算 |

`main.mjs` 一行未动，仍 **6060/6157**。

## 2. 校验（已实测）

- `npm run aichat:check` **133/133**（新增 2 项：接线断言 + 真链路「运行中拒绝 / 截断后只带保留上下文继续提问」）
- `npm run verify:all:fast` **60/60 ALL_GREEN**；vitest **935/935**（新增 `test/aiChatRollback.test.ts` 5 项）；`typecheck` 0 error
- 安装包 `release/MiniBrowser-0.1.141-20261207042751-nsis.exe`，150.0 MB，SHA-256 `5d13d963e7bf005d7e0bb20e85235f14cd73c81dbe03ec3da432d15f1fe66dab`
- `package:hash` **198/198** 哈希一致；`update:check` 9/9；`installed:check/desktop/mcp` 三项 PASS
- 包内回读：`rollback` 函数 / IPC / preload API / UI 回放 / 历史整段替换五处标记均落地

## 3. 边界

- 回退是不可逆操作，UI 二次确认；运行中拒绝，避免工具动作与日志回放互相踩踏
- 回退丢弃被删轮的页面正文、工具结果与标签痕迹；累计 token 统计按真实消耗保留
- 隐私政策无需改：没有新增落盘类型，反而删除本地历史记录
- 安装包未签名、未对外发布；所有改动（含 M7、自动化一/二期、C1–C4、S10）仍未提交、未 push

## 4. 安装后回读（已实测）

- 先优雅关闭 4 个浏览器进程（其中 3 个已自行退出），再执行 `installer.exe /S`，退出码 0
- 已装版本 `0.1.141` / buildSeq=141，exe 时间戳 2026-12-07 12:27
- 回退五处落地核对：`rollback` 函数、IPC `aichat:rollback`、preload `aiChatRollback`、UI 回退按钮与事件回放、历史整段替换，均命中
- 安装后 `update:check` 复查正常
