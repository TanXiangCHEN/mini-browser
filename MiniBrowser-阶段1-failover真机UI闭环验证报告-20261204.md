# MiniBrowser 阶段1 failover · 真机 UI 闭环验证报告

> 日期：2026-12-04
> 口径：用户指定「先别动打包，先把阶段1跑通」→ 验收口径选**真机 UI 闭环**
> 边界：不打包、不安装、不推送；不碰用户真实配置（隔离 userData）；不改产品代码

## 1. 结论

阶段1 模型 failover 在**真实 UI + 真实主进程链路**下跑通：主档返回 503 → 自动切换到备用 → UI 显示切换提示与备用回复。11 项判据全部为 true，端点命中与 key 使用均有实录证据。

## 2. 验证方法

| 项 | 做法 |
|---|---|
| UI | 真实 `index.html` + `app.js` + `app.css` + `electron/preload.cjs` |
| 主进程链路 | 真实 `registerAiChat`（wire → session → client 全链路），只替换 `userDataDir` 为隔离临时目录 |
| 配置 | 经真实 `aiChatConfigSet` IPC 写入两个连接（主档故障 / 备用正常），`activeId=primary` |
| 发送 | 真实 `#aiChatInput` 输入 + `#aiChatSend` 点击 |
| 模型端点 | 主档 503、备用 SSE「来自备用」，两个 mock 服务**在 Electron 进程内起**（见下） |
| 回读 | 真实 `omnibox:aichat-event` 事件流 + UI 正文 + 端点命中/Authorization 日志 + `capturePage` 截图 |

为什么 mock 在 Electron 进程内起：本会话沙箱对 spawned 子进程做了网络隔离，driver 进程起的 server 从 Electron 子进程连不上（连 Node 原生 `http.request` 都超时）；同进程回环不经隔离，而 client 的 fetch / 配置 / 事件 / UI 全部走真实代码，验证价值不打折。另：宿主残留 `ELECTRON_RUN_AS_NODE=1` 会让 electron.exe 退化成纯 Node，spawn 时已显式删除；Electron/Chromium 不读 `NO_PROXY`，已加 `--no-proxy-server`。

## 3. 判据与结果（11/11 true）

| 判据 | 结果 |
|---|---|
| 两个连接配置成功（`aiChatConfigSet`） | ✅ |
| publicState 不含明文 key | ✅ |
| 真实发送按钮点击 | ✅ |
| UI 出现切换提示（notice） | ✅ |
| 切换原因识别为 SERVER_ERROR | ✅ |
| UI 正文显示备用回复「来自备用」 | ✅ |
| 事件流不含明文 key | ✅ |
| 主档命中恰好 1 次 | ✅ |
| 备用命中恰好 1 次 | ✅ |
| 主档用了自身 `sk-primary-secret` | ✅ |
| 备用用了自身 `sk-backup-secret` | ✅ |

## 4. 实录证据

**事件流**（真实 `omnibox:aichat-event`）：

```
conversations-changed
user         阶段1 failover 真机验证：请回答一句确认
notice       模型连接已切换：主档（故障） → 备用（正常）（SERVER_ERROR）
delta        来自备用
done         来自备用
```

**端点命中**：

```
主档 命中 #1  auth=Bearer sk-primary-secret   → 503
备用 命中 #1  auth=Bearer sk-backup-secret    → SSE「来自备用」
```

**UI 正文尾部**：

```
此刻，问我任何事
阶段1 failover 真机验证：请回答一句确认
模型连接已切换：主档（故障） → 备用（正常）（SERVER_ERROR）
来自备用
```

**截图**：`release/failover-ui-evidence/failover-ui.png`（真实面板，可见问题、切换提示、回复三条）
**结构化证据**：`release/failover-ui-evidence/failover-ui-evidence.json`（checks + events + hits + keys）

## 5. 复现方式

```bash
npm run failover:ui
# 成功：exit 0 + "PASS 阶段1 failover 真机 UI 闭环"
# 产物：release/failover-ui-evidence/
```

## 6. 门禁与未做

- `typecheck` 通过；`verify:all:fast` **57/57 ALL_GREEN**，无回归。
- 未打包、未安装、未推送；`main.mjs` 未改（仍 6057 行）。
- 仅验证"切故障"路径；额度不切路径已由 `aichat:check` 的单测覆盖（本次真机未重复跑额度场景）。
