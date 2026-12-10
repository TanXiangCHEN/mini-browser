# MiniBrowser 0.1.154 · P0–P3 对标 WorkBuddy 打包验证报告

日期：2026-12-10
基线：P0–P3 源码已落地并本地提交（`f63039e` / `419dfcd` / `684efa9` / `74c9a59`），源码批已 push（`5b24d01..74c9a59`）
本轮授权：用户选「推源码 + 打包验证」；先推源码批，再打包安装验证，打包批单独提交并推送

---

## 1. 交付物

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.154-20261210105920-nsis.exe` |
| 版本 / buildSeq | 0.1.154 / 154 |
| 大小 | 150.1 MB（157,363,059 字节） |
| sha256（实测=清单） | `91376c42a1f007dff7cd7a6a9c2d68eca8df0547217b36002e9f1f1a861a89c2` |
| 包清单 | **222/222** 全部与源码一致（上版 209，+13 来自 P0–P3 新增模块） |
| configDrift | expected=222 / actual=222 / missing=[] / extra=[] |
| 回滚版本 | 3 个：`0.1.154`(222) / `0.1.153`(209) / `0.1.151`(208) |
| Electron | 45.3.2（上游巡检提示最新 45.7.0、维护线 45.3.4，非阻塞 WARN） |

---

## 2. 随包交付的 P0–P3 内容

| 阶段 | 内容 | 门禁 |
|---|---|---|
| **P0** | 任务化外壳（状态机 `planning/running/paused/waiting/done/failed/archived`、筛选/归档）、统一结果区、产物桥接按 `convId` 隔离 | `aichat:check` 176/176 → P0 UI 8/8 |
| **P1** | 本地技能发现（realpath 防逃逸 + 代码绑定表）、本地专家人设、5 条冻结斜杠命令、项目 manifest 只读上下文（敏感串 fail-closed） | `aichat:check` 189/189、`cli:check` 100/100、`creed:check` 20/20 |
| **P2** | 对话化自动化 5 工具（拒命令串/参数串）、本地通知默认关、工作模式内委派（单工具/串行/run 闸复用/停止级联） | `aichat:check` 203/203、`cli:check` 106/106、`manager:check` 44/44 |
| **P3** | 任务包导入导出（`.aichatpack`，敏感整条跳过/新 convId/运行态归一）、零依赖 xlsx/pptx 生成、二进制产物私有登记表与另存/打开文件夹 | `aichat:check` **211/211**、`docgen.selftest` 15/15、P3 UI 9/9 |

安全边界随包生效：产物跨对话 `NOT_FOUND`、技能执行面隔离、项目规则 fail-closed、自动化不接受任意命令串、委派只启动一次闸、工具结果不回 path。

---

## 3. 验收结果

### 3.1 源码门禁（打包前，当前 HEAD `74c9a59`）

| 项目 | 结果 |
|---|---|
| `verify:all:fast` | **60/61 通过 + 1 跳过**（`engine:check` 因归档 engine 目录按预期跳过；在场项全 PASS） |
| `aichat:check` | 211/211（P3 完成时实测） |
| `eval:chat:gate` | 100/100，13 组不变 |
| `cli:check` / `app:check` / `ui:tokens:check` | 106/106 / PASS / 53/53 |
| `npm test` | 954 vitest + 109 node 全过（P3 完成时实测） |
| `typecheck` / `main-line-budget` | 0 error / `main.mjs` 6064 行未变 |

> 打包阶段因先归档旧 `engine/`，`engine:check` 被跳过；打包后 `build:engine` 已重新生成 engine 目录（77.5 MB），产物完整性由 `package-manifest` 222/222 与安装态检查覆盖。

### 3.2 打包过程

| 项目 | 结果 |
|---|---|
| 前置安全门禁 | 14 PASS · 1 WARN（上游版本巡检）· 0 FAIL |
| 版本推导 | `release/buildSeq.json` 153 → 154，版本 0.1.154 |
| **P4-F 漂移告警实测** | 打包日志出现「⚠ 版本元数据已随本次出包更新但尚未提交」，防复发机制生效 |
| NSIS 生成 | 成功，`oneClick=true / perMachine=false`，无签名证书（跳过签名，与历版一致） |
| sha256 复算 | `91376c42…a89c2` 实测与 latest.json / manifest 完全一致 |

### 3.3 安装态与更新闭环

| 项目 | 结果 |
|---|---|
| 静默安装 | `installer.exe /S` exit=0（安装前关闭 4 个在跑 app 进程） |
| `installed:check` | **PASS**：主进程零 node_modules、node:sqlite 后端、首启/重开回读一致、令牌会话重签 |
| `installed:desktop` | **PASS**：8 桌面模块 + 4 agent 模块、8 条 IPC 全走闸、写操作只 pending、审计脱敏 |
| `installed:mcp` | **PASS**：3 工具可发现（desktop_notepad/result/status），只读调用不含令牌 |
| `update:check` | **9/9**：buildSeq=154，latest / version-meta / 本机双通道 sha256 自洽 |
| 安装态版本 | `%LOCALAPPDATA%\Programs\omnibox-queryparser\resources\app\electron\version-meta.json` = 0.1.154 / 154 |
| UI 标记一致性 | 源码 vs 安装态逐项吻合：`另存文件` 2=2、`打开文件夹` 3=3、`aiArtifact` 38=38、`任务包` 6=6、`xlsx` 3=3、`pptx` 3=3 |

---

## 4. 构建坑处理（可复现）

1. **build:engine 删除拦截**：沿用上一版做法，打包前同盘 mv 归档 `engine/` → `_archive/build-20261210/engine-0.1.153`、`release/win-unpacked/` → `_archive/build-20261210/win-unpacked-0.1.153`（零删除），再重跑 build。归档目录被 `.gitignore` 忽略。
2. **静默安装进程占用**：安装前 4 个 app 进程在跑，`taskkill //PID`（不加 /F）关闭；主进程退出后子进程自动退出。
3. **GitHub push 连接重置**：首次 `git push` 报 `Recv failure: Connection was reset`（curl 探测 github.com 返回 200，属一次性网络波动），加 `http.version=HTTP/1.1` 重试成功，`5b24d01..74c9a59` 已同步。

---

## 5. 未做 / 边界

- 未做真人点击体验验证（无 GUI 操作能力；源码阶段有 P0/P1/P2/P3 真机 Electron DOM 回读 8/10/12/9 项，安装态以静态标记一致性 + 运行时模块加载替代，如实标注）。
- 未做真机模型链路时序、`xlsx/pptx` 用真实 Excel/PowerPoint 打开验证；Office 交付通过 ZIP central directory、OOXML 条目、XML 良构、注入防护与 MIME 自检。
- 未接生图/图片画布、云同步、多人协作、连接器 OAuth、任意命令执行；均未越过总规划第 5 节「明确不做」边界。
- 自动化工具不接受命令串/参数串，委派仅启动一次闸，产物跨对话隔离——安全边界未放宽。

---

## 6. 收口

- **build 重写版本元数据到 0.1.154**，纳入打包批提交（`electron/version-meta.json`）。
- 一并提交：`electron/reputation/blocklist.json`（build 生成物时间戳刷新）、本报告。
- `eval/chat/report.json` 为门禁运行生成物，已还原，不进提交。
- 源码批已 push；打包批单独 commit 后 push。至此 P0–P3 与 0.1.154 安装包全部远端同步。
