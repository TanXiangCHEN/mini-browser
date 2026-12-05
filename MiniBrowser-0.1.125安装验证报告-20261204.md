# MiniBrowser 0.1.125 安装验证报告（阶段5 进包）

日期：2026-12-04  
基线：`ae38cf6`（阶段1–5 共 14 个本地提交未推送）  
范围：把阶段5「记忆深度增强」打进安装版，静默安装后做真机验收，再推送已提交改动。

## 1. 打包

| 项目 | 结果 |
|---|---|
| 产物 | `release/MiniBrowser-0.1.125-20261204081401-nsis.exe` |
| 大小 | 157,130,928 B（149.9 MB） |
| SHA-256 | `004fd3ff33380f76419cb35dc0c447e83d00e6e511c69756600ffb3134b164c9` |
| 构建序号 | `buildSeq=125`，`version=0.1.125` |
| 包清单 | `166/166` 文件与源码一致 |
| `package:hash` | 15 PASS · 2 WARN · 0 FAIL（WARN 为未签名、Electron 上游巡检不可达；既有取舍） |
| dry-run | `build:check` 通过后再构建 |
| 旧构建 | 同盘归档 `_engine-backup-20261204T161310`、`release/_win-unpacked-backup-20261204T161310`，零删除 |

阶段5 关键文件已进包并在 `release/package-manifest.json` 中登记：`app.js`、`electron/aichat/session.mjs`、`electron/aichat/wire.mjs`、`electron/memory/store.mjs`、`electron/preload.cjs`。

## 2. 安装

- 经用户明确授权，先关闭 4 个运行中的浏览器实例（回读剩余 0）。
- `/S` 静默安装 `EXIT=0`。
- 注册表 `DisplayVersion=0.1.125`。
- 安装目录 `resources/app/electron/version-meta.json` 回读 `0.1.125 / buildSeq=125`。
- 安装后未自动拉起实例；验收结束残留实例 0。
- 安装目录静态标记核对：5 个新 `aiChatMemory*` API、UI 阶段5 标记、store 的评分/更正/过期清理函数均在包内。

## 3. 阶段5 真机 UI 闭环（14/14）

安装版 exe 入口固定、不能加载外部 `.mjs`；用同版本 Electron 启动器加载**安装目录里的真实文件**（`index.html` / `app.js` / `preload.cjs` / `wire → session → memory store`），隔离 userData，不碰用户真实配置。

| # | 判据 | 结果 |
|---|---|---|
| 1 | AI 面板打开 | ok |
| 2 | 长期记忆折叠区打开 | ok |
| 3 | 五个新预加载 API 齐全（recall / supersede / export / import / purge-expired） | ok |
| 4 | UI 添加带 TTL 记忆（30 天） | ok |
| 5 | 面板回显保存期限 | ok |
| 6 | 试召回 UI 预览与 API 得分一致（13 分命中） | ok |
| 7 | 敏感串（sk-…）拒写 fail-closed | ok |
| 8 | 更正覆盖：旧值归档，徽标显示「归档 1」 | ok |
| 9 | 导出版本化 JSON（schema=1，含归档历史） | ok |
| 10 | 导入 JSON：新增 1 条、重复跳过 1 条 | ok |
| 11 | 清理过期首次二次确认 | ok |
| 12 | 清理过期执行完成 | ok |
| 13 | 清空全部首次二次确认 | ok |
| 14 | 清空后统计归零 | ok |

证据：`release/memory-ui-evidence/memory-evidence.json`、`result.json`、`memory-ui-filled.png`（有数据态）、`memory-ui.png`（清空后态）。  
说明：隔离测试只注册 AI chat 相关 IPC，日志里其它 handler 的 "No handler registered" 是预期现象，不影响判据。

## 4. 回归

| 检查 | 结果 |
|---|---|
| `installed:check` | PASS（首启/重开回读、SQLite 后端、令牌封存） |
| `installed:desktop` | PASS（桌面接线、写操作只 pending、急停、审计脱敏） |
| `installed:mcp` | PASS（包内 MCP 工具可发现、只读调用无令牌） |
| 安装目录 P3 冒烟 | 8/8（中文系统标题无乱码；越权引用与未知命令被拒） |
| `aichat:check` | 93/93 |
| `verify:all:fast` | 57/57 ALL_GREEN |

## 5. 边界与后续

- 安装包未签名，本机自用可接受；对外分发需要 OV 证书。
- `electron/version-meta.json` 随构建更新到 0.1.125，按既有惯例未单独提交。
- 工作区既存未提交改动（方舟模型预设、MSIX 手册、blocklist、build-store、历史报告、备份目录等）未触碰；其中方舟预设属于产品代码，已被打进本次安装包，但不在本次推送范围内——远端版本与本机安装包在这两处存在差异。
- 推送仅包含已提交的 14 个 commit；未提交改动不入库、不推送。
