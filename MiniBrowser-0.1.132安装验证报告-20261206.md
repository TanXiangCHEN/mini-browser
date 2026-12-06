# MiniBrowser 0.1.132 安装验证报告（旧对话回放断链修复）

日期：2026-12-06
范围：修复「点击本地对话看不到旧对话」，构建、安装、回读验证。

## 1. 问题与根因

用户反馈：点击「本地对话 / 全部对话」后看不到旧对话。

只读排查结果：

- 历史库 `conversations.db` 内确有 1 段旧对话：`cmxadz395-1`「完善迷你浏览器的作品信息」，2 条可见消息；store 的 `list()/get()` 与原样重启恢复均正常。
- 安装版 `app.js` 与源码 SHA-256 一致，不存在构建不同步。
- **根因**：`session.state()` 与 `conversations.state()` 下发的 `active` 对象只有 `title` 等工作态，**没有 `id`**；而前端 `loadActiveConversation()` 用 `st?.id` 作为 `aiChatConvHistory(id)` 的入参，条件恒假，回放代码从未执行。
- 表现：左侧会话栏能看到旧对话标题，但点进去聊天区空白，看起来像历史丢失；实际数据一直都在。

## 2. 修复内容

| 文件 | 改动 |
| --- | --- |
| `electron/aichat/conversations.mjs` | `state().active` 补 `id: a.id`，让渲染层能按 id 取回放 |
| `app.js` | `loadActiveConversation()` 改用 `replayId = aiChatActiveId || st?.id`，兼容旧主进程未下发 id 的情况 |
| `scripts/check-aichat.mjs` | 补 3 条断言：状态快照 `active.id`、真实库重启恢复后 `active.id` 可取回文字、静态接线断言 |

没有改动历史库结构、筛选/脱敏规则或任何已有对话数据。

## 3. 构建与校验

- 安装包：`release/MiniBrowser-0.1.132-20261206040547-nsis.exe`（149.9 MB）
- SHA-256：`22331c75fe00d980e4388340860f376170b0ff4da27f2182862c2f60b0b09903`
- 构建安全门禁：14 PASS / 1 WARN / 0 FAIL（唯一的 WARN 是上游 Electron 版本落后提示）
- 包清单：**173/173** 与源码一致
- `blocklist.json` 的 `updatedAt` 每次构建刷新：先还原源码噪声，再临时用包内版本对齐跑严格校验，得到 **15 PASS / 2 WARN / 0 FAIL、173/173 哈希一致**，随后再次还原源码，工作树不留时间戳噪声。
- 安装前 5 个运行实例已优雅关闭（LEFT=0），静默安装退出码 0。

## 4. 回读验证

- 注册表：`omnibox-queryparser 0.1.132`
- `version-meta.json`：buildSeq=132、version=0.1.132、channel=stable
- 修复标记逐项命中：安装目录 `conversations.mjs` 含 `id: a.id`（1 处）；`app.js` 含 `aiChatActiveId || st?.id`（1 处）、`aiChatConvHistory(replayId)`（1 处）；安装版 `app.js` 与源码 SHA-256 一致。
- 能力文件齐全：`app.js`(808,552 B)、`conversations.mjs`(8,906 B)、`conv-store.mjs`(9,711 B)、`session.mjs`(66,432 B)、`wire.mjs`(39,996 B)、`preload.cjs`(30,132 B)。
- 历史库完好：`conversations.db` 24,576 B，1 段对话 / 2 条消息，关实例与安装均未丢数据。
- 安装版三项验证：`installed:check`、`installed:desktop`、`installed:mcp` **全部 PASS**。

## 5. 源码回归

- `aichat:check`：123/123 PASS
- 检索门禁：9 项指标全过；主卷指纹 `456cdcf2bff7` 未变（主卷、留出集、第二留出集均 100%）
- 对话行为门禁：60/60 PASS
- `verify:all:fast`：57/57 ALL_GREEN
- 真实历史库副本模拟回放：`state.activeId` 与 `state.active.id` 均为 `cmxadz395-1`，`historyFor()` 返回 2 条消息，首条正文正确取回。

## 6. 用户验收

重新启动浏览器（旧实例已全部关闭，下次启动即为 0.1.132）：

1. 点工具栏头像 → 「全部对话」（标题「本地对话」）。
2. 左侧「会话」栏应出现「完善迷你浏览器的作品信息」。
3. 点开后聊天区应显示原来的用户提问与助手回答，而不是空白。
4. 逐条「×」删除、清空、新建、切换均保持正常。

## 7. 状态与遗留

- 代码仍未提交（S6–S11 及本次修复全在工作树），`0fc56e9` 因代理 502 仍 ahead=1。
- 安装包未签名（本机自用已知取舍，分发前需 OV 证书）。
- 历史记录只在本机 SQLite，不上传、不进云同步。
