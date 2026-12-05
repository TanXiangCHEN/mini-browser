# MiniBrowser 0.1.124 安装验证报告

> 日期：2026-12-04
> 交付范围：把阶段4（本地定时自动化 + UI 定时任务折叠区）打进 NSIS 安装版
> 源码基线：`957e87b feat(automation): 阶段4 定时任务 UI 折叠区（纯 automation* 调用）`
> 口径纪律：源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收

---

## 1. 产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | `0.1.124` / `124` |
| 安装包 | `release/MiniBrowser-0.1.124-20261204073619-nsis.exe` |
| 大小 | 157,125,866 B（149.8 MB） |
| sha256 | `aec8c34870803458cb2c8e5884e64ccaa495c2f611d5b2e81d3c37f852b36526` |
| 包内文件 | 166 / 166 与源码一致（`package:hash` 严格档 15 PASS / 2 WARN / 0 FAIL） |
| 新增关键文件 | `electron/automation/store.mjs`、`app.js` 的 `aiAutoPanel`、`preload.cjs` 的 `automation*` |
| 签名 | 未签名（本机自用既有取舍；对外分发仍需 OV 证书） |

构建前 `build:check` dry-run 通过；旧 `engine/` 与 `release/win-unpacked/` 同盘归档为 `_engine-backup-20261204T153516`、`release/_win-unpacked-backup-20261204T153516`（零删除）。

---

## 2. 安装

- 安装前检测到 **17 个**正在运行的 `omnibox-queryparser` 实例；经用户明确授权后全部关闭，回读 `remain=0`。
- 静默安装命令（Git Bash，本机唯一可用形式）：
  `MSYS2_ARG_CONV_EXCL='*' ./release/MiniBrowser-0.1.124-20261204073619-nsis.exe /S`
  → `EXIT=0`。
- 注册表卸载项回读：`DisplayName = omnibox-queryparser 0.1.124`、`DisplayVersion = 0.1.124`。
- 安装目录 `resources/app/electron/version-meta.json` 回读：`version=0.1.124`、`buildSeq=124`。
- 安装后未自动拉起浏览器实例（count=0）。

---

## 3. 阶段4 UI 真机闭环（10/10）

安装版 exe 的 app 入口固定，不能像源码 Electron 那样加载外部 `.mjs` 子进程（已实测：传入脚本时 exe 仍启动默认主进程）。因此改用**同版本 Electron 启动器**，但 `index.html` / `app.js` / `app.css` / `preload.cjs` / `registerAiChat` / `automation/store.mjs` **全部取自安装目录真实文件**，隔离 userData，验证的是安装包内容而非源码工作树。

判据全部为 true：

1. AI 面板打开
2. 定时任务折叠区打开
3. UI 添加任务写入本机库（`sys-check:system`，`every` 60 分钟）
4. 添加结果回显
5. 立即执行只读任务完成（`lastStatus=done`，`runCount>=1`）
6. 执行状态回显
7. UI 停用任务（`enabled=false`）
8. 删除二次确认
9. UI 删除任务（列表归零）
10. 统计回到零（`total=0`）

证据：`release/automation-ui-evidence/evidence.json`、`result.json`、`automation-ui.png`（截图可见“定时任务 0/50”面板、表单与安全提示）。

---

## 4. 回归

| 项 | 结果 |
|---|---|
| `installed:check` | PASS（安装产物运行依赖 + 首启/重开回读） |
| `check-aichat.mjs`（源码） | 87/87 |
| `check-cli-anything.mjs`（源码） | 89/89 |
| 安装目录 P3 冒烟 | 8/8 判据：`shell.version`、`shell.info` 中文无乱码、`shell.list(@data)`、越权 `@evil` 与未知命令拒绝、只读命令经闸直跑无 pending |
| `installed:desktop`（指向安装目录） | PASS（8 条桌面 IPC / preload / UI 确认点 / 默认关闭 / 白名单 / 急停 / 审计脱敏） |
| `installed:mcp`（指向安装目录） | PASS（三工具发现 + 只读调用不含令牌） |
| `verify:all:fast` | 57/57 ALL_GREEN（打包前后均通过） |

---

## 5. 已知边界与状态

- 未签名：本机自用可接受，分发前必须走签名流程。
- 阶段4 的 mutating 任务到点/手动执行只进 `origin=automation` 的 pending，面板不提供确认/拒绝；仍需用户在既有确认卡手动批准。本次 UI 闭环选的是只读任务，没有绕过闸。
- `electron/version-meta.json` 已随构建更新到 0.1.124，但沿历次惯例未单独提交；既存未提交改动（MSIX 手册、blocklist、build-store、历史验证报告、备份目录等）保持原样。
- 未推送。HEAD 仍 `957e87b`，累计 11 个未推送提交（2fe72c5 → 957e87b）。

---

*结论：阶段4 已进入可运行安装版 0.1.124，安装回读、包内哈希、UI 真机闭环与既有能力回归均通过；未做签名、未推送。*
