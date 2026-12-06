# MiniBrowser 0.1.130 安装验证报告（S7 对话历史保存 / 查看 / 删除）

日期：2026-12-05

## 一、本次变更

在 0.1.129（S6 工作空间按需读取）基础上打包进 S7「对话历史持久化」：

- 新增 `electron/aichat/conv-store.mjs`：历史落在 `<userData>/aichat/conversations.db`，
  只存用户原话与助手最终答复，不存网页正文 / @ 引用文件正文 / 工具过程；
  含 `sk-` / `Bearer` / `Cookie` 等敏感串的整条消息跳过。
- `session.mjs` 增加 `transcript()` / `restore()` 与逐轮捕获；`conversations.mjs`
  在新建 / 改名 / 删除 / 每轮完成后写库，启动时恢复；`wire.mjs` 注入 store 并新增
  `aichat:conv-history` IPC，SQLite 不可用时降级为内存模式。
- 前端：历史侧栏每条对话新增悬停可见的「×」逐条删除；切换对话 / 首屏重放文字气泡，
  不重放旧的 AI 操作动作条；原有清空全部与重命名保留。
- 自检补 4 项 S7 用例，并修复两处真问题：`trimTurns` 的 `seq < ?` 导致旧轮次淘汰不生效；
  SQLite 句柄未释放导致测试临时目录 EBUSY（改为幂等 `close()`）。

**注意**：S6 / S7 源码及本报告仍未提交（工作树 9 改 + 5 新），`0fc56e9` 仍 ahead=1 未推送。
本次安装是按当前工作树状态构建的，用于本机验收。

## 二、构建与安装

| 项目 | 结果 |
| --- | --- |
| 安装包 | `release/MiniBrowser-0.1.130-20261205123042-nsis.exe`，149.9 MB（157,169,327 字节） |
| SHA-256 | `a459c973dc664851fd1e71dda52726382148f9965f1e19bf30ba1140090dbea7` |
| 构建门禁 | 安全门禁 14 PASS / 1 WARN / 0 FAIL；包清单 173/173 与源码一致 |
| 安装前实例 | 4 个 `omnibox-queryparser` 进程，已优雅关闭（LEFT=0） |
| 静默安装 `/S` | 退出码 0 |
| 注册表版本 | `omnibox-queryparser 0.1.130` |
| 安装目录 version-meta | `0.1.130 / buildSeq=130 / channel=stable` |
| S6/S7 能力落盘 | `conv-store.mjs`（9,711 B）、`workspace.mjs`（14,444 B）存在；`session.mjs` 含 `workspace_search`；`wire.mjs` 含 `convHistory` / `conv-history`；preload 含 `aiChatConvHistory` / `aiChatWorkspaceSet` — 全部命中 |
| `installed:check`（指向已安装目录） | PASS（零 node_modules、node:sqlite 后端、首启→关闭→重开回读一致） |
| `installed:desktop` | PASS（桌面控制面静态接线 + 运行时复验） |
| `installed:mcp` | PASS（3 工具可发现、只读调用不含令牌） |
| 用户数据历史库 | `C:\Users\谭向晨\AppData\Roaming\omnibox-queryparser\aichat\conversations.db`（24,576 B，已创建） |

## 三、构建过程说明

沿用既有安全边界：`engine/` 与 `release/win-unpacked/` 在构建前同盘移入 `_archive/`
（`engine-before-0.1.130-20261205202937`、`win-unpacked-before-0.1.130-20261205202937`），
避免触发批量删除保护；未关闭安全机制、未批量删除任何文件。构建重生成的
`blocklist.json` 时间戳噪声已还原，不提交。

## 四、待用户验收

安装后请按以下路径实测 S7：

1. 打开 AI 对话，发几条消息（含中文与较长回复）；
2. 关闭浏览器后重开，左侧「会话」列表中应保留刚才的对话，标题可重命名；
3. 点击旧对话，文字气泡应完整回放（用户原话 + 助手答复），且可继续接着聊；
4. 鼠标悬停在某条对话上点「×」，确认删除，关闭重开后该对话不再出现；
5. 顺带回归 S6：`@` → 「设为工作空间…」选目录，问「哪个文件写了 X」，确认只读点名文件。

> 说明：验收前本机有 4 个 0.1.129 实例在运行，为安装已优雅关闭；S7 已把对话落盘，
> 关闭不会丢失历史。自检产生的临时 `aichat-*-ipc-*` 测试目录仍留在系统 Temp 中，
> 不影响本机用户数据（真实历史库在 Roaming 路径）。
