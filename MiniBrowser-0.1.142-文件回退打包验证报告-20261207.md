# MiniBrowser 0.1.142 · 按轮回退文件产物打包验证报告

日期：2026-12-07　范围：在 S10 按轮回退之上，补上「每个用户消息对应 AI 回应产生的受控文件」回退。打包为 0.1.142 并做产物级校验。已获用户确认，静默安装完成（0.1.141 → 0.1.142）。

## 1. 实现内容

口径（用户确认）：**受控补丁 + CLI 沙箱**。AI 回应文本的回退不变；文件侧只覆盖两类受控产物，目录外任意写盘不追踪，UI 明示边界。

| 层 | 落点 | 行为 |
|---|---|---|
| 轮次标识 | `session.mjs` | 每轮生成 `turnId`，随 `user`/`done` 事件下发并写进可见轮次；工具调用把 `turnId` 带到补丁预览与 CLI 执行器 |
| 归属透传 | `apply-patch.mjs` / `gate.mjs` / `executor.mjs` | 补丁预览记 `turnId`，`commit` 带出绝对路径与 `.bak`；确认闸在**生成时刻**（而非确认时刻）记录归属，延后确认仍能回退到原轮次 |
| 文件台账 | 新 `turn-files.mjs` + `.d.mts` | 按轮记账：patch（target + backup）/ sandbox（目录）；路径必须在三个注入根之内，越界拒收；只存路径与备份名，不存内容；轮次/条目有界（200/30） |
| 恢复 | `session.rollback` → `wire` → `turn-files` | 回退时对被删的每一轮倒序恢复：补丁用 `.bak` 覆盖；CLI 沙箱目录 **rename 进隔离区、不删除**；失败只记入结果，不打断对话回退；无论成败清台账，杜绝二次覆盖 |
| UI | `app.js` / `app.css` | 用户气泡显示「📄 N 项文件变更」（只收计数，不收路径/正文）；回退确认文案说明会恢复文件；回退通知显示恢复/跳过数量 |

`main.mjs` 一行未动，仍 **6060/6157**。

## 2. 校验（已实测）

- `npm run aichat:check` **135/135**（新增 2 项：贯通接线断言 + 真链路「补丁写入按轮记账 → 回退恢复原内容 → CLI 沙箱隔离」）
- vitest **940/940**（新增 `test/turnFiles.test.ts` 4 项 + `test/aiChatRollback.test.ts` 新增 1 项）；`typecheck` 0 error；`verify:all:fast` **60/60 ALL_GREEN**
- 关键回归：`.bak` 恢复后用户再改文件，二次回退不会把旧内容盖回去；越界路径/非法轮次/未知类型一律拒收；台账落盘后换实例仍可回退
- 安装包 `release/MiniBrowser-0.1.142-20261207044230-nsis.exe`，150.0 MB，SHA-256 `f35b9ef707143a6a8edfea09e5dd53fb407f537336792daccf990b788e956672`
- `package:hash` **199/199** 哈希一致；`update:check` 9/9；`installed:check/desktop/mcp` 三项 PASS
- 包内回读：`turn-files.mjs`、wire 记账、session 回退回调、UI 提示、闸的 turnId 透传均落地

## 3. 边界

- 只回退两类受控产物：`apply_patch` 写入 `userData/workspace` 的文件，和 CLI 在 `userData/cli-sandbox` 下建的临时目录
- 外部程序（CLI 命令、MCP 工具）在沙箱/工作区**之外**写的文件无法通用追踪，不提供按轮回退；这是明确边界，不是遗漏
- 沙箱目录只隔离不删除；台账只记路径与备份名，不新增落盘内容类型，隐私政策无需改
- 安装包未签名、未对外发布；所有改动（含 M7、自动化一/二期、C1–C4、S10、S10b）仍未提交、未 push

## 4. 安装后回读（已实测）

- 先优雅关闭浏览器进程，再执行 `installer.exe /S`，退出码 0
- 已装版本 `0.1.142` / buildSeq=142，exe 时间戳 2026-12-07 12:42
- 回读落地：`turn-files.mjs` 存在，wire 记账、session 回退回调、UI 提示、闸的 turnId 透传均命中
- 安装后 `update:check` 复查正常
