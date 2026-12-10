# MiniBrowser 0.1.153 · P4 闭环验证与体验补完打包验证报告

日期：2026-12-10
基线：P4-A/B/C/D/F 源码已落地并提交（`875dbc7`），`verify:all:fast` 61/61
本轮授权：A2 终态回灌、P4-E 打包、P4 全做（用户拍板）

---

## 1. 交付物

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.153-20261210033256-nsis.exe` |
| 版本 / buildSeq | 0.1.153 / 153 |
| 大小 | 150.0 MB（157,311,211 字节） |
| sha256（实测=清单） | `d8d76ca203dac8dad43d527fb14c7dc94364b1249b54ffa391bfd9aa80b02dec` |
| 构建序号 | buildSeq=153（上一次 152） |
| 包清单 | 209/209 全部与源码一致 |
| 回滚版本 | 3 个（`release/manifest.json`） |

---

## 2. P4 落地内容（本轮随包交付）

| 阶段 | 内容 | 静态门禁 |
|---|---|---|
| **P4-A** | 风险闸终态回灌（A2）：`cliGate.waitTerminal(id,timeout,signal)` 复用现成 waiters/settle；投递后 await 终态，把 ok/code/msg/confirmed/note 回灌模型；拒绝/过期/超时均明确回灌 | `aichat:check` 新增 2 项（三种终态 async 测试 + 接线断言） |
| **P4-B** | 确认卡片按 `source=browser` 显示「网页操作 · 高风险网页操作」，不再误写「本机命令」 | UI 静态断言 + 真机回读 |
| **P4-C** | plan 步骤进度：会话维护 `planState`，每执行工具 emit `plan-progress(stepIndex,status)`；UI 当前步高亮、完成打勾、失败标红 | eval 新增 plan-progress 组 8 例 |
| **P4-D** | pause 与闸确认边界：pause 不解除等待（已投递仍可确认），stop(abort) 经 signal 立即解除并主动 reject pending 防幽灵执行 | async abort 测试 + 接线断言 |
| **P4-F** | 版本漂移防复发：build 出包后检测 version-meta 相对 HEAD 未提交则醒目告警（不自动 git 操作） | 静态断言 + 真实打包实测 |

明确不做（沿用边界）：不加工具、不做子任务委派/向量记忆/云同步、不把终检升级为语义判断、不动确认闸安全模型。

---

## 3. 验收结果

### 3.1 源码门禁（打包前）
| 项目 | 结果 |
|---|---|
| `verify:all:fast` | **61/61 ALL_GREEN**（含 aichat:check / eval:chat:gate / cli:check / creed / build:check / update:check 等） |
| `aichat:check` | **154/154**（P4-A/B/C/D/F 共 +7 项） |
| `cli:check` | 96/96（gate 改动未破坏 CLI） |
| `eval:chat` / `eval:chat:gate` | **100/100**，13 组，卷指纹重建基线后全 PASS；重复率 0.79%、触顶率 0%、token 漂移 -0.50% |
| `ui:tokens:check` / `app:check` | 53/53 / PASS |
| `typecheck` / `main-line-budget` | 0 error / 通过 |
| `update:check`（打包前） | 9/9（buildSeq=152 基线） |

### 3.2 真机 UI 回读（P4-E，`node scripts/check-p4-ui.mjs`）
spawn 真实 Electron 子进程加载 `index.html/app.js/preload.cjs`，注入 P4 事件回读 DOM：

| 判据 | 结果 | 证据 |
|---|---|---|
| AI 面板打开 | PASS | `#aiChatInput` 存在 |
| **P4-C plan 进度** | PASS | 3 步 classes=`[is-done, is-fail, is-current]`，文本=`[✓核对文件A, ✗核对文件B, 核对文件C]` |
| **P4-B 确认卡片措辞** | PASS | head「⛨ 网页操作 · 等待你确认」、level「高风险网页操作」、确认/拒绝按钮在 |
| **P1-C/P4-D 暂停按钮** | PASS | paused 时文案「继续生成/▶」、class 含 `on` |
| P2-B usage 浮层 | PASS | 点击开合正常 |

证据：`release/p4-ui-evidence/p4-ui-evidence.json` + `p4-ui-shot.png`

> **验证口径说明**：这是"真机 DOM 回读"——在真实 Electron 渲染进程里验证 UI 渲染逻辑，强于静态断言。但**不是真人点击体验验证**：模型链路、真实时序、pause 点击后的 IPC 调用因测试用 IPC stub 不完整未覆盖（报告如实标注）。安装版 `app.js` 已确认含全部 P4 标记（`网页操作`/`is-current`/`plan-progress`/`aiChatPause`/`aiUsagePanel`），且包清单 209/209 与源码一致。

### 3.3 打包与安装态（P4-E）
| 项目 | 结果 |
|---|---|
| 打包 | 成功（build:engine 预编译 77.5MB / 209 包清单一致 / NSIS 生成） |
| **P4-F 告警实测** | 真实打包日志出现「⚠ 版本元数据已随本次出包更新但尚未提交，请务必随包一并 commit」——防复发机制生效 |
| 安装包 sha256 | 实测与清单完全一致 |
| 静默安装 | `installer.exe /S` exit=0；安装前 `taskkill //PID`（不加 /F）关掉 4 个在跑进程 |
| `installed:check` | PASS（运行依赖 + 首启/重开回读） |
| `installed:desktop` | PASS（8 桌面模块 + 4 agent 模块，写操作只 pending、拒结算、审计脱敏） |
| `installed:mcp` | PASS（3 MCP 工具可发现，只读调用不含令牌） |
| 安装态版本 | `%LOCALAPPDATA%\Programs\omnibox-queryparser\resources\app\electron\version-meta.json` = 0.1.153 / buildSeq 153；更新通道 latest sha256 一致 |
| `update:check`（打包后） | 9/9（buildSeq=153） |

---

## 4. 构建坑处理（可复现）

1. **build:engine 删除拦截**：首次 `npm run build` 在 `build:engine` 的 `rmSync(engine/)` 处触发 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`（2916 文件）。按项目惯例**同盘 mv 归档**（零删除）：`engine/` → `_archive/build-20261210/engine-0.1.152`、`release/win-unpacked/` → `_archive/build-20261210/win-unpacked-0.1.152`，再重跑 build。归档目录被 `.gitignore` 的 `_archive/` 规则忽略。
2. **静默安装进程占用**：安装前 4 个 app 进程在跑，`taskkill //PID`（不加 /F）逐个关；主进程退出后子进程自动退出。
3. **注册表查询被拦**：`reg.exe` 在安全策略黑名单，跳过（版本改从安装态 version-meta.json 读取，不影响验证）。

---

## 5. 未做 / 边界

- 未 push（用户未授权）；本轮产物是安装包 + 本地提交。
- 未做真人点击体验验证（无 GUI 操作能力，已用真机 DOM 回读 + 安装态校验替代并如实标注）。
- 真机 UI 回读的 IPC stub 不完整，pause 点击后的 IPC 调用、模型链路真实时序未覆盖。
- 终检仍是机械规则判定（失败动作 vs 宣称完成），不做语义层判断。

---

## 6. 收口

- **build 重写版本元数据到 0.1.153**：这是 P4-F 告警要求随包提交的改动，已纳入本轮 commit（`electron/version-meta.json`）。
- 一并提交：`scripts/check-p4-ui.mjs`、`scripts/p4-ui-child.mjs`（P4 UI 真机验证脚本）、`electron/reputation/blocklist.json`（build 生成物时间戳刷新）。
- 未 push、未打包二次。
