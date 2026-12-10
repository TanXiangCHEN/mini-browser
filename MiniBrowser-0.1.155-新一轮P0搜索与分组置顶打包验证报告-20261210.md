# MiniBrowser 0.1.155 · 新一轮 P0（全局搜索 + 置顶分组）打包验证报告

日期：2026-12-10
基线：新一轮 P0-A（`688207b`）/ P0-B（`ab45b3a`）源码已落地并本地提交，打包前门禁复核全绿
本轮授权：用户「继续打包收口到新版本」；沿用惯例——先复核门禁 → 归档构建 → 安装态验证 → 版本元数据随包提交

---

## 1. 交付物

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.155-20261210131440-nsis.exe` |
| 版本 / buildSeq | 0.1.155 / 155 |
| 大小 | 150.1 MB（157,376,089 字节） |
| sha256（实测=latest=manifest） | `ee411d3eedda02bff4e7057fbca536cbfd4cf89c8a348e894aaae8724a3a17e6` |
| 包清单 | **224/224** 全部与源码一致（上版 222，+2 来自 `search.mjs` / `group-view.mjs`） |
| configDrift / package:hash | 224/224，`package:hash` 224/224 一致 |
| 回滚版本 | 3 个：`0.1.155`(224) / `0.1.154`(222) / `0.1.153`(209) |
| Electron | 45.3.2（上游巡检 npm 源不可达，改跑本地 `security:check`，14 PASS+1 WARN+0 FAIL） |

---

## 2. 随包交付的新一轮 P0 内容

| 阶段 | 内容 | 门禁 |
|---|---|---|
| **P0-A 全局搜索** | 纯模块 `search.mjs`（任务/产物/工作区三类投影、字符级高亮区间、单源≤40 总量≤100、敏感串 fail-closed、产物按 convId 隔离）；`aichat:search` 单一 handler + `aiChatSearch` 薄方法；搜索层 UI + `Ctrl+K` + 分类页签 + 结果跳转 | `aichat:check` 219/219，`ui:tokens:check` 53/53，真机 DOM 回读 11 项 |
| **P0-B 置顶分组** | `group-view.mjs` 纯计算（未读判定/状态标记/聚合优先级/三段投影）；SQLite 加法迁移 `pinned`/`lastViewedAt` + `groups` 表 + 旧 `taskGroup` 同名建组 + 分组 CRUD；六个 IPC（`group-list/create/action`、`conv-pin/group/read`）+ 六个薄方法；三段侧栏 + 聚合图标 + 分组管理 UI | `aichat:check` 227/227，真机 DOM 回读 11 项 |

聚合优先级口径：`waiting > done-unread > failed > running`，`archived` 不参与；未读判定 `updatedAt > lastViewedAt && status==='done'`，`failed` 不算未读。

安全边界随包生效：搜索不回绝对路径/产物正文、产物跨对话 `NOT_FOUND`、带 convId 隔离、`running` 拒绝置顶/移动、移组/置顶只传 id 与开关不碰路径、名称校验非法置灰。

---

## 3. 验收结果

### 3.1 源码门禁（打包前，当前 HEAD `ab45b3a` 重跑）

| 项目 | 结果 |
|---|---|
| `verify:all:fast` | **61/61 ALL_GREEN** |
| `aichat:check` | **227/227** |
| `eval:chat:gate` | 100/100（在 verify 内 PASS） |
| `cli:check` | 106/106 |
| `app:check` | PASS |
| `ui:tokens:check` | 53/53（未收敛字号/圆角 0 处） |
| `typecheck` / `main-line-budget` | 0 error / EXIT=0（`main.mjs` 行数净增 0） |
| `node scripts/check-p5-ui.mjs` | **22/22** 真机 Electron DOM 回读（P0-A 11 + P0-B 11），证据 `release/p5-ui-evidence/` |
| `npm test` | 954 vitest（100 文件）+ 109 node 全过 |

### 3.2 打包过程

| 项目 | 结果 |
|---|---|
| 前置安全门禁 | 14 PASS · 1 WARN（上游版本巡检）· 0 FAIL |
| 版本推导 | `release/buildSeq.json` 154 → 155，版本 0.1.155 |
| **P4-F 漂移告警实测** | 打包日志出现「⚠ 版本元数据已随本次出包更新但尚未提交」，防复发机制生效 |
| NSIS 生成 | 成功，`oneClick=true / perMachine=false`，无签名证书（跳过签名，与历版一致） |
| sha256 / 包清单 | 实测与 latest.json / manifest 完全一致；224/224 与源码一致 |

### 3.3 安装态与更新闭环

| 项目 | 结果 |
|---|---|
| 静默安装 | `installer.exe /S` exit=0（安装前关闭 4 个在跑 app 进程） |
| `installed:check` | **PASS**：主进程零 node_modules、node:sqlite 后端、首启/重开回读一致、令牌会话重签 |
| `installed:desktop` | **PASS**：8 桌面模块 + 4 agent 模块、8 条 IPC 全走闸、写操作只 pending、审计脱敏 |
| `installed:mcp` | **PASS**：3 工具可发现（desktop_notepad/result/status），只读调用不含令牌 |
| `update:check` | **9/9**：buildSeq=155，latest / version-meta / 本机双通道 sha256 自洽 |
| 安装态版本 | `%LOCALAPPDATA%\Programs\omnibox-queryparser\resources\app\electron\version-meta.json` = 0.1.155 / 155 |
| UI/接线一致性 | 源码 vs 安装态逐项吻合：`aiChatSearch` 2=2、`ai-search` 29=29、`bindAiSearch` 2=2、`ai-group` 11=11、`pinned` 50=50；7 个 preload 新方法与 7 条 IPC handler 全部 1=1；`search.mjs`/`group-view.mjs` 均随包 |

---

## 4. 构建坑处理（可复现）

1. **build:engine 删除拦截**：沿用上版做法，打包前同盘 mv 归档 `engine/` → `_archive/build-20261210/engine-0.1.154`、`release/win-unpacked/` → `_archive/build-20261210/win-unpacked-0.1.154`（零删除），再重跑 build。归档目录被 `.gitignore` 忽略。
2. **静默安装进程占用**：安装前 4 个 app 进程在跑，`taskkill //PID`（不加 /F）关闭；主进程退出后子进程自动退出。
3. **GitHub push 网络波动（本轮未完成）**：dry-run 报 `Recv failure: Connection was reset`；直连（`env -u HTTPS_PROXY/HTTP_PROXY`）报 `Failed to connect to github.com:443`；代理 `http://127.0.0.1:64984` 的 CONNECT 隧道连续 3 次返回 502。上轮同类波动最终直连成功，本轮留待最后与打包批一并重试推送。

---

## 5. 未做 / 边界

- 未做真人点击体验验证（无 GUI 操作能力；源码阶段有 P0-A/P0-B 真机 Electron DOM 回读 22 项，安装态以静态标记/接线一致性 + 运行时模块加载替代，如实标注）。
- 未做真实模型链路时序验证；未做跨工作区搜索、任务包内搜索、搜索结果喂模型（均属本轮明确不做）。
- 未开放分组关联多文件夹（`groups.workspaceRef` 只留字段）、未做批量勾选/归档/删除、未做跨设备未读同步。
- 安全边界未放宽：产物按 convId 隔离、搜索不回路径/正文、`running` 拒绝变更、CLI 闸/委派单次启动闸未改。

---

## 6. 收口

- **build 重写版本元数据到 0.1.155**，纳入打包批提交（`electron/version-meta.json`）。
- 一并提交：`electron/reputation/blocklist.json`（build 生成物时间戳刷新）、本报告。
- `eval/chat/report.json` 为门禁运行生成物，已还原，不进提交。
- 源码批（`688207b`..`ab45b3a`）与打包批推送状态见文件末尾「推送状态」；网络恢复后补齐。
- `release/buildSeq.json` / `release/latest.json` / `release/manifest.json` 由 build 本地生成、git 忽略（不进提交），与上轮口径一致；本轮打包批仅提交 `version-meta.json` + `blocklist.json` + 本报告。

---

## 7. 推送状态（收尾回填）

- 源码批 `688207b`..`ab45b3a` + 打包批 `f9e61af`：**已推送**，经代理重试第 2 次成功（`1e12d84..f9e61af main -> main`）。
- 本地 HEAD = 远端 HEAD = `f9e61af`，工作树干净；三提交全部远端同步。
- 网络记录：直连 443 不通；代理首次 CONNECT 502 / schannel close_notify，重试后恢复。
